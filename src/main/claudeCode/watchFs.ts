// [cc/watch] 자동 실행 보기, file reading (node fs only, no electron: testable with plain node).
// READ-ONLY. Every function opens files with 'r' and nothing here writes, renames or deletes.
// Paths: the projects root is fixed by the caller (./watch.ts); a project folder is root + a checked key,
// a session file is that folder + a checked id + '.jsonl'. Links (symlink / junction) are never followed for these.
// Status / journal files come from the person's own settings file and must stay inside the folder written there.
import { closeSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { CcWatchDoc, CcWatchItem } from '../../shared/ipc'
import { agentIdOf, isInside, isKey, isSessionId, isTextName, lineCwd, lineEntry, lineToItems, humanAsk, safeRelParts, splitLines, tailInfo, type TailInfo } from './watchCore'

const WIN = process.platform === 'win32'
const inside = (root: string, target: string): boolean => isInside(root, target, sep, WIN)

/** first read of a long record: only this much of the end */
export const FIRST_BYTES = 768 * 1024
/** most bytes read from the file in one call */
export const CHUNK_BYTES = 1024 * 1024
/** most items returned by one call */
export const ITEMS_MAX = 400
export const HEAD_BYTES = 512 * 1024
const TAIL_BYTES = 256 * 1024
const TAIL_BYTES_WIDE = 2 * 1024 * 1024
/** status / journal file: most bytes shown */
export const DOC_BYTES = 64 * 1024
const DIRS_MAX = 5000
const FILES_MAX = 5000

export interface SessionFile {
  id: string
  path: string
  size: number
  mtimeMs: number
}

/** the projects root with links resolved, null = it does not exist */
export function realRoot(root: string): string | null {
  try {
    const r = realpathSync(root)
    return statSync(r).isDirectory() ? r : null
  } catch {
    return null
  }
}

/** real path of a project folder. Throws (Korean) on a bad key, a missing folder, a link, or anything outside root. */
export function projectDir(root: string, key: unknown): string {
  if (!isKey(key)) throw new Error('잘못된 폴더예요.')
  const r = realRoot(root)
  if (!r) throw new Error('Claude Code 기록 폴더가 아직 없어요.')
  const p = join(r, key)
  let real: string
  try {
    if (!lstatSync(p).isDirectory()) throw new Error('not a folder') // a symlink / junction is not a directory for lstat
    real = realpathSync(p)
  } catch {
    throw new Error('기록 폴더를 찾을 수 없어요.')
  }
  if (real === r || !inside(r, real)) throw new Error('기록 폴더 밖은 볼 수 없어요.')
  return real
}

/** project folder names under root (plain folders with a valid key only) */
export function listKeys(root: string): string[] {
  const r = realRoot(root)
  if (!r) return []
  try {
    return readdirSync(r, { withFileTypes: true })
      .filter((e) => e.isDirectory() && isKey(e.name))
      .map((e) => e.name)
      .slice(0, DIRS_MAX)
  } catch {
    return []
  }
}

/** top-level session files of a project folder, newest first (subagent records in sub folders are not sessions) */
export function listSessions(dir: string): SessionFile[] {
  const out: SessionFile[] = []
  let ents
  try {
    ents = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of ents) {
    const id = sessionIdOf(e)
    if (!id) continue
    const path = join(dir, e.name)
    try {
      const st = statSync(path)
      out.push({ id, path, size: st.size, mtimeMs: st.mtimeMs })
    } catch {
      /* removed meanwhile */
    }
  }
  // every file is looked at first: cutting before sorting could drop the newest session
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, FILES_MAX)
}

/** session id of a directory entry, '' = not a session file */
function sessionIdOf(e: { name: string; isFile(): boolean }): string {
  if (!e.isFile() || !e.name.endsWith('.jsonl')) return '' // Dirent.isFile() is false for links
  const id = e.name.slice(0, -'.jsonl'.length)
  return isSessionId(id) ? id : ''
}

/** listSessions without blocking: the folder list looks at every project folder, which may hold many files */
export async function listSessionsAsync(dir: string): Promise<SessionFile[]> {
  const out: SessionFile[] = []
  let ents
  try {
    ents = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  const files = ents.map((e) => ({ id: sessionIdOf(e), path: join(dir, e.name) })).filter((f) => f.id)
  for (let i = 0; i < files.length; i += 64) {
    await Promise.all(
      files.slice(i, i + 64).map(async (f) => {
        try {
          const st = await stat(f.path)
          out.push({ id: f.id, path: f.path, size: st.size, mtimeMs: st.mtimeMs })
        } catch {
          /* removed meanwhile */
        }
      })
    )
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, FILES_MAX)
}

export function readRange(path: string, start: number, len: number): Buffer {
  if (len <= 0) return Buffer.alloc(0)
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.allocUnsafe(len)
    let got = 0
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, start + got)
      if (!n) break
      got += n
    }
    return buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

/** work folder recorded near the beginning of a session file, '' = none */
export function readCwd(s: SessionFile): string {
  const buf = readRange(s.path, 0, Math.min(HEAD_BYTES, s.size))
  for (const l of splitLines(buf, 0).lines) {
    const c = lineCwd(l.text)
    if (c) return c
  }
  return ''
}

export interface AgentFile {
  id: string
  /** agent-<id>.meta.json text (small) */
  meta: string
  /** its record agent-<id>.jsonl ('' path = none yet) */
  log: SessionFile
  metaMtime: number
  metaSize: number
}

const AGENT_META_MAX = 64 * 1024

/**
 * Sub-agents of one session: <projectDir>/<sessionId>/subagents/agent-*.meta.json (+ the .jsonl next to it), newest
 * record first, at most `max`. Plain files and folders only (links are skipped), nothing is written.
 */
export async function listAgentFiles(dir: string, sessionId: string, max: number): Promise<AgentFile[]> {
  if (!isSessionId(sessionId)) return []
  const sub = join(dir, sessionId, 'subagents')
  try {
    if (!lstatSync(join(dir, sessionId)).isDirectory() || !lstatSync(sub).isDirectory()) return []
  } catch {
    return []
  }
  let names: string[]
  try {
    names = (await readdir(sub, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).slice(0, FILES_MAX)
  } catch {
    return []
  }
  const found: AgentFile[] = []
  for (const name of names) {
    const id = agentIdOf(name)
    if (!id) continue
    const metaPath = join(sub, name)
    const logPath = join(sub, `agent-${id}.jsonl`)
    try {
      const ms = await stat(metaPath)
      if (ms.size > AGENT_META_MAX) continue
      let log: SessionFile = { id, path: '', size: 0, mtimeMs: ms.mtimeMs }
      try {
        const ls = lstatSync(logPath)
        if (ls.isFile()) log = { id, path: logPath, size: ls.size, mtimeMs: ls.mtimeMs }
      } catch {
        /* no record yet */
      }
      found.push({ id, meta: '', log, metaMtime: ms.mtimeMs, metaSize: ms.size })
    } catch {
      /* removed meanwhile */
    }
  }
  found.sort((a, b) => b.log.mtimeMs - a.log.mtimeMs)
  const top = found.slice(0, max)
  for (const f of top) {
    const p = join(sub, `agent-${f.id}.meta.json`)
    const hit = metaCache.get(p)
    if (hit && hit.mtime === f.metaMtime && hit.size === f.metaSize) {
      f.meta = hit.text
      continue
    }
    try {
      f.meta = readRange(p, 0, Math.min(AGENT_META_MAX, f.metaSize)).toString('utf8')
      if (metaCache.size > 5000) metaCache.clear()
      metaCache.set(p, { mtime: f.metaMtime, size: f.metaSize, text: f.meta })
    } catch {
      /* unreadable right now: shown without type / task */
    }
  }
  return top
}

/** meta file path -> its text for that time + size (a finished agent's file never changes again) */
const metaCache = new Map<string, { mtime: number; size: number; text: string }>()

/** where the session was started (entrypoint of its first lines, '' = not written) + the person's first request
 *  ('' = none yet): both from the one read of the beginning of the file */
export function readEntry(s: SessionFile): { entry: string; ask: string } {
  const buf = readRange(s.path, 0, Math.min(HEAD_BYTES, s.size))
  let entry = ''
  let ask = ''
  for (const l of splitLines(buf, 0).lines) {
    if (!entry) entry = lineEntry(l.text) ?? ''
    if (!ask) ask = humanAsk(l.text)
    if (entry && ask) break
  }
  return { entry, ask }
}

/** what the last conversation line of the file says + the last request + the last tool (reads only the end of the file) */
export function readTailInfo(s: SessionFile, extract = true): TailInfo {
  const look = (bytes: number): TailInfo => {
    const start = Math.max(0, s.size - bytes)
    let lines = splitLines(readRange(s.path, start, s.size - start), start).lines
    if (start > 0) lines = lines.slice(1) // begins in the middle of a line
    return tailInfo(lines.map((l) => l.text), extract)
  }
  const t = look(TAIL_BYTES)
  // long bookkeeping lines may fill the end of the file
  return t.tail === 'none' && s.size > TAIL_BYTES ? look(TAIL_BYTES_WIDE) : t
}

export interface ReadResult {
  items: CcWatchItem[]
  nextOffset: number
  more: boolean
  skipped: boolean
  reset: boolean
}

/** offset absent = the last FIRST_BYTES of the file. Reads at most CHUNK_BYTES and returns at most ITEMS_MAX items. */
export function readItems(s: SessionFile, offset: number | undefined): ReadResult {
  let reset = false
  let skipped = false
  let from = offset
  if (from !== undefined && from > s.size) {
    reset = true // the file was replaced by a shorter one
    from = undefined
  }
  if (from === undefined) {
    from = Math.max(0, s.size - FIRST_BYTES)
    skipped = from > 0
  }
  const len = Math.min(CHUNK_BYTES, s.size - from)
  const { lines, consumed } = splitLines(readRange(s.path, from, len), from)
  const items: CcWatchItem[] = []
  let next = from + consumed
  let stoppedEarly = false
  for (let i = 0; i < lines.length; i++) {
    if (i === 0 && skipped) continue // begins in the middle of a line
    if (items.length >= ITEMS_MAX) {
      next = lines[i - 1].end
      stoppedEarly = true
      break
    }
    items.push(...lineToItems(lines[i].text, String(lines[i].end)))
  }
  // one line longer than a whole chunk: step over it (its rest fails to parse and is dropped by the next read)
  if (consumed === 0 && len === CHUNK_BYTES) next = from + len
  return { items, nextOffset: next, more: stoppedEarly || from + len < s.size, skipped, reset }
}

export interface DocFile {
  real: string
  size: number
  mtimeMs: number
}

/**
 * The real file of a status / journal setting: `rel` must be a plain relative path (no '..', no drive), the file a
 * text kind by name, and after resolving links it must still be inside `folder`. Returns a Korean reason otherwise.
 */
export function resolveDoc(folder: string, rel: string): DocFile | { error: string } {
  const parts = safeRelParts(rel)
  if (!parts) return { error: '설정에 적힌 경로가 올바르지 않아요. 폴더 안의 상대 경로만 돼요.' }
  if (!isTextName(parts[parts.length - 1])) return { error: '글 파일(md, txt, log 등)만 볼 수 있어요.' }
  let base: string
  try {
    base = realpathSync(folder)
    if (!statSync(base).isDirectory()) throw new Error('not a folder')
  } catch {
    return { error: '설정에 적힌 폴더를 찾을 수 없어요.' }
  }
  let real: string
  try {
    real = realpathSync(join(base, ...parts))
  } catch {
    return { error: '파일이 아직 없어요.' }
  }
  if (real === base || !inside(base, real)) return { error: '폴더 밖의 파일은 볼 수 없어요.' }
  try {
    const st = statSync(real)
    if (!st.isFile()) return { error: '파일이 아니에요.' }
    return { real, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { error: '파일을 읽지 못했어요.' }
  }
}

const isUtf16 = (real: string): boolean => {
  const b = readRange(real, 0, 2)
  return b.length === 2 && b[0] === 0xff && b[1] === 0xfe
}

/** part: 'head' = the beginning (status file), 'tail' = the end (journal file). Text as it is, at most DOC_BYTES. */
export function readDoc(folder: string, rel: string, part: 'head' | 'tail'): CcWatchDoc {
  const fail = (error: string): CcWatchDoc => ({ path: rel, text: '', cut: false, at: 0, error })
  const f = resolveDoc(folder, rel)
  if ('error' in f) return fail(f.error)
  try {
    const utf16 = isUtf16(f.real) // Windows PowerShell 5 writes UTF-16 by default
    let start = part === 'tail' ? Math.max(0, f.size - DOC_BYTES) : 0
    if (utf16 && start % 2) start++
    const buf = readRange(f.real, start, Math.min(DOC_BYTES, f.size - start))
    if (!utf16 && buf.includes(0)) return fail('글 파일이 아닌 것 같아요.')
    let text = (utf16 ? buf.toString('utf16le') : buf.toString('utf8')).replace(/^﻿/, '')
    if (start > 0) text = text.slice(text.indexOf('\n') + 1) // begins in the middle of a line
    else if (f.size > DOC_BYTES) text = text.slice(0, Math.max(0, text.lastIndexOf('\n') + 1)) || text
    return { path: rel, text, cut: f.size > DOC_BYTES, at: f.mtimeMs }
  } catch {
    return fail('파일을 읽지 못했어요.')
  }
}

/** true when the bytes added to the file since `from` hold anything but blanks (reads at most DOC_BYTES of them) */
export function grewWithText(f: DocFile, from: number): boolean {
  if (f.size <= from) return false
  try {
    const buf = readRange(f.real, from, Math.min(DOC_BYTES, f.size - from))
    for (const b of buf) if (b > 0x20) return true
    return f.size - from > DOC_BYTES
  } catch {
    return false
  }
}

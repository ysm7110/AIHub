// [cc/watch] 자동 실행 보기: a READ-ONLY view of Claude Code runs started outside the app (e.g. a PowerShell loop
// running `claude -p`). Claude Code writes every conversation to <config>/projects/<key>/<session>.jsonl; this reads
// those files. It never writes under ~/.claude or a project folder and never controls or stops the outside run.
//  - IPC cc:watchList / cc:watchRead / cc:watchStatus / cc:watchSetNotify (the renderer sends only a key + session id)
//  - 소식 감지: folders with notify on are looked at every pollSeconds (file size + time only; the end of a file is
//    read again only when it changed) and hubEvents 'watch:event' is emitted. No conversation text is put on the bus.
// Settings: config/watch.default.json + %APPDATA%\ai-hub\watch.user.json (the only file written here).
// Pure parts: ./watchCore.ts, file reading: ./watchFs.ts
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/watch.default.json'
import { CC_WATCH_SESSIONS_MAX, type CcWatchAgent, type CcWatchFolder, type CcWatchList, type CcWatchRead, type CcWatchStatus } from '../../shared/ipc'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getDb } from '../storage/db'
import * as rooms from './rooms'
import {
  baseline,
  encodeKey,
  folderCfgFor,
  folderName,
  isKey,
  isSessionId,
  judge,
  parseAgentMeta,
  statusFields,
  mergeConfig,
  step,
  withNotify,
  type SessionMark,
  type Tail,
  type TailInfo,
  type WatchConfig,
  type WatchFolderCfg,
  type WatchKind
} from './watchCore'
import { HEAD_BYTES, grewWithText, listAgentFiles, listKeys, listSessions, listSessionsAsync, projectDir, readCwd, readDoc, readEntry, readItems, readTailInfo, realRoot, resolveDoc, type SessionFile } from './watchFs'

const FOLDERS_MAX = 200
const USER_FILE_MAX = 1024 * 1024

/** <CLAUDE_CONFIG_DIR or ~/.claude>/projects: decided here, never by the renderer */
const root = (): string => {
  const env = process.env.CLAUDE_CONFIG_DIR?.trim()
  return join(env && isAbsolute(env) ? env : join(homedir(), '.claude'), 'projects')
}

const userPath = (): string => join(app.getPath('userData'), 'watch.user.json')

// ---------- settings ----------

function readUser(): unknown {
  const p = userPath()
  try {
    if (!existsSync(p) || statSync(p).size > USER_FILE_MAX) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))
  } catch {
    return null // broken JSON: defaults only (the person fixes the file)
  }
}

/** read on every use: an edited user file applies from the next look */
const config = (): WatchConfig => mergeConfig(defaults, readUser())

/** watch.user.json fields (other keys kept; temp file then rename, so a failed write never half-writes it) */
function saveUser(change: (cur: Record<string, unknown>) => Record<string, unknown>): void {
  const p = userPath()
  let base: Record<string, unknown> = {}
  if (existsSync(p)) {
    const cur = readUser()
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
      throw new Error(`${p} 파일 내용이 올바른 JSON 이 아니라 저장하지 않았어요. 파일을 고치거나 지워 주세요.`)
    }
    base = cur as Record<string, unknown>
  }
  const tmp = `${p}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify({ ...base, ...change(base) }, null, 2)}\n`, 'utf8')
    renameSync(tmp, p)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    throw new Error(`설정을 저장하지 못했어요 (기존 설정은 그대로예요): ${String((e as Error).message).slice(0, 150)}`)
  }
}

// ---------- small caches (in memory only) ----------

/** key -> work folder found in a session record */
const cwdCache = new Map<string, string>()
/** session file path -> tail (+ last request, last tool) judged for that size + time. Sub-agent records are cached
 *  with the tail only (extract off: there can be hundreds of them). */
const tailCache = new Map<string, { size: number; mtime: number; extract: boolean; info: TailInfo }>()

function cwdOf(key: string, sessions: SessionFile[]): string {
  const hit = cwdCache.get(key)
  if (hit) return hit
  for (const s of sessions.slice(0, 3)) {
    try {
      const c = readCwd(s)
      if (c) {
        if (cwdCache.size > 2000) cwdCache.clear()
        cwdCache.set(key, c)
        return c
      }
    } catch {
      /* unreadable: try the next one */
    }
  }
  return ''
}

/** one read of the end (the same one that judges the run) also gives 맡긴 일 / 지금 도구 when `extract` */
function tailInfoOfFile(s: SessionFile, extract: boolean): TailInfo {
  const hit = tailCache.get(s.path)
  if (hit && hit.size === s.size && hit.mtime === s.mtimeMs && (hit.extract || !extract)) return hit.info
  let info: TailInfo = { tail: 'none', ask: '', doing: '' }
  try {
    info = readTailInfo(s, extract)
  } catch {
    /* unreadable right now: judged by time only */
  }
  if (tailCache.size > 2000) tailCache.clear()
  tailCache.set(s.path, { size: s.size, mtime: s.mtimeMs, extract, info })
  return info
}

/** main sessions: extract on, so the list scan, the 소식 감지 look and the reader share one cache entry (one read) */
const tailOfFile = (s: SessionFile): Tail => tailInfoOfFile(s, true).tail

/** session file path -> entrypoint (cli, claude-vscode, sdk-ts, …) + first request; written once at the start, so never re-read */
const entryCache = new Map<string, { entry: string; ask: string; size: number }>()

function entryOf(s: SessionFile): { entry: string; ask: string } {
  const hit = entryCache.get(s.path)
  // a first request not written yet at that look (file smaller than the beginning part that is read) is looked for
  // again, but only when the file has grown since: the read that is made anyway, never an extra one for an idle file
  if (hit !== undefined && (hit.ask || hit.size >= HEAD_BYTES || s.size <= hit.size)) return hit
  let e = { entry: '', ask: '' }
  try {
    e = readEntry(s)
  } catch {
    return hit ?? e // unreadable right now: try again next time
  }
  if (entryCache.size > 2000) entryCache.clear()
  if (e.entry) entryCache.set(s.path, { ...e, size: s.size }) // not found yet (file just started): look again later
  return e
}

/** agents handed to the screen (working ones first) */
const AGENTS_MAX = 30
/** agent files looked at per session (their small meta files are read before choosing, so a working agent whose
 *  record is older than many finished ones is not dropped) */
const AGENT_SCAN_MAX = 300
/** newest sessions of a folder whose agents are looked at (a new session in the same folder must not hide the
 *  agents an earlier one still runs) */
const AGENT_SESSIONS = 3

/** sub-agents of a folder's recent sessions outside the app: finished by their own mark, else judged like a session
 *  by their record. Working (or quiet) ones first, then the newest. */
async function agentsOf(dir: string, sessions: SessionFile[], skip: Map<string, string>, now: number, cfg: WatchConfig): Promise<CcWatchAgent[]> {
  const out: CcWatchAgent[] = []
  for (const s of sessions.slice(0, AGENT_SESSIONS)) {
    if (skip.has(s.id)) continue // a room of the app runs it: its room shows its agents
    for (const f of await listAgentFiles(dir, s.id, AGENT_SCAN_MAX)) {
      const meta = parseAgentMeta(f.meta) ?? { type: '', desc: '', finished: false }
      const age = now - f.log.mtimeMs
      // judged by its own record, whatever the time of the session's main record
      const state = meta.finished ? 'done' : judge(f.log.path ? tailInfoOfFile(f.log, false).tail : 'none', age, cfg)
      out.push({ id: f.id, type: meta.type, desc: meta.desc, state, lastAt: f.log.mtimeMs })
    }
  }
  const rank = (a: CcWatchAgent): number => (a.state === 'done' ? 1 : 0)
  return out.sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt).slice(0, AGENTS_MAX)
}

/** session id -> room name, for sessions run by an AI Hub room */
function roomSessions(): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const rs = getDb().prepare('SELECT name, session_id FROM cc_rooms WHERE session_id IS NOT NULL').all() as Array<{
      name: string
      session_id: string
    }>
    for (const r of rs) out.set(r.session_id, r.name)
  } catch {
    /* no rooms table yet */
  }
  return out
}

// ---------- IPC ----------

/** one scan at a time: a second call while one runs gets the same answer */
let listing: Promise<CcWatchList> | null = null
/** also read by 작업실 (./workroom.ts: 앱 밖 실행) */
export const watchList = (): Promise<CcWatchList> => list()

function list(): Promise<CcWatchList> {
  listing ??= scan().finally(() => {
    listing = null
  })
  return listing
}

/** Files are looked up without blocking (readdir / stat), so windows and notifications keep moving meanwhile. */
async function scan(): Promise<CcWatchList> {
  const cfg = config()
  const now = Date.now()
  const cutoff = now - cfg.days * 86_400_000
  const r = realRoot(root())
  const byRoom = roomSessions()
  const folders: CcWatchFolder[] = []
  for (const key of r ? listKeys(r) : []) {
    const sessions = await listSessionsAsync(join(r as string, key))
    const latest = sessions[0]
    if (!latest || latest.mtimeMs < cutoff) continue
    const cwd = cwdOf(key, sessions)
    const f = folderCfgFor(cfg, key, cwd)
    const docs = docsFor(cfg, key, cwd)
    const roomName = byRoom.get(latest.id)
    // the same end-of-file read that judges the run also gives the last request and tool; the first request
    // comes from the one read of the beginning (entryOf) and is used only when the end holds no request of a person
    const latestInfo = tailInfoOfFile(latest, true)
    const head = entryOf(latest)
    const ask = latestInfo.ask || head.ask
    // sub-agents of the recent sessions run outside the app (a room's own agents are shown by its room)
    const agents = await agentsOf(join(r as string, key), sessions, byRoom, now, cfg)
    folders.push({
      key,
      folder: cwd,
      name: cwd ? folderName(cwd) : key,
      sessionId: latest.id,
      lastAt: latest.mtimeMs,
      state: judge(latestInfo.tail, now - latest.mtimeMs, cfg),
      hubRoom: roomName !== undefined,
      via: head.entry,
      ...(ask ? { ask } : {}),
      ...(latestInfo.doing ? { doing: latestInfo.doing } : {}),
      ...(agents.length ? { agents } : {}),
      ...(roomName !== undefined ? { roomName } : {}),
      notify: !!f?.notify,
      hasStatus: !!docs.status,
      hasJournal: !!docs.journal,
      sessions: sessions.slice(0, CC_WATCH_SESSIONS_MAX).map((s) => ({ id: s.id, lastAt: s.mtimeMs, size: s.size }))
    })
  }
  folders.sort((a, b) => b.lastAt - a.lastAt)
  return {
    folders: folders.slice(0, FOLDERS_MAX),
    days: cfg.days,
    stallMinutes: cfg.stallMinutes,
    viewPollSeconds: cfg.viewPollSeconds,
    userFile: userPath(),
    root: r ?? root()
  }
}

function read(req: { key?: unknown; sessionId?: unknown; offset?: unknown } | undefined): CcWatchRead {
  const dir = projectDir(root(), req?.key)
  const sessions = listSessions(dir)
  if (!sessions.length) throw new Error('이 폴더에는 아직 기록이 없어요.')
  let s = sessions[0]
  if (req?.sessionId !== undefined && req.sessionId !== null) {
    if (!isSessionId(req.sessionId)) throw new Error('잘못된 실행 기록이에요.')
    const found = sessions.find((x) => x.id === req.sessionId)
    if (!found) throw new Error('그 실행 기록을 찾을 수 없어요.')
    s = found
  }
  let offset: number | undefined
  if (req?.offset !== undefined && req.offset !== null) {
    if (typeof req.offset !== 'number' || !Number.isSafeInteger(req.offset) || req.offset < 0) throw new Error('잘못된 위치예요.')
    offset = req.offset
  }
  const r = readItems(s, offset)
  return {
    sessionId: s.id,
    latestSessionId: sessions[0].id,
    items: r.items,
    nextOffset: r.nextOffset,
    size: s.size,
    more: r.more,
    skipped: r.skipped,
    reset: r.reset,
    state: judge(tailOfFile(s), Date.now() - s.mtimeMs, config()),
    lastAt: s.mtimeMs
  }
}

function status(req: { key?: unknown } | undefined): CcWatchStatus {
  const key = req?.key
  const dir = projectDir(root(), key)
  const f = docsFor(config(), key as string, cwdOf(key as string, listSessions(dir)))
  if (!f.folder) return {}
  const st = f.status ? readDoc(f.folder, f.status, 'head') : undefined
  const fields = st && !st.error ? statusFields(st.text) : []
  return {
    ...(st ? { status: st } : {}),
    ...(f.journal ? { journal: readDoc(f.folder, f.journal, 'tail') } : {}),
    ...(fields.length ? { fields } : {}),
    ...(f.auto ? { auto: true } : {})
  }
}

/**
 * Status / journal files of a folder: the ones written for it in the settings; otherwise the first of the
 * autoStatus / autoJournal names that exists in the work folder (same checks: inside the folder, a text file).
 * Read-only either way.
 */
function docsFor(cfg: WatchConfig, key: string, cwd: string): { folder: string; status?: string; journal?: string; auto?: boolean } {
  const f = folderCfgFor(cfg, key, cwd)
  if (f && (f.status || f.journal)) return { folder: f.folder, status: f.status, journal: f.journal }
  const folder = f?.folder ?? cwd
  if (!folder) return { folder: '' }
  const first = (names: string[]): string | undefined => names.find((n) => !('error' in resolveDoc(folder, n)))
  const status = first(cfg.autoStatus)
  const journal = first(cfg.autoJournal)
  return { folder, status, journal, auto: !!(status || journal) }
}

async function setNotify(req: { key?: unknown; on?: unknown } | undefined): Promise<CcWatchList> {
  const key = req?.key
  if (typeof req?.on !== 'boolean') throw new Error('잘못된 값이에요.')
  const on = req.on
  const dir = projectDir(root(), key)
  const cwd = cwdOf(key as string, listSessions(dir))
  if (!cwd) throw new Error('이 기록에서 실제 폴더 경로를 찾지 못해서 소식 받기를 켤 수 없어요.')
  saveUser((cur) => ({ folders: withNotify(cur.folders, cwd, key as string, on) }))
  kick() // a folder just switched on gets its baseline now; one switched off is forgotten
  await listing?.catch(() => undefined) // a scan that began before the save would still show the old switch
  return list()
}

// ---------- 소식 감지 ----------

interface FolderMarks {
  sessions: Map<string, SessionMark>
  /** journal file: setting it belongs to + size at the last look */
  journal: { rel: string; size: number } | null
}

const marks = new Map<string, FolderMarks>()
/** rooms the app itself is running right now (their new session file may not be saved in the room yet) */
const hubRunning = new Set<string>()
let timer: NodeJS.Timeout | null = null
let stopped = false
let unsub: Array<() => void> = []

const hubRunsIn = (key: string): boolean =>
  [...hubRunning].some((id) => {
    const r = rooms.getRoom(id)
    return !!r && encodeKey(r.cwd) === key
  })

function emit(folderKey: string, name: string, kind: WatchKind): void {
  hubEvents.emit('watch:event', { folderKey, name, kind, at: Date.now() })
}

function checkFolder(key: string, f: WatchFolderCfg, cfg: WatchConfig, r: string | null, byRoom: Map<string, string>): void {
  const now = Date.now()
  const name = folderName(f.folder)
  let m = marks.get(key)
  const first = !m
  if (!m) {
    m = { sessions: new Map(), journal: null }
    marks.set(key, m)
  }
  let sessions: SessionFile[] = []
  if (r) {
    try {
      sessions = listSessions(projectDir(r, key))
    } catch {
      /* no record folder yet: the first run creates it */
    }
  }
  const seen = new Set<string>()
  const out: WatchKind[] = []
  for (const s of sessions) {
    seen.add(s.id)
    const mine = byRoom.has(s.id) // run by an AI Hub room: the room already tells about it
    let mark = m.sessions.get(s.id)
    if (!mark) {
      if (first || mine) {
        // old sessions are not read at all; recent ones only to know whether they are still running
        const recent = !mine && now - s.mtimeMs < cfg.giveUpHours * 3_600_000
        m.sessions.set(s.id, baseline(s.size, s.mtimeMs, recent ? judge(tailOfFile(s), now - s.mtimeMs, cfg) : 'done'))
        continue
      }
      if (hubRunsIn(key)) continue // probably that room's new session: decided at a later look
      out.push('started')
      mark = { size: s.size, mtime: s.mtimeMs, running: true, stalledSent: false }
      m.sessions.set(s.id, mark)
    }
    if (mine) {
      m.sessions.set(s.id, baseline(s.size, s.mtimeMs, 'done'))
      continue
    }
    const changed = mark.size !== s.size || mark.mtime !== s.mtimeMs
    if (!changed && !mark.running) continue // nothing to learn: the file is not read
    const tail = tailOfFile(s) // cached by size + time: an unchanged file is not read again
    const kind = step(mark, s.size, s.mtimeMs, tail, judge(tail, now - s.mtimeMs, cfg))
    if (kind) out.push(kind)
  }
  for (const id of m.sessions.keys()) if (!seen.has(id)) m.sessions.delete(id)

  // journal file: size only; the added bytes are read once to skip blank-only changes
  if (f.journal) {
    const d = resolveDoc(f.folder, f.journal)
    const size = 'error' in d ? 0 : d.size
    if (!m.journal || m.journal.rel !== f.journal || first) m.journal = { rel: f.journal, size }
    else {
      if (!('error' in d) && size > m.journal.size && grewWithText(d, m.journal.size)) out.push('journal')
      m.journal.size = size
    }
  } else m.journal = null

  // a loop script ends one run and starts the next within the same look: tell the end first
  const ORDER: WatchKind[] = ['finished', 'stalled', 'started', 'journal']
  for (const kind of ORDER) for (const k of out) if (k === kind) emit(key, name, kind)
}

function pollOnce(cfg: WatchConfig): void {
  const wanted = new Map<string, WatchFolderCfg>()
  for (const f of cfg.folders) {
    if (!f.notify) continue
    const key = encodeKey(f.folder)
    if (isKey(key)) wanted.set(key, f)
  }
  for (const k of [...marks.keys()]) if (!wanted.has(k)) marks.delete(k)
  if (!wanted.size) return
  const r = realRoot(root())
  const byRoom = roomSessions()
  for (const [key, f] of wanted) {
    try {
      checkFolder(key, f, cfg, r, byRoom)
    } catch {
      /* one folder failing never stops the others */
    }
  }
}

function tick(): void {
  timer = null
  if (stopped) return
  let seconds = 30
  try {
    const cfg = config()
    seconds = cfg.pollSeconds
    pollOnce(cfg)
  } catch {
    /* tried again at the next look */
  }
  if (stopped) return
  timer = setTimeout(tick, seconds * 1000)
  timer.unref?.()
}

/** look now (settings changed) and restart the wait */
function kick(): void {
  if (stopped) return
  if (timer) clearTimeout(timer)
  tick()
}

export function registerWatchIpc(): void {
  handle('cc:watchList', () => list())
  handle('cc:watchRead', (req) => read(req as { key?: unknown; sessionId?: unknown; offset?: unknown } | undefined))
  handle('cc:watchStatus', (req) => status(req as { key?: unknown } | undefined))
  handle('cc:watchSetNotify', (req) => setNotify(req as { key?: unknown; on?: unknown } | undefined))

  unsub = [
    hubEvents.on('cc:run-start', ({ roomId }) => hubRunning.add(roomId)),
    hubEvents.on('cc:run-end', ({ roomId }) => hubRunning.delete(roomId))
  ]
  // the first look only takes the baseline (what already exists at app start is never told)
  timer = setTimeout(tick, 5000)
  timer.unref?.()
}

export function disposeWatch(): void {
  stopped = true
  if (timer) clearTimeout(timer)
  timer = null
  for (const off of unsub) off()
  unsub = []
  marks.clear()
}

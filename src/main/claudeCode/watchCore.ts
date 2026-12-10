// [cc/watch] 자동 실행 보기, pure parts (no electron, no fs: testable with plain node).
// Turns lines of a Claude Code session record (<config>/projects/<key>/<session>.jsonl) into screen items,
// finds the real work folder, judges 진행 중 / 끝남 / 오래 멈춤, and checks the ids / relative paths that
// decide which file main may read. Reading only: nothing here builds a path to write to.
import type { CcWatchItem, CcWatchState } from '../../shared/ipc'

// ---------- ids and paths ----------

const KEY_RE = /^[A-Za-z0-9_-]{1,255}$/
const SID_RE = /^[A-Za-z0-9_-]{1,80}$/

/** folder name under projects: letters, digits, - and _ only (so never '.', '..', a separator or a drive) */
export const isKey = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v)
export const isSessionId = (v: unknown): v is string => typeof v === 'string' && SID_RE.test(v)

/** How Claude Code names a project folder: every character that is not a letter or digit becomes '-'. */
export const encodeKey = (folder: string): string => folder.replace(/[^A-Za-z0-9]/g, '-')

/** same folder written in two ways (slashes, trailing separator, letter case on Windows) */
export const normFolder = (p: string): string =>
  p
    .trim()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()

/** last part of a folder path, for display */
export const folderName = (p: string): string => {
  const parts = p.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? p
}

/**
 * A relative path from the settings (status / journal file), as its parts. null = refused:
 * absolute, a drive or stream (':'), '..' or '.', empty parts, odd characters, too long.
 */
export function safeRelParts(v: unknown): string[] | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s || s.length > 260) return null
  if (/^[\\/]/.test(s) || s.includes(':')) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f<>"|?*]/.test(s)) return null
  const parts = s.split(/[\\/]/)
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.endsWith(' ') || p.endsWith('.')) return null
  }
  return parts
}

/** true when target (already made real / absolute by the caller) is root itself or below it */
export function isInside(root: string, target: string, sep: string, ignoreCase: boolean): boolean {
  const r = ignoreCase ? root.toLowerCase() : root
  const t = ignoreCase ? target.toLowerCase() : target
  if (t === r) return true
  return t.startsWith(r.endsWith(sep) ? r : r + sep)
}

const TEXT_EXT = new Set(['md', 'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'csv', 'ini', 'toml'])
/** status / journal files: text kinds only, by the file name */
export const isTextName = (name: string): boolean => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name)
  return !!m && TEXT_EXT.has(m[1].toLowerCase())
}

// ---------- settings ----------

export interface WatchFolderCfg {
  /** real folder path as the person wrote it */
  folder: string
  status?: string
  journal?: string
  notify: boolean
}

export interface WatchConfig {
  days: number
  stallMinutes: number
  pollSeconds: number
  viewPollSeconds: number
  /** a run that waits longer than this is taken as ended (never 'stalled' for days) */
  giveUpHours: number
  folders: WatchFolderCfg[]
  /** status / journal files looked for by themselves in a folder that has no entry of its own (first one found) */
  autoStatus: string[]
  autoJournal: string[]
}

const relList = (v: unknown): string[] | null =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => !!safeRelParts(x) && isTextName((x as string).trim()))
        .map((x) => x.trim())
        .slice(0, 12)
    : null

const FOLDERS_MAX = 200

const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function cleanFolder(v: unknown): WatchFolderCfg | null {
  const o = obj(v)
  const folder = typeof o.folder === 'string' ? o.folder.trim() : ''
  // a full Windows path (C:\..., \\server\share\...) or a POSIX one; relative paths are refused
  if (!folder || folder.length > 400 || !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(folder)) return null
  const f: WatchFolderCfg = { folder, notify: o.notify === true }
  if (safeRelParts(o.status)) f.status = (o.status as string).trim()
  if (safeRelParts(o.journal)) f.journal = (o.journal as string).trim()
  return f
}

/** defaults (config/watch.default.json) + the user file; a user folder entry replaces a default one of the same folder */
export function mergeConfig(defaults: unknown, user: unknown): WatchConfig {
  const d = obj(defaults)
  const u = obj(user)
  const pick = (k: string, lo: number, hi: number, hard: number): number => num(u[k], lo, hi, num(d[k], lo, hi, hard))
  const byFolder = new Map<string, WatchFolderCfg>()
  for (const src of [d.folders, u.folders]) {
    if (!Array.isArray(src)) continue
    for (const raw of src.slice(0, FOLDERS_MAX)) {
      const f = cleanFolder(raw)
      if (f) byFolder.set(normFolder(f.folder), f)
    }
  }
  return {
    days: pick('days', 1, 60, 7),
    stallMinutes: pick('stallMinutes', 1, 1440, 15),
    pollSeconds: pick('pollSeconds', 10, 3600, 30),
    viewPollSeconds: pick('viewPollSeconds', 2, 60, 3),
    giveUpHours: pick('giveUpHours', 1, 168, 6),
    folders: [...byFolder.values()].slice(0, FOLDERS_MAX),
    autoStatus: relList(u.autoStatus) ?? relList(d.autoStatus) ?? [],
    autoJournal: relList(u.autoJournal) ?? relList(d.autoJournal) ?? []
  }
}

/** the settings entry of a project folder: by the key Claude Code would make from it, or by the recorded cwd */
export function folderCfgFor(cfg: WatchConfig, key: string, cwd: string): WatchFolderCfg | undefined {
  const n = cwd ? normFolder(cwd) : ''
  return cfg.folders.find((f) => encodeKey(f.folder) === key || (!!n && normFolder(f.folder) === n))
}

/** the user file's folders array with one folder's notify changed (other fields and entries kept as they are) */
export function withNotify(userFolders: unknown, folder: string, key: string, on: boolean): Record<string, unknown>[] {
  const list = (Array.isArray(userFolders) ? userFolders : []).filter((x) => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, unknown>[]
  const n = normFolder(folder)
  const same = (o: Record<string, unknown>): boolean =>
    typeof o.folder === 'string' && (normFolder(o.folder) === n || encodeKey(o.folder.trim()) === key)
  if (list.some(same)) return list.map((o) => (same(o) ? { ...o, notify: on } : o))
  return [...list, { folder, notify: on }]
}

// ---------- lines ----------

export interface RawLine {
  text: string
  /** byte offset in the file just after this line's newline */
  end: number
}

/**
 * Complete lines of a chunk read at byte offset `base`. A last part without a newline is left for the next
 * read (the writer may be in the middle of it). `consumed` = bytes used up to the last newline.
 */
export function splitLines(buf: Uint8Array, base: number, maxLines = Infinity): { lines: RawLine[]; consumed: number } {
  const dec = new TextDecoder('utf-8')
  const lines: RawLine[] = []
  let start = 0
  let consumed = 0
  for (let i = 0; i < buf.length && lines.length < maxLines; i++) {
    if (buf[i] !== 0x0a) continue
    let stop = i
    if (stop > start && buf[stop - 1] === 0x0d) stop--
    if (stop > start) lines.push({ text: dec.decode(buf.subarray(start, stop)), end: base + i + 1 })
    start = i + 1
    consumed = start
  }
  return { lines, consumed }
}

export interface ItemLimits {
  user: number
  assistant: number
  tool: number
  result: number
}

export const DEFAULT_LIMITS: ItemLimits = { user: 8000, assistant: 20000, tool: 240, result: 600 }

type Json = Record<string, unknown>

function parse(line: string): Json | null {
  if (!line || line[0] !== '{') return null
  try {
    const o = JSON.parse(line) as unknown
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Json) : null
  } catch {
    return null
  }
}

function cut(text: string, max: number): { text: string; cut: boolean } {
  const chars = [...text]
  if (chars.length <= max) return { text, cut: false }
  return { text: `${chars.slice(0, max).join('')}…`, cut: true }
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** the field of a tool input that says most in one line */
const SUMMARY_KEYS = ['command', 'file_path', 'path', 'notebook_path', 'pattern', 'query', 'url', 'description', 'prompt', 'skill', 'subject', 'name']

export function toolSummary(input: unknown, max = DEFAULT_LIMITS.tool): string {
  const o = obj(input)
  for (const k of SUMMARY_KEYS) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return cut(oneLine(v), max).text
  }
  const keys = Object.keys(o)
  if (!keys.length) return ''
  try {
    return cut(oneLine(JSON.stringify(o)), max).text
  } catch {
    return keys.join(', ')
  }
}

/** last two parts of a path: enough to tell which file, short enough for one line */
const shortPath = (p: string): string => p.split(/[\\/]+/).filter(Boolean).slice(-2).join('\\')

/**
 * A tool call in plain words for a person who does not know the tool names: what was done (label) and to what
 * (text). Unknown tools keep their own name and the most telling input field.
 */
export function toolPlain(name: string, input: unknown, max = DEFAULT_LIMITS.tool): { label: string; text: string } {
  const o = obj(input)
  const s = (k: string): string => (typeof o[k] === 'string' ? oneLine(o[k] as string) : '')
  const out = (label: string, text: string): { label: string; text: string } => ({ label, text: cut(text, max).text })
  const file = shortPath(s('file_path') || s('path') || s('notebook_path'))
  switch (name) {
    case 'Read':
      return out('파일 읽기', file)
    case 'Write':
      return out('파일 새로 쓰기', file)
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return out('파일 고치기', file)
    case 'Glob':
      return out('파일 찾기', s('pattern'))
    case 'Grep':
      return out('글자 찾기', [s('pattern'), s('path') && `(${shortPath(s('path'))})`].filter(Boolean).join(' '))
    case 'Bash':
    case 'PowerShell': {
      // the run's own one-line description says what the command is for; the command itself follows
      const d = s('description')
      const c = s('command')
      return out('명령 실행', d && c ? `${d} · ${c}` : d || c)
    }
    case 'Task':
    case 'Agent':
      return out('보조 Agent 에게 맡기기', [s('subagent_type'), s('description')].filter(Boolean).join(' · ') || s('prompt'))
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return out('할 일 목록 정리', s('subject') || s('description'))
    case 'WebFetch':
      return out('웹 페이지 읽기', s('url'))
    case 'WebSearch':
      return out('웹 검색', s('query'))
    case 'Skill':
      return out('스킬 사용', s('skill'))
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(name)
      if (m) return out(`연결 도구 (${m[1]})`, [m[2], toolSummary(input, max)].filter(Boolean).join(' · '))
      return out(name || '도구', toolSummary(input, max))
    }
  }
}

/** leading "- key: value" lines of a status file (before its first "## " heading): the "지금" line of the screen */
export function statusFields(text: string, maxFields = 8, maxValue = 400): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s/.test(line)) break
    const m = /^\s*[-*]\s+([A-Za-z0-9_가-힣 ]{1,40}?)\s*:\s*(.+)$/.exec(line)
    if (!m) continue
    out.push({ key: m[1].trim(), value: cut(m[2].trim(), maxValue).text })
    if (out.length >= maxFields) break
  }
  return out
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const out: string[] = []
  for (const b of content) {
    const o = obj(b)
    if (o.type === 'text' && typeof o.text === 'string') out.push(o.text)
    else if (o.type === 'image') out.push('[그림]')
    else if (typeof o.type === 'string') out.push(`[${o.type}]`)
  }
  return out.join('\n')
}

/** text the CLI adds by itself around a person's message (not something the person wrote) */
const INJECTED_RE = /^\s*<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|command-name|command-message|task-notification)\b/

const timeOf = (o: Json): number | null => {
  if (typeof o.timestamp !== 'string') return null
  const t = Date.parse(o.timestamp)
  return Number.isFinite(t) ? t : null
}

const isTalk = (o: Json): boolean => (o.type === 'user' || o.type === 'assistant') && o.isSidechain !== true

/**
 * Screen items of one record line ([] for the many bookkeeping lines). `id` must be unique per line
 * (the caller passes the line's end offset); items of one line get `${id}:${n}`.
 */
export function lineToItems(line: string, id: string, limits: ItemLimits = DEFAULT_LIMITS): CcWatchItem[] {
  const o = parse(line)
  if (!o) return []
  const at = timeOf(o)
  const items: CcWatchItem[] = []
  const push = (it: Omit<CcWatchItem, 'id' | 'at'>): void => {
    items.push({ id: `${id}:${items.length}`, at, ...it })
  }
  if (o.type === 'system') {
    // only what a person needs to know: an API error line
    if (o.subtype === 'api_error' || o.level === 'error') {
      const raw = typeof o.content === 'string' ? o.content : obj(obj(o.error).error).message
      const c = cut(typeof raw === 'string' && raw.trim() ? raw : '오류가 기록됐어요.', limits.result)
      push({ kind: 'error', text: c.text, ...(c.cut ? { cut: true } : {}) })
    } else if (o.subtype === 'compact_boundary') {
      push({ kind: 'note', text: '대화가 길어져서 앞부분을 요약하고 이어 갔어요.' })
    }
    return items
  }
  if (!isTalk(o) || o.isMeta === true) return items
  const msg = obj(o.message)
  const content = msg.content
  if (o.type === 'user') {
    if (o.isCompactSummary === true) {
      push({ kind: 'note', text: '대화가 길어져서 앞부분을 요약하고 이어 갔어요.' })
      return items
    }
    const say = (text: string): void => {
      if (!text.trim() || INJECTED_RE.test(text)) return
      const c = cut(text.trim(), limits.user)
      push({ kind: 'user', text: c.text, ...(c.cut ? { cut: true } : {}) })
    }
    if (typeof content === 'string') say(content)
    else if (Array.isArray(content)) {
      for (const b of content) {
        const blk = obj(b)
        if (blk.type === 'text' && typeof blk.text === 'string') say(blk.text)
        else if (blk.type === 'image') push({ kind: 'user', text: '[그림]' })
        else if (blk.type === 'tool_result') {
          const c = cut(resultText(blk.content).trim(), limits.result)
          push({
            kind: 'result',
            text: c.text,
            ...(typeof blk.tool_use_id === 'string' ? { toolId: blk.tool_use_id.slice(0, 80) } : {}),
            ...(blk.is_error === true ? { isError: true } : {}),
            ...(c.cut ? { cut: true } : {})
          })
        }
      }
    }
    return items
  }
  // assistant
  const apiError = o.isApiErrorMessage === true
  if (Array.isArray(content)) {
    for (const b of content) {
      const blk = obj(b)
      if (blk.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
        const c = cut(blk.text, apiError ? limits.result : limits.assistant)
        push({ kind: apiError ? 'error' : 'assistant', text: c.text, ...(c.cut ? { cut: true } : {}) })
      } else if (blk.type === 'tool_use') {
        const plain = toolPlain(typeof blk.name === 'string' ? blk.name.slice(0, 80) : '', blk.input, limits.tool)
        push({
          kind: 'tool',
          tool: plain.label,
          text: plain.text,
          ...(typeof blk.id === 'string' ? { toolId: blk.id.slice(0, 80) } : {})
        })
      }
      // thinking blocks are not shown
    }
  }
  return items
}

/** the work folder written in a line (most lines of a session carry cwd), null = none */
export function lineCwd(line: string): string | null {
  if (!line.includes('"cwd"')) return null
  const o = parse(line)
  const c = o?.cwd
  return typeof c === 'string' && c.trim() && c.length <= 400 ? c : null
}

/** where the run was started (entrypoint field: cli, claude-vscode, sdk-ts, …), null = none */
export function lineEntry(line: string): string | null {
  if (!line.includes('"entrypoint"')) return null
  const e = parse(line)?.entrypoint
  return typeof e === 'string' && /^[\w.-]{1,40}$/.test(e) ? e : null
}

/** <session>/subagents/agent-<id>.meta.json -> what the person sees; null = not such a file */
export function parseAgentMeta(text: string): { type: string; desc: string; finished: boolean } | null {
  const o = parse(text.replace(/^﻿/, '').trim())
  if (!o) return null
  const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  return { type: str(o.agentType, 60), desc: str(o.description, 200), finished: o.finished === true }
}

/** agent-<id>.meta.json -> id, '' = another file */
export function agentIdOf(fileName: string): string {
  const m = /^agent-([A-Za-z0-9_-]{1,64})\.meta\.json$/.exec(fileName)
  return m ? m[1] : ''
}

// ---------- 진행 중 / 끝남 / 오래 멈춤 ----------

/**
 * What the last conversation line says:
 *  done = the AI ended its turn, open = something is still expected (a tool is running, or the AI has to answer),
 *  soft = an answer text without an end mark (older records), none = no conversation line was seen
 */
export type Tail = 'done' | 'open' | 'soft' | 'none'

const ENDED = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal', 'model_context_window_exceeded'])

/** null = not a conversation line (bookkeeping, subagent side chain) */
export function lineTail(line: string): Exclude<Tail, 'none'> | null {
  const o = parse(line)
  if (!o || !isTalk(o) || o.isMeta === true) return null
  const msg = obj(o.message)
  const content = msg.content
  if (o.type === 'user') {
    const text = typeof content === 'string' ? content : Array.isArray(content) ? resultText(content) : ''
    // a command run by Claude Code itself (/login, /model, …): no model call follows. Its output line ends it;
    // the caveat line before it says nothing. (A prompt-type slash command has no output line: it stays open.)
    // Only lines Claude Code wrote itself: no promptId (a message the person sent has one) and the whole text is
    // one such block — so a pasted log that starts with the same tag still counts as a question.
    if (o.promptId === undefined) {
      if (/^\s*<local-command-(stdout|stderr)>[\s\S]*<\/local-command-\1>\s*$/.test(text)) return 'done'
      if (/^\s*<local-command-caveat>[\s\S]*<\/local-command-caveat>\s*$/.test(text)) return null
    }
    return /^\s*\[Request interrupted by user/.test(text) ? 'done' : 'open'
  }
  if (o.isApiErrorMessage === true) return 'done'
  const blocks = Array.isArray(content) ? content.map(obj) : []
  if (blocks.some((b) => b.type === 'tool_use')) return 'open'
  const stop = msg.stop_reason
  if (typeof stop === 'string') return ENDED.has(stop) ? 'done' : 'open'
  return blocks.some((b) => b.type === 'text') ? 'soft' : 'open'
}

/** tail of the last lines of a file (oldest first) */
export function tailOf(lines: string[]): Tail {
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lineTail(lines[i])
    if (t) return t
  }
  return 'none'
}

/** how long an answer without an end mark (or a file with no conversation line yet) still counts as running */
export const SOFT_RUNNING_MS = 2 * 60_000

export function judge(tail: Tail, ageMs: number, cfg: Pick<WatchConfig, 'stallMinutes' | 'giveUpHours'>): CcWatchState {
  if (tail === 'done') return 'done'
  if (tail === 'soft' || tail === 'none') return ageMs < SOFT_RUNNING_MS ? 'running' : 'done'
  if (ageMs < cfg.stallMinutes * 60_000) return 'running'
  return ageMs < cfg.giveUpHours * 3_600_000 ? 'stalled' : 'done'
}

// ---------- 소식 감지 (one session, one look) ----------

export interface SessionMark {
  size: number
  mtime: number
  /** judged as running at the last look */
  running: boolean
  /** 'stalled' was already told for this quiet period */
  stalledSent: boolean
}

export type WatchKind = 'started' | 'finished' | 'stalled' | 'journal'

/** first look at a session (app start, or 소식 받기 just switched on): remember only, never an event */
export function baseline(size: number, mtime: number, state: CcWatchState): SessionMark {
  return { size, mtime, running: state === 'running', stalledSent: state === 'stalled' }
}

/**
 * Next look at a known session. `tail` / `state` are of the file as it is now. Returns the event to send (or null)
 * and changes `mark`. A session that only ran out of patience (open for giveUpHours) ends without an event.
 */
export function step(mark: SessionMark, size: number, mtime: number, tail: Tail, state: CcWatchState): WatchKind | null {
  if (mark.size !== size || mark.mtime !== mtime) {
    mark.size = size
    mark.mtime = mtime
    mark.stalledSent = false
  }
  if (state === 'running') {
    mark.running = true
    return null
  }
  if (state === 'done') {
    const was = mark.running
    mark.running = false
    mark.stalledSent = false
    return was && tail !== 'open' ? 'finished' : null
  }
  if (mark.running && !mark.stalledSent) {
    mark.stalledSent = true
    return 'stalled'
  }
  return null
}

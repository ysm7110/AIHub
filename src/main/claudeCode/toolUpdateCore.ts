// [cc/toolUpdate] AI 도구 자동 업데이트 + 업데이트 소식: pure helpers (no Electron, no child_process, no network) so
// they can be tested without the app. Version reading, "may we update now?", change-log slicing, the summary
// prompt, settings / state parsing and the install flow (its runner is passed in: tests use a fake).
// Electron / process / network side: ./toolUpdate.ts. Modeled on ./unityUpdateCore.ts (whose helpers are reused).
import { compareVersions, isNewer, isVersion, localDay } from './unityUpdateCore'

export { compareVersions, isNewer, isVersion, localDay }

export type ToolId = 'claude' | 'codex' | 'antigravity'
export type InstallTool = 'claude' | 'codex'
export const TOOL_IDS: ToolId[] = ['claude', 'codex', 'antigravity']
export const TOOL_LABEL: Record<ToolId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// ---------- versions ----------

/** first "1.2.3" (+ optional -pre) in a `--version` answer: "2.1.322 (Claude Code)", "codex-cli 0.167.2" */
export function versionIn(stdout: string): string {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]{1,40})?)/.exec(stdout)
  return m ? m[1] : ''
}

/** `npm view <pkg> version` -> "0.174.0" ('' = unreadable) */
export function parseNpmVersion(stdout: string): string {
  const line = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
    .pop()
  return line && isVersion(line) ? line.replace(/^v/, '') : ''
}

/** `npm view @anthropic-ai/claude-code dist-tags --json` + the channel of ~/.claude/settings.json
 *  (autoUpdatesChannel: 'latest' | 'stable'; anything else = latest) */
export function pickDistTag(stdout: string, channel: string): string {
  let j: unknown
  try {
    j = JSON.parse(stdout)
  } catch {
    return ''
  }
  if (!isObj(j)) return ''
  const want = channel === 'stable' ? 'stable' : 'latest'
  const v = str(j[want], 60) || str(j.latest, 60)
  return isVersion(v) ? v : ''
}

/** autoUpdatesChannel from the text of ~/.claude/settings.json ('' = not set / unreadable) */
export function channelOf(settingsText: string): string {
  try {
    const j = JSON.parse(settingsText.replace(/^﻿/, '')) as unknown
    const c = isObj(j) ? str(j.autoUpdatesChannel, 20) : ''
    return c === 'stable' || c === 'latest' ? c : ''
  } catch {
    return ''
  }
}

/** `npm view @openai/codex versions --json` -> plain releases (no -alpha / -win32-x64 builds) in (from, to],
 *  newest first, at most `max`. skipped = how many more there were. */
export function stableBetween(versionsJson: string, from: string, to: string, max: number): { list: string[]; skipped: number } {
  let j: unknown
  try {
    j = JSON.parse(versionsJson)
  } catch {
    return { list: [], skipped: 0 }
  }
  const all = (Array.isArray(j) ? j : typeof j === 'string' ? [j] : []).filter(
    (v): v is string => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)
  )
  const inRange = [...new Set(all)]
    .filter((v) => compareVersions(v, to) <= 0 && (!isVersion(from) || compareVersions(v, from) > 0))
    .sort((a, b) => compareVersions(b, a))
  return { list: inRange.slice(0, max), skipped: Math.max(0, inRange.length - max) }
}

/** Does this codex.exe belong to the npm global install? (exe inside `npm root -g`, under @openai) */
export function isNpmGlobalExe(exe: string, npmRoot: string): boolean {
  if (!exe || !npmRoot) return false
  const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  const e = norm(exe)
  const r = norm(npmRoot)
  return e.startsWith(`${r}\\`) && e.slice(r.length).startsWith('\\@openai\\')
}

/** `tasklist /FO CSV /NH`: how many processes of these images run (only CSV rows starting with a wanted image
 *  name count; the rest of the output may be localized) */
export function countTasks(stdout: string, images: string | string[]): number {
  const want = (Array.isArray(images) ? images : [images]).map((i) => `"${i.toLowerCase()}",`)
  return stdout.split(/\r?\n/).filter((l) => {
    const t = l.trim().toLowerCase()
    return want.some((w) => t.startsWith(w))
  }).length
}

// ---------- change logs ----------

/** Claude Code CHANGELOG.md: the "## <version>" sections in (from, to] (from '' = only `to`), newest first.
 *  text is capped at maxChars (cut at a line end). */
export function changelogSection(md: string, from: string, to: string, maxChars: number): { versions: string[]; text: string } {
  const lines = md.split(/\r?\n/)
  const out: string[] = []
  const versions: string[] = []
  let take = false
  for (const line of lines) {
    const h = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\]?/.exec(line)
    if (h) {
      const v = h[1]
      take = compareVersions(v, to) <= 0 && (isVersion(from) ? compareVersions(v, from) > 0 : compareVersions(v, to) === 0)
      if (take) versions.push(v)
    } else if (/^#\s/.test(line)) take = false
    if (take) out.push(line)
  }
  return { versions, text: capText(out.join('\n').trim(), maxChars) }
}

/** newest "## x.y.z" heading of CHANGELOG.md (fallback for "latest" when npm is missing) */
export function newestInChangelog(md: string): string {
  const m = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/m.exec(md)
  return m ? m[1] : ''
}

/** one GitHub release (api.github.com/repos/<o>/<r>/releases/tags/<tag>) -> its notes ('' = none) */
export function releaseBody(json: string): { tag: string; body: string } {
  try {
    const j = JSON.parse(json) as unknown
    if (!isObj(j)) return { tag: '', body: '' }
    return { tag: str(j.tag_name, 80), body: typeof j.body === 'string' ? j.body.slice(0, 60_000) : '' }
  } catch {
    return { tag: '', body: '' }
  }
}

/** "{v}" -> version, only a plain version (it goes into a URL path) */
export function tagFor(pattern: string, version: string): string {
  return /^\d+\.\d+\.\d+$/.test(version) ? pattern.replace('{v}', version) : ''
}

export function capText(s: string, max: number): string {
  if (s.length <= max) return s
  const cut = s.lastIndexOf('\n', max)
  return `${s.slice(0, cut > max * 0.6 ? cut : max)}\n…(뒷부분 생략)`
}

// ---------- summary ----------

/** fills {tool} {from} {to} {notes} of the prompt lines from config (notes last: a note cannot inject a placeholder) */
export function summaryPrompt(lines: string[], tool: string, from: string, to: string, notes: string): string {
  return lines
    .join('\n')
    .replace(/\{tool\}/g, tool)
    .replace(/\{from\}/g, from || '(이전 버전 모름)')
    .replace(/\{to\}/g, to)
    .replace(/\{notes\}/g, () => notes)
}

/** the model's answer: no code fences around everything, trimmed, capped */
export function cleanSummary(s: string, max = 4000): string {
  const t = s
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, '$1')
    .trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** summary model from config: 'haiku' or a claude-haiku-* slug only (a cheap model; nothing else is sent) */
export function okSummaryModel(m: string): boolean {
  return m === 'haiku' || /^claude-haiku-[0-9a-z.-]{1,40}$/.test(m)
}

// ---------- "may we update now?" ----------

export interface ToolBusyInput {
  /** Claude Code / Codex runs going on in rooms (chat, AI 회의, 예약, 비교, 캐시 유지 — all are runs) */
  runs: number
  /** 자동 교차 검토 going on */
  reviews: number
  /** short small-model questions (요약, 쉬운 말 풀이 …) going on */
  smallAsks: number
  /** processes of this tool's exe on the PC (Codex only: npm can not replace a running codex.exe; 도우미 MCP and
   *  terminals count too). -1 = not checked */
  processes: number
}

/** '' = nothing uses the tool now; otherwise a Korean reason ("기다리는 중: …") */
export function toolBusyReason(b: ToolBusyInput): string {
  if (b.runs > 0) return 'AI 가 방에서 일하는 중이에요.'
  if (b.reviews > 0) return '자동 교차 검토가 진행 중이에요.'
  if (b.smallAsks > 0) return '앱이 짧은 질문(요약 등)을 하는 중이에요.'
  if (b.processes > 0) return `실행 중인 프로그램이 ${b.processes}개 있어요 (터미널·도우미 포함).`
  return ''
}

export type ToolDecision = 'upToDate' | 'notify' | 'notifyOnly' | 'install' | 'wait' | 'failedToday'

export function decideTool(o: {
  auto: boolean
  /** the app may install this tool (npm global Codex / Claude Code found) */
  canInstall: boolean
  current: string
  latest: string
  failedDay: string
  today: string
  busy: string
}): ToolDecision {
  if (!isNewer(o.latest, o.current)) return 'upToDate'
  if (!o.canInstall) return 'notifyOnly'
  if (!o.auto) return 'notify'
  if (o.failedDay && o.failedDay === o.today) return 'failedToday'
  if (o.busy) return 'wait'
  return 'install'
}

/** a version change seen at a check (an update outside the app, Antigravity updating itself): news only when a
 *  version was recorded before and the new one is higher */
export function changedVersion(lastSeen: string, current: string): boolean {
  return isVersion(lastSeen) && isNewer(current, lastSeen)
}

// ---------- settings ----------

export interface ToolCfg {
  /** claude / codex: install by itself; antigravity: record the version and tell when it changed */
  auto: boolean
}

export interface ToolUpdateConfig {
  enabled: boolean
  startDelaySec: number
  intervalHours: number
  retryBusyMin: number
  installTimeoutSec: number
  tools: Record<ToolId, ToolCfg>
  summarize: boolean
  summaryModel: string
  summaryTimeoutSec: number
  summaryMaxInputChars: number
  summaryPrompt: string[]
  claudeChangelogUrl: string
  codexReleaseUrl: string
  codexTagPattern: string
  codexMaxReleases: number
  newsKeep: number
}

const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def
const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def)
const lines = (v: unknown, def: string[]): string[] =>
  Array.isArray(v) && v.length && v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.slice(0, 2000)).slice(0, 60) : def

/** Only these hosts are fetched (a URL in the user's file cannot point the app anywhere else). */
const URL_HOSTS = new Set(['raw.githubusercontent.com', 'api.github.com'])
export function okUrl(u: string): boolean {
  try {
    const x = new URL(u)
    return x.protocol === 'https:' && URL_HOSTS.has(x.hostname) && !x.username && !x.password
  } catch {
    return false
  }
}

const DEF_PROMPT = [
  '다음은 {tool} 의 {from} → {to} 업데이트 변경 내역(영어 원문)이에요.',
  '코딩을 잘 모르는 Windows 사용자에게 쉬운 한국어로 알려 주세요. 세 부분으로 나눠 짧게 쓰세요:',
  '1) 무엇이 새로 생겼나 (중요한 것 3~6개)',
  '2) AI Hub 에서 어떻게 쓰면 좋은가 (예시 1~2개)',
  '3) 주의할 점 (없으면 "특별히 없어요")',
  '변경 내역에 없는 내용은 지어내지 마세요. 요약만 출력하세요.',
  '',
  '--- 변경 내역 ---',
  '{notes}'
]

export function mergeToolConfig(defaults: unknown, user: unknown): ToolUpdateConfig {
  const d = isObj(defaults) ? defaults : {}
  const u = isObj(user) ? user : {}
  const pick = <T>(k: string, f: (v: unknown, def: T) => T, def: T): T => f(u[k], f(d[k], def))
  const toolOf = (id: ToolId): ToolCfg => {
    const dt = isObj(d.tools) && isObj(d.tools[id]) ? (d.tools[id] as Record<string, unknown>) : {}
    const ut = isObj(u.tools) && isObj(u.tools[id]) ? (u.tools[id] as Record<string, unknown>) : {}
    return { auto: bool(ut.auto, bool(dt.auto, true)) }
  }
  const model = pick('summaryModel', (v, def: string) => (typeof v === 'string' && okSummaryModel(v.trim()) ? v.trim() : def), 'haiku')
  const url = (k: string, def: string): string => pick(k, (v, df: string) => (typeof v === 'string' && okUrl(v.trim()) ? v.trim() : df), def)
  return {
    enabled: pick('enabled', bool, true),
    startDelaySec: pick('startDelaySec', (v, df: number) => int(v, df, 30, 3600), 180),
    intervalHours: pick('intervalHours', (v, df: number) => int(v, df, 1, 24 * 30), 24),
    retryBusyMin: pick('retryBusyMin', (v, df: number) => int(v, df, 1, 24 * 60), 30),
    installTimeoutSec: pick('installTimeoutSec', (v, df: number) => int(v, df, 30, 3600), 600),
    tools: { claude: toolOf('claude'), codex: toolOf('codex'), antigravity: toolOf('antigravity') },
    summarize: pick('summarize', bool, true),
    summaryModel: model,
    summaryTimeoutSec: pick('summaryTimeoutSec', (v, df: number) => int(v, df, 15, 600), 90),
    summaryMaxInputChars: pick('summaryMaxInputChars', (v, df: number) => int(v, df, 2000, 100_000), 24_000),
    summaryPrompt: pick('summaryPrompt', lines, DEF_PROMPT),
    claudeChangelogUrl: url('claudeChangelogUrl', 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md'),
    codexReleaseUrl: url('codexReleaseUrl', 'https://api.github.com/repos/openai/codex/releases/tags/{tag}'),
    codexTagPattern: pick('codexTagPattern', (v, df: string) => (typeof v === 'string' && /^[A-Za-z0-9._-]{0,20}\{v\}[A-Za-z0-9._-]{0,20}$/.test(v) ? v : df), 'rust-v{v}'),
    codexMaxReleases: pick('codexMaxReleases', (v, df: number) => int(v, df, 1, 20), 8),
    newsKeep: pick('newsKeep', (v, df: number) => int(v, df, 1, 30), 8)
  }
}

// ---------- state (userData/tool-update.json) ----------

export interface ToolResult {
  at: number
  ok: boolean
  manual: boolean
  from: string
  to: string
  error: string
}

export interface ToolState {
  lastCheckAt: number | null
  current: string
  latest: string
  checkError: string
  failedDay: string
  /** the version a news item was last made for / first seen (news when the current one is higher) */
  lastSeen: string
  /** "새 버전 있음" toast already shown for this latest (Codex not from npm) */
  toldLatest: string
  lastResult: ToolResult | null
}

export interface NewsItem {
  id: string
  tool: ToolId
  from: string
  to: string
  at: number
  /** Korean summary ('' = none: notes are shown as they are) */
  summary: string
  /** why there is no summary ('' = there is one / not needed) */
  summaryNote: string
  /** original notes (English), capped */
  notes: string
  notesUrl: string
  versions: string[]
  /** updated by the app (false = found changed: outside the app / by itself) */
  byApp: boolean
}

export interface ToolUpdateState {
  lastCheckAt: number | null
  tools: Record<ToolId, ToolState>
  news: NewsItem[]
}

export const emptyTool = (): ToolState => ({
  lastCheckAt: null,
  current: '',
  latest: '',
  checkError: '',
  failedDay: '',
  lastSeen: '',
  toldLatest: '',
  lastResult: null
})

export const emptyToolState = (): ToolUpdateState => ({
  lastCheckAt: null,
  tools: { claude: emptyTool(), codex: emptyTool(), antigravity: emptyTool() },
  news: []
})

const ver = (v: unknown): string => {
  const s = str(v, 60)
  return isVersion(s) ? s : ''
}
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(str(v, 10)) ? str(v, 10) : '')
export const NEWS_ID_RE = /^[a-z]{1,12}-[0-9a-z.-]{1,60}-\d{1,15}$/

function parseTool(raw: unknown): ToolState {
  const s = emptyTool()
  if (!isObj(raw)) return s
  s.lastCheckAt = num(raw.lastCheckAt)
  s.current = ver(raw.current)
  s.latest = ver(raw.latest)
  s.checkError = str(raw.checkError, 300)
  s.failedDay = day(raw.failedDay)
  s.lastSeen = ver(raw.lastSeen)
  s.toldLatest = ver(raw.toldLatest)
  const r = raw.lastResult
  if (isObj(r) && num(r.at) !== null) {
    s.lastResult = { at: num(r.at)!, ok: r.ok === true, manual: r.manual === true, from: ver(r.from), to: ver(r.to), error: str(r.error, 300) }
  }
  return s
}

function parseNews(raw: unknown): NewsItem | null {
  if (!isObj(raw)) return null
  const id = str(raw.id, 100)
  const tool = TOOL_IDS.find((t) => t === raw.tool)
  const at = num(raw.at)
  if (!NEWS_ID_RE.test(id) || !tool || at === null) return null
  const url = str(raw.notesUrl, 300)
  return {
    id,
    tool,
    from: ver(raw.from),
    to: ver(raw.to),
    at,
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 6000) : '',
    summaryNote: str(raw.summaryNote, 300),
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 60_000) : '',
    notesUrl: /^https:\/\//.test(url) ? url : '',
    versions: Array.isArray(raw.versions) ? raw.versions.map(ver).filter(Boolean).slice(0, 40) : [],
    byApp: raw.byApp === true
  }
}

/** checked field by field: a broken / edited file never breaks the app */
export function parseToolState(raw: unknown): ToolUpdateState {
  const s = emptyToolState()
  if (!isObj(raw)) return s
  s.lastCheckAt = num(raw.lastCheckAt)
  const t = isObj(raw.tools) ? raw.tools : {}
  for (const id of TOOL_IDS) s.tools[id] = parseTool(t[id])
  s.news = (Array.isArray(raw.news) ? raw.news : []).map(parseNews).filter((n): n is NewsItem => !!n).slice(0, 30)
  return s
}

export const newsId = (tool: ToolId, to: string, at: number): string => `${tool}-${(to || 'x').toLowerCase()}-${at}`

/** newest first, at most keep; the same tool+version is kept once (the newer item wins) */
export function addNews(list: NewsItem[], item: NewsItem, keep: number): NewsItem[] {
  return [item, ...list.filter((n) => !(n.tool === item.tool && n.to === item.to))].slice(0, keep)
}

// ---------- install flow (runner passed in) ----------

export interface ToolProc {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  startError?: string
}

export interface ToolFlowDeps {
  /** the install command (claude update / npm i -g @openai/codex@latest) */
  install: () => Promise<ToolProc>
  /** drop the exe / version caches and read the version again ('' = not found / unreadable) */
  readVersionFresh: () => Promise<string>
  now: () => number
  manual: boolean
}

function lastLines(r: ToolProc): string {
  const t = `${r.stderr}\n${r.stdout}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^npm (warn|notice)/i.test(l))
  return t.slice(-2).join(' ').slice(0, 240)
}

/** install -> read the version again. Never throws. from = the version before (read by the caller). */
export async function toolInstallFlow(d: ToolFlowDeps, from: string, label: string): Promise<ToolResult> {
  const base: ToolResult = { at: d.now(), ok: false, manual: d.manual, from: isVersion(from) ? from : '', to: '', error: '' }
  try {
    const r = await d.install()
    const to = await d.readVersionFresh()
    base.to = to
    base.at = d.now()
    if (r.startError) return { ...base, error: `업데이트 명령을 실행하지 못했어요: ${r.startError.slice(0, 200)}` }
    if (r.timedOut) return { ...base, error: '업데이트가 시간 안에 끝나지 않았어요.' }
    if (r.code !== 0) {
      const tail = lastLines(r)
      const locked = /EBUSY|EPERM|being used|사용 중|locked/i.test(tail)
      return {
        ...base,
        error: locked
          ? `${label} 파일이 사용 중이라 바꾸지 못했어요. 터미널 등에서 켜 둔 ${label} 를 모두 닫고 [지금 업데이트]를 눌러 주세요.`
          : `업데이트에 실패했어요 (종료 코드 ${r.code ?? '-'})${tail ? `: ${tail}` : '.'}`
      }
    }
    if (!to) return { ...base, error: `업데이트 뒤 ${label} 버전을 읽지 못했어요.` }
    if (base.from && compareVersions(to, base.from) <= 0) {
      return { ...base, error: `업데이트 뒤에도 버전이 그대로예요 (${to}).${lastLines(r) ? ` ${lastLines(r)}` : ''}`.slice(0, 300) }
    }
    return { ...base, ok: true }
  } catch (e) {
    return { ...base, at: d.now(), error: `업데이트 중 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}` }
  }
}

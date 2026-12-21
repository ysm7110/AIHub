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

/** Antigravity's own update manifest (the address the official install script uses). Fixed in code, https only. */
export const AGY_MANIFEST_URLS = {
  x64: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json',
  arm64: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_arm64.json'
} as const

/** the manifest address for this PC's CPU ('' = a CPU Antigravity has no Windows build for) */
export function agyManifestUrl(arch: string): string {
  return arch === 'x64' ? AGY_MANIFEST_URLS.x64 : arch === 'arm64' ? AGY_MANIFEST_URLS.arm64 : ''
}

/** manifest JSON -> its "version" only, and only a plain 1.2.3 ('' = unreadable / odd shape). Nothing else is used. */
export function parseAgyManifest(text: string): string {
  try {
    const j = JSON.parse(text) as unknown
    const v = isObj(j) ? str(j.version, 40) : ''
    return /^\d+\.\d+\.\d+$/.test(v) ? v : ''
  } catch {
    return ''
  }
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

/**
 * Codex processes that keep the npm install's files locked: only those started from inside `npm root -g`\@openai.
 * Other codex.exe programs (the Codex app's own daemon under ~/.codex/packages, a codex.exe set in settings) do not
 * block `npm i -g`. A path that could not be read (another user's / an elevated process) counts, to be safe.
 */
export function countNpmCodex(exePaths: string[], npmRoot: string): number {
  return exePaths.filter((p) => {
    const e = p.trim().replace(/^\\\\\?\\/, '')
    return !e || isNpmGlobalExe(e, npmRoot)
  }).length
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

/** `agy changelog` output ("1.6.1:" line, then "· ..." items, then older versions) -> the sections above `from`
 *  up to and including `to` (no valid `from`: only `to`). '' text = not found. */
export function agyChangelogSection(out: string, from: string, to: string, maxChars: number): { versions: string[]; text: string } {
  const lines = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/)
  const keep: string[] = []
  const versions: string[] = []
  let take = false
  for (const line of lines) {
    const h = /^\s*v?(\d+\.\d+\.\d+)\s*:\s*$/.exec(line)
    if (h) {
      const v = h[1]
      take = compareVersions(v, to) <= 0 && (isVersion(from) ? compareVersions(v, from) > 0 : compareVersions(v, to) === 0)
      if (take) {
        versions.push(v)
        if (keep.length) keep.push('')
        keep.push(`## ${v}`)
      }
    } else if (take) keep.push(line.trimEnd())
  }
  return { versions, text: capText(keep.join('\n').trim(), maxChars) }
}

/** the message of a manual [지금 업데이트] that can not start now: says how many rooms and what happens next */
export function manualBusyText(why: string, rooms: number, autoOn: boolean): string {
  if (rooms > 0 && why.startsWith('AI 가 방에서')) {
    return `Claude·Codex 방 ${rooms}개가 일하는 중이라 지금은 못 올려요. 끝나면 다시 눌러 주세요.${autoOn ? ' 자동 업데이트가 켜져 있으면 다 끝난 뒤 앱이 올려요.' : ''}`
  }
  return `${why} 끝난 뒤 다시 눌러 주세요.`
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

/** fills {tool} {from} {to} {features} {notes} of the prompt lines from config in one pass (a filled-in text can not
 *  bring in another placeholder) */
export function summaryPrompt(lines: string[], tool: string, from: string, to: string, notes: string, features: string[] = []): string {
  const val: Record<string, string> = {
    tool,
    from: from || '(이전 버전 모름)',
    to,
    notes,
    features: features.length ? features.map((f) => `- ${f}`).join('\n') : '(목록 없음)'
  }
  return lines.join('\n').replace(/\{(tool|from|to|notes|features)\}/g, (_m, k: string) => val[k])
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

export type ToolDecision = 'upToDate' | 'notify' | 'notifyOnly' | 'tooNew' | 'skipped' | 'install' | 'wait' | 'failedToday'

export function decideTool(o: {
  auto: boolean
  /** the app may install this tool (npm global Codex / Claude Code found) */
  canInstall: boolean
  /** auto install refused by another setting (Claude Code's own autoUpdates:false): show + button only */
  autoBlocked?: boolean
  current: string
  latest: string
  /** what an automatic install would put in ('' = nothing old enough / skipped, see targetWhy) */
  target?: string
  targetWhy?: '' | 'tooNew' | 'skipped'
  failedDay: string
  today: string
  busy: string
}): ToolDecision {
  if (!isNewer(o.latest, o.current)) return 'upToDate'
  if (!o.canInstall) return 'notifyOnly'
  if (!o.auto || o.autoBlocked) return 'notify'
  const target = o.target === undefined ? o.latest : o.target
  if (!isNewer(target, o.current)) return o.targetWhy === 'skipped' ? 'skipped' : 'tooNew'
  if (o.failedDay && o.failedDay === o.today) return 'failedToday'
  if (o.busy) return 'wait'
  return 'install'
}

// ---------- 너무 새 버전은 기다리기 (npm `time`) ----------

/** `npm view <pkg> time --json` -> { version: published ms } (created / modified and broken dates dropped) */
export function publishTimes(json: string): Record<string, number> {
  let j: unknown
  try {
    j = JSON.parse(json)
  } catch {
    return {}
  }
  const out: Record<string, number> = {}
  if (!isObj(j)) return out
  for (const [k, v] of Object.entries(j)) {
    if (!isVersion(k) || typeof v !== 'string') continue
    const t = Date.parse(v)
    if (Number.isFinite(t)) out[k] = t
  }
  return out
}

export interface TargetPick {
  /** newest plain release ('' = unknown) */
  latest: string
  latestAt: number | null
  /** newest plain release that is old enough, newer than current and above the skipped one ('' = none) */
  target: string
  /** why there is no target although latest is newer ('' = there is one / nothing newer) */
  why: '' | 'tooNew' | 'skipped'
  /** ms until latest is old enough (0 = already) */
  waitMs: number
}

/** Codex: candidates = plain x.y.z releases from npm time. Claude: one candidate (the channel's dist-tag). */
export function pickTarget(o: {
  candidates: string[]
  times: Record<string, number>
  current: string
  minAgeDays: number
  skipVersion: string
  now: number
}): TargetPick {
  const plain = [...new Set(o.candidates.filter((v) => /^\d+\.\d+\.\d+$/.test(v)))].sort((a, b) => compareVersions(b, a))
  const latest = plain[0] ?? ''
  const latestAt = latest && o.times[latest] ? o.times[latest] : null
  const minMs = Math.max(0, o.minAgeDays) * 86_400_000
  // a version without a known date is treated as old enough only when no waiting is asked for
  const oldEnough = (v: string): boolean => minMs === 0 || (!!o.times[v] && o.now - o.times[v] >= minMs)
  const aboveSkip = (v: string): boolean => !isVersion(o.skipVersion) || compareVersions(v, o.skipVersion) > 0
  const target = plain.find((v) => isNewer(v, o.current) && oldEnough(v) && aboveSkip(v)) ?? ''
  let why: TargetPick['why'] = ''
  if (!target && isNewer(latest, o.current)) why = plain.some((v) => isNewer(v, o.current) && oldEnough(v)) ? 'skipped' : 'tooNew'
  const waitMs = latestAt && minMs ? Math.max(0, latestAt + minMs - o.now) : 0
  return { latest, latestAt, target, why, waitMs }
}

/** "3일 뒤" / "5시간 뒤" / "곧" */
export function waitText(ms: number): string {
  if (ms <= 0) return '곧'
  const h = Math.ceil(ms / 3_600_000)
  return h >= 24 ? `${Math.ceil(h / 24)}일 뒤` : `${h}시간 뒤`
}

/** "나온 지 5시간" / "나온 지 3일" ('' = unknown) */
export function ageText(at: number | null, now: number): string {
  if (!at || at > now) return ''
  const h = Math.floor((now - at) / 3_600_000)
  return h >= 48 ? `나온 지 ${Math.floor(h / 24)}일` : `나온 지 ${h}시간`
}

// ---------- Claude Code's own settings ----------

/** ~/.claude.json: autoUpdates:false (the person turned Claude Code's updates off) and installMethod */
export function claudeUserPrefs(text: string): { autoUpdatesOff: boolean; installMethod: string } {
  try {
    const j = JSON.parse(text.replace(/^﻿/, '')) as unknown
    // unreadable settings = unknown: stay on the safe side (no automatic install, button only)
    if (!isObj(j)) return { autoUpdatesOff: true, installMethod: '' }
    return { autoUpdatesOff: j.autoUpdates === false, installMethod: str(j.installMethod, 30) }
  } catch {
    return { autoUpdatesOff: true, installMethod: '' }
  }
}

/** native install (`claude install <version>` works): ~/.claude.json says so, or the exe is ~/.local/bin/claude.exe */
export function isNativeClaude(exe: string, home: string, installMethod: string): boolean {
  if (installMethod === 'native') return true
  if (installMethod) return false
  const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return !!exe && norm(exe) === norm(`${home}\\.local\\bin\\claude.exe`)
}

// ---------- 연결 부품(SDK) 뒤처짐 ----------

const parts = (v: string): number[] =>
  v
    .replace(/^v/, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((x) => Number.parseInt(x, 10) || 0)

/** Codex SDK and CLI share their numbers: warn when the CLI is more than maxMinor minor versions ahead */
export function codexSdkLag(sdk: string, cli: string, maxMinor: number): string {
  if (!isVersion(sdk) || !isVersion(cli) || !isNewer(cli, sdk)) return ''
  const [sa, sb] = parts(sdk)
  const [ca, cb] = parts(cli)
  const behind = ca !== sa ? Infinity : cb - sb
  return behind > maxMinor ? `앱 안 Codex 연결 부품(${sdk})이 설치된 Codex(${cli})보다 많이 뒤처졌어요.` : ''
}

/** Claude Agent SDK: compared through its package.json claudeCodeVersion (the CLI it was made with) */
export function claudeSdkLag(sdkClaudeCode: string, sdk: string, cli: string, maxPatch: number): string {
  if (!isVersion(sdkClaudeCode) || !isVersion(cli) || !isNewer(cli, sdkClaudeCode)) return ''
  const [sa, sb, sc] = parts(sdkClaudeCode)
  const [ca, cb, cc] = parts(cli)
  const behind = ca !== sa || cb !== sb ? Infinity : cc - sc
  return behind > maxPatch ? `앱 안 Claude 연결 부품(${sdk}, Claude Code ${sdkClaudeCode} 용)이 설치된 Claude Code(${cli})보다 많이 뒤처졌어요.` : ''
}

/** fallback when the SDK has no claudeCodeVersion: publish dates (npm time) */
export function sdkDaysLag(sdkAt: number | null, cliAt: number | null, maxDays: number, what: string): string {
  if (!sdkAt || !cliAt || cliAt <= sdkAt) return ''
  const days = Math.floor((cliAt - sdkAt) / 86_400_000)
  return days > maxDays ? `${what} 연결 부품이 설치된 프로그램보다 ${days}일 오래됐어요.` : ''
}

// ---------- [SDK 올리기] (0.8.8): a Claude room in the AI Hub source folder upgrades one SDK ----------

/** the only two packages the button may name (the prompt gets nothing else) */
export const SDK_PKG: Record<InstallTool, string> = { claude: '@anthropic-ai/claude-agent-sdk', codex: '@openai/codex-sdk' }

const PLAIN_RE = /^\d+\.\d+\.\d+$/

/** the AI Hub source folder: package.json named ai-hub and a .git (folder, or file for a worktree) */
export function sdkProjectCheck(o: { isDir: boolean; pkgText: string | null; hasGit: boolean }): { ok: boolean; note: string } {
  if (!o.isDir) return { ok: false, note: '소스 폴더가 없어요. 다시 지정해 주세요.' }
  if (o.pkgText === null) return { ok: false, note: 'package.json 이 없어서 AI Hub 소스 폴더가 아니에요.' }
  let name = ''
  try {
    const j = JSON.parse(o.pkgText.replace(/^﻿/, '')) as unknown
    name = isObj(j) && typeof j.name === 'string' ? j.name : ''
  } catch {
    /* below */
  }
  if (name !== 'ai-hub') return { ok: false, note: 'AI Hub 소스 폴더가 아니에요 (package.json 의 이름이 ai-hub 가 아님).' }
  if (!o.hasGit) return { ok: false, note: 'git 저장소가 아니라서(.git 없음) 쓸 수 없어요.' }
  return { ok: true, note: '' }
}

/** a folder typed into tool-update.user.json: an absolute drive path only ('' = not set / refused) */
export function okProjectDir(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  return s.length <= 1024 && /^[A-Za-z]:[\\/]/.test(s) && !/[\0\r\n]/.test(s) ? s : ''
}

/** `npm view @anthropic-ai/claude-agent-sdk@>=<x> version claudeCodeVersion --json` (an array of {version,
 *  claudeCodeVersion}, or one object when one version matched): the newest SDK made for a Claude Code that is not
 *  newer than the installed one. Plain x.y.z only. */
export function pickClaudeSdk(json: string, cli: string): { version: string; claudeCodeVersion: string } {
  const none = { version: '', claudeCodeVersion: '' }
  if (!PLAIN_RE.test(cli)) return none
  let j: unknown
  try {
    j = JSON.parse(json)
  } catch {
    return none
  }
  const list = Array.isArray(j) ? j : [j]
  let best = none
  for (const x of list) {
    if (!isObj(x)) continue
    const v = str(x.version, 40)
    const cc = str(x.claudeCodeVersion, 40)
    if (!PLAIN_RE.test(v) || !PLAIN_RE.test(cc) || compareVersions(cc, cli) > 0) continue
    // closest Claude Code first (SDK release order may differ), then the newer SDK for the same Claude Code
    const byCc = best.version ? compareVersions(cc, best.claudeCodeVersion) : 1
    if (byCc > 0 || (byCc === 0 && compareVersions(v, best.version) > 0)) best = { version: v, claudeCodeVersion: cc }
  }
  return best
}

/** feature/sdk-<package without scope>-<version> */
export function sdkBranch(pkg: string, version: string): string {
  const short = pkg.replace(/^@[^/]+\//, '')
  return /^[a-z0-9-]{1,60}$/.test(short) && PLAIN_RE.test(version) ? `feature/sdk-${short}-${version}` : ''
}

export interface SdkPromptValues {
  tool: InstallTool
  sdkPackage: string
  /** the SDK version now ('' = unknown) */
  sdkFrom: string
  sdkVersion: string
  cliVersion: string
  /** claude: claudeCodeVersion of the chosen SDK ('' for codex) */
  sdkCcVersion: string
}

/** fills {tool} {sdkPackage} {sdkFrom} {sdkVersion} {cliVersion} {sdkCcVersion} {branch} in one pass. Every value
 *  has a fixed shape (one of the two packages, x.y.z versions); anything else gives '' (nothing is sent). */
export function sdkUpgradePrompt(lines: string[], v: SdkPromptValues): string {
  if (v.tool !== 'claude' && v.tool !== 'codex') return ''
  if (v.sdkPackage !== SDK_PKG[v.tool]) return ''
  if (!PLAIN_RE.test(v.sdkVersion) || !PLAIN_RE.test(v.cliVersion)) return ''
  if (v.sdkFrom && !PLAIN_RE.test(v.sdkFrom)) return ''
  if (v.tool === 'claude' ? !PLAIN_RE.test(v.sdkCcVersion) : v.sdkCcVersion !== '') return ''
  const branch = sdkBranch(v.sdkPackage, v.sdkVersion)
  if (!branch) return ''
  const val: Record<string, string> = {
    tool: TOOL_LABEL[v.tool],
    sdkPackage: v.sdkPackage,
    sdkFrom: v.sdkFrom || '(모름)',
    sdkVersion: v.sdkVersion,
    cliVersion: v.cliVersion,
    sdkCcVersion: v.sdkCcVersion || '-',
    branch
  }
  const text = lines.join('\n').replace(/\{(tool|sdkPackage|sdkFrom|sdkVersion|cliVersion|sdkCcVersion|branch)\}/g, (_m, k: string) => val[k])
  return text.trim() ? text : ''
}

/** same folder (Windows: case and slashes do not matter) */
export function sameDir(a: string, b: string): boolean {
  const n = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return !!a && !!b && n(a) === n(b)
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
  /** an automatic install waits until a release is this many days old ([지금 업데이트] does not wait) */
  minAgeDays: number
  /** claude only: 'stable' | 'latest' when ~/.claude/settings.json names none */
  channel: string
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
  /** Claude Code's own autoUpdates:false (~/.claude.json) also stops the app's automatic install */
  respectClaudeAutoUpdates: boolean
  /** AI Hub features, one line each (sent with the summary prompt as {features}), total capped at 1500 chars */
  aihubFeatures: string[]
  /** the error card mentions an update this many hours old or newer */
  recentUpdateHours: number
  codexSdkMaxMinorBehind: number
  claudeSdkMaxPatchBehind: number
  claudeSdkMaxDaysBehind: number
  /** [SDK 올리기] */
  sdkUpgrade: SdkUpgradeCfg
}

export interface SdkUpgradeCfg {
  /** the Claude room reused for it (in the source folder) */
  roomName: string
  /** installed app: the AI Hub source folder (set by [소스 폴더 지정]); '' = not set. Dev runs use the app folder. */
  projectDir: string
  /** the request sent to that room ({tool} {sdkPackage} {sdkFrom} {sdkVersion} {cliVersion} {sdkCcVersion} {branch}) */
  prompt: string[]
}

const DEF_SDK_PROMPT = [
  'AI Hub 앱 안의 {tool} 연결 부품(SDK, {sdkPackage})을 {sdkFrom} → {sdkVersion} 로 올려 주세요. 설치된 {tool} 는 {cliVersion} 이에요.',
  '진행 상황과 결과는 쉬운 한국어로 짧게 알려 주세요. npm 은 npm.cmd 로 실행하세요.',
  '1. 커밋 안 된 변경이 있으면 멈추고 물어보세요. 브랜치가 main 이면 {branch} 브랜치를 만드세요.',
  '2. npm.cmd i {sdkPackage}@{sdkVersion}, npm.cmd run typecheck. 실패하면 고치지 말고 멈춰서 알려 주세요.',
  '3. 아주 짧은 실제 요청 1번으로 새 SDK 가 답하는지 확인하세요(Codex 는 read-only). 그리고 ELECTRON_RUN_AS_NODE=1 로 node_modules\\.bin\\electron.cmd -e 를 실행해 better-sqlite3 메모리 DB 를 열어 보세요. 하나라도 실패하면 멈춰서 알려 주세요.',
  '4. 모두 통과하면 package.json·package-lock.json 만 커밋하고 npm.cmd run dist 로 설치 파일을 만든 뒤, 새 설치 파일 경로와 "앱을 닫고 이 설치 파일을 실행하세요" 를 알려 주세요.',
  '다른 패키지·코드는 건드리지 마세요.'
]

/** at most maxChars in total (whole lines) */
export function capLines(list: string[], maxChars: number): string[] {
  const out: string[] = []
  let n = 0
  for (const l of list) {
    const t = l.trim().slice(0, 200)
    if (!t) continue
    if (n + t.length + 1 > maxChars) break
    out.push(t)
    n += t.length + 1
  }
  return out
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
    const ch = (v: unknown, def: string): string => (v === 'stable' || v === 'latest' ? v : def)
    return {
      auto: bool(ut.auto, bool(dt.auto, true)),
      minAgeDays: int(ut.minAgeDays, int(dt.minAgeDays, id === 'codex' ? 2 : 0, 0, 60), 0, 60),
      channel: ch(ut.channel, ch(dt.channel, 'stable'))
    }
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
    newsKeep: pick('newsKeep', (v, df: number) => int(v, df, 1, 30), 8),
    respectClaudeAutoUpdates: pick('respectClaudeAutoUpdates', bool, true),
    aihubFeatures: capLines(pick('aihubFeatures', (v, df: string[]) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : df), [] as string[]), 1500),
    recentUpdateHours: pick('recentUpdateHours', (v, df: number) => int(v, df, 1, 24 * 14), 48),
    codexSdkMaxMinorBehind: pick('codexSdkMaxMinorBehind', (v, df: number) => int(v, df, 0, 100), 2),
    claudeSdkMaxPatchBehind: pick('claudeSdkMaxPatchBehind', (v, df: number) => int(v, df, 0, 500), 7),
    claudeSdkMaxDaysBehind: pick('claudeSdkMaxDaysBehind', (v, df: number) => int(v, df, 1, 365), 21),
    sdkUpgrade: sdkUpgradeOf(d.sdkUpgrade, u.sdkUpgrade)
  }
}

function sdkUpgradeOf(dRaw: unknown, uRaw: unknown): SdkUpgradeCfg {
  const d = isObj(dRaw) ? dRaw : {}
  const u = isObj(uRaw) ? uRaw : {}
  const name = (v: unknown, def: string): string => {
    const s = typeof v === 'string' ? v.trim().slice(0, 60) : ''
    return s && !/[\0\r\n]/.test(s) ? s : def
  }
  return {
    roomName: name(u.roomName, name(d.roomName, 'SDK 올리기')),
    // only the user's file (the default file has no folder)
    projectDir: okProjectDir(u.projectDir),
    prompt: lines(u.prompt, lines(d.prompt, DEF_SDK_PROMPT))
  }
}

// ---------- state (userData/tool-update.json) ----------

export interface ToolResult {
  at: number
  /** update = to a newer version, rollback = back to the version before the last update */
  kind: 'update' | 'rollback'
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
  /** newest release the automatic install may use now ('' = none) and why not */
  target: string
  targetWhy: '' | 'tooNew' | 'skipped'
  /** when latest was published (npm time; null = unknown) */
  latestAt: number | null
  /** ms until latest is old enough for an automatic install (0 = already / not waiting) */
  waitMs: number
  /** the version before the last successful update ([이전 버전으로 되돌리기]); '' = none */
  prevVersion: string
  /** a version rolled back from: not installed again by itself (a newer one is) */
  skipVersion: string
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
  lastResult: null,
  target: '',
  targetWhy: '',
  latestAt: null,
  waitMs: 0,
  prevVersion: '',
  skipVersion: ''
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
  s.target = ver(raw.target)
  s.targetWhy = raw.targetWhy === 'tooNew' || raw.targetWhy === 'skipped' ? raw.targetWhy : ''
  s.latestAt = num(raw.latestAt)
  s.waitMs = typeof raw.waitMs === 'number' && Number.isFinite(raw.waitMs) && raw.waitMs > 0 ? Math.min(raw.waitMs, 365 * 86_400_000) : 0
  s.prevVersion = ver(raw.prevVersion)
  s.skipVersion = ver(raw.skipVersion)
  const r = raw.lastResult
  if (isObj(r) && num(r.at) !== null) {
    s.lastResult = { at: num(r.at)!, kind: r.kind === 'rollback' ? 'rollback' : 'update', ok: r.ok === true, manual: r.manual === true, from: ver(r.from), to: ver(r.to), error: str(r.error, 300) }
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
  const base: ToolResult = { at: d.now(), kind: 'update', ok: false, manual: d.manual, from: isVersion(from) ? from : '', to: '', error: '' }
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

/** install an older version (the one before the last update) -> read the version again. ok only when it is exactly
 *  that version. Never throws. */
export async function toolRollbackFlow(d: ToolFlowDeps, from: string, target: string, label: string): Promise<ToolResult> {
  const base: ToolResult = { at: d.now(), kind: 'rollback', ok: false, manual: true, from: isVersion(from) ? from : '', to: '', error: '' }
  try {
    const r = await d.install()
    const to = await d.readVersionFresh()
    base.to = to
    base.at = d.now()
    if (r.startError) return { ...base, error: `되돌리기 명령을 실행하지 못했어요: ${r.startError.slice(0, 200)}` }
    if (r.timedOut) return { ...base, error: '되돌리기가 시간 안에 끝나지 않았어요.' }
    if (r.code !== 0) {
      const tail = lastLines(r)
      return /EBUSY|EPERM|being used|사용 중|locked/i.test(tail)
        ? { ...base, error: `${label} 파일이 사용 중이라 바꾸지 못했어요. 켜 둔 ${label} 를 모두 닫고 다시 눌러 주세요.` }
        : { ...base, error: `되돌리기에 실패했어요 (종료 코드 ${r.code ?? '-'})${tail ? `: ${tail}` : '.'}` }
    }
    if (!to) return { ...base, error: `되돌린 뒤 ${label} 버전을 읽지 못했어요.` }
    if (compareVersions(to, target) !== 0) return { ...base, error: `되돌린 뒤 버전이 ${to} 예요 (바란 버전 ${target}).` }
    return { ...base, ok: true }
  } catch (e) {
    return { ...base, at: d.now(), error: `되돌리는 중 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}` }
  }
}

/** [되돌리기] is offered: the last result is a successful update by version, the tool is still on that version */
export function rollbackTarget(t: ToolState): string {
  const r = t.lastResult
  if (!r || !r.ok || r.kind !== 'update' || !isVersion(t.prevVersion) || !isVersion(r.to)) return ''
  if (t.current && compareVersions(t.current, r.to) !== 0) return ''
  return compareVersions(t.prevVersion, r.to) < 0 ? t.prevVersion : ''
}

/** the error card: an update of this tool within the last hours, before the error ('' = none) */
export function recentUpdate(t: ToolState, errorAt: number, hours: number): ToolResult | null {
  const r = t.lastResult
  if (!r || !r.ok || r.kind !== 'update') return null
  if (errorAt < r.at || errorAt - r.at > hours * 3_600_000) return null
  return r
}

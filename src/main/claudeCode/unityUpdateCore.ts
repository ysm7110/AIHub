// [cc/unity] Unity 도구 자동 업데이트: pure helpers (no Electron, no child_process) so they can be tested without
// the app. Parsing of the Unity CLI's `--format json` stdout, version comparison, "may we update now?", schedule.
// Electron / process side: ./unityUpdate.ts
import { jsonOf } from './unityCore'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// ---------- versions ----------

/** "1.0.10", "v1.1.0", "1.2.0-beta.3" (a plain package / CLI version). '' / URLs / file: paths are not versions. */
export const VERSION_RE = /^v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]{1,40})?(\+[0-9A-Za-z.-]{1,40})?$/

export function isVersion(v: string): boolean {
  return VERSION_RE.test(v.trim())
}

/** <0: a older, 0: same, >0: a newer. Numbers compare as numbers (1.0.10 > 1.0.9); a pre-release ("-beta.2") is
 *  older than the same version without one; pre-release parts compare number-wise, then as text. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string): { nums: number[]; pre: string[] } => {
    const s = v.trim().replace(/^v/i, '').replace(/\+.*$/, '')
    const dash = s.indexOf('-')
    const main = dash >= 0 ? s.slice(0, dash) : s
    const pre = dash >= 0 ? s.slice(dash + 1).split('.') : []
    return { nums: main.split('.').map((x) => Number.parseInt(x, 10) || 0), pre }
  }
  const x = split(a)
  const y = split(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  if (!x.pre.length && !y.pre.length) return 0
  if (!x.pre.length) return 1
  if (!y.pre.length) return -1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) {
      const d = Number(p) - Number(q)
      if (d !== 0) return d > 0 ? 1 : -1
    } else if (pn !== qn) return pn ? -1 : 1
    else if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

/** latest is a real version and newer than current (both must be versions). */
export function isNewer(latest: string, current: string): boolean {
  return isVersion(latest) && isVersion(current) && compareVersions(latest, current) > 0
}

export const isBeta = (v: string): boolean => /-/.test(v.replace(/\+.*$/, ''))

/** "1.0.1" from `unity --version` stdout (first line, a banner-free version). '' = unreadable. */
export function versionLine(stdout: string): string {
  const first = stdout.trim().split(/\r?\n/)[0]?.trim() ?? ''
  const m = /v?(\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]{1,40})?)/.exec(first)
  return m ? m[1] : ''
}

// ---------- CLI output ----------

/** first error message of a `--format json` answer ('' = none) */
export function errorOf(j: Record<string, unknown> | null): string {
  const list = j && Array.isArray(j.errors) ? j.errors : []
  const e = list.find(isObj) as Record<string, unknown> | undefined
  if (e) return (str(e.message, 300) || str(e.detail, 300) || str(e.code, 80)).trim()
  const s = list.find((x) => typeof x === 'string')
  return typeof s === 'string' ? s.slice(0, 300) : ''
}

export interface CheckResult {
  ok: boolean
  current: string
  latest: string
  error: string
}

/** `unity self-update --check --format json` */
export function parseCheck(stdout: string, exitCode: number | null): CheckResult {
  const j = jsonOf(stdout)
  const d = isObj(j?.data) ? (j!.data as Record<string, unknown>) : {}
  const current = str(d.currentVersion, 60)
  const latest = str(d.latestVersion, 60)
  const ok = exitCode === 0 && j?.success !== false && isVersion(current) && isVersion(latest)
  if (ok) return { ok, current, latest, error: '' }
  const err = errorOf(j)
  return {
    ok: false,
    current: isVersion(current) ? current : '',
    latest: isVersion(latest) ? latest : '',
    error: err || (exitCode === null ? '응답이 없어 확인하지 못했어요.' : `확인하지 못했어요 (종료 코드 ${exitCode}).`)
  }
}

const CLIENT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

/** `unity skills --format json`: the AI clients that already have Unity skills (unique, in order). */
export function parseSkillClients(stdout: string): string[] {
  const j = jsonOf(stdout)
  const d = isObj(j?.data) ? (j!.data as Record<string, unknown>) : {}
  const items = Array.isArray(d.items) ? d.items : []
  const out: string[] = []
  for (const it of items) {
    const c = isObj(it) ? str(it.client, 40) : ''
    if (c && CLIENT_RE.test(c) && !out.includes(c)) out.push(c)
  }
  return out.slice(0, 10)
}

export const clientOk = (c: string): boolean => CLIENT_RE.test(c)

export interface SyncResult {
  ok: boolean
  changed: number
  error: string
}

/** `unity skill sync <client> --format json` */
export function parseSkillSync(stdout: string, exitCode: number | null): SyncResult {
  const j = jsonOf(stdout)
  const d = isObj(j?.data) ? (j!.data as Record<string, unknown>) : null
  if (exitCode === 0 && j?.success !== false && d) {
    const changed = Array.isArray(d.changed) ? d.changed.length : 0
    return { ok: true, changed, error: d.offline === true ? '인터넷 없이 들어 있는 것만 맞췄어요.' : '' }
  }
  return {
    ok: false,
    changed: 0,
    error: errorOf(j) || (exitCode === null ? '시간 안에 끝나지 않았어요.' : `실패했어요 (종료 코드 ${exitCode}).`)
  }
}

/** `unity pipeline list-versions --format json` -> data.latest ('' = unknown) */
export function parsePipelineLatest(stdout: string, exitCode: number | null): string {
  if (exitCode !== 0) return ''
  const j = jsonOf(stdout)
  const d = isObj(j?.data) ? (j!.data as Record<string, unknown>) : {}
  const v = str(d.latest, 60)
  return isVersion(v) ? v : ''
}

/** `unity self-update --changelog [--target v] --format json` -> { version, text } (text '' = none) */
export function parseChangelog(stdout: string, exitCode: number | null): { version: string; text: string; error: string } {
  const j = jsonOf(stdout)
  const d = isObj(j?.data) ? (j!.data as Record<string, unknown>) : {}
  const text = typeof d.changelog === 'string' ? d.changelog.slice(0, 60_000) : ''
  const version = str(d.version, 60)
  if (exitCode === 0 && text) return { version, text, error: '' }
  return { version, text: '', error: errorOf(j) || '릴리스 노트를 받지 못했어요.' }
}

// ---------- "may we update now?" ----------

export interface BusyInput {
  /** runs going on in rooms whose work folder is a Unity project */
  unityRuns: number
  /** Unity 작업 후 자동 확인 checks going on */
  checks: number
  /** a Unity 연결 panel action (install / open / setup / upgrade) is running */
  helperBusy: boolean
  /** unity commands from the app running right now (status, recompile …) */
  inflight: number
}

/** '' = nothing uses Unity now; otherwise a Korean reason (shown as "기다리는 중: …"). */
export function busyReason(b: BusyInput): string {
  if (b.unityRuns > 0) return 'Unity 프로젝트 방에서 AI 가 일하는 중이에요.'
  if (b.helperBusy) return 'Unity 연결 도우미 작업이 진행 중이에요.'
  if (b.checks > 0) return 'Unity 컴파일 자동 확인이 진행 중이에요.'
  if (b.inflight > 0) return 'Unity 명령이 실행 중이에요.'
  return ''
}

export type Decision = 'upToDate' | 'notify' | 'install' | 'wait' | 'failedToday' | 'skipped'

export function decide(o: {
  auto: boolean
  check: CheckResult
  /** local day ('YYYY-MM-DD') of the last failed install ('' = none) */
  failedDay: string
  today: string
  /** version the user rolled back from: not installed again by itself */
  skipVersion: string
  busy: string
}): Decision {
  if (!o.check.ok || !isNewer(o.check.latest, o.check.current)) return 'upToDate'
  if (!o.auto) return 'notify'
  if (o.skipVersion && compareVersions(o.check.latest, o.skipVersion) <= 0) return 'skipped'
  if (o.failedDay && o.failedDay === o.today) return 'failedToday'
  if (o.busy) return 'wait'
  return 'install'
}

// ---------- schedule ----------

export function localDay(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** When the next scheduled check should run (ms since epoch).
 *  - never before appStart + startDelay (the app settles first)
 *  - lastCheckAt + interval otherwise (kept across restarts; a clock moved back is treated as "due")
 *  - waiting for Unity to be free: retry after retryMin */
export function nextDue(o: {
  now: number
  appStart: number
  startDelaySec: number
  intervalHours: number
  lastCheckAt: number | null
  waiting: boolean
  retryMin: number
}): number {
  const earliest = o.appStart + o.startDelaySec * 1000
  if (o.waiting) return Math.max(earliest, o.now + o.retryMin * 60_000)
  if (o.lastCheckAt === null || o.lastCheckAt > o.now) return Math.max(earliest, o.now)
  return Math.max(earliest, o.lastCheckAt + o.intervalHours * 3_600_000)
}

// ---------- settings / state ----------

export interface UpdateConfig {
  autoUpdate: boolean
  startDelaySec: number
  intervalHours: number
  retryBusyMin: number
  updateTimeoutSec: number
}

const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

export function mergeUpdateConfig(defaults: unknown, user: unknown): UpdateConfig {
  const d = isObj(defaults) ? defaults : {}
  const u = isObj(user) ? user : {}
  const base: UpdateConfig = {
    autoUpdate: typeof d.autoUpdate === 'boolean' ? d.autoUpdate : true,
    startDelaySec: int(d.updateStartDelaySec, 150, 30, 3600),
    intervalHours: int(d.updateIntervalHours, 24, 1, 24 * 30),
    retryBusyMin: int(d.updateRetryBusyMin, 15, 1, 24 * 60),
    updateTimeoutSec: int(d.updateTimeoutSec, 300, 30, 3600)
  }
  return {
    autoUpdate: typeof u.autoUpdate === 'boolean' ? u.autoUpdate : base.autoUpdate,
    startDelaySec: int(u.updateStartDelaySec, base.startDelaySec, 30, 3600),
    intervalHours: int(u.updateIntervalHours, base.intervalHours, 1, 24 * 30),
    retryBusyMin: int(u.updateRetryBusyMin, base.retryBusyMin, 1, 24 * 60),
    updateTimeoutSec: int(u.updateTimeoutSec, base.updateTimeoutSec, 30, 3600)
  }
}

export interface UpdateResult {
  at: number
  kind: 'update' | 'rollback'
  ok: boolean
  manual: boolean
  from: string
  to: string
  skillClients: string[]
  skillsChanged: number
  skillErrors: string[]
  error: string
}

export interface UpdateState {
  lastCheckAt: number | null
  current: string
  latest: string
  checkError: string
  failedDay: string
  skipVersion: string
  pipelineLatest: string
  lastResult: UpdateResult | null
}

export const emptyState = (): UpdateState => ({
  lastCheckAt: null,
  current: '',
  latest: '',
  checkError: '',
  failedDay: '',
  skipVersion: '',
  pipelineLatest: '',
  lastResult: null
})

const ver = (v: unknown): string => {
  const s = str(v, 60)
  return isVersion(s) ? s : ''
}
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const strs = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 300)).slice(0, max) : []

/** the state file, checked field by field (a broken / edited file never breaks the app) */
export function parseState(raw: unknown): UpdateState {
  const s = emptyState()
  if (!isObj(raw)) return s
  s.lastCheckAt = num(raw.lastCheckAt)
  s.current = ver(raw.current)
  s.latest = ver(raw.latest)
  s.checkError = str(raw.checkError, 300)
  s.failedDay = /^\d{4}-\d{2}-\d{2}$/.test(str(raw.failedDay, 10)) ? str(raw.failedDay, 10) : ''
  s.skipVersion = ver(raw.skipVersion)
  s.pipelineLatest = ver(raw.pipelineLatest)
  const r = raw.lastResult
  if (isObj(r) && num(r.at) !== null) {
    s.lastResult = {
      at: num(r.at)!,
      kind: r.kind === 'rollback' ? 'rollback' : 'update',
      ok: r.ok === true,
      manual: r.manual === true,
      from: ver(r.from),
      to: ver(r.to),
      skillClients: strs(r.skillClients, 10).filter(clientOk),
      skillsChanged: int(r.skillsChanged, 0, 0, 100_000),
      skillErrors: strs(r.skillErrors, 10),
      error: str(r.error, 300)
    }
  }
  return s
}

// ---------- install / rollback steps (the runner is passed in: tests use a fake) ----------

export interface ProcLike {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  startError?: string
}

export interface FlowDeps {
  /** `unity <args>` with the CURRENT exe (the caller looks it up again after refreshExe) */
  run: (args: string[], timeoutMs: number) => Promise<ProcLike>
  /** look the exe up again (PATH / file may have changed); false = not found any more */
  refreshExe: () => Promise<boolean>
  /** extra flags from the config (--no-banner --non-interactive …) */
  flags: string[]
  timeoutMs: number
  now: () => number
  manual: boolean
}

function procError(r: ProcLike, what: string): string {
  if (r.startError) return `unity 를 실행하지 못했어요: ${r.startError.slice(0, 200)}`
  if (r.timedOut) return `${what}이 시간 안에 끝나지 않았어요.`
  const e = errorOf(jsonOf(r.stdout))
  return e ? `${what}에 실패했어요: ${e}` : `${what}에 실패했어요 (종료 코드 ${r.code ?? '-'}).`
}

async function readVersion(d: FlowDeps): Promise<string> {
  const r = await d.run(['--version'], 15_000)
  return r.code === 0 ? versionLine(r.stdout) : ''
}

/** after a new CLI is in place: every client that already has Unity skills gets `skill sync` */
async function syncSkills(d: FlowDeps): Promise<{ clients: string[]; changed: number; errors: string[] }> {
  const list = await d.run(['skills', '--format', 'json', ...d.flags], 60_000)
  if (list.code !== 0) return { clients: [], changed: 0, errors: [procError(list, '스킬 목록 읽기')] }
  const clients = parseSkillClients(list.stdout)
  let changed = 0
  const errors: string[] = []
  for (const c of clients) {
    const r = await d.run(['skill', 'sync', c, '--format', 'json', ...d.flags], 180_000)
    const s = parseSkillSync(r.stdout, r.code)
    if (s.ok) changed += s.changed
    else errors.push(`${c}: ${r.startError || r.timedOut ? procError(r, '스킬 맞추기') : s.error}`.slice(0, 300))
  }
  return { clients, changed, errors }
}

/** `self-update -y` -> look the exe up again -> read the version -> sync skills. Never throws. */
export async function installFlow(d: FlowDeps, fromHint: string): Promise<UpdateResult> {
  const base: UpdateResult = {
    at: d.now(),
    kind: 'update',
    ok: false,
    manual: d.manual,
    from: '',
    to: '',
    skillClients: [],
    skillsChanged: 0,
    skillErrors: [],
    error: ''
  }
  try {
    base.from = (await readVersion(d)) || (isVersion(fromHint) ? fromHint : '')
    const r = await d.run(['self-update', '-y', '--format', 'json', ...d.flags], d.timeoutMs)
    const found = await d.refreshExe()
    const to = found ? await readVersion(d) : ''
    base.to = to
    base.at = d.now()
    if (!found) return { ...base, error: '업데이트 뒤 unity 명령을 찾지 못했어요. [되돌리기]를 누르거나 Unity CLI 를 다시 설치해 주세요.' }
    if (r.code !== 0) return { ...base, error: procError(r, '업데이트') }
    if (!to) return { ...base, error: '업데이트는 끝났다는데 새 버전을 읽지 못했어요.' }
    if (base.from && compareVersions(to, base.from) <= 0) return { ...base, error: `업데이트 뒤에도 버전이 그대로예요 (${to}).` }
    const s = await syncSkills(d)
    return { ...base, ok: true, at: d.now(), skillClients: s.clients, skillsChanged: s.changed, skillErrors: s.errors }
  } catch (e) {
    return { ...base, at: d.now(), error: `업데이트 중 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}` }
  }
}

/** `self-update --rollback -y` (the previous kept binary), then the skills are synced to that version's own copy
 *  (a newer skill may name commands the older CLI does not have). Never throws. */
export async function rollbackFlow(d: FlowDeps): Promise<UpdateResult> {
  const base: UpdateResult = {
    at: d.now(),
    kind: 'rollback',
    ok: false,
    manual: true,
    from: '',
    to: '',
    skillClients: [],
    skillsChanged: 0,
    skillErrors: [],
    error: ''
  }
  try {
    base.from = await readVersion(d)
    const r = await d.run(['self-update', '--rollback', '-y', '--format', 'json', ...d.flags], d.timeoutMs)
    const found = await d.refreshExe()
    base.to = found ? await readVersion(d) : ''
    base.at = d.now()
    if (!found) return { ...base, error: '되돌린 뒤 unity 명령을 찾지 못했어요. Unity CLI 를 다시 설치해 주세요.' }
    if (r.code !== 0) return { ...base, error: procError(r, '되돌리기') }
    if (!base.to || base.to === base.from) return { ...base, error: '되돌린 뒤에도 버전이 그대로예요. 보관된 이전 버전이 없을 수 있어요.' }
    const s = await syncSkills(d)
    return { ...base, ok: true, at: d.now(), skillClients: s.clients, skillsChanged: s.changed, skillErrors: s.errors }
  } catch (e) {
    return { ...base, at: d.now(), error: `되돌리는 중 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}` }
  }
}

/** one Korean line for the panel / toast */
export function resultLine(r: UpdateResult): string {
  const day = new Date(r.at).toLocaleString()
  if (r.kind === 'rollback') {
    return r.ok ? `Unity CLI ${r.from} → ${r.to} 로 되돌림 (${day})` : `되돌리지 못했어요 (${day}): ${r.error}`
  }
  if (!r.ok) return `Unity CLI 업데이트 실패 (${day}): ${r.error}`
  const skills = r.skillClients.length
    ? r.skillsChanged
      ? ` · 스킬 ${r.skillsChanged}개 바뀜`
      : ' · 스킬은 이미 최신'
    : ''
  return `Unity CLI ${r.from || '?'} → ${r.to} 업데이트함${skills} (${day})`
}

// ---------- project packages ----------

export interface ProjectVersion {
  projectPath: string
  version: string
}

/** project needs [올리기]: its com.unity.pipeline is a plain version lower than latest */
export function pipelineOutdated(version: string, latest: string): boolean {
  return isNewer(latest, version)
}

/** unique projects (Windows paths: case-insensitive), first one wins */
export function uniqueProjects<T extends { projectPath: string }>(list: T[]): T[] {
  const seen = new Set<string>()
  return list.filter((p) => {
    const k = p.projectPath.toLowerCase().replace(/[\\/]+$/, '')
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

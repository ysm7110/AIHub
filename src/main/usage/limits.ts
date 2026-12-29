// [usage] Subscription plan limits (5-hour / weekly) for Claude Code and Codex.
// Claude: Agent SDK control request (no prompt is sent, no usage spent). EXPERIMENTAL API -> always guarded.
// Antigravity: `agy usage --json` (official, no prompt), only while it is switched on; shown (screens and 잔여량 안내), never used for forecasts or alerts.
// Codex: `codex app-server` JSON-RPC (account/rateLimits/read only; never account/read = personal data).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, Notification, type BrowserWindow } from 'electron'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { readAlerts } from '../activity/alerts'
import { isQuietAt } from '../activity/quiet'
import { showMainWindow } from '../windows/mainWindow'
import { registerLedgerIpc } from './ledger'
import { exePath } from '../claudeCode/exe'
import { codexExePath } from '../codex/exe'
import { agyAllowed, readAgyUsage } from '../antigravity/exe'
import { parseAgyUsage } from './agyLimitsCore'
import { applyLimitHint, liveHolds, nextHoldEnd, withHolds, type LimitHint, type LimitHolds } from './limitHintCore'
import type { LimitAdvisorPrefs, LimitSource, LimitWindow, UsageLimits } from '../../shared/ipc'

const MIN_AUTO_GAP_MS = 2 * 60_000
const MIN_RUN_GAP_MS = 60_000
const MANUAL_GAP_MS = 60_000
const HIDDEN_INTERVAL_MIN = 15
const CLAUDE_TIMEOUT_MS = 30_000
const CODEX_TIMEOUT_MS = 15_000
/** strong references so a shown limit toast keeps its click handler */
const quietLive = new Set<Notification>()

type Engine = 'claude' | 'codex'

const state: UsageLimits = {}
const lastReadAt: Record<Engine, number> = { claude: 0, codex: 0 }
const notified = new Set<string>()
/** per engine: 'api' only when pay-per-use is certain (see readClaude); never set for Codex */
const billing: Partial<Record<Engine, 'api'>> = {}
const offs: Array<() => void> = []
let mainWin: BrowserWindow | null = null
let timer: NodeJS.Timeout | undefined
let runTimer: NodeJS.Timeout | undefined
let agyRunTimer: NodeJS.Timeout | undefined
let pushTimer: NodeJS.Timeout | undefined
let visible = true
let reading = false
let lastManualAt = 0
let disposed = false

const usageSettings = (): { intervalMin: number; alertPct: number; notify: boolean } => {
  const u = settings().get('usage')
  return { intervalMin: u?.intervalMin ?? 5, alertPct: u?.alertPct ?? 80, notify: u?.notify ?? true }
}

// ---------- 한도 도우미: reading history + burn-rate forecast ----------
// Only the two existing local CLI reads feed this; nothing is requested for it. History: last 48 h, one small JSON.
interface Reading {
  t: number
  pct: number
  resetsAt: number | null
}
const HISTORY_KEEP_MS = 48 * 3_600_000
const SERIES_MAX = 600
const RATE_WINDOW_MS = 75 * 60_000
const RATE_MIN_SPAN_MS = 10 * 60_000
/** same reset period when the reset times differ less than this (the CLI may jitter by seconds) */
const RESET_TOLERANCE_MS = 5 * 60_000
const FRESH_MS = 20 * 60_000
const history = new Map<string, Reading[]>()
let historySaveTimer: NodeJS.Timeout | undefined

const historyFile = (): string => path.join(app.getPath('userData'), 'limit-history.json')

function loadHistory(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(historyFile(), 'utf8')) as Record<string, unknown>
    const cutoff = Date.now() - HISTORY_KEEP_MS
    for (const [k, v] of Object.entries(raw)) {
      if (!/^(claude|codex):.{1,60}$/.test(k) || !Array.isArray(v)) continue
      const list: Reading[] = []
      for (const r of v) {
        const o = r as Partial<Reading>
        if (typeof o?.t === 'number' && typeof o.pct === 'number' && o.t >= cutoff && Number.isFinite(o.pct))
          list.push({ t: o.t, pct: o.pct, resetsAt: typeof o.resetsAt === 'number' ? o.resetsAt : null })
      }
      if (list.length) history.set(k, list.slice(-SERIES_MAX))
    }
  } catch {
    /* no history yet / unreadable: start fresh */
  }
}

function saveHistorySoon(): void {
  clearTimeout(historySaveTimer)
  historySaveTimer = setTimeout(() => {
    const out: Record<string, Reading[]> = {}
    for (const [k, v] of history) out[k] = v
    fs.promises.writeFile(historyFile(), JSON.stringify(out)).catch(() => undefined)
  }, 3_000)
}

const sameReset = (a: number | null, b: number | null): boolean =>
  a === b || (a !== null && b !== null && Math.abs(a - b) < RESET_TOLERANCE_MS)

function recordReadings(engine: Engine, src: LimitSource): void {
  const now = Date.now()
  for (const w of src.windows) {
    const key = `${engine}:${w.key}`
    let list = history.get(key) ?? []
    const last = list[list.length - 1]
    // new reset period or usage went down -> start a new series
    if (last && (!sameReset(last.resetsAt, w.resetsAt) || w.usedPct < last.pct)) list = []
    if (!last || list.length === 0 || now - list[list.length - 1].t >= 30_000) list.push({ t: now, pct: w.usedPct, resetsAt: w.resetsAt })
    list = list.filter((r) => r.t >= now - HISTORY_KEEP_MS).slice(-SERIES_MAX)
    history.set(key, list)
  }
  saveHistorySoon()
}

/**
 * Burn rate from this reset period's readings of the last 75 min (first -> last, needs >= 2 readings spanning >= 10 min
 * and a rise of at least 1 point; the newest reading must be < 20 min old). exhaustAt = when 100% is reached at that rate,
 * only if that is before the reset.
 */
export function forecastOf(engine: Engine, w: LimitWindow, now = Date.now()): Pick<LimitWindow, 'ratePctPerHour' | 'exhaustAt' | 'confidence'> {
  const low = { confidence: 'low' as const }
  if (w.resetsAt !== null && w.resetsAt <= now) return low // expired period: numbers are about to change
  const list = (history.get(`${engine}:${w.key}`) ?? []).filter((r) => sameReset(r.resetsAt, w.resetsAt))
  const recent = list.filter((r) => r.t >= now - RATE_WINDOW_MS)
  if (recent.length < 2) return low
  const first = recent[0]
  const last = recent[recent.length - 1]
  const span = last.t - first.t
  if (span < RATE_MIN_SPAN_MS || now - last.t > FRESH_MS) return low
  const rise = last.pct - first.pct
  if (rise < 1) return low
  const rate = rise / (span / 3_600_000)
  if (!Number.isFinite(rate) || rate <= 0) return low
  const at = last.t + ((100 - last.pct) / rate) * 3_600_000
  const exhaustAt = w.resetsAt !== null && at >= w.resetsAt ? null : Math.round(at)
  return { ratePctPerHour: Math.round(rate * 10) / 10, exhaustAt, confidence: 'ok' }
}

export const getLimits = (): UsageLimits => {
  const out = JSON.parse(JSON.stringify(state)) as UsageLimits
  for (const engine of ['claude', 'codex'] as Engine[]) {
    const src = out[engine]
    if (!src) continue
    if (billing[engine]) src.billing = billing[engine]
    else delete src.billing
    src.windows = src.windows.map((w) => ({ ...w, ...forecastOf(engine, w) }))
  }
  // limits a run reported as used up (./limitHintCore.ts): shown as full until their reset, whatever was read
  const now = Date.now()
  const held = liveHolds(holds, now)
  if (Object.keys(held).length) {
    const src = out.claude ?? (out.claude = { windows: [], updatedAt: holdsAt })
    src.windows = withHolds(src.windows, held, CLAUDE_LABELS, now).map((w) =>
      !Object.hasOwn(held, w.key) ? w : { key: w.key, label: w.label, usedPct: w.usedPct, resetsAt: w.resetsAt, confidence: 'low' as const }
    )
  }
  return out
}

// ---------- 한도 도우미 preferences ----------
export function advisorPrefs(): LimitAdvisorPrefs {
  const u = settings().get('usage')
  return { enabled: u?.advisor !== false, deferOff: Array.isArray(u?.deferOff) ? u.deferOff.filter((x) => typeof x === 'string') : [] }
}

/** Schedule deferral is ON unless the schedule id is listed in usage.deferOff. */
export const deferEnabled = (scheduleId: string): boolean => !advisorPrefs().deferOff.includes(scheduleId)

function setAdvisorPrefs(req: { enabled?: unknown; schedule?: { id?: unknown; defer?: unknown } } | void): LimitAdvisorPrefs {
  if (req && typeof req === 'object') {
    const cur = settings().get('usage')
    const next = { ...cur }
    if (req.enabled !== undefined) {
      if (typeof req.enabled !== 'boolean') throw new Error('잘못된 값')
      next.advisor = req.enabled
    }
    if (req.schedule !== undefined) {
      const id = req.schedule?.id
      if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || typeof req.schedule?.defer !== 'boolean') throw new Error('잘못된 값')
      const off = new Set(advisorPrefs().deferOff)
      if (req.schedule.defer) off.delete(id)
      else off.add(id)
      next.deferOff = [...off].slice(-500)
    }
    settings().set('usage', next)
  }
  return advisorPrefs()
}

function push(): void {
  if (pushTimer || disposed) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('usage:limitsUpdate', getLimits())
  }, 200)
}

// ---------- labels / formatting ----------
export function windowLabel(mins: number): string {
  if (mins === 300) return '5시간'
  if (mins === 10080) return '주간'
  if (mins === 43200) return '30일'
  if (mins % 1440 === 0) return `${mins / 1440}일`
  return `${Math.round((mins / 60) * 10) / 10}시간`
}

function windowKeyFor(mins: number): string {
  if (mins === 300) return 'five_hour'
  if (mins === 10080) return 'seven_day'
  return `w${mins}`
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const pct = (v: unknown): number | null => {
  const n = num(v)
  return n === null ? null : Math.min(100, Math.max(0, n))
}

function fmtResetKo(ms: number | null): string {
  if (!ms) return ''
  const d = new Date(ms)
  const sameDay = d.toDateString() === new Date().toDateString()
  const t = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  return sameDay ? `오늘 ${t}` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${t}`
}

// ---------- Claude ----------
const CLAUDE_LABELS: Record<string, string> = {
  five_hour: '5시간',
  seven_day: '주간',
  seven_day_opus: '주간 Opus',
  seven_day_sonnet: '주간 Sonnet'
}

interface RawWin {
  utilization?: number | null
  resets_at?: string | null
}

function claudeWindow(key: string, label: string, w: RawWin | null | undefined): LimitWindow | null {
  const p = pct(w?.utilization)
  if (p === null) return null
  const t = typeof w?.resets_at === 'string' ? Date.parse(w.resets_at) : NaN
  return { key, label, usedPct: p, resetsAt: Number.isFinite(t) ? t : null }
}

async function readClaude(): Promise<LimitSource> {
  const exe = await exePath()
  if (!exe) throw new Error('claude.exe 없음')
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  const abort = new AbortController()
  // A prompt stream that never yields: the CLI starts but no model call is made.
  async function* never(): AsyncGenerator<never> {
    await new Promise<void>(() => {})
  }
  const q = query({
    prompt: never(),
    options: { pathToClaudeCodeExecutable: exe, env, settingSources: [], abortController: abort }
  })
  let timeout: NodeJS.Timeout | undefined
  try {
    // Billing signal for hiding dollars: pay-per-use only when a key is in use, the backend is Anthropic's own and there is no
    // subscription. Anything else (OAuth/subscription, cloud providers, gateway, unreadable) stays "not sure" = dollars hidden.
    try {
      let t: NodeJS.Timeout | undefined
      const a = await Promise.race([q.accountInfo(), new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error('t')), 10_000)))]).finally(() => clearTimeout(t))
      const keyed = a.apiKeySource === 'ANTHROPIC_API_KEY' || a.apiKeySource === '/login managed key' || a.apiKeySource === 'apiKeyHelper'
      if (keyed && a.apiProvider === 'firstParty' && !a.subscriptionType) billing.claude = 'api'
    } catch {
      /* unknown: stays hidden */
    }
    const u = await Promise.race([
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<never>((_, rej) => {
        timeout = setTimeout(() => rej(new Error('시간 초과')), CLAUDE_TIMEOUT_MS)
      })
    ])
    if (!u.rate_limits_available || !u.rate_limits) throw new Error('요금제 한도를 제공하지 않는 로그인')
    const rl = u.rate_limits
    const windows: LimitWindow[] = []
    for (const key of Object.keys(CLAUDE_LABELS)) {
      const w = claudeWindow(key, CLAUDE_LABELS[key], rl[key as 'five_hour'])
      if (w) windows.push(w)
    }
    for (const m of rl.model_scoped ?? []) {
      const name = String(m.display_name ?? '').slice(0, 40)
      const w = claudeWindow(`model:${name}`, `${name} 주간`, m)
      if (name && w) windows.push(w)
    }
    if (windows.length === 0) throw new Error('한도 값이 비어 있음')
    return { plan: typeof u.subscription_type === 'string' ? u.subscription_type : undefined, windows, updatedAt: Date.now() }
  } finally {
    clearTimeout(timeout)
    try {
      q.close()
    } catch {
      /* ignore */
    }
    abort.abort()
  }
}

// ---------- Codex ----------
async function readCodex(): Promise<LimitSource> {
  const exe = await codexExePath()
  if (!exe) throw new Error('codex.exe 없음')
  return new Promise<LimitSource>((resolve, reject) => {
    const cp = spawn(exe, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let buf = ''
    let done = false
    const finish = (err: Error | null, v?: LimitSource): void => {
      if (done) return
      done = true
      clearTimeout(to)
      try {
        cp.stdin.end()
      } catch {
        /* ignore */
      }
      cp.kill()
      if (err) reject(err)
      else resolve(v as LimitSource)
    }
    const to = setTimeout(() => finish(new Error('시간 초과')), CODEX_TIMEOUT_MS)
    const send = (o: object): void => {
      try {
        cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
      } catch {
        /* handled by timeout / error */
      }
    }
    cp.on('error', (e) => finish(e))
    cp.on('exit', () => finish(new Error('codex 가 먼저 종료됨')))
    cp.stderr.on('data', () => {})
    cp.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      if (buf.length > 1_000_000) return finish(new Error('응답이 너무 큼'))
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let m: { id?: number; result?: unknown; error?: unknown }
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (m.id === 1) {
          if (m.error) return finish(new Error('초기화 실패'))
          send({ method: 'initialized' })
          send({ id: 2, method: 'account/rateLimits/read', params: {} })
        } else if (m.id === 2) {
          if (m.error) return finish(new Error('한도 조회 실패'))
          try {
            finish(null, parseCodex(m.result))
          } catch (e) {
            finish(e as Error)
          }
        }
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'ai-hub', version: app.getVersion() } } })
  })
}

function parseCodex(result: unknown): LimitSource {
  const rl = (result as { rateLimits?: Record<string, unknown> } | null)?.rateLimits
  if (!rl || typeof rl !== 'object') throw new Error('응답 형식 오류')
  const windows: LimitWindow[] = []
  for (const w of [rl.primary, rl.secondary] as Array<Record<string, unknown> | null | undefined>) {
    if (!w) continue
    const used = pct(w.usedPercent)
    const mins = num(w.windowDurationMins)
    if (used === null) continue
    const resets = num(w.resetsAt)
    windows.push({
      key: mins ? windowKeyFor(mins) : `w${windows.length}`,
      label: mins ? windowLabel(mins) : '한도',
      usedPct: used,
      resetsAt: resets ? resets * 1000 : null
    })
  }
  const plan = typeof rl.planType === 'string' ? rl.planType.slice(0, 30) : undefined
  return { plan, windows, updatedAt: Date.now() }
}

// ---------- alerts ----------
function notify(title: string, body: string): void {
  if (!usageSettings().notify || !Notification.isSupported()) return
  try {
    // "조용한 시간": toast without the Windows sound; clicking brings the app forward
    const n = new Notification({ title, body, silent: isQuietAt(readAlerts().quiet) })
    quietLive.add(n)
    n.on('close', () => quietLive.delete(n))
    n.on('failed', () => quietLive.delete(n))
    n.on('click', () => showMainWindow())
    n.show()
  } catch {
    /* ignore */
  }
}

function checkAlerts(engine: Engine, src: LimitSource): void {
  const name = engine === 'claude' ? 'Claude' : 'Codex'
  const alert = usageSettings().alertPct
  for (const w of src.windows) {
    for (const th of new Set([alert, 100])) {
      const key = `${engine}:${w.key}:${th}`
      if (w.usedPct >= th) {
        if (notified.has(key)) continue
        notified.add(key)
        const reset = w.resetsAt ? ` · ${fmtResetKo(w.resetsAt)} 초기화` : ''
        notify(
          `${name} ${w.label} 한도 ${th >= 100 ? '도달' : '경고'}`,
          `${name} ${w.label} 한도를 ${Math.round(w.usedPct)}% 썼어요${reset}`
        )
      } else notified.delete(key) // below again (new reset period) -> re-arm
    }
  }
}

// ---------- reading ----------
async function readOne(engine: Engine): Promise<void> {
  lastReadAt[engine] = Date.now()
  delete billing[engine] // judged again on every read (the account may have changed)
  try {
    const src = engine === 'claude' ? await readClaude() : await readCodex()
    if (disposed) return
    state[engine] = src
    recordReadings(engine, src)
    checkAlerts(engine, src)
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 120) : '읽기 실패'
    const notFound = /없음$/.test(msg)
    const prev = state[engine]
    if (notFound && !prev) {
      /* CLI not installed: leave the source absent */
    } else if (prev) state[engine] = { ...prev, stale: true, error: msg }
    else state[engine] = { windows: [], updatedAt: 0, stale: true, error: msg }
  }
}

/** the read going on now: later callers wait for it instead of starting another agy */
let agyRun: Promise<void> | null = null
let agyLastReadAt = 0
/** goes up when the Antigravity settings change: a read started before that is not used */
let agyEpoch = 0

async function readAgyOnce(): Promise<void> {
  const epoch = agyEpoch
  agyLastReadAt = Date.now()
  let next: LimitSource
  try {
    next = { windows: parseAgyUsage(await readAgyUsage()), updatedAt: Date.now() }
  } catch (e) {
    const error = e instanceof Error ? e.message.slice(0, 120) : '읽기 실패'
    next = { ...(state.antigravity ?? { windows: [], updatedAt: 0 }), stale: true, error }
  }
  if (disposed || epoch !== agyEpoch || !agyAllowed()) return
  state.antigravity = next
  push()
}

/** reads again when the settings changed meanwhile, so whoever waits gets the numbers of the settings now */
async function readAgyLatest(): Promise<void> {
  let epoch: number
  do {
    epoch = agyEpoch
    await readAgyOnce()
  } while (epoch !== agyEpoch && !disposed && agyAllowed())
}

/** Antigravity on its own (a slow agy never holds up the other two). Off = nothing is started. */
function readAgy(minGap: number): Promise<void> {
  if (agyRun) return agyRun
  if (disposed || !agyAllowed() || Date.now() - agyLastReadAt < minGap) return Promise.resolve()
  agyRun = readAgyLatest().finally(() => (agyRun = null))
  return agyRun
}

/** Switched on / off, or another agy path: the old numbers go away and are read again (when on). */
function agySettingsChanged(): void {
  agyEpoch++
  if (state.antigravity) {
    delete state.antigravity
    push()
  }
  void readAgy(0)
}

async function readAll(minGap: number): Promise<void> {
  if (reading || disposed) return
  reading = true
  try {
    for (const engine of ['claude', 'codex'] as Engine[]) {
      if (Date.now() - lastReadAt[engine] < minGap) continue
      await readOne(engine)
    }
  } finally {
    reading = false
    push()
  }
}

function intervalMs(): number {
  const min = visible ? Math.max(2, usageSettings().intervalMin || 5) : HIDDEN_INTERVAL_MIN
  return min * 60_000
}

function scheduleNext(delay: number): void {
  clearTimeout(timer)
  if (disposed) return
  timer = setTimeout(async () => {
    void readAgy(MIN_AUTO_GAP_MS)
    await readAll(MIN_AUTO_GAP_MS)
    scheduleNext(intervalMs())
  }, Math.max(delay, 5_000))
}

let hintTimer: ReturnType<typeof setTimeout> | undefined
/** Claude limits a run reported as used up, with their reset time (memory only; ./limitHintCore.ts) */
let holds: LimitHolds = {}
let holdsAt = 0
let holdTimer: ReturnType<typeof setTimeout> | undefined

/** At the end of the earliest hold: drop it, tell the windows, and read the official numbers again. */
function armHoldTimer(): void {
  clearTimeout(holdTimer)
  const end = nextHoldEnd(holds, Date.now())
  if (end === null || disposed) return
  // setTimeout takes at most 2^31-1 ms; a longer wait is simply re-armed
  holdTimer = setTimeout(() => {
    holds = liveHolds(holds, Date.now())
    push()
    armHoldTimer()
    void readAll(MIN_RUN_GAP_MS)
  }, Math.min(Math.max(end - Date.now() + 1_000, 1_000), 2_000_000_000))
}

/**
 * A Claude Code rate_limit_event arrived during a run.
 *  - status 'rejected' with a reset time: that limit is held as "used up" until then; 'allowed' of the same limit
 *    releases it (rules: ./limitHintCore.ts).
 *  - its utilization unit is undocumented (0-1 vs 0-100), so that value is not used: every event is also a signal
 *    to re-read the official numbers (debounced, at most once per MIN_RUN_GAP_MS).
 */
function applyHint(hint?: LimitHint): void {
  const r = applyLimitHint(holds, hint, Date.now())
  holds = r.holds
  if (r.changed) {
    holdsAt = Date.now()
    armHoldTimer()
    push()
  }
  clearTimeout(hintTimer)
  hintTimer = setTimeout(async () => {
    if (reading || disposed || Date.now() - lastReadAt.claude < MIN_RUN_GAP_MS) return
    reading = true
    try {
      await readOne('claude')
    } finally {
      reading = false
      push()
    }
  }, 3_000)
}

export function initLimits(win: BrowserWindow): void {
  mainWin = win
  disposed = false
  offs.push(
    hubEvents.on('limits:claude-hint', applyHint),
    hubEvents.on('cc:run-end', ({ engine }) => {
      if (engine === 'antigravity') {
        clearTimeout(agyRunTimer)
        agyRunTimer = setTimeout(() => void readAgy(MIN_RUN_GAP_MS), 5_000)
        return
      }
      clearTimeout(runTimer)
      runTimer = setTimeout(() => void readAll(MIN_RUN_GAP_MS), 5_000)
    }),
    hubEvents.on('window:visibility', ({ visible: v }) => {
      visible = v
      scheduleNext(Math.max(intervalMs() - (Date.now() - Math.max(lastReadAt.claude, lastReadAt.codex)), 5_000))
    }),
    hubEvents.on('settings:changed', ({ key }) => {
      if (key === 'usage') scheduleNext(intervalMs())
      if (key === 'antigravity') agySettingsChanged()
    })
  )
  scheduleNext(10_000)
}

export function registerLimitsIpc(): void {
  registerLedgerIpc()
  loadHistory()
  handle('usage:limits', () => getLimits())
  handle('usage:advisorPrefs', (req) => setAdvisorPrefs(req))
  handle('usage:limitsRefresh', async () => {
    const since = Date.now() - lastManualAt
    if (since < MANUAL_GAP_MS || reading) {
      return { throttled: true, nextInMs: Math.max(0, MANUAL_GAP_MS - since), limits: getLimits() }
    }
    lastManualAt = Date.now()
    await Promise.all([readAll(0), readAgy(0)])
    scheduleNext(intervalMs())
    return { throttled: false, nextInMs: 0, limits: getLimits() }
  })
}

export function disposeLimits(): void {
  disposed = true
  clearTimeout(timer)
  clearTimeout(runTimer)
  clearTimeout(agyRunTimer)
  clearTimeout(hintTimer)
  clearTimeout(holdTimer)
  clearTimeout(pushTimer)
  if (historySaveTimer) {
    clearTimeout(historySaveTimer)
    const out: Record<string, Reading[]> = {}
    for (const [k, v] of history) out[k] = v
    try {
      fs.writeFileSync(historyFile(), JSON.stringify(out))
    } catch {
      /* ignore */
    }
  }
  offs.splice(0).forEach((f) => f())
  mainWin = null
}

// [usage] Usage collection entry. Owner: usage-tracker-dev
// Called from src/main/index.ts and src/main/ipc/index.ts.
import { Notification, type BrowserWindow } from 'electron'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getDb } from '../storage/db'
import { settings } from '../storage/settings'
import { getService, listWebServiceDefs } from '../services'
import type { UsageHistoryRow, UsageStatus } from '../../shared/ipc'
import { pollUsagePage, disposePoller } from './claudePoller'
import { approxTokens } from './tokens'
import { disposeLimits, initLimits, registerLimitsIpc } from './limits'

const MIN_GAP_MS = 2 * 60_000
const HIDDEN_INTERVAL_MIN = 15
const LIMIT_STATUS_MS = 60 * 60_000
const LIMIT_NOTIFY_GAP_MS = 30 * 60_000
const PRUNE_DAYS = 120

interface OfficialState {
  sessionPct?: number
  weeklyPct?: number
  resetAt?: number
  resetText?: string
  lastOkAt?: number
  hint?: string
  failed: boolean
}

let mainWin: BrowserWindow | null = null
const offs: Array<() => void> = []
const official = new Map<string, OfficialState>()
const limitAt = new Map<string, number>()
const limitNotifiedAt = new Map<string, number>()
/** serviceId -> (source -> message). source: 'custom' | 'detect' | 'other' (selector failures from send/broadcast) */
const injectErrors = new Map<string, Map<string, string>>()
/** Injection/detector succeeded for that service: drop its old ⚠ (that source, plus unsourced ones) and refresh the UI. */
export function clearInjectError(serviceId: string, source: 'custom' | 'detect'): void {
  const m = injectErrors.get(serviceId)
  if (!m) return
  const had = m.delete(source) || m.delete('other')
  if (!m.size) injectErrors.delete(serviceId)
  if (had) schedulePush()
}
/** TODO(api-stage): exact tokens/cost per service, filled through setExactUsage() */
const exact = new Map<string, { exactTokensToday?: number; costTodayKrw?: number }>()
const notified = new Set<string>()
let visible = true
let pollTimer: NodeJS.Timeout | undefined
let pushTimer: NodeJS.Timeout | undefined
let lastPollAt = 0
let polling = false
let disposed = false

/** [hook for the optional api stage] Provide exact tokens / cost for a service; shown in the status bar. */
export function setExactUsage(
  serviceId: string,
  v: { exactTokensToday?: number; costTodayKrw?: number }
): void {
  exact.set(serviceId, v)
  schedulePush()
}

const usageSettings = (): { intervalMin: number; alertPct: number; notify: boolean } => {
  const u = settings().get('usage')
  return { intervalMin: u?.intervalMin ?? 5, alertPct: u?.alertPct ?? 80, notify: u?.notify ?? true }
}

function startOfToday(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function record(serviceId: string, type: 'message' | 'response' | 'limit', tin: number, tout: number, at: number): void {
  try {
    getDb()
      .prepare(
        'INSERT INTO usage_events (service_id, type, tokens_in_approx, tokens_out_approx, created_at) VALUES (?,?,?,?,?)'
      )
      .run(serviceId, type, tin, tout, at)
  } catch (e) {
    console.warn('[usage] record failed', e)
  }
}

function todayTotals(serviceId: string): { messages: number; tokens: number } {
  const r = getDb()
    .prepare(
      `SELECT SUM(type='message') AS m, SUM(tokens_in_approx + tokens_out_approx) AS t
       FROM usage_events WHERE service_id = ? AND created_at >= ?`
    )
    .get(serviceId, startOfToday()) as { m: number | null; t: number | null }
  return { messages: r.m ?? 0, tokens: r.t ?? 0 }
}

function buildStatuses(): UsageStatus[] {
  const now = Date.now()
  return listWebServiceDefs().map((def) => {
    const mode = def.usage?.mode ?? 'count'
    const totals = todayTotals(def.id)
    const o = official.get(def.id)
    const ex = exact.get(def.id)
    const lim = limitAt.get(def.id)
    let status: UsageStatus['status'] = 'ok'
    if (mode === 'official-page' && (!o || o.failed || o.lastOkAt === undefined)) status = 'unknown'
    if (lim && now - lim < LIMIT_STATUS_MS) status = 'limit'
    return {
      serviceId: def.id,
      name: def.name,
      mode,
      sessionPct: o?.sessionPct,
      weeklyPct: o?.weeklyPct,
      resetAt: o?.resetAt,
      resetText: o?.resetText,
      todayMessages: totals.messages,
      approxTokensToday: totals.tokens,
      exactTokensToday: ex?.exactTokensToday,
      costTodayKrw: ex?.costTodayKrw,
      status,
      alertPct: usageSettings().alertPct,
      updatedAt: now,
      lastOkAt: o?.lastOkAt,
      hint: mode === 'official-page' ? o?.hint : undefined,
      injectError: [...(injectErrors.get(def.id)?.values() ?? [])].pop()
    }
  })
}

function schedulePush(): void {
  if (pushTimer || disposed) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('usage:update', buildStatuses())
  }, 250)
}

function notify(title: string, body: string): void {
  if (!usageSettings().notify || !Notification.isSupported()) return
  try {
    new Notification({ title, body }).show()
  } catch {
    /* ignore */
  }
}

/** Notify when pct crosses alertPct and 100; re-arm once it drops below (new reset window). */
function checkThresholds(name: string, serviceId: string, label: string, pct: number | undefined): void {
  if (pct === undefined) return
  const alert = usageSettings().alertPct
  for (const th of new Set([alert, 100])) {
    const key = `${serviceId}:${label}:${th}`
    if (pct >= th) {
      if (!notified.has(key)) {
        notified.add(key)
        notify(`${name} 사용량 ${th >= 100 ? '한도 도달' : '경고'}`, `${label} 사용량이 ${Math.round(pct)}%입니다.`)
      }
    } else notified.delete(key)
  }
}

async function pollOfficial(): Promise<void> {
  if (polling || disposed) return
  polling = true
  lastPollAt = Date.now()
  try {
    for (const def of listWebServiceDefs()) {
      if (def.usage?.mode !== 'official-page' || !def.usage.url) continue
      const prev = official.get(def.id)
      const res = await pollUsagePage(`persist:${def.id}`, def.usage.url)
      if (disposed) return
      if (res.ok) {
        const d = res.data
        official.set(def.id, { ...d, lastOkAt: Date.now(), failed: false })
        try {
          getDb()
            .prepare(
              'INSERT INTO usage_snapshots (service_id, session_pct, weekly_pct, reset_at, created_at) VALUES (?,?,?,?,?)'
            )
            .run(def.id, d.sessionPct ?? null, d.weeklyPct ?? null, d.resetAt ?? null, Date.now())
        } catch (e) {
          console.warn('[usage] snapshot failed', e)
        }
        checkThresholds(def.name, def.id, '세션', d.sessionPct)
        checkThresholds(def.name, def.id, '주간', d.weeklyPct)
      } else {
        official.set(def.id, {
          failed: true,
          lastOkAt: prev?.lastOkAt,
          hint: res.loggedOut ? `${def.name} 탭에서 로그인 필요` : '사용량 페이지를 읽지 못함'
        })
      }
    }
  } catch (e) {
    console.warn('[usage] poll error', e)
  } finally {
    polling = false
    schedulePush()
  }
}

function intervalMs(): number {
  const min = visible ? Math.max(2, usageSettings().intervalMin || 5) : HIDDEN_INTERVAL_MIN
  return min * 60_000
}

function scheduleNext(delay?: number): void {
  clearTimeout(pollTimer)
  if (disposed) return
  const wait = Math.max(delay ?? intervalMs() - (Date.now() - lastPollAt), 5_000)
  pollTimer = setTimeout(async () => {
    if (Date.now() - lastPollAt >= MIN_GAP_MS) await pollOfficial()
    scheduleNext(intervalMs())
  }, wait)
}

function hasOfficialServices(): boolean {
  return listWebServiceDefs().some((d) => d.usage?.mode === 'official-page' && d.usage.url)
}

function getHistory(days: number): UsageHistoryRow[] {
  const since = startOfToday() - (days - 1) * 86400000
  return getDb()
    .prepare(
      `SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', 'localtime') AS date,
              service_id AS serviceId,
              SUM(type='message') AS messages,
              SUM(tokens_in_approx + tokens_out_approx) AS tokens
       FROM usage_events WHERE created_at >= ?
       GROUP BY date, service_id ORDER BY date`
    )
    .all(since) as UsageHistoryRow[]
}

/** Called once after the main window exists. Start polling, subscribe to hubEvents. */
export function initUsage(win: BrowserWindow): void {
  mainWin = win
  disposed = false
  initLimits(win)
  try {
    getDb().prepare('DELETE FROM usage_events WHERE created_at < ?').run(Date.now() - PRUNE_DAYS * 86400000)
    getDb().prepare('DELETE FROM usage_snapshots WHERE created_at < ?').run(Date.now() - PRUNE_DAYS * 86400000)
    // restore last successful read time so "unknown" can show it
    for (const def of listWebServiceDefs()) {
      const r = getDb()
        .prepare('SELECT created_at FROM usage_snapshots WHERE service_id = ? ORDER BY id DESC LIMIT 1')
        .get(def.id) as { created_at: number } | undefined
      if (r) official.set(def.id, { failed: true, lastOkAt: r.created_at })
    }
  } catch (e) {
    console.warn('[usage] init db failed', e)
  }

  offs.push(
    hubEvents.on('site:message-sent', ({ serviceId, text, at }) => {
      record(serviceId, 'message', approxTokens(text), 0, at)
      schedulePush()
    }),
    hubEvents.on('site:response', ({ serviceId, text, at }) => {
      record(serviceId, 'response', 0, approxTokens(text), at)
      schedulePush()
    }),
    hubEvents.on('site:limit-hit', ({ serviceId, at }) => {
      limitAt.set(serviceId, at)
      record(serviceId, 'limit', 0, 0, at)
      const last = limitNotifiedAt.get(serviceId) ?? 0
      if (Date.now() - last > LIMIT_NOTIFY_GAP_MS) {
        limitNotifiedAt.set(serviceId, Date.now())
        notify(`${getService(serviceId)?.name ?? serviceId} 한도 도달`, '사용 한도 메시지가 감지되었습니다.')
      }
      schedulePush()
    }),
    hubEvents.on('site:inject-error', ({ serviceId, message, source }) => {
      const m = injectErrors.get(serviceId) ?? new Map<string, string>()
      m.delete(source ?? 'other') // re-insert so the newest message is last
      m.set(source ?? 'other', message)
      injectErrors.set(serviceId, m)
      schedulePush()
    }),
    hubEvents.on('window:visibility', ({ visible: v }) => {
      visible = v
      if (hasOfficialServices()) scheduleNext()
    }),
    hubEvents.on('settings:changed', ({ key }) => {
      if (key === 'usage' && hasOfficialServices()) scheduleNext()
      schedulePush()
    }),
    hubEvents.on('services:changed', () => {
      if (hasOfficialServices()) scheduleNext()
      schedulePush()
    })
  )

  // First read shortly after startup (let the service tabs boot first)
  if (hasOfficialServices()) scheduleNext(20_000)
}

/** Register usage:* IPC handlers (use handle() from ../ipc/handle). */
export function registerUsageIpc(): void {
  registerLimitsIpc()
  handle('usage:getStatus', () => buildStatuses())
  handle('usage:getHistory', ({ days }) => {
    const d = days === 30 ? 30 : 7
    return { days: d, rows: getHistory(d) }
  })
  handle('usage:refreshNow', async () => {
    const since = Date.now() - lastPollAt
    if (since < MIN_GAP_MS || polling) {
      return { throttled: true, nextInMs: Math.max(0, MIN_GAP_MS - since), statuses: buildStatuses() }
    }
    if (hasOfficialServices()) {
      await pollOfficial()
      scheduleNext()
    }
    return { throttled: false, nextInMs: 0, statuses: buildStatuses() }
  })
}

/** Called on quit: stop timers, destroy hidden views. */
export function disposeUsage(): void {
  disposed = true
  disposeLimits()
  clearTimeout(pollTimer)
  clearTimeout(pushTimer)
  offs.splice(0).forEach((f) => f())
  disposePoller()
  mainWin = null
}

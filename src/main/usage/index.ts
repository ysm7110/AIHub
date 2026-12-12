// [usage] Usage collection entry. Owner: usage-tracker-dev
// Called from src/main/index.ts and src/main/ipc/index.ts.
import { Notification, type BrowserWindow } from 'electron'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getDb } from '../storage/db'
import { settings } from '../storage/settings'
import { canInject, getService, listWebServiceDefs } from '../services'
import type { UsageHistoryRow, UsageStatus } from '../../shared/ipc'
import { approxTokens } from './tokens'
import { disposeLimits, getLimits, initLimits, registerLimitsIpc } from './limits'

const LIMIT_STATUS_MS = 60 * 60_000
const LIMIT_NOTIFY_GAP_MS = 30 * 60_000
const PRUNE_DAYS = 120

let mainWin: BrowserWindow | null = null
const offs: Array<() => void> = []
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
let pushTimer: NodeJS.Timeout | undefined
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
    // Plan limits come only from the Claude Code login (limits.ts); the claude.ai page is never loaded.
    const src = mode === 'plan-limits' ? getLimits().claude : undefined
    const wins = src?.windows ?? []
    const sess = wins.find((w) => w.key === 'five_hour') ?? wins[0]
    const week = wins.find((w) => w.key === 'seven_day') ?? wins.find((w) => w !== sess && /주간|7/.test(w.label))
    const ex = exact.get(def.id)
    const lim = limitAt.get(def.id)
    let status: UsageStatus['status'] = 'ok'
    if (mode === 'plan-limits' && (!src || !wins.length)) status = 'unknown'
    if (lim && now - lim < LIMIT_STATUS_MS) status = 'limit'
    return {
      serviceId: def.id,
      name: def.name,
      mode,
      sessionPct: sess?.usedPct,
      weeklyPct: week?.usedPct,
      resetAt: sess?.resetsAt ?? undefined,
      counted: mode !== 'none' && canInject(def.id),
      todayMessages: totals.messages,
      approxTokensToday: totals.tokens,
      exactTokensToday: ex?.exactTokensToday,
      costTodayKrw: ex?.costTodayKrw,
      status,
      alertPct: usageSettings().alertPct,
      updatedAt: now,
      lastOkAt: src?.updatedAt,
      stale: src?.stale || undefined,
      hint: mode === 'plan-limits' && !wins.length ? 'Claude Code 로그인 필요' : undefined,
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

/** Called once after the main window exists. Subscribe to hubEvents. */
export function initUsage(win: BrowserWindow): void {
  mainWin = win
  disposed = false
  initLimits(win)
  try {
    getDb().prepare('DELETE FROM usage_events WHERE created_at < ?').run(Date.now() - PRUNE_DAYS * 86400000)
    getDb().prepare('DELETE FROM usage_snapshots WHERE created_at < ?').run(Date.now() - PRUNE_DAYS * 86400000)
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
    hubEvents.on('settings:changed', () => schedulePush()),
    hubEvents.on('services:changed', () => schedulePush())
  )
}

/** Register usage:* IPC handlers (use handle() from ../ipc/handle). */
export function registerUsageIpc(): void {
  registerLimitsIpc()
  handle('usage:getStatus', () => buildStatuses())
  handle('usage:getHistory', ({ days }) => {
    const d = days === 30 ? 30 : 7
    const rows = getHistory(d)
    const names: Record<string, string> = {}
    for (const r of rows) names[r.serviceId] ??= getService(r.serviceId)?.name ?? r.serviceId
    return { days: d, rows, names }
  })
}

/** Called on quit: stop timers. */
export function disposeUsage(): void {
  disposed = true
  disposeLimits()
  clearTimeout(pushTimer)
  offs.splice(0).forEach((f) => f())
  mainWin = null
}

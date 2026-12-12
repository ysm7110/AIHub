// [cc] Token usage per engine tab (cc:usageSummary, summed in main by SQL). Periods use this PC's local time:
// today = local midnight, week = Monday 00:00, month = the 1st 00:00.
import { useEffect, useState } from 'react'
import type { CcEngine, CcUsageSummary, CcUsageTotals } from '../../shared/ipc'
import { useLimits } from '../StatusBar'

/**
 * true = hide dollar amounts. Dollars show only when the main process is sure this engine bills per use (Claude with an API
 * key and no subscription, read from the SDK's account info; see usage/limits.ts). Subscription, unknown, failed read, expired
 * login -> hidden. Codex / Antigravity have no such signal -> always hidden.
 */
export function useHideCost(engine: CcEngine): boolean {
  const limits = useLimits()
  return !(engine === 'claude' && limits.claude?.billing === 'api')
}

export type UsagePeriod = 'today' | 'week' | 'month' | 'all'
export const USAGE_PERIODS: UsagePeriod[] = ['today', 'week', 'month', 'all']
export const PERIOD_SHORT: Record<UsagePeriod, string> = { today: '오늘', week: '주', month: '월', all: '전체' }
export const PERIOD_LONG: Record<UsagePeriod, string> = {
  today: '오늘 (자정부터)',
  week: '이번 주 (월요일부터)',
  month: '이번 달 (1일부터)',
  all: '전체 기간'
}

/** epoch ms where the period starts (local time); undefined = all time */
export function periodStart(p: UsagePeriod, now = new Date()): number | undefined {
  const y = now.getFullYear()
  const m = now.getMonth()
  const d = now.getDate()
  if (p === 'today') return new Date(y, m, d).getTime()
  if (p === 'week') return new Date(y, m, d - ((now.getDay() + 6) % 7)).getTime()
  if (p === 'month') return new Date(y, m, 1).getTime()
  return undefined
}

export const ZERO: CcUsageTotals = { in: 0, out: 0, runs: 0, costUsd: 0 }

/** 345 -> "345", 12345 -> "1.2만", 123456789 -> "1.2억" (same style as runCore fmtTok) */
export const fmtTok = (n: number): string =>
  n >= 100_000_000 ? `${(n / 100_000_000).toFixed(1)}억` : n >= 10000 ? `${(n / 10000).toFixed(1)}만` : n.toLocaleString('ko-KR')
/** exact number for tooltips */
export const exact = (n: number): string => `${n.toLocaleString('ko-KR')} 토큰`
export const fmtUsd = (v: number): string => `$${v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(2)}`
export const fmtKrw = (usd: number, rate: number): string => `${Math.round(usd * rate).toLocaleString('ko-KR')}원`

export interface UsageData {
  loaded: boolean
  /** selected period */
  period: CcUsageSummary
  /** today (shown even when the card is folded) */
  today: CcUsageTotals
  /** all-time per room (room list) */
  allByRoom: Record<string, CcUsageTotals>
  usdToKrw: number
}

const EMPTY: CcUsageSummary = { total: ZERO, byRoom: {}, usdToKrw: 0 }

/** tick: store usageTick (a run log was saved / a room was deleted) */
export function useUsage(engine: CcEngine, period: UsagePeriod, tick: number): UsageData {
  const [data, setData] = useState<UsageData>({
    loaded: false,
    period: EMPTY,
    today: ZERO,
    allByRoom: {},
    usdToKrw: 0
  })
  // re-read every 5 minutes too, so "today" / "this week" roll over at midnight without a new run
  const [clock, setClock] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setClock((c) => c + 1), 5 * 60_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    let alive = true
    const ask = (since?: number): Promise<CcUsageSummary> =>
      window.hub.invoke('cc:usageSummary', since === undefined ? { engine } : { engine, since })
    const now = new Date()
    const all = ask()
    const today = ask(periodStart('today', now))
    const sel = period === 'all' ? all : period === 'today' ? today : ask(periodStart(period, now))
    Promise.all([all, today, sel])
      .then(([a, t, s]) => {
        if (alive) setData({ loaded: true, period: s, today: t.total, allByRoom: a.byRoom, usdToKrw: s.usdToKrw })
      })
      .catch(() => {
        /* keep the last numbers */
      })
    return () => {
      alive = false
    }
  }, [engine, period, tick, clock])

  return data
}

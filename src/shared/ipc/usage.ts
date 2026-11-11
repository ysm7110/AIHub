// [usage] Usage status bar channels. Owner: usage-tracker-dev

export type UsageState = 'ok' | 'unknown' | 'limit'

/** One status-bar cell. Official numbers are exact; *Approx / today* numbers are app estimates (show with ≈). */
export interface UsageStatus {
  serviceId: string
  name: string
  mode: 'official-page' | 'count' | 'none'
  sessionPct?: number
  weeklyPct?: number
  /** epoch ms of the next reset (session) when it could be parsed */
  resetAt?: number
  /** raw reset text from the page, fallback when resetAt is unknown */
  resetText?: string
  todayMessages?: number
  approxTokensToday?: number
  // TODO(api-stage): filled by the optional API tab via setExactUsage() in src/main/usage
  exactTokensToday?: number
  costTodayKrw?: number
  status: UsageState
  /** warning threshold (settings usage.alertPct) */
  alertPct: number
  updatedAt: number
  /** last successful official read (epoch ms) */
  lastOkAt?: number
  /** short hint for 'unknown', e.g. login needed */
  hint?: string
  /** last inject error message (shown as warning) */
  injectError?: string
}

export interface UsageHistoryRow {
  /** local date YYYY-MM-DD */
  date: string
  serviceId: string
  messages: number
  tokens: number
}

/** One plan-limit window (5-hour, weekly, ...). usedPct is an official number (0-100). */
export interface LimitWindow {
  key: string
  label: string
  usedPct: number
  /** epoch ms, null when unknown */
  resetsAt: number | null
}

export interface LimitSource {
  plan?: string
  windows: LimitWindow[]
  /** last successful read (epoch ms) */
  updatedAt: number
  /** true when the latest read failed and the values are the last good ones */
  stale?: boolean
  error?: string
}

/** Subscription plan limits per engine; a key is absent when the CLI is not installed / never read. */
export interface UsageLimits {
  claude?: LimitSource
  codex?: LimitSource
}

export interface UsageInvoke {
  'usage:limits': { req: void; res: UsageLimits }
  /** Read plan limits now (manual refresh, limited to once per 60 s). */
  'usage:limitsRefresh': { req: void; res: { throttled: boolean; nextInMs: number; limits: UsageLimits } }
  'usage:getStatus': { req: void; res: UsageStatus[] }
  'usage:getHistory': { req: { days: 7 | 30 }; res: { days: number; rows: UsageHistoryRow[] } }
  /** Re-read official pages now (still limited to once per 2 minutes). */
  'usage:refreshNow': { req: void; res: { throttled: boolean; nextInMs: number; statuses: UsageStatus[] } }
}

export interface UsageEvents {
  'usage:update': UsageStatus[]
  'usage:limitsUpdate': UsageLimits
}

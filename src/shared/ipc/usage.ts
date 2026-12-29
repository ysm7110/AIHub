// [usage] Usage status bar channels. Owner: usage-tracker-dev

export type UsageState = 'ok' | 'unknown' | 'limit'

/** One status-bar cell. Official numbers are exact; *Approx / today* numbers are app estimates (show with ≈). */
export interface UsageStatus {
  serviceId: string
  name: string
  mode: 'plan-limits' | 'count' | 'none'
  sessionPct?: number
  weeklyPct?: number
  /** epoch ms of the next reset (session) when it could be parsed */
  resetAt?: number
  /** true when the app counts this tab's messages (it watches the page). false = nothing is counted (noInject / mode none) */
  counted?: boolean
  todayMessages?: number
  approxTokensToday?: number
  // TODO(api-stage): filled by the optional API tab via setExactUsage() in src/main/usage
  exactTokensToday?: number
  costTodayKrw?: number
  status: UsageState
  /** warning threshold (settings usage.alertPct) */
  alertPct: number
  updatedAt: number
  /** last successful plan-limit read (epoch ms) */
  lastOkAt?: number
  /** true when the latest plan-limit read failed and the values are the last good ones */
  stale?: boolean
  /** short hint for 'unknown', e.g. Claude Code login needed */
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

/** Antigravity counts Gemini models and the others (Claude, GPT) apart, each with its own 5-hour and weekly limit. */
export type AgyLimitGroup = 'gemini' | 'other'

/** One plan-limit window (5-hour, weekly, ...). usedPct is an official number (0-100). */
export interface LimitWindow {
  key: string
  label: string
  usedPct: number
  /** epoch ms, null when unknown */
  resetsAt: number | null
  /** Antigravity only: which models share this limit */
  group?: AgyLimitGroup
  /** 한도 도우미: burn rate from recent readings (pct per hour); absent = not enough data */
  ratePctPerHour?: number
  /** epoch ms when 100% is reached at the current rate; null/absent = not before the reset */
  exhaustAt?: number | null
  /** 'ok' = the rate rests on >= 2 readings spanning >= 10 min (an estimate, never an official number) */
  confidence?: 'low' | 'ok'
}

export interface LimitSource {
  plan?: string
  windows: LimitWindow[]
  /** last successful read (epoch ms) */
  updatedAt: number
  /** true when the latest read failed and the values are the last good ones */
  stale?: boolean
  error?: string
  /** 'api' only when the SDK says an API key / console key pays per use (firstParty, key in use, no subscription); absent = unknown or subscription */
  billing?: 'api'
}

/** Subscription plan limits per engine; a key is absent when the CLI is not installed / never read. */
export interface UsageLimits {
  claude?: LimitSource
  codex?: LimitSource
  /** windows of both model groups (LimitWindow.group); no forecast, no alerts. Absent while Antigravity is off */
  antigravity?: LimitSource
}

/** 한도 도우미 preferences (settings usage.advisor / usage.deferOff). */
export interface LimitAdvisorPrefs {
  /** banner + forecast lines on (default true) */
  enabled: boolean
  /** schedule ids whose "한도가 부족하면 초기화 뒤로 미루기" is OFF (default = ON for every schedule) */
  deferOff: string[]
}

/** 토큰 가계부 result (Claude Code only, read from ~/.claude/projects). Relative cost = tokens x weights, not money. */
export interface LedgerResult {
  days: 1 | 7 | 30
  from: string
  totals: { input: number; cacheWrite: number; cacheRead: number; output: number; calls: number }
  share: { input: number; cacheWrite: number; cacheRead: number; output: number }
  weights: { input: number; cacheWrite: number; cacheRead: number; output: number }
  /** whole-period cache hit rate 0..1 (null = no data) */
  cacheHit: number | null
  /** today's relative cost vs the line (budget from ledger.user.json, else the average of earlier days) */
  daily: { today: number; line: number; lineKind: 'budget' | 'average' | 'none' }
  rooms: Array<{
    sessionId: string
    roomId: string | null
    name: string
    project: string
    calls: number
    avgCacheRead: number
    /** cache hit rate 0..1 */
    cacheHit: number
    cost: number
    costShare: number
  }>
  tools: Array<{ tool: string; chars: number; count: number; share: number }>
  files: number
  computedAt: number
}

export interface UsageInvoke {
  'usage:ledger': { req: { days: 1 | 7 | 30 }; res: LedgerResult }
  /** read, or change (enabled / one schedule's deferral) the 한도 도우미 preferences */
  'usage:advisorPrefs': { req: { enabled?: boolean; schedule?: { id: string; defer: boolean } } | void; res: LimitAdvisorPrefs }
  'usage:limits': { req: void; res: UsageLimits }
  /** Read plan limits now (manual refresh, limited to once per 60 s). */
  'usage:limitsRefresh': { req: void; res: { throttled: boolean; nextInMs: number; limits: UsageLimits } }
  'usage:getStatus': { req: void; res: UsageStatus[] }
  /** names: display name for every serviceId in rows (also tabs that are opened in the browser or were deleted) */
  'usage:getHistory': { req: { days: 7 | 30 }; res: { days: number; rows: UsageHistoryRow[]; names?: Record<string, string> } }
}

export interface UsageEvents {
  'usage:update': UsageStatus[]
  'usage:limitsUpdate': UsageLimits
}

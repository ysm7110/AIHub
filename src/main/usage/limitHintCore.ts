// [usage] Pure rules for a Claude Code rate_limit_event that arrived during a run (no Electron, no imports:
// tested by scripts/limit-hint.test.mjs). SDK type: SDKRateLimitInfo { status, resetsAt?, rateLimitType?, ... }.
// A 'rejected' event that says when the limit resets holds that window as "used up, resets at <time>" until the
// time passes or the same limit reports 'allowed' again. The official numbers read meanwhile do not undo it.

/** the limits that have a window of the same name in the official read (CLAUDE_LABELS of ./limits.ts) */
export const HINT_KEYS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const
/** a reset further away than this is not a value to trust (the longest window is 7 days) */
export const HINT_MAX_AHEAD_MS = 8 * 86_400_000
/** epoch values below this are seconds, above it milliseconds (1e11 s = year 5138, 1e11 ms = 1973) */
const SECONDS_BELOW = 1e11

export interface LimitHint {
  rateLimitType?: unknown
  status?: unknown
  resetsAt?: unknown
}

/** limit key -> when it resets (epoch ms) */
export type LimitHolds = Record<string, number>

export interface HintWindow {
  key: string
  label: string
  usedPct: number
  resetsAt: number | null
}

const isKey = (v: unknown): v is string => typeof v === 'string' && (HINT_KEYS as readonly string[]).includes(v)

/** resetsAt of an event as epoch ms (seconds or milliseconds accepted); null = absent, past, or too far away. */
export function hintResetMs(v: unknown, now: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null
  const ms = Math.round(v < SECONDS_BELOW ? v * 1000 : v)
  if (ms <= now || ms - now > HINT_MAX_AHEAD_MS) return null
  return ms
}

/** The holds that are still running at `now`. */
export function liveHolds(holds: LimitHolds, now: number): LimitHolds {
  const out: LimitHolds = {}
  for (const [k, t] of Object.entries(holds)) if (isKey(k) && typeof t === 'number' && t > now) out[k] = t
  return out
}

/**
 * The holds after this event (a new object; expired ones are dropped).
 *  - 'rejected' with a usable resetsAt: that limit is held until then (a later event replaces the time)
 *  - 'rejected' without one: nothing is held (an earlier hold of that limit stays as it is)
 *  - 'allowed' / 'allowed_warning' of a limit: its hold is released
 *  - other limit types (overage, ...) or no type: nothing changes
 */
export function applyLimitHint(holds: LimitHolds, hint: LimitHint | null | undefined, now: number): { holds: LimitHolds; changed: boolean } {
  const next = liveHolds(holds, now)
  const sig = (h: LimitHolds): string => JSON.stringify(Object.entries(h).sort(([a], [b]) => (a < b ? -1 : 1)))
  const key = hint?.rateLimitType
  if (hint && isKey(key)) {
    if (hint.status === 'rejected') {
      const t = hintResetMs(hint.resetsAt, now)
      if (t !== null) next[key] = t
    } else if (hint.status === 'allowed' || hint.status === 'allowed_warning') delete next[key]
  }
  return { holds: next, changed: sig(holds) !== sig(next) }
}

/** The official windows with the held limits shown as used up (a held limit without a window gets one). */
export function withHolds<W extends HintWindow>(windows: W[], holds: LimitHolds, labels: Record<string, string>, now: number): Array<W | HintWindow> {
  const live = liveHolds(holds, now)
  const out: Array<W | HintWindow> = windows.map((w) => (Object.hasOwn(live, w.key) ? { ...w, usedPct: 100, resetsAt: live[w.key] } : w))
  for (const key of HINT_KEYS) {
    if (live[key] === undefined || windows.some((w) => w.key === key)) continue
    out.push({ key, label: labels[key] ?? key, usedPct: 100, resetsAt: live[key] })
  }
  return out
}

/** When the next hold ends (epoch ms), or null. */
export function nextHoldEnd(holds: LimitHolds, now: number): number | null {
  const ts = Object.values(liveHolds(holds, now))
  return ts.length ? Math.min(...ts) : null
}

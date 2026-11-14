// [activity] "조용한 시간" clock check. Pure (no imports) so it can be tested without the app.

/** local time of day, 24 h "HH:MM" */
export const QUIET_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * Is `at` inside the quiet period? start is included, end is not. start > end spans midnight (23:00 -> 07:00).
 * start === end means "never" (an all-day silence set by mistake would hide every alert).
 */
export function isQuietAt(q: { enabled: boolean; start: string; end: string }, at: Date = new Date()): boolean {
  if (!q.enabled || !QUIET_TIME_RE.test(q.start) || !QUIET_TIME_RE.test(q.end)) return false
  const s = minutesOf(q.start)
  const e = minutesOf(q.end)
  if (s === e) return false
  const n = at.getHours() * 60 + at.getMinutes()
  return s < e ? n >= s && n < e : n >= s || n < e
}

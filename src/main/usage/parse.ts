// [usage] Tolerant parser for the claude.ai usage page text (Korean + English).

export interface ParsedUsage {
  sessionPct?: number
  weeklyPct?: number
  resetAt?: number
  resetText?: string
}

const SESSION_RE = /current session|session|현재 세션|세션/i
const WEEKLY_RE = /weekly|all models|week|주간|모든 모델|주\s*한도/i
const RESET_RE = /reset|초기화|재설정/i
const INVERT_RE = /remaining|left|남음|남았/i

/** Parse "2 hr 14 min", "2시간 14분", "45 minutes" into ms; undefined if no duration. */
export function parseDuration(s: string): number | undefined {
  let ms = 0
  let found = false
  const d = /(\d+)\s*(?:days?|d\b|일)/i.exec(s)
  const h = /(\d+)\s*(?:hours?|hrs?|h\b|시간)/i.exec(s)
  const m = /(\d+)\s*(?:minutes?|mins?|m\b|분)/i.exec(s)
  if (d) {
    ms += +d[1] * 86400000
    found = true
  }
  if (h) {
    ms += +h[1] * 3600000
    found = true
  }
  if (m) {
    ms += +m[1] * 60000
    found = true
  }
  return found ? ms : undefined
}

const EN_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const KO_DAYS = ['일', '월', '화', '수', '목', '금', '토']

/** "Resets Thu 9:00 AM" / "목요일 오전 9:00" -> next occurrence (epoch ms). */
function parseWeekdayTime(s: string, now: number): number | undefined {
  let dow = EN_DAYS.findIndex((d) => new RegExp(`\\b${d}`, 'i').test(s))
  if (dow < 0) dow = KO_DAYS.findIndex((d) => new RegExp(`${d}요일`).test(s))
  const t = /(\d{1,2}):(\d{2})\s*(am|pm|오전|오후)?|(오전|오후)\s*(\d{1,2})(?::(\d{2}))?/i.exec(s)
  if (!t) return undefined
  let hh: number
  let mm: number
  let ap: string | undefined
  if (t[1] !== undefined) {
    hh = +t[1]
    mm = +t[2]
    ap = t[3]
  } else {
    hh = +t[5]
    mm = t[6] ? +t[6] : 0
    ap = t[4]
  }
  if (ap && /pm|오후/i.test(ap) && hh < 12) hh += 12
  if (ap && /am|오전/i.test(ap) && hh === 12) hh = 0
  const base = new Date(now)
  base.setHours(hh, mm, 0, 0)
  let at = base.getTime()
  if (dow >= 0) at += ((dow - base.getDay() + 7) % 7) * 86400000
  if (at <= now) at += dow >= 0 ? 7 * 86400000 : 86400000
  return at
}

export function parseUsageText(text: string, now = Date.now()): ParsedUsage {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const out: ParsedUsage = {}
  let section: 'session' | 'weekly' | null = null
  let sessionResetLine: string | undefined
  for (const line of lines) {
    const pct = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(line)
    if (line.length < 40 && !pct) {
      if (WEEKLY_RE.test(line)) section = 'weekly'
      else if (SESSION_RE.test(line)) section = 'session'
    }
    if (RESET_RE.test(line) && section === 'session' && !sessionResetLine) sessionResetLine = line
    if (pct && section) {
      let v = Math.min(100, parseFloat(pct[1]))
      if (INVERT_RE.test(line)) v = 100 - v
      if (section === 'session' && out.sessionPct === undefined) out.sessionPct = v
      if (section === 'weekly' && out.weeklyPct === undefined) out.weeklyPct = v
    }
  }
  if (sessionResetLine) {
    out.resetText = sessionResetLine
    out.resetAt = parseDuration(sessionResetLine) !== undefined
      ? now + (parseDuration(sessionResetLine) as number)
      : parseWeekdayTime(sessionResetLine, now)
  }
  return out
}

export function hasUsage(p: ParsedUsage): boolean {
  return p.sessionPct !== undefined || p.weeklyPct !== undefined
}

/** Heuristic: page text of a logged-out / login page. */
export function looksLoggedOut(text: string, url: string): boolean {
  if (/\/(login|logout|signup)/i.test(url)) return true
  return /continue with (google|email)|log in|sign in|이메일로 계속|로그인|Google로 계속/i.test(text) && text.length < 1500
}

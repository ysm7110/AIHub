// [cc] 캐시 만료 전 안내 - pure logic (no Electron, no timers): settings check, when to warn, the keep-alive
// schedule, when it stops, and the numbers / words of the toast. Used by ./cacheWarn.ts; tested without the app.
//
// Why: Claude Code keeps a conversation in the prompt cache for about an hour after the last model call. Past that,
// the next message writes the whole conversation into the cache again (about 2x the input price) instead of reading
// it (about 0.1x). For a big conversation that is a lot of usage, so before the hour is over the room offers
// 정리해 두기 (/compact), a short keep-alive message every ~55 min for up to ~2 hours, or 그냥 두기.

export interface CacheWarnConfig {
  /** off = no warning in any room */
  enabled: boolean
  /** how long the cache lives after the last model call (minutes) */
  cacheMin: number
  /** warn this long after the last run ended (minutes; < cacheMin) */
  warnAfterMin: number
  /** only conversations at least this big (tokens) */
  minTokens: number
  /** [2시간만 유지]: one short message this long after the previous one ended (minutes; < cacheMin) */
  keepAliveIntervalMin: number
  /** [2시간만 유지]: no new keep-alive message is started later than this after the button (minutes) */
  keepAliveMaxMin: number
  /** the keep-alive message */
  keepAliveText: string
}

export const CACHE_WARN_DEFAULTS: CacheWarnConfig = {
  enabled: true,
  cacheMin: 60,
  warnAfterMin: 50,
  minTokens: 200_000,
  keepAliveIntervalMin: 55,
  keepAliveMaxMin: 120,
  keepAliveText: "캐시 유지용 확인이에요. 다른 작업은 하지 말고 '확인'이라고만 답해 주세요."
}

const MIN = 60_000

type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v)
const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

/** defaults file value + user file value (each key on its own; a bad value falls back to the default). */
export function cleanCacheWarnConfig(defRaw: unknown, userRaw: unknown): CacheWarnConfig {
  const d0 = isObj(defRaw) ? defRaw : {}
  const D = CACHE_WARN_DEFAULTS
  const d: CacheWarnConfig = {
    enabled: typeof d0.enabled === 'boolean' ? d0.enabled : D.enabled,
    cacheMin: int(d0.cacheMin, D.cacheMin, 5, 24 * 60),
    warnAfterMin: int(d0.warnAfterMin, D.warnAfterMin, 1, 24 * 60),
    minTokens: int(d0.minTokens, D.minTokens, 0, 10_000_000),
    keepAliveIntervalMin: int(d0.keepAliveIntervalMin, D.keepAliveIntervalMin, 1, 24 * 60),
    keepAliveMaxMin: int(d0.keepAliveMaxMin, D.keepAliveMaxMin, 1, 12 * 60),
    keepAliveText: typeof d0.keepAliveText === 'string' && d0.keepAliveText.trim() ? d0.keepAliveText.trim().slice(0, 500) : D.keepAliveText
  }
  const u = isObj(userRaw) ? userRaw : {}
  const c: CacheWarnConfig = {
    enabled: typeof u.enabled === 'boolean' ? u.enabled : d.enabled,
    cacheMin: int(u.cacheMin, d.cacheMin, 5, 24 * 60),
    warnAfterMin: int(u.warnAfterMin, d.warnAfterMin, 1, 24 * 60),
    minTokens: int(u.minTokens, d.minTokens, 0, 10_000_000),
    keepAliveIntervalMin: int(u.keepAliveIntervalMin, d.keepAliveIntervalMin, 1, 24 * 60),
    keepAliveMaxMin: int(u.keepAliveMaxMin, d.keepAliveMaxMin, 1, 12 * 60),
    keepAliveText: typeof u.keepAliveText === 'string' && u.keepAliveText.trim() ? u.keepAliveText.trim().slice(0, 500) : d.keepAliveText
  }
  // a warning / keep-alive after the cache is gone helps nobody: keep both inside the cache time
  if (c.warnAfterMin >= c.cacheMin) c.warnAfterMin = Math.max(1, c.cacheMin - 5)
  if (c.keepAliveIntervalMin >= c.cacheMin) c.keepAliveIntervalMin = Math.max(1, c.cacheMin - 3)
  return c
}

/** What the room looks like right after a run ended. */
export interface ArmInput {
  engine: string
  /** AI 회의 participant room */
  teamId: string | null
  sessionId: string | null
  usedTokens: number | null
  running: boolean
  /** the run that just ended was started by a schedule */
  scheduled: boolean
  /** the room's own switch (방 설정) */
  roomOn: boolean
}

/** null = arm the warning timer; otherwise why not (for tests / logs). */
export function armBlock(cfg: CacheWarnConfig, r: ArmInput): string | null {
  if (!cfg.enabled) return 'off'
  if (!r.roomOn) return 'room-off'
  if (r.engine !== 'claude') return 'engine'
  if (r.teamId) return 'team'
  if (r.scheduled) return 'scheduled'
  if (!r.sessionId) return 'no-session'
  if (r.running) return 'running'
  if (r.usedTokens === null || !Number.isFinite(r.usedTokens) || r.usedTokens < cfg.minTokens) return 'small'
  return null
}

export const warnAtOf = (cfg: CacheWarnConfig, lastEnd: number): number => lastEnd + cfg.warnAfterMin * MIN
export const expiresAtOf = (cfg: CacheWarnConfig, lastEnd: number): number => lastEnd + cfg.cacheMin * MIN

/** Minutes until the cache is gone, rounded up (0 or less = already gone). */
export function minutesLeft(expiresAt: number, now: number): number {
  return Math.ceil((expiresAt - now) / MIN)
}

/**
 * [2시간만 유지] pressed at `now`: when the first keep-alive message goes out (the interval after the last run's
 * end, or right away if that moment has passed), and the latest time a keep-alive message may start.
 * null = too late (the cache is already gone).
 */
export function startKeep(cfg: CacheWarnConfig, lastEnd: number, now: number): { nextAt: number; until: number } | null {
  if (now >= expiresAtOf(cfg, lastEnd)) return null
  return { nextAt: Math.max(now, lastEnd + cfg.keepAliveIntervalMin * MIN), until: now + cfg.keepAliveMaxMin * MIN }
}

/** A keep-alive message ended well at `endedAt`: when the next one goes out, or null = the time is used up (stop). */
export function nextKeepAt(cfg: CacheWarnConfig, endedAt: number, until: number): number | null {
  const at = endedAt + cfg.keepAliveIntervalMin * MIN
  return at > until ? null : at
}

/** Why a keep-alive cannot be sent now; null = send. */
export function keepSendBlock(s: { roomExists: boolean; running: boolean; hasSession: boolean; limitTight?: boolean }): string | null {
  if (!s.roomExists) return '방이 없어졌어요.'
  if (s.running) return '방이 실행 중이라 멈췄어요.'
  if (!s.hasSession) return '이어 갈 대화가 없어요.'
  if (s.limitTight) return '사용 한도가 거의 찼어요. 남은 한도를 아끼려고 멈췄어요.'
  return null
}

/** The cache hour starts at the run's last model call when it is known (a long answer may end minutes later). */
export const cacheBaseOf = (lastCallAt: number | undefined, endedAt: number): number =>
  typeof lastCallAt === 'number' && lastCallAt > 0 && lastCallAt <= endedAt ? lastCallAt : endedAt

/**
 * Usage windows (main's usage limits) -> near / at the cap? Same threshold as the 한도 배너 (alertPct), any window
 * that has not reset yet. Deliberately broad: when in doubt, no keep-alive message.
 */
export function limitTightOf(windows: { usedPct: number; resetsAt: number | null }[] | undefined, alertPct: number, now: number): boolean {
  return (windows ?? []).some((w) => (w.resetsAt === null || w.resetsAt > now) && w.usedPct >= alertPct)
}

/** 790000 -> "79만", 15000 -> "1.5만", 8000 -> "8,000" */
export function tokensKo(n: number): string {
  const v = Math.max(0, Math.round(n))
  if (v >= 100_000) return `${Math.round(v / 10_000)}만`
  if (v >= 10_000) return `${(v / 10_000).toFixed(1).replace(/\.0$/, '')}만`
  return v.toLocaleString('en-US')
}

/** Toast title (the toast body is the usual "눌러서 바로 보기"). approx = the size is only an estimate. */
export function warnToast(roomName: string, tokens: number, approx: boolean, left: number): string {
  const size = `${approx ? '약 ' : ''}${tokensKo(tokens)} 토큰`
  const when = left > 0 ? `약 ${left}분 뒤 캐시가 사라져요` : '캐시가 이미 사라졌어요'
  // the room name is cut first so the numbers always fit
  const tail = ` · ${when} (다음 메시지에 ${size} 다시 읽기)`
  return `${roomName.slice(0, Math.max(8, 120 - tail.length))}${tail}`.slice(0, 120)
}

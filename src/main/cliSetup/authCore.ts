// [cc/cliSetup] "Did a real run lose its sign-in?" The pure part (no imports at run time; tested by
// scripts/cli-login.test.mjs without the app). Plan: docs/plans/2026-12-21-login-status.md.
//
// Why: the official status commands only look at files on this PC (Codex said "Logged in" while the server had
// revoked the token). So a run that FAILED WITH A SIGN-IN ERROR is remembered per tool and shown in settings >
// 서비스 as "로그인 필요" until a newer run succeeded or the sign-in window ended its sign-in command with 0.
//
// How a runner (run-dev) uses this:
//   1. Decide from the TOOL'S OWN error output only (never the AI's answer text): the result/turn.failed/error
//      message, the exception text, the stderr you collected. Several pieces = pass them all:
//        const login = loginErrorIn(tool, [failMessage, stderrAll])      // setup.ts wraps isLoginError with the words
//                                                                        // from config/cli-setup.default.json
//   2. Remember the time the run STARTED (Date.now() before the spawn), not when it ended.
//   3. When the run ends send ONE event, no error text in it:
//        hubEvents.emit('cli:run-outcome', { tool, ok, login, startedAt })
//      ok = the run succeeded; login = it failed AND the tool said the sign-in is lost. A failure for another
//      reason is { ok: false, login: false } (changes nothing). Stopped-by-user runs: send nothing.
//   4. The room's error card uses the same isLoginError answer, so the room and settings never disagree.
//
// Rules (applyOutcome): only the run that STARTED LAST counts (startedAt > basedOn), so a late old failure never
// undoes a newer success and an old success never hides a newer failure. The sign-in window clears the mark only
// when its sign-in command ended with 0 (applyLoginWindow); the status command saying "in" never clears it.
// The words are in config/cli-setup.default.json "authWords" (case ignored, plain text, no regular expressions).

export type AuthTool = 'claude' | 'codex' | 'antigravity'
export const AUTH_TOOLS: readonly AuthTool[] = Object.freeze(['claude', 'codex', 'antigravity'] as const)

/** the words per tool (config/cli-setup.default.json "authWords") */
export type AuthWords = Readonly<Record<AuthTool, readonly string[]>>

/** the event 'cli:run-outcome' */
export interface RunOutcome {
  tool: AuthTool
  ok: boolean
  login: boolean
  startedAt: number
}

/** one tool's mark: expired = a run lost its sign-in; basedOn = ms of the last run (or sign-in) it was based on */
export interface AuthMark {
  expired: boolean
  basedOn: number
}
export type AuthState = Partial<Record<AuthTool, AuthMark>>

const MAX_WORDS = 30
const MAX_WORD_LEN = 80
const MAX_TEXT = 200_000

/** the words from the config (anything odd is dropped; a tool without words never matches) */
export function parseAuthWords(cfg: unknown): AuthWords {
  const src = cfg && typeof cfg === 'object' ? (cfg as Record<string, unknown>) : {}
  const out = {} as Record<AuthTool, string[]>
  for (const t of AUTH_TOOLS) {
    const raw = Array.isArray(src[t]) ? (src[t] as unknown[]) : []
    out[t] = raw
      .filter((w): w is string => typeof w === 'string')
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length > 0 && w.length <= MAX_WORD_LEN)
      .slice(0, MAX_WORDS)
  }
  return Object.freeze(out)
}

/**
 * Is this error output a lost sign-in? Case ignored, plain "contains", no regular expression. Pass the tool's error
 * pieces only (a list is joined; each piece is cut to a safe size). Anything but a string is ignored.
 */
export function isLoginError(tool: AuthTool, text: unknown, words: AuthWords): boolean {
  const list = words[tool]
  if (!list || list.length === 0) return false
  const pieces = Array.isArray(text) ? text : [text]
  for (const p of pieces) {
    if (typeof p !== 'string' || p.length === 0) continue
    const low = p.slice(-MAX_TEXT).toLowerCase()
    if (list.some((w) => low.includes(w))) return true
  }
  return false
}

/** an event payload from anywhere inside main: null when it is not exactly the shape (nothing else is kept) */
export function parseOutcome(v: unknown): RunOutcome | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (!AUTH_TOOLS.includes(o.tool as AuthTool)) return null
  if (typeof o.ok !== 'boolean' || typeof o.login !== 'boolean') return null
  if (typeof o.startedAt !== 'number' || !Number.isFinite(o.startedAt) || o.startedAt <= 0) return null
  return { tool: o.tool as AuthTool, ok: o.ok, login: o.login, startedAt: o.startedAt }
}

/** the saved file (userData/cli-login-state.json); anything odd for a tool = no mark for it */
export function parseAuthState(json: unknown): AuthState {
  const out: AuthState = {}
  if (!json || typeof json !== 'object') return out
  const src = json as Record<string, unknown>
  for (const t of AUTH_TOOLS) {
    const m = src[t]
    if (!m || typeof m !== 'object') continue
    const { expired, basedOn } = m as Record<string, unknown>
    if (typeof expired === 'boolean' && typeof basedOn === 'number' && Number.isFinite(basedOn) && basedOn >= 0) out[t] = { expired, basedOn }
  }
  return out
}

/** what is written to the file: the two values per tool, nothing else */
export function serializeAuthState(s: AuthState): string {
  const out: Record<string, AuthMark> = {}
  for (const t of AUTH_TOOLS) {
    const m = s[t]
    if (m) out[t] = { expired: m.expired, basedOn: m.basedOn }
  }
  return JSON.stringify(out)
}

/** a run ended: the newest-started run wins. Same or older start = nothing changes. Returns the same object when
 *  nothing changed. */
export function applyOutcome(state: AuthState, o: RunOutcome): AuthState {
  const cur = state[o.tool]
  if (cur && !(o.startedAt > cur.basedOn)) return state
  if (o.ok) return { ...state, [o.tool]: { expired: false, basedOn: o.startedAt } }
  if (o.login) return { ...state, [o.tool]: { expired: true, basedOn: o.startedAt } }
  return state // failed for another reason: not a statement about the sign-in
}

/** the sign-in window's sign-in command ended with 0 (setupCore LOGIN_OK_CODE) at `now`: clears the mark, and any
 *  run that STARTED before now is ignored from here on */
export function applyLoginWindow(state: AuthState, tool: AuthTool, now: number): AuthState {
  const cur = state[tool]
  return { ...state, [tool]: { expired: false, basedOn: Math.max(now, cur?.basedOn ?? 0) } }
}

export const isExpired = (state: AuthState, tool: AuthTool): boolean => state[tool]?.expired === true

/** did the visible answer of a state change between two marks (so the row has to be built again)? */
export const expiredChanged = (a: AuthState, b: AuthState, tool: AuthTool): boolean => isExpired(a, tool) !== isExpired(b, tool)

/**
 * Put the mark on the status the official checks gave. Missing / off / failed / checking / open win (nothing to
 * sign in to or a window is open). Found and expired: "loginNeeded" with reason 'expired' even when the status
 * command said in / could not tell.
 */
export function mergeExpired<S extends string, R extends string>(
  r: { status: S; reason?: R },
  expired: boolean
): { status: S | 'loginNeeded'; reason?: R | 'expired' } {
  if (!expired) return r
  const s: string = r.status
  if (s === 'ready' || s === 'loginUnknown' || s === 'loginNeeded') return { status: 'loginNeeded', reason: 'expired' }
  return r
}

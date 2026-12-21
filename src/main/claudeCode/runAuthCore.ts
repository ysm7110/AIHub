// [cc] Pure rules of "did this run lose its sign-in?" shared by every run path (rooms, 검토, 방 도우미, 연결 시험).
// No imports at run time; tested by scripts/run-login.test.mjs. The words live in config/cli-setup.default.json
// "authWords" (../cliSetup/authCore.ts isLoginError); resources/aihub-agents-mcp.cjs repeats these rules (must equal).

/**
 * A plan limit in the same error output wins over sign-in words: signing in again never lifts a limit, so such a
 * failure is never called a lost sign-in. Must equal LIMIT_RE in resources/aihub-agents-mcp.cjs.
 */
export const LIMIT_RE =
  /usage limit|rate[ _-]?limit|quota|limit reached|limit exceeded|hit your .*limit|out of extra usage|too many requests|\b429\b|한도/i

/** one of the pieces (strings only) says a plan limit was reached */
export function isLimitText(pieces: unknown): boolean {
  const list = Array.isArray(pieces) ? pieces : [pieces]
  return list.some((p) => typeof p === 'string' && p.length > 0 && LIMIT_RE.test(p.slice(-200_000)))
}

/** THE rule: a lost sign-in = the tool's sign-in words are there and no plan limit is (isLogin = the words check) */
export function loginOverLimit(pieces: unknown, isLogin: (pieces: unknown) => boolean): boolean {
  return !isLimitText(pieces) && isLogin(pieces)
}

/**
 * `codex exec --json` stdout (one JSON event per line) -> the final answer text and Codex's OWN error messages
 * (an 'error' event, turn.failed's error). The AI's messages and command outputs are separate items and never land in
 * `errors`; an item of type 'error' (a notice in the middle of a turn) neither. Must equal codexJsonEvents in
 * resources/aihub-agents-mcp.cjs.
 */
export function codexJsonEvents(stdout: unknown): { answer: string; errors: string[]; completed: boolean } {
  const out = { answer: '', errors: [] as string[], completed: false }
  if (typeof stdout !== 'string' || !stdout) return out
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(t) as Record<string, unknown>
    } catch {
      continue
    }
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'error' && typeof ev.message === 'string') out.errors.push(ev.message)
    else if (ev.type === 'turn.failed') {
      const e = ev.error as { message?: unknown } | undefined
      if (e && typeof e.message === 'string') out.errors.push(e.message)
    } else if (ev.type === 'turn.completed') out.completed = true
    else if (ev.type === 'item.completed') {
      const it = ev.item as { type?: unknown; text?: unknown } | undefined
      if (it && it.type === 'agent_message' && typeof it.text === 'string' && it.text.trim()) out.answer = it.text
    }
  }
  return out
}

/**
 * `claude -p --output-format json` stdout. ok only for an explicit success (subtype 'success' and not is_error);
 * error = the failed result's own error parts (result, error, errors) joined, '' for a success. null = not JSON.
 * Must equal parseClaudeJson in resources/aihub-agents-mcp.cjs.
 */
export function claudeJsonResult(stdout: unknown): { ok: boolean; text: string; error: string } | null {
  const t = String(stdout ?? '').trim()
  const start = t.indexOf('{')
  if (start < 0) return null
  let j: Record<string, unknown>
  try {
    j = JSON.parse(t.slice(start)) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const ok = j.subtype === 'success' && j.is_error !== true
  const text = typeof j.result === 'string' ? j.result : ''
  if (ok) return { ok, text, error: '' }
  const parts: string[] = []
  const add = (v: unknown): void => {
    if (typeof v === 'string' && v) parts.push(v)
    else if (Array.isArray(v)) v.forEach(add)
    else if (v && typeof v === 'object') {
      try {
        parts.push(JSON.stringify(v))
      } catch {
        /* not kept */
      }
    }
  }
  add(j.result)
  add(j.error)
  add(j.errors)
  return { ok, text, error: parts.join('\n').slice(0, 200_000) }
}

/** what the helper script tells the app beside its text (MCP result _meta["aihub/helper"]): never read from the
 *  answer body. null = not there (a call Codex refused itself, an old script). */
export interface HelperMeta {
  ok: boolean
  login: boolean
  /** ms when the script started that tool (0 = unknown) */
  startedAt: number
}
export const HELPER_META_KEY = 'aihub/helper'

export function helperMetaOf(result: unknown): HelperMeta | null {
  if (!result || typeof result !== 'object') return null
  const meta = (result as { _meta?: unknown })._meta
  if (!meta || typeof meta !== 'object') return null
  const m = (meta as Record<string, unknown>)[HELPER_META_KEY]
  if (!m || typeof m !== 'object') return null
  const o = m as Record<string, unknown>
  if (typeof o.ok !== 'boolean') return null
  const s = typeof o.startedAt === 'number' && Number.isFinite(o.startedAt) && o.startedAt > 0 ? o.startedAt : 0
  return { ok: o.ok, login: o.ok === false && o.login === true, startedAt: s }
}

/** the start time to report for a helper's tool: the script's own when it is plausible (inside this run, not in the
 *  future), else the time the app saw the call start, else the run's tool start */
export function helperStart(meta: HelperMeta | null, seenAt: number | undefined, runStart: number, now: number): number {
  if (meta && meta.startedAt >= runStart && meta.startedAt <= now) return meta.startedAt
  if (typeof seenAt === 'number' && seenAt >= runStart && seenAt <= now) return seenAt
  return runStart
}

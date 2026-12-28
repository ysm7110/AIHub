// [cc] "같은 작업이 같은 오류로 되풀이" counter of one run. No Electron imports: tested by scripts/repeat-fail.test.mjs.
// Plan: docs/plans/2026-12-28-repeat-failure-alert.md. The runners (./runner.ts, ../codex/runner.ts) hand over every
// tool call and its result; when one call (tool + input) failed `limit` times with the same error, `tell` is called,
// once per run. Other work in between does not matter. Only hashes are kept, in memory, until dropRepeat().
// Nothing here decides anything about the run, and nothing here throws.
import { createHash } from 'node:crypto'

export const REPEAT_DEFAULT = 3
/** calls without a result yet / different failing calls / refused calls remembered per run (the oldest goes first) */
const MAX_KEPT = 500
/** an error longer than this is compared by its start and its end */
const MAX_TEXT = 100_000

const hash = (s: string): string => createHash('sha256').update(s).digest('base64')

/** JSON with sorted keys: the same input always gives the same text */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (!v || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
}

/** What a call does. The note Claude writes beside a shell command changes from try to try and is not part of it. */
function callKey(tool: string, input: unknown): string {
  if ((tool === 'Bash' || tool === 'PowerShell') && input && typeof input === 'object') {
    const { description: _note, ...rest } = input as Record<string, unknown>
    return `${tool}\n${stable(rest)}`
  }
  return `${tool}\n${stable(input)}`
}

/** tool_result content (string or content blocks) as text */
function plain(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (typeof (b as { text?: unknown } | null)?.text === 'string' ? (b as { text: string }).text : '')).join('\n')
}

const CLOCK = String.raw`\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?`
const UNIT = String.raw`(?:ms|[µu]s|ns|milliseconds?|secs?|seconds?|s|mins?|minutes?|hrs?|hours?|h)\b|(?:밀리초|시간|초|분)(?!과)`

/** The error without what differs between two equal failures: colours, clock times, durations, the log file line. */
export function cleanError(content: unknown): string {
  let s = plain(content)
  if (s.length > MAX_TEXT) s = `${s.slice(0, MAX_TEXT / 2)}\n${s.slice(-MAX_TEXT / 2)}`
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/<\/?tool_use_error>/g, '')
    .replace(/^\[전체 로그: .*$/gm, '') // ./trimOutput.ts: another file name every time
    .replace(/^Shell cwd was reset to .*$/gm, '') // added by Claude Code itself
    .replace(new RegExp(String.raw`(?<![\w-])\d{4}(?:[-/]\d{1,2}[-/]|\. \d{1,2}\. )\d{1,2}\.?(?:[T ]+(?:(?:오전|오후) )?\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2}\b)?`, 'g'), '<t>')
    .replace(/(?:오전|오후) ?\d{1,2}:\d{2}(?::\d{2})?|(?<![\w:.])\d{1,2}:\d{2}(?::\d{2})? ?[AP]M\b/gi, '<t>')
    // not after a colon or a letter: "file.ts:12:34:56" is a place, not a time
    .replace(new RegExp(String.raw`(?<![\w:.])${CLOCK}(?![\w:])`, 'g'), '<t>')
    .replace(/(?<![\w.])\d+ ?m(?= ?\d+(?:\.\d+)? ?s\b)/g, '<t>')
    // a row of numbers ("1,2,3,…") is looked at from its start only: from every number it takes seconds on a long one
    .replace(new RegExp(String.raw`(?<![\w.]|\d,)\d+(?:[.,]\d+){0,3} ?(?:${UNIT})`, 'g'), '<t>')
    .replace(/\s+/g, ' ')
    .trim()
}

/** nothing but an exit code (a search that found nothing): not an error text */
const isEmpty = (clean: string): boolean =>
  !/[\p{L}\p{N}]/u.test(clean.replace(/^(?:Error: )?Exit code -?\d+/i, '').replace(/<t>|\(?no output\)?/gi, ''))

export interface RepeatFail {
  /** a call was made. scope = the sub-agent it belongs to, '' = the main AI. The same id again is ignored. */
  used: (scope: string, id: string, tool: string, input: unknown) => void
  /** the person refused this call on its card: neither counted nor a break (may come before used()) */
  refused: (id: string | undefined) => void
  /** its result came. code = exit code when it is told apart from the text */
  result: (id: string, failed: boolean, content?: unknown, code?: number) => void
  /** the person said something during the run: counting starts over, without the calls still open (what was told stays told) */
  reset: () => void
}

/** limit out of range = REPEAT_DEFAULT. tell(agent, n): agent = a sub-agent's call. */
export function newRepeatFail(limit: unknown, tell: (agent: boolean, n: number) => void): RepeatFail {
  const max = typeof limit === 'number' && Number.isInteger(limit) && limit >= 2 && limit <= 100 ? limit : REPEAT_DEFAULT
  const calls = new Map<string, { key: string; agent: boolean; at: number }>()
  const fails = new Map<string, { error: string; n: number; at: number }>()
  const refusedIds = new Set<string>()
  /** order of calls and results: a call made before the last failure came back was sent together with it */
  let seq = 0
  /** results of calls made before this are ignored, good or bad (reset) */
  let from = 0
  let told = false
  const trim = (m: Map<string, unknown> | Set<string>): void => {
    while (m.size > MAX_KEPT) m.delete(m.keys().next().value as string)
  }
  const safe = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A): void => {
    if (told) return
    try {
      fn(...a)
    } catch {
      /* counting never touches the run */
    }
  }
  return {
    used: safe((scope, id, tool, input) => {
      if (!id || calls.has(id)) return
      calls.set(id, { key: hash(`${scope}\n${callKey(tool, input)}`), agent: !!scope, at: ++seq })
      trim(calls)
    }),
    refused: safe((id) => {
      if (!id) return
      refusedIds.add(id)
      trim(refusedIds)
    }),
    result: safe((id, failed, content, code) => {
      const call = calls.get(id)
      calls.delete(id)
      if (refusedIds.delete(id) || !call) return
      if (call.at < from) return
      if (!failed) return void fails.delete(call.key)
      const text = cleanError(content)
      if (isEmpty(text)) return
      const error = hash(`${code ?? ''}\n${text}`)
      const last = fails.get(call.key)
      const same = last?.error === error
      if (same && call.at < last.at) return
      const n = same ? last.n + 1 : 1
      fails.delete(call.key) // to the end: the oldest goes first
      fails.set(call.key, { error, n, at: ++seq })
      trim(fails)
      if (n < max) return
      told = true
      calls.clear()
      fails.clear()
      refusedIds.clear()
      tell(call.agent, n)
    }),
    reset: safe(() => {
      fails.clear()
      from = ++seq
    })
  }
}

// ---------- the counter of a run (shared by the runners) ----------

const counters = new WeakMap<object, RepeatFail>()

export function startRepeat(run: object, limit: unknown, tell: (agent: boolean, n: number) => void): void {
  counters.set(run, newRepeatFail(limit, tell))
}
/** undefined = this run is not counted (AI 회의, Antigravity) or has ended */
export const repeatOf = (run: object): RepeatFail | undefined => counters.get(run)
export const dropRepeat = (run: object): void => void counters.delete(run)

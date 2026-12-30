// [cc/ext] Running the project's edit mode tests (test_start; docs/plans/2026-12-29-unity-test-run.md): what must be so before they
// start, waiting for their end, stopping them, and what the result means. Tried with com.unity.pipeline 1.0.1 and 1.2.0
// (PipelineTestRunner.cs, TestCommands.cs, RecompileCommand.cs).
//  - one start = at most one stop. Its call stays open until the tests are over; they are stopped only while it is open, Unity says
//    that they run, and the project's request file still names the very run id read soon after the start
//  - 'passed' only when the run was seen all the time and its results are exactly the tests that were listed right before the start; whatever
//    is missing, too much, or maybe run with old code is told as not known
//  - listing the tests runs code of the project already ([TestCaseSource] …): never before the card was allowed
//  - names, messages and stacks are data of the project: only the AI sees them, marked as data. The progress line and the record get
//    numbers and fixed words (../serverCore.ts testMark, ../hub.ts CallRecord.reason)
// Files of the project are only read, by fixed names or as names and times. No electron here.
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ExtCardInfo } from '../../../shared/ipc'
import { firstLine } from '../gateCore'
import type { Checked, ExtProgram } from '../hub'
import { TEST_NONE, TEST_REFUSED_MARK, TEST_STOP_MARK, TEST_UNSURE_MARK, testMark, type TestCounts } from '../serverCore'
import { NotSent, type McpAnswer } from './stdioClient'
import { HIDDEN_RE, quoted, type ExtArgs } from './toolCore'
import { TEST_UNSAVED, failureOf, headOf, parseScenes, shortStack } from './unityCore'
import { placesOf } from './unityMenus'
import type { Queries } from './unityValues'

export interface TestWords {
  card: Record<'what' | 'all' | 'some' | 'code' | 'codeNow' | 'codeOld' | 'care' | 'careText' | 'check' | 'checkText' | 'checkPrefab', string>
  no: Record<'unread' | 'compile' | 'running' | 'explicit' | 'compiling' | 'left' | 'unsure' | 'classes', string>
  say: Record<
    'hidden' | 'twice' | 'counts' | 'base' | 'unsure' | 'none' | 'old' | 'class' | 'some' | 'extra' | 'sum' | 'open' | 'explicit' | 'more' | 'data' | 'failures' | 'restFailures' | 'refused' | 'lost' | 'other' | 'ended' | 'stopped' | 'left' | 'whyTime' | 'whyStop',
    string
  >
}
/** all = from the moment test_run is sent; stop = for stopping them after that. ../hub.ts SEND_BY_MS + both stay below what the AI's
 *  side waits (../serverCore.ts EXT_TIMEOUT_SEC). tick = between two looks at the request file (seen: even one empty test keeps it there with
 *  its id for 1.6 seconds and more); id = whatever id it names later than this is not taken for ours; soon = what should be there any moment
 *  (seen: the answer comes within half a second after the file is gone) */
export const TEST_TIMES = { all: 3 * 60_000, stop: 30_000, tick: 200, id: 30_000, soon: 5000 }
export type TestTimes = typeof TEST_TIMES

/** what the results must be */
export interface TestPlan {
  /** the full names that must run, as often as they were listed */
  names: readonly string[]
  /** listed as [Explicit]: never run from here */
  explicit: number
  /** two of them, [Explicit] or not, have the same name: which one a result is about cannot be told */
  twice: boolean
  /** Unity may not have read all of the code yet */
  old: boolean
  /** codeReadAt before the start: must still be so after it */
  readAt: number
}
export interface TestIo {
  ask: (tool: string, args: ExtArgs, ms: number) => Promise<McpAnswer>
  /** false = stop them */
  go: () => boolean
}
export interface TestEnd {
  text: string
  outcome: 'ok' | 'fail' | 'unsure'
  reason: `tests-${'pass' | 'part' | 'fail' | 'none' | 'refused' | 'old' | 'missing' | 'mixed' | 'open' | 'ended' | 'lost' | 'stopped' | 'left'}`
  /** nothing of it is still going on */
  known: boolean
  /** they may still run: told to stop, or not even that */
  running?: 'stopped' | 'left'
  /** instead of `text` when the AI may not use the program any more: fixed words only */
  shut: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}
const fill = (s: string, v: Record<string, string | number>): string => s.replace(/\{(\w+)\}/g, (all, k: string) => (Object.prototype.hasOwnProperty.call(v, k) ? String(v[k]) : all))

// ---------- the list ----------

export interface ListedTest {
  name: string
  explicit: boolean
}
/** test_list ("null" = there are none; its keys are FullName, Mode, Explicit …). null = not readable, or not only edit mode tests */
export function parseTests(a: McpAnswer | undefined): ListedTest[] | null {
  if (!a || a.isError) return null
  const j = parse(a.text)
  if (j === null) return []
  if (!Array.isArray(j)) return null
  const out: ListedTest[] = []
  for (const x of j) {
    if (!isObj(x)) return null
    const name = x.FullName ?? x.fullName
    const explicit = x.Explicit ?? x.explicit
    if (typeof name !== 'string' || !name || typeof explicit !== 'boolean' || (x.Mode ?? x.mode) !== 'EditMode') return null
    out.push({ name, explicit })
  }
  return out
}
/** letter by letter, like the package compares (StringComparison.OrdinalIgnoreCase) */
const upper = (s: string): string => Array.from({ length: s.length }, (_, i) => (s[i].toUpperCase().length === 1 ? s[i].toUpperCase() : s[i])).join('')
export function pickTests(all: readonly ListedTest[], filter: string): Pick<TestPlan, 'names' | 'explicit' | 'twice'> {
  const want = upper(filter)
  const hit = all.filter((t) => upper(t.name).includes(want))
  const names = hit.filter((t) => !t.explicit).map((t) => t.name)
  return { names, explicit: hit.length - names.length, twice: new Set(hit.map((t) => t.name)).size !== hit.length }
}
/** "PlayMode" anywhere in the request makes a stop end the game that plays, too (CancelTests). Upper and lower case do not count for
 *  the filter, so it is sent another way */
export const sentFilter = (filter: string): string => filter.replaceAll('PlayMode', 'playmode')

// ---------- files of the project ----------

const REQUEST_FILE = 'pipeline_test_request.json'
const STATUS_FILE = 'pipeline_test_status.json'
const COMPILE_FILE = 'pipeline_recompile_status.json'
const SMALL_MAX = 4 * 1024 * 1024
const STATUS_MAX = 64 * 1024 * 1024
const isGone = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'

/** One of the package's own files, only from the real Temp folder of the real project (a link that leads elsewhere is not followed).
 *  'gone' = it is not there, null = not readable now */
async function tempFile(project: string, name: string, max: number): Promise<{ text: string; at: number } | 'gone' | null> {
  try {
    const path = join(await realpath(project), 'Temp', name)
    if ((await realpath(path)) !== path) return null
    const h = await open(path, 'r')
    try {
      const s = await h.stat()
      return s.isFile() && s.size <= max ? { text: await h.readFile('utf8'), at: s.mtimeMs } : null
    } finally {
      await h.close()
    }
  } catch (e) {
    return isGone(e) ? 'gone' : null
  }
}

const CODE = /\.(?:cs|asmdef|asmref|rsp)$/i
const CODE_MAX = { entries: 300_000, scripts: 100_000 }
const STATS_AT_ONCE = 32

/** folders outside Assets and Packages whose code is compiled too: "file:…" in Packages/manifest.json. Written since the editor started (up)
 *  = nobody knows which packages it has: a compile does not mean that it read this file. (Not asked of packages-lock.json: Unity writes that
 *  one itself while it starts, seen 40 seconds after it.) */
async function filePackages(base: string, up: number): Promise<string[]> {
  const path = join(base, 'Packages', 'manifest.json')
  const s = await stat(path)
  if (s.size > SMALL_MAX || s.mtimeMs >= up) throw new Error('too big, or not read yet')
  const j = parse(await readFile(path, 'utf8'))
  if (!isObj(j) || (j.dependencies !== undefined && !isObj(j.dependencies))) throw new Error('not readable')
  const out: string[] = []
  for (const v of Object.values(isObj(j.dependencies) ? j.dependencies : {})) {
    if (typeof v !== 'string' || !/^file:/i.test(v)) continue
    const to = resolve(base, 'Packages', v.slice(5))
    if (/^[\\/]{2}/.test(to)) throw new Error('on another computer') // not even asked
    const real = await realpath(to)
    if ((await stat(real)).isDirectory()) out.push(real) // else a packed one: it holds what it held
  }
  return out
}

/**
 * Since when does Unity surely have every code file as it is now? 0 = not known. While it starts it reads all of them, after it made its lock
 * file; later ones count only with its record of a compile without errors. (That this one had no errors is asked of the editor:
 * script_recompile_status. 1.2.0 leaves 'reloading' in its record for good, and only its answer says that this is over: Before.reload.) A record that cannot be read, or not every folder looked at = 0. (Missed: a file copied with its old
 * date, a removed one, one that was written while Unity compiled.)
 */
export async function codeReadAt(project: string, signal: AbortSignal): Promise<number> {
  try {
    const base = await realpath(project)
    // first: what is saved after this counts as new
    const record = await tempFile(project, COMPILE_FILE, SMALL_MAX)
    const lock = await stat(join(base, 'Temp', 'UnityLockfile'))
    const up = Math.min(lock.mtimeMs, lock.birthtimeMs)
    let at = up
    if (record !== 'gone') {
      const j = record && parse(record.text)
      if (!record || !isObj(j) || j.failed !== false || !['completed', 'reloading', 'up_to_date'].includes(String(j.status))) return 0
      // (up_to_date: nothing was compiled, and what was before it is not told any more)
      if (j.status !== 'up_to_date' && record.at > Math.max(lock.mtimeMs, lock.birthtimeMs)) at = record.at
    }
    if (!(at > 0)) return 0
    const go = (): void => {
      if (signal.aborted) throw new Error('given up')
    }
    const places = await placesOf(project, go, CODE_MAX, CODE, await filePackages(base, up))
    let next = 0
    let old = false
    const worker = async (): Promise<void> => {
      while (!old && next < places.length) {
        go()
        const { real } = places[next++]
        try {
          if ((await stat(real)).mtimeMs >= at) old = true
        } catch (e) {
          if (!isGone(e)) throw e
          old = true // it was there a moment ago
        }
      }
    }
    await Promise.all(Array.from({ length: STATS_AT_ONCE }, worker))
    return old || signal.aborted ? 0 : at
  } catch {
    return 0
  }
}

interface Request {
  /** '' = not named yet */
  id: string
  /** from 1.2.0 on: the package's own name of the run, also in its status. '' = none */
  own: string
  /** what it says it is: compared with what we asked for (askedLikeUs) */
  like: string
}
/** The run the package works on. 'gone' = none any more; null = not readable now (it is being written), or not as 1.0.1 writes it */
function requestIn(f: { text: string } | 'gone' | null): Request | 'gone' | null {
  if (!f || f === 'gone') return f
  const j = parse(f.text)
  if (!isObj(j) || ![j.filter, j.filterType, j.mode, j.runId ?? '', j.id ?? ''].every((x) => typeof x === 'string') || ![j.includeExplicit, j.isSync, j.allModes].every((x) => typeof x === 'boolean')) return null
  return { id: String(j.runId ?? ''), own: String(j.id ?? ''), like: JSON.stringify([j.mode, j.isSync, j.includeExplicit, j.allModes, String(j.filterType).toLowerCase(), j.filter]) }
}
const askedLikeUs = (sent: ExtArgs): string => JSON.stringify(['EditMode', false, false, false, 'testname', sent.filter ?? ''])

// ---------- the status ----------

type Status = { is: 'running' } | { is: 'none' } | { is: 'over'; j: Record<string, unknown> } | { is: 'unknown' }
const UNKNOWN: Status = { is: 'unknown' }
const jsonOf = (f: { text: string } | 'gone' | null): unknown => (f && f !== 'gone' ? parse(f.text) : null)
/** How the package answers with an error for a run that is over, and only its error text (TestRunVerdict.cs): "1 of 4 tests failed:
 *  Quick.Fails", from 1.2.0 on with the message and the stack of each after an empty line. Whatever else is known of that run is in its
 *  status file, which must say the very same. */
const NO_TESTS = /^No \S+ tests (?:found|matched)\b/
/** 1.2.0 counts them before it begins: nothing was started, and there is no status of it */
const NONE_TO_RUN = /^Invalid Command Arguments: No \S+ tests (?:found|matched)\b/
const endedAs = (a: McpAnswer): { kind: string; why: string } => {
  const m = a.isError ? /^Error: Pipeline server returned 400\b[ \w]*: ([A-Za-z ]+)\.\s*([\s\S]*)$/.exec(a.text) : null
  return { kind: m?.[1] ?? '', why: (m?.[2] ?? '').trim() }
}
function sameFailures(why: string, j: Record<string, unknown>): boolean {
  const m = /^(\d+) of (\d+) tests failed(?:: ([\s\S]*)| \([^)]*\))$/.exec(why)
  const sum = isObj(j.summary) ? j.summary : {}
  if (!m || j.status !== 'completed' || !Array.isArray(j.results) || !(Number(m[1]) > 0) || sum.failed !== Number(m[1]) || sum.total !== Number(m[2])) return false
  const names = (j.results as unknown[]).flatMap((r) => (isObj(r) && r.status === 'Failed' ? [String(r.fullName)] : []))
  if (m[3] === undefined) return !names.length
  let said = ''
  // it names the first ones only
  for (const [i, n] of names.entries()) {
    said += `${i ? ', ' : ''}${n}`
    const all = i + 1 < names.length ? `${said}, and ${names.length - i - 1} more` : said
    if (m[3] === all || m[3].startsWith(`${all}\n\n`)) return true
  }
  return false
}
function endedLike(a: McpAnswer, j: Record<string, unknown>): boolean {
  const { kind, why } = endedAs(a)
  if (kind === 'Command Cancelled') return j.status === 'cancelled'
  if (kind === 'Parameter Validation Failed') return NO_TESTS.test(why) && j.status === 'completed' && isObj(j.summary) && j.summary.total === 0
  if (kind !== 'Command Execution Failed') return false
  return j.status === 'error' ? typeof j.message === 'string' && why === `Test run failed: ${j.message}`.trim() : sameFailures(why, j)
}
/** file = the package's status file, only looked at for an error. Any other error (a busy server, an unknown command, no
 *  connection …) says nothing about a run. */
export function statusOf(a: McpAnswer | undefined, file: unknown): Status {
  if (!a) return UNKNOWN
  if (a.isError) return isObj(file) && endedLike(a, file) ? { is: 'over', j: file } : UNKNOWN
  const j = parse(a.text)
  if (!isObj(j) || typeof j.status !== 'string') return UNKNOWN
  if (j.status === 'running') return { is: 'running' }
  if (j.status === 'no_tests') return { is: 'none' }
  return j.status === 'completed' || j.status === 'cancelled' || j.status === 'error' ? { is: 'over', j } : UNKNOWN
}

/** What the files of the project say, right before a start */
interface Before {
  /** codeReadAt */
  readAt: number
  /** the compile whose record says 'reloading': only the editor's answer about this very one tells that it is over */
  reload?: string
  request: Request | 'gone' | null
  status: unknown
}
async function filesNow(project: string, env: TestEnv, signal: AbortSignal): Promise<Before> {
  const record = await env.temp(project, COMPILE_FILE, SMALL_MAX)
  const c = jsonOf(record)
  const reload = isObj(c) && c.status === 'reloading' ? String(c.id ?? '') : undefined
  const at = await env.codeAt(project, signal)
  // another record by now: which compile codeAt saw is not known
  const again = await env.temp(project, COMPILE_FILE, SMALL_MAX)
  const same = (record === 'gone' && again === 'gone') || (!!record && !!again && record !== 'gone' && again !== 'gone' && record.at === again.at && record.text === again.text)
  const readAt = same ? at : 0
  const status = jsonOf(await env.temp(project, STATUS_FILE, STATUS_MAX))
  return { readAt, status, ...(reload === undefined ? {} : { reload }), request: requestIn(await env.temp(project, REQUEST_FILE, SMALL_MAX)) } // last: a run that begins writes it first
}

/** the time and the files, for a test with its own */
export interface TestEnv {
  now: () => number
  /** over at once when the signal comes */
  wait: (ms: number, signal?: AbortSignal) => Promise<void>
  temp: typeof tempFile
  codeAt: typeof codeReadAt
}
const REAL: TestEnv = {
  now: () => performance.now(),
  wait: (ms, signal) =>
    new Promise((done) => {
      const over = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', over)
        done()
      }
      const timer = setTimeout(over, ms)
      if (signal?.aborted) over()
      else signal?.addEventListener('abort', over, { once: true })
    }),
  temp: tempFile,
  codeAt: codeReadAt
}

// ---------- what the results mean ----------

const FAILURES = 20
const NAMES = 10
const TEXT_MAX = 12_000
const HIDDEN = new RegExp(HIDDEN_RE, 'g')
/** a text of the project, for the AI: no unseen characters, nothing that looks like a mark of ours, every line set in */
const dataText = (s: string): string =>
  s
    .split(/\r\n|\n|\r/)
    .map((l) => l.replaceAll('\t', ' ').replace(HIDDEN, '').replace(/\[\s*AI\s+Hub/gi, '[AI-Hub'))
    .filter((l) => l.trim())
    .map((l) => `    ${l}`)
    .join('\n')
const nameText = (s: string): string => quoted(s.replace(/\[\s*AI\s+Hub/gi, '[AI-Hub'), 200)

/** "Ns.Class.Test(1.5)" -> "Ns.Class", also with values of the class: "Ns.Class(1).Test" */
export function classOf(name: string): string {
  let depth = 0
  let text = false
  let dot = -1
  for (let i = 0; i < name.length; i++) {
    const c = name[i]
    if (text && c === '\\') i++
    else if (c === '"' && depth) text = !text
    else if (text) continue
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === '.' && !depth) dot = i
  }
  return dot < 0 ? name : name.slice(0, dot)
}
const counted = (list: readonly string[]): Map<string, number> => {
  const out = new Map<string, number>()
  for (const x of list) out.set(x, (out.get(x) ?? 0) + 1)
  return out
}
/** what of `a` is not in `b`, as often as it is not */
function without(a: readonly string[], b: readonly string[]): string[] {
  const left = counted(b)
  return a.filter((x) => {
    const n = left.get(x) ?? 0
    if (n) left.set(x, n - 1)
    return !n
  })
}

/** the first ones, and how many more there are */
const someOf = (list: readonly string[], max: number, w: TestWords): string => `${list.slice(0, max).join(', ')}${list.length > max ? fill(w.say.more, { n: list.length - max }) : ''}`

interface Result {
  name: string
  status: string
  message: string
  stack: string
}
const KINDS = { Passed: 'passed', Failed: 'failed', Skipped: 'skipped', Inconclusive: 'inconclusive' } as const
const isKind = (s: string): s is keyof typeof KINDS => Object.prototype.hasOwnProperty.call(KINDS, s)

/** A finished run -> what may be said about it */
export function judgeTests(status: Record<string, unknown>, plan: Omit<TestPlan, 'readAt'>, w: TestWords): Omit<TestEnd, 'shut'> {
  const say = w.say
  const unsure = (reason: TestEnd['reason'], ...lines: string[]): Omit<TestEnd, 'shut'> => ({ text: [TEST_UNSURE_MARK, say.base, ...lines].join('\n'), outcome: 'unsure', reason, known: true })
  if (status.status !== 'completed') return unsure('tests-ended', say.ended, ...(typeof status.message === 'string' && status.message ? [say.data, dataText(firstLine(status.message))] : []))
  const sum = isObj(status.summary) ? status.summary : {}
  const results: Result[] = []
  for (const r of Array.isArray(status.results) ? (status.results as unknown[]) : [null]) {
    if (!isObj(r) || typeof r.fullName !== 'string' || typeof r.status !== 'string') return unsure('tests-lost', say.lost)
    results.push({ name: r.fullName, status: r.status, message: typeof r.message === 'string' ? r.message : '', stack: typeof r.stackTrace === 'string' ? r.stackTrace : '' })
  }
  // counted here, never taken over
  const c: TestCounts = { passed: 0, failed: 0, skipped: 0, inconclusive: 0, notRun: 0 }
  for (const r of results) if (isKind(r.status)) c[KINDS[r.status]]++
  const total = c.passed + c.failed + c.skipped + c.inconclusive
  const sane = total === results.length && sum.total === total && (['passed', 'failed', 'skipped', 'inconclusive'] as const).every((k) => sum[k] === c[k]) && (sum.selected === undefined || sum.selected === total) // selected: how many it meant to run (1.2.0)
  const got = results.map((r) => r.name)
  const missing = without(plan.names, got)
  const extra = without(got, plan.names).length > 0
  /** two of the same name: which one a result is about cannot be told */
  const twice = plan.twice || new Set(got).size !== got.length
  c.notRun = missing.length + plan.explicit

  const ran = new Set(got.map(classOf))
  const whole = [...new Set(missing.map(classOf))].filter((k) => !ran.has(k))
  const some = missing.filter((n) => ran.has(classOf(n)))
  const list = (names: readonly string[]): string => someOf(names.map(nameText), NAMES, w)
  const notes = [
    ...(sane ? [] : [say.sum]),
    ...(extra ? [say.extra] : []),
    ...(twice ? [say.twice] : []),
    ...(c.inconclusive ? [fill(say.open, { n: c.inconclusive })] : []),
    ...(whole.length ? [say.class.replace('{names}', () => list(whole))] : []),
    ...(some.length ? [say.some.replace('{names}', () => list(some))] : []),
    ...(plan.old ? [say.old] : []),
    ...(plan.explicit ? [fill(say.explicit, { n: plan.explicit })] : [])
  ]

  const [outcome, reason]: [TestEnd['outcome'], TestEnd['reason']] =
    !sane || extra || twice
      ? ['unsure', 'tests-mixed']
      : some.length || (c.failed && whole.length)
        ? ['unsure', 'tests-missing']
        : c.failed
          ? ['fail', 'tests-fail']
          : !c.passed
            ? ['fail', 'tests-none']
            : c.inconclusive
              ? ['unsure', 'tests-open']
              : missing.length
                ? ['unsure', 'tests-missing']
                : plan.old
                  ? ['unsure', 'tests-old']
                  : ['ok', c.skipped || c.notRun ? 'tests-part' : 'tests-pass']
  const head = [outcome === 'unsure' ? TEST_UNSURE_MARK : testMark(c), fill(say.counts, { ...c }), ...(outcome === 'unsure' ? [say.unsure] : reason === 'tests-none' ? [say.none] : []), ...notes].join('\n')

  // told only when they are ours for certain: every result is one of our list, and at most whole classes are missing
  const failed = reason === 'tests-mixed' || some.length ? [] : results.filter((r) => r.status === 'Failed')
  if (!failed.length) return { text: head.slice(0, TEXT_MAX), outcome, reason, known: true }
  let text = `${head}\n\n${say.data}\n${say.failures}`
  let shown = 0
  for (const r of failed.slice(0, FAILURES)) {
    const one = [`- ${nameText(r.name)}`, ...[headOf(r.message, 500), shortStack(r.stack, 3, 300)].map(dataText).filter(Boolean)].join('\n')
    if (text.length + one.length > TEXT_MAX - 100) break
    text += `\n${one}`
    shown++
  }
  if (failed.length > shown) text += `\n${fill(say.restFailures, { n: failed.length - shown })}`
  return { text: text.slice(0, TEXT_MAX), outcome, reason, known: true }
}

// ---------- one run ----------

/** a question about the status itself (answered without the main thread, also while a test holds it) */
const ASK_MS = 10_000
/** one of the package's small files */
const FILE_MS = 2000

/** test_run is answered when the tests are over (tried with 1.0.1 and 1.2.0, CLI 1.4.0; also with --async-tests), so that one call is the thread
 *  to our run: its answer says how it ended, and while it is open the run may be ours to stop. The connection answers other questions
 *  meanwhile. Every wait in here has an end: `all` after the start, and at most `stop` more. Nothing is sent after that. */
export const testRunner =
  (w: TestWords, t: TestTimes = TEST_TIMES, env: TestEnv = REAL): NonNullable<ExtProgram['tests']> =>
  async (io, project, sent, plan) => {
    const say = w.say
    const end = env.now() + t.all
    const hard = end + t.stop
    const quit = new AbortController()
    const left = (until: number): number => until - env.now()
    /** f, but not longer than that: null then (what it still does is not waited for) */
    const within = async <T>(f: () => Promise<T>, until: number): Promise<T | null> => {
      if (left(until) <= 0) return null
      const over = new AbortController()
      const p = f()
      p.catch(() => undefined)
      try {
        return await Promise.race([p, env.wait(left(until), over.signal).then(() => null)])
      } finally {
        over.abort()
      }
    }

    /** fixed words only, whatever `text` says */
    const told = (e: Omit<TestEnd, 'shut'>): TestEnd => ({ ...e, shut: e.running ? e.text : [TEST_UNSURE_MARK, say.hidden].join('\n') })
    const unsure = (reason: TestEnd['reason'], line: string, running?: 'left'): TestEnd => told({ text: [TEST_UNSURE_MARK, say.base, line].join('\n'), outcome: 'unsure', reason, known: false, ...(running ? { running } : {}) })
    const lost = (): TestEnd => unsure('tests-lost', say.lost, 'left')
    /** seen once is enough: whatever comes after it may be the other one's */
    const other = (): TestEnd => unsure('tests-mixed', say.other)

    /** Ours, by its id: null at first, then the same for as long as the run goes on. Only taken over soon after the start, and never by a look
     *  that is there to compare it. */
    let id = ''
    let own = ''
    const idBy = env.now() + t.id
    const request = async (until: number): Promise<'ours' | 'other' | 'gone' | 'unread'> => {
      const q = requestIn(await within(() => env.temp(project, REQUEST_FILE, SMALL_MAX), Math.min(until, env.now() + FILE_MS)))
      if (!q) return 'unread'
      if (q === 'gone') return 'gone'
      if (q.like !== askedLikeUs(sent) || (id && q.id !== id) || (own && q.own !== own)) return 'other'
      if (left(idBy) > 0) {
        id = q.id
        own = q.own
      }
      return 'ours'
    }

    /** The call is answered: the one way to a result. Nothing of this run, or of another one, may be there any more, and Unity must
     *  still have the code it had. */
    const finish = async (a: McpAnswer, until: number): Promise<TestEnd> => {
      const kind = failureOf(a)
      if (kind === 'lost') return lost()
      if (kind === 'refused' && NONE_TO_RUN.test(endedAs(a).why)) return told(judgeTests({ status: 'completed', summary: { total: 0, passed: 0, failed: 0, skipped: 0, inconclusive: 0 }, results: [] }, plan, w))
      if (kind === 'refused' && !NO_TESTS.test(endedAs(a).why)) return told({ text: [TEST_REFUSED_MARK, say.base, say.refused.replace('{why}', () => dataText(firstLine(a.text)).trim())].join('\n'), outcome: 'fail', reason: 'tests-refused', known: true })
      const soon = Math.min(until, env.now() + t.soon)
      for (;;) {
        const q = await request(soon)
        if (q === 'other') return other()
        if (q === 'gone') break
        if (left(soon) <= 0) return lost()
        await env.wait(Math.min(t.tick, left(soon)))
      }
      // what failed is not in the answer, only how many and their names: the rest is in the package's file, when it says the same
      const s = statusOf(a, a.isError ? jsonOf(await within(() => env.temp(project, STATUS_FILE, STATUS_MAX), soon)) : null)
      if (s.is === 'unknown' && endedAs(a).kind) return unsure('tests-mixed', say.sum)
      // (without any test it never gets an id)
      if (s.is !== 'over' || (!id && !NO_TESTS.test(endedAs(a).why))) return lost()
      if (own && s.j.id !== own) return other()
      const readAt = await within(() => env.codeAt(project, quit.signal), Math.min(until, env.now() + ASK_MS))
      return told(judgeTests(s.j, { ...plan, old: plan.old || readAt !== plan.readAt }, w))
    }

    /** how the call ended; error = the connection was lost with it */
    let over: { a: McpAnswer; at: number } | { error: unknown } | null = null
    /** since when the file does not show our run any more, although its call is not answered */
    let cut = 0
    const broken = (at: number): boolean => cut > 0 && at - cut >= t.soon
    const watch = async (until: number): ReturnType<typeof request> => {
      const q = await request(until)
      // too long a gap stays one, also when the run is seen again
      if (!id || (q === 'ours' && !broken(env.now()))) cut = 0
      else cut ||= env.now()
      return q
    }
    const call = io.ask('test_run', sent, t.all + t.stop).then(
      (a) => void (over = { a, at: env.now() }),
      (error: unknown) => void (over = { error })
    )
    /** what is said when the call is over by then (null = it is not) */
    const answered = async (until: number, wait: number): Promise<TestEnd | null> => {
      if (!over) await within(() => call, Math.min(until, env.now() + wait))
      const o = over as { a: McpAnswer; at: number } | { error: unknown } | null
      if (!o) return null
      if ('a' in o) return broken(o.at) ? lost() : finish(o.a, until)
      if (o.error instanceof NotSent) throw o.error
      return lost() // neither asked again nor stopped: whose run goes on by then cannot be told
    }

    try {
      while (left(end) > 0 && io.go()) {
        const e = await answered(hard, t.tick)
        if (e) return e
        if ((await watch(end)) === 'other') return other()
        if (broken(env.now())) return (await answered(hard, 0)) ?? lost()
      }

      // ---------- stopping: once, and only what is ours ----------
      const why = io.go() ? say.whyTime : say.whyStop
      const stopEnd = Math.min(hard, env.now() + t.stop)
      const notStopped = (): TestEnd => unsure('tests-left', say.left.replace('{why}', () => why), 'left')
      const stopped = (): TestEnd => told({ text: [TEST_STOP_MARK, say.base, say.stopped.replace('{why}', () => why)].join('\n'), outcome: 'unsure', reason: 'tests-stopped', known: false, running: 'stopped' })
      // stopped at once: its id may still be on its way
      for (const soon = Math.min(stopEnd, idBy, env.now() + t.soon); !id && left(soon) > 0; ) {
        const e = await answered(stopEnd, t.tick)
        if (e) return e
        if ((await request(soon)) === 'other') return other()
      }
      // from here on the id is only compared. What waits may have seen the end of the call: asked again before each question
      const before = await answered(stopEnd, 0)
      if (before) return before
      if (!id) return notStopped()
      let s: Status | null
      try {
        const by = Math.min(stopEnd, env.now() + ASK_MS)
        const a = await within(() => io.ask('test_status', {}, Math.max(1, left(by))), by)
        if (a && failureOf(a) === 'lost') return lost()
        s = a && statusOf(a, null)
      } catch {
        return lost()
      }
      const q = await watch(stopEnd)
      if (q === 'other') return other()
      if (s?.is !== 'running' || q !== 'ours') return (await answered(stopEnd, t.soon)) ?? notStopped() // just over, or not known
      const e = await answered(stopEnd, 0)
      if (e) return e
      if (left(stopEnd) <= 0) return notStopped()
      cut ||= env.now() // the file goes with the stop
      try {
        const c = await within(() => io.ask('test_cancel', {}, Math.max(1, left(stopEnd))), stopEnd)
        // sent, but nobody knows whether it came: whatever is answered after that says nothing for certain
        if (!c || c.isError) return c && failureOf(c) === 'refused' ? notStopped() : stopped()
      } catch (x) {
        return x instanceof NotSent ? notStopped() : stopped()
      }
      if (!over) await within(() => call, stopEnd)
      const o = over as { a: McpAnswer; at: number } | { error: unknown } | null
      // over by itself just before the stop came
      return o && 'a' in o && !broken(o.at) && !o.a.isError && statusOf(o.a, null).is === 'over' ? await finish(o.a, stopEnd) : stopped()
    } finally {
      quit.abort()
    }
  }

// ---------- the tool ----------

/** Asked before the card, and again right before the start (after the list of the tests). The compile state counts only right after an answer of
 *  Unity's main thread (2 seconds later the package says "no errors" when it does not know). */
const ASKED = [
  { tool: 'scene_list_open', args: {} },
  { tool: 'script_recompile_status', args: {} },
  { tool: 'test_status', args: {} }
]
/** … and before that: a run that goes on opens a scene of its own, so it is looked for before anything is said about the scenes. The list only
 *  when the card was allowed (it runs code of the project), and on its own because it may take long (../hub.ts lead) */
const FIRST = [
  { tool: 'test_status', args: {} },
  { tool: 'test_list', args: { mode: 'editor' } }
]
const isLost = (a: McpAnswer): boolean => failureOf(a) === 'lost'
/** (no connection: nothing more is asked) */
const reads: Queries = (got) => (got.some(isLost) ? null : (ASKED[got.length] ?? null))
/** these say that nothing compiles (RecompileCommand.cs) */
const STILL = new Set(['completed', 'up_to_date', 'idle'])
/** this many classes are named when no test fits */
const CLASSES = 30
/** Tests that were sent but left no file at all count as never begun after this. Before it writes one, 1.2.0 counts the tests, for as long as
 *  its own timeout (600 s, which we leave as it is) lets it: only after that nothing can begin any more */
const NEVER_MS = 11 * 60_000

/** Adds test_start to the program */
export function withTests(p: ExtProgram, w: TestWords, times: TestTimes = TEST_TIMES, env: TestEnv = REAL): ExtProgram {
  /** the values of one request (always the same object) -> what the files said at its last look */
  const files = new WeakMap<ExtArgs, Before>()
  const no = (problem: string): Checked => ({ problem, why: 'editor-busy' })
  /** what is said after TEST_NONE: names of the project, so only the AI sees it (../hub.ts CallRecord.reason) */
  const none = (all: readonly ListedTest[], explicit: number): string => {
    if (explicit) return fill(w.no.explicit, { n: explicit })
    const classes = [...counted(all.map((t) => classOf(t.name)))].map(([k, n]) => `${nameText(k)} ${n}`)
    return classes.length ? w.no.classes.replace('{names}', () => someOf(classes, CLASSES, w)) : '.'
  }
  return {
    ...p,
    tests: testRunner(w, times, env),
    testsOver: async (ask, project, since) => {
      try {
        const a = await ask('test_status', {}, ASK_MS)
        const file = await env.temp(project, STATUS_FILE, STATUS_MAX)
        const s = statusOf(a, jsonOf(file)).is
        if ((await env.temp(project, REQUEST_FILE, SMALL_MAX)) !== 'gone' || !file) return w.no.unsure
        // (a file from before may be about a run before ours, which only comes now)
        return (file === 'gone' ? s === 'none' && Date.now() - since >= NEVER_MS : s === 'over' && file.at >= since) ? '' : w.no.unsure
      } catch {
        return w.no.unsure
      }
    },
    word: (field, value) => (field === 'filter' ? w.card.some.replace('{filter}', () => quoted(value, 200)) : p.word(field, value)),
    lead: (def, allowed) => (def.tests ? (got) => (got.length < (allowed ? 2 : 1) ? FIRST[got.length] : null) : undefined),
    early: (def, got) => (def.tests && [got[0], got[got.length - 1]].some((a) => statusOf(a, null).is === 'running') ? w.no.running : ''),
    reads: (def, args, id) => (def.tests ? reads : p.reads(def, args, id)),
    prepare: async (def, args, place, signal) => {
      if (!def.tests) return p.prepare(def, args, place, signal)
      files.delete(args)
      const now = await filesNow(place.project, env, signal)
      if (!signal.aborted) files.set(args, now)
    },
    check: (def, args, targets, place, scene, got): Checked => {
      if (!def.tests) return p.check(def, args, targets, place, scene, got)
      if (got.some(isLost)) return { problem: '', why: 'not-connected' }
      const [scenes, compile, status] = got.slice(-ASKED.length)
      const compiled = compile && !compile.isError ? parse(compile.text) : null
      if (!isObj(compiled) || typeof compiled.failed !== 'boolean' || typeof compiled.compilationFailed !== 'boolean' || typeof compiled.status !== 'string') return no(w.no.unread)
      if (compiled.failed || compiled.compilationFailed) return no(w.no.compile)
      if (!STILL.has(compiled.status)) return no(w.no.compiling)
      // starting tests ends the ones that run: only when it is sure that there are none
      const f = files.get(args)
      const was = statusOf(status, f?.status)
      if (was.is === 'running') return no(w.no.running)
      if (was.is === 'unknown' || !f?.request) return no(w.no.unread)
      if (f.request !== 'gone') return no(w.no.left)
      const now = scenes && !scenes.isError ? parseScenes(scenes.text) : null
      if (!now) return no(w.no.unread)
      // every open one, by itself: what the editor says about all of them together is not told by every version
      if (now.key !== scene.key || !now.open.every((s) => s.path && s.dirty === false)) return no(TEST_UNSAVED)
      const filter = typeof args.filter === 'string' ? args.filter : ''
      const old = !f.readAt || (f.reload !== undefined && (!f.reload || compiled.status !== 'completed' || compiled.id !== f.reload))
      const c = w.card
      const notes: ExtCardInfo['values'] = [
        ...(filter ? [] : [{ label: c.what, value: c.all }]),
        { label: c.code, value: old ? c.codeOld : c.codeNow },
        { label: c.care, value: c.careText },
        { label: c.check, value: scene.flat ? `${c.checkText} ${c.checkPrefab}` : c.checkText }
      ]
      const key = [old ? 'old code' : 'read']
      if (got.length === ASKED.length + 1) return { key, notes } // for the card
      const all = parseTests(got[1])
      if (!all) return no(w.no.unread)
      const picked = pickTests(all, filter)
      if (!picked.names.length) return { why: 'no-tests', problem: `${TEST_NONE}${none(all, picked.explicit)}` }
      return { key, notes, tests: { ...picked, old, readAt: f.readAt }, send: { mode: 'editor', ...(filter ? { filter: sentFilter(filter) } : {}), 'filter-type': 'TestName', 'include-explicit': false, 'async-tests': true } }
    }
  }
}

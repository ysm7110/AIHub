// [cc/review] 자동 교차 검토: when a Claude Code / Codex run ends well and changed files, the app itself runs the
// OTHER CLI once, read-only, to review that work (no MCP registration, no AI decision involved).
//  - trigger: ./reviewCore.ts skipReason (room override / global switch, ok run, changed files, a person's run or a
//    schedule, never AI 회의 / compare sends / 정리하기, never a run started by [반영해 줘])
//  - reviewer: Claude room -> codex exec --sandbox read-only (approval never, every MCP server off);
//    Codex room -> claude -p with edit / shell / web tools disallowed and no MCP. Never a bypass / dangerous flag.
//  - runs beside the room (its own process): the room takes the next message at once. One review per room (a
//    newer one replaces it), at most MAX_RUNNING in the whole app. Killed on stop / room delete / app quit.
//  - the result is a role 'system' message with content JSON "review" (./rooms.ts); failures are one grey line
//  - the renderer only sends ids (room, message): paths, commands and prompts are decided here
//  - 계획 검토: when a Claude room's plan card (ExitPlanMode) opens in a person's run, Codex reads the request + plan
//    the same read-only way (./reviewCore.ts planSkipReason). It never holds the card: answering the card or the run
//    ending stops it quietly. Shares the per-room slot and MAX_RUNNING with 결과 검토 (never replaces one).
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rm, rmdir, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import {
  CC_REVIEW_FOCUS_MAX,
  CC_REVIEW_MODES,
  CcChannels,
  type CcMessage,
  type CcReviewInfo,
  type CcReviewLive,
  type CcReviewMode,
  type CcReviewSettings,
  type CcReviewSettingsPatch,
  type CcReviewer,
  type CcRoom
} from '../../shared/ipc'
import reviewDefaults from '../../../config/review.default.json'
import subagentDefaults from '../../../config/subagents.default.json'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { codexExePath, codexPathDirs } from '../codex/exe'
import { codexConfigTexts, codexWinHint, winSandboxArgsFor } from '../codex/winSandbox'
import { withLead } from '../codex/winSandboxCore'
import * as changes from './changes'
import { exePath } from './exe'
import { toolStartBlock } from './toolGate'
import * as midrun from './midrun'
import { codexHasServers } from './phoneRoomsCore'
import * as rooms from './rooms'
import { mergeHelperText } from './subagentsCore'
import { emitRoom, persist, runs, send, setAfterRun, type Run } from './runCore'
import { loginLost, loginLostText, reportRun } from './runAuth'
import { codexJsonEvents } from './runAuthCore'
import {
  REVIEWER_NAME,
  REVIEW_EFFORTS,
  REVIEW_MODEL_RE,
  applyText,
  assembleDiff,
  assertReviewArgs,
  buildPlanReviewPrompt,
  buildReviewPrompt,
  claudeOnceArgs,
  claudeOnceAuthArgs,
  claudeOnceAuthError,
  claudeOnceResult,
  planFixText,
  planSkipReason,
  claudeReviewArgs,
  codexErrorLines,
  codexMcpNames,
  diffOrder,
  codexReviewArgs,
  failReason,
  fillCount,
  mergeReviewConfig,
  parseClaudeJson,
  parseReview,
  planCoverage,
  reviewerOf,
  skipReason,
  type DiffFile,
  type OnceResult,
  type ReviewConfig
} from './reviewCore'

const USER_FILE = 'review.user.json'
/** reviews running at once in the whole app (more are skipped with a grey line) */
const MAX_RUNNING = 2
const MAX_STDOUT = 4 * 1024 * 1024
const MAX_STDERR = 256 * 1024

/** answered = 계획 검토 whose plan card was answered / cancelled (stopped quietly) */
type EndWhy = 'user' | 'replaced' | 'deleted' | 'quit' | 'answered'

interface ReviewSlot {
  /** A manual review is part of the foreground run, with its own progress and stop button. */
  live: CcReviewLive | null
  /** set once the child exists; before that a cancel is only remembered */
  kill: (() => void) | null
  cancelled: EndWhy | null
}

type Active = ReviewSlot & { live: CcReviewLive }
const active = new Map<string, ReviewSlot>()
/** runs whose plan Codex reviewed (계획 검토 gave an answer): no 결과 검토 after them */
const planReviewed = new WeakSet<Run>()
/** "CLI not found" told once per room and reviewer in this app session */
const told = new Set<string>()
let quitting = false

// ---------- settings ----------

function readJson(p: string): unknown {
  try {
    if (!existsSync(p) || statSync(p).size > 1024 * 1024) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
  } catch {
    return null // broken user file: defaults (the user fixes the file)
  }
}

const userFile = (): string => join(app.getPath('userData'), USER_FILE)

/** read on every review: an edited user file applies from the next one */
export function reviewConfig(): ReviewConfig {
  return mergeReviewConfig(reviewDefaults, readJson(userFile()))
}

/** model of the reviewer: review config, else the 서로 도우미 model (subagents.json), else the CLI default */
function reviewerModel(cfg: ReviewConfig, reviewer: CcReviewer): string {
  const own = reviewer === 'claude' ? cfg.claudeModel : cfg.codexModel
  if (own) return own
  const key = reviewer === 'claude' ? 'claudeModel' : 'codexModel'
  let m = ''
  for (const l of [subagentDefaults, readJson(join(app.getPath('userData'), 'subagents.json'))]) {
    const v = l && typeof l === 'object' ? (l as Record<string, unknown>)[key] : undefined
    if (v === '') m = ''
    else if (typeof v === 'string' && REVIEW_MODEL_RE.test(v)) m = v
  }
  return m
}

const globalOn = (): boolean => settings().get('claudeCode')?.autoReview !== false
const planOn = (): boolean => settings().get('claudeCode')?.planReview !== false

function reviewSettings(): CcReviewSettings {
  const c = reviewConfig()
  return {
    enabled: globalOn(),
    planReview: planOn(),
    timeoutMin: c.timeoutMin,
    userFile: userFile(),
    claudeModel: c.claudeModel,
    codexModel: c.codexModel,
    codexEffort: c.codexEffort,
    focus: c.focus,
    text: mergeHelperText((reviewDefaults as { text?: unknown }).text, (readJson(userFile()) as { text?: unknown } | null)?.text)
  }
}

/** Settings screen -> review.user.json (other keys in the file are kept; '' = back to the default). */
function saveUserFields(patch: CcReviewSettingsPatch): void {
  const fields: Record<string, string> = {}
  for (const k of ['claudeModel', 'codexModel'] as const) {
    const v = patch[k]
    if (v === undefined) continue
    if (typeof v !== 'string' || (v !== '' && !REVIEW_MODEL_RE.test(v))) throw new Error('모델 이름이 올바르지 않아요.')
    fields[k] = v
  }
  if (patch.codexEffort !== undefined) {
    const v = patch.codexEffort
    if (typeof v !== 'string' || (v !== '' && !REVIEW_EFFORTS.includes(v))) throw new Error('추론 강도가 올바르지 않아요.')
    fields.codexEffort = v
  }
  if (patch.focus !== undefined) {
    if (typeof patch.focus !== 'string') throw new Error('잘못된 값')
    const v = patch.focus.replace(/\r\n/g, '\n').trim()
    if (v.length > CC_REVIEW_FOCUS_MAX) throw new Error(`검토 기준은 ${CC_REVIEW_FOCUS_MAX}자까지 적을 수 있어요.`)
    fields.focus = v
  }
  if (!Object.keys(fields).length) return
  const cur = readJson(userFile())
  const base: Record<string, unknown> =
    cur && typeof cur === 'object' && !Array.isArray(cur)
      ? (cur as Record<string, unknown>)
      : existsSync(userFile())
        ? (() => {
            throw new Error(`${userFile()} 파일 내용이 올바른 JSON 이 아니라 저장하지 않았어요. 파일을 고치거나 지워 주세요.`)
          })()
        : { _help: '자동 교차 검토 내 설정 (config/review.default.json 의 같은 이름을 덮어씀). 설정 화면에서 바꾸면 여기에 저장돼요.' }
  // write a temp file first, then swap it in: a failed write (disk full, crash) never leaves a half-written file
  const tmp = `${userFile()}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify({ ...base, ...fields }, null, 2)}\n`, 'utf8')
    renameSync(tmp, userFile())
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    throw new Error(`설정을 저장하지 못했어요 (기존 설정은 그대로예요): ${String((e as Error).message).slice(0, 150)}`)
  }
}

// ---------- child process ----------

function childEnv(exe: string, reviewer: CcReviewer): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'ELECTRON_RUN_AS_NODE']) delete e[k]
  // inside a helper run: the aihub-agents script (if registered) offers no tools, so no review calls another AI
  e.AIHUB_SUBAGENT_DEPTH = '1'
  e.NO_COLOR = '1'
  if (reviewer === 'codex') {
    const dirs = codexPathDirs(exe)
    if (dirs.length) {
      const key = Object.keys(e).find((k) => k.toLowerCase() === 'path') ?? 'Path'
      e[key] = [...dirs, e[key] ?? ''].filter(Boolean).join(';')
    }
  }
  return e
}

interface ChildResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Fixed exe + argument array, shell off, console hidden, prompt through stdin. Never rejects. */
function runChild(a: ReviewSlot, exe: string, args: string[], cwd: string, stdin: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<ChildResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let child: ChildProcess
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      a.kill = null
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }
    try {
      child = spawn(exe, args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      resolve({ code: -1, stdout: '', stderr: 'could not start the program', timedOut: false })
      return
    }
    const kill = (): void => {
      if (!child.pid || child.exitCode !== null) return
      if (process.platform === 'win32') {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }, (err) => {
          if (err) child.kill()
        })
      } else child.kill('SIGTERM')
      setTimeout(() => finish(null), 3000).unref() // a grandchild may hold the pipes open
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    a.kill = kill
    if (a.cancelled) kill()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (s: string) => {
      if (stdout.length < MAX_STDOUT) stdout += s
    })
    child.stderr?.on('data', (s: string) => {
      if (stderr.length < MAX_STDERR) stderr += s
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(stdin)
    child.on('error', (e: NodeJS.ErrnoException) => {
      stderr += `\n${e?.code ?? 'spawn error'}`
      finish(-1)
    })
    child.on('close', (code) => finish(code))
  })
}

function codexConfigToml(): string {
  const h = process.env.CODEX_HOME
  const dir = h && isAbsolute(h) ? h : join(homedir(), '.codex')
  try {
    return readFileSync(join(dir, 'config.toml'), 'utf8')
  } catch {
    return ''
  }
}

/** Run the reviewer; resolves its answer text or a failure reason. */
async function runReviewer(
  a: Active,
  reviewer: CcReviewer,
  exe: string,
  cwd: string,
  prompt: string,
  cfg: ReviewConfig
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const model = reviewerModel(cfg, reviewer)
  const timeoutMs = cfg.timeoutMin * 60_000
  const env = childEnv(exe, reviewer)
  if (reviewer === 'claude') {
    const args = claudeReviewArgs(model)
    assertReviewArgs(args)
    const startedAt = Date.now()
    const r = await runChild(a, exe, args, cwd, prompt, timeoutMs, env)
    const j = parseClaudeJson(r.stdout)
    // a success = exit code 0 AND an explicit success result (error_during_execution etc. is a failure)
    const answered = !!j && j.ok && r.code === 0 && !r.timedOut
    // sign-in (./runAuth.ts): the failed result's result / error / errors, stderr, a plain-text stdout; never an answer
    const login = !answered && !r.timedOut && loginLost('claude', [j && !j.ok ? j.error : '', r.stderr, j ? '' : r.stdout])
    if (!a.cancelled) reportRun('claude', startedAt, answered, login)
    if (answered && j && j.text.trim()) return { ok: true, text: j.text }
    if (answered) return { ok: false, reason: 'Claude 가 빈 답을 보냈어요.' }
    return {
      ok: false,
      reason: failReason('claude', { timedOut: r.timedOut, code: r.code, out: `${j?.error ?? ''}\n${r.stderr}\n${j ? '' : r.stdout}` }, cfg.timeoutMin, login ? loginLostText() : undefined)
    }
  }
  const mcp = codexMcpNames(codexConfigToml())
  if (mcp.unsafe) {
    return { ok: false, reason: 'Codex 설정에 끌 수 없는 이름의 MCP 서버가 있어 안전을 위해 검토를 건너뛰었어요.' }
  }
  const lastFile = join(tmpdir(), `aihub-review-${randomBytes(8).toString('hex')}.txt`)
  // Windows: without Codex's sandbox every command is refused, so the reviewer could not read a single file
  // (never over a Windows sandbox somebody already chose: ../codex/winSandboxCore.ts)
  const args = codexReviewArgs(model, cfg.codexEffort, cwd, lastFile, mcp.names, winSandboxArgsFor(cwd))
  // the folder / temp file values are paths, not flags
  assertReviewArgs(args.filter((_, i) => args[i - 1] !== '-C' && args[i - 1] !== '-o'))
  try {
    // 한글 깨짐 안내 (Windows read-only): how to read files so that Korean is not garbled
    const startedAt = Date.now()
    const r = await runChild(a, exe, args, cwd, withLead(prompt, codexWinHint('read-only')), timeoutMs, env)
    const worked = r.code === 0 && !r.timedOut
    // sign-in (./runAuth.ts): only Codex's own errors (its 'error' / turn.failed events, error lines of stderr),
    // never the AI's messages or command outputs
    const ev = codexJsonEvents(r.stdout)
    const login = !worked && !r.timedOut && loginLost('codex', [...ev.errors, codexErrorLines(r.stderr)])
    if (!a.cancelled) reportRun('codex', startedAt, worked, login)
    let last = ''
    try {
      last = readFileSync(lastFile, 'utf8')
    } catch {
      /* not written */
    }
    if (r.code === 0 && !r.timedOut) {
      const text = (last || ev.answer).trim()
      return text ? { ok: true, text } : { ok: false, reason: 'Codex 가 빈 답을 보냈어요.' }
    }
    return {
      ok: false,
      reason: failReason('codex', { timedOut: r.timedOut, code: r.code, out: `${r.stderr}\n${ev.errors.join('\n')}` }, cfg.timeoutMin, login ? loginLostText() : undefined)
    }
  } finally {
    rm(lastFile, { force: true }, () => undefined)
  }
}

/** An explicit text-only review inside a single read-only Codex turn, independent of file changes.
 * The caller owns the messages. Neither an approval failure nor a model response can trigger this. */
export async function reviewClaudeOnce(roomId: string, request: string, signal: AbortSignal): Promise<OnceResult> {
  const run = runs.get(roomId)
  const failed = (reason: string): OnceResult => ({ ok: false, reason })
  const stopped = failed('Claude 검토를 멈췄어요.')
  if (quitting || signal.aborted || run?.stopping) return stopped
  if (!run?.claudeReviewOnce || run.engine !== 'codex' || run.permission !== 'read' || !run.human || run.scheduled ||
      run.abort.signal !== signal || !request.trim()) return failed('이 대화에서는 Claude 검토를 시작할 수 없어요.')
  const block = toolStartBlock('claude')
  if (block) return failed(block)
  if (active.has(roomId)) return failed('이 방에서 이미 검토 중이에요. 끝난 뒤 보내 주세요.')
  if (active.size >= MAX_RUNNING) return failed('다른 방의 검토가 끝난 뒤 보내 주세요.')
  const a: ReviewSlot = { live: null, kill: null, cancelled: null }
  active.set(roomId, a)
  const abort = (): void => stopReview(roomId)
  signal.addEventListener('abort', abort, { once: true })
  let cwd: string | undefined
  try {
    const exe = await exePath()
    if (a.cancelled) return stopped
    if (!exe) return failed('Claude Code를 찾지 못했어요. 설치와 실행 파일 경로를 확인해 주세요.')
    const cfg = reviewConfig()
    const env = childEnv(exe, 'claude')
    // A print invocation can select a key even while an interactive login is stored.
    // Never silently switch accounts or drop an organization's provider settings.
    if (Object.keys(env).some((k) => env[k] && /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY))$/i.test(k)))
      return failed('API 키 또는 별도 Claude 서비스 설정이 있어 과금 방식이 불확실해요. 검토 요청을 보내지 않았어요.')
    const args = claudeOnceArgs(reviewerModel(cfg, 'claude'))
    const authArgs = claudeOnceAuthArgs()
    assertReviewArgs([...args, ...authArgs])
    cwd = mkdtempSync(join(tmpdir(), 'aihub-review-'))
    // Check the same CLI, account and isolated configuration before sending any user content.
    const auth = await runChild(a, exe, authArgs, cwd, '', 15_000, env)
    if (a.cancelled) return stopped
    const why = claudeOnceAuthError(auth.stdout)
    if (auth.timedOut || auth.code !== 0 || why) return failed(why || 'Claude Code 로그인을 확인하지 못했어요.')
    const startedAt = Date.now()
    const result = await runChild(a, exe, args, cwd, request, cfg.timeoutMin * 60_000, env)
    if (a.cancelled) return stopped
    const once = claudeOnceResult(result, cfg.timeoutMin, { test: (p) => loginLost('claude', p), line: loginLostText() })
    reportRun('claude', startedAt, once.ok, !once.ok && !!once.login)
    return once
  } catch {
    return a.cancelled ? stopped : failed('Claude 검토를 시작하지 못했어요. Claude Code 설치 상태를 확인해 주세요.')
  } finally {
    signal.removeEventListener('abort', abort)
    if (active.get(roomId) === a) active.delete(roomId)
    if (cwd) rmdir(cwd, () => undefined)
  }
}

// ---------- Claude 협업 (../codex/collabCore.ts): subscription login check before a collab run ----------

/** must equal the Claude part of COLLAB_ENV_STRIP in resources/aihub-agents-mcp.cjs (what the script removes from Claude's env) */
const COLLAB_ENV_STRIP_RE = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY))$/i
const COLLAB_AUTH_OK_MS = 5 * 60_000
const COLLAB_AUTH_FAIL_MS = 30_000
const collabAuth = new Map<string, { at: number; why: string }>()

/**
 * '' = the Claude CLI in `cwd` is signed in with a subscription (same fail-closed rule as the one-off review:
 * claudeOnceAuthError), otherwise the Korean reason. Run with the env the collab script gives Claude (API key /
 * other provider variables removed). No user content is sent; the output is never shown or logged.
 * Remembered for a few minutes so that not every run waits for it.
 */
export async function claudeCollabAuthProblem(exe: string, cwd: string): Promise<string> {
  const key = `${exe.toLowerCase()}\n${cwd.toLowerCase()}`
  const hit = collabAuth.get(key)
  if (hit && Date.now() - hit.at < (hit.why ? COLLAB_AUTH_FAIL_MS : COLLAB_AUTH_OK_MS)) return hit.why
  const env = childEnv(exe, 'claude')
  for (const k of Object.keys(env)) if (COLLAB_ENV_STRIP_RE.test(k)) delete env[k]
  const args = ['auth', 'status', '--json']
  assertReviewArgs(args)
  const why = await new Promise<string>((resolve) => {
    execFile(exe, args, { cwd, env, timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024 }, (_err, stdout) => {
      // a signed-out CLI may exit non-zero and still print the JSON: the JSON decides, anything unreadable fails
      resolve(claudeOnceAuthError(String(stdout ?? '')))
    })
  })
  collabAuth.set(key, { at: Date.now(), why })
  return why
}

// ---------- review of one run ----------

const line = (roomId: string, text: string): void => {
  if (!quitting) persist(roomId, 'system', text)
}

function setLive(roomId: string, live: CcReviewLive | null): void {
  send({ roomId, type: 'review', review: live })
}

/** phone runs whose line about it is written */
const phoneTold = new WeakSet<Run>()

/**
 * 폰에서 보낸 실행: a review starts by itself, with no card on the phone, so only one that certainly changes nothing.
 *  - Codex: its sandbox is read-only, but a tool server or plugin of its settings works outside it (the switch-off in
 *    runReviewer knows only the person's own config.toml, no plugins, no project file)
 *  - Claude: reads the person's settings, whose hooks run commands
 */
function phoneNoReview(run: Run, room: CcRoom, reviewer: CcReviewer): boolean {
  if (!run.phone) return false
  if (reviewer === 'codex') {
    const { tomls, unreadable } = codexConfigTexts(room.cwd)
    if (!codexHasServers(tomls, unreadable, false)) return false
  }
  if (!phoneTold.has(run)) line(room.id, `🔍 폰에서 보낸 작업이라 ${REVIEWER_NAME[reviewer]} 자동 검토를 건너뛰었어요. (${reviewer === 'codex' ? 'Codex 에 등록된 외부 도구' : 'Claude 설정의 훅'}가 허락 없이 움직일 수 있어요)`)
  phoneTold.add(run)
  return true
}

/** What the person asked in this run (first message + messages sent during it) and what the AI answered. */
function runTexts(msgs: CcMessage[]): { request: string; answer: string } {
  const req: string[] = []
  const ans: string[] = []
  for (const m of msgs) {
    if (m.role === 'user') {
      const files = m.attachments?.length ? `\n[첨부: ${m.attachments.map((x) => x.name).join(', ')}]` : ''
      const t = `${m.text}${files}`.trim()
      if (t) req.push(req.length ? `(작업 중에 덧붙인 말) ${t}` : t)
    } else if (m.role === 'assistant' && m.text.trim()) ans.push(m.text.trim())
  }
  return { request: req.join('\n\n'), answer: ans.join('\n\n') }
}

async function startReview(run: Run, room: CcRoom, msgs: CcMessage[], cfg: ReviewConfig, extra: changes.RunExtras): Promise<void> {
  const roomId = run.roomId
  const reviewer = reviewerOf(room.engine)
  const name = REVIEWER_NAME[reviewer]
  const ch = run.changes!
  /** what the reviewer looks at: the run's own changed files + files it wrote in git-ignored places */
  const nFiles = ch.total + extra.ignoredWrites.length
  const toolBlock = toolStartBlock(reviewer) // ./toolUpdate.ts is replacing a CLI
  if (toolBlock) {
    line(roomId, `🔍 ${name} 업데이트 중이라 이번 작업은 자동 검토를 건너뛰었어요.`)
    return
  }
  const old = active.get(roomId)
  if (old) {
    if (!old.live) return
    old.cancelled = 'replaced'
    old.kill?.()
  } else if (active.size >= MAX_RUNNING) {
    line(roomId, `🔍 다른 방의 검토가 이미 ${MAX_RUNNING}개 실행 중이라 이번 작업은 자동 검토를 건너뛰었어요.`)
    return
  }
  const a: Active = { live: { reviewer, runId: run.runId, startedAt: Date.now(), files: nFiles }, kill: null, cancelled: null }
  active.set(roomId, a) // reserved before the first await
  setLive(roomId, a.live)
  const done = (): void => {
    if (active.get(roomId) !== a) return
    active.delete(roomId)
    setLive(roomId, null)
  }
  try {
    const exe = reviewer === 'codex' ? await codexExePath().catch(() => null) : await exePath().catch(() => null)
    if (!exe) {
      done()
      const key = `${roomId}:${reviewer}`
      if (!told.has(key)) {
        told.add(key)
        line(roomId, `🔍 ${name} 를 찾지 못해 자동 검토를 건너뛰었어요. (${name} 를 설치하거나, 방 설정에서 자동 검토를 끌 수 있어요)`)
      }
      return
    }
    let folderOk = false
    try {
      folderOk = statSync(room.cwd).isDirectory()
    } catch {
      /* missing */
    }
    if (!folderOk) {
      done()
      line(roomId, '🔍 작업 폴더가 없어 자동 검토를 건너뛰었어요.')
      return
    }
    // diffs of the run (start -> end snapshot), read until the budget is used up
    // code first: long documents / notes never use up the diff budget before it (config diffLast)
    const files: DiffFile[] = diffOrder(ch.files, cfg.diffLast)
    const diffs = new Map<string, string | null>()
    let size = 0
    for (const f of files) {
      if (a.cancelled) break
      if (f.binary || diffs.size >= cfg.maxDiffFiles || size >= cfg.maxDiffChars) continue
      const d = await changes.runDiff(roomId, run.runId, f.path).catch(() => null)
      const text = d?.ok && !d.binary ? d.text : null
      diffs.set(f.path, text)
      size += text ? Math.min(text.length, cfg.maxFileDiffChars) : 0
    }
    if (a.cancelled) {
      done()
      if (a.cancelled === 'user') line(roomId, '🔍 검토를 멈췄어요.')
      return
    }
    const diff = assembleDiff(files, diffs, ch.total, cfg)
    const { request, answer } = runTexts(msgs)
    const prompt = buildReviewPrompt(cfg, {
      request,
      answer,
      files,
      total: ch.total,
      add: ch.add,
      del: ch.del,
      diff: diff.text,
      workerName: room.engine === 'codex' ? 'Codex' : 'Claude Code',
      untracked: extra.ignoredWrites,
      pulled: extra.pulled,
      mixed: extra.mixed,
      unsure: extra.unsure
    })
    const r = await runReviewer(a, reviewer, exe, room.cwd, prompt, cfg)
    const durationMs = Date.now() - a.live.startedAt
    const why = a.cancelled
    done()
    if (why) {
      if (why === 'user') line(roomId, '🔍 검토를 멈췄어요.')
      return
    }
    if (!r.ok) {
      line(roomId, `🔍 ${r.reason}`)
      return
    }
    const parsed = parseReview(r.text)
    const info: CcReviewInfo = {
      reviewer,
      ...parsed,
      durationMs,
      runId: run.runId,
      files: nFiles,
      request: request.replace(/\s+/g, ' ').trim().slice(0, 120)
    }
    const head =
      parsed.verdict === 'ok'
        ? `🔍 ${name} 검토: 문제 없음`
        : parsed.verdict === 'issues'
          ? `🔍 ${name} 검토: 확인 필요 ${parsed.items.length}건`
          : `🔍 ${name} 검토 결과`
    const body = parsed.verdict === 'raw' ? parsed.raw : parsed.items.map((x) => `- ${x}`).join('\n')
    if (!quitting) persist(roomId, 'system', body ? `${head}\n${body}` : head, undefined, undefined, { review: info })
  } catch (e) {
    const why = a.cancelled
    done()
    if (!why) line(roomId, `🔍 ${name} 검토를 시작하지 못했어요: ${String((e as Error)?.message ?? e).slice(0, 200)}`)
  }
}

/** runCore calls this once every run has ended (see setAfterRun). Never throws. */
function onRunEnded(run: Run): void {
  if (quitting || run.claudeReviewOnce) return
  const room = rooms.getRoom(run.roomId)
  if (!room) return
  const cfg = reviewConfig()
  const extra = changes.runExtras(run)
  // paths a pull / checkout during the run brought were left out of the change list: say so once (grey line)
  if (extra.pulled > 0 && run.changes?.state === 'ok') line(run.roomId, fillCount(cfg.pulledLine, extra.pulled))
  if (extra.unsure && run.changes?.state === 'ok') line(run.roomId, cfg.unsureLine)
  // this run's messages: from its first user message on (the run just ended, nothing later exists yet)
  const msgs = run.userMsgId ? rooms.messagesAfter(run.roomId, run.userMsgId - 1) : []
  const first = msgs.find((m) => m.id === run.userMsgId)
  const skip = skipReason({
    engine: room.engine,
    roomMode: room.reviewMode,
    globalOn: globalOn(),
    ok: !!run.ok && !run.error,
    stopped: run.stopping,
    compact: !!run.compacting || !run.userMsgId,
    human: run.human,
    scheduled: run.scheduled,
    includeScheduled: cfg.includeScheduled,
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId,
    reviewFix: !!first?.reviewFix,
    changesState: run.changes?.state,
    changedFiles: run.changes?.total ?? 0,
    untrackedWrites: extra.ignoredWrites.length,
    // collabUsed: the room's reviewer already answered as a helper (Codex room: ask_claude, Claude room: ask_codex)
    reviewedDuring: !!run.collabUsed || planReviewed.has(run) || changes.askedReviewerByShell(run)
  })
  if (skip === 'reviewed') line(run.roomId, `🔍 ${cfg.skippedLine}`)
  if (skip || phoneNoReview(run, room, reviewerOf(room.engine))) return
  void startReview(run, room, msgs, cfg, extra).catch(() => undefined)
}

// ---------- 계획 검토 (a Claude plan card is open) ----------

/** A plan card just opened (hubEvents 'cc:permission' kind 'plan'). Never throws, never holds the card. */
function onPlanCard(roomId: string, requestId: string): void {
  if (quitting) return
  const run = runs.get(roomId)
  const p = run?.pending.get(requestId)
  if (!run || !p || p.kind !== 'plan') return
  const room = rooms.getRoom(roomId)
  if (!room) return
  const cur = active.get(roomId)
  const skip = planSkipReason({
    engine: room.engine,
    roomMode: room.reviewMode,
    globalOn: globalOn(),
    planOn: planOn(),
    human: run.human,
    scheduled: run.scheduled,
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId,
    resultReviewRunning: !!cur && !cur.cancelled && cur.live?.kind !== 'plan'
  })
  if (skip) {
    if (skip === 'busy') line(roomId, '🔍 앞선 작업의 검토가 아직 진행 중이라 이번 계획은 Codex 검토를 건너뛰었어요.')
    return
  }
  if (phoneNoReview(run, room, 'codex')) return
  void startPlanReview(run, room, requestId, p.request.plan ?? '').catch(() => undefined)
}

async function startPlanReview(run: Run, room: CcRoom, requestId: string, plan: string): Promise<void> {
  const roomId = room.id
  const reviewer: CcReviewer = 'codex'
  const name = REVIEWER_NAME[reviewer]
  // nothing to read: a "문제 없음" here would vouch for a plan nobody saw
  if (!plan.trim()) {
    line(roomId, '🔍 계획 글이 비어 있어 계획 검토를 건너뛰었어요.')
    return
  }
  if (toolStartBlock(reviewer)) {
    line(roomId, '🔍 AI 도구 업데이트 중이라 이번 계획은 Codex 검토를 건너뛰었어요.')
    return
  }
  const old = active.get(roomId)
  if (old) {
    if (!old.live) return
    // only an earlier plan review (its card is gone) can be here: planSkipReason keeps a running 결과 검토
    old.cancelled = old.cancelled ?? 'replaced'
    old.kill?.()
  } else if (active.size >= MAX_RUNNING) {
    line(roomId, `🔍 다른 방의 검토가 이미 ${MAX_RUNNING}개 실행 중이라 이번 계획은 Codex 검토를 건너뛰었어요.`)
    return
  }
  const a: Active = {
    live: { reviewer, runId: run.runId, startedAt: Date.now(), files: 0, kind: 'plan', requestId },
    kill: null,
    cancelled: null
  }
  active.set(roomId, a)
  setLive(roomId, a.live)
  const done = (): void => {
    if (active.get(roomId) !== a) return
    active.delete(roomId)
    setLive(roomId, null)
  }
  const stoppedLine = (why: EndWhy | null): void => {
    if (why === 'user') line(roomId, '🔍 계획 검토를 멈췄어요.')
  }
  try {
    const cfg = reviewConfig()
    const exe = await codexExePath().catch(() => null)
    if (a.cancelled) {
      done()
      stoppedLine(a.cancelled)
      return
    }
    if (!exe) {
      done()
      const key = `${roomId}:${reviewer}`
      if (!told.has(key)) {
        told.add(key)
        line(roomId, `🔍 ${name} 를 찾지 못해 계획 검토를 건너뛰었어요. (${name} 를 설치하거나, 방 설정에서 계획 검토를 끌 수 있어요)`)
      }
      return
    }
    let folderOk = false
    try {
      folderOk = statSync(room.cwd).isDirectory()
    } catch {
      /* missing */
    }
    if (!folderOk) {
      done()
      line(roomId, '🔍 작업 폴더가 없어 계획 검토를 건너뛰었어요.')
      return
    }
    const msgs = run.userMsgId ? rooms.messagesAfter(roomId, run.userMsgId - 1) : []
    const { request } = runTexts(msgs)
    const prompt = buildPlanReviewPrompt(cfg, { request, plan, workerName: 'Claude Code' })
    const r = await runReviewer(a, reviewer, exe, room.cwd, prompt, cfg)
    const durationMs = Date.now() - a.live.startedAt
    const why = a.cancelled
    done()
    if (why) {
      stoppedLine(why)
      return
    }
    // the card was answered while Codex was finishing: nothing to show any more
    if (!runs.get(roomId)?.pending.has(requestId)) return
    if (!r.ok) {
      line(roomId, `🔍 계획 검토: ${r.reason}`)
      return
    }
    // the plan was reviewed: the run's 결과 검토 is skipped (계획 먼저 → 검토 → 구현 is reviewed once)
    planReviewed.add(run)
    const parsed = planCoverage(parseReview(r.text), plan.length, cfg.maxPlanChars)
    const info: CcReviewInfo = {
      reviewer,
      ...parsed,
      durationMs,
      runId: run.runId,
      files: 0,
      request: request.replace(/\s+/g, ' ').trim().slice(0, 120),
      kind: 'plan',
      requestId
    }
    const head =
      parsed.verdict === 'ok'
        ? `🔍 ${name} 계획 검토: 문제 없음`
        : parsed.verdict === 'issues'
          ? `🔍 ${name} 계획 검토: 확인 필요 ${parsed.items.length}건`
          : `🔍 ${name} 계획 검토 결과`
    const body = parsed.verdict === 'raw' ? parsed.raw : parsed.items.map((x) => `- ${x}`).join('\n')
    if (!quitting) persist(roomId, 'system', body ? `${head}\n${body}` : head, undefined, undefined, { review: info })
  } catch (e) {
    const why = a.cancelled
    done()
    if (!why) line(roomId, `🔍 ${name} 계획 검토를 시작하지 못했어요: ${String((e as Error)?.message ?? e).slice(0, 200)}`)
    else stoppedLine(why)
  }
}

/** The plan card was answered / cancelled (also on run end): its plan review stops without a line. */
function onCardResolved(roomId: string, requestId: string): void {
  const a = active.get(roomId)
  if (a?.live?.kind === 'plan' && a.live.requestId === requestId) stopReview(roomId, 'answered')
}

/** [이 의견으로 고칠 점 보내기]: the 고칠 점 text of a stored plan review (only while its card is still open). */
function planReviewText(roomId: string, messageId: number): { ok: boolean; text?: string; error?: string } {
  const m = rooms.getMessage(roomId, messageId)
  const r = m?.review
  if (!r || r.kind !== 'plan') return { ok: false, error: '계획 검토 결과를 찾을 수 없어요.' }
  if (!r.requestId || !runs.get(roomId)?.pending.has(r.requestId)) return { ok: false, error: '이 계획 카드에는 이미 답했어요.' }
  return { ok: true, text: planFixText(reviewConfig(), r) }
}

// ---------- public ----------

/** reviews going on (./toolUpdate.ts waits for them) */
export const activeReviewCount = (): number => active.size

export function reviewLive(roomId: string): CcReviewLive | null {
  return active.get(roomId)?.live ?? null
}

export function stopReview(roomId: string, why: EndWhy = 'user'): void {
  const a = active.get(roomId)
  if (!a || a.cancelled) return
  a.cancelled = why
  a.kill?.()
}

/** App quit: kill every review process; nothing more is written. */
export function disposeReviews(): void {
  quitting = true
  for (const id of [...active.keys()]) stopReview(id, 'quit')
}

async function applyReview(roomId: string, messageId: number): Promise<{ ok: boolean; error?: string; how?: midrun.SendResult['how'] }> {
  const m = rooms.getMessage(roomId, messageId)
  if (!m?.review) return { ok: false, error: '검토 카드를 찾을 수 없어요.' }
  if (m.review.kind === 'plan') return { ok: false, error: '계획 검토는 계획 카드의 [고칠 점]으로 보내요.' }
  if (m.review.state === 'applied') return { ok: false, error: '이미 보냈어요.' }
  const r = await midrun.sendMessage(roomId, applyText(reviewConfig(), m.review), null, 'queue', true)
  if (r.ok) {
    const u = rooms.setReviewState(roomId, messageId, 'applied')
    if (u) send({ roomId, type: 'message', message: u })
  }
  return r
}

const checkMessageId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error('잘못된 메시지')
  return v
}

export function registerReviewIpc(): void {
  setAfterRun(onRunEnded)
  hubEvents.on('cc:permission', ({ roomId, requestId, kind }) => {
    if (kind !== 'plan') return
    try {
      onPlanCard(roomId, requestId)
    } catch {
      /* a review problem never touches the run */
    }
  })
  hubEvents.on('cc:permission-resolved', ({ roomId, requestId }) => onCardResolved(roomId, requestId))
  const roomOf = (v: unknown): CcRoom => {
    const room = rooms.getRoom(rooms.checkId(v))
    if (!room) throw new Error('방을 찾을 수 없어요.')
    if (room.teamId) throw new Error('AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.')
    return room
  }
  handle(CcChannels.reviewStop, (req) => stopReview(rooms.checkId(req?.roomId)))
  handle(CcChannels.reviewApply, (req) => applyReview(roomOf(req?.roomId).id, checkMessageId(req?.messageId)))
  handle(CcChannels.reviewDismiss, (req) => {
    const room = roomOf(req?.roomId)
    const u = rooms.setReviewState(room.id, checkMessageId(req?.messageId), 'dismissed')
    if (u) send({ roomId: room.id, type: 'message', message: u })
  })
  handle(CcChannels.setReviewMode, (req) => {
    const room = roomOf(req?.roomId)
    if (room.engine !== 'claude' && room.engine !== 'codex') throw new Error('자동 검토는 Claude Code · Codex 방에서만 쓸 수 있어요.')
    const mode = req.mode as CcReviewMode
    if (!CC_REVIEW_MODES.includes(mode)) throw new Error('잘못된 값')
    rooms.setReviewMode(room.id, mode)
    emitRoom(room.id)
    return rooms.getRoom(room.id)!
  })
  handle(CcChannels.reviewSettings, (req) => {
    const patch = (req && typeof req === 'object' ? req : {}) as CcReviewSettingsPatch
    const enabled = patch.enabled
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') throw new Error('잘못된 값')
      settings().set('claudeCode', { ...settings().get('claudeCode'), autoReview: enabled })
    }
    const plan = patch.planReview
    if (plan !== undefined) {
      if (typeof plan !== 'boolean') throw new Error('잘못된 값')
      settings().set('claudeCode', { ...settings().get('claudeCode'), planReview: plan })
    }
    saveUserFields(patch)
    return reviewSettings()
  })
  handle(CcChannels.planReviewText, (req) => planReviewText(roomOf(req?.roomId).id, checkMessageId(req?.messageId)))
}

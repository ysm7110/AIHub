// [cc] One CLI run per room. Claude Code rooms run here via the Agent SDK (tool permission requests
// become inline cards); Codex rooms are handed to ../codex/runner.ts, Antigravity rooms to
// ../antigravity/runner.ts. Shared run state: ./runCore.ts
import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  query,
  type CanUseTool,
  type HookCallback,
  type Options,
  type PermissionResult,
  type SDKMessage,
  type SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import {
  AGY_OFF_MSG,
  CC_COMPACT_ENGINES,
  type CcCardKind,
  type CcDecision,
  type CcPermissionRequest,
  type CcRoom,
  type CcRoomSnapshot
} from '../../shared/ipc'
import { agyAllowed, agySpawn } from '../antigravity/exe'
import { AGY_MAX_PROMPT, agyArgs, driveAgy } from '../antigravity/runner'
import { driveCodex, handleEvent as handleCodexEvent } from '../codex/runner'
import {
  ROOM_SERVER,
  ROOM_SERVER_SOURCE,
  ROOM_TOOL_PREFIX,
  USER_SERVER,
  claudeMcpProblem,
  helperCardDetail,
  helperOfTool,
  helperSaysLogin,
  helperToolDecision,
  roomMcpServers,
  roomToolNames
} from '../codex/collabCore'
import { prepareHelpers, writeLive } from './roomHelpers'
import { helperText } from './subagents'
import { withLead } from '../codex/winSandboxCore'
import { quotaNoteFor } from '../usage/quotaNote'
import { codexExePath } from '../codex/exe'
import { hubEvents } from '../events'
import { checkAnswers, cleanQuestions, modeAfterPlan, planText, type AskCard } from './ask'
import { PHONE_ASK, instructionPaths, phoneLead, phoneMustAsk, phoneSentLine, planFacts, questionFacts, spaceAt, toolFacts, type Instruction } from './phoneRoomsCore'
import { attachText, promptText, sendVideo, videoNote, type PreparedAttachments } from './attachments'
import { BG_FOLLOW_MS, BG_LIMITS, deadlineOf, liveTasks, type BgTask } from './bgWaitCore'
import { boardEmpty, publicBoard, taskEvent, toolResult, toolUse } from './board'
import { beginChanges, isReverting, noteToolResult, noteToolUse } from './changes'
import { exePath } from './exe'
import { repeatFailCount } from './errorExplainRules'
import { diffFor, explainFor, reasonFor, toolNoteHint } from './explainRules'
import { clearInterrupted, settleInterrupted } from './interrupted'
import { getCatalog, settingLabel, supportedEffort } from './models'
import { devFakeKind, driveFake } from './devFake'
import { firstSwitchTo, modelSwitchOf, modelSwitchText } from './modelSwitchCore'
import { ccNameOfId } from '../../shared/ccModels'
import { videoViewOf } from '../../shared/videoView'
import { dropRepeat, repeatOf, startRepeat } from './repeatFailCore'
import { richHint } from './richHint'
import { loginLost, loginLostText, noticeText, reportRun } from './runAuth'
import { helperStart } from './runAuthCore'
import * as rooms from './rooms'
import { beginMark } from './runMarks'
import { evaluateRules, ruleLabel, suggestRule, type RuleHit } from './rules'
import {
  boardChanged,
  closeThink,
  denyAllPending,
  emitRoom,
  endRun,
  flushCompactNote,
  flushDelta,
  logAdd,
  logEnd,
  startRefused,
  newRun,
  noteCompact,
  persist,
  pushDelta,
  requestedModel,
  resolvePending,
  runAsk,
  runs,
  send,
  sendLog,
  setRunContext,
  gotModel,
  startTarget,
  touch,
  type Run
} from './runCore'
import { summarizeToolInput, summarizeToolResult } from './summarize'
import { tokenSaverConfig } from './tokenSaver'
import { unityHintFor, unityStartBlock } from './unity'
import { toolStartBlock } from './toolGate'
import { postHelperImages } from '../codex/genImages'
import { bindExtRunner, claudeServerPart, extBegin, extCommand, extDirectDeny, extDirectServer, extPlanDone, extSetup, extUnsureDeny, planExt } from '../extTools'
import { EXT_SERVER, EXT_TOOL_PREFIX, claudeExtServer, extOutcome, extToolDecision, type ExtWant } from '../extTools/serverCore'
import { compilePatterns, logPathFor, matchesTrim, wrapCommand, type TrimOptions } from './trimOutput'

/** stderr kept per Claude run (the error card shows its last lines; the sign-in check reads all of it) */
const STDERR_KEEP = 16_000
/** 'read' rooms: only these run (auto-allowed); everything else is denied. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'WebFetch', 'TodoWrite'])
/** 'read' rooms: also hide write-capable tools from the model entirely (covers user allow-rules). */
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'KillShell', 'KillBash']
/** Runs nobody watches in the room's chat (schedule, compare send, AI 회의 participant): Claude may not ask the
 *  user (질문 카드) and may not go into plan mode by itself (a 계획 카드 nobody would answer). */
const NO_PERSON_DISALLOWED = ['AskUserQuestion', 'EnterPlanMode']
const NO_PERSON_DENY =
  '이 실행은 화면에서 답해 줄 사람이 없어요. 질문하거나 계획 확인을 기다리지 말고, 가장 무난한 쪽으로 정해서 진행한 뒤 무엇을 가정했는지 답변에 적어 주세요.'
const BAD_QUESTION =
  '질문 형식이 맞지 않아 카드로 보여 주지 못했어요. 질문 1~4개, 선택지 2~4개(서로 다른 이름)로 다시 묻거나, 답변 글로 물어봐 주세요.'
const READ_ONLY_DENY = '읽기 전용 방입니다'
const SCHEDULED_DENY =
  '예약 실행이라 승인해 줄 사람이 없어 이 도구 사용을 자동으로 거절했어요. 승인 없이 할 수 있는 작업만 하고, 필요한 승인은 답변에 적어 주세요.'
const KEEP_ALIVE_DENY = '캐시 유지용 확인 메시지예요. 도구는 쓰지 말고 "확인"이라고만 답해 주세요.'
/** the person's own aihub-agents registration inside an app room (방 도우미 replace it) */
const USER_HELPER_DENY =
  '앱 안의 방에서는 사용자 설정의 aihub-agents 도우미를 쓰지 않아요. 다른 AI 가 필요하면 사용자에게 방 설정 → AI 협업에서 도우미를 켜 달라고 알려 주세요.'
const ROOM_HELPER_DENY = '이 실행에서는 이 도우미를 부를 수 없어요. 다시 부르지 말고 필요하면 사용자에게 알려 주세요.'
const EXT_TOOL_DENY = '이 실행에서는 이 외부 도구를 쓸 수 없어요. 다시 부르지 말고 사용자에게 알려 주세요.'
const STOP_GRACE_MS = 3000
/** after a result without an 'idle' state message, the input is closed this long after (no more mid-run input) */
const INPUT_CLOSE_FALLBACK_MS = 5000
/** reason given to Claude when the user refuses a card by sending a message */
const denyWithMessage = (text: string, kind: CcCardKind = 'tool'): string =>
  kind === 'question'
    ? `사용자가 선택지를 고르는 대신 직접 답을 적었어요. 같은 내용이 사용자 메시지로도 함께 전달돼요. 이 답에 따라 진행해 주세요:\n\n${text}`
    : kind === 'plan'
      ? `사용자가 이 계획을 고쳐 달라고 했어요. 같은 내용이 사용자 메시지로도 함께 전달돼요. 파일은 아직 바꾸지 말고, 이 말에 맞게 계획을 고쳐서 다시 보여 주세요:\n\n${text}`
      : `사용자가 이 도구 사용을 거절했어요. 같은 내용이 사용자 메시지로도 함께 전달돼요. 이 메시지에 따라 진행해 주세요:\n\n${text}`
const DENY_WITH_ATTACHMENTS =
  '사용자가 이 도구 사용을 거절하고 새 메시지(첨부)를 보냈어요. 이어서 오는 사용자 메시지에 따라 진행해 주세요.'

const DENY_FOR_NEXT =
  '사용자가 PC 에서 새 메시지를 보냈어요. 이 도구나 계획, 질문은 더 진행하지 말고 여기서 짧게 마무리해 주세요. 새 메시지는 이 작업이 끝난 뒤에 따로 전달돼요.'

// ---------- streaming input (Claude) ----------

/**
 * Prompt of a Claude query as an async message queue: the first message, then anything the user sends during the
 * run (steer). The SDK keeps stdin open while this is open; it is closed once the CLI is idle after a result.
 */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiter: ((r: IteratorResult<SDKUserMessage>) => void) | null = null
  private done = false
  get closed(): boolean {
    return this.done
  }
  push(m: SDKUserMessage): boolean {
    if (this.done) return false
    const w = this.waiter
    if (w) {
      this.waiter = null
      w({ value: m, done: false })
    } else this.items.push(m)
    return true
  }
  /** Words for the AI put before the first message, while that one has not been read yet. A slash command is left alone. */
  lead(text: string): boolean {
    const c = this.items[0]?.message.content
    const block = Array.isArray(c) ? c.find((b) => b.type === 'text') : undefined
    const said = typeof c === 'string' ? c : block?.type === 'text' ? block.text : undefined
    if (said === undefined || said.startsWith('/')) return false
    if (block?.type === 'text') block.text = withLead(said, text)
    else this.items[0].message.content = withLead(said, text)
    return true
  }
  /** Words put after the first message, while that one has not been read yet. */
  tail(text: string): void {
    const m = this.items[0]?.message
    const block = Array.isArray(m?.content) ? m.content.find((b) => b.type === 'text') : undefined
    if (block?.type === 'text') block.text = `${block.text}\n\n${text}`
    else if (typeof m?.content === 'string') m.content = `${m.content}\n\n${text}`
  }
  close(): void {
    if (this.done) return
    this.done = true
    const w = this.waiter
    // messages already queued are still delivered; the iterator ends after them
    if (w && !this.items.length) {
      this.waiter = null
      w({ value: undefined, done: true })
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.items.shift()
        if (m) return Promise.resolve({ value: m, done: false })
        if (this.done) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiter = resolve))
      },
      return: () => {
        this.done = true
        this.items = []
        return Promise.resolve({ value: undefined, done: true })
      }
    }
  }
}

/** The CLI is done with everything sent so far: no more input (the SDK then closes stdin after the run). */
function closeInput(run: Run): void {
  clearTimeout(run.inputCloseTimer)
  run.inputCloseTimer = undefined
  clearTimeout(run.bgTimer)
  run.input?.close()
}

/** a person watches this run in the room's chat and can answer or stop it */
const attended = (run: Run): boolean => run.human && !run.keepAlive && !run.claudeReviewOnce

/** background tasks still worth waiting for (not the ones given up) */
const bgWanted = (run: Run): [string, BgTask][] => [...run.bgTasks].filter(([id]) => !run.bgGaveUp.has(id))
const bgDue = (run: Run, t: BgTask): number => deadlineOf(t, run.bgSince ?? Date.now(), attended(run), BG_LIMITS)

/** The turn is over, or what runs behind it changed: is the input still needed? (./bgWaitCore.ts) */
function settleInput(run: Run): void {
  if (!run.resultSinceInput || !run.input || run.input.closed) return
  clearTimeout(run.inputCloseTimer)
  clearTimeout(run.bgTimer)
  if (run.stopping) return closeInput(run)
  const wanted = bgWanted(run)
  if (wanted.length) {
    run.bgStayed = true
    run.bgSince ??= Date.now()
    run.bgTimer = setTimeout(() => void bgLimit(run), Math.max(0, Math.min(...wanted.map(([, t]) => bgDue(run, t))) - Date.now()))
  } else if (run.bgEnded) {
    // one ended a moment ago: its follow-up turn may be about to start
    run.bgStayed = true
    run.inputCloseTimer = setTimeout(() => run.resultSinceInput && endInput(run), BG_FOLLOW_MS)
  } else if (run.bgGaveUp.size || run.sessionState === undefined || run.sessionState === 'idle') endInput(run)
  else run.inputCloseTimer = setTimeout(() => run.resultSinceInput && closeInput(run), INPUT_CLOSE_FALLBACK_MS)
}

/** The ordinary end of the input. After tasks were given up the CLI may never leave by itself: then it is ended. */
function endInput(run: Run): void {
  closeInput(run)
  if (!run.bgGaveUp.size) return
  run.bgOver = true
  setTimeout(() => runs.get(run.roomId) === run && run.abort.abort(), STOP_GRACE_MS)
}

/** A turn starts (also one the CLI starts by itself): the input stays open until its result. */
function turnStarted(run: Run): void {
  run.resultSinceInput = false
  run.bgEnded = false
  clearTimeout(run.inputCloseTimer)
  clearTimeout(run.bgTimer)
}

/** Waited long enough for some tasks (a dev server …): these are stopped. Nothing else left = the run ends. */
async function bgLimit(run: Run): Promise<void> {
  if (!run.resultSinceInput || run.stopping) return
  const due = bgWanted(run).filter(([, t]) => bgDue(run, t) <= Date.now())
  if (!due.length) return settleInput(run)
  for (const [id] of due) run.bgGaveUp.add(id)
  const text = noticeText('backgroundLimit')
  if (text) persist(run.roomId, 'system', text)
  settleWanted(run)
  let timer: NodeJS.Timeout | undefined
  const stops = due.map(async ([id]) => run.q?.stopTask(id))
  await Promise.race([Promise.allSettled(stops), new Promise((r) => (timer = setTimeout(r, STOP_GRACE_MS)))])
  clearTimeout(timer)
  // not when a message came in meanwhile, or other tasks may still take their time
  if (run.resultSinceInput && !run.input?.closed && !bgWanted(run).length) endInput(run)
}
/** the timer for the tasks that may go on */
const settleWanted = (run: Run): void => void (bgWanted(run).length && settleInput(run))

/** Room settings that are fixed when a run starts. */
const setupOf = (r: CcRoom): string =>
  JSON.stringify([r.cwd, r.permission, r.model, r.modelSlug, r.effort, r.planFirst, r.concise, r.trimOutput, r.helpers, r.delegate, extSetup(r)])

/** … those of them that say where the AI works and what it, its helpers and the outside programs may do (폰에서 방 쓰기: a card of a run
 *  is not allowed from a phone once they changed. 승인 규칙 are read anew for every call) */
export const grantsOf = (r: CcRoom): string =>
  JSON.stringify([r.cwd, r.permission, !!r.planFirst, [...(r.helpers ?? [])].sort(), r.delegate ?? 'advice', extSetup(r)])

/** The answer is done and only background work keeps this run alive. */
export const bgWaiting = (run: Run): boolean => run.resultSinceInput && bgWanted(run).length > 0 && !!run.input && !run.input.closed && !run.stopping

/**
 * May the person's next message go into this run? Always while it works on what it was started for (as ever). Once it
 * stayed on for background work (waiting, about to start the follow-up turn, or inside it) only where a new run would
 * work the same way: after a settings change (a lowered permission!), with 계획 먼저 받기 or in a run the app itself
 * started ([반영해 줘]: no helpers, no review) the message has to be a run of its own. Never into a run from a phone, from its
 * first moment on: it works without the person's settings, and it may still turn out not to start at all.
 */
export function bgTakes(run: Run): boolean {
  if (run.phone) return false
  if (!run.bgStayed) return true
  const room = rooms.getRoom(run.roomId)
  return !!room && attended(run) && !run.appMade && !run.compacting && !room.planFirst && run.setup === setupOf(room)
}

/** runs with a video for a helper: the copy's file name, the helper calls that named it, and whether one of them answered */
const videoRuns = new WeakMap<Run, { file: string; calls: Set<string>; seen: boolean }>()

/** room -> the 외부 도구 hint its conversation was last given (memory only) */
const extLeadTold = new Map<string, string>()

// ---------- 폰에서 보낸 실행 (./phoneRooms.ts) ----------

/** room -> the CLAUDE.md text its conversation already holds from an earlier phone run (memory only; gone with a compaction) */
const phoneLeadTold = new Map<string, { session: string | null; text: string }>()

/** the same place? (Windows does not tell capitals apart) */
const samePath = (a: string, b: string): boolean => relative(a, b) === ''

const INSTRUCTIONS_READ_MAX = 256 * 1024
/** The text of one instruction file: only an ordinary file that really is where it says (a link in a project could bring in any
 *  other file of the PC), and the very file that was looked at. null = none, or not that */
function instructionText(f: Instruction): string | null {
  let fd: number | undefined
  try {
    const seen = lstatSync(f.path)
    if (!seen.isFile() || !samePath(realpathSync.native(f.path), join(realpathSync.native(f.dir), relative(f.dir, f.path)))) return null
    fd = openSync(f.path, 'r')
    const st = fstatSync(fd)
    if (!st.isFile() || st.ino !== seen.ino) return null
    const buf = Buffer.alloc(INSTRUCTIONS_READ_MAX + 1)
    let size = 0
    for (let n; size < buf.length && (n = readSync(fd, buf, size, buf.length - size, null)) > 0; ) size += n
    return size > INSTRUCTIONS_READ_MAX ? null : buf.toString('utf8', 0, size)
  } catch {
    return null // none there
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
/** A phone run does not read the person's settings, and CLAUDE.md goes with them: the app puts it before the message. */
function phoneInstructions(cwd: string): string {
  return phoneLead(
    instructionPaths(cwd, process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')).flatMap((f) => {
      const text = instructionText(f)
      return text === null ? [] : [{ ...f, text }]
    })
  )
}

/** Is this path of a call really inside the work folder, with every link on the way followed? Not certain = no. A file that is
 *  not there yet counts by the folder it would be made in. */
function insideFolder(cwd: string, path: string): boolean {
  try {
    let at = resolve(cwd, path)
    let rest = ''
    for (;;) {
      try {
        lstatSync(at)
        break
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(at) === at) return false
        rest = join(basename(at), rest)
        at = dirname(at)
      }
    }
    const rel = relative(realpathSync.native(cwd), join(realpathSync.native(at), rest)) // (a link to nothing: throws)
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  } catch {
    return false
  }
}
/** A phone run: must this call be asked whatever else would let it through? (./phoneRoomsCore.ts phoneMustAsk) */
const phoneAsks = (run: Run, room: CcRoom | null, tool: string, input: Record<string, unknown>, edits: boolean): boolean =>
  !!run.phone && (!room || phoneMustAsk(tool, input, edits, (path) => insideFolder(run.cwd ?? room.cwd, path)))

// ---------- safety guard ----------

/** Throws if options would ever skip permission checks. */
export function assertSafeOptions(o: Options, permission?: CcRoom['permission'], ext?: ExtWant): void {
  const mode = o.permissionMode as string | undefined
  // plan = 계획 먼저 받기: the CLI's read-only planning mode (stricter than 'default', never looser)
  if (mode !== undefined && mode !== 'default' && mode !== 'acceptEdits' && mode !== 'plan') {
    throw new Error(`blocked permissionMode ${mode}`)
  }
  for (const k of Object.keys(o)) if (/danger|bypass/i.test(k)) throw new Error(`blocked option ${k}`)
  for (const k of Object.keys(o.extraArgs ?? {})) if (/danger|bypass/i.test(k)) throw new Error(`blocked arg ${k}`)
  // MCP servers the app hands over: none, or exactly the room helper server for this folder and / or exactly the 외부
  // 도구 relay (../codex/collabCore.ts, ../extTools/serverCore.ts)
  if (o.mcpServers !== undefined) {
    const problem = claudeMcpProblem(o.mcpServers, o.cwd ?? '', permission ?? 'read', ext)
    if (problem) throw new Error(problem)
  }
  if (o.allowedTools?.some((t) => t.startsWith('mcp__'))) throw new Error('blocked allowedTools')
}

function childEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  // When AI Hub itself was started from inside Claude Code, these would confuse the child CLI
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  // 진행판: in an Agent SDK session the CLI offers no to-do tool unless asked (checked with Claude Code 2.1.319:
  // this switch adds TaskCreate / TaskUpdate / TaskList / TaskGet, which only keep the CLI's own task list and
  // need no approval). A value the user set themselves is kept, so "0" in their environment turns it off.
  if (env.CLAUDE_CODE_ENABLE_TODO_TOOLS === undefined) env.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1'
  return env
}

// ---------- permissions ----------

const ruleDeny = (hit: RuleHit): string =>
  `사용자가 이 방에 정해 둔 승인 규칙(${ruleLabel(hit.rule)})에 따라 거절됐어요. 다른 방법으로 돌아가지 말고, 필요하면 사용자에게 알려 주세요.`

/** The room's 승인 규칙 for this call, read fresh every time (rules edited during a run apply at once). */
function ruleHit(run: Run, toolName: string, input: Record<string, unknown>): RuleHit | null {
  try {
    const room = rooms.getRoom(run.roomId)
    return room?.rules.length ? evaluateRules(room.rules, toolName, input, room.cwd) : null
  } catch {
    return null
  }
}

/** A deny rule stopped a call: one line in the progress log. */
function logRuleDeny(run: Run, toolName: string, input: Record<string, unknown>, hit: RuleHit): void {
  const le = logAdd(run, 'permission', { tool: toolName, target: summarizeToolInput(toolName, input).summary, status: 'running' })
  logEnd(run, le, 'error', { result: `규칙으로 거절 (${ruleLabel(hit.rule)})` })
}

// ---------- 긴 명령 결과 줄이기 (room trim_output) ----------

/** a room with 긴 명령 결과 줄이기 on: what to wrap and how (read once per run from config/token-saver) */
interface TrimSetup {
  patterns: RegExp[]
  opts: TrimOptions
  /** log files made in this run (<run>-<n>.log) */
  n: number
}

/** per run: tool_use id -> the Bash call as Claude asked for it, and the wrapped command that replaced it */
const trimmedCalls = new WeakMap<Run, Map<string, { original: Record<string, unknown>; command: string }>>()

/** The Bash input with its command wrapped (./trimOutput.ts), or null = left as it is. */
function trimInput(
  run: Run,
  trim: TrimSetup | null,
  toolName: string,
  toolUseId: string,
  input: Record<string, unknown>
): Record<string, unknown> | null {
  if (!trim || toolName !== 'Bash' || !toolUseId) return null
  const cmd = input.command
  if (typeof cmd !== 'string' || input.run_in_background === true || !matchesTrim(cmd, trim.patterns)) return null
  const logPath = logPathFor(run.runId, trim.n + 1)
  const command = logPath ? wrapCommand(cmd, logPath, trim.opts) : null
  if (!command) return null
  trim.n++
  let calls = trimmedCalls.get(run)
  if (!calls) trimmedCalls.set(run, (calls = new Map()))
  calls.set(toolUseId, { original: input, command })
  return { ...input, command }
}

/** What Claude asked for: a wrapped Bash call is shown, checked against rules and explained as its original command. */
function originalInput(run: Run, toolUseId: string | undefined, input: Record<string, unknown>): Record<string, unknown> {
  const t = toolUseId ? trimmedCalls.get(run)?.get(toolUseId) : undefined
  return t && input.command === t.command ? t.original : input
}

/**
 * PreToolUse hook: runs for every tool call, also the ones the CLI would not ask about (수정 자동 허용, the user's
 * own Claude settings). deny rule = blocked here; ask rule = 'ask', which makes the CLI request permission through
 * canUseTool (the card) whatever the permission mode says. allow rules are left to canUseTool, so they never widen
 * what the CLI itself would refuse. Never throws (a broken rule must not break the run).
 * 긴 명령 결과 줄이기: after the rules (a denied call is never rewritten), a matching Bash command is replaced through
 * updatedInput without an 'allow' decision, so the CLI's own permission check and canUseTool still decide.
 */
/** per run: tool_use ids of 외부 도구 calls whose server the hook saw to be exactly the app's (name + source) */
const extCallsSeen = new WeakMap<Run, Set<string>>()

/**
 * 외부 도구, before every rule: why this call may not run, or null.
 *  - a room that uses the gate: `unity command` / `unity mcp` / `blender …` typed by the AI, and the same program registered
 *    directly in the person's settings, are refused also where an old allow rule fits
 *  - our own tool names from anywhere but the app's server, or in a run that did not get them
 */
async function extDeny(run: Run, toolName: string, input: Record<string, unknown>, server: unknown): Promise<string | null> {
  if (extToolDecision(toolName, run.extTools ?? null, server) === 'deny') return EXT_TOOL_DENY
  const typed = extCommand(run, input.command)?.deny
  if (typed) return typed
  if (!isOtherServer(toolName) || !run.extOff) return null
  await scanServers(run)
  if (run.extUnverified) return extUnsureDeny(run)
  return isOffServer(run, toolName, server) ? extDirectDeny(run) : null
}

function isOffServer(run: Run, toolName: string, server: unknown): boolean {
  const name = (server as { name?: unknown } | undefined)?.name
  return [...(run.extOff ?? [])].some((p) => toolName.startsWith(`mcp__${p}__`) || (typeof name === 'string' && claudeServerPart(name) === p))
}
/** a tool of a server that is neither the app's relay nor the room's helpers */
const isOtherServer = (toolName: string): boolean => toolName.startsWith('mcp__') && !toolName.startsWith(EXT_TOOL_PREFIX) && !toolName.startsWith(ROOM_TOOL_PREFIX)

/**
 * A card that is open: would its call go around the gate if it were allowed now? Asked when the room is blocked or
 * switched on, and again when the card is answered. asked = its card was already the "every time" one of a room that
 * uses the gate (an unclear `unity` command may be allowed there, once; never while the room is blocked).
 */
function goesAround(run: Run, toolName: string, input: Record<string, unknown>, server: unknown, asked: boolean): boolean {
  const typed = extCommand(run, input.command)
  if (typed) return !!typed.deny || !asked
  return isOtherServer(toolName) && !!run.extOff && (!!run.extUnverified || isOffServer(run, toolName, server))
}

/** Asks the running CLI once for every server it has (also those a plugin brings). The direct ones of every program the room uses by
 *  now join run.extOff. true = one of them is what `is` says */
async function scanServers(run: Run, is: (command: unknown, args: unknown) => boolean = () => false): Promise<boolean> {
  if (!run.extOff) return false
  const q = run.q
  run.extScan ??= (async () => {
    let timer: NodeJS.Timeout | undefined
    try {
      return (q && (await Promise.race([q.mcpServerStatus(), new Promise<null>((r) => (timer = setTimeout(() => r(null), 4000)))]))) || null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  })()
  const list = await run.extScan
  if (!list) run.extUnverified = true
  let hit = false
  for (const s of list ?? []) {
    if (s.name === EXT_SERVER || s.name === ROOM_SERVER) continue
    const c = s.config as { command?: unknown; url?: unknown; args?: unknown } | undefined
    // a server whose program is not told counts as one
    if (!c || extDirectServer(run, c.command ?? c.url, c.args)) run.extOff.add(claudeServerPart(s.name))
    if (!c || is(c.command ?? c.url, c.args)) hit = true
  }
  run.extScanned = true
  return hit
}

/** `unity` with something that is neither plainly harmless nor plainly forbidden, in a room that uses the gate: always a
 *  card, whatever an old allow rule says. '' = no, else the program's name */
const unsureCommand = (run: Run, input: Record<string, unknown>): string => extCommand(run, input.command)?.ask ?? ''

/** per run: tool_use ids of helper calls whose server the PreToolUse hook saw to be exactly the app's (name + source) */
const helperCallsSeen = new WeakMap<Run, Set<string>>()

function makeRuleHook(run: Run, trim: TrimSetup | null): HookCallback {
  return async (h) => {
    try {
      if (h.hook_event_name !== 'PreToolUse') return {}
      const input = (h.tool_input && typeof h.tool_input === 'object' ? h.tool_input : {}) as Record<string, unknown>
      const mcpServer = (h as { mcp_server?: unknown }).mcp_server
      const direct = await extDeny(run, h.tool_name, input, mcpServer).catch(() => extDirectDeny(run)) // not certain = no
      if (direct) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: direct } }
      }
      const ext = extToolDecision(h.tool_name, run.extTools ?? null, mcpServer) === 'ask'
      if (ext && h.tool_use_id) {
        let seen = extCallsSeen.get(run)
        if (!seen) extCallsSeen.set(run, (seen = new Set()))
        seen.add(h.tool_use_id)
      }
      // 방 도우미: the person's own aihub-agents is never used in an app room; an aihub-room tool of this run from the
      // app's own server (name + source, ../codex/collabCore.ts) goes to canUseTool ('ask' makes the CLI ask it even
      // where an allow rule matches; canUseTool then allows it without a card), any other one is refused
      const helper = helperToolDecision(h.tool_name, run.helperTools ?? null, mcpServer)
      if (helper === 'ask' && h.tool_use_id) {
        let seen = helperCallsSeen.get(run)
        if (!seen) helperCallsSeen.set(run, (seen = new Set()))
        seen.add(h.tool_use_id)
      }
      if (helper === 'deny-user' || helper === 'deny-room') {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: helper === 'deny-user' ? USER_HELPER_DENY : ROOM_HELPER_DENY
          }
        }
      }
      const hit = ruleHit(run, h.tool_name, input)
      if (hit?.action === 'deny') {
        logRuleDeny(run, h.tool_name, input, hit)
        return {
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: ruleDeny(hit) }
        }
      }
      if (ext) {
        // canUseTool lets it through without a card: the gate shows the one card (../extTools/hub.ts)
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: '외부 도구' } }
      }
      if (helper === 'ask') {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: '도우미 호출' } }
      }
      const unsure = unsureCommand(run, input)
      if (unsure) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `${unsure} 명령` } }
      }
      let updatedInput: Record<string, unknown> | null = null
      try {
        updatedInput = trimInput(run, trim, h.tool_name, h.tool_use_id, input)
      } catch {
        updatedInput = null // the call goes on unchanged
      }
      const ask = hit?.action === 'ask'
      // 파일 수정 자동 허용: only while the room still has it
      const room = run.phone ? rooms.getRoom(run.roomId) : null
      const phone = phoneAsks(run, room, h.tool_name, input, run.permission === 'edit' && room?.permission === 'edit')
      if (!ask && !phone && !updatedInput) return {}
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          ...(ask && hit ? { permissionDecision: 'ask' as const, permissionDecisionReason: `규칙: ${ruleLabel(hit.rule)}` } : phone ? { permissionDecision: 'ask' as const, permissionDecisionReason: PHONE_ASK } : {}),
          ...(updatedInput ? { updatedInput } : {})
        }
      }
    } catch {
      // a phone run has nothing else that asks: not certain = a card
      return run.phone ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: PHONE_ASK } } : {}
    }
  }
}

/**
 * 질문 카드 (AskUserQuestion) / 계획 카드 (ExitPlanMode): Claude waits for a person, so these never go through the
 * allow / "계속 허용" paths. Only a run a person started in the room's chat gets a card; every other run is told
 * to go on without asking. The card is answered in the room only (cc:answerQuestion / cc:answerPermission).
 *  - question: the answers go back as updatedInput.answers (what the SDK defines)
 *  - plan, 이대로 진행: the session leaves plan mode for the room's own level (modeAfterPlan: 'default' or
 *    'acceptEdits', nothing else), so every later tool call meets the usual rules and approval cards
 */
function askPerson(
  run: Run,
  kind: 'question' | 'plan',
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  toolUseId?: string
): Promise<PermissionResult> | PermissionResult {
  if (run.stopping || signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }
  const summary = summarizeToolInput(toolName, input).summary
  if (!run.human) {
    if (run.scheduled) run.autoDenied++
    const le = logAdd(run, 'permission', { tool: toolName, target: summary, status: 'running' })
    logEnd(run, le, 'error', { result: run.scheduled ? '자동 거절 (예약 실행)' : '자동 거절 (답할 사람 없음)' })
    return { behavior: 'deny', message: run.scheduled ? SCHEDULED_DENY : NO_PERSON_DENY }
  }
  let card: AskCard | null = null
  if (kind === 'question') {
    card = cleanQuestions(input.questions)
    if (!card) return { behavior: 'deny', message: BAD_QUESTION }
  }
  const request: CcPermissionRequest = {
    requestId: randomUUID(),
    toolName,
    kind,
    summary,
    ...(card ? { questions: card.questions } : { plan: planText(input) })
  }
  return new Promise<PermissionResult>((resolve) => {
    run.pending.set(request.requestId, {
      request,
      kind,
      facts: () => (card ? questionFacts(input.questions, card) : planFacts(input)),
      resolve: (r) => {
        askCards.delete(request.requestId)
        if (r.behavior === 'deny') repeatOf(run)?.refused(toolUseId)
        resolve(r)
      },
      onAllow: (answers) => {
        if (card) return { behavior: 'allow', updatedInput: { ...input, answers: answers ?? {} } }
        run.planMode = false
        extPlanDone(run)
        return {
          behavior: 'allow',
          updatedInput: input,
          updatedPermissions: [{ type: 'setMode', mode: modeAfterPlan(run.permission), destination: 'session' }]
        }
      }
    })
    askCards.set(request.requestId, card)
    signal.addEventListener('abort', () => resolvePending(run, request.requestId, 'cancelled'), { once: true })
    const le = logAdd(run, 'permission', { tool: toolName, target: summary, status: 'running' })
    if (le) run.permEntries.set(request.requestId, le)
    send({ roomId: run.roomId, type: 'permission', request })
    // other areas only learn that a question / a plan is waiting: its text stays in the room
    hubEvents.emit('cc:permission', { roomId: run.roomId, requestId: request.requestId, toolName, summary: '', kind })
  })
}

/** open question cards: what was asked, to check the answers against (request id -> card; null = a plan card) */
const askCards = new Map<string, AskCard | null>()

function makeCanUseTool(run: Run): CanUseTool {
  return async (toolName, callInput, opts) => {
    // allow runs what reached here (a wrapped Bash command stays wrapped)
    const allow = (): PermissionResult => ({
      behavior: 'allow',
      updatedInput: callInput
    })
    // rules, the card, its notes and its "계속 허용" suggestion all use the call as Claude asked for it
    // keep-alive message (캐시 만료 전 안내): it only asks for a one-word answer, nobody is there for a card. Refused
    // here instead of with disallowedTools: a different tool list would miss the very cache it keeps alive.
    if (run.keepAlive) return { behavior: 'deny', message: KEEP_ALIVE_DENY }
    const input = originalInput(run, opts.toolUseID, callInput)
    const room = rooms.getRoom(run.roomId)
    if (!room) return { behavior: 'deny', message: '방이 삭제됐어요.' }
    // 승인 규칙: deny, then ask, then allow ("계속 허용" tools are allow rules); no match = the level below decides
    const hit = ruleHit(run, toolName, input)
    // Claude asks the user / shows its plan: a card of its own (a deny rule still wins; allow rules never answer it)
    const ask = toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : null
    if (ask) {
      if (hit?.action === 'deny') {
        logRuleDeny(run, toolName, input, hit)
        return { behavior: 'deny', message: ruleDeny(hit) }
      }
      return askPerson(run, ask, toolName, callInput, opts.signal, opts.toolUseID)
    }
    // 방 도우미 (mcp__aihub-room__*): allowed without a card (the same as Codex rooms, the person's choice 2026-12-21:
    // ticking the helper in 방 설정 → AI 협업 is the permission), also in a 읽기만 room (the helper itself reads only
    // there). Still refused: a deny rule, a helper the room did not tick, a server that is not exactly the app's, and
    // the person's own aihub-agents (always).
    // the server's provenance as canUseTool reports it; a CLI that leaves it out here: the hook's check of this very
    // call (by tool_use id) counts, nothing else
    const server =
      opts.mcpServer ??
      (opts.toolUseID && helperCallsSeen.get(run)?.has(opts.toolUseID) ? { name: ROOM_SERVER, source: ROOM_SERVER_SOURCE } : undefined)
    const helper = helperToolDecision(toolName, run.helperTools ?? null, server)
    if (helper === 'deny-user') return { behavior: 'deny', message: USER_HELPER_DENY }
    if (helper === 'deny-room') return { behavior: 'deny', message: ROOM_HELPER_DENY }
    const helperCall = helper === 'ask'
    // 외부 도구 (mcp__aihub-tools__*): only this run's tools of exactly the app's server. No card here: the gate in main
    // decides every call and shows its own. A deny rule still refuses it.
    const extServer =
      opts.mcpServer ?? (opts.toolUseID && extCallsSeen.get(run)?.has(opts.toolUseID) ? { name: EXT_SERVER, source: ROOM_SERVER_SOURCE } : undefined)
    const ext = extToolDecision(toolName, run.extTools ?? null, extServer)
    if (ext === 'deny') return { behavior: 'deny', message: EXT_TOOL_DENY }
    if (run.permission === 'read' && !READ_TOOLS.has(toolName) && !helperCall && !ext) return { behavior: 'deny', message: READ_ONLY_DENY }
    if (hit?.action === 'deny') {
      logRuleDeny(run, toolName, input, hit)
      return { behavior: 'deny', message: ruleDeny(hit) }
    }
    if (ext) {
      return run.stopping || opts.signal.aborted ? { behavior: 'deny', message: '사용자가 작업을 중지했어요.' } : allow()
    }
    if (helperCall) {
      if (run.stopping || opts.signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }
      // the helper's tool starts right after this: its start time for the settings sign-in state (./runAuth.ts)
      if (opts.toolUseID) (run.helperStarts ??= new Map()).set(opts.toolUseID, Date.now())
      return allow()
    }
    const extCard = unsureCommand(run, input)
    const mustAsk = hit?.action === 'ask' || helperCall || !!extCard
    // from a phone: no allow rule and no 읽기만 room lets a call through here that goes beyond reading in the work folder
    if (!mustAsk && !phoneAsks(run, room, toolName, input, false) && (run.permission === 'read' || hit?.action === 'allow')) return allow()
    if (run.stopping || opts.signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }

    const s = summarizeToolInput(toolName, input)
    const summary = s.summary
    // a helper call: the whole request it sends (not the short cut) and whether it may change files
    const detail = helperCall
      ? helperCardDetail(input, run.collab === 'dev' && !toolName.endsWith('__ask_antigravity'), helperText())
      : s.detail
    if (run.scheduled) {
      // scheduled run: nobody is there to answer a card -> deny right away and keep it in the log
      run.autoDenied++
      const le = logAdd(run, 'permission', { tool: toolName, target: summary, status: 'running' })
      logEnd(run, le, 'error', { result: '자동 거절 (예약 실행)' })
      return { behavior: 'deny', message: SCHEDULED_DENY }
    }
    // the card's plain-Korean notes and - / + view (config/permission-explain.default.json; best effort, no AI).
    // They only describe the call: what is allowed or refused was decided above and by the user's answer below.
    const explain = explainFor(toolName, input, room.cwd)
    const diff = await diffFor(toolName, input, room.cwd)
    if (run.stopping || opts.signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }
    const request: CcPermissionRequest = {
      requestId: randomUUID(),
      toolName,
      summary,
      detail,
      // the reason of an ask rule is shown as the rule line instead; a helper call has its own fixed line
      reason: helperCall
        ? helperText().cardReason || undefined
        : extCard ? `${extCard} 를 승인 카드로만 쓰는 방이라, ${extCard} 명령은 미리 허용해 두었어도 매번 물어봐요.`
        : !mustAsk && typeof opts.decisionReason === 'string' ? reasonFor(opts.decisionReason.slice(0, 300)) || undefined : undefined,
      ...(hit?.action === 'ask' ? { rule: ruleLabel(hit.rule) } : {}),
      // no "계속 허용" for a helper call: it is asked every time
      suggest: helperCall || extCard ? undefined : suggestRule(toolName, input),
      ...(explain.length ? { explain } : {}),
      ...(diff ? { diff } : {})
    }
    return new Promise<PermissionResult>((resolve) => {
      run.pending.set(request.requestId, {
        request,
        direct: () => goesAround(run, toolName, input, opts.mcpServer, !!extCard),
        ...(extCard ? { outside: true } : {}),
        facts: () => {
          const f = toolFacts(toolName, input, request)
          // 긴 명령 결과 줄이기: what runs is not the text of the card
          return callInput === input ? f : { ...f, whole: false, notes: [...f.notes, '긴 결과를 줄이는 명령으로 감싸서 실행돼요.'] }
        },
        // allow keeps the original input (we never let the UI edit it)
        resolve: (r) => {
          // the person's own no (or a card that went away) is no failure; a no of the 외부 도구 gate is one
          if (r.behavior === 'deny' && !gateRefused.has(request)) repeatOf(run)?.refused(opts.toolUseID)
          resolve(r.behavior === 'allow' ? allow() : r)
        }
      })
      opts.signal.addEventListener('abort', () => resolvePending(run, request.requestId, 'cancelled'), { once: true })
      const le = logAdd(run, 'permission', {
        tool: toolName,
        target: summary,
        status: 'running'
      })
      if (le) run.permEntries.set(request.requestId, le)
      send({ roomId: run.roomId, type: 'permission', request })
      hubEvents.emit('cc:permission', {
        roomId: run.roomId,
        requestId: request.requestId,
        toolName,
        summary
      })
    })
  }
}

// ---------- SDK message handling ----------

/** system messages about tasks (sub-agents): only the 진행판 reads them (./board.ts) */
const TASK_SUBTYPES = new Set(['task_started', 'task_progress', 'task_updated', 'task_notification', 'background_tasks_changed'])

/** tool_result content (string or content blocks) as plain text, start only */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 2000)
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    .join(' ')
    .slice(0, 2000)
}

type Block = {
  type: string
  text?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
}

// ---------- 대화 용량 (context meter) ----------

const CTX_QUERY_TIMEOUT_MS = 4000
/** the installed CLI did not answer getContextUsage() in time: not asked again in this app session (the numbers
 *  from the message stream are used instead) */
let ctxQueryOff = false

/**
 * A result arrived: take the model's limit from result.modelUsage and ask the still-running CLI for the exact
 * size of the conversation (Query.getContextUsage(): no prompt, nothing spent). Must be called before the input
 * is closed; the driver waits for run.ctxJob before it ends the run.
 */
function measureContext(run: Run, modelUsage: unknown): void {
  const mu = (modelUsage && typeof modelUsage === 'object' ? modelUsage : {}) as Record<string, { contextWindow?: unknown }>
  const keys = Object.keys(mu)
  const key = run.model && mu[run.model] ? run.model : keys.length === 1 ? keys[0] : undefined
  const win = key ? Number(mu[key]?.contextWindow) : NaN
  if (Number.isFinite(win) && win > 0) run.ctxWindow = Math.round(win)
  if (run.ctxUsed !== undefined) setRunContext(run, run.ctxUsed, undefined, false, true)
  const q = run.q
  if (!q || ctxQueryOff) return
  const job = (async (): Promise<void> => {
    let timer: NodeJS.Timeout | undefined
    try {
      const c = await Promise.race([
        q.getContextUsage(),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), CTX_QUERY_TIMEOUT_MS)))
      ])
      if (!c) {
        ctxQueryOff = true
        return
      }
      if (!Number.isFinite(c.totalTokens) || c.totalTokens < 0) return
      flushCompactNote(run, c.totalTokens)
      setRunContext(run, c.totalTokens, c.maxTokens, false, true)
    } catch {
      /* older CLI or the process is already gone: the stream numbers stay */
    } finally {
      clearTimeout(timer)
    }
  })()
  const prev = run.ctxJob
  run.ctxJob = prev ? prev.then(() => job) : job
}

/** End of a Claude run: a compaction whose size afterwards was never measured still gets its line. */
function finishCompact(run: Run): void {
  const n = run.compactNote
  if (n) {
    flushCompactNote(run)
    // the CLI's own number (messages only) is better than keeping the size from before the compaction
    if (n.post !== undefined) setRunContext(run, n.post, undefined, true, true)
  }
  if (run.compacting && run.ok && !run.stopping) {
    persist(run.roomId, 'system', '대화를 정리하지 못했어요. (아직 정리할 만큼 대화가 쌓이지 않았을 수 있어요)')
  }
}

// ---------- 모델 바뀜 알림 (system / model_refusal_fallback) ----------

/** per run: fallback models already announced in the chat (memory only, gone with the run) */
const switchSeen = new WeakMap<Run, Set<string>>()

/**
 * The CLI moved the main conversation to another model after a refusal: one system line at this point of the
 * chat, once per run and model (rules: ./modelSwitchCore.ts). Only the line: the room's model setting, lastModel
 * and the speaker label are not touched, and nothing is said about how the retried answer went.
 */
function noteModelSwitch(run: Run, m: unknown): void {
  const sw = modelSwitchOf(m)
  if (!sw) return
  let seen = switchSeen.get(run)
  if (!seen) switchSeen.set(run, (seen = new Set()))
  if (!firstSwitchTo(seen, sw.to)) return
  const text = modelSwitchText(noticeText('modelSwitch'), sw, (id) => ccNameOfId(getCatalog('claude'), id))
  if (text) persist(run.roomId, 'system', text)
}

// ---------- 같은 실패 되풀이 (./repeatFailCore.ts) ----------

/** The same call failed with the same error again and again: one line in the chat and a signal for the Windows
 *  notification. Neither holds the command or the error. Nothing for a run that is over or being stopped. */
function tellRepeat(run: Run, agent: boolean, n: number): void {
  if (runs.get(run.roomId) !== run || run.stopping || run.abort.signal.aborted) return
  const text = noticeText(agent ? 'repeatFailAgent' : 'repeatFail').replaceAll('{n}', String(n)).trim()
  if (text) persist(run.roomId, 'system', text)
  hubEvents.emit('cc:run-repeat-fail', { roomId: run.roomId, runId: run.runId })
}

/** A Claude tool call. 외부 도구 are left out: their errors are fixed words, so different ones look the same. */
function countCall(run: Run, parent: string | null, id: string, name: string, input: unknown): void {
  if (!name.startsWith(EXT_TOOL_PREFIX)) repeatOf(run)?.used(parent ?? '', id, name, input)
}

function handleMessage(run: Run, m: SDKMessage): void {
  const roomId = run.roomId
  if (m.type === 'rate_limit_event') {
    const i = m.rate_limit_info
    hubEvents.emit('limits:claude-hint', { rateLimitType: i?.rateLimitType, utilization: i?.utilization, resetsAt: i?.resetsAt, status: i?.status })
    return
  }
  switch (m.type) {
    case 'system': {
      // 진행판: sub-agent tasks (started / progress / ended), also the ones working in the background
      if (TASK_SUBTYPES.has(m.subtype as string)) {
        if (taskEvent(run.board, Date.now() - run.startedAt, m as unknown as Record<string, unknown>)) boardChanged(run)
        else if ((m.subtype as string) === 'task_progress') touch(run) // a sub-agent is working: a sign of life
        if (m.subtype === 'background_tasks_changed') {
          const live = liveTasks(m.tasks, run.bgTasks, Date.now())
          if ([...run.bgTasks.keys()].some((id) => !live.has(id))) run.bgEnded = true
          run.bgTasks = live
          settleInput(run)
        }
        return
      }
      if ((m.subtype as string) === 'model_refusal_fallback') {
        noteModelSwitch(run, m)
        return
      }
      if (m.subtype === 'init') {
        turnStarted(run) // every turn begins with one
        if (typeof m.model === 'string' && m.model) gotModel(run, m.model)
        else logEnd(run, run.log[0]?.kind === 'start' ? run.log[0] : null, 'ok')
      } else if (m.subtype === 'status') {
        if (m.status === 'compacting' && !run.compactOpen) {
          closeThink(run)
          run.compactOpen = logAdd(run, 'compact', { status: 'running' })
        } else if (m.status !== 'compacting' && run.compactOpen) {
          const failed = m.compact_result === 'failed'
          const why = failed && typeof m.compact_error === 'string' ? m.compact_error.trim().slice(0, 300) : ''
          logEnd(run, run.compactOpen, failed ? 'error' : 'ok', why ? { result: why } : {})
          run.compactOpen = null
          if (failed) {
            run.compacting = false
            persist(roomId, 'system', `대화를 정리하지 못했어요${why ? `: ${why}` : '.'}`)
          }
        }
      } else if (m.subtype === 'compact_boundary') {
        // manual (/compact, 정리하기) or the CLI's own auto-compaction: the system line is written once the size
        // after it is known (next assistant message, or getContextUsage() at the result)
        const meta = m.compact_metadata
        const pre = Number(meta?.pre_tokens)
        const post = Number(meta?.post_tokens)
        run.compacting = false
        phoneLeadTold.delete(roomId)
        noteCompact(
          run,
          meta?.trigger === 'auto' ? 'auto' : 'manual',
          Number.isFinite(pre) && pre > 0 ? pre : 0,
          Number.isFinite(post) && post >= 0 ? post : undefined
        )
      }
      if (m.subtype === 'session_state_changed') {
        run.sessionState = m.state
        if (m.state === 'idle') settleInput(run)
        else clearTimeout(run.inputCloseTimer)
      }
      if (m.subtype === 'init' && m.session_id) {
        run.gotInit = true
        void scanServers(run)
        if (rooms.getRoom(roomId)?.sessionId !== m.session_id) {
          rooms.setSessionId(roomId, m.session_id)
          emitRoom(roomId)
        }
      }
      return
    }
    case 'stream_event': {
      if (m.parent_tool_use_id) return
      const ev = m.event as {
        type: string
        index?: number
        delta?: { type: string; text?: string }
        content_block?: { type: string; id?: string; name?: string }
      }
      if (ev.type === 'content_block_delta') {
        if (ev.delta?.type === 'text_delta' && ev.delta.text) pushDelta(run, ev.delta.text)
        return
      }
      // progress log: one entry per block, opened/closed at block boundaries (deltas are never logged)
      if (ev.type === 'message_start') {
        run.lastCallAt = Date.now() // 캐시 만료 전 안내: the cache hour counts from the last model call
        run.blocks.clear()
        run.livePrefix = ''
      } else if (ev.type === 'content_block_start' && ev.content_block && typeof ev.index === 'number') {
        const cb = ev.content_block
        if (cb.type === 'thinking' || cb.type === 'redacted_thinking') {
          // thinking text itself is never shown, only that it happened and how long it took
          if (!run.thinkOpen) run.thinkOpen = logAdd(run, 'think', { status: 'running' })
          if (run.thinkOpen) run.blocks.set(ev.index, run.thinkOpen)
        } else if (cb.type === 'text') {
          closeThink(run)
          const e = logAdd(run, 'write', { status: 'running' })
          if (e) run.blocks.set(ev.index, e)
        } else if (cb.type === 'tool_use' && cb.id && cb.name) {
          closeThink(run)
          const e = logAdd(run, 'tool', {
            tool: cb.name.slice(0, 128),
            status: 'running'
          })
          if (e) run.toolEntries.set(cb.id, e)
        }
      } else if (ev.type === 'content_block_stop' && typeof ev.index === 'number') {
        const e = run.blocks.get(ev.index)
        run.blocks.delete(ev.index)
        if (e && e === run.thinkOpen) closeThink(run)
        else logEnd(run, e, 'ok')
      }
      return
    }
    case 'assistant': {
      if (m.parent_tool_use_id) {
        // inside a sub-agent: only its tool calls reach the 진행판 (tool name + short summary). Its text and
        // thinking are not read, and its steps never enter the run's progress log (they would use up its cap).
        let changed = false
        for (const b of (m.message.content ?? []) as Block[]) {
          if (b.type !== 'tool_use' || !b.id || !b.name) continue
          const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>
          noteToolUse(run, b.id, b.name, input) // files written in git-ignored places (./changes.ts)
          countCall(run, m.parent_tool_use_id, b.id, b.name, input)
          changed = toolUse(run.board, Date.now() - run.startedAt, m.parent_tool_use_id, b.id, b.name, input) || changed
        }
        if (changed) boardChanged(run)
        return
      }
      {
        // 대화 용량: what this API call was given = the conversation's size right now
        const u = m.message.usage as unknown as Record<string, unknown> | undefined
        const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
        const used = u ? n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens) : 0
        if (used > 0) {
          flushCompactNote(run, used) // first call after an auto-compaction: its line with the new size
          setRunContext(run, used)
        }
      }
      // the CLI's own error kind of this message: a lost sign-in (./runAuth.ts). Its text is then the CLI's own error
      // report (never an answer): judged with the same words, and never kept to be shown or saved as an answer.
      const apiError = (m as { error?: unknown }).error
      if (apiError === 'authentication_failed') run.loginLost = true
      // the model answered: only now it has really been given the 외부 도구 hint of this run
      if (!apiError && run.extLead) {
        extLeadTold.set(roomId, run.extLead)
        run.extLead = undefined
      }
      if (!apiError && run.phoneLead) {
        phoneLeadTold.set(roomId, { session: rooms.getRoom(roomId)?.sessionId ?? null, text: run.phoneLead })
        run.phoneLead = undefined
      }
      for (const b of (m.message.content ?? []) as Block[]) {
        if (b.type === 'text' && b.text?.trim()) {
          flushDelta(run)
          run.live = ''
          // the part streamed before a message the user sent mid-run is already saved above that message
          let text = b.text
          if (run.livePrefix) {
            if (text.startsWith(run.livePrefix)) text = text.slice(run.livePrefix.length)
            run.livePrefix = ''
          }
          // an API error the CLI reports as an answer comes again as the result's error: keep it for the error card
          if (text.trim() && apiError) {
            if (!run.loginLost && loginLost('claude', text)) run.loginLost = true
            // a sign-in error report is dropped: the error card says the one sentence instead (also when stopped)
            if (!run.loginLost) run.heldError = [run.heldError, text.trim()].filter(Boolean).join('\n')
          } else if (text.trim()) {
            // a real answer after it (the CLI tried again and it worked): the error report is no longer news
            run.heldError = undefined
            persist(roomId, 'assistant', text)
          }
        } else if (b.type === 'tool_use' && b.id && b.name) {
          flushDelta(run)
          run.live = ''
          const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>
          const summary = summarizeToolInput(b.name, input).summary
          const video = videoRuns.get(run)
          if (video && b.name.startsWith(ROOM_TOOL_PREFIX) && JSON.stringify(input).toLowerCase().includes(video.file.toLowerCase())) video.calls.add(b.id)
          noteToolUse(run, b.id, b.name, input) // files written in git-ignored places (./changes.ts)
          countCall(run, null, b.id, b.name, input)
          closeThink(run)
          const le =
            run.toolEntries.get(b.id) ??
            logAdd(run, 'tool', {
              tool: b.name.slice(0, 128),
              status: 'running'
            })
          if (le) {
            run.toolEntries.set(b.id, le)
            le.target = summary
            sendLog(run, le)
          }
          const msg = persist(roomId, 'tool', '', {
            id: b.id,
            name: b.name,
            summary,
            status: 'running'
          })
          if (msg) run.tools.set(b.id, msg)
          // 진행판: to-do tools and sub-agent starts
          if (toolUse(run.board, Date.now() - run.startedAt, null, b.id, b.name, input)) boardChanged(run)
        }
      }
      return
    }
    case 'user': {
      const content = m.message.content
      if (!Array.isArray(content)) return
      const parent = m.parent_tool_use_id ?? null
      const results = (content as Block[]).filter((b) => b.type === 'tool_result' && b.tool_use_id)
      // the tool's own output object belongs to the message: only trusted when the message holds one result
      const structured = results.length === 1 ? (m as { tool_use_result?: unknown }).tool_use_result : undefined
      let boardHit = false
      for (const b of results) {
        if (!b.tool_use_id) continue
        noteToolResult(run, b.tool_use_id, !!b.is_error)
        repeatOf(run)?.result(b.tool_use_id, !!b.is_error, b.content)
        boardHit =
          toolResult(run.board, Date.now() - run.startedAt, parent, b.tool_use_id, !!b.is_error, structured, resultText(b.content)) ||
          boardHit
      }
      if (boardHit) boardChanged(run)
      if (parent) return // a sub-agent's tool result: 진행판 only
      for (const b of content as Block[]) {
        if (b.type !== 'tool_result' || !b.tool_use_id) continue
        // 외부 도구: a fixed word, never the program's own text (it may hold values)
        const extTool = run.tools.get(b.tool_use_id)?.tool?.name ?? ''
        const result = extTool.startsWith(EXT_TOOL_PREFIX)
          ? extOutcome(resultText(b.content), !!b.is_error, extTool)
          : summarizeToolResult(b.content, !!b.is_error)
        logEnd(run, run.toolEntries.get(b.tool_use_id), b.is_error ? 'error' : 'ok', { result: result || undefined })
        const msg = run.tools.get(b.tool_use_id)
        if (!msg?.tool) continue
        try {
          const updated = rooms.updateToolMessage(msg, {
            ...msg.tool,
            status: b.is_error ? 'error' : 'ok',
            result
          })
          run.tools.set(b.tool_use_id, updated)
          send({ roomId, type: 'message', message: updated })
        } catch {
          /* room deleted */
        }
        // 방 도우미 (Codex / Antigravity run by the helper script): how that tool's run ended, for the settings sign-in
        // state. Only the script's fixed end mark counts as a lost sign-in, never the helper's answer.
        // (is_error is set by the script, not by the helper's answer; an answer never ends a failed result: the script
        // keeps the mark off the end of every other failure)
        const helper = msg.tool.name.startsWith(ROOM_TOOL_PREFIX) ? helperOfTool(msg.tool.name.slice(ROOM_TOOL_PREFIX.length)) : null
        const video = videoRuns.get(run)
        if (video && !b.is_error && video.calls.has(b.tool_use_id)) video.seen = true
        if (helper && !run.stopping) {
          const started = helperStart(null, run.helperStarts?.get(b.tool_use_id), run.cliStartedAt ?? run.startedAt, Date.now())
          reportRun(helper, started, !b.is_error, !!b.is_error && helperSaysLogin(resultText(b.content)))
        }
        // 서로 도우미: a picture Codex drew for Claude is shown here as a card (path read from the answer)
        // only Codex can draw; only pictures made during this run count (not paths of older / other conversations)
        if (!b.is_error && msg.tool.name === `${ROOM_TOOL_PREFIX}ask_codex`) {
          postHelperImages(roomId, b.content, run.startedAt)
          // Codex (this room's reviewer) already answered: 자동 교차 검토 is skipped for this run
          run.collabUsed = true
        }
      }
      return
    }
    case 'result': {
      flushDelta(run)
      run.sawResult = true
      // 대화 용량: asked while the CLI still listens (before the input is closed below)
      measureContext(run, (m as unknown as { modelUsage?: unknown }).modelUsage)
      // every message written so far has been answered: close the input once the CLI says it is idle
      run.resultSinceInput = true
      // (or, with background work, once that and the turn after it are done)
      settleInput(run)
      if (m.session_id && rooms.getRoom(roomId)?.sessionId !== m.session_id) {
        rooms.setSessionId(roomId, m.session_id)
        emitRoom(roomId)
      }
      const r = m as unknown as {
        subtype: string
        is_error?: boolean
        result?: string
        errors?: string[]
        total_cost_usd?: number
        usage?: Record<string, unknown>
      }
      const ok = r.subtype === 'success' && !r.is_error
      run.ok = ok
      const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
      // one run can have several results (messages sent mid-run that became their own turn): tokens add up,
      // total_cost_usd is the running total of the whole conversation (kept as is in the log: rooms.costDelta)
      if (r.usage) {
        run.tokensIn =
          (run.tokensIn ?? 0) +
          num(r.usage.input_tokens) +
          num(r.usage.cache_creation_input_tokens) +
          num(r.usage.cache_read_input_tokens)
        run.tokensOut = (run.tokensOut ?? 0) + num(r.usage.output_tokens)
      }
      if (typeof r.total_cost_usd === 'number') run.costUsd = Math.max(run.costUsd ?? 0, r.total_cost_usd)
      let error: string | undefined
      // a lost sign-in: the message's error field, the result's errors or the CLI's stderr (never the answer text).
      // Decided before the held text is used, so a sign-in error report is never saved as an answer.
      if (!ok && (run.loginLost || loginLost('claude', [...(r.errors ?? []), run.stderr]))) run.loginLost = true
      const held = run.loginLost ? undefined : run.heldError
      run.heldError = undefined
      // nothing was written after it and the run ended fine, or was stopped: the held text is shown as the answer it was
      if (held && (ok || run.stopping)) persist(roomId, 'assistant', held)
      if (!ok) {
        error = run.stopping
          ? '중지했어요.'
          : run.loginLost
            ? loginLostText()
            : (r.errors?.filter(Boolean).join('\n') || r.result || `오류 (${r.subtype})`).slice(0, 2000)
        if (held && !run.stopping && !run.loginLost && !error.includes(held.slice(0, 200))) error = `${held}\n${error}`.slice(0, 2000)
        persist(roomId, run.stopping ? 'system' : 'error', error)
        run.error = error
        run.failedAt = run.failedAt ?? Date.now()
      }
      // total_cost_usd is the conversation's running total: the card under the input shows this run's part
      send({
        roomId,
        type: 'result',
        ok,
        costUsd: typeof r.total_cost_usd === 'number' ? rooms.runCostNow(roomId, r.total_cost_usd, m.session_id) : undefined,
        error
      })
      if (ok && bgWaiting(run) && attended(run)) hubEvents.emit('cc:run-waiting', { roomId })
      return
    }
    default:
      return
  }
}

/**
 * One user message for the streaming input: plain text, or image blocks (base64) + one text block. Text files
 * are already folded into the text by promptText(). steer = sent during a run: folded into the running turn at
 * the next step (priority 'next') instead of waiting for the turn to end.
 */
function userMessage(text: string, att: PreparedAttachments | null, steer = false): SDKUserMessage {
  const full = promptText(text, att)
  const content = att?.images.length
    ? [
        ...att.images.map((i) => ({
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: i.mime, data: i.data.toString('base64') }
        })),
        { type: 'text' as const, text: full }
      ]
    : full
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    ...(steer ? { priority: 'next' as const } : {})
  }
}

/** 긴 명령 결과 줄이기 of a Claude room (null = off / no usable pattern) */
function trimSetup(room: CcRoom): TrimSetup | null {
  if (room.engine !== 'claude' || !room.trimOutput) return null
  try {
    const c = tokenSaverConfig()
    const patterns = compilePatterns(c.trimPatterns)
    return patterns.length ? { patterns, opts: c, n: 0 } : null
  } catch {
    return null
  }
}

async function drive(run: Run, room: CcRoom, exe: string, att: PreparedAttachments | null): Promise<void> {
  // 방 도우미: only for runs a person sent here (../codex/collabCore.ts collabPlanFor); never throws
  const helpers = await prepareHelpers(run, room).catch(() => undefined)
  // 계획 먼저 받기: nothing may change files before the plan card is answered, so helpers only read in this run
  if (helpers && run.planMode && helpers.mode === 'dev') helpers.mode = run.collab = 'review'
  run.helperTools = helpers ? roomToolNames(helpers.helpers) : null
  // 외부 도구: only for runs a person sent here, in a room whose switch is on. Servers of the person's settings that would
  // go around the gate are off for every run of such a room.
  const plan = await planExt(run, room)
  const { ext, closed, off } = plan
  // a video: Claude cannot open it, so without a helper that works right now Claude is not called at all
  const view = att?.video ? videoViewOf('claude', helpers?.helpers) : null
  const stop = plan.stop || (view && view.by !== 'helper' ? attachText('videoHelperFailed') : '')
  if (att?.video) videoRuns.set(run, { file: basename(att.video.path), calls: new Set(), seen: false })
  if (view?.by === 'helper') (run.input as InputQueue).tail(videoNote(att, 'claude', roomToolNames([view.watcher])[0]))
  const extLead = ext?.lead ?? closed ?? ''
  if (run.extGuard) run.extOff = new Set(off.filter((n) => n !== EXT_SERVER).map(claudeServerPart))
  if (run.stopping) {
    closeInput(run)
    persist(run.roomId, 'system', '중지했어요.')
    await endRun(run)
    return
  }
  if (stop) {
    closeInput(run)
    run.ok = false
    run.error = stop
    run.failedAt = Date.now()
    persist(run.roomId, 'error', stop)
    send({ roomId: run.roomId, type: 'result', ok: false, error: stop })
    await endRun(run)
    return
  }
  const options: Options = {
    cwd: room.cwd,
    pathToClaudeCodeExecutable: exe,
    includePartialMessages: true,
    // 계획 먼저 받기: plan mode until the plan card is answered; then the room's own level (askPerson)
    permissionMode: run.planMode ? 'plan' : run.permission === 'edit' ? 'acceptEdits' : 'default',
    // from a phone: nothing the person's settings allow (or their hooks answer) may skip a card, and only the app's own servers
    settingSources: run.phone ? [] : ['user', 'project', 'local'],
    ...(run.phone ? { strictMcpConfig: true } : {}),
    abortController: run.abort,
    env: childEnv(),
    canUseTool: makeCanUseTool(run),
    // 승인 규칙 (deny / ask) for every tool call, before the CLI's own permission check
    // (from a phone 긴 명령 결과 줄이기 is left out: the card has to show the very command that runs)
    hooks: { PreToolUse: [{ hooks: [makeRuleHook(run, run.phone ? null : trimSetup(room))] }] },
    // the person's own aihub-agents is never offered in an app room; a same-named aihub-room from their settings
    // neither, unless this run hands its own (then the PreToolUse hook still refuses one from a settings file)
    disallowedTools: [
      ...(run.human ? [] : NO_PERSON_DISALLOWED),
      ...(run.permission === 'read' ? WRITE_TOOLS : []),
      `mcp__${USER_SERVER}`,
      ...(helpers ? [] : [`mcp__${ROOM_SERVER}`]),
      ...(ext ? [] : [`mcp__${EXT_SERVER}`]),
      ...[...(run.extOff ?? [])].map((s) => `mcp__${s}`)
    ],
    // kept whole (up to this size) so a sign-in error is found even when many lines follow it (./runAuth.ts)
    stderr: (d: string) => {
      run.stderr = (run.stderr + d).slice(-STDERR_KEEP)
    }
  }
  const model = requestedModel(room)
  if (model) options.model = model
  // Agent SDK Options.effort (EffortLevel); the CLI downgrades silently for models without that level
  if (room.effort !== 'default' && room.effort !== 'minimal' && room.effort !== 'ultra') options.effort = room.effort
  if (room.sessionId) options.resume = room.sessionId
  // 그림 안내: this runner never set systemPrompt, which the SDK sends as an empty custom prompt, so the hint
  // alone keeps that behavior (it does not switch to the 'claude_code' preset)
  // 간결 답변 (room concise): config conciseHint after it
  // Unity 연결 AI 안내 (room unityHint): config/unity.default.json hint last
  // 승인 카드·진행 로그에 보이는 도구 설명을 한국어로: config/permission-explain.default.json toolNoteHint
  const hint = [richHint(), toolNoteHint(), room.concise ? tokenSaverConfig().conciseHint : '', unityHintFor(room), extLead].filter(Boolean).join('\n\n')
  if (hint) options.systemPrompt = hint
  // The CLI records a conversation's first system prompt and sends that one until the conversation is compacted, so in
  // a continued conversation a hint that changed since (권한을 '읽기만'으로 낮춤, 스위치를 켬) goes with the message
  if (!extLead) extLeadTold.delete(room.id)
  else if (!room.sessionId || (extLeadTold.get(room.id) !== extLead && (run.input as InputQueue).lead(extLead))) run.extLead = extLead
  // (a changed system prompt does not reach a continued conversation: before the message, once per conversation)
  const lead = run.phone ? phoneInstructions(room.cwd) : ''
  if (lead) {
    const had = room.sessionId ? phoneLeadTold.get(room.id) : undefined
    if ((had?.session !== room.sessionId || had?.text !== lead) && (run.input as InputQueue).lead(lead)) run.phoneLead = lead
  }
  if (helpers || ext) {
    options.mcpServers = {
      ...(helpers ? roomMcpServers(helpers.paths, helpers.mode, room.cwd, helpers.maxCalls, helpers.timeoutSec, helpers.helpers, run.roomId, run.runId) : {}),
      ...(ext ? { [EXT_SERVER]: claudeExtServer(ext.paths, ext.secret) } : {})
    }
  }
  try {
    assertSafeOptions(options, run.permission, ext) // inside: a refused start ends the run with its error card
    if (startRefused(run)) throw new Error('중지했어요.')
    // streaming input: the first message was pushed by startRun, messages sent during the run follow
    run.cliRan = true
    run.cliStartedAt = Date.now()
    run.q = query({ prompt: run.input as InputQueue, options })
    for await (const m of run.q) handleMessage(run, m)
  } catch (e) {
    flushDelta(run)
    if (!run.stopping && !run.loginLost && loginLost('claude', [(e as Error)?.message, run.stderr])) run.loginLost = true
    const held = run.loginLost ? undefined : run.heldError
    run.heldError = undefined
    if (run.stopping) {
      if (held) persist(run.roomId, 'assistant', held)
      if (!run.sawResult) persist(run.roomId, 'system', '중지했어요.')
    } else if (run.bgOver) {
      // ended here after its answer: background work that did not stop (endInput)
    } else if (run.sawResult && run.ok === false) {
      // the result already put this run's error card in the chat: the CLI exiting with an error right after it is
      // the same failure, not a second one
    } else {
      const tail = run.stderr.trim().split(/\r?\n/).slice(-3).join('\n')
      // a lost sign-in: the error field seen earlier, the exception or the whole stderr collected (not only its end)
      if (run.loginLost || loginLost('claude', [(e as Error)?.message, run.stderr])) run.loginLost = true
      const msg = run.loginLost
        ? loginLostText()
        : `${held ? `${held}\n` : ''}${(e as Error).message || String(e)}${tail ? `\n${tail}` : ''}`.slice(0, 2000)
      run.ok = false
      run.error = msg
      run.failedAt = run.failedAt ?? Date.now()
      persist(run.roomId, 'error', `Claude Code 실행 오류: ${msg}`)
      send({ roomId: run.roomId, type: 'result', ok: false, error: msg })
    }
    // Resume target is gone (e.g. session files deleted): start fresh next time
    if (room.sessionId && !run.gotInit && !run.stopping) {
      try {
        rooms.setSessionId(run.roomId, null)
        persist(run.roomId, 'system', '이전 대화를 이어가지 못해 다음 메시지부터 새 대화로 시작해요.')
      } catch {
        /* room deleted */
      }
    }
  } finally {
    // the run ended with no result after it: the held text is still an answer the person should see (never a
    // sign-in error report)
    if (run.heldError && !run.loginLost) persist(run.roomId, 'assistant', run.heldError)
    run.heldError = undefined
    closeInput(run)
    if (run.ctxJob) await run.ctxJob.catch(() => undefined)
    finishCompact(run)
    if (att?.video && run.ok && !run.stopping && !videoRuns.get(run)?.seen) persist(run.roomId, 'system', attachText('videoUnseen'))
    await endRun(run)
  }
}

// ---------- public API ----------

export interface StartOptions {
  /** User-confirmed one-shot review, never inherited by a later run. */
  claudeReviewOnce?: true
  /** this run only (compare send): permission / model / effort instead of the room's */
  override?: Partial<Pick<CcRoom, 'permission' | 'model' | 'modelSlug' | 'effort'>>
  /** started by a schedule (⏰ user message, approvals auto-denied) */
  scheduled?: boolean
  /** text sent to the CLI when it differs from the saved user message (expanded slash command) */
  prompt?: string
  /** 정리하기: prompt is the CLI's /compact command; no user message is saved (the result is a system line) */
  compact?: boolean
  /** sent by [반영해 줘] of a 자동 교차 검토 card: this run is never reviewed again */
  reviewFix?: boolean
  /** sent by [2시간만 유지] of 캐시 만료 전 안내 (./cacheWarn.ts): tagged message, no tools, no plan mode, quiet end */
  keepAlive?: boolean
  /** sent from a phone (./midrun.ts sendFromPhone): startRun then answers only once the AI is really started, or is not */
  phone?: { alive: () => boolean }
}

/** Why a message with a video cannot be sent from this room ('' = it can, or there is none). room = as it is now. */
export function videoRefusal(room: CcRoom, att: PreparedAttachments | null, opts: StartOptions = {}): string {
  if (!att?.video) return ''
  if (room.teamId || opts.override || opts.scheduled || opts.compact || opts.keepAlive || opts.reviewFix || opts.claudeReviewOnce) {
    return attachText('videoOtherWay')
  }
  // a room linked by 비교 보내기 gets no helpers (../codex/collabCore.ts collabPlanFor)
  if (room.engine === 'claude' && room.compareGroupId) return attachText('videoCompareRoom')
  const helpers = room.helpers?.filter((h) => h !== 'antigravity' || agyAllowed())
  return videoViewOf(room.engine, helpers).by === 'none' ? attachText('videoNoHelper') : ''
}

/** text = what the user typed (persisted as is); att = files read by attachments.prepare() */
export async function startRun(
  roomId: string,
  text: string,
  att: PreparedAttachments | null = null,
  opts: StartOptions = {}
): Promise<{ ok: boolean; error?: string; runId?: string; refused?: boolean }> {
  if (runs.has(roomId))
    return {
      ok: false,
      error: '아직 답변 중이에요. 끝나거나 중지한 뒤 보내 주세요.'
    }
  const saved = rooms.getRoom(roomId)
  if (!saved) return { ok: false, error: '방을 찾을 수 없어요.' }
  // values were validated by the caller (cc:compareSend); the permission must still be one this engine knows
  const override = { ...opts.override }
  if (override.permission && !rooms.permsOf(saved.engine).includes(override.permission)) delete override.permission
  const room: CcRoom = { ...saved, ...override }
  if (opts.claudeReviewOnce) {
    if (saved.engine !== 'codex' || saved.teamId || saved.compareGroupId || opts.override || opts.scheduled ||
        opts.compact || opts.keepAlive || opts.reviewFix || !opts.prompt)
      return { ok: false, error: '이 작업에서는 Claude 검토를 요청할 수 없어요.' }
    const block = toolStartBlock('claude')
    if (block) return { ok: false, error: block }
    room.permission = 'read'
  }
  // an effort this model does not list (catalog) is never sent: the model's own default is used instead
  const eff = supportedEffort(room, room.effort)
  room.effort = eff.effort
  const ownModel = room.model === saved.model && room.modelSlug === saved.modelSlug
  // from a phone: @path must not pull a file in (the saved message keeps the person's own words)
  const prompt = opts.phone ? spaceAt(text) : (opts.prompt ?? text)

  const codex = room.engine === 'codex'
  const agy = room.engine === 'antigravity'
  // Antigravity off: refuse before anything is saved or looked up (chat, compare, schedules, AI 회의 all land here)
  if (agy && !agyAllowed()) return { ok: false, error: AGY_OFF_MSG }
  if (isReverting(room.cwd)) return { ok: false, error: '파일을 되돌리는 중이에요. 끝난 뒤에 보내 주세요.' }
  const unityBlock = unityStartBlock(room.cwd)
  if (unityBlock) return { ok: false, error: unityBlock }
  const toolBlock = toolStartBlock(room.engine) // Claude Code / Codex being updated (./toolUpdate.ts)
  if (toolBlock) return { ok: false, error: toolBlock }
  const noVideo = videoRefusal(saved, att, opts)
  if (noVideo) return { ok: false, error: noVideo }
  if (agy && agyArgs(room, prompt, att).prompt.length > AGY_MAX_PROMPT) {
    return {
      ok: false,
      error: `Antigravity 에는 한 번에 약 ${AGY_MAX_PROMPT.toLocaleString()}자까지 보낼 수 있어요. 긴 내용은 파일로 첨부해 주세요.`
    }
  }
  const run = newRun(roomId, room.engine, room.permission, !!opts.scheduled)
  run.cwd = room.cwd
  run.setup = setupOf(saved)
  run.startedAs = room
  run.grants = grantsOf(room)
  if (opts.claudeReviewOnce) run.claudeReviewOnce = true
  // [반영해 줘] of 자동 교차 검토: the app wrote this message, so no 도우미 (../codex/collabCore.ts collabPlanFor)
  if (opts.reviewFix) run.appMade = true
  if (opts.phone) run.phone = { alive: opts.phone.alive }
  // a person sent this in the room's own chat (cc:send, 이어서 하기): cards can be answered there. A schedule, a
  // compare send (its result window shows no cards) and an AI 회의 participant (opts.override) have nobody.
  run.human = !opts.scheduled && !opts.override && !saved.teamId
  run.planMode =
    run.human && !opts.compact && !opts.keepAlive && room.engine === 'claude' && !!saved.planFirst && run.permission !== 'read'
  // set before 'cc:run-start' so ./cacheWarn.ts can tell its own keep-alive run from a run the user started
  if (opts.keepAlive) run.keepAlive = true
  runs.set(roomId, run) // reserve synchronously so a double send is rejected
  extBegin(run, saved)
  // 잔여량 안내: goes to the CLI only, never into the saved message or the 끊긴 작업 mark
  const note = quotaNoteFor({
    engine: room.engine,
    on: !!room.quotaNote || !!room.helpers?.length,
    human: run.human,
    appMade: !!(opts.compact || opts.keepAlive || opts.reviewFix || opts.claudeReviewOnce),
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId,
    prompt
  })
  if (codex) run.quotaNote = note
  if (!codex && !agy) {
    // Claude: streaming input from the start, so messages sent during the run can be pushed (steer)
    const input = new InputQueue()
    input.push(userMessage(withLead(prompt, note), att))
    run.input = input
  }

  const agyExe = agy ? await agySpawn() : null
  const exe = agy ? agyExe?.command ?? null : codex ? await codexExePath() : await exePath()
  // a run of this room that was cut off by the app closing: its end snapshot and log are written first, so this
  // run's messages and file changes come after them (right after app start only; no-op otherwise)
  await settleInterrupted(roomId)
  let folderOk = false
  try {
    folderOk = statSync(room.cwd).isDirectory()
  } catch {
    /* missing */
  }
  if (!exe || !folderOk || run.stopping) {
    runs.delete(roomId)
    if (run.stopping) return { ok: false, error: '중지했어요.' }
    return {
      ok: false,
      error: !exe
        ? agy
          ? 'Antigravity(agy)를 찾지 못했어요.'
          : codex
            ? 'Codex(codex.exe)를 찾지 못했어요.'
            : 'Claude Code(claude.exe)를 찾지 못했어요.'
        : `작업 폴더가 없어요: ${room.cwd} (⚙ 에서 다시 골라 주세요)`
    }
  }

  // the login may have ended while all that was looked up: then nothing is left behind in the room
  if (opts.phone && !opts.phone.alive()) {
    runs.delete(roomId)
    return { ok: false, refused: true }
  }

  // nothing refuses the message any more: from here on the AI may open its video
  if (att?.video) {
    att = sendVideo(roomId, att)
    if (!att) {
      runs.delete(roomId)
      return { ok: false, error: attachText('videoGone') }
    }
  }

  // DEV TEST ONLY (./devFake.ts): never on in the installed app; "#한도" … typed by a person in a Claude / Codex room
  const fake = !agy && run.human && !opts.phone && !opts.compact && !opts.keepAlive && !opts.prompt && !att ? devFakeKind(text, codex) : null
  // Antigravity and AI 회의 participants (their chat is not on the screen) are not counted
  if (!agy && !saved.teamId) startRepeat(run, repeatFailCount(), (agent, n) => tellRepeat(run, agent, n))
  if (opts.compact) run.compacting = true
  else {
    const um = persist(roomId, 'user', text, undefined, att?.infos, {
      ...(opts.scheduled ? { scheduled: true } : {}),
      ...(opts.reviewFix ? { reviewFix: true } : {}),
      ...(opts.keepAlive ? { keepAlive: true } : {})
    })
    if (um) run.userMsgId = um.id
    if (opts.phone) persist(roomId, 'system', phoneSentLine(room.engine))
    // 작업실 "맡긴 일": only what a person asked for (a schedule's own words count; the app's own messages do not)
    if (!opts.keepAlive && !opts.reviewFix) run.asked = runAsk(text, att?.infos)
  }
  rooms.touchRoom(roomId)
  run.startedAt = Date.now()
  send({
    roomId,
    type: 'run-start',
    runId: run.runId,
    startedAt: run.startedAt
  })
  run.effort = room.effort === 'default' ? undefined : room.effort
  run.model = requestedModel(room)
  run.trackModel = ownModel
  logAdd(run, 'start', { status: 'running', target: startTarget(run, run.model, settingLabel(room, ownModel ? room.lastModel : '')) })
  // 끊긴 작업: marked from here until the run ends by itself (cc_run_marks). A run the user started closes the room's
  // older notice; a scheduled run leaves it for the user to see.
  if (!opts.compact && !run.claudeReviewOnce) beginMark(run, prompt, !!att)
  if (!opts.scheduled && !run.claudeReviewOnce) clearInterrupted(roomId)
  if (eff.dropped) persist(roomId, 'system', `이 모델은 추론 강도 '${eff.dropped}' 을(를) 지원하지 않아서, 이번에는 모델의 기본 강도로 실행해요.`)
  hubEvents.emit('cc:run-start', { roomId, roomName: room.name, engine: room.engine })
  emitRoom(roomId)
  const went = opts.phone ? new Promise<void>((resolve) => (run.phone!.onWent = resolve)) : null
  const over = (async () => {
    // changed-files tracking: snapshot the work folder before the CLI can touch it (every engine)
    // A one-time review has no editing phase. Leave undo history and project files untouched.
    if (!run.claudeReviewOnce) await beginChanges(run, room.cwd)
    if (run.stopping) {
      persist(roomId, 'system', '중지했어요.')
      await endRun(run)
    } else if (fake) await driveFake(run, fake, (m) => handleMessage(run, m), (ev) => handleCodexEvent(run, ev))
    else if (agy && agyExe) await driveAgy(run, room, agyExe, prompt, att)
    else if (codex) await driveCodex(run, room, exe, prompt, att)
    else await drive(run, room, exe, att)
  })()
    .catch(() => {
      /* drivers end the run in their own finally */
    })
    .finally(() => dropRepeat(run))
  if (went) {
    await Promise.race([went, over])
    if (!run.phone?.went) return { ok: false, runId: run.runId, ...(run.phone?.refused ? { refused: true } : {}) }
  }
  return { ok: true, runId: run.runId }
}

/**
 * 정리하기 (cc:compact): run the CLI's own compaction in the room's session by sending its `/compact` slash command
 * as the prompt (the Agent SDK passes slash commands through like the terminal does). note = what must be kept,
 * already checked by the caller (one line, length). Progress shows as the 'compact' log step; the outcome as a
 * system line (handleMessage: compact_boundary).
 */
export async function compactRoom(roomId: string, note: string): Promise<{ ok: boolean; error?: string }> {
  const room = rooms.getRoom(roomId)
  if (!room) return { ok: false, error: '방을 찾을 수 없어요.' }
  if (!CC_COMPACT_ENGINES.includes(room.engine)) {
    return { ok: false, error: '이 AI 는 대화 정리 기능이 없어요. "요약해서 새 방으로 이어가기"를 써 주세요.' }
  }
  if (!room.sessionId) return { ok: false, error: '아직 정리할 대화가 없어요.' }
  const r = await startRun(roomId, '', null, { compact: true, prompt: note ? `/compact ${note}` : '/compact' })
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}

export async function stopRun(roomId: string): Promise<void> {
  const run = runs.get(roomId)
  if (!run || run.stopping) return
  run.stopping = true
  writeLive() // a stopping run may call no helper any more (the room servers re-read this file)
  denyAllPending(run)
  const killLater = setTimeout(() => run.abort.abort(), STOP_GRACE_MS)
  try {
    if (run.q) {
      const receipt = await run.q.interrupt()
      // messages sent mid-run that were not folded in yet would still run after the interrupt: end the CLI
      if (receipt?.still_queued?.length) run.abort.abort()
    } else run.abort.abort()
  } catch {
    run.abort.abort()
  }
  // after the interrupt, not before: a CLI that waits for background work only hears it while its input is open, and
  // stops that work when the input closes (steerRun refuses messages from run.stopping on)
  closeInput(run)
  // drive() clears the run when the stream ends; the timer is a fallback
  if (!runs.has(roomId)) clearTimeout(killLater)
}

bindExtRunner({
  stop: stopRun,
  // a run that started before the room used the gate: from here on its servers are looked at like a guarded run's
  scan: async (run, off, sure, is) => {
    run.extOff = new Set([...(run.extOff ?? []), ...off.map(claudeServerPart)])
    if (!sure) run.extUnverified = true
    refuseDirectCards(run)
    const hit = await scanServers(run, is)
    refuseDirectCards(run)
    return hit || off.length > 0
  },
  refuse: refuseDirectCards
})

/** cards refused by the 외부 도구 gate, not by the person */
const gateRefused = new WeakSet<CcPermissionRequest>()
function refuseByGate(run: Run, requestId: string): void {
  const p = run.pending.get(requestId)
  if (p) gateRefused.add(p.request)
  resolvePending(run, requestId, 'deny', extDirectDeny(run))
}

/** The room was blocked or switched on: ordinary cards that would go around the gate are refused at once. */
function refuseDirectCards(run: Run): void {
  for (const [id, p] of [...run.pending]) if (p.direct?.()) refuseByGate(run, id)
}

/** Immediate stop (room delete / app quit). */
export function killRun(roomId: string): void {
  const run = runs.get(roomId)
  if (!run) return
  run.stopping = true
  writeLive()
  denyAllPending(run)
  run.abort.abort()
}

export function killAllRuns(): void {
  for (const id of [...runs.keys()]) killRun(id)
}

export type SteerResult =
  | { ok: true; how: 'steered' | 'denied' }
  /** closed = this run takes no more input (other engine / finishing): wait for it instead */
  | { ok: false; closed?: boolean; error?: string }

/**
 * Message sent while a Claude run is in progress: saved at this point of the conversation and pushed into the
 * running CLI. Open approval cards are refused with the text as the reason. The message is always pushed as real
 * user input too: a refusal reason alone arrives inside a tool result, which models may (rightly) distrust as text
 * from a tool; the CLI shows the pushed message as "the user sent a new message while you were working".
 */
export function steerRun(roomId: string, text: string, att: PreparedAttachments | null): SteerResult {
  const run = runs.get(roomId)
  // a video is never pushed into a running CLI (./midrun.ts): it waits for a run of its own
  if (!run || !run.input || run.input.closed || att?.video) return { ok: false, closed: true }
  if (run.stopping) return { ok: false, error: '중지하는 중이에요. 끝난 뒤에 보내 주세요.' }
  // (a card a phone has just answered is not refused any more)
  const open = [...run.pending.entries()].filter(([, p]) => p.taken !== 'phone')
  const deny = open.length > 0
  const room = rooms.getRoom(roomId)
  const note = room
    ? quotaNoteFor({
        engine: room.engine,
        on: !!room.quotaNote || !!room.helpers?.length,
        human: true,
        appMade: false,
        teamRoom: !!room.teamId,
        compareRoom: !!room.compareGroupId,
        prompt: text
      })
    : ''
  if (!run.input.push(userMessage(withLead(text, note), att, true))) return { ok: false, closed: true }
  // what was streamed so far stays above the new message (the rest of that block is saved below it)
  flushDelta(run)
  if (run.live.trim()) {
    persist(roomId, 'assistant', run.live)
    run.livePrefix += run.live
  }
  run.live = ''
  persist(roomId, 'user', text, undefined, att?.infos, { midRun: deny ? 'deny' : 'steer' })
  run.askedMore = runAsk(text, att?.infos) // 작업실: "추가로 보낸 말" (the card's 맡긴 일 stays what started the run)
  rooms.touchRoom(roomId)
  turnStarted(run)
  repeatOf(run)?.reset()
  run.bgSince = undefined // the person is here: the wait is counted anew from the next answer
  if (deny) {
    for (const [id, p] of open) resolvePending(run, id, 'deny', text ? denyWithMessage(text, p.kind) : DENY_WITH_ATTACHMENTS)
  }
  const le = logAdd(run, 'input', { target: text.replace(/\s+/g, ' ').slice(0, 80), status: 'running' })
  logEnd(run, le, 'ok', { result: deny ? '승인 요청 거절 + 메시지 전달' : '작업 중 전달' })
  return { ok: true, how: deny ? 'denied' : 'steered' }
}

/** A message typed on the PC during a run from a phone waits for its end (bgTakes). Open cards are refused like by steerRun, or
 *  the message would wait for its own answer. */
export function refuseForNext(roomId: string): void {
  const run = runs.get(roomId)
  for (const [id, p] of [...(run?.pending ?? [])]) if (run && p.taken !== 'phone') resolvePending(run, id, 'deny', DENY_FOR_NEXT)
}

/**
 * viaCard = the answer comes from the card in the room's chat (cc:answerPermission). Everything else (Windows
 * notification, mini window, taskbar buttons: src/main/activity) may only answer tool cards: a question or a plan
 * is never answered from outside the room.
 */
export function answerPermission(roomId: string, requestId: string, decision: CcDecision, viaCard = false): void {
  const run = runs.get(roomId)
  const p = run?.pending.get(requestId)
  if (!run || !p || p.taken === 'phone') return
  const kind = p.kind ?? 'tool'
  // 외부 도구: answered on the card in the room only, with exactly yes or no for this one call
  if (kind === 'external') {
    if (viaCard === true && (decision === 'allow' || decision === 'deny')) resolvePending(run, requestId, decision)
    return
  }
  if (kind !== 'tool') {
    if (!viaCard || decision === 'allowAlways') return
    // a question needs its answers (answerQuestion); 'deny' = 답하지 않고 넘기기
    if (kind === 'question' && decision === 'allow') return
    resolvePending(run, requestId, decision)
    return
  }
  // the room may use the gate since this card came up
  if (decision !== 'deny' && p.direct) {
    if (p.direct()) return refuseByGate(run, requestId)
    if (run.extOff && !run.extScanned && isOtherServer(p.request.toolName)) {
      // which servers go around it is being asked right now (4 seconds at most): then this answer counts
      p.taken = 'pc'
      void scanServers(run).then(() => answerPermission(roomId, requestId, decision, viaCard))
      return
    }
  }
  // a helper call is asked every time: "계속 허용" counts as this once only
  if (p.request.toolName.startsWith(ROOM_TOOL_PREFIX) && decision === 'allowAlways') decision = 'allow'
  if (decision === 'allowAlways') {
    rooms.addAllowedTool(roomId, p.request.toolName)
    emitRoom(roomId)
  }
  resolvePending(run, requestId, decision)
}

/** cc:answerQuestion: the user's answers of a question card (checked against what was asked). */
export function answerQuestion(roomId: string, requestId: string, answers: unknown): { ok: boolean; error?: string } {
  const run = runs.get(roomId)
  const p = run?.pending.get(requestId)
  const card = askCards.get(requestId)
  if (!run || !p || p.kind !== 'question' || !card || p.taken === 'phone') return { ok: false, error: '이미 답했거나 끝난 질문이에요.' }
  const checked = checkAnswers(card, answers)
  if (typeof checked === 'string') return { ok: false, error: checked }
  resolvePending(run, requestId, 'allow', undefined, checked)
  return { ok: true }
}

export type PhoneAnswered = { ok: true } | { ok: false; why: 'gone' | 'blocked' | 'bad' | 'login'; text?: string }

/**
 * A card answered from a phone (./phoneRooms.ts): only the very card of the very run it looked at, only yes or no for this one
 * call, and only the first answer. mayNot = why it may not be allowed right now ('' = it may); asked again after every wait. alive = the login still
 * holds; asked last, right before anything is answered.
 */
export async function answerFromPhone(
  a: { roomId: string; runId: string; requestId: string; kind: CcCardKind; decision: 'allow' | 'deny'; answers?: unknown },
  mayNot: () => string,
  alive: () => boolean
): Promise<PhoneAnswered> {
  const run = runs.get(a.roomId)
  const p = run?.pending.get(a.requestId)
  const open = (): boolean => !!run && !!p && runs.get(a.roomId) === run && run.pending.get(a.requestId) === p && !run.stopping
  if (!run || !p || run.runId !== a.runId || (p.kind ?? 'tool') !== a.kind || p.taken || !open()) return { ok: false, why: 'gone' }
  if (a.decision === 'deny') {
    if (!alive()) return { ok: false, why: 'login' }
    p.byPhone = true
    resolvePending(run, a.requestId, 'deny')
    return { ok: true }
  }
  const no = mayNot()
  if (no || a.kind === 'external') return { ok: false, why: 'blocked', text: no }
  let answers: Record<string, string> | undefined
  if (a.kind === 'question') {
    const card = askCards.get(a.requestId)
    if (!card) return { ok: false, why: 'gone' }
    const checked = checkAnswers(card, a.answers)
    if (typeof checked === 'string') return { ok: false, why: 'bad', text: checked }
    answers = checked
  }
  p.taken = 'phone' // before anything is waited for: a second answer finds the card gone
  if (p.direct && !p.direct() && run.extOff && !run.extScanned && isOtherServer(p.request.toolName)) {
    await scanServers(run)
    if (!open()) return { ok: false, why: 'gone' }
    const now = mayNot()
    if (now) {
      p.taken = undefined
      return { ok: false, why: 'blocked', text: now }
    }
  }
  if (!alive()) {
    p.taken = undefined
    return { ok: false, why: 'login' }
  }
  if (p.direct?.()) {
    refuseByGate(run, a.requestId)
    return { ok: false, why: 'blocked' }
  }
  resolvePending(run, a.requestId, 'allow', undefined, answers)
  return { ok: true }
}

export function snapshot(roomId: string): Omit<CcRoomSnapshot, 'queue' | 'queueHold'> {
  const run = runs.get(roomId)
  return {
    messages: rooms.listMessages(roomId),
    pending: run ? [...run.pending.values()].map((p) => p.request) : [],
    running: !!run,
    live: run ? run.live + run.deltaBuf : '',
    runId: run?.runId,
    runStartedAt: run?.startedAt,
    log: run ? run.log.map((e) => ({ ...e })) : [],
    board: run && !boardEmpty(run.board) ? publicBoard(run.board, run.runId) : null
  }
}

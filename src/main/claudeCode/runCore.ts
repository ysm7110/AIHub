// [cc] Engine-neutral run state shared by the Claude Code runner (./runner.ts) and the Codex runner
// (../codex/runner.ts): one run per room, renderer events, persistence, progress log, streamed text.
import { randomUUID } from 'node:crypto'
import type { PermissionResult, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
  CcCardKind,
  CcDecision,
  CcEngine,
  CcEvent,
  CcLogEntry,
  CcLogKind,
  CcMessage,
  CcPermission,
  CcPermissionRequest,
  CcRoom,
  CcRunChanges,
  CcRunLog
} from '../../shared/ipc'
import { hubEvents } from '../events'
import type { DirectServers } from '../extTools/gateCore'
import type { ExtServerId } from '../../shared/ipc'
import type { ExtOfRun } from '../extTools/host'
import { boardEmpty, boardSummary, finishBoard, newBoard, publicBoard, type BoardState } from './board'
import type { BgTask } from './bgWaitCore'
import { PHONE_NOT_SENT, type CardFacts } from './phoneRoomsCore'
import { endChanges } from './changes'
import { getMainWindow } from '../windows/mainWindow'
import { idLabel, modelErrorHint } from './models'
import * as rooms from './rooms'
import { reportRun } from './runAuth'
import { beatMark, endMark } from './runMarks'

const DELTA_FLUSH_MS = 50
/** 진행판 changes are sent together at most this often */
const BOARD_FLUSH_MS = 250
/** 'cc:run-activity' (움직임 신호) is emitted at most this often per room */
const ACTIVITY_MIN_MS = 15_000
/** progress log cap per run (a runaway loop must not flood the UI/DB) */
const MAX_LOG = 300

export interface Pending {
  request: CcPermissionRequest
  resolve: (r: PermissionResult) => void
  /** question / plan cards (absent = a tool card) */
  kind?: CcCardKind
  /** question / plan cards: the whole allow answer for the CLI (a question's answers; a plan's mode to go on in) */
  onAllow?: (answers?: Record<string, string>) => PermissionResult
  /** tool cards: would this very call go around the 외부 도구 gate if it were allowed now? (./runner.ts) */
  direct?: () => boolean
  /** 폰에서 방 쓰기: does the card show everything it asks about? Worked out from the call itself, only when a phone looks */
  facts?: () => CardFacts
  /** an answer is on its way (what it needs is being looked up). 'pc': one from a phone comes too late. 'phone': the PC's does */
  taken?: 'pc' | 'phone'
  /** the answer came from a phone: a question that was not answered is not decided by the AI */
  byPhone?: boolean
  /** a command of an outside program that is asked every time (외부 도구): a phone may only refuse it */
  outside?: boolean
}

export interface PhoneRun {
  /** does the login that sent it still hold? Asked right before the AI is really started */
  alive: () => boolean
  /** the AI was started (or is about to be, in the same moment) */
  went?: boolean
  /** it was not: the login was gone */
  refused?: boolean
  /** tells ./runner.ts startRun that went is set */
  onWent?: () => void
}

export interface Run {
  roomId: string
  engine: CcEngine
  /** permission level used by this run (the room's, or a compare send's override) */
  permission: CcPermission
  /** folder this run works in (the room's folder may be changed while it runs) */
  cwd?: string
  /** started by a schedule: nobody can answer approval cards, so they are denied automatically */
  scheduled: boolean
  /** a person started this run in the room's own chat and can answer its cards there (not a schedule, not a compare
   *  send, not an AI 회의 participant): only then may Claude ask questions (질문 카드) or wait with a plan (계획 카드) */
  human: boolean
  /** Explicit Claude review, followed by a single read-only Codex turn. */
  claudeReviewOnce?: boolean
  /** the message was written by the app ([반영해 줘] of 자동 교차 검토 …), not typed by a person: no 도우미 */
  appMade?: boolean
  /** sent from a phone (./phoneRooms.ts): without the person's Claude settings, every step that is not plain reading is asked */
  phone?: PhoneRun
  /** the room as this run was started with it (a compare send's overrides in it) */
  startedAs?: CcRoom
  /** … and what it lets the AI do and where, in one text (./runner.ts grantsOf): another one now = changed since */
  grants?: string
  /** Claude, phone: the CLAUDE.md text put before this run's message, not yet seen by the model */
  phoneLead?: string
  /** 방 도우미 apply to this run (../codex/collabCore.ts, ./roomHelpers.ts) in this mode. Codex: their tools are
   *  pre-approved; Claude: every call still gets the approval card. */
  collab?: 'review' | 'dev'
  /** the helpers of this run (absent = none) */
  helpers?: ('claude' | 'codex' | 'antigravity')[]
  /** calls this run may make (collabMaxCalls when it started): in rooms.live.json for the Antigravity side */
  collabMax?: number
  /** Claude: full tool names of this run's helpers (mcp__aihub-room__ask_codex …); null / absent = none */
  helperTools?: string[] | null
  /** 외부 도구 (../extTools): full tool names of this run (mcp__aihub-tools__editor_status …); absent = none */
  extTools?: string[]
  /** the room used the gate for a program with direct ways when this run started (../extTools/index.ts planExt) */
  extGuard?: boolean
  /** … for these it did not: their direct servers this run started with, needed when the room is blocked later */
  extStart?: Partial<Record<ExtServerId, DirectServers>>
  /** the lowest permission the room had since this run was made: external tools never get more than that */
  extPermission: CcPermission
  /** … and the lowest its other 외부 도구 settings allowed since then, starting with what the room may do then (../extTools/index.ts extBegin, ../extTools/index.ts takeBack): raising, unblocking or
   *  [다시 쓰기] counts from the next message. For each program on its own; absent = nothing */
  extOf: ExtOfRun
  /** … it is decided which tools this run got, if any */
  extPlanned?: boolean
  /** direct ways to a program that were closed for this run: they stay closed until it ends (../extTools/index.ts holdDirect).
   *  shut = also an unclear `unity` command is refused, not only asked */
  extHeld?: Partial<Record<ExtServerId, 'guarded' | 'shut'>>
  /** Claude: servers of the person's settings that would go around the gate, off for this run (tool-name parts) */
  extOff?: Set<string>
  /** Claude: every server the CLI says it has, asked once (those a plugin brings are not in the settings files); null = it did not say */
  extScan?: Promise<{ name: string; config?: unknown }[] | null>
  /** … that question is answered (or given up) */
  extScanned?: boolean
  /** … and the CLI did not say: no tool of any registered server runs in this run */
  extUnverified?: boolean
  /** Codex: AI Hub 잔여량 안내 for this message (../usage/quotaNoteCore.ts), '' / absent = none. Never stored. */
  quotaNote?: string
  /** the room's reviewer already answered as a helper in this run (Codex room: ask_claude, Claude room: ask_codex):
   *  자동 교차 검토 is skipped */
  collabUsed?: boolean
  /** Claude: the run is in the CLI's plan mode until its plan card is answered with 이대로 진행 */
  planMode?: boolean
  /** scheduled runs: approval requests denied automatically */
  autoDenied: number
  abort: AbortController
  /** Claude only: the SDK query (graceful interrupt) */
  q: Query | null
  /** Claude only: streaming input of the query (first prompt + messages sent during the run). Closed when the
   *  CLI is idle after a result, on stop and at the end; a closed input takes no more messages. */
  input: { push: (m: SDKUserMessage) => boolean; close: () => void; readonly closed: boolean } | null
  /** Claude only: last session_state_changed state ('idle' | 'running' | 'requires_action'; undefined = none yet) */
  sessionState?: string
  /** Claude only: a result arrived after the last message written to the input */
  resultSinceInput: boolean
  inputCloseTimer?: NodeJS.Timeout
  // ---- 뒤에서 도는 작업 (./bgWaitCore.ts, ./runner.ts settleInput) ----
  /** Claude only: background tasks alive right now, as last listed by the CLI */
  bgTasks: Map<string, BgTask>
  /** tasks that took too long: being stopped, not waited for any more */
  bgGaveUp: Set<string>
  /** the run went on after an answer because of background work (./runner.ts bgTakes) */
  bgStayed?: boolean
  /** one of them ended and no new turn has started since */
  bgEnded?: boolean
  /** the waiting is counted from here: the first answer (after the person's last message) */
  bgSince?: number
  bgTimer?: NodeJS.Timeout
  /** the CLI was told to leave after tasks were given up: ending it by force is no error */
  bgOver?: boolean
  /** 외부 도구 hint sent with this run, not yet seen by the model */
  extLead?: string
  /** the room's settings this run was started with (./runner.ts setupOf) */
  setup?: string
  /** streamed text of the current block already saved before a message sent during the run (cut from the block's
   *  final text so it is not saved twice) */
  livePrefix: string
  /** permission cards (Claude; Codex rooms only have 외부 도구 cards, kind 'external') */
  pending: Map<string, Pending>
  /** streamed assistant text not yet persisted */
  live: string
  /** Codex: reply texts of this run (picture files it links are shown as cards, ../codex/genImages.ts) */
  replies?: string[]
  deltaBuf: string
  deltaTimer?: NodeJS.Timeout
  tools: Map<string, CcMessage>
  stopping: boolean
  /** session (Claude) / thread (Codex) confirmed by the CLI */
  gotInit: boolean
  stderr: string
  sawResult: boolean
  /** when this run's error was put in the chat (the run itself may end a few seconds later) */
  failedAt?: number
  /** text of an answer the CLI wrote itself to report an API error: shown once, on the error card (not as an answer too) */
  heldError?: string
  /** last result was a success (for the activity area) */
  ok?: boolean
  // ---- 로그인 상태 (./runAuth.ts, ../cliSetup/authCore.ts) ----
  /** the driver really started the room's CLI (not a dev fake, not stopped before it): only then does endRun report
   *  how this run of that CLI ended ('cli:run-outcome') */
  cliRan?: boolean
  /** ms right before the room's CLI was really started (not when the run began: a run may wait for a review, a
   *  snapshot or a helper setup first). The sign-in state counts only the newest-started tool run. */
  cliStartedAt?: number
  /** 방 도우미 calls: tool_use / item id -> ms when the call was let through (its tool starts right after) */
  helperStarts?: Map<string, number>
  /** Codex: every error message Codex itself sent in this run (events + the end exception), judged once at the end */
  toolErrors?: string[]
  /** the CLI itself said the sign-in is lost (its error field / error output, never the answer text) */
  loginLost?: boolean
  // ---- progress log (진행 로그) ----
  runId: string
  startedAt: number
  log: CcLogEntry[]
  /** Claude: stream content_block index -> think/write entry of the current API message */
  blocks: Map<number, CcLogEntry>
  /** tool_use id (Claude) / item id (Codex) -> log entry */
  toolEntries: Map<string, CcLogEntry>
  permEntries: Map<string, CcLogEntry>
  thinkOpen: CcLogEntry | null
  compactOpen: CcLogEntry | null
  model?: string
  /** the run uses the room's own model setting (not a compare override): the model id the CLI reports is kept as
   *  the room's lastModel */
  trackModel?: boolean
  /** reasoning effort sent to the CLI (undefined = CLI default) */
  effort?: string
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  error?: string
  // ---- changed files (./changes.ts) ----
  /** git snapshot taken at run start (absent = folder too large / git missing / failed: see changes).
   *  gitDir = private snapshot folder of a work folder that is not a git repository */
  snap?: { top: string; start: string; gitDir?: string }
  /** result saved with the log */
  changes?: CcRunChanges
  // ---- 대화 용량 (context meter) ----
  /** tokens in the conversation as last seen in this run / the model's limit when the CLI told it */
  ctxUsed?: number
  ctxWindow?: number
  /** usedTokens last saved + emitted (small changes during a run are not re-sent) */
  ctxSent?: number
  /** Claude: getContextUsage() calls in flight (the driver waits for them before the run ends) */
  ctxJob?: Promise<void>
  /** a compaction happened; its system line is written once the size after it is known */
  compactNote?: { trigger: 'manual' | 'auto'; pre: number; post?: number }
  /** started by 정리하기 (cc:compact): no user message, the prompt is the CLI's /compact command */
  compacting?: boolean
  // ---- 진행판 (./board.ts) ----
  board: BoardState
  boardTimer?: NodeJS.Timeout
  // ---- 움직임 신호 + 끊긴 작업 표시 (./runMarks.ts) ----
  /** when 'cc:run-activity' was last emitted for this run */
  activityAt?: number
  /** cc_run_marks row of this run (see MarkedRun) */
  marked?: boolean
  markAt?: number
  markInit?: boolean
  markPrompt?: string
  markAtt?: boolean
  markDirty?: boolean
  // ---- 자동 교차 검토 (./review.ts) ----
  /** id of the user message that started this run (absent = 정리하기 / none saved) */
  userMsgId?: number
  // ---- 캐시 만료 전 안내 (./cacheWarn.ts) ----
  /** a keep-alive message the app sent by itself: its end shows no "답변 완료" notice */
  keepAlive?: boolean
  /** Claude: when the latest model call of this run started (its stream's message_start). The prompt cache was last
   *  used then, so its hour counts from here, not from the end of a long answer. */
  lastCallAt?: number
  // ---- 작업실 카드의 "맡긴 일" (./workroom.ts) ----
  /** what the person said to start this run (absent = the app sent it by itself: 정리하기, 캐시 유지, 검토 뒤 자동
   *  수정). Memory only: read by ./workroom.ts for the card's first line, never saved, logged or sent in an event. */
  asked?: RunAsk
  /** the newest message the person sent while this run was going on (same rules as `asked`) */
  askedMore?: RunAsk
}

/** the start of a message a person sent + how many files came with it (see Run.asked) */
export interface RunAsk {
  text: string
  images: number
  files: number
}
const RUN_ASK_MAX = 4000
export function runAsk(text: string, infos: readonly { kind: string }[] = []): RunAsk {
  const images = infos.filter((a) => a.kind === 'image').length
  // a message made by [새 방으로 이어가기] (./handoff.ts): what the person asks for is under its last heading, not
  // the app's opening line (when nothing was written there, the opening line stays)
  let said = text
  if (text.startsWith('[이어받은 맥락]')) {
    const at = text.lastIndexOf('## 이어서 할 일')
    const own = at >= 0 ? text.slice(at + '## 이어서 할 일'.length) : ''
    if (/[\p{L}\p{N}]/u.test(own)) said = own
  }
  return { text: said.trimStart().slice(0, RUN_ASK_MAX), images, files: infos.length - images }
}

/** Called when a run was put into `runs` or taken out (also one that never got to start its CLI). */
const runsChanged: ((run: Run) => void)[] = []
export function onRunsChanged(fn: (run: Run) => void): void {
  if (!runsChanged.includes(fn)) runsChanged.push(fn)
}
const tellRuns = (run: Run): void => {
  for (const fn of runsChanged) {
    try {
      fn(run)
    } catch {
      /* only the screen: never touches the run */
    }
  }
}
class RunMap extends Map<string, Run> {
  override set(roomId: string, run: Run): this {
    super.set(roomId, run)
    tellRuns(run)
    return this
  }
  override delete(roomId: string): boolean {
    const run = this.get(roomId)
    const gone = super.delete(roomId)
    if (run) tellRuns(run)
    return gone
  }
}
export const runs: Map<string, Run> = new RunMap()

/** Called once a run has fully ended (log saved, room idle), in the order added. Added by ./review.ts (자동 교차
 *  검토) and ./unityCheck.ts (Unity 작업 후 자동 확인). */
const afterRuns: ((run: Run) => void)[] = []
export function setAfterRun(fn: (run: Run) => void): void {
  if (!afterRuns.includes(fn)) afterRuns.push(fn)
}
rooms.setRunningProbe((id) => runs.has(id))

/** to-do texts by id that a room's earlier runs saw (the CLI's task list outlives one run; memory only) */
const knownTodos = new Map<string, Map<string, string>>()

export function newRun(roomId: string, engine: CcEngine, permission: CcPermission = 'ask', scheduled = false): Run {
  return {
    roomId,
    engine,
    permission,
    extPermission: permission,
    extOf: {}, // until ../extTools/index.ts extBegin says what the room may do
    scheduled,
    human: false,
    autoDenied: 0,
    abort: new AbortController(),
    q: null,
    input: null,
    resultSinceInput: false,
    bgTasks: new Map(),
    bgGaveUp: new Set(),
    livePrefix: '',
    pending: new Map(),
    live: '',
    deltaBuf: '',
    tools: new Map(),
    stopping: false,
    gotInit: false,
    stderr: '',
    sawResult: false,
    runId: randomUUID(),
    startedAt: Date.now(),
    log: [],
    blocks: new Map(),
    toolEntries: new Map(),
    permEntries: new Map(),
    thinkOpen: null,
    compactOpen: null,
    board: newBoard(knownTodos.get(roomId))
  }
}

// ---------- 움직임 신호 (D) + 진행판 (B) ----------

/**
 * The run showed a sign of life (a new / updated step, answer text, a sub-agent step). Tells the other areas with
 * 'cc:run-activity' at most once per ACTIVITY_MIN_MS per room (every engine's runner ends up here through logAdd /
 * logEnd / pushDelta), and refreshes the run's 끊긴 작업 mark. Never throws.
 */
export function touch(run: Run): void {
  if (runs.get(run.roomId) !== run) return
  const now = Date.now()
  if (now - (run.activityAt ?? 0) >= ACTIVITY_MIN_MS) {
    run.activityAt = now
    try {
      hubEvents.emit('cc:run-activity', { roomId: run.roomId, at: now })
    } catch {
      /* a listener's problem must not break the run */
    }
  }
  beatMark(run, now)
}

/** The run's 진행판 changed: a sign of life, and the whole board goes to the renderer shortly. */
export function boardChanged(run: Run): void {
  touch(run)
  if (run.boardTimer) return
  run.boardTimer = setTimeout(() => {
    run.boardTimer = undefined
    if (runs.get(run.roomId) === run) send({ roomId: run.roomId, type: 'board', board: publicBoard(run.board, run.runId) })
  }, BOARD_FLUSH_MS)
}

/** Model id the room asks the CLI for (undefined = CLI default). */
export function requestedModel(room: CcRoom): string | undefined {
  if (room.engine === 'claude') return room.model === 'custom' ? room.modelSlug || undefined : room.model === 'default' ? undefined : room.model
  return room.modelSlug || undefined
}

/** Start step target: "Haiku 4.5 (claude-haiku-4-5-20251001) · 추론 high". model = the id the CLI reported (or the
 *  one asked for); label = ready-made wording used before the CLI answered (the room's setting). */
export function startTarget(run: Run, model: string | undefined, label?: string): string {
  const name = label ?? (model ? idLabel(run.engine, model) : '기본 모델')
  return [name, run.effort ? `추론 ${run.effort}` : '추론 기본'].join(' · ')
}

/** The CLI told which model really runs: show it in the log and keep it as the room's last used model. */
export function gotModel(run: Run, model: string): void {
  run.model = model.slice(0, 80)
  const start = run.log[0]
  if (start?.kind === 'start') logEnd(run, start, 'ok', { target: startTarget(run, run.model) })
  if (!run.trackModel) return
  try {
    if (rooms.getRoom(run.roomId)?.lastModel !== run.model) {
      rooms.setLastModel(run.roomId, run.model)
      emitRoom(run.roomId)
    }
  } catch {
    /* room deleted */
  }
}

export function send(ev: CcEvent): void {
  const win = getMainWindow()
  try {
    if (win && !win.isDestroyed()) win.webContents.send('cc:event', ev)
  } catch {
    /* the window is going away: a run or a waiting answer never hangs on it */
  }
}

export function emitRoom(roomId: string): void {
  send({ roomId, type: 'room', room: rooms.getRoom(roomId) })
}

/** Persist + emit, never throwing (the room may have been deleted mid-run). */
export function persist(
  roomId: string,
  role: CcMessage['role'],
  text: string,
  tool?: CcMessage['tool'],
  attachments?: CcMessage['attachments'],
  extra?: rooms.MessageExtra
): CcMessage | null {
  try {
    // a run that failed because the model cannot be used (plan / account / wrong id): say what to do
    const hint = role === 'error' ? modelErrorHint(text) : null
    const m = rooms.addMessage(roomId, role, hint ? `${text}\n\n${hint}` : text, tool, attachments, extra)
    send({ roomId, type: 'message', message: m })
    return m
  } catch {
    return null
  }
}

// ---------- progress log ----------

export function sendLog(run: Run, e: CcLogEntry): void {
  send({ roomId: run.roomId, type: 'log', entry: { ...e } })
  touch(run)
}

export function logAdd(run: Run, kind: CcLogKind, fields: Partial<CcLogEntry> = {}): CcLogEntry | null {
  if (run.log.length >= MAX_LOG) return null
  const e: CcLogEntry = {
    ...fields,
    id: run.log.length,
    runId: run.runId,
    at: Date.now() - run.startedAt,
    kind
  }
  run.log.push(e)
  sendLog(run, e)
  return e
}

/** Close a running step (no-op if already closed). */
export function logEnd(
  run: Run,
  e: CcLogEntry | null | undefined,
  status: 'ok' | 'error',
  patch: Partial<CcLogEntry> = {}
): void {
  if (!e || e.status !== 'running') return
  Object.assign(e, patch, {
    status,
    durationMs: Math.max(0, Date.now() - run.startedAt - e.at)
  })
  sendLog(run, e)
}

export function closeThink(run: Run): void {
  logEnd(run, run.thinkOpen, 'ok')
  run.thinkOpen = null
}

/** 12345 -> "1.2만", 345 -> "345" */
const fmtTok = (n: number): string => (n >= 10000 ? `${(n / 10000).toFixed(1)}만` : String(n))

// ---------- 대화 용량 (context meter) ----------

/**
 * The CLI told how many tokens the conversation holds now (and maybe the model's limit): keep it on the room and
 * tell the renderer. During a run only changes of about 1% (or 500 tokens) are re-sent; force = always (run end).
 */
export function setRunContext(run: Run, used: number, window?: number | null, approx = false, force = false): void {
  if (!Number.isFinite(used) || used < 0) return
  run.ctxUsed = Math.round(used)
  if (window && Number.isFinite(window) && window > 0) run.ctxWindow = Math.round(window)
  try {
    // an estimate is never turned into a percentage
    const win = approx ? null : (run.ctxWindow ?? rooms.getRoom(run.roomId)?.context?.windowTokens ?? null)
    const step = Math.max(500, win ? win / 100 : 0)
    if (!force && run.ctxSent !== undefined && Math.abs(run.ctxUsed - run.ctxSent) < step) return
    run.ctxSent = run.ctxUsed
    rooms.setContext(run.roomId, { usedTokens: run.ctxUsed, windowTokens: win, approx })
    emitRoom(run.roomId)
  } catch {
    /* room deleted */
  }
}

/** The CLI compacted the conversation (정리하기, or by itself when it got full). pre / post = tokens it reported. */
export function noteCompact(run: Run, trigger: 'manual' | 'auto', pre: number, post?: number): void {
  flushCompactNote(run) // two in one run: the first one's line goes out as it is
  run.compactNote = { trigger, pre, ...(post !== undefined ? { post } : {}) }
}

/**
 * Write the "대화를 정리했어요 · 62% → 18%" system line of a compaction. after = measured size after it (the CLI's
 * own post_tokens leaves out the system prompt and tools, so it is never shown as the new size).
 */
export function flushCompactNote(run: Run, after?: number): void {
  const n = run.compactNote
  if (!n) return
  run.compactNote = undefined
  let win: number | null = run.ctxWindow ?? null
  try {
    win = win ?? rooms.getRoom(run.roomId)?.context?.windowTokens ?? null
  } catch {
    /* room deleted */
  }
  const pct = (t: number): number => Math.max(0, Math.min(100, Math.round((t / (win as number)) * 100)))
  const head = n.trigger === 'auto' ? '대화가 가득 차서 자동으로 정리했어요' : '대화를 정리했어요'
  let nums = ''
  if (n.pre > 0 && after !== undefined && after >= 0) {
    nums = win && pct(n.pre) !== pct(after) ? `${pct(n.pre)}% → ${pct(after)}%` : `${fmtTok(n.pre)} → ${fmtTok(Math.round(after))} 토큰`
  } else if (n.pre > 0) nums = win ? `정리 전 ${pct(n.pre)}%` : `정리 전 ${fmtTok(n.pre)} 토큰`
  persist(run.roomId, 'system', nums ? `🧹 ${head} · ${nums}` : `🧹 ${head}`)
}

/** Close every open step, add the final step and persist the run's log (after that turn's reply). */
export function finishLog(run: Run): void {
  const outcome: CcRunLog['outcome'] = run.stopping ? 'stopped' : run.ok ? 'ok' : 'error'
  for (const e of run.log) logEnd(run, e, outcome === 'ok' ? 'ok' : 'error')
  run.thinkOpen = null
  run.compactOpen = null
  const durationMs = Date.now() - run.startedAt
  const parts: string[] = []
  if (run.tokensIn !== undefined || run.tokensOut !== undefined) {
    parts.push(`입력 ${fmtTok(run.tokensIn ?? 0)} · 출력 ${fmtTok(run.tokensOut ?? 0)} 토큰`)
  }
  // conversation the run belonged to (set from the result message): a different one = costUsd restarted from 0
  let sessionId: string | undefined
  try {
    sessionId = rooms.sessionIdOf(run.roomId) ?? undefined // also of a room that is in the trash by now
  } catch {
    /* room deleted */
  }
  if (run.costUsd !== undefined) parts.push(`추정 $${rooms.runCostNow(run.roomId, run.costUsd, sessionId).toFixed(4)}`)
  const result =
    outcome === 'error' && run.error ? run.error.split(/\r?\n/)[0].slice(0, 200) : parts.join(' · ') || undefined
  // the final step is always recorded, even past the cap
  const e: CcLogEntry = {
    id: run.log.length,
    runId: run.runId,
    at: durationMs,
    kind: outcome === 'ok' ? 'done' : outcome === 'error' ? 'error' : 'stop',
    status: outcome === 'ok' ? 'ok' : 'error',
    durationMs,
    result
  }
  run.log.push(e)
  sendLog(run, e)
  try {
    const m = rooms.addLogMessage(run.roomId, {
      runId: run.runId,
      startedAt: run.startedAt,
      durationMs,
      outcome,
      model: run.model,
      ...(run.effort ? { effort: run.effort } : {}),
      tokensIn: run.tokensIn,
      tokensOut: run.tokensOut,
      costUsd: run.costUsd,
      ...(sessionId ? { sessionId } : {}),
      entries: run.log,
      ...(run.changes ? { changes: run.changes } : {}),
      ...(boardEmpty(run.board) ? {} : { board: boardSummary(run.board) })
    })
    send({ roomId: run.roomId, type: 'message', message: m })
  } catch {
    /* room deleted */
  }
}

// ---------- streaming text ----------

export function flushDelta(run: Run): void {
  clearTimeout(run.deltaTimer)
  run.deltaTimer = undefined
  if (!run.deltaBuf) return
  const text = run.deltaBuf
  run.deltaBuf = ''
  run.live += text
  send({ roomId: run.roomId, type: 'delta', text })
  touch(run)
}

export function pushDelta(run: Run, text: string): void {
  run.deltaBuf += text
  if (!run.deltaTimer) run.deltaTimer = setTimeout(() => flushDelta(run), DELTA_FLUSH_MS)
}

// ---------- permissions (Claude rooms; Codex rooms only for 외부 도구 cards, ../extTools/index.ts) ----------

const QUESTION_SKIPPED =
  '사용자가 이 질문에 답하지 않고 넘겼어요. 가장 무난한 쪽으로 정해서 진행하고, 무엇을 가정했는지 답변에 적어 주세요.'
const QUESTION_LEFT =
  '사용자가 폰에서 이 질문에 답하지 않기로 했어요. 답을 짐작해서 정하거나 그대로 진행하지 말고 여기서 멈추세요. 무엇을 정해야 하는지 짧게 적고, 사용자가 답할 때까지 기다려 주세요.'
const PLAN_REFUSED =
  '사용자가 이 계획대로 진행하지 않기로 했어요. 파일을 바꾸지 말고, 무엇을 바꾸면 좋을지 사용자에게 물어봐 주세요.'

const quiet = (f: () => void): void => {
  try {
    f()
  } catch {
    /* a log line or a listener: what waits for the answer goes on */
  }
}

/** The one end of a card: whoever waits for it gets an answer exactly once, also when the log or the screen fails.
 *  message = what the user sent instead of answering (refusal reason given to the model);
 *  answers = a question card's answers (question text -> answer) */
export function resolvePending(
  run: Run,
  requestId: string,
  decision: CcDecision | 'cancelled',
  message?: string,
  answers?: Record<string, string>
): void {
  const p = run.pending.get(requestId)
  if (!p) return
  const kind = p.kind ?? 'tool'
  // 외부 도구: allowed for one call only; there is no other yes
  if (kind === 'external' && decision === 'allowAlways') return
  const allowed = decision === 'allow' || decision === 'allowAlways'
  run.pending.delete(requestId)
  const label =
    kind === 'question'
      ? { allow: '답함', allowAlways: '답함', deny: '답하지 않고 넘김', cancelled: '취소' }[decision]
      : kind === 'plan'
        ? { allow: '이대로 진행', allowAlways: '이대로 진행', deny: '진행하지 않음', cancelled: '취소' }[decision]
        : kind === 'external'
          ? { allow: '이번 한 번 허용', allowAlways: '', deny: '거절', cancelled: '취소' }[decision]
          : { allow: '허용', allowAlways: '이 방에서 계속 허용', deny: '거절', cancelled: '취소' }[decision]
  const withMessage = kind === 'question' ? '메시지로 답함' : kind === 'plan' ? '고칠 점 전달' : kind === 'external' ? '거절' : '거절 (메시지 전달)'
  quiet(() =>
    logEnd(run, run.permEntries.get(requestId), allowed ? 'ok' : 'error', {
      result: message ? withMessage : label
    })
  )
  run.permEntries.delete(requestId)
  if (allowed) {
    let yes: PermissionResult = { behavior: 'deny', message: '승인을 처리하지 못해 실행하지 않았어요.' }
    quiet(() => (yes = p.onAllow ? p.onAllow(answers) : { behavior: 'allow', updatedInput: undefined }))
    p.resolve(yes)
  } else {
    p.resolve({
      behavior: 'deny',
      message:
        message ??
        (decision === 'cancelled'
          ? '사용자가 작업을 중지했어요.'
          : kind === 'question'
            ? p.byPhone ? QUESTION_LEFT : QUESTION_SKIPPED
            : kind === 'plan'
              ? PLAN_REFUSED
              : '사용자가 이 도구 사용을 거절했어요.')
    })
  }
  send({
    roomId: run.roomId,
    type: 'permission-resolved',
    requestId,
    decision
  })
  quiet(() => hubEvents.emit('cc:permission-resolved', { roomId: run.roomId, requestId }))
}

export function denyAllPending(run: Run): void {
  for (const id of [...run.pending.keys()]) resolvePending(run, id, 'cancelled')
}

/**
 * Asked by every driver in the moment before it starts the room's program (nothing is awaited in between). Always false, but for
 * a run from a phone: its login must still hold then. true = do not start: the run ends like a stopped one, and the room says
 * that the message was not sent.
 */
export function startRefused(run: Run): boolean {
  const from = run.phone
  if (!from) return false
  if (run.stopping) return true
  if (!from.alive()) {
    from.refused = true
    run.stopping = true
    persist(run.roomId, 'system', PHONE_NOT_SENT)
    return true
  }
  from.went = true
  from.onWent?.()
  return false
}

/** What a scheduled run did about approvals (nobody could answer). */
function scheduledNote(run: Run): string {
  if (run.engine === 'claude') {
    return run.autoDenied
      ? `⏰ 예약 실행이라 승인이 필요한 동작 ${run.autoDenied}개를 자동으로 거절했어요. (진행 로그의 '승인 요청' 참고)`
      : '⏰ 예약 실행으로 끝났어요. 승인이 필요한 동작은 없었어요.'
  }
  if (run.engine === 'codex') {
    return `⏰ 예약 실행: Codex 는 승인 없이 안전장치(${run.permission === 'edit' ? '작업 폴더 쓰기' : '읽기 전용'}) 안에서만 실행했어요.`
  }
  const denied = run.log.filter((e) => e.kind === 'tool' && e.tool === 'notice').length
  return denied
    ? `⏰ 예약 실행이라 승인이 필요한 동작 ${denied}개가 자동으로 거절됐어요.`
    : '⏰ 예약 실행: 승인이 필요한 동작은 자동으로 거절돼요. (이번에는 없었어요)'
}

/** Common end of every run (call from the driver's finally; never rejects). The run stays registered (room shows
 *  running, revert is blocked) until the end snapshot of changed files is taken and the log is saved. */
export async function endRun(run: Run): Promise<void> {
  run.input?.close()
  flushDelta(run)
  // A streamed tail that never got a final assistant message: keep it
  if (run.live.trim()) persist(run.roomId, 'assistant', run.live)
  run.live = ''
  denyAllPending(run)
  if (run.scheduled) persist(run.roomId, 'system', scheduledNote(run))
  try {
    await endChanges(run)
  } catch {
    /* never blocks the end of a run */
  }
  clearTimeout(run.boardTimer)
  run.boardTimer = undefined
  finishBoard(run.board, Date.now() - run.startedAt)
  if (run.board.known.size) {
    if (knownTodos.size > 200) knownTodos.clear()
    knownTodos.set(run.roomId, run.board.known)
  }
  finishLog(run)
  // ended by itself: not a 끊긴 작업 (the row stays only when the app closes or dies before this point)
  endMark(run)
  runs.delete(run.roomId)
  send({ roomId: run.roomId, type: 'run-end' })
  // settings > 서비스 sign-in state: how this run of the room's CLI ended (a run the person stopped says nothing)
  if (run.cliRan && !run.stopping) reportRun(run.engine, run.cliStartedAt ?? run.startedAt, !!run.ok, !!run.loginLost)
  hubEvents.emit('cc:run-end', {
    roomId: run.roomId,
    runId: run.runId,
    engine: run.engine,
    ok: !!run.ok,
    stopped: run.stopping,
    ...(run.keepAlive ? { quiet: true } : {})
  })
  emitRoom(run.roomId)
  for (const fn of afterRuns) {
    try {
      fn(run)
    } catch {
      /* a review / check problem never touches the run (nor the other listeners) */
    }
  }
}

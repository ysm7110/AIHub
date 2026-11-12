// [cc] Engine-neutral run state shared by the Claude Code runner (./runner.ts) and the Codex runner
// (../codex/runner.ts): one run per room, renderer events, persistence, progress log, streamed text.
import { randomUUID } from 'node:crypto'
import type { PermissionResult, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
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
import { endChanges } from './changes'
import { getMainWindow } from '../windows/mainWindow'
import { idLabel, modelErrorHint } from './models'
import * as rooms from './rooms'

const DELTA_FLUSH_MS = 50
/** progress log cap per run (a runaway loop must not flood the UI/DB) */
const MAX_LOG = 300

export interface Pending {
  request: CcPermissionRequest
  resolve: (r: PermissionResult) => void
}

export interface Run {
  roomId: string
  engine: CcEngine
  /** permission level used by this run (the room's, or a compare send's override) */
  permission: CcPermission
  /** started by a schedule: nobody can answer approval cards, so they are denied automatically */
  scheduled: boolean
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
  /** streamed text of the current block already saved before a message sent during the run (cut from the block's
   *  final text so it is not saved twice) */
  livePrefix: string
  /** Claude only: permission cards */
  pending: Map<string, Pending>
  /** streamed assistant text not yet persisted */
  live: string
  deltaBuf: string
  deltaTimer?: NodeJS.Timeout
  tools: Map<string, CcMessage>
  stopping: boolean
  /** session (Claude) / thread (Codex) confirmed by the CLI */
  gotInit: boolean
  stderr: string
  sawResult: boolean
  /** last result was a success (for the activity area) */
  ok?: boolean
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
}

export const runs = new Map<string, Run>()
rooms.setRunningProbe((id) => runs.has(id))

export function newRun(roomId: string, engine: CcEngine, permission: CcPermission = 'ask', scheduled = false): Run {
  return {
    roomId,
    engine,
    permission,
    scheduled,
    autoDenied: 0,
    abort: new AbortController(),
    q: null,
    input: null,
    resultSinceInput: false,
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
    compactOpen: null
  }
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
  if (win && !win.isDestroyed()) win.webContents.send('cc:event', ev)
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
  if (run.costUsd !== undefined) parts.push(`추정 $${run.costUsd.toFixed(4)}`)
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
      entries: run.log,
      ...(run.changes ? { changes: run.changes } : {})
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
}

export function pushDelta(run: Run, text: string): void {
  run.deltaBuf += text
  if (!run.deltaTimer) run.deltaTimer = setTimeout(() => flushDelta(run), DELTA_FLUSH_MS)
}

// ---------- permissions (Claude rooms only; Codex runs never add pending cards) ----------

/** message = what the user sent instead of answering (refusal reason given to the model) */
export function resolvePending(
  run: Run,
  requestId: string,
  decision: CcDecision | 'cancelled',
  message?: string
): void {
  const p = run.pending.get(requestId)
  if (!p) return
  run.pending.delete(requestId)
  const allowed = decision === 'allow' || decision === 'allowAlways'
  const label = {
    allow: '허용',
    allowAlways: '이 방에서 계속 허용',
    deny: '거절',
    cancelled: '취소'
  }[decision]
  logEnd(run, run.permEntries.get(requestId), allowed ? 'ok' : 'error', {
    result: message ? '거절 (메시지 전달)' : label
  })
  run.permEntries.delete(requestId)
  if (allowed) {
    p.resolve({ behavior: 'allow', updatedInput: undefined })
  } else {
    p.resolve({
      behavior: 'deny',
      message:
        message ??
        (decision === 'cancelled' ? '사용자가 작업을 중지했어요.' : '사용자가 이 도구 사용을 거절했어요.')
    })
  }
  send({
    roomId: run.roomId,
    type: 'permission-resolved',
    requestId,
    decision
  })
  hubEvents.emit('cc:permission-resolved', { roomId: run.roomId, requestId })
}

export function denyAllPending(run: Run): void {
  for (const id of [...run.pending.keys()]) resolvePending(run, id, 'cancelled')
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
  finishLog(run)
  runs.delete(run.roomId)
  send({ roomId: run.roomId, type: 'run-end' })
  hubEvents.emit('cc:run-end', {
    roomId: run.roomId,
    engine: run.engine,
    ok: !!run.ok,
    stopped: run.stopping
  })
  emitRoom(run.roomId)
}

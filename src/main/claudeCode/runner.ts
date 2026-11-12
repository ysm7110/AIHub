// [cc] One CLI run per room. Claude Code rooms run here via the Agent SDK (tool permission requests
// become inline cards); Codex rooms are handed to ../codex/runner.ts, Antigravity rooms to
// ../antigravity/runner.ts. Shared run state: ./runCore.ts
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import {
  query,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type SDKMessage,
  type SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import type { CcDecision, CcPermissionRequest, CcRoom, CcRoomSnapshot } from '../../shared/ipc'
import { agySpawn } from '../antigravity/exe'
import { AGY_MAX_PROMPT, agyArgs, driveAgy } from '../antigravity/runner'
import { driveCodex } from '../codex/runner'
import { codexExePath } from '../codex/exe'
import { hubEvents } from '../events'
import { promptText, type PreparedAttachments } from './attachments'
import { exePath } from './exe'
import * as rooms from './rooms'
import {
  closeThink,
  denyAllPending,
  emitRoom,
  endRun,
  flushDelta,
  logAdd,
  logEnd,
  newRun,
  persist,
  pushDelta,
  resolvePending,
  runs,
  send,
  sendLog,
  type Run
} from './runCore'
import { summarizeToolInput, summarizeToolResult } from './summarize'

/** 'read' rooms: only these run (auto-allowed); everything else is denied. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'WebFetch', 'TodoWrite'])
/** 'read' rooms: also hide write-capable tools from the model entirely (covers user allow-rules). */
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'KillShell', 'KillBash']
/** Never offered: needs an interactive UI we don't have in v1 (Claude asks in plain text instead). */
const ALWAYS_DISALLOWED = ['AskUserQuestion']
const READ_ONLY_DENY = '읽기 전용 방입니다'
const STOP_GRACE_MS = 3000

// ---------- safety guard ----------

/** Throws if options would ever skip permission checks. */
export function assertSafeOptions(o: Options): void {
  const mode = o.permissionMode as string | undefined
  if (mode !== undefined && mode !== 'default' && mode !== 'acceptEdits') {
    throw new Error(`blocked permissionMode ${mode}`)
  }
  for (const k of Object.keys(o)) if (/danger|bypass/i.test(k)) throw new Error(`blocked option ${k}`)
  for (const k of Object.keys(o.extraArgs ?? {})) if (/danger|bypass/i.test(k)) throw new Error(`blocked arg ${k}`)
}

function childEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  // When AI Hub itself was started from inside Claude Code, these would confuse the child CLI
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  return env
}

// ---------- permissions ----------

function makeCanUseTool(run: Run): CanUseTool {
  return async (toolName, input, opts) => {
    const allow = (): PermissionResult => ({
      behavior: 'allow',
      updatedInput: input
    })
    const room = rooms.getRoom(run.roomId)
    if (!room) return { behavior: 'deny', message: '방이 삭제됐어요.' }
    if (room.permission === 'read') {
      return READ_TOOLS.has(toolName) ? allow() : { behavior: 'deny', message: READ_ONLY_DENY }
    }
    if (room.allowedTools.includes(toolName)) return allow()
    if (run.stopping || opts.signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }

    const { summary, detail } = summarizeToolInput(toolName, input)
    const request: CcPermissionRequest = {
      requestId: randomUUID(),
      toolName,
      summary,
      detail,
      reason: typeof opts.decisionReason === 'string' ? opts.decisionReason.slice(0, 300) : undefined
    }
    return new Promise<PermissionResult>((resolve) => {
      run.pending.set(request.requestId, {
        request,
        // allow keeps the original input (we never let the UI edit it)
        resolve: (r) => resolve(r.behavior === 'allow' ? allow() : r)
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

function handleMessage(run: Run, m: SDKMessage): void {
  const roomId = run.roomId
  if (m.type === 'rate_limit_event') {
    const i = m.rate_limit_info
    hubEvents.emit('limits:claude-hint', { rateLimitType: i?.rateLimitType, utilization: i?.utilization, resetsAt: i?.resetsAt, status: i?.status })
    return
  }
  switch (m.type) {
    case 'system': {
      if (m.subtype === 'init') {
        if (typeof m.model === 'string') run.model = m.model.slice(0, 80)
        const start = run.log[0]
        if (start?.kind === 'start') logEnd(run, start, 'ok', { target: run.model ?? start.target })
      } else if (m.subtype === 'status') {
        if (m.status === 'compacting' && !run.compactOpen) {
          closeThink(run)
          run.compactOpen = logAdd(run, 'compact', { status: 'running' })
        } else if (m.status !== 'compacting' && run.compactOpen) {
          logEnd(run, run.compactOpen, 'ok')
          run.compactOpen = null
        }
      }
      if (m.subtype === 'init' && m.session_id) {
        run.gotInit = true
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
        run.blocks.clear()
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
      if (m.parent_tool_use_id) return // subagent internals stay hidden in v1
      for (const b of (m.message.content ?? []) as Block[]) {
        if (b.type === 'text' && b.text?.trim()) {
          flushDelta(run)
          run.live = ''
          persist(roomId, 'assistant', b.text)
        } else if (b.type === 'tool_use' && b.id && b.name) {
          flushDelta(run)
          run.live = ''
          const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>
          const summary = summarizeToolInput(b.name, input).summary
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
        }
      }
      return
    }
    case 'user': {
      const content = m.message.content
      if (!Array.isArray(content)) return
      for (const b of content as Block[]) {
        if (b.type !== 'tool_result' || !b.tool_use_id) continue
        const result = summarizeToolResult(b.content, !!b.is_error)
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
      }
      return
    }
    case 'result': {
      flushDelta(run)
      run.sawResult = true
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
      if (r.usage) {
        run.tokensIn =
          num(r.usage.input_tokens) + num(r.usage.cache_creation_input_tokens) + num(r.usage.cache_read_input_tokens)
        run.tokensOut = num(r.usage.output_tokens)
      }
      if (typeof r.total_cost_usd === 'number') run.costUsd = r.total_cost_usd
      let error: string | undefined
      if (!ok) {
        error = run.stopping
          ? '중지했어요.'
          : (r.errors?.filter(Boolean).join('\n') || r.result || `오류 (${r.subtype})`).slice(0, 2000)
        persist(roomId, run.stopping ? 'system' : 'error', error)
        run.error = error
      }
      send({ roomId, type: 'result', ok, costUsd: r.total_cost_usd, error })
      return
    }
    default:
      return
  }
}

/**
 * Plain string prompt when there are no images. With images: one streamed SDKUserMessage whose content is
 * image blocks (base64) + one text block (the SDK waits for the run to end before closing input, so the
 * permission cards keep working). Text files are already folded into the text by promptText().
 */
function buildPrompt(text: string, att: PreparedAttachments | null): string | AsyncIterable<SDKUserMessage> {
  const full = promptText(text, att)
  if (!att?.images.length) return full
  const content = [
    ...att.images.map((i) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: i.mime, data: i.data.toString('base64') }
    })),
    { type: 'text' as const, text: full }
  ]
  const msg: SDKUserMessage = {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null
  }
  return (async function* () {
    yield msg
  })()
}

async function drive(run: Run, room: CcRoom, exe: string, text: string, att: PreparedAttachments | null): Promise<void> {
  const options: Options = {
    cwd: room.cwd,
    pathToClaudeCodeExecutable: exe,
    includePartialMessages: true,
    permissionMode: room.permission === 'edit' ? 'acceptEdits' : 'default',
    settingSources: ['user', 'project', 'local'],
    abortController: run.abort,
    env: childEnv(),
    canUseTool: makeCanUseTool(run),
    disallowedTools: room.permission === 'read' ? [...ALWAYS_DISALLOWED, ...WRITE_TOOLS] : [...ALWAYS_DISALLOWED],
    stderr: (d: string) => {
      run.stderr = (run.stderr + d).slice(-2000)
    }
  }
  if (room.model !== 'default') options.model = room.model
  if (room.sessionId) options.resume = room.sessionId
  assertSafeOptions(options)

  try {
    run.q = query({ prompt: buildPrompt(text, att), options })
    for await (const m of run.q) handleMessage(run, m)
  } catch (e) {
    flushDelta(run)
    if (run.stopping) {
      if (!run.sawResult) persist(run.roomId, 'system', '중지했어요.')
    } else {
      const tail = run.stderr.trim().split(/\r?\n/).slice(-3).join('\n')
      const msg = `${(e as Error).message || String(e)}${tail ? `\n${tail}` : ''}`.slice(0, 2000)
      run.ok = false
      run.error = msg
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
    endRun(run)
  }
}

// ---------- public API ----------

/** text = what the user typed (persisted as is); att = files read by attachments.prepare() */
export async function startRun(
  roomId: string,
  text: string,
  att: PreparedAttachments | null = null
): Promise<{ ok: boolean; error?: string }> {
  if (runs.has(roomId))
    return {
      ok: false,
      error: '아직 답변 중이에요. 끝나거나 중지한 뒤 보내 주세요.'
    }
  const room = rooms.getRoom(roomId)
  if (!room) return { ok: false, error: '방을 찾을 수 없어요.' }

  const codex = room.engine === 'codex'
  const agy = room.engine === 'antigravity'
  if (agy && agyArgs(room, text, att).prompt.length > AGY_MAX_PROMPT) {
    return {
      ok: false,
      error: `Antigravity 에는 한 번에 약 ${AGY_MAX_PROMPT.toLocaleString()}자까지 보낼 수 있어요. 긴 내용은 파일로 첨부해 주세요.`
    }
  }
  const run = newRun(roomId, room.engine)
  runs.set(roomId, run) // reserve synchronously so a double send is rejected

  const agyExe = agy ? await agySpawn() : null
  const exe = agy ? agyExe?.command ?? null : codex ? await codexExePath() : await exePath()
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

  persist(roomId, 'user', text, undefined, att?.infos)
  rooms.touchRoom(roomId)
  run.startedAt = Date.now()
  send({
    roomId,
    type: 'run-start',
    runId: run.runId,
    startedAt: run.startedAt
  })
  logAdd(run, 'start', {
    status: 'running',
    target: agy ? room.modelSlug || undefined : codex ? undefined : room.model === 'default' ? undefined : room.model
  })
  hubEvents.emit('cc:run-start', { roomId, roomName: room.name, engine: room.engine })
  emitRoom(roomId)
  if (agy && agyExe) void driveAgy(run, room, agyExe, text, att)
  else if (codex) void driveCodex(run, room, exe, text, att)
  else void drive(run, room, exe, text, att)
  return { ok: true }
}

export async function stopRun(roomId: string): Promise<void> {
  const run = runs.get(roomId)
  if (!run || run.stopping) return
  run.stopping = true
  denyAllPending(run)
  const killLater = setTimeout(() => run.abort.abort(), STOP_GRACE_MS)
  try {
    if (run.q) await run.q.interrupt()
    else run.abort.abort()
  } catch {
    run.abort.abort()
  }
  // drive() clears the run when the stream ends; the timer is a fallback
  if (!runs.has(roomId)) clearTimeout(killLater)
}

/** Immediate stop (room delete / app quit). */
export function killRun(roomId: string): void {
  const run = runs.get(roomId)
  if (!run) return
  run.stopping = true
  denyAllPending(run)
  run.abort.abort()
}

export function killAllRuns(): void {
  for (const id of [...runs.keys()]) killRun(id)
}

export function answerPermission(roomId: string, requestId: string, decision: CcDecision): void {
  const run = runs.get(roomId)
  const p = run?.pending.get(requestId)
  if (!run || !p) return
  if (decision === 'allowAlways') {
    rooms.addAllowedTool(roomId, p.request.toolName)
    emitRoom(roomId)
  }
  resolvePending(run, requestId, decision)
}

export function snapshot(roomId: string): CcRoomSnapshot {
  const run = runs.get(roomId)
  return {
    messages: rooms.listMessages(roomId),
    pending: run ? [...run.pending.values()].map((p) => p.request) : [],
    running: !!run,
    live: run ? run.live + run.deltaBuf : '',
    runId: run?.runId,
    runStartedAt: run?.startedAt,
    log: run ? run.log.map((e) => ({ ...e })) : []
  }
}

// [cc] One CLI run per room. Claude Code rooms run here via the Agent SDK (tool permission requests
// become inline cards); Codex rooms are handed to ../codex/runner.ts, Antigravity rooms to
// ../antigravity/runner.ts. Shared run state: ./runCore.ts
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import {
  query,
  type CanUseTool,
  type HookCallback,
  type Options,
  type PermissionResult,
  type SDKMessage,
  type SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import { AGY_OFF_MSG, CC_COMPACT_ENGINES, type CcDecision, type CcPermissionRequest, type CcRoom, type CcRoomSnapshot } from '../../shared/ipc'
import { agyAllowed, agySpawn } from '../antigravity/exe'
import { AGY_MAX_PROMPT, agyArgs, driveAgy } from '../antigravity/runner'
import { driveCodex } from '../codex/runner'
import { codexExePath } from '../codex/exe'
import { hubEvents } from '../events'
import { promptText, type PreparedAttachments } from './attachments'
import { beginChanges, isReverting } from './changes'
import { exePath } from './exe'
import { settingLabel, supportedEffort } from './models'
import { richHint } from './richHint'
import * as rooms from './rooms'
import { evaluateRules, ruleLabel, suggestRule, type RuleHit } from './rules'
import {
  closeThink,
  denyAllPending,
  emitRoom,
  endRun,
  flushCompactNote,
  flushDelta,
  logAdd,
  logEnd,
  newRun,
  noteCompact,
  persist,
  pushDelta,
  requestedModel,
  resolvePending,
  runs,
  send,
  sendLog,
  setRunContext,
  gotModel,
  startTarget,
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
const SCHEDULED_DENY =
  '예약 실행이라 승인해 줄 사람이 없어 이 도구 사용을 자동으로 거절했어요. 승인 없이 할 수 있는 작업만 하고, 필요한 승인은 답변에 적어 주세요.'
const STOP_GRACE_MS = 3000
/** after a result without an 'idle' state message, the input is closed this long after (no more mid-run input) */
const INPUT_CLOSE_FALLBACK_MS = 5000
/** reason given to Claude when the user refuses a card by sending a message */
const denyWithMessage = (text: string): string =>
  `사용자가 이 도구 사용을 거절했어요. 같은 내용이 사용자 메시지로도 함께 전달돼요. 이 메시지에 따라 진행해 주세요:\n\n${text}`
const DENY_WITH_ATTACHMENTS =
  '사용자가 이 도구 사용을 거절하고 새 메시지(첨부)를 보냈어요. 이어서 오는 사용자 메시지에 따라 진행해 주세요.'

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
  run.input?.close()
}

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

/**
 * PreToolUse hook: runs for every tool call, also the ones the CLI would not ask about (수정 자동 허용, the user's
 * own Claude settings). deny rule = blocked here; ask rule = 'ask', which makes the CLI request permission through
 * canUseTool (the card) whatever the permission mode says. allow rules are left to canUseTool, so they never widen
 * what the CLI itself would refuse. Never throws (a broken rule must not break the run).
 */
function makeRuleHook(run: Run): HookCallback {
  return async (h) => {
    try {
      if (h.hook_event_name !== 'PreToolUse') return {}
      const input = (h.tool_input && typeof h.tool_input === 'object' ? h.tool_input : {}) as Record<string, unknown>
      const hit = ruleHit(run, h.tool_name, input)
      if (!hit || hit.action === 'allow') return {}
      if (hit.action === 'deny') logRuleDeny(run, h.tool_name, input, hit)
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: hit.action,
          permissionDecisionReason: hit.action === 'deny' ? ruleDeny(hit) : `규칙: ${ruleLabel(hit.rule)}`
        }
      }
    } catch {
      return {}
    }
  }
}

function makeCanUseTool(run: Run): CanUseTool {
  return async (toolName, input, opts) => {
    const allow = (): PermissionResult => ({
      behavior: 'allow',
      updatedInput: input
    })
    const room = rooms.getRoom(run.roomId)
    if (!room) return { behavior: 'deny', message: '방이 삭제됐어요.' }
    // 승인 규칙: deny, then ask, then allow ("계속 허용" tools are allow rules); no match = the level below decides
    const hit = ruleHit(run, toolName, input)
    if (run.permission === 'read' && !READ_TOOLS.has(toolName)) return { behavior: 'deny', message: READ_ONLY_DENY }
    if (hit?.action === 'deny') {
      logRuleDeny(run, toolName, input, hit)
      return { behavior: 'deny', message: ruleDeny(hit) }
    }
    const mustAsk = hit?.action === 'ask'
    if (!mustAsk && (run.permission === 'read' || hit?.action === 'allow')) return allow()
    if (run.stopping || opts.signal.aborted) return { behavior: 'deny', message: '사용자가 작업을 중지했어요.' }

    const { summary, detail } = summarizeToolInput(toolName, input)
    if (run.scheduled) {
      // scheduled run: nobody is there to answer a card -> deny right away and keep it in the log
      run.autoDenied++
      const le = logAdd(run, 'permission', { tool: toolName, target: summary, status: 'running' })
      logEnd(run, le, 'error', { result: '자동 거절 (예약 실행)' })
      return { behavior: 'deny', message: SCHEDULED_DENY }
    }
    const request: CcPermissionRequest = {
      requestId: randomUUID(),
      toolName,
      summary,
      detail,
      // the reason of an ask rule is shown as the rule line instead
      reason: !mustAsk && typeof opts.decisionReason === 'string' ? opts.decisionReason.slice(0, 300) : undefined,
      ...(mustAsk && hit ? { rule: ruleLabel(hit.rule) } : {}),
      suggest: suggestRule(toolName, input)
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
        noteCompact(
          run,
          meta?.trigger === 'auto' ? 'auto' : 'manual',
          Number.isFinite(pre) && pre > 0 ? pre : 0,
          Number.isFinite(post) && post >= 0 ? post : undefined
        )
      }
      if (m.subtype === 'session_state_changed') {
        run.sessionState = m.state
        if (m.state === 'idle' && run.resultSinceInput) closeInput(run)
        else if (m.state !== 'idle') clearTimeout(run.inputCloseTimer)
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
      if (m.parent_tool_use_id) return // subagent internals stay hidden in v1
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
          if (text.trim()) persist(roomId, 'assistant', text)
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
      // 대화 용량: asked while the CLI still listens (before the input is closed below)
      measureContext(run, (m as unknown as { modelUsage?: unknown }).modelUsage)
      // every message written so far has been answered: close the input once the CLI says it is idle
      run.resultSinceInput = true
      if (run.sessionState === undefined || run.sessionState === 'idle') closeInput(run)
      else {
        clearTimeout(run.inputCloseTimer)
        run.inputCloseTimer = setTimeout(() => run.resultSinceInput && closeInput(run), INPUT_CLOSE_FALLBACK_MS)
      }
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
      // total_cost_usd is already the CLI process total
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

async function drive(run: Run, room: CcRoom, exe: string): Promise<void> {
  const options: Options = {
    cwd: room.cwd,
    pathToClaudeCodeExecutable: exe,
    includePartialMessages: true,
    permissionMode: run.permission === 'edit' ? 'acceptEdits' : 'default',
    settingSources: ['user', 'project', 'local'],
    abortController: run.abort,
    env: childEnv(),
    canUseTool: makeCanUseTool(run),
    // 승인 규칙 (deny / ask) for every tool call, before the CLI's own permission check
    hooks: { PreToolUse: [{ hooks: [makeRuleHook(run)] }] },
    disallowedTools: run.permission === 'read' ? [...ALWAYS_DISALLOWED, ...WRITE_TOOLS] : [...ALWAYS_DISALLOWED],
    stderr: (d: string) => {
      run.stderr = (run.stderr + d).slice(-2000)
    }
  }
  const model = requestedModel(room)
  if (model) options.model = model
  // Agent SDK Options.effort (EffortLevel); the CLI downgrades silently for models without that level
  if (room.effort !== 'default' && room.effort !== 'minimal' && room.effort !== 'ultra') options.effort = room.effort
  if (room.sessionId) options.resume = room.sessionId
  // 그림 안내: this runner never set systemPrompt, which the SDK sends as an empty custom prompt, so the hint
  // alone keeps that behavior (it does not switch to the 'claude_code' preset)
  const hint = richHint()
  if (hint) options.systemPrompt = hint
  assertSafeOptions(options)

  try {
    // streaming input: the first message was pushed by startRun, messages sent during the run follow
    run.q = query({ prompt: run.input as InputQueue, options })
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
    closeInput(run)
    if (run.ctxJob) await run.ctxJob.catch(() => undefined)
    finishCompact(run)
    await endRun(run)
  }
}

// ---------- public API ----------

export interface StartOptions {
  /** this run only (compare send): permission / model / effort instead of the room's */
  override?: Partial<Pick<CcRoom, 'permission' | 'model' | 'modelSlug' | 'effort'>>
  /** started by a schedule (⏰ user message, approvals auto-denied) */
  scheduled?: boolean
  /** text sent to the CLI when it differs from the saved user message (expanded slash command) */
  prompt?: string
  /** 정리하기: prompt is the CLI's /compact command; no user message is saved (the result is a system line) */
  compact?: boolean
}

/** text = what the user typed (persisted as is); att = files read by attachments.prepare() */
export async function startRun(
  roomId: string,
  text: string,
  att: PreparedAttachments | null = null,
  opts: StartOptions = {}
): Promise<{ ok: boolean; error?: string; runId?: string }> {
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
  // an effort this model does not list (catalog) is never sent: the model's own default is used instead
  const eff = supportedEffort(room, room.effort)
  room.effort = eff.effort
  const ownModel = room.model === saved.model && room.modelSlug === saved.modelSlug
  const prompt = opts.prompt ?? text

  const codex = room.engine === 'codex'
  const agy = room.engine === 'antigravity'
  // Antigravity off: refuse before anything is saved or looked up (chat, compare, schedules, AI 회의 all land here)
  if (agy && !agyAllowed()) return { ok: false, error: AGY_OFF_MSG }
  if (isReverting(room.cwd)) return { ok: false, error: '파일을 되돌리는 중이에요. 끝난 뒤에 보내 주세요.' }
  if (agy && agyArgs(room, prompt, att).prompt.length > AGY_MAX_PROMPT) {
    return {
      ok: false,
      error: `Antigravity 에는 한 번에 약 ${AGY_MAX_PROMPT.toLocaleString()}자까지 보낼 수 있어요. 긴 내용은 파일로 첨부해 주세요.`
    }
  }
  const run = newRun(roomId, room.engine, room.permission, !!opts.scheduled)
  runs.set(roomId, run) // reserve synchronously so a double send is rejected
  if (!codex && !agy) {
    // Claude: streaming input from the start, so messages sent during the run can be pushed (steer)
    const input = new InputQueue()
    input.push(userMessage(prompt, att))
    run.input = input
  }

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

  if (opts.compact) run.compacting = true
  else persist(roomId, 'user', text, undefined, att?.infos, opts.scheduled ? { scheduled: true } : undefined)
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
  if (eff.dropped) persist(roomId, 'system', `이 모델은 추론 강도 '${eff.dropped}' 을(를) 지원하지 않아서, 이번에는 모델의 기본 강도로 실행해요.`)
  hubEvents.emit('cc:run-start', { roomId, roomName: room.name, engine: room.engine })
  emitRoom(roomId)
  void (async () => {
    // changed-files tracking: snapshot the work folder before the CLI can touch it (every engine)
    await beginChanges(run, room.cwd)
    if (run.stopping) {
      persist(roomId, 'system', '중지했어요.')
      await endRun(run)
    } else if (agy && agyExe) await driveAgy(run, room, agyExe, prompt, att)
    else if (codex) await driveCodex(run, room, exe, prompt, att)
    else await drive(run, room, exe)
  })().catch(() => {
    /* drivers end the run in their own finally */
  })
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
  closeInput(run) // nothing more goes in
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
  if (!run || !run.input || run.input.closed) return { ok: false, closed: true }
  if (run.stopping) return { ok: false, error: '중지하는 중이에요. 끝난 뒤에 보내 주세요.' }
  const deny = run.pending.size > 0
  if (!run.input.push(userMessage(text, att, true))) return { ok: false, closed: true }
  // what was streamed so far stays above the new message (the rest of that block is saved below it)
  flushDelta(run)
  if (run.live.trim()) {
    persist(roomId, 'assistant', run.live)
    run.livePrefix += run.live
  }
  run.live = ''
  persist(roomId, 'user', text, undefined, att?.infos, { midRun: deny ? 'deny' : 'steer' })
  rooms.touchRoom(roomId)
  run.resultSinceInput = false
  clearTimeout(run.inputCloseTimer)
  if (deny) {
    const reason = text ? denyWithMessage(text) : DENY_WITH_ATTACHMENTS
    for (const id of [...run.pending.keys()]) resolvePending(run, id, 'deny', reason)
  }
  const le = logAdd(run, 'input', { target: text.replace(/\s+/g, ' ').slice(0, 80), status: 'running' })
  logEnd(run, le, 'ok', { result: deny ? '승인 요청 거절 + 메시지 전달' : '작업 중 전달' })
  return { ok: true, how: deny ? 'denied' : 'steered' }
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

export function snapshot(roomId: string): Omit<CcRoomSnapshot, 'queue' | 'queueHold'> {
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

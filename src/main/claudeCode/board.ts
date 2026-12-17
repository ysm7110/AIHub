// [cc] 진행판: the to-do list and the sub-agents of one running run, built from what each CLI reports.
// No Electron imports (state only; ./runCore.ts sends it to the renderer and saves a summary in the run log).
//  - Claude Code: TodoWrite (whole list) or TaskCreate / TaskUpdate / TaskList (one task at a time), sub-agents from
//    the Agent / Task tool call, the task_* system messages and the sub-agent's own tool calls (messages that carry
//    parent_tool_use_id).
//  - Codex: the todo_list item; sub-agents from collab_tool_call spawn_agent items (CLI 0.178+) and the
//    sub_agent_activity items. In exec mode (seen with 0.178.0) prompt and agents_states are empty and an activity
//    names no agent, so agents are numbered and an ending is only given to an agent when no other one could have
//    ended (one running); otherwise it is counted and settled when all have ended / at the run end. No steps.
// Only tool names and short input summaries are kept. A sub-agent's thinking / answer text is never read here, and
// its steps never go into the run's progress log (they would use up the log's cap).
import {
  CC_BOARD_MAX_AGENTS,
  CC_BOARD_MAX_TODOS,
  type CcBoard,
  type CcBoardSummary,
  type CcSubAgent,
  type CcTodo
} from '../../shared/ipc'
import { summarizeToolInput } from './summarize'

const AGENT_TOOLS = new Set(['Task', 'Agent'])
const TODO_TEXT_MAX = 200
const NAME_MAX = 80
const TARGET_MAX = 120

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const clip = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const idOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 64) : '')

interface Agent extends CcSubAgent {
  /** task id of the task_* system messages */
  taskId?: string
  /** its tool calls still in flight */
  open: Set<string>
  /** it was listed in a background_tasks_changed message (so leaving that list means it ended) */
  seenLive?: boolean
  /** tool calls seen as messages / reported by task_progress (steps = the larger: both count the same calls) */
  seen: number
  reported: number
}

type TodoStatus = CcTodo['status']
type TodoOp =
  | { op: 'create'; text: string; activeText?: string }
  | { op: 'update'; id: string; status?: TodoStatus | 'deleted'; text?: string; activeText?: string }
  | { op: 'list' }

export interface BoardState {
  todos: CcTodo[]
  agents: Map<string, Agent>
  /** task id -> agent id */
  byTask: Map<string, string>
  /** TaskCreate / TaskUpdate / TaskList calls waiting for their result (tool_use id -> what to apply) */
  ops: Map<string, TodoOp>
  /** todo id -> text seen in earlier runs of the room (the CLI's task list outlives one run) */
  known: Map<string, string>
  moreAgents: number
  seq: number
  /** Codex: endings (sub_agent_activity) not given to an agent yet, because more than one was running */
  codexEnds: { ok: number; stopped: number }
}

export function newBoard(known?: Map<string, string>): BoardState {
  return { todos: [], agents: new Map(), byTask: new Map(), ops: new Map(), known: new Map(known ?? []), moreAgents: 0, seq: 0, codexEnds: { ok: 0, stopped: 0 } }
}

export const boardEmpty = (b: BoardState): boolean => !b.todos.length && !b.agents.size

const statusOf = (v: unknown): TodoStatus | 'deleted' | undefined =>
  v === 'in_progress' ? 'active' : v === 'completed' ? 'done' : v === 'pending' ? 'pending' : v === 'deleted' ? 'deleted' : undefined

// ---------- todos ----------

function remember(b: BoardState, t: CcTodo): void {
  if (b.known.size > 500) b.known.clear()
  b.known.set(t.id, t.text)
}

/** TodoWrite: the whole list every time. */
function setTodos(b: BoardState, raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  const next: CcTodo[] = []
  for (const [i, v] of raw.slice(0, CC_BOARD_MAX_TODOS).entries()) {
    const o = obj(v)
    const text = clip(str(o.content) || str(o.subject) || str(o.text), TODO_TEXT_MAX)
    if (!text) continue
    const st = statusOf(o.status)
    const active = clip(str(o.activeForm), TODO_TEXT_MAX)
    next.push({ id: idOf(o.id) || String(i + 1), text, status: st && st !== 'deleted' ? st : 'pending', ...(active ? { activeText: active } : {}) })
  }
  if (JSON.stringify(next) === JSON.stringify(b.todos)) return false
  b.todos = next
  return true
}

function applyOp(b: BoardState, op: TodoOp, structured: unknown, text: string): boolean {
  const out = obj(structured)
  if (op.op === 'list') {
    // TaskList: the CLI's own list (id, subject, status) is the truth
    if (!Array.isArray(out.tasks)) return false
    const prev = new Map(b.todos.map((t) => [t.id, t]))
    const next: CcTodo[] = []
    for (const v of out.tasks.slice(0, CC_BOARD_MAX_TODOS)) {
      const o = obj(v)
      const id = idOf(o.id)
      const subject = clip(str(o.subject), TODO_TEXT_MAX)
      if (!id || !subject) continue
      const st = statusOf(o.status)
      const active = prev.get(id)?.activeText
      next.push({ id, text: subject, status: st && st !== 'deleted' ? st : 'pending', ...(active ? { activeText: active } : {}) })
    }
    if (JSON.stringify(next) === JSON.stringify(b.todos)) return false
    b.todos = next
    for (const t of next) remember(b, t)
    return true
  }
  if (op.op === 'create') {
    // the id comes with the result: structured output, else "Task #3 created ..." in the text, else our own
    const id = idOf(obj(out.task).id) || /#(\d{1,9})\b/.exec(text)?.[1] || `n${++b.seq}`
    if (b.todos.some((t) => t.id === id) || b.todos.length >= CC_BOARD_MAX_TODOS) return false
    const t: CcTodo = { id, text: op.text, status: 'pending', ...(op.activeText ? { activeText: op.activeText } : {}) }
    b.todos.push(t)
    remember(b, t)
    return true
  }
  let t = b.todos.find((x) => x.id === op.id)
  if (op.status === 'deleted') {
    if (!t) return false
    b.todos = b.todos.filter((x) => x !== t)
    return true
  }
  if (!t) {
    // a task made in an earlier run of this conversation
    if (b.todos.length >= CC_BOARD_MAX_TODOS) return false
    t = { id: op.id, text: op.text || b.known.get(op.id) || `할 일 #${op.id}`, status: 'pending' }
    b.todos.push(t)
  }
  if (op.status) t.status = op.status
  if (op.text) t.text = op.text
  if (op.activeText) t.activeText = op.activeText
  remember(b, t)
  return true
}

/** Codex todo_list item: { text, completed }. The first unfinished step is shown as the one being worked on. */
export function codexTodos(b: BoardState, items: unknown): boolean {
  if (!Array.isArray(items)) return false
  const next: CcTodo[] = []
  let active = false
  for (const [i, v] of items.slice(0, CC_BOARD_MAX_TODOS).entries()) {
    const o = obj(v)
    const text = clip(str(o.text), TODO_TEXT_MAX)
    if (!text) continue
    const done = o.completed === true
    next.push({ id: String(i + 1), text, status: done ? 'done' : active ? 'pending' : 'active' })
    if (!done) active = true
  }
  if (JSON.stringify(next) === JSON.stringify(b.todos)) return false
  b.todos = next
  return true
}

// ---------- sub-agents ----------

function addAgent(b: BoardState, id: string, at: number, f: { name: string; type?: string; parentId?: string; background?: boolean }): Agent | null {
  const cur = b.agents.get(id)
  if (cur) return cur
  if (b.agents.size >= CC_BOARD_MAX_AGENTS) {
    b.moreAgents++
    return null
  }
  const a: Agent = {
    id,
    name: clip(f.name, NAME_MAX) || '하위 작업',
    ...(f.type ? { type: clip(f.type, 60) } : {}),
    status: 'running',
    startedAt: Math.max(0, at),
    steps: 0,
    ...(f.background ? { background: true } : {}),
    ...(f.parentId && b.agents.has(f.parentId) ? { parentId: f.parentId } : {}),
    open: new Set(),
    seen: 0,
    reported: 0
  }
  b.agents.set(id, a)
  return a
}

function endAgent(a: Agent, status: 'ok' | 'error' | 'stopped', at: number): boolean {
  if (a.status !== 'running') return false
  a.status = status
  a.endedAt = Math.max(a.startedAt, at)
  a.open.clear()
  a.idle = undefined
  return true
}

function reopen(a: Agent): void {
  a.status = 'running'
  a.endedAt = undefined
}

/**
 * A tool_use block of an assistant message. parent = parent_tool_use_id (null = the main agent). Returns true when
 * the board changed.
 */
export function toolUse(b: BoardState, at: number, parent: string | null, id: string, name: string, input: Obj): boolean {
  let changed = false
  if (parent) {
    // a step of a sub-agent: only what it is doing now, and how many steps so far
    const a = b.agents.get(parent)
    if (a && !a.open.has(id)) {
      if (a.status !== 'running') {
        // its tool call had returned ("running in the background") but it is still working
        reopen(a)
        a.background = true
      }
      a.seen++
      a.steps = Math.max(a.seen, a.reported)
      a.tool = name.slice(0, 128)
      const target = clip(summarizeToolInput(name, input).summary, TARGET_MAX)
      a.target = target || undefined
      a.idle = undefined
      if (a.open.size > 200) a.open.clear() // results that never came
      a.open.add(id)
      changed = true
    }
  }
  if (AGENT_TOOLS.has(name)) {
    const a = addAgent(b, id, at, {
      name: str(input.description) || str(input.name) || str(input.prompt),
      type: str(input.subagent_type) || undefined,
      parentId: parent ?? undefined
    })
    changed = !!a || changed
  } else if (name === 'TodoWrite') {
    // a sub-agent's own list is not the run's list
    if (!parent) changed = setTodos(b, input.todos) || changed
  } else if (name === 'TaskCreate') {
    const text = clip(str(input.subject) || str(input.description), TODO_TEXT_MAX)
    const active = clip(str(input.activeForm), TODO_TEXT_MAX)
    if (text) b.ops.set(id, { op: 'create', text, ...(active ? { activeText: active } : {}) })
  } else if (name === 'TaskUpdate') {
    const tid = idOf(input.taskId)
    const text = clip(str(input.subject), TODO_TEXT_MAX)
    const active = clip(str(input.activeForm), TODO_TEXT_MAX)
    if (tid) b.ops.set(id, { op: 'update', id: tid, status: statusOf(input.status), ...(text ? { text } : {}), ...(active ? { activeText: active } : {}) })
  } else if (name === 'TaskList') {
    b.ops.set(id, { op: 'list' })
  }
  if (b.ops.size > 200) b.ops.clear()
  return changed
}

/**
 * A tool_result block. parent = parent_tool_use_id of the user message carrying it; structured = that message's
 * tool_use_result (the tool's own output object, when the CLI sends it); text = the result as plain text.
 */
export function toolResult(
  b: BoardState,
  at: number,
  parent: string | null,
  id: string,
  isError: boolean,
  structured: unknown,
  text: string
): boolean {
  let changed = false
  if (parent) {
    const a = b.agents.get(parent)
    if (a?.open.delete(id) && !a.open.size && a.status === 'running') {
      a.idle = true
      changed = true
    }
  }
  const op = b.ops.get(id)
  if (op) {
    b.ops.delete(id)
    if (!isError) changed = applyOp(b, op, structured, text) || changed
  }
  const a = b.agents.get(id)
  if (a && a.status === 'running') {
    // the Agent call itself returned: finished, unless it only reported "started in the background"
    const launched = !isError && (obj(structured).status === 'async_launched' || /launched|in the background/i.test(text.slice(0, 400)))
    if (a.background || launched) {
      if (!a.background) {
        a.background = true
        changed = true
      }
    } else changed = endAgent(a, isError ? 'error' : 'ok', at) || changed
  }
  return changed
}

/** task_started / task_progress / task_updated / task_notification / background_tasks_changed system messages. */
export function taskEvent(b: BoardState, at: number, m: Obj): boolean {
  const sub = str(m.subtype)
  if (sub === 'background_tasks_changed') {
    // safety net for a missed end: a background agent that is no longer in the CLI's live set has ended
    if (!Array.isArray(m.tasks)) return false
    const live = new Set(m.tasks.map((t) => idOf(obj(t).task_id)))
    let changed = false
    for (const a of b.agents.values()) {
      if (a.status === 'running' && a.background && a.taskId && a.seenLive && !live.has(a.taskId)) changed = endAgent(a, 'ok', at) || changed
      else if (a.taskId && live.has(a.taskId)) a.seenLive = true
    }
    return changed
  }
  const taskId = idOf(m.task_id)
  if (!taskId) return false
  const toolUseId = idOf(m.tool_use_id)
  let a = b.agents.get(b.byTask.get(taskId) ?? '') ?? (toolUseId ? b.agents.get(toolUseId) : undefined)
  if (sub === 'task_started') {
    if (!a && !toolUseId) {
      // no link to the tool call: the agent already added from an Agent call with the same description
      const name = clip(str(m.description), NAME_MAX)
      a = [...b.agents.values()].find((x) => !x.taskId && x.status === 'running' && !!name && x.name === name)
    }
    if (m.ambient === true || m.skip_transcript === true) return false
    const type = str(m.task_type)
    // shells, monitors and workflows are tasks too: only agents go on the board
    if (!a && type && type !== 'local_agent') return false
    if (!a && !type && !str(m.subagent_type)) return false
    const fresh = !a
    a =
      a ??
      addAgent(b, toolUseId || `task:${taskId}`, at, {
        name: str(m.description),
        type: str(m.subagent_type) || undefined,
        parentId: b.byTask.get(idOf(m.parent_task_id))
      }) ??
      undefined
    if (!a) return true // over the cap: counted
    let changed = fresh
    a.taskId = taskId
    b.byTask.set(taskId, a.id)
    if (!a.type && str(m.subagent_type)) {
      a.type = clip(str(m.subagent_type), 60)
      changed = true
    }
    if (m.is_backgrounded === true && !a.background) {
      a.background = true
      changed = true
    }
    if (a.status !== 'running' && m.is_backgrounded === true) {
      reopen(a)
      changed = true
    }
    return changed
  }
  if (!a) return false
  if (sub === 'task_progress') {
    let changed = false
    const uses = Number(obj(m.usage).tool_uses)
    if (Number.isFinite(uses) && uses > a.steps) {
      a.reported = Math.round(uses)
      a.steps = a.reported
      changed = true
      // steps we did not see as messages: at least name the tool
      const last = str(m.last_tool_name)
      if (last && !a.open.size && a.tool !== last) {
        a.tool = last.slice(0, 128)
        a.target = undefined
      }
    }
    return changed
  }
  if (sub === 'task_updated') {
    const p = obj(m.patch)
    let changed = false
    if (p.is_backgrounded === true && !a.background) {
      a.background = true
      changed = true
    }
    if (p.status === 'completed') changed = endAgent(a, 'ok', at) || changed
    else if (p.status === 'failed') changed = endAgent(a, 'error', at) || changed
    else if (p.status === 'killed') changed = endAgent(a, 'stopped', at) || changed
    else if (p.status === 'running' && a.status !== 'running') {
      reopen(a)
      changed = true
    }
    return changed
  }
  if (sub === 'task_notification') {
    return endAgent(a, m.status === 'completed' ? 'ok' : m.status === 'failed' ? 'error' : 'stopped', at)
  }
  return false
}

// ---------- Codex sub-agents (collab_tool_call) ----------

const CODEX_AGENT_STATE: Record<string, 'running' | 'ok' | 'error' | 'stopped' | undefined> = {
  pending_init: 'running',
  running: 'running',
  completed: 'ok',
  errored: 'error',
  interrupted: 'stopped',
  shutdown: 'stopped'
}

/**
 * A Codex collab_tool_call item (started / updated / completed). spawn_agent adds one agent per receiver thread (the
 * prompt is its name); every call updates the agents it names from agents_states. An agent that is sent more work
 * after it finished runs again. Returns true when the board changed.
 */
export function codexAgentCall(b: BoardState, at: number, item: unknown): boolean {
  const o = obj(item)
  const tool = str(o.tool)
  const failed = o.status === 'failed'
  const receivers = Array.isArray(o.receiver_thread_ids) ? o.receiver_thread_ids.map(idOf).filter(Boolean).slice(0, 20) : []
  const states = obj(o.agents_states)
  // agents named only in agents_states are updated too (never created from there)
  const ids = [...new Set([...receivers, ...Object.keys(states).map(idOf).filter(Boolean).slice(0, 20)])]
  let changed = false
  for (const tid of ids) {
    const id = `codex:${tid}`
    let a = b.agents.get(id)
    // a failed call starts nothing and gives no more work
    if (!a && tool === 'spawn_agent' && !failed && receivers.includes(tid)) {
      const nth = [...b.agents.keys()].filter((k) => k.startsWith('codex:')).length + 1
      a = addAgent(b, id, at, { name: str(o.prompt) || `하위 작업 ${nth}` }) ?? undefined
      changed = !!a || changed
    }
    if (!a) continue
    const next = CODEX_AGENT_STATE[str(obj(states[tid]).status)]
    if (!next && !failed && (tool === 'send_input' || tool === 'send_message' || tool === 'followup_task') && a.status !== 'running') {
      reopen(a)
      changed = true
    } else if (next === 'running' && a.status !== 'running') {
      reopen(a)
      changed = true
    } else if (next && next !== 'running') changed = endAgent(a, next, at) || changed
  }
  return changed
}

const runningCodex = (b: BoardState): Agent[] => [...b.agents.values()].filter((x) => x.id.startsWith('codex:') && x.status === 'running')

/** The counted endings, once there is one for every running Codex agent (or the run ended): all completed = ok,
 *  any interrupted among several = stopped (which one is unknown, so none is shown as done). */
function settleCodexEnds(b: BoardState, at: number, runEnd: boolean): boolean {
  const left = runningCodex(b)
  const e = b.codexEnds
  if (!left.length || (!runEnd && e.ok + e.stopped < left.length)) return false
  const all = e.stopped === 0 && e.ok >= left.length ? 'ok' : 'stopped'
  for (const a of left) endAgent(a, all, at)
  b.codexEnds = { ok: 0, stopped: 0 }
  return true
}

/**
 * A Codex sub_agent_activity item. It names no agent: with one Codex agent running it is that one; with several it is
 * only counted (never guessed), see settleCodexEnds.
 */
export function codexAgentActivity(b: BoardState, at: number, kind: unknown): boolean {
  if (kind !== 'completed' && kind !== 'interrupted') return false
  const status = kind === 'completed' ? 'ok' : 'stopped'
  const left = runningCodex(b)
  if (!left.length) return false
  if (left.length === 1 && b.codexEnds.ok + b.codexEnds.stopped === 0) return endAgent(left[0], status, at)
  b.codexEnds[status]++
  return settleCodexEnds(b, at, false)
}

/** Run end: nothing stays "running". */
export function finishBoard(b: BoardState, at: number): void {
  settleCodexEnds(b, at, true)
  for (const a of b.agents.values()) endAgent(a, 'stopped', at)
  b.ops.clear()
}

const pubAgent = (a: Agent): CcSubAgent => ({
  id: a.id,
  name: a.name,
  ...(a.type ? { type: a.type } : {}),
  status: a.status,
  startedAt: a.startedAt,
  ...(a.endedAt !== undefined ? { endedAt: a.endedAt } : {}),
  ...(a.tool ? { tool: a.tool } : {}),
  ...(a.target ? { target: a.target } : {}),
  ...(a.idle ? { idle: true } : {}),
  steps: a.steps,
  ...(a.background ? { background: true } : {}),
  ...(a.parentId ? { parentId: a.parentId } : {})
})

export function boardSummary(b: BoardState): CcBoardSummary {
  return {
    todos: b.todos.map((t) => ({ ...t })),
    agents: [...b.agents.values()].map(pubAgent),
    ...(b.moreAgents ? { moreAgents: b.moreAgents } : {})
  }
}

export const publicBoard = (b: BoardState, runId: string): CcBoard => ({ runId, ...boardSummary(b) })

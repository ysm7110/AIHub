// [cc/workroom] 작업실, pure parts (no electron, no fs, no runtime imports: tested with plain node, see
// scripts/workroom-core.test.mjs). Turns what main already knows about each room (its running run's progress log,
// 진행판 and waiting cards, its last ended run, a failed / cut-off last run) into the picture the 작업실 view, the room list marks and the header chip draw:
// one AI tree per room, how many AIs are in each of the five states, the "내 답 필요" and "문제" lists. Nothing here
// is guessed: a progress bar exists only when the AI wrote a to-do list, and a sub-agent shows only what the CLI
// reported about it. What only the screen knows (the "지금" line, folding) is in src/shared/workroomView.ts.
import type { CcEngine, CcLogEntry, CcSubAgent, CcTodo } from '../../shared/ipc/cc'
import type { CcWorkroom, CcWrNode, CcWrOutside, CcWrRoom, CcWrState, CcWrTodo, CcWrUi } from '../../shared/ipc/workroom'

// ---------- settings ----------

export interface WrConfig extends CcWrUi {
  maxIdleRooms: number
  /** a room whose work just ended stays listed this long (minutes; until the person looks at it) */
  recentDoneMinutes: number
  maxAgentsPerRoom: number
  /** 앱 밖 실행: a sub-agent that ended stays on its run's tree this long (minutes) */
  outsideDoneAgentMinutes: number
  /** agent name (lower case) -> icon key */
  agentIcons: Record<string, string>
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const num = (v: unknown, base: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(min, Math.min(max, v))) : base
const TEXT_MAX = 200

/** defaults = config/workroom.default.json, user = workroom.user.json (only the keys written there change). */
export function mergeConfig(defaults: unknown, user: unknown): WrConfig {
  const d = obj(defaults)
  const u = obj(user)
  const pick = (key: string): Obj => ({ ...obj(d[key]), ...obj(u[key]) })
  const v = pick('view')
  const o = pick('outside')
  // workroom.user.json written for the old side panel: its panel.wideAt still counts
  const oldWide = obj(u.panel).wideAt
  const text: Record<string, string> = {}
  for (const src of [obj(d.text), obj(u.text)]) {
    for (const [k, v] of Object.entries(src)) if (typeof v === 'string' && k.length <= 60) text[k] = v.slice(0, TEXT_MAX)
  }
  const one = (key: string, base: number, min: number, max: number): number => num(u[key] ?? d[key], base, min, max)
  const agentIcons: Record<string, string> = {}
  for (const src of [obj(d.agentIcons), obj(u.agentIcons)]) {
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === 'string' && k.length <= 80 && /^[a-z]{1,20}$/.test(v)) agentIcons[k.trim().toLowerCase()] = v
      else if (v === null || v === '') delete agentIcons[k.trim().toLowerCase()] // a person takes an icon away
    }
  }
  return {
    view: {
      wideAt: num(obj(u.view).wideAt ?? oldWide ?? v.wideAt, 560, 400, 4000),
      colMinWidth: num(v.colMinWidth, 340, 260, 1200),
      maxCols: num(v.maxCols, 3, 1, 6)
    },
    foldAt: one('foldAt', 3, 2, 40),
    pollSeconds: one('pollSeconds', 4, 2, 60),
    maxIdleRooms: one('maxIdleRooms', 0, 0, 200),
    recentDoneMinutes: one('recentDoneMinutes', 10, 0, 1440),
    maxAgentsPerRoom: one('maxAgentsPerRoom', 8, 1, 40),
    outsideDoneAgentMinutes: one('outsideDoneAgentMinutes', 30, 0, 1440),
    outside: { enabled: o.enabled !== false, pollSeconds: num(o.pollSeconds, 30, 10, 600) },
    agentIcons,
    text
  }
}

// ---------- wording ----------

const LINE_MAX = 120
const clip = (s: string, max = LINE_MAX): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** control letters, line / paragraph separators, zero-width and text-direction marks: never part of a one-line card */
// (code points, not a pattern: such letters written into a source file are easily lost or break the line)
const unseen = (c: number): boolean =>
  c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xad || c === 0x61c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff
/** words written by a person or read from a record outside the app, as one short plain line ('' = not a string) */
const clean = (s: unknown, max: number): string =>
  typeof s === 'string' ? clip(Array.from(s.slice(0, 4000), (ch) => (unseen(ch.charCodeAt(0)) ? ' ' : ch)).join(''), max) : ''
const TASK_MAX = 100

/** "{name} 도우미" + { name: 'Codex' } -> "Codex 도우미" (unknown places stay as they are) */
export function fill(tpl: string, vars: Record<string, string | number> = {}): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

type Text = (key: string, vars?: Record<string, string | number>) => string
const texter =
  (cfg: WrConfig): Text =>
  (key, vars) =>
    fill(cfg.text[key] ?? '', vars)

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'file_change'])
const AGENT_TOOLS = new Set(['Task', 'Agent'])
/** Codex item names of the progress log (src/main/codex/runner.ts): worded here, the rest by the caller's `plain` */
const ITEM_PLAIN: Record<string, string> = {
  command: '명령 실행',
  file_change: '파일 고치기',
  web_search: '웹 검색',
  todo_list: '할 일 목록 정리',
  notice: '알림 확인'
}
const HELPER_ENGINES = ['codex', 'claude', 'antigravity'] as const
type HelperEngine = (typeof HELPER_ENGINES)[number]

/** A tool call that asks another AI through the app's helper connection (방 도우미 = "aihub-room", the per-run
 *  server; "aihub-agents" = the older / outside-the-app name): Claude sees the tool as "mcp__aihub-room__ask_codex",
 *  Codex logs it as tool "mcp" + target "aihub-room.ask_claude", Antigravity as tool "call_mcp_tool" + target
 *  "aihub-room.ask_codex" (../antigravity/runner.ts toolTarget). */
export function helperOf(tool = '', target = ''): HelperEngine | null {
  const m =
    /^mcp__aihub-(?:agents|room)__ask_(codex|claude|antigravity)$/.exec(tool) ??
    (tool === 'mcp' || tool === 'call_mcp_tool'
      ? /^aihub-(?:agents|room)\.ask_(codex|claude|antigravity)$/.exec(target.trim())
      : null)
  return m ? (m[1] as HelperEngine) : null
}

/** The helper's prompt out of a log target (a one-line JSON summary of the call's input); '' = not readable. */
export function helperTask(target = ''): string {
  const m = /"prompt"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(target)
  if (!m) return ''
  return clip(m[1].replace(/\\n/g, ' ').replace(/\\(["\\/])/g, '$1').replace(/…$/, ''), 100)
}

/** "주의  (C:\\Users\\…\\qa\\README.md)" -> "주의 (README.md)": a search's folder in brackets keeps its last name only
 *  (the whole path says little in one line and makes the card long) */
const shortPaths = (s: string): string =>
  s.replace(/\s*\(((?:[A-Za-z]:)?[\\/][^()]*)\)/g, (_m, p: string) => ` (${p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p})`)

/** One tool call in easy words. plain = tool name -> what it does ("파일 읽기"), given by the caller. */
function doingTool(t: Text, plain: (tool: string) => string, tool = '', target = ''): string {
  const tg = clip(shortPaths(target), 70)
  if (AGENT_TOOLS.has(tool)) return t('doing.delegated')
  const helper = helperOf(tool, tg)
  if (helper) return t('doing.helperAsked', { name: t(`name.${helper}`) })
  const mcp = /^mcp__(.+?)__/.exec(tool)?.[1] ?? (tool === 'mcp' ? tg.split('.')[0] : '')
  if (mcp) return t('doing.mcp', { server: mcp })
  const label = ITEM_PLAIN[tool] ?? plain(tool)
  if (!label) return t('doing.generic')
  // a file tool's target is the file (its name only: the folders before it say little in one line)
  const shown = FILE_TOOLS.has(tool) && !tg.includes(',') ? (tg.split(/[\\/]/).pop() ?? tg) : shortPaths(tg)
  return shown ? t('doing.toolTarget', { label, target: shown }) : t('doing.tool', { label })
}

/** A tool call that has ended, as a thing done ("파일 고치기 · a.ts"); '' = a tool without easy words. */
function didTool(t: Text, plain: (tool: string) => string, tool = '', target = ''): string {
  const tg = clean(shortPaths(target), 70) // in-app log text is shown as words: no control or unseen letters
  if (AGENT_TOOLS.has(tool)) return t('did.delegated')
  const helper = helperOf(tool, tg)
  if (helper) return t('did.helperAsked', { name: t(`name.${helper}`) })
  const mcp = /^mcp__(.+?)__/.exec(tool)?.[1] ?? (tool === 'mcp' ? tg.split('.')[0] : '')
  if (mcp) return t('did.mcp', { server: clean(mcp, 40) })
  const label = ITEM_PLAIN[tool] ?? plain(tool)
  if (!label) return ''
  const shown = FILE_TOOLS.has(tool) && !tg.includes(',') ? (tg.split(/[\\/]/).pop() ?? tg) : shortPaths(tg)
  return shown ? t('did.toolTarget', { label, target: shown }) : t('did.tool', { label })
}

/** A card that would only say "일하는 중" (the same words as its state) or "생각하는 중" also says what was done
 *  last: "방금 한 일: 파일 고치기 · a.ts" / "생각하는 중 · 방금 한 일: …". Every other wording, and a card without
 *  such a step, stays as it is. */
function withLast(t: Text, text: string, did: string): string {
  const last = did ? t('doing.last', { did }) : ''
  if (!last) return text
  if (text === t('doing.generic')) return last
  if (text === t('doing.think')) return t('doing.withLast', { doing: text, last }) || text
  return text
}

/** the newest tool call of the log, when it has ended well (one that failed is not "한 일") */
function lastDid(t: Text, plain: (tool: string) => string, log: WrLogIn[]): string {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]
    if (e.kind !== 'tool' || e.status === 'running') continue
    return e.status === 'ok' ? didTool(t, plain, e.tool, e.target) : ''
  }
  return ''
}

// ---------- input ----------

export type WrLogIn = Pick<CcLogEntry, 'id' | 'at' | 'kind' | 'tool' | 'target' | 'status'>

export interface WrPendingIn {
  requestId: string
  /** absent = a tool approval */
  kind?: 'tool' | 'question' | 'plan' | 'external'
  /** the tool that asks (absent = not known) */
  tool?: string
  summary: string
  /** when the card appeared (ms since the run started; absent = not known) */
  at?: number
}

/** the first line of something a person sent (cut by the caller: src/shared/workroomView.ts firstLine) + how many
 *  files came with it */
export interface WrAskIn {
  line: string
  images?: number
  files?: number
}

export interface WrRunIn {
  /** epoch ms */
  startedAt: number
  /** 맡긴 일: what the person said to start this run; when the app started it by itself (정리하기, 캐시 유지, 검토
   *  뒤 자동 수정) the room's request before it, if any */
  ask?: WrAskIn
  /** the newest thing the person sent while the run was going on (the card's tooltip only) */
  more?: WrAskIn
  pending: WrPendingIn[]
  log: WrLogIn[]
  todos: CcTodo[]
  agents: CcSubAgent[]
  moreAgents?: number
  /** the app's "오래 멈춘 작업" rule holds for this run now: when it last showed movement (epoch ms) */
  quietSince?: number
}

export interface WrRoomIn {
  id: string
  name: string
  engine: CcEngine
  updatedAt: number
  /** the room has a conversation (it was called before) */
  hasSession?: boolean
  /** the room's last run was cut off by the app closing (its notice is still open) */
  interrupted?: boolean
  /** before this app session: the room's conversation ends with an error (shown as resting, not as "완료") */
  pastFailed?: boolean
  /** the room's last run ended with an error and the person has not looked yet */
  fail?: { at: number; reason: string }
  run?: WrRunIn
  /** the room's last run of this app session, once it ended (kept so its finished AIs stay on the picture) */
  /** seen = the person looked at the room since that run ended */
  last?: { run: WrRunIn; endedAt: number; stopped?: boolean; failed?: boolean; seen?: boolean }
}

export interface WrOpts {
  cfg: WrConfig
  now: number
  /** tool name -> easy Korean for what it does ("파일 읽기"); '' = unknown */
  plain: (tool: string) => string
}

// ---------- one room ----------

/** 할 일 n/m: only when the AI wrote a list. */
export function progressOf(todos: CcTodo[]): { done: number; total: number } | undefined {
  if (!todos.length) return undefined
  return { done: todos.filter((x) => x.status === 'done').length, total: todos.length }
}

/** the to-do item being worked on now ('' = none, or everything is done) */
export function todoNow(todos: CcTodo[]): string {
  const a = todos.find((x) => x.status === 'active')
  return a ? clean(a.activeText, TASK_MAX) || clean(a.text, TASK_MAX) : ''
}

/** 맡긴 일 in one line: the words; when only files were sent, "사진 2장 첨부" / "파일 1개 첨부"; '' = nothing to say. */
export function askText(cfg: WrConfig, a: WrAskIn | undefined): string {
  if (!a) return ''
  const line = clean(a.line, TASK_MAX)
  if (line) return line
  const t = texter(cfg)
  const images = num(a.images, 0, 0, 99)
  const files = num(a.files, 0, 0, 99)
  if (images && files) return t('task.imagesFiles', { images, files })
  return images ? t('task.images', { n: images }) : files ? t('task.files', { n: files }) : ''
}

const hasKo = (s: string): boolean => /[가-힣]/.test(s)

export function waitText(t: Text, plain: (tool: string) => string, p: WrPendingIn): string {
  const kind = p.kind ?? 'tool'
  if (kind === 'question') return t('wait.question')
  if (kind === 'plan') return t('wait.plan')
  if (kind === 'external') return t('wait.external') || '외부 도구 승인을 기다려요'
  const summary = clip(p.summary, 80)
  // the AI mostly writes its summary in English: say what the tool does in easy words instead (a file name stays)
  const label = p.tool ? (ITEM_PLAIN[p.tool] ?? plain(p.tool)) : ''
  const shown = hasKo(summary) || !label ? summary : summary && !/\s/.test(summary) ? `${label} · ${summary.split(/[\\/]/).pop() ?? summary}` : label
  return shown ? t('wait.tool', { summary: shown }) : t('wait.toolPlain')
}

const sameStart = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/…$/, '').slice(0, 40)

/** The sub-agent whose tool call a waiting approval card belongs to (the card's summary is that call's summary);
 *  undefined = the room's own AI asks. */
function pendingAgent(agents: CcSubAgent[], p: WrPendingIn): CcSubAgent | undefined {
  if ((p.kind ?? 'tool') !== 'tool') return undefined
  const key = sameStart(p.summary)
  if (!key) return undefined
  return agents.find((a) => a.status === 'running' && !a.idle && (!p.tool || !a.tool || a.tool === p.tool) && sameStart(a.target ?? '') === key)
}

/** approval cards split: the ones a listed sub-agent waits for (by agent id) and the room's own */
function splitPending(run: WrRunIn, max: number): { byAgent: Map<string, WrPendingIn>; own: WrPendingIn[] } {
  const shown = pickAgents(run.agents, max)
  const byAgent = new Map<string, WrPendingIn>()
  const own: WrPendingIn[] = []
  for (const p of run.pending) {
    const a = pendingAgent(shown, p)
    if (a && !byAgent.has(a.id)) byAgent.set(a.id, p)
    else own.push(p)
  }
  return { byAgent, own }
}

/** built-in agent types have English names ("general-purpose"): shown in Korean when the settings know them */
const agentName = (t: Text, a: CcSubAgent): string => clip((a.type && t(`agentType.${a.type.trim().toLowerCase()}`)) || a.type || t('name.agent'), 40)

/** what the room's own AI is doing: its newest step that is still going on (+ when that step began) */
function mainDoing(t: Text, plain: (tool: string) => string, run: WrRunIn): { text: string; since: number } {
  const log = run.log
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]
    if (e.status !== 'running' || e.kind === 'permission') continue
    const since = run.startedAt + e.at
    if (e.kind === 'tool') return { text: withLast(t, doingTool(t, plain, e.tool, e.target), lastDid(t, plain, log)), since }
    if (e.kind === 'think') return { text: withLast(t, t('doing.think'), lastDid(t, plain, log)), since }
    if (e.kind === 'write' || e.kind === 'compact' || e.kind === 'input' || e.kind === 'start') return { text: t(`doing.${e.kind}`), since }
  }
  // between two steps: since the last thing it did
  return { text: withLast(t, t('doing.generic'), lastDid(t, plain, log)), since: run.startedAt + (log.length ? log[log.length - 1].at : 0) }
}

/** Helpers the room's own AI asked: every call still going on, and for a helper with none going on its last call.
 *  ended = the run is over (nothing works any more, and a failed call is no longer a problem to look at). */
function helperNodes(t: Text, run: WrRunIn, ended: boolean): CcWrNode[] {
  const calls = run.log
    .filter((e) => e.kind === 'tool')
    .map((e) => ({ e, engine: helperOf(e.tool, e.target ?? '') }))
    .filter((c): c is { e: WrLogIn; engine: HelperEngine } => !!c.engine)
  const out: CcWrNode[] = []
  for (const engine of HELPER_ENGINES) {
    const mine = calls.filter((c) => c.engine === engine)
    const live = ended ? [] : mine.filter((c) => c.e.status === 'running')
    for (const { e } of live.length ? live : mine.slice(-1)) {
      const going = !ended && e.status === 'running'
      const failed = e.status === 'error'
      const task = helperTask(e.target)
      const at = run.startedAt + e.at
      out.push({
        id: `h:${e.id}`,
        kind: 'helper',
        engine,
        name: t('name.helper', { name: t(`name.${engine}`) }),
        // "완료" only for a call that was answered: one that failed or was cut off just rests
        state: going ? 'work' : failed && !ended ? 'error' : e.status === 'ok' ? 'done' : 'ready',
        text: going ? t('doing.helper') : t(failed ? 'helper.error' : e.status === 'running' ? 'agent.stopped' : 'helper.ok'),
        ...(task ? { task } : {}),
        ...(going ? { startedAt: at, since: at } : failed && !ended ? { since: at } : {}),
        children: []
      })
    }
  }
  return out.sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)))
}

/** Sub-agents to list: the ones working first, then the ones that ended last; kept in the order they started. */
export function pickAgents(agents: CcSubAgent[], max: number): CcSubAgent[] {
  if (agents.length <= max) return agents
  const ranked = [...agents].sort(
    (a, b) =>
      Number(b.status === 'running') - Number(a.status === 'running') ||
      (a.status === 'running' ? b.startedAt - a.startedAt : (b.endedAt ?? 0) - (a.endedAt ?? 0))
  )
  const keep = new Set(ranked.slice(0, max))
  return agents.filter((a) => keep.has(a))
}

function agentNode(t: Text, o: WrOpts, engine: CcEngine, run: WrRunIn, a: CcSubAgent, ended: boolean, waiting?: WrPendingIn): CcWrNode {
  if (waiting && !ended) {
    // its tool call waits for the person's approval (the card is in the room)
    const icon = a.type ? o.cfg.agentIcons[a.type.trim().toLowerCase()] : undefined
    return {
      id: a.id,
      kind: 'agent',
      engine,
      ...(icon ? { icon } : {}),
      name: agentName(t, a),
      state: 'wait',
      text: waitText(t, o.plain, waiting),
      ...(a.name ? { task: clip(a.name, 100) } : {}),
      startedAt: run.startedAt + a.startedAt,
      since: run.startedAt + (waiting.at ?? a.startedAt),
      children: []
    }
  }
  const going = !ended && a.status === 'running'
  const failed = !ended && a.status === 'error'
  const text = going
    ? a.idle
      ? // its last tool call stays known while it thinks
        withLast(t, t('doing.think'), a.tool ? didTool(t, o.plain, a.tool, a.target) : '')
      : a.tool
        ? doingTool(t, o.plain, a.tool, a.target)
        : t('doing.agentStart')
    : t(`agent.${a.status === 'running' ? 'stopped' : a.status}`)
  // the only thing known about a helper a sub-agent asked: that the call is going on now
  const helper = going && !a.idle ? helperOf(a.tool, a.target ?? '') : null
  const start = run.startedAt + a.startedAt
  const icon = a.type ? o.cfg.agentIcons[a.type.trim().toLowerCase()] : undefined
  return {
    id: a.id,
    kind: 'agent',
    engine,
    ...(icon ? { icon } : {}),
    name: agentName(t, a),
    // "완료" only when it finished its work: after the run, one that failed or was stopped just rests
    state: going ? 'work' : failed ? 'error' : a.status === 'ok' ? 'done' : 'ready',
    text,
    ...(a.name ? { task: clip(a.name, 100) } : {}),
    // its steps have no times of their own: "N분째" counts from when it was started
    ...(going ? { startedAt: start, since: start } : failed ? { since: run.startedAt + (a.endedAt ?? a.startedAt) } : {}),
    children: helper
      ? [
          {
            id: `h:${a.id}`,
            kind: 'helper',
            engine: helper,
            name: t('name.helper', { name: t(`name.${helper}`) }),
            state: 'work',
            text: t('doing.helper'),
            children: []
          }
        ]
      : []
  }
}

const zero = (): Record<CcWrState, number> => ({ work: 0, wait: 0, error: 0, ready: 0, done: 0 })

export function countStates(root: CcWrNode): Record<CcWrState, number> {
  const c = zero()
  const walk = (n: CcWrNode): void => {
    c[n.state]++
    n.children.forEach(walk)
  }
  walk(root)
  return c
}

/** error > wait > work > done > ready */
export const worstState = (c: Record<CcWrState, number>): CcWrState =>
  c.error ? 'error' : c.wait ? 'wait' : c.work ? 'work' : c.done ? 'done' : 'ready'

/** nobody of the room works, waits or has a problem */
export const resting = (s: CcWrState): boolean => s === 'done' || s === 'ready'

/** the tree under the room's AI: a sub-agent under the one that started it (under the room's AI when that one is
 *  not listed), then the helpers the room's AI asked */
function addBranches(t: Text, o: WrOpts, root: CcWrNode, run: WrRunIn, ended: boolean, waiting?: Map<string, WrPendingIn>): number {
  const shown = pickAgents(run.agents, o.cfg.maxAgentsPerRoom)
  const nodes = new Map(shown.map((a) => [a.id, agentNode(t, o, root.engine, run, a, ended, waiting?.get(a.id))]))
  for (const a of shown) {
    const parent = (a.parentId && a.parentId !== a.id && nodes.get(a.parentId)) || root
    parent.children.push(nodes.get(a.id) as CcWrNode)
  }
  root.children.push(...helperNodes(t, run, ended))
  return run.agents.length - shown.length + Math.max(0, run.moreAgents ?? 0)
}

export function buildRoom(r: WrRoomIn, o: WrOpts): CcWrRoom {
  const t = texter(o.cfg)
  const root: CcWrNode = { id: r.id, kind: 'main', engine: r.engine, name: t(`name.${r.engine}`), state: 'ready', text: t('ready.none'), children: [] }
  let moreAgents = 0
  const run = r.run
  if (run) {
    const { byAgent, own } = splitPending(run, o.cfg.maxAgentsPerRoom)
    if (own.length) {
      const p = own[0]
      root.state = 'wait'
      root.text = waitText(t, o.plain, p) + (own.length > 1 ? t('wait.more', { n: own.length - 1 }) : '')
      root.since = run.startedAt + (p.at ?? 0)
    } else {
      const d = mainDoing(t, o.plain, run)
      root.state = 'work'
      root.text = d.text
      root.startedAt = run.startedAt
      root.since = d.since
      if (run.quietSince !== undefined) root.quietSince = run.quietSince
    }
    const progress = progressOf(run.todos)
    if (progress) {
      const now = todoNow(run.todos)
      root.progress = now ? { ...progress, now } : progress
    }
    moreAgents = addBranches(t, o, root, run, false, byAgent)
  } else {
    if (r.fail) {
      root.state = 'error'
      const reason = clip(r.fail.reason, 100)
      root.text = reason ? t('error.failed', { reason }) : t('error.failedPlain')
      root.since = r.fail.at
    } else if (r.interrupted) {
      root.state = 'error'
      root.text = t('error.interrupted')
    } else if (r.last?.failed) {
      // the person already went to look at the failed run: no longer a problem to show, but it did not finish either
      root.state = 'ready'
      root.text = t('ready.failedSeen')
    } else if (r.last) {
      root.state = r.last.stopped ? 'ready' : 'done'
      root.text = t(r.last.stopped ? 'done.stopped' : 'done.ok')
    } else if (r.pastFailed) {
      root.state = 'ready'
      root.text = t('ready.failedSeen')
    } else if (r.hasSession) {
      root.state = 'done'
      root.text = t('done.past')
    }
    if (r.last) {
      const progress = progressOf(r.last.run.todos)
      if (progress) root.progress = progress
      moreAgents = addBranches(t, o, root, r.last.run, true)
    }
  }
  // 맡긴 일: on the card only (never in the "내 답 필요" / "문제" lists); stays after the run ended
  const asked = run ?? r.last?.run
  const task = askText(o.cfg, asked?.ask)
  if (task) {
    root.task = task
    const more = askText(o.cfg, asked?.more)
    if (more) root.taskMore = more
  }
  const counts = countStates(root)
  return {
    roomId: r.id,
    engine: r.engine,
    name: r.name,
    counts,
    state: worstState(counts),
    root,
    ...(moreAgents > 0 ? { moreAgents } : {})
  }
}

// ---------- the whole picture ----------

const TODO_PER_ROOM = 5

/** "내 답 필요": every waiting card of the room (answered only on the card in the room). */
export function waitsOf(r: WrRoomIn, room: CcWrRoom, o: WrOpts): CcWrTodo[] {
  const t = texter(o.cfg)
  const shown = r.run ? pickAgents(r.run.agents, o.cfg.maxAgentsPerRoom) : []
  return (r.run?.pending ?? []).slice(0, TODO_PER_ROOM).map((p) => {
    const agent = pendingAgent(shown, p)
    return {
      id: `p:${p.requestId}`,
      roomId: r.id,
      engine: r.engine,
      roomName: r.name,
      who: agent ? agentName(t, agent) : room.root.name,
      state: 'wait' as const,
      text: waitText(t, o.plain, p)
    }
  })
}

/** "문제": every AI of the room in the 문제 생김 state (the room's AI whose last run failed / was cut off, a
 *  sub-agent or helper that failed while the run still goes on). */
export function problemsOf(room: CcWrRoom): CcWrTodo[] {
  const out: CcWrTodo[] = []
  const walk = (n: CcWrNode): void => {
    if (n.state === 'error' && out.length < TODO_PER_ROOM) {
      out.push({ id: `e:${room.roomId}/${n.id}`, roomId: room.roomId, engine: room.engine, roomName: room.name, who: n.name, state: 'error', text: n.text })
    }
    n.children.forEach(walk)
  }
  walk(room.root)
  return out
}

export function buildWorkroom(input: WrRoomIn[], o: WrOpts): CcWorkroom {
  const built = input.map((r) => ({ r, room: buildRoom(r, o) }))
  // rooms where something goes on first (newest first; a row does not move when it only changes between working and
  // waiting), then resting rooms by last use
  const at = (r: WrRoomIn): number => r.run?.startedAt ?? r.fail?.at ?? 0
  // a resting room whose work ended a moment ago and was not looked at yet: stays listed so its end can be seen
  const recentMs = o.cfg.recentDoneMinutes * 60_000
  const recent = (r: WrRoomIn): number => (r.last && !r.last.seen && o.now - r.last.endedAt < recentMs ? r.last.endedAt : 0)
  built.sort(
    (a, b) =>
      Number(resting(a.room.state)) - Number(resting(b.room.state)) ||
      (resting(a.room.state) ? recent(b.r) - recent(a.r) : at(b.r) - at(a.r)) ||
      b.r.updatedAt - a.r.updatedAt ||
      (a.r.id < b.r.id ? -1 : 1)
  )
  const busy = built.filter((x) => !resting(x.room.state))
  const idle = built.filter((x) => resting(x.room.state))
  const old = idle.filter((x) => !recent(x.r))
  // which resting rooms are drawn is the screen's choice (src/shared/workroomView.ts shownRooms): every room is
  // sent, with the ids of the ones hidden at first
  const ui: CcWrUi = { view: o.cfg.view, foldAt: o.cfg.foldAt, pollSeconds: o.cfg.pollSeconds, outside: o.cfg.outside, text: o.cfg.text }
  return {
    at: o.now,
    working: busy.reduce((n, x) => n + x.room.counts.work, 0),
    waits: busy.flatMap((x) => waitsOf(x.r, x.room, o)),
    problems: busy.flatMap((x) => problemsOf(x.room)),
    rooms: [...busy, ...idle].map((x) => x.room),
    idleHidden: old.filter((x, i) => i >= o.cfg.maxIdleRooms).map((x) => x.r.id),
    recentDone: idle.filter((x) => recent(x.r) > 0).map((x) => x.r.id),
    ui
  }
}

// ---------- 앱 밖 실행 ----------

export interface WrOutsideIn {
  key: string
  name: string
  state: 'running' | 'done' | 'stalled'
  /** the newest session was run by a room of the app (already listed as that room) */
  hubRoom: boolean
  /** real work folder ('' = unknown) */
  folder?: string
  /** entrypoint of the record ('' = unknown) */
  via?: string
  /** last write of the newest session (epoch ms) */
  lastAt?: number
  /** its sub-agents (자동 실행 보기 data) */
  agents?: WrOutsideAgent[]
  /** 맡긴 일: the first line of what the person asked in the newest session (CcWatchFolder.ask; absent = not found) */
  ask?: string
  /** its newest tool in easy words, "파일 고치기 중 · report.md" (CcWatchFolder.doing; absent = not known) */
  doing?: string
}

export interface WrOutsideAgent {
  id: string
  type: string
  desc: string
  state: 'running' | 'done' | 'stalled'
  lastAt: number
}

/** entrypoint -> text key of the place it runs in */
export function placeKey(via: string | undefined): string {
  const v = (via ?? '').toLowerCase()
  if (v === 'cli') return 'place.terminal'
  if (v.includes('vscode')) return 'place.vscode'
  if (v.includes('jetbrains') || v.includes('intellij')) return 'place.jetbrains'
  if (v.includes('desktop')) return 'place.desktop'
  if (v.startsWith('sdk')) return 'place.sdk'
  return 'place.unknown'
}

const OUTSIDE_MAX = 8

const OUTSIDE_AGENTS_MAX = 8
/** shown on the tree as working (a quiet one too, with "오래 소식이 없어요") */
const busy = (s: WrOutsideAgent['state']): boolean => s !== 'done'
/** keeps a run whose own Claude ended on the list: only an agent that really still writes (a quiet one may have
 *  been killed without its end mark) */
const keepsRun = (a: WrOutsideAgent): boolean => a.state === 'running'

/** the outside run's tree: its own Claude + the sub-agents working now (and those that ended a short while ago) */
function outsideTree(f: WrOutsideIn, cfg: WrConfig, t: Text, now: number, head: { place: string; text: string }): CcWrRoom {
  const working = (f.agents ?? []).filter((a) => busy(a.state))
  const ended = (f.agents ?? []).filter((a) => !busy(a.state) && now - a.lastAt < cfg.outsideDoneAgentMinutes * 60_000)
  const kids: CcWrNode[] = [...working, ...ended].slice(0, OUTSIDE_AGENTS_MAX).map((a) => {
    const icon = a.type ? cfg.agentIcons[a.type.trim().toLowerCase()] : undefined
    return {
      id: a.id,
      kind: 'agent',
      engine: 'claude',
      ...(icon ? { icon } : {}),
      name: agentName(t, { type: a.type } as CcSubAgent),
      state: busy(a.state) ? 'work' : 'done',
      text: t(a.state === 'running' ? 'outside.work' : a.state === 'stalled' ? 'outside.stalled' : 'agent.ok'),
      ...(a.desc ? { task: clip(a.desc, 100) } : {}),
      ...(a.state === 'stalled' ? { quietSince: a.lastAt } : {}),
      children: []
    }
  })
  // (the folder's newest session may be a room of the app: then only agents of an earlier outside session are shown)
  const mainBusy = !f.hubRoom && f.state !== 'done'
  const root: CcWrNode = {
    id: `out:${f.key}`,
    kind: 'main',
    engine: 'claude',
    name: `${t('name.claude')} · ${head.place}`,
    // its own turn ended but it handed work to sub-agents that still run: it waits for them (not for the person);
    // everything ended a short while ago: done
    state: mainBusy ? 'work' : working.some(keepsRun) ? 'ready' : 'done',
    text: head.text,
    // (a record written outside the app: one plain line, cut. Not the app room's own request when the newest
    // session is a room's)
    ...(!f.hubRoom && clean(f.ask, TASK_MAX) ? { task: clean(f.ask, TASK_MAX) } : {}),
    ...(f.state === 'stalled' && f.lastAt ? { quietSince: f.lastAt } : {}),
    children: kids
  }
  const counts: Record<CcWrState, number> = { work: 0, wait: 0, error: 0, ready: 0, done: 0 }
  for (const n of [root, ...kids]) counts[n.state]++
  const more = working.length + ended.length - kids.length
  return {
    roomId: root.id,
    engine: 'claude',
    name: clip(f.name, 60),
    counts,
    state: counts.work ? 'work' : counts.ready ? 'ready' : 'done',
    root,
    ...(more > 0 ? { moreAgents: more } : {})
  }
}

/** Runs outside the app that are going on (or quiet for long) now, or whose sub-agents still work: that they run,
 *  what each sub-agent was asked, and (when 자동 실행 보기 could read them) the first line of what the person asked
 *  and the newest tool in easy words. A run that is quiet for long keeps saying so. */
export function outsideRows(folders: WrOutsideIn[], cfg: WrConfig, now = Date.now()): CcWrOutside[] {
  if (!cfg.outside.enabled) return []
  const t = texter(cfg)
  const doneMs = cfg.outsideDoneAgentMinutes * 60_000
  // a run whose sub-agents ended a short while ago stays (outsideDoneAgentMinutes), so their "완료" can be seen even
  // after everything ended; a run without such agents leaves at once (자동 실행 보기 lists it)
  const endedRecently = (f: WrOutsideIn): boolean => (f.agents ?? []).some((a) => a.lastAt > now - doneMs)
  return folders
    .filter((f) => (!f.hubRoom && f.state !== 'done') || (f.agents ?? []).some(keepsRun) || endedRecently(f))
    .slice(0, OUTSIDE_MAX)
    .map((f) => {
      const place = t(placeKey(f.via)) || t('place.unknown')
      const mainBusy = !f.hubRoom && f.state !== 'done'
      // "일하는 중" says the same as the card's state: the newest tool instead, when it is known
      const doing = mainBusy && f.state === 'running' ? clean(f.doing, LINE_MAX) : ''
      const text =
        doing ||
        t(
          mainBusy
            ? f.state === 'running'
              ? 'outside.work'
              : 'outside.stalled'
            : (f.agents ?? []).some(keepsRun)
              ? 'outside.waitAgents'
              : 'outside.done'
        )
      const name = clip(f.name, 60)
      return {
        key: f.key,
        name,
        place,
        // whole path for the hover text (the record's cwd is already at most 400 characters: watchCore lineCwd)
        folder: f.folder ?? '',
        quiet: f.state === 'stalled',
        text,
        tree: outsideTree(f, cfg, t, now, { place, text: `${t('outside.folder', { folder: name })} · ${text}` })
      }
    })
}

// [cc/ext] 외부 도구 연동, the app's side (docs/plans/2026-12-25-external-tools.md, stage 1A: Unity in Claude / Codex rooms).
//  - planExt(): once per run, by both runners: what it gets (relay server, one-time ticket, AI hint), which direct servers
//    are off for it, or why it must not start
//  - the approval card of a change: a kind 'external' entry of run.pending, answered on the card in the room only
//  - cc:ext* IPC: the renderer sends a room id and a switch; folder, project, permission and program are looked up here
// Rules: ./gateCore.ts · the gate: ./hub.ts · pipe: ./pipe.ts · Unity: ./servers/ · relay: resources/aihub-tools-mcp.cjs
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/external-tools.default.json'
import { EXT_SERVER_IDS, type CcPermission, type CcRoom, type ExtCardInfo, type ExtMenuPickResult, type ExtMenuRow, type ExtMenusStatus, type ExtMenusView, type ExtRoomView, type ExtServerId, type ExtTestResult } from '../../shared/ipc'
import * as rooms from '../claudeCode/rooms'
import { emitRoom, logAdd, persist, resolvePending, runs, send, type Run } from '../claudeCode/runCore'
import { paths as helperPaths } from '../claudeCode/subagents'
import { hubEvents } from '../events'
import { bindExtSide } from '../claudeCode/unity'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { directServers } from './direct'
import { Tickets, accessOf, claudeServerPart, extRunOk, type DirectServers, type ExtAccess } from './gateCore'
import { ExtHub, type CardAnswer, type ExtSession } from './hub'
import { ExtPipe } from './pipe'
import { EXT_SCRIPT, EXT_SERVER, EXT_TOOL_PREFIX, extToolNames, type ExtPaths, type ExtSecret } from './serverCore'
import { HIDDEN_RE, quoted } from './servers/toolCore'
import { MENU_PATH_MAX } from './servers/unityCore'
import {
  disposeUnityLinks,
  restUnityLinks,
  roomFolder,
  settleUnityLink,
  unityLink,
  unityLinkState,
  unityLinksUsed,
  unityNotReady,
  unityProgram,
  unityProject,
  unityProjectKey,
  unitySeenReady
} from './servers/unity'
import { menusIn, scanMenus, stateOf, type MenuCode, type TwiceCode } from './servers/unityMenus'
import * as store from './store'

const UNITY: ExtServerId = 'unity'
const ANSWER_MS = 5 * 60_000
const NO_ANSWER = '5분 동안 답이 없어 자동으로 거절됐어요. 바뀐 것은 없어요. 사용자에게 알리고, 필요하면 다시 요청해도 되는지 물어보세요.'

// ---------- wording (labels and the AI hint only) ----------

function userLabels(): Record<string, unknown> {
  try {
    const p = join(app.getPath('userData'), 'external-tools.user.json')
    if (!existsSync(p) || statSync(p).size > 256 * 1024) return {}
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as { labels?: unknown }
    return j?.labels && typeof j.labels === 'object' ? (j.labels as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function label(tool: string): string {
  const plain = (defaults.labels as Record<string, string>)[tool] ?? tool
  const own = userLabels()[tool]
  // the person's own word stands beside the real one: a card must always say what kind of change it is
  if (typeof own === 'string' && own.trim() && own.length <= 40 && !HIDDEN_RE.test(own) && own.trim() !== plain) return `${own.trim()} (${plain})`
  return plain
}

const lead = (project: string, access: ExtAccess): string =>
  [...defaults.hint, ...(access === 'read' ? defaults.hintRead : defaults.hintAsk)].join('\n').replace(/\{project\}/g, () => project)

// ---------- the gate ----------

const sendView = (roomId: string): void => {
  void viewOf(roomId)
    .then((view) => {
      const w = getMainWindow()
      if (view && w && !w.isDestroyed()) w.webContents.send('cc:extChanged', { roomId, view })
    })
    .catch(() => undefined)
}
const projectChanged = (key: string): void => {
  if (closed) return
  try {
    for (const id of store.roomsOfProject(UNITY, key)) sendView(id)
  } catch {
    /* the database is closing */
  }
}

const LEVEL: CcPermission[] = ['read', 'ask', 'edit']
const lowest = (a: CcPermission, b: CcPermission): CcPermission => (LEVEL.indexOf(a) <= LEVEL.indexOf(b) ? a : b)

/** run id -> the run that got tools */
const active = new Map<string, ExtSession>()
/** may a run use this project right now? (only then a lost connection is opened again by itself) */
function wanted(key: string): boolean {
  if (closed) return false
  try {
    return [...active.values()].some((s) => {
      if (s.project !== key) return false
      const run = runs.get(s.roomId)
      const room = rooms.getRoom(s.roomId)
      if (run?.runId !== s.runId || run.stopping || !room) return false
      const row = store.getRow(s.roomId, s.serverId)
      return row.on && !row.blocked && row.project === key && unityProject(room.cwd)?.key === key
    })
  } catch {
    return false // the database is closing
  }
}
/** room id -> its running [연결 테스트] */
const testing = new Map<string, AbortController>()
/** room id -> its menu list that is being read */
const listing = new Map<string, AbortController>()
/** The room was switched off, blocked or moved: what waits is given up, and nothing is opened again for it. */
function letGo(roomId: string, test: boolean): void {
  hub.withdraw(roomId)
  if (test) {
    testing.get(roomId)?.abort()
    listing.get(roomId)?.abort()
  }
  for (const s of active.values()) if (s.roomId === roomId) settleUnityLink(s.project)
}

const tickets = new Tickets<ExtSession>()
let closed = false

const hub = new ExtHub({
  now: (s) => {
    const run = runs.get(s.roomId)
    const room = rooms.getRoom(s.roomId)
    const row = store.getRow(s.roomId, s.serverId)
    const live = !closed && !!room && run?.runId === s.runId && !run.stopping
    return {
      roomName: room?.name ?? '',
      state: {
        live,
        ceiling: s.ceiling,
        sameProject: !!room && row.project === s.project && unityProject(room.cwd)?.folder === s.target,
        now: {
          on: row.on,
          blocked: row.blocked,
          // the lowest since the run was made: lowering the room counts at once, raising it from the next message
          permission: room && run ? lowest(room.permission, run.extPermission) : 'read',
          planMode: !!run?.planMode
        }
      }
    }
  },
  link: (s) => unityLink(s.target, s.project, projectChanged, wanted),
  program: () => unityProgram,
  label,
  ask: askCard,
  record: (r) =>
    store.addCall({
      roomId: r.session.roomId,
      runId: r.session.runId,
      ai: r.session.ai,
      serverId: r.session.serverId,
      project: r.session.project,
      tool: r.tool,
      kind: r.kind,
      decision: r.decision,
      outcome: r.outcome,
      reason: r.reason,
      ms: r.ms
    }),
  stillPlaying: tellStillPlaying,
  lockChanged: projectChanged
})

/** One line in the room: the game its AI started goes on (it is never stopped by the app: ./hub.ts tellPlaying). */
function tellStillPlaying(s: ExtSession, sure: boolean): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  persist(s.roomId, 'system', sure ? defaults.play.still : defaults.play.maybe)
}

const pipe = new ExtPipe<ExtSession>({
  redeem: (t) => tickets.redeem(t, Date.now()),
  list: (s) => hub.list(s),
  call: (s, tool, args, signal) => hub.call(s, tool, args, signal)
})

/** The approval card. Refused: no answer in 5 minutes, stop, room deleted, relay gone, app quit. */
function askCard(s: ExtSession, tool: string, ext: ExtCardInfo, signal: AbortSignal): Promise<CardAnswer> {
  const run = runs.get(s.roomId)
  if (closed || !run || run.runId !== s.runId || run.stopping || !run.human || signal.aborted) return Promise.resolve({ ok: false, why: 'cancelled' })
  return new Promise((resolve) => {
    const requestId = randomUUID()
    const toolName = `${EXT_TOOL_PREFIX}${tool}`
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      resolvePending(run, requestId, 'deny', NO_ANSWER)
    }, ANSWER_MS)
    const taken = (): void => resolvePending(run, requestId, 'cancelled')
    signal.addEventListener('abort', taken, { once: true })
    const request = { requestId, toolName, kind: 'external' as const, summary: `${ext.program} · ${ext.action}`, ext }
    run.pending.set(requestId, {
      request,
      kind: 'external',
      resolve: (r) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', taken)
        if (r.behavior === 'allow') resolve({ ok: true })
        else resolve({ ok: false, why: timedOut ? 'no-answer' : run.stopping || signal.aborted ? 'cancelled' : 'denied', text: r.message })
      }
    })
    try {
      const le = logAdd(run, 'permission', { tool: toolName, target: request.summary, status: 'running' })
      if (le) run.permEntries.set(requestId, le)
      send({ roomId: run.roomId, type: 'permission', request })
      // like question / plan cards: other areas only learn that something waits
      hubEvents.emit('cc:permission', { roomId: run.roomId, requestId, toolName, summary: '', kind: 'external' })
    } catch {
      // the card is in run.pending all the same: it is answered, or ends after 5 minutes
    }
  })
}

/** Cards of a room that was switched off or blocked are taken back at once. */
function refuseCards(roomId: string, why: string): void {
  const run = runs.get(roomId)
  if (!run) return
  for (const [id, p] of [...run.pending]) if (p.kind === 'external') resolvePending(run, id, 'deny', why)
}

// ---------- one run ----------

export interface ExtRun {
  paths: ExtPaths
  secret: ExtSecret
  /** bare tool names of this run */
  tools: string[]
  lead: string
}

/** the same reason is told once per room in this app session */
const told = new Set<string>()

export interface ExtPlan {
  /** what this run gets; absent = no external tools */
  ext?: ExtRun
  /** servers of the person's settings that are off for this run */
  off: string[]
  /** the run must not start: a direct way around the gate cannot be closed for certain (plain Korean, what to do) */
  stop?: string
}

const UNSURE: DirectServers = { off: [], sure: false, taken: false, oursOff: false }
const lookDirect = (room: CcRoom): DirectServers => {
  try {
    return directServers(room)
  } catch {
    return UNSURE
  }
}

/**
 * Decided ONCE per run, for the tools and for the direct servers alike. A room without the switch and without a block is
 * left alone: only a server with OUR name is kept off, like aihub-room.
 */
export async function planExt(run: Run, room: CcRoom): Promise<ExtPlan> {
  const guarded = extGuarded(room.id)
  run.extGuard = guarded
  const d = lookDirect(room)
  if (!guarded) {
    run.extStart = d
    if (d.oursOff && run.human) tellNameTaken(room)
    return { off: d.oursOff ? [EXT_SERVER] : [] }
  }
  if (!d.sure) {
    const cli = room.engine === 'codex' ? 'Codex' : 'Claude Code'
    return {
      off: [],
      stop: `이 방은 Unity 를 승인 카드로만 쓰게 해 두었는데, ${cli} 설정에 직접 등록된 Unity 연결을 확실히 끌 수 없어서 시작하지 않았어요. ${cli} 설정에서 그 Unity 연결을 지우거나(설정 파일이 깨졌다면 고치거나), 이 방의 Unity 창에서 스위치와 차단을 끈 뒤 다시 보내 주세요.`
    }
  }
  const ext = await prepareExt(run, room, d).catch(() => undefined)
  if (!ext && d.oursOff && run.human && !store.getRow(room.id, UNITY).on) tellNameTaken(room) // else prepareExt said it
  return { ...(ext ? { ext } : {}), off: [...d.off, ...(d.oursOff && !ext ? [EXT_SERVER] : [])] }
}

/** A server of the person's own settings that has our name is off in every run: said once, else it is a riddle. */
function tellNameTaken(room: CcRoom): void {
  const key = `${room.id}\nname`
  if (told.has(key)) return
  told.add(key)
  const cli = room.engine === 'codex' ? 'Codex' : 'Claude Code'
  persist(room.id, 'system', `${cli} 설정에 등록한 ${EXT_SERVER} 연결은 AI Hub 에서 꺼 두고 진행해요. AI Hub 가 쓰는 이름과 같아서예요. 여기서도 쓰려면 ${cli} 설정에서 다른 이름으로 바꿔 주세요.`)
}

/** What this run gets, or undefined. A switched-on room that cannot get them now is told why (one grey line). */
async function prepareExt(run: Run, room: CcRoom, direct: DirectServers): Promise<ExtRun | undefined> {
  const ok = extRunOk({
    engine: room.engine,
    human: run.human,
    appMade: !!run.appMade,
    scheduled: run.scheduled,
    claudeReviewOnce: !!run.claudeReviewOnce,
    compacting: !!run.compacting,
    keepAlive: !!run.keepAlive,
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId
  })
  const row = store.getRow(room.id, UNITY)
  if (!ok || !row.on || row.blocked) return undefined
  const no = (why: string): undefined => {
    const key = `${room.id}\n${why}`
    if (!told.has(key)) persist(room.id, 'system', `${why.replace(/\n/g, ' ')} 이번에는 Unity 없이 진행해요.`)
    told.add(key)
    return undefined
  }
  const project = unityProject(room.cwd)
  if (!project || project.key !== row.project) return no('이 방의 Unity 프로젝트가 스위치를 켤 때와 달라요. Unity 창에서 다시 켜 주세요.')
  const why = await cannotUse(room, project.folder, direct)
  if (why) return no(why.text)
  try {
    await pipe.start()
  } catch {
    return no('Unity 연결을 준비하지 못했어요.')
  }
  // everything above took a moment: still this run, this room, this switch?
  const now = rooms.getRoom(room.id)
  const still = store.getRow(room.id, UNITY)
  if (run.stopping || closed || runs.get(room.id) !== run || !now || now.cwd !== room.cwd || !still.on || still.blocked) return undefined
  for (const k of [...told]) if (k.startsWith(`${room.id}\n`) && !k.endsWith('\nname')) told.delete(k)
  // plan mode is looked at on every call (it ends inside the run)
  const ceiling = accessOf({ on: true, blocked: false, permission: lowest(run.extPermission, now.permission), planMode: false })
  const session: ExtSession = {
    runId: run.runId,
    roomId: room.id,
    serverId: UNITY,
    ai: room.engine === 'codex' ? 'Codex' : 'Claude',
    project: project.key,
    target: project.folder,
    cwd: room.cwd,
    folder: roomFolder(room.cwd),
    ceiling
  }
  active.set(run.runId, session)
  const tools = unityProgram.tools.filter((t) => t.kind === 'read' || ceiling === 'ask').map((t) => t.name)
  run.extTools = extToolNames(tools)
  const p = helperPaths()
  return {
    paths: { exe: p.exe, script: join(dirname(p.script), EXT_SCRIPT) },
    secret: { pipe: pipe.path, ticket: tickets.issue(session, Date.now()) },
    tools,
    lead: lead(project.folder, ceiling)
  }
}

/** The plan card was approved: the changing tools are listed now. */
export function extPlanDone(run: Run): void {
  if (run.extTools) pipe.toolsChanged(run.runId)
}

/** Does this room use the gate (switch on, or blocked)? Then its AI may not take the direct way (`unity command` …). */
export function extGuarded(roomId: string): boolean {
  try {
    return store.guarded(roomId, UNITY)
  } catch {
    return true // unsure = the direct way stays closed
  }
}

/** Did the person block Unity in this room? Then nothing unclear is even asked. */
export function extBlocked(roomId: string): boolean {
  try {
    return store.getRow(roomId, UNITY).blocked
  } catch {
    return true
  }
}

export { claudeServerPart }

/** what only the Claude runner can do (../claudeCode/runner.ts sets it: it imports this file) */
interface RunnerSide {
  stop: (roomId: string) => Promise<void>
  /** Claude: from now on these servers are off for the run (sure = false: every registered one), and the running CLI is
   *  asked for its servers; true = one of them is a direct Unity connection */
  scan: (run: Run, off: readonly string[], sure: boolean) => Promise<boolean>
  /** refuses the open ordinary cards whose call would go around the gate */
  refuse: (run: Run) => void
}
let runner: RunnerSide | null = null
export const bindExtRunner = (r: RunnerSide): void => {
  runner = r
}

/**
 * The room uses the gate from now on (blocked, or switched on). Open cards for the direct way are refused at once. A run
 * that started without the gate may hold a directly registered Unity server (from the settings as they were THEN, or as
 * they are now): Claude's calls of it are refused from here on, and [차단] also stops the run, because the server itself
 * cannot be taken away from it.
 */
async function closeDirect(run: Run, block: boolean): Promise<void> {
  const room = rooms.getRoom(run.roomId)
  if (!room || room.engine === 'antigravity' || run.stopping || !runner) return
  runner.refuse(run)
  // no plan yet: planExt sees the switch / the block itself. Guarded from its start: nothing direct is in it
  if (!run.extStart) return
  const found = [run.extStart, lookDirect(room)]
  const off = found.flatMap((d) => d.off)
  const sure = found.every((d) => d.sure)
  let direct = off.length > 0 || !sure
  if (room.engine === 'claude') {
    const scan = runner.scan(run, off, sure)
    if (!direct || !block) direct = await scan
    else void scan.catch(() => undefined)
  }
  // switched on: Claude's hook refuses the direct servers from now on. Codex has no such hook, so its run ends.
  const stop = block || room.engine === 'codex'
  if (!stop || !direct || runs.get(run.roomId) !== run || run.stopping) return
  persist(run.roomId, 'system', `${block ? '이 방의 Unity 연결을 차단했어요.' : '이 방에서 Unity 쓰기를 켰어요.'} 지금 작업은 승인 카드를 거치지 않는 Unity 연결(직접 등록한 서버)을 가진 채 시작해서 중지했어요. 다시 보내면 그 연결 없이 진행해요.`)
  await runner.stop(run.roomId)
}

hubEvents.on('cc:run-end', ({ runId }) => {
  const s = active.get(runId)
  if (!s) return
  active.delete(runId)
  tickets.revoke(runId)
  pipe.closeRun(runId)
  hub.runEnded(runId)
  settleUnityLink(s.project)
})

const closeNow = (roomId: string, block: boolean): void => {
  const run = runs.get(roomId)
  if (run) void closeDirect(run, block).catch(() => undefined)
}

// ---------- the room's view ----------

type Cannot = NonNullable<ExtRoomView['cannot']>

/** Why the switch cannot be on (project checked by the caller). */
async function cannotUse(room: CcRoom, folder: string, known?: DirectServers): Promise<Cannot | null> {
  const notReady = await unityNotReady(folder)
  if (notReady) return notReady
  const d = known ?? lookDirect(room)
  const cli = room.engine === 'codex' ? 'Codex' : 'Claude Code'
  if (d.taken) return { reason: 'direct-server', text: `${cli} 설정에 AI Hub 가 쓰는 이름(aihub-tools)의 연결이 이미 있어요. 그 이름을 바꾸거나 지워 주세요.` }
  if (!d.sure) {
    return { reason: 'direct-server', text: `${cli} 설정에 직접 등록한 Unity 연결을 확실히 끌 수 없어요. 승인 카드를 거치지 않는 길이 남아서 켤 수 없어요. 직접 등록한 Unity 연결을 지우거나 설정 파일을 확인해 주세요.` }
  }
  return null
}

async function viewOf(roomId: string): Promise<ExtRoomView | null> {
  const room = rooms.getRoom(roomId)
  if (!room) return null
  // the same rooms as extRunOk: elsewhere the switch would do nothing
  const never =
    room.engine === 'antigravity' ? 'Antigravity 방은 아직 외부 도구를 쓸 수 없어요.' : room.compareGroupId ? '비교하기로 만든 방에서는 외부 도구를 쓸 수 없어요.' : ''
  const project = never ? null : unityProject(room.cwd)
  const cannot: Cannot | null =
    never
      ? { reason: 'engine', text: never }
      : project
        ? await cannotUse(room, project.folder)
        : { reason: 'no-project', text: '이 방의 작업 폴더에서 Unity 프로젝트를 찾지 못했어요.' }
  // read after the wait above: the newest switch counts
  const row = store.getRow(roomId, UNITY)
  const on = row.on && !!project && row.project === project.key
  const run = runs.get(roomId)
  const link = project ? unityLinkState(project.key) : { state: 'off' as const, problem: '' }
  const holder = project ? hub.locks.holder(project.key) : null
  return {
    serverId: UNITY,
    on,
    blocked: row.blocked,
    cannot,
    access: cannot ? 'none' : accessOf({ on, blocked: row.blocked, permission: room.permission, planMode: !!run?.planMode }),
    link: link.state,
    problem: link.problem,
    target: project?.folder ?? '',
    lockedBy: holder && holder.roomId !== roomId ? holder.roomName : ''
  }
}

/** The room was saved. Another folder or a lower permission withdraws what is on its way, and the running run keeps the
 *  lower level even when the room is raised again (also while it is still being prepared). */
export function extRoomChanged(prev: CcRoom, now: CcRoom): void {
  const lower = LEVEL.indexOf(now.permission) < LEVEL.indexOf(prev.permission)
  if (lower || now.cwd !== prev.cwd) {
    const run = runs.get(now.id)
    if (run) run.extPermission = lowest(run.extPermission, now.permission)
    letGo(now.id, now.cwd !== prev.cwd)
  }
  if (now.cwd !== prev.cwd) click(now.id) // a switch-on that is still being checked was meant for the other folder
  sendView(now.id)
}

// ---------- IPC ----------

function roomOf(req: { roomId?: unknown; serverId?: unknown } | undefined): CcRoom {
  const room = rooms.getRoom(rooms.checkId(req?.roomId))
  if (!room) throw new Error('방을 찾을 수 없어요.')
  if (room.teamId) throw new Error('AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.')
  if (!EXT_SERVER_IDS.includes(req?.serverId as ExtServerId)) throw new Error('알 수 없는 외부 도구예요.')
  return room
}
const view = async (roomId: string): Promise<ExtRoomView> => {
  const v = await viewOf(roomId)
  if (!v) throw new Error('방을 찾을 수 없어요.')
  return v
}
const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new Error('잘못된 값')
  return v
}
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new Error('잘못된 값')
  return v
}

async function test(room: CcRoom): Promise<ExtTestResult> {
  const ctl = new AbortController()
  testing.get(room.id)?.abort()
  testing.set(room.id, ctl)
  try {
    return await testNow(room, ctl.signal)
  } finally {
    if (testing.get(room.id) === ctl) testing.delete(room.id)
  }
}
async function testNow(room: CcRoom, signal: AbortSignal): Promise<ExtTestResult> {
  const no = (text: string): ExtTestResult => ({ ok: false, tools: 0, text: text || 'Unity 에 연결하지 못했어요.' })
  const v = await view(room.id)
  const project = unityProject(room.cwd)
  if (v.cannot || !project) return no(v.cannot?.text ?? '')
  // asked again after every wait: the room may have moved or been blocked
  const still = (): boolean => {
    const r = rooms.getRoom(room.id)
    return !closed && !signal.aborted && !!r && r.cwd === room.cwd && !store.getRow(room.id, UNITY).blocked
  }
  if (!still()) return no('이 방의 Unity 연결을 차단해 두어서 테스트하지 않았어요. 차단을 푼 뒤 다시 해 주세요.')
  const link = unityLink(project.folder, project.key, projectChanged, wanted)
  const changed = '테스트하는 동안 이 방의 설정이 바뀌어 멈췄어요. 다시 해 주세요.'
  let up = await link.ensure(signal)
  if (!up.ok) return no(still() ? up.text : changed)
  // also settles, for an update, a change whose result was not known
  let now = await hub.lookAfter(project.key, link, up.gen, still)
  if ('ok' in now && now.why === 'not-connected' && still()) {
    // the editor went away since the last use: once more over a new connection, or its cause
    up = await link.ensure(signal)
    if (!up.ok) return no(still() ? up.text : changed)
    now = await hub.lookAfter(project.key, link, up.gen, still)
  }
  if (!still()) return no(changed)
  if ('ok' in now) return no(now.text)
  const kinds = unityProgram.tools.map((t) => link.verdict(t.name))
  const missing = kinds.filter((k) => !k).length
  const tools = kinds.filter((k) => k === 'read' || (k === 'change' && rooms.getRoom(room.id)?.permission !== 'read')).length
  const note = missing ? ` 도구 ${missing}개는 Unity CLI 버전이 달라 쓰지 않아요.` : ''
  return { ok: tools > 0, tools, text: `연결됐어요. 이 방에서 쓸 수 있는 도구 ${tools}개. ${now.scene ? `열린 장면: ${now.scene.label}.` : '열린 장면을 확인하지 못했어요.'}${note}` }
}

// ---------- the menus an AI may ask for ----------

const LIST_MS = 60_000
/** shown at most, besides the picked ones */
const SHOWN_MAX = 300
const PICKS_MAX = 100
const LISTS_KEPT = 10
/** menus that are named as written twice */
const TWICE_MAX = 10

/** What was read for a view. menus = null: the scripts were not read */
interface Listing {
  /** the real folder of the project, letter by letter (its key does not tell Game from game) */
  project: string
  status: ExtMenusStatus
  text: string
  menus: ReadonlyMap<string, MenuCode> | null
  /** Unity has them too, but their path is written twice */
  twice?: readonly TwiceCode[]
}
/** What a view on the screen stood for: a pick names the view, never the code. offers = what could be picked in it, and that was
 *  really in it */
const lists = new Map<string, { roomId: string; from: Listing; offers: Map<string, MenuCode> }>()

function menusView(roomId: string, l: Listing): ExtMenusView {
  const rows = l.project ? store.pickedMenus(UNITY, l.project) : []
  const mine: ExtMenuRow[] = rows.map((r) => {
    const now = l.menus?.get(r.path)
    return { path: r.path, file: now?.file ?? r.file, picked: true, state: l.menus ? stateOf(r, now) : 'unknown' }
  })
  const have = new Set(rows.map((r) => r.path))
  // nothing new is offered where Unity did not say that it has the menu
  const others = l.status === 'ready' || l.status === 'read-only' ? [...(l.menus?.values() ?? [])].filter((m) => !have.has(m.path)).sort((a, b) => a.path.localeCompare(b.path, 'ko')) : []
  const menus = [...mine, ...others.slice(0, SHOWN_MAX).map((m): ExtMenuRow => ({ path: m.path, file: m.file, picked: false, state: 'ok' }))]
  const list = randomUUID()
  const offers = l.status === 'ready' ? menus.flatMap((m) => l.menus?.get(m.path) ?? []) : []
  lists.set(list, { roomId, from: l, offers: new Map(offers.map((m) => [m.path, m])) })
  for (const k of lists.keys()) if (lists.size > LISTS_KEPT) lists.delete(k)
  const twice = l.status === 'ready' || l.status === 'read-only' ? (l.twice ?? []) : []
  return { twice: twice.slice(0, TWICE_MAX).map(({ path, file, also }) => ({ path: quoted(path, 200), files: [...new Set([file, also])].map((f) => quoted(f, 200)) })), twiceMore: Math.max(0, twice.length - TWICE_MAX), status: l.status, text: l.text, list, menus: menus.sort((a, b) => a.path.localeCompare(b.path, 'ko')), more: Math.max(0, others.length - SHOWN_MAX) }
}

/** Only looks: Unity's list of its menus and the project's scripts, both now. */
async function readMenus(roomId: string): Promise<Listing> {
  const words = defaults.menu.pick
  const room = rooms.getRoom(roomId)
  const project = room && unityProject(room.cwd)
  if (!room || !project) return { project: '', status: 'unread', text: '이 방의 작업 폴더에서 Unity 프로젝트를 찾지 못했어요.', menus: null }
  const ctl = new AbortController()
  listing.get(roomId)?.abort()
  listing.set(roomId, ctl)
  let late = false
  const timer = setTimeout(() => {
    late = true
    ctl.abort()
  }, LIST_MS)
  const given = new Promise<null>((r) => ctl.signal.addEventListener('abort', () => r(null), { once: true }))
  const still = (): boolean => !closed && !ctl.signal.aborted && rooms.getRoom(roomId)?.cwd === room.cwd
  const blocked = (): boolean => store.getRow(roomId, UNITY).blocked
  const ask = async (): Promise<string[] | { status: ExtMenusStatus; text: string }> => {
    if (blocked()) return { status: 'blocked', text: '' }
    const v = await view(roomId)
    if (v.cannot) return { status: 'unread', text: v.cannot.text }
    const go = (): boolean => still() && !blocked()
    if (!go()) return { status: 'unread', text: words.moved }
    const link = unityLink(project.folder, project.key, projectChanged, wanted)
    for (let again = false; ; again = true) {
      const up = await link.ensure(ctl.signal)
      const got = up.ok ? await link.menus(up.gen, go) : up
      if (Array.isArray(got)) return got
      if (!go()) return { status: 'unread', text: words.moved }
      // the editor went away since the last use: once more over a new connection, or its cause
      if (up.ok && !again && got.why === 'not-connected') continue
      return { status: got.trouble === 'closed' ? 'closed' : 'unread', text: got.text || defaults.problems.unknown.join('\n') }
    }
  }
  try {
    const both = await Promise.race([Promise.all([ask(), scanMenus(project.folder, ctl.signal)]), given])
    if (!both) return { project: project.folder, status: blocked() ? 'blocked' : 'unread', text: late ? words.late : words.moved, menus: null }
    const [said, code] = both
    const menus = 'menus' in code ? (Array.isArray(said) ? menusIn(code.menus, said) : code.menus) : null
    if (!Array.isArray(said)) return { project: project.folder, ...said, menus }
    if (!menus) return { project: project.folder, status: 'unread', text: 'problem' in code ? code.problem : '', menus }
    const twice = 'menus' in code ? [...menusIn(code.twice, said).values()].sort((a, b) => a.path.localeCompare(b.path, 'ko')) : []
    return { project: project.folder, status: 'ready', text: '', menus, twice }
  } catch {
    return { project: project.folder, status: 'unread', text: defaults.problems.unknown.join('\n'), menus: null }
  } finally {
    clearTimeout(timer)
    ctl.abort()
    if (listing.get(roomId) === ctl) listing.delete(roomId)
  }
}
/** What the room may do is looked up last, right before it counts. */
function nowOf(roomId: string, l: Listing): Listing {
  const room = rooms.getRoom(roomId)
  if (!room || (unityProject(room.cwd)?.folder ?? '') !== l.project) return { project: '', status: 'unread', text: defaults.menu.pick.moved, menus: null }
  if (store.getRow(roomId, UNITY).blocked) return { ...l, status: 'blocked', text: '' }
  return l.status === 'ready' && (room.permission === 'read' || runs.get(roomId)?.planMode) ? { ...l, status: 'read-only' } : l
}

/** project + menu -> number of its newest click: a pick that is still being looked up is dropped by a later click */
const menuClicks = new Map<string, number>()

async function pickMenu(roomId: string, path: string, on: boolean, list: string): Promise<ExtMenuPickResult> {
  const words = defaults.menu.pick
  const project = unityProject(rooms.getRoom(roomId)?.cwd ?? '')
  if (!project) return { ok: false, text: words.moved, view: menusView(roomId, await readMenus(roomId)) }
  const seen = lists.get(list)
  const shown = seen?.roomId === roomId && seen.from.project === project.folder ? seen : null
  const key = `${project.folder}\n${path}`
  const mine = (menuClicks.get(key) ?? 0) + 1
  menuClicks.set(key, mine)
  if (!on) {
    // never waits for Unity: what is taken back must count at once
    store.dropMenu(UNITY, project.folder, path)
    hub.recall(project.key, path, words.removed)
    return { ok: true, text: '', view: menusView(roomId, nowOf(roomId, shown?.from ?? (await readMenus(roomId)))) }
  }
  const now = nowOf(roomId, await readMenus(roomId))
  const no = (text: string): ExtMenuPickResult => ({ ok: false, text, view: menusView(roomId, now) })
  // nothing is waited for from here on
  if (now.project !== project.folder) return no(words.moved)
  if (now.status !== 'ready') return no(now.text || words.cannot)
  if (menuClicks.get(key) !== mine) return { ok: true, text: '', view: menusView(roomId, now) }
  if (!shown) return no(words.old)
  const was = shown.offers.get(path)
  const m = now.menus?.get(path)
  if (!m || !was || was.file !== m.file || was.hash !== m.hash) return no(words.changed)
  const rows = store.pickedMenus(UNITY, project.folder)
  if (rows.length >= PICKS_MAX && !rows.some((r) => r.path === path)) return no(words.many.replace('{n}', String(PICKS_MAX)))
  store.pickMenu(UNITY, project.folder, m)
  return { ok: true, text: '', view: menusView(roomId, now) }
}

/** room id -> number of its newest switch / block click: an older one that is still waiting is dropped */
const clicks = new Map<string, number>()
const click = (roomId: string): number => {
  const n = (clicks.get(roomId) ?? 0) + 1
  clicks.set(roomId, n)
  return n
}

export function registerExtToolsIpc(): void {
  bindExtSide({
    using: (root) => {
      const use = hub.using(unityProjectKey(root))
      if (use === 'unsure') return 'AI 가 Unity 를 바꾼 결과를 아직 확인하지 못했어요. Unity 창에서 [연결 테스트]를 누르거나 그 방에서 AI 에게 확인을 시켜 주세요.'
      return use || unityLinksUsed(root) ? 'AI 가 Unity 를 쓰고 있거나 승인을 기다리는 중이에요.' : ''
    },
    rest: restUnityLinks,
    ready: unitySeenReady
  })
  handle('cc:extState', (req) => view(roomOf(req).id))
  handle('cc:extSetOn', async (req) => {
    const id = roomOf(req).id
    const on = bool(req.on)
    const mine = click(id)
    if (on) {
      const before = unityProject(rooms.getRoom(id)?.cwd ?? '')?.key
      const v = await view(id)
      const room = rooms.getRoom(id)
      const project = room && unityProject(room.cwd)
      if (!room || !project || v.cannot) return v // the view says why
      // what was checked must be what is switched on, and by the newest click
      if (project.key !== before || clicks.get(id) !== mine) return view(id)
      store.setOn(id, UNITY, true, project.key)
      closeNow(id, false)
      // the old way (AI 안내: `unity command` typed by the AI) ends here
      if (room.unityHint) {
        rooms.setUnityHint(id, false)
        emitRoom(id)
      }
    } else {
      store.setOn(id, UNITY, false, '')
      refuseCards(id, '사용자가 이 방의 Unity 사용을 껐어요.')
      letGo(id, false)
    }
    sendView(id)
    return view(id)
  })
  handle('cc:extSetBlocked', (req) => {
    const id = roomOf(req).id
    const blocked = bool(req.blocked)
    click(id)
    store.setBlocked(id, UNITY, blocked)
    if (blocked) {
      refuseCards(id, '사용자가 이 방의 Unity 연결을 차단했어요.')
      letGo(id, true)
      closeNow(id, true)
    }
    sendView(id)
    return view(id)
  })
  handle('cc:extTest', (req) => test(roomOf(req)))
  handle('cc:extMenus', async (req) => {
    const id = roomOf(req).id
    return menusView(id, nowOf(id, await readMenus(id)))
  })
  handle('cc:extMenuPick', (req) => {
    const id = roomOf(req).id
    return pickMenu(id, text(req.path, MENU_PATH_MAX), bool(req.on), text(req.list, 100))
  })
}

/** App start: old records go, then once a day. */
export function startExtTools(): void {
  const prune = (): void => {
    try {
      store.prune()
    } catch {
      /* next time */
    }
  }
  prune()
  setInterval(prune, 24 * 60 * 60_000).unref()
}

/** App quit (after every run was ended): no pipe and no `unity mcp` is left behind. */
export function disposeExtTools(): void {
  closed = true
  pipe.dispose()
  disposeUnityLinks()
}

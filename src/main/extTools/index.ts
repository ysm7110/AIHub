// [cc/ext] 외부 도구 연동, the app's side (docs/plans/2026-12-25-external-tools.md, stage 1A: Unity in Claude / Codex rooms).
//  - planExt(): once per run, by both runners: what it gets (relay server, one-time ticket, AI hint), which direct servers
//    are off for it, or why it must not start
//  - the approval card of a change: a kind 'external' entry of run.pending, answered on the card in the room only
//  - cc:ext* IPC: the renderer sends a room id and a switch; folder, project, permission and program are looked up here
//  - what a room may do: nowFor() collects everything that has a say, ./gateCore.ts judge() decides, and nobody else does.
//    Every setting is changed through change(): what gets lower is taken back at once, also from the run that goes on
//  - extInherit(): what a new room takes over
// Rules: ./gateCore.ts · the gate: ./hub.ts · pipe: ./pipe.ts · Unity: ./servers/ · relay: resources/aihub-tools-mcp.cjs
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/external-tools.default.json'
import { EXT_AIS, EXT_LEVELS, EXT_ROOM_USES, EXT_SERVER_IDS, type CcEngine, type CcPermission, type CcRoom, type ExtAi, type ExtCallView, type ExtCardInfo, type ExtMenuPickResult, type ExtMenuRow, type ExtMenusStatus, type ExtMenusView, type ExtProjectView, type ExtRoomUse, type ExtRoomView, type ExtServerId, type ExtTestResult, type ExtWhy } from '../../shared/ipc'
import * as rooms from '../claudeCode/rooms'
import { emitRoom, logAdd, persist, resolvePending, runs, send, type Run } from '../claudeCode/runCore'
import { paths as helperPaths } from '../claudeCode/subagents'
import { hubEvents } from '../events'
import { bindExtSide } from '../claudeCode/unity'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { directServers } from './direct'
import type { AutoDone } from './autoCore'
import { TOP, Tickets, accessOf, asAccess, askWhys, canChange, claudeServerPart, currentAccess, extRunOk, isLower, judge, lower, projectKey, readWhy, readWhys, refusalDetail, type CallState, type DirectServers, type ExtAccess, type ExtNow, type ExtRefuse } from './gateCore'
import { ExtHub, type CardAnswer, type ExtSession } from './hub'
import { sameFolder } from './folder'
import { helperGuard } from './helperGuard'
import { guidState, heldBack, inherit, type ExtPast } from './inheritCore'
import { ExtPipe } from './pipe'
import { EXT_SCRIPT, EXT_SERVER, EXT_TOOL_PREFIX, extToolNames, type ExtPaths, type ExtSecret } from './serverCore'
import { HIDDEN_RE, quoted } from './servers/toolCore'
import { MENU_PATH_MAX, UNITY_TOOLS } from './servers/unityCore'
import {
  disposeUnityLinks,
  restUnityLinks,
  roomFolder,
  settleUnityLink,
  unityLink,
  unityLinkState,
  unityGuid,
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

/** why = what keeps it at 'read', in words */
const lead = (project: string, access: ExtAccess, why: string): string =>
  [...defaults.hint, ...(access === 'read' ? defaults.hintRead : [...(access === 'auto' ? defaults.hintAuto : defaults.hintAsk), ...defaults.hintChange])].join('\n').replace(/\{(project|why)\}/g, (_, k) => (k === 'project' ? project : why))

/** "지금 실제 권한" */
const closedLine = (why: ExtWhy): string => (defaults.access as Record<string, string>)[why] ?? defaults.access.level
const accessLine = (now: ExtNow, inWindow = true): string => {
  const { access, why } = judge(now)
  if (access === 'auto') return defaults.access.auto
  if (access === 'ask') {
    const whys = askWhys(now)
    if (!whys.length) return defaults.access.ask
    return `${defaults.access.askOnly} ${whys.map((w) => defaults.access[w === 'level' ? 'askLevel' : 'askPermission']).join(' ')}${inWindow || !whys.includes('level') ? '' : ` ${defaults.access.where}`}`
  }
  return access === 'read' ? `${defaults.access.read} ${readWhys(now, inWindow)}` : closedLine(why)
}

// ---------- the gate ----------

/** one event per room; what the rooms of one folder have in common is looked up once */
async function sendViews(ids: readonly string[]): Promise<void> {
  const seen: Seen = { projects: new Map(), cannot: new Map() }
  for (const roomId of ids) {
    try {
      const view = await viewOf(roomId, seen)
      const w = getMainWindow()
      if (!closed && view && w && !w.isDestroyed()) w.webContents.send('cc:extChanged', { roomId, view })
    } catch {
      /* the next room */
    }
  }
}
const sendView = (roomId: string): void => void sendViews([roomId])
/** the link or lock of a project: only its switched-on rooms show it */
const projectChanged = (key: string): void => {
  if (closed) return
  try {
    void sendViews(store.roomsOn(UNITY).filter((id) => projectKey(store.getRow(id, UNITY).project) === key))
  } catch {
    /* the database is closing */
  }
}
/** every room that works in the project's folder (null = in any one), switched on or not: its window shows the project's settings */
function roomsIn(folder: string | null): string[] {
  const projects: Seen['projects'] = new Map()
  return rooms.listRooms().flatMap((r) => {
    if (r.engine === 'antigravity') return []
    const p = projectIn(r.cwd, projects)
    return p && (folder === null || p.folder === folder) ? [r.id] : []
  })
}
/** Rooms of the folder's project came, went, or were switched on or off elsewhere: the others show how many there are. */
export function extProjectChanged(cwd: string): void {
  if (closed) return
  try {
    const p = unityProject(cwd)
    if (p) void sendViews(roomsIn(p.folder))
  } catch {
    /* only the screen */
  }
}

type Project = NonNullable<ReturnType<typeof unityProject>>
interface Seen {
  projects: Map<string, Project | null>
  cannot: Map<string, Cannot | null>
}
function projectIn(cwd: string, seen?: Seen['projects']): Project | null {
  const hit = seen?.get(cwd)
  if (hit !== undefined) return hit
  const p = unityProject(cwd) || null
  seen?.set(cwd, p)
  return p
}

const LEVEL: CcPermission[] = ['read', 'ask', 'edit']
const lowest = (a: CcPermission, b: CcPermission): CcPermission => (LEVEL.indexOf(a) <= LEVEL.indexOf(b) ? a : b)

/** The room's row. One from before 0029 names its project with projectKey(), which does not tell Game from game: the room's own
 *  folder does, and the row is put right with it. */
function rowOf(room: CcRoom): store.ExtRoomRow {
  const row = store.getRow(room.id, UNITY)
  if (!row.on || projectKey(row.project) !== row.project) return row
  const p = unityProject(room.cwd)
  if (!p || p.key !== row.project || p.folder === row.project) return row
  store.setOn(room.id, UNITY, true, p.folder)
  return { ...row, project: p.folder }
}
/** the rooms that are switched on for the project */
const roomsOnFor = (folder: string): CcRoom[] =>
  store.roomsOn(UNITY).flatMap((id) => {
    const room = rooms.getRoom(id)
    return room && rowOf(room).project === folder ? [room] : []
  })

/** Everything that has a say in what a room may do in the project `folder`, as it is at this moment. run = also what only holds
 *  for the run that goes on: planning, and the lowest permission the room had since it began. */
function nowFor(room: CcRoom, folder: string, run?: Run): ExtNow {
  const row = rowOf(room)
  return {
    on: row.on && row.project === folder,
    blocked: row.blocked,
    paused: store.isPaused(UNITY),
    permission: run ? lowest(room.permission, run.extPermission) : room.permission,
    planMode: !!run?.planMode,
    level: row.level,
    ai: store.getProject(UNITY, folder).ai[room.engine],
    engine: room.engine
  }
}
/** … by its settings alone, in the project it was switched on for */
const settled = (room: CcRoom | null): ExtAccess => (room ? accessOf(nowFor(room, rowOf(room).project)) : 'none')

/** The same by what decides it (./inheritCore.ts): for a run, and for a room that goes on from this one. */
function partsOf(room: CcRoom, folder: string, run?: Run): ExtPast {
  const now = nowFor(room, folder, run)
  const free: ExtNow = { ...now, on: true, blocked: false, paused: false, permission: 'edit', planMode: false, level: 'project', ai: TOP }
  return {
    own: accessOf({ ...now, blocked: false, paused: false, planMode: false, ai: TOP }),
    ai: accessOf({ ...free, ai: now.ai }),
    shared: accessOf({ ...free, blocked: now.blocked, paused: now.paused })
  }
}
const NO_PARTS: ExtPast = { own: 'none', ai: 'none', shared: 'none' }

/** Closed on purpose, so that the program is not even asked and the direct ways are closed as well: blocked, all rooms paused, or
 *  a switched-on room that has no access. '' = not. */
function shut(room: CcRoom): ExtWhy {
  const row = rowOf(room)
  if (row.blocked) return 'blocked'
  if (store.isPaused(UNITY)) return 'paused'
  const now = row.on ? judge(nowFor(room, row.project)) : null
  return now?.access === 'none' ? now.why : ''
}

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
      return currentAccess(stateFor(s)) !== 'none'
    })
  } catch {
    return false // the database is closing
  }
}
/** room id -> its running [연결 테스트] */
const testing = new Map<string, AbortController>()
/** room id -> its menu list that is being read */
const listing = new Map<string, AbortController>()
/** What the room may do got lower: what waits is given up. test = also a test or a menu list that is being read. */
function letGo(roomId: string, test: boolean): void {
  hub.withdraw(roomId)
  if (test) {
    testing.get(roomId)?.abort()
    listing.get(roomId)?.abort()
  }
  for (const s of active.values()) if (s.roomId === roomId) settleUnityLink(s.project)
}

/** room id -> how often something was taken back from it (../claudeCode/runner.ts setupOf: a run that had less for a while never
 *  takes the person's next message) */
const lowerings = new Map<string, number>()
/**
 * The room may do no more than `to` from now on, and the run that goes on never gets more again, whatever is raised later. Its
 * open cards and requests are over (why = told to its AI; '' = the card is only taken away). A change that was sent stays.
 */
function takeBack(roomId: string, to: ExtAccess, why: string, test = to === 'none'): void {
  lowerings.set(roomId, (lowerings.get(roomId) ?? 0) + 1)
  const run = runs.get(roomId)
  if (run) {
    run.extLow = lower(run.extLow, to)
    const room = rooms.getRoom(roomId)
    const now = room ? partsOf(room, rowOf(room).project, run) : NO_PARTS
    const past = run.extPast ?? NO_PARTS
    run.extPast = { own: lower(past.own, now.own), ai: lower(past.ai, now.ai), shared: lower(past.shared, now.shared) }
  }
  holdDirect(roomId)
  if (why) refuseCards(roomId, why)
  letGo(roomId, test)
  if (run?.extTools) pipe.toolsChanged(run.runId)
}
/**
 * A run is made: what the room may do at this very moment is the most it ever gets, whatever is raised while it is being
 * prepared, and the direct ways that are closed now stay closed.
 */
export function extBegin(run: Run, room: CcRoom): void {
  try {
    run.extLow = settled(room)
    run.extPast = partsOf(room, rowOf(room).project)
  } catch {
    run.extLow = 'none'
    run.extPast = NO_PARTS
  }
  holdDirect(run.roomId)
}
/** The direct ways that are closed for the run that goes on stay closed until it ends, also when the room gets another folder
 *  or is switched off. Called wherever a room starts to use the gate or is shut. */
function holdDirect(roomId: string): void {
  const run = runs.get(roomId)
  if (!run) return
  if (extGuarded(roomId)) run.extHeld ??= 'guarded'
  if (extBlocked(roomId)) run.extHeld = 'shut'
}

/** Changes a setting that these switched-on rooms depend on. Where it leaves nothing, the direct ways are closed like by a block. */
function change(ids: readonly string[], set: () => void, why: string): void {
  const list = ids.map((id) => ({ id, was: settled(rooms.getRoom(id)) }))
  set()
  for (const { id, was } of list) {
    let to: ExtAccess = 'none'
    try {
      to = settled(rooms.getRoom(id))
    } catch {
      /* not known = nothing */
    }
    if (!isLower(to, was)) continue
    takeBack(id, to, why)
    if (to === 'none') closeNow(id, why)
  }
}

const tickets = new Tickets<ExtSession>()
let closed = false

/** the room and run of a session as they are right now */
function stateFor(s: ExtSession): CallState {
  const run = runs.get(s.roomId)
  const room = rooms.getRoom(s.roomId)
  const mine = run?.runId === s.runId ? run : undefined
  return {
    live: !closed && !!room && !!mine && !mine.stopping,
    ceiling: lower(s.ceiling, mine?.extLow ?? 'none'),
    sameProject: !!room && rowOf(room).project === s.target && unityProject(room.cwd)?.folder === s.target,
    // the switch alone: that it stands for another project is told by sameProject
    now: room ? { ...nowFor(room, s.target, mine), on: store.getRow(s.roomId, s.serverId).on } : NOTHING
  }
}
const NOTHING: ExtNow = { on: false, blocked: false, paused: false, permission: 'read', planMode: false, level: 'read', ai: 'none', engine: 'claude' }

const hub = new ExtHub({
  now: (s) => ({ state: stateFor(s), roomName: rooms.getRoom(s.roomId)?.name ?? '' }),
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
      project: r.session.target,
      tool: r.tool,
      kind: r.kind,
      decision: r.decision,
      outcome: r.outcome,
      reason: r.reason,
      ms: r.ms
    }),
  stillPlaying: tellStillPlaying,
  autoDone: tellAuto,
  askWhy: (why) => defaults.auto.why[why],
  helper: (project) => {
    const here = helperGuard.here(project)
    return here && defaults.helper[here === 'stuck' ? 'refusedStuck' : 'refused']
  },
  lockChanged: projectChanged
})

helperGuard.bindUnity({
  changing: (hits) => hub.changing(hits),
  // also rooms that are switched off: their window shows it too
  changed: () => {
    if (!closed) void sendViews(roomsIn(null))
  }
})

/** One line in the room: the game its AI started goes on (it is never stopped by the app: ./hub.ts tellPlaying). */
function tellStillPlaying(s: ExtSession, sure: boolean): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  persist(s.roomId, 'system', sure ? defaults.play.still : defaults.play.maybe)
}

/** One line in the room when a run is over: what it changed without asking. */
function tellAuto(s: ExtSession, { make, move, unsure }: AutoDone): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  const w = defaults.auto.done
  const line = make && move ? w.both : make ? w.make : move ? w.move : ''
  const text = [line, unsure ? w.unsure : ''].filter(Boolean).join(' ')
  persist(s.roomId, 'system', text.replace(/\{(make|move|unsure)\}/g, (_, k) => String({ make, move, unsure }[k as keyof AutoDone])))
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

/** The open cards of a room that may do less now are answered at once. */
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
  /** no tools because the person closed them: words for the AI, so that it can say the real reason */
  closed?: string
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
  try {
    return await planNow(run, room)
  } finally {
    run.extPlanned = true
    runChanged(run.roomId)
  }
}
async function planNow(run: Run, room: CcRoom): Promise<ExtPlan> {
  const guarded = runGuarded(run)
  run.extGuard = guarded
  const d = lookDirect(room)
  if (!guarded) {
    run.extStart = d
    if (d.oursOff && run.human) tellNameTaken(room)
    return { off: d.oursOff ? [EXT_SERVER] : [] }
  }
  if (!d.sure) {
    const cli = cliOf(room.engine)
    return {
      off: [],
      stop: `이 방은 Unity 를 승인 카드로만 쓰게 해 두었는데, ${cli} 설정에 직접 등록된 Unity 연결을 확실히 끌 수 없어서 시작하지 않았어요. ${cli} 설정에서 그 Unity 연결을 지우거나(설정 파일이 깨졌다면 고치거나), 이 방의 Unity 창에서 스위치와 차단을 끈 뒤 다시 보내 주세요.`
    }
  }
  const ext = await prepareExt(run, room, d).catch(() => undefined)
  if (!ext && d.oursOff && run.human && !store.getRow(room.id, UNITY).on) tellNameTaken(room) // else prepareExt said it
  // without tools its AI would guess why ("연결이 끊겼어요")
  const why = !ext && forPerson(run, room) ? shut(rooms.getRoom(room.id) ?? room) : ''
  return { ...(ext ? { ext } : {}), ...(why ? { closed: defaults.hintClosed.join('\n').replace('{why}', () => closedLine(why)) } : {}), off: [...d.off, ...(d.oursOff && !ext ? [EXT_SERVER] : [])] }
}

/** A server of the person's own settings that has our name is off in every run: said once, else it is a riddle. */
function tellNameTaken(room: CcRoom): void {
  const key = `${room.id}\nname`
  if (told.has(key)) return
  told.add(key)
  const cli = cliOf(room.engine)
  persist(room.id, 'system', `${cli} 설정에 등록한 ${EXT_SERVER} 연결은 AI Hub 에서 꺼 두고 진행해요. AI Hub 가 쓰는 이름과 같아서예요. 여기서도 쓰려면 ${cli} 설정에서 다른 이름으로 바꿔 주세요.`)
}

/** only what a person sent here gets tools, or is told why there are none */
const forPerson = (run: Run, room: CcRoom): boolean =>
  extRunOk({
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

/** What this run gets, or undefined. A switched-on room that cannot get them now is told why (one grey line). */
async function prepareExt(run: Run, room: CcRoom, direct: DirectServers): Promise<ExtRun | undefined> {
  const row = rowOf(room)
  if (!forPerson(run, room) || !row.on || settled(room) === 'none') return undefined
  const no = (why: string): undefined => {
    const key = `${room.id}\n${why}`
    if (!told.has(key)) persist(room.id, 'system', `${why.replace(/\n/g, ' ')} 이번에는 Unity 없이 진행해요.`)
    told.add(key)
    return undefined
  }
  const project = unityProject(room.cwd)
  if (!project || project.folder !== row.project) return no('이 방의 Unity 프로젝트가 스위치를 켤 때와 달라요. Unity 창에서 다시 켜 주세요.')
  const why = await cannotUse(room, project.folder, direct)
  if (why) return no(why.text)
  try {
    await pipe.start()
  } catch {
    return no('Unity 연결을 준비하지 못했어요.')
  }
  // everything above took a moment: still this run, this room, this switch?
  const now = rooms.getRoom(room.id)
  if (run.stopping || closed || runs.get(room.id) !== run || !now || now.cwd !== room.cwd) return undefined
  // plan mode is looked at on every call (it ends inside the run)
  const say = { ...nowFor(now, project.folder, run), planMode: false }
  const may = accessOf(say)
  const ceiling = lower(run.extLow, may)
  if (ceiling === 'none') return undefined
  for (const k of [...told]) if (k.startsWith(`${room.id}\n`) && !k.endsWith('\nname')) told.delete(k)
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
  const tools = unityProgram.tools.filter((t) => t.kind === 'read' || canChange(ceiling)).map((t) => t.name)
  run.extTools = extToolNames(tools)
  const p = helperPaths()
  return {
    paths: { exe: p.exe, script: join(dirname(p.script), EXT_SCRIPT) },
    secret: { pipe: pipe.path, ticket: tickets.issue(session, Date.now()) },
    tools,
    lead: lead(project.folder, ceiling, may === ceiling ? readWhys(say) : readWhy('lowered'))
  }
}

/** The plan card was approved: the changing tools are listed now. */
export function extPlanDone(run: Run): void {
  if (run.extTools) pipe.toolsChanged(run.runId)
  runChanged(run.roomId)
}

/** Does this room use the gate (switch on, or blocked)? Then its AI may not take the direct way (`unity command` …). */
export function extGuarded(roomId: string): boolean {
  try {
    return store.guarded(roomId, UNITY)
  } catch {
    return true // unsure = the direct way stays closed
  }
}

/** Did the person block Unity in this room, or leave its switched-on AI no access ([모든 방 멈춤], 접근 불가)? Then nothing unclear is
 *  even asked. A room that does not use the gate at all is left alone. */
export function extBlocked(roomId: string): boolean {
  try {
    const room = rooms.getRoom(roomId)
    return !!room && store.guarded(roomId, UNITY) && !!shut(room)
  } catch {
    return true
  }
}

/** The same two for a run: once closed they stay closed until it ends (holdDirect). */
export const runGuarded = (run: Run): boolean => !!run.extHeld || extGuarded(run.roomId)
export const runBlocked = (run: Run): boolean => run.extHeld === 'shut' || extBlocked(run.roomId)

/** Part of a room's settings that are fixed when a run starts (../claudeCode/runner.ts setupOf). */
export const extSetup = (room: CcRoom): string => `${extGuarded(room.id)} ${settled(room)} ${lowerings.get(room.id) ?? 0}`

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
 * cannot be taken away from it. block = what the person did, for a block and everything that counts like one ('' = switched on).
 */
async function closeDirect(run: Run, block: string): Promise<void> {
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
  persist(run.roomId, 'system', `${block || '이 방에서 Unity 쓰기를 켰어요.'} 지금 작업은 승인 카드를 거치지 않는 Unity 연결(직접 등록한 서버)을 가진 채 시작해서 중지했어요. 다시 보내면 그 연결 없이 진행해요.`)
  await runner.stop(run.roomId)
}

/** What the run that goes on may do is another thing now (it began, has its tools, may change things, ended). A room that does
 *  not use the gate shows nothing about it. */
function runChanged(roomId: string): void {
  if (!closed && extGuarded(roomId)) sendView(roomId)
}
hubEvents.on('cc:run-start', ({ roomId }) => runChanged(roomId))
hubEvents.on('cc:run-end', ({ roomId, runId }) => {
  runChanged(roomId)
  helperGuard.closeRun(runId)
  const s = active.get(runId)
  if (!s) return
  active.delete(runId)
  tickets.revoke(runId)
  pipe.closeRun(runId)
  hub.runEnded(runId)
  settleUnityLink(s.project)
})

const closeNow = (roomId: string, block: string): void => {
  holdDirect(roomId)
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
  const cli = cliOf(room.engine)
  if (d.taken) return { reason: 'direct-server', text: `${cli} 설정에 AI Hub 가 쓰는 이름(aihub-tools)의 연결이 이미 있어요. 그 이름을 바꾸거나 지워 주세요.` }
  if (!d.sure) {
    return { reason: 'direct-server', text: `${cli} 설정에 직접 등록한 Unity 연결을 확실히 끌 수 없어요. 승인 카드를 거치지 않는 길이 남아서 켤 수 없어요. 직접 등록한 Unity 연결을 지우거나 설정 파일을 확인해 주세요.` }
  }
  return null
}

/** What is set for the project (the same for every room of it). */
function projectView(p: Project): ExtProjectView {
  const row = store.getProject(UNITY, p.folder)
  const guid = row.newRooms ? guidState(row.guid, unityGuid(p.folder)) : 'same'
  const count: Record<ExtAi, number> = { claude: 0, codex: 0 }
  for (const { engine } of roomsOnFor(p.folder)) if (engine !== 'antigravity') count[engine]++
  return {
    name: p.folder.split(/[\\/]/).filter(Boolean).pop() ?? p.folder,
    ai: { claude: asAccess(row.ai.claude), codex: asAccess(row.ai.codex) },
    rooms: count,
    newRooms: { on: !!row.newRooms && guid === 'same', problem: guid === 'same' ? '' : defaults.newRooms[guid] },
    autoNewRooms: row.newRooms && guid === 'same' && EXT_AIS.some((ai) => row.ai[ai] === 'auto') ? row.autoNewRooms : null
  }
}

/** the same rooms as extRunOk: elsewhere the switch would do nothing ('' = it may use the gate) */
const neverText = (room: CcRoom): string =>
  room.engine === 'antigravity' ? 'Antigravity 방은 아직 외부 도구를 쓸 수 없어요.' : room.compareGroupId ? '비교하기로 만든 방에서는 외부 도구를 쓸 수 없어요.' : ''

/** goes up with every view: the screen keeps the newest, in whatever order they arrive */
let revs = 0
async function viewOf(roomId: string, seen?: Seen): Promise<ExtRoomView | null> {
  const room = rooms.getRoom(roomId)
  if (!room) return null
  const never = neverText(room)
  const project = never ? null : projectIn(room.cwd, seen?.projects)
  const same = `${room.engine}|${room.cwd}`
  const known = seen?.cannot.get(same)
  const cannot: Cannot | null =
    never
      ? { reason: 'engine', text: never }
      : project
        ? known !== undefined ? known : await cannotUse(room, project.folder)
        : { reason: 'no-project', text: '이 방의 작업 폴더에서 Unity 프로젝트를 찾지 못했어요.' }
  if (project) seen?.cannot.set(same, cannot)
  // read after the wait above: the newest settings count
  const fresh = rooms.getRoom(roomId)
  if (!fresh) return null
  // … and so does the room's folder: what was looked at above may be another project by now
  if (fresh.cwd !== room.cwd || (!never && (unityProject(fresh.cwd)?.folder ?? '') !== (project?.folder ?? ''))) return viewOf(roomId)
  const row = rowOf(fresh)
  const on = row.on && !!project && row.project === project.folder
  const run = runs.get(roomId)
  const say = { ...nowFor(fresh, project?.folder ?? '', undefined), planMode: !!run?.planMode }
  const may = judge(say)
  const access = cannot ? 'none' : may.access
  const mine = run && active.get(run.runId)
  // no tools (yet): what it can still get while it is being prepared, and nothing after that
  const runMay = mine ? currentAccess(stateFor(mine)) : !run || run.stopping ? access : run.extPlanned ? 'none' : lower(run.extLow, access)
  const link = project ? unityLinkState(project.key) : { state: 'off' as const, problem: '' }
  const holder = project ? hub.locks.holder(project.key) : null
  const helper = project ? helperGuard.here(project.folder) : ''
  return {
    serverId: UNITY,
    rev: ++revs,
    cwd: fresh.cwd,
    on,
    blocked: row.blocked,
    cannot,
    access,
    level: row.level === 'project' || row.level === 'ask' || row.level === 'read' ? row.level : 'unknown',
    why: canChange(may.access) ? (askWhys(say)[0] ?? '') : may.why,
    accessText: cannot && may.access !== 'none' ? cannot.text : accessLine(say),
    runAccess: isLower(runMay, access) ? runMay : null,
    paused: store.isPaused(UNITY),
    project: project && projectView(project),
    link: link.state,
    problem: link.problem,
    target: project?.folder ?? '',
    lockedBy: holder && holder.roomId !== roomId ? holder.roomName : '',
    helperBusy: helper && defaults.helper[helper]
  }
}

/** The room was saved. Another folder or a lower permission withdraws what is on its way, and the running run keeps the
 *  lower level even when the room is raised again (also while it is still being prepared). */
export function extRoomChanged(prev: CcRoom, now: CcRoom): void {
  const moved = now.cwd !== prev.cwd
  if (moved || LEVEL.indexOf(now.permission) < LEVEL.indexOf(prev.permission)) {
    const run = runs.get(now.id)
    if (run) run.extPermission = lowest(run.extPermission, now.permission)
    takeBack(now.id, moved ? 'none' : settled(now), '')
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
const MOVED = '이 방의 Unity 프로젝트가 그 사이 바뀌어 저장하지 않았어요. 창을 닫았다가 다시 열어 주세요.'
/** The project of the room, and the one the window showed: a click never changes another one. */
function projectOf(room: CcRoom, target: unknown): Project {
  const p = unityProject(room.cwd)
  if (!p || p.folder !== target) throw new Error(MOVED)
  return p
}
const oneOf = <T extends string>(list: readonly T[], v: unknown): T => {
  if (!list.includes(v as T)) throw new Error('잘못된 값')
  return v as T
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
    return !closed && !signal.aborted && !!r && r.cwd === room.cwd && !shut(r)
  }
  const why = shut(rooms.getRoom(room.id) ?? room)
  if (why) return no(defaults.testClosed) // the window shows the reason itself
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
  // a room that is still off: what it would get
  const may = accessOf({ ...nowFor(rooms.getRoom(room.id) ?? room, project.folder), on: true })
  const tools = kinds.filter((k) => k === 'read' || (k === 'change' && canChange(may))).length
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
  const blocked = (): boolean => {
    const r = rooms.getRoom(roomId)
    return !r || !!shut(r)
  }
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
function listingNow(roomId: string, l: Listing): Listing {
  const room = rooms.getRoom(roomId)
  const project = room && unityProject(room.cwd)
  if (!room || (project?.folder ?? '') !== l.project) return { project: '', status: 'unread', text: defaults.menu.pick.moved, menus: null }
  const why = shut(room)
  if (why) return { ...l, status: 'blocked', text: closedLine(why) }
  const say = nowFor(room, project?.folder ?? '', runs.get(roomId))
  return l.status === 'ready' && !canChange(accessOf(say)) ? { ...l, status: 'read-only', text: accessLine(say) } : l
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
    // a list of another project (or too old to know): the menu of the same name here was not meant
    if (!shown) return { ok: false, text: words.oldOff, view: menusView(roomId, listingNow(roomId, await readMenus(roomId))) }
    // never waits for Unity: what is taken back must count at once
    store.dropMenu(UNITY, project.folder, path)
    hub.recall(project.key, path, words.removed)
    return { ok: true, text: '', view: menusView(roomId, listingNow(roomId, shown.from)) }
  }
  const now = listingNow(roomId, await readMenus(roomId))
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

/** "이 방에서" 안 쓰기 / 보기만 / 매번 승인 / 프로젝트 설정대로. target = the project the window showed ('' = none) */
async function setRoom(from: CcRoom, use: ExtRoomUse, target: unknown): Promise<ExtRoomView> {
  const id = from.id
  const folder = (!neverText(from) && unityProject(from.cwd)?.folder) || '' // as in viewOf
  if (folder !== target) throw new Error(MOVED)
  const mine = click(id)
  const row = rowOf(from)
  if (use === 'off') {
    store.setOn(id, UNITY, false, '')
    takeBack(id, 'none', '사용자가 이 방의 Unity 사용을 껐어요.', false)
  } else if (row.on && row.project === folder) {
    // on already: nothing to look up, so that lowering counts at once
    change([id], () => store.setLevel(id, UNITY, use), `사용자가 이 방의 Unity 를 '${use === 'read' ? '보기만' : '매번 승인'}'으로 바꿨어요.`)
  } else {
    const v = await view(id)
    const room = rooms.getRoom(id)
    const project = room && unityProject(room.cwd)
    if (!room || !project || v.cannot) return v // the view says why
    // what was checked must be what is switched on, and by the newest click
    if (project.folder !== folder || clicks.get(id) !== mine) return view(id)
    store.turnOn(id, UNITY, project.folder, use, unityGuid(project.folder))
    closeNow(id, settled(room) === 'none' ? '이 방에서 Unity 쓰기를 켰지만 지금은 쓸 수 없게 해 두었어요.' : '')
    // the old way (AI 안내: `unity command` typed by the AI) ends here
    if (room.unityHint) {
      rooms.setUnityHint(id, false)
      emitRoom(id)
    }
  }
  void sendViews([...new Set([id, ...(folder ? roomsIn(folder) : [])])]) // the others show how many are on
  return view(id)
}

const CALLS_MAX = 20
const AUTO_TOOLS = new Set(UNITY_TOOLS.flatMap((t) => (t.auto ? [t.name] : [])))
function callView(c: store.RecentCall, roomId: string): ExtCallView {
  const w = defaults.calls
  const result = c.outcome === 'ok' || c.outcome === 'fail' ? c.outcome : c.outcome ? 'unsure' : 'refused'
  const reason = (w.reasons as Record<string, string>)[c.reason] ?? (c.reason ? refusalDetail(c.reason as ExtRefuse) ?? '' : '')
  return {
    id: c.id,
    at: c.at,
    room: c.room,
    here: c.room_id === roomId,
    ai: c.ai,
    what: c.tool === '?' ? w.unknownTool : label(c.tool),
    change: c.kind !== 'read',
    // (looking, and stopping a game that does not play, are 'auto' in the record too; '' = it was not sent)
    auto: c.decision === 'auto' && AUTO_TOOLS.has(c.tool) && !!c.outcome,
    result,
    reason: reason || (c.outcome === 'called' ? w.called : result === 'unsure' ? w.unsure : result === 'fail' ? w.fail : '')
  }
}

// ---------- a new room ----------

/**
 * What a room a person just made takes over (./inheritCore.ts), with a line about it in the room. from = the room it goes on
 * from. Called inside the transaction that makes the room, and never for rooms the app makes: meeting, compare, SDK upgrade,
 * 빠른 질문.
 */
export function extInherit(room: CcRoom, from: CcRoom | null): void {
  const project = unityProject(room.cwd)
  const folder = project?.folder ?? ''
  const row = store.getProject(UNITY, folder)
  const was = from && nowFor(from, folder)
  const sameAi = from?.engine === room.engine
  const run = from && runs.get(from.id)
  const now = from ? partsOf(from, folder, run ?? undefined) : NO_PARTS
  const r = inherit({
    target: room.engine,
    project: !!project,
    newRooms: !!row.newRooms,
    from: from && was && {
      sameAi,
      on: was.on,
      blocked: was.blocked,
      level: was.level,
      cap: from.compareGroupId ? 'none' : lower(heldBack(run ? (run.extPast ?? NO_PARTS) : now, now, sameAi), !sameAi && run?.planMode ? 'read' : TOP)
    },
    could: was ? accessOf({ ...was, blocked: false, paused: false, ai: TOP, permission: room.permission }) : 'none',
    askOnly: row.ai[room.engine] === 'auto' && !row.autoNewRooms,
    guid: () => guidState(row.guid, project ? unityGuid(project.folder) : ''),
    directOff: () => {
      const d = lookDirect(room)
      return d.sure && !d.taken
    }
  })
  if (r.on || r.blocked || r.level !== 'project') store.putRoom(room.id, UNITY, { on: r.on, blocked: r.blocked, project: folder, level: r.level })
  const w = defaults.inherit
  if (r.blocked) rooms.addMessage(room.id, 'system', w.blocked)
  else if (r.on) {
    rooms.addMessage(room.id, 'system', `${from ? w.copy : w.on} ${accessLine(nowFor(room, folder), false)}`)
  } else if (r.no) rooms.addMessage(room.id, 'system', w[r.no].replace('{cli}', cliOf(room.engine)))
}
const cliOf = (engine: CcEngine): string => (engine === 'codex' ? 'Codex' : 'Claude Code')
/** added to the line a room gets when its folder was changed */
export const EXT_FOLDER_OFF: string = defaults.inherit.folder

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
  handle('cc:extSetRoom', (req) => setRoom(roomOf(req), oneOf(EXT_ROOM_USES, req.use), req.target))
  handle('cc:extSetAi', (req) => {
    const room = roomOf(req)
    const p = projectOf(room, req.target)
    const ai = oneOf(EXT_AIS, req.ai)
    const level = oneOf(EXT_LEVELS, req.level)
    const ids = roomsOnFor(p.folder).flatMap((r) => (r.engine === ai ? [r.id] : []))
    const name = ai === 'codex' ? 'Codex' : 'Claude'
    change(ids, () => store.setAi(UNITY, p.folder, ai, level), `사용자가 이 프로젝트에서 ${name} 의 Unity 권한을 낮췄어요.`)
    void sendViews(roomsIn(p.folder))
    return view(room.id)
  })
  handle('cc:extSetNewRooms', (req) => {
    const room = roomOf(req)
    const p = projectOf(room, req.target)
    const on = bool(req.on)
    const guid = on ? unityGuid(p.folder) : ''
    if (on && !guid) throw new Error(defaults.newRooms.unread)
    store.setNewRooms(UNITY, p.folder, on, guid)
    void sendViews(roomsIn(p.folder))
    return view(room.id)
  })
  handle('cc:extSetAutoNewRooms', (req) => {
    const room = roomOf(req)
    const p = projectOf(room, req.target)
    const on = bool(req.on)
    if (on && projectView(p).autoNewRooms === null) throw new Error(defaults.auto.newRoomsNo)
    store.setAutoNewRooms(UNITY, p.folder, on)
    void sendViews(roomsIn(p.folder))
    return view(room.id)
  })
  handle('cc:extSetPaused', (req) => {
    const { id } = roomOf(req)
    const paused = bool(req.paused)
    change(store.roomsOn(UNITY), () => store.setPaused(UNITY, paused), '사용자가 모든 방의 Unity 를 멈췄어요.')
    // also a test or a menu list of a room that is off
    if (paused) for (const ctl of [...testing.values(), ...listing.values()]) ctl.abort()
    void sendViews(roomsIn(null))
    return view(id)
  })
  handle('cc:extCalls', (req) => {
    const room = roomOf(req)
    const p = unityProject(room.cwd)
    if (!p) return []
    // An older line names the project without upper and lower case, and its room may have moved since: it is shown only where the
    // disk does not tell them apart, so that no second project can have that name
    const one = [p.folder.toLowerCase(), p.folder.toUpperCase()].every((f) => sameFolder(f, p.folder))
    return store.recentCalls(UNITY, p.folder, one ? p.key : p.folder, CALLS_MAX).map((c) => callView(c, room.id))
  })
  handle('cc:extSetBlocked', (req) => {
    const { id } = roomOf(req)
    const blocked = bool(req.blocked)
    click(id)
    store.setBlocked(id, UNITY, blocked)
    if (blocked) {
      const why = '사용자가 이 방의 Unity 연결을 차단했어요.'
      takeBack(id, 'none', why) // whatever it could do before: also a test that runs
      closeNow(id, why)
    }
    sendView(id)
    return view(id)
  })
  handle('cc:extTest', (req) => test(roomOf(req)))
  handle('cc:extMenus', async (req) => {
    const id = roomOf(req).id
    return menusView(id, listingNow(id, await readMenus(id)))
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
  helperGuard.dispose()
  disposeUnityLinks()
}

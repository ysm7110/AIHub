// [cc/ext] 외부 도구 연동, the app's side (docs/plans/2026-12-25-external-tools.md, stage 1A: Unity in Claude / Codex rooms).
//  - planExt(): once per run, by both runners: what it gets (relay server, one-time ticket, AI hint), which direct servers
//    are off for it, or why it must not start
//  - the approval card of a change: a kind 'external' entry of run.pending, answered on the card in the room only
//  - cc:ext* IPC: the renderer sends a room id and a switch; folder, project, permission and program are looked up here
//  - what a room may do: nowFor() collects everything that has a say, ./gateCore.ts judge() decides, and nobody else does.
//    Every setting is changed through change(): what gets lower is taken back at once, also from the run that goes on
//  - extInherit(): what a new room takes over
//  - all of it for each program on its own (./host.ts, addExtProgram): what is lowered, blocked, paused or lost for one never
//    touches the cards and requests of another one in the same run. 일부 자동 허용, helpers and menus are Unity's only. Blender
//    joins in ./blenderIpc.ts.
// Rules: ./gateCore.ts · the gate: ./hub.ts · pipe: ./pipe.ts · Unity: ./servers/ · relay: resources/aihub-tools-mcp.cjs
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/external-tools.default.json'
import { EXT_AIS, EXT_LEVELS, EXT_ROOM_USES, type CcEngine, type CcPermission, type CcRoom, type ExtAi, type ExtCallView, type ExtCardInfo, type ExtLevel, type ExtMenuAllResult, type ExtListRow, type ExtMenuPickResult, type ExtMenuRow, type ExtMenusStatus, type ExtMenusView, type ExtProjectView, type ExtRoomUse, type ExtRoomView, type ExtServerId, type ExtTestResult, type ExtWhy } from '../../shared/ipc'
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
import type { ExtDirect, ExtHost, ExtPick, ExtProject } from './host'
import { ExtHub, type CardAnswer, type ExtSession } from './hub'
import { sameFolder } from './folder'
import { helperGuard } from './helperGuard'
import { guidState, heldBack, inherit, type ExtPast } from './inheritCore'
import { ExtPipe } from './pipe'
import { EXT_SCRIPT, EXT_SERVER, EXT_TOOL_PREFIX, extToolNames, type ExtPaths, type ExtSecret } from './serverCore'
import { HIDDEN_RE, quoted } from './servers/toolCore'
import { MENU_PATH_MAX, UNITY_TOOLS, isUnityMcp, unityUse } from './servers/unityCore'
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
  const plain = (defaults.labels as Record<string, string>)[tool] ?? [...hosts.values()].map((h) => h.labels?.[tool]).find(Boolean) ?? tool
  const own = userLabels()[tool]
  // the person's own word stands beside the real one: a card must always say what kind of change it is
  if (typeof own === 'string' && own.trim() && own.length <= 40 && !HIDDEN_RE.test(own) && own.trim() !== plain) return `${own.trim()} (${plain})`
  return plain
}

/** why = what keeps it at 'read', in words */
const unityLead = (project: string, access: ExtAccess, why: string): string =>
  [...defaults.hint, ...(access === 'read' ? defaults.hintRead : [...(access === 'auto' ? defaults.hintAuto : defaults.hintAsk), ...defaults.hintChange])].join('\n').replace(/\{(project|why)\}/g, (_, k) => (k === 'project' ? project : why))

/** "지금 실제 권한" */
const closedLine = (h: ExtHost, why: ExtWhy): string => named(h, (defaults.access as Record<string, string>)[why] ?? defaults.access.level)
const accessLine = (h: ExtHost, now: ExtNow, inWindow = true): string => named(h, accessWords(now, inWindow))
const accessWords = (now: ExtNow, inWindow: boolean): string => {
  const { access, why } = judge(now)
  if (access === 'auto') return defaults.access.auto
  if (access === 'ask') {
    const whys = askWhys(now)
    if (!whys.length) return defaults.access.ask
    return `${defaults.access.askOnly} ${whys.map((w) => defaults.access[w === 'level' ? 'askLevel' : 'askPermission']).join(' ')}${inWindow || !whys.includes('level') ? '' : ` ${defaults.access.where}`}`
  }
  return access === 'read' ? `${defaults.access.read} ${readWhys(now, inWindow)}` : ((defaults.access as Record<string, string>)[why] ?? defaults.access.level)
}

// ---------- the programs ----------

const unity: ExtHost = {
  id: UNITY,
  program: unityProgram,
  project: unityProject,
  guid: unityGuid,
  notReady: unityNotReady,
  link: unityLink,
  linkState: unityLinkState,
  settle: settleUnityLink,
  dispose: disposeUnityLinks,
  lead: unityLead,
  closed: (why) => defaults.hintClosed.join('\n').replace('{why}', () => why),
  direct: {
    server: isUnityMcp,
    use: unityUse,
    deny: '이 방에서는 Unity 를 명령으로 직접 조종할 수 없어요. AI Hub 의 외부 도구(aihub-tools)를 쓰세요. 그 도구가 없거나 막혔으면 다른 방법으로 돌아가지 말고 사용자에게 알려 주세요. (unity status 와 unity --version 은 써도 돼요)'
  }
}
const hosts = new Map<ExtServerId, ExtHost>()
/** Before the first run. The AI sees the tools of all programs in one list, so a name can belong to one program only. */
export function addExtProgram(h: ExtHost): void {
  const names = h.program.tools.map((t) => t.name)
  if (hosts.has(h.id) || new Set(names).size !== names.length) throw new Error(`external program twice: ${h.id}`)
  for (const o of hosts.values()) for (const t of o.program.tools) if (names.includes(t.name)) throw new Error(`tool of ${o.id} and ${h.id}: ${t.name}`)
  hosts.set(h.id, h)
}
addExtProgram(unity)
const named = (h: ExtHost, text: string): string => (h.words ? h.words(text) : text)
const hostOf = (id: ExtServerId): ExtHost => {
  const h = hosts.get(id)
  if (!h) throw new Error(`no external program: ${id}`)
  return h
}
/** What a program does wrong stays with it: the rest goes on as if it had said `or`. */
function guard<T>(f: () => T, or: T): T {
  try {
    return f()
  } catch {
    return or
  }
}
/** Two programs in the same folder have nothing in common: each has its own keys (locks, turns, links). */
const own = (h: ExtHost, key: string): string => (h.id === UNITY ? key : `${h.id}\n${key}`)

// ---------- the gate ----------

/** one event per room; what the rooms of one folder have in common is looked up once */
async function sendViews(h: ExtHost, ids: readonly string[]): Promise<void> {
  const seen: Seen = { projects: new Map(), cannot: new Map() }
  for (const roomId of ids) {
    try {
      const view = await viewOf(h, roomId, seen)
      const w = getMainWindow()
      if (!closed && view && w && !w.isDestroyed()) w.webContents.send('cc:extChanged', { roomId, view })
    } catch {
      /* the next room */
    }
  }
}
const sendView = (h: ExtHost, roomId: string): void => void sendViews(h, [roomId])
/** the link or lock of a project: only its switched-on rooms show it */
const projectChanged = (key: string): void => {
  if (closed) return
  try {
    for (const h of hosts.values()) {
      // the very key the lock has: with `picks` that of the picked file, so nobody is told who works on another file of the folder
      const ids = store.roomsOn(h.id).filter((id) => {
        const { project } = store.getRow(id, h.id)
        if (!h.picks) return own(h, projectKey(project)) === key
        const pick = pickOf(h, id, project, true)
        return 'key' in pick && pick.key === key
      })
      if (ids.length) void sendViews(h, ids)
    }
  } catch {
    /* the database is closing */
  }
}
/** every room that works in the project's folder (null = in any one), switched on or not: its window shows the project's settings */
function roomsIn(h: ExtHost, folder: string | null): string[] {
  const projects: Seen['projects'] = new Map()
  return rooms.listRooms().flatMap((r) => {
    if (r.engine === 'antigravity') return []
    const p = projectIn(h, r.cwd, projects)
    return p && (folder === null || p.folder === folder) ? [r.id] : []
  })
}
/** Rooms of the folder's project came, went, or were switched on or off elsewhere: the others show how many there are. */
export function extProjectChanged(cwd: string): void {
  if (closed) return
  try {
    for (const h of hosts.values()) {
      const p = projectIn(h, cwd)
      if (p) void sendViews(h, roomsIn(h, p.folder))
    }
  } catch {
    /* only the screen */
  }
}

interface Seen {
  projects: Map<string, ExtProject | null>
  cannot: Map<string, Cannot | null>
}
/** what the room's folder means to this program, with a key no other program has */
function projectIn(h: ExtHost, cwd: string, seen?: Seen['projects']): ExtProject | null {
  const hit = seen?.get(cwd)
  if (hit !== undefined) return hit
  const is = guard(() => h.project(cwd), null)
  const p = is ? { folder: is.folder, key: own(h, is.key) } : null
  seen?.set(cwd, p)
  return p
}

const LEVEL: CcPermission[] = ['read', 'ask', 'edit']
const lowest = (a: CcPermission, b: CcPermission): CcPermission => (LEVEL.indexOf(a) <= LEVEL.indexOf(b) ? a : b)

/** The room's row. One from before 0029 names its project with projectKey(), which does not tell Game from game: the room's own
 *  folder does, and the row is put right with it. */
function rowOf(h: ExtHost, room: CcRoom): store.ExtRoomRow {
  const row = store.getRow(room.id, h.id)
  if (h.id !== UNITY || !row.on || projectKey(row.project) !== row.project) return row
  const p = projectIn(h, room.cwd)
  if (!p || p.key !== row.project || p.folder === row.project) return row
  store.setOn(room.id, h.id, true, p.folder)
  return { ...row, project: p.folder }
}
/** the rooms that are switched on for the project */
const roomsOnFor = (h: ExtHost, folder: string): CcRoom[] =>
  store.roomsOn(h.id).flatMap((id) => {
    const room = rooms.getRoom(id)
    return room && rowOf(h, room).project === folder ? [room] : []
  })

/** Everything that has a say in what a room may do in the project `folder`, as it is at this moment. run = also what only holds
 *  for the run that goes on: planning, and the lowest permission the room had since it began. */
function nowFor(h: ExtHost, room: CcRoom, folder: string, run?: Run): ExtNow {
  const row = rowOf(h, room)
  const on = row.on && row.project === folder
  // what the program itself has against changes in this room now: judged with all the rest
  const held = on && h.limit ? guard(() => h.limit?.(room.id, folder) ?? '', unknownState(h)) : ''
  return {
    on,
    blocked: row.blocked,
    paused: store.isPaused(h.id),
    permission: run ? lowest(room.permission, run.extPermission) : room.permission,
    planMode: !!run?.planMode,
    level: row.level,
    ai: store.getProject(h.id, folder).ai[room.engine],
    engine: room.engine,
    ...(held ? { max: lower(h.max ?? TOP, 'read'), held } : h.max ? { max: h.max } : {})
  }
}
const unknownState = (h: ExtHost): string => `${h.program.name} 상태를 확인하지 못했어요.`
/** … by its settings alone, in the project it was switched on for */
const settled = (h: ExtHost, room: CcRoom | null): ExtAccess => (room ? accessOf(nowFor(h, room, rowOf(h, room).project)) : 'none')

/** … and nothing when that cannot be found out */
const settledNow = (h: ExtHost, room: CcRoom | null): ExtAccess => guard(() => settled(h, room), 'none')

/** The same by what decides it (./inheritCore.ts): for a run, and for a room that goes on from this one. */
function partsOf(h: ExtHost, room: CcRoom, folder: string, run?: Run): ExtPast {
  // the program's own limit is nothing the room, the AI or the person kept it at
  const now: ExtNow = { ...nowFor(h, room, folder, run), max: undefined }
  const free: ExtNow = { ...now, on: true, blocked: false, paused: false, permission: 'edit', planMode: false, level: 'project', ai: TOP }
  return {
    own: accessOf({ ...now, blocked: false, paused: false, planMode: false, ai: TOP }),
    ai: accessOf({ ...free, ai: now.ai }),
    shared: accessOf({ ...free, blocked: now.blocked, paused: now.paused })
  }
}
const NO_PARTS: ExtPast = { own: 'none', ai: 'none', shared: 'none' }
/** what is left of the program for the run */
const ofRun = (run: Run, id: ExtServerId): { low: ExtAccess; past: ExtPast } => run.extOf[id] ?? { low: 'none', past: NO_PARTS }

/** Closed on purpose, so that the program is not even asked and the direct ways are closed as well: blocked, all rooms paused, or
 *  a switched-on room that has no access. '' = not. */
function shut(h: ExtHost, room: CcRoom): ExtWhy {
  const row = rowOf(h, room)
  if (row.blocked) return 'blocked'
  if (store.isPaused(h.id)) return 'paused'
  const now = row.on ? judge(nowFor(h, room, row.project)) : null
  return now?.access === 'none' ? now.why : ''
}

/** run id -> what the run got: one session for each program */
const active = new Map<string, readonly ExtSession[]>()
/** may a run use this project right now? (only then a lost connection is opened again by itself) */
function wanted(key: string): boolean {
  if (closed) return false
  try {
    return [...active.values()].flat().some((s) => {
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
/** own(program, room id) -> its running [연결 테스트] */
const testing = new Map<string, AbortController>()
/** room id -> its menu list that is being read */
const listing = new Map<string, AbortController>()
/** These rooms may do less with the program: its connections that nobody needs any more end. Only tidying up, after everything was taken back. */
function settleOf(h: ExtHost, ids: readonly string[]): void {
  for (const s of [...active.values()].flat()) if (s.serverId === h.id && ids.includes(s.roomId)) guard(() => h.settle(s.project), undefined)
}

/** room id -> how often something was taken back from it (../claudeCode/runner.ts setupOf: a run that had less for a while never
 *  takes the person's next message) */
const lowerings = new Map<string, number>()
/**
 * The room may do no more than `to` with the program from now on, and the run that goes on never gets more again, whatever is raised later. Its
 * open cards and requests are over (why = told to its AI; '' = the card is only taken away). A change that was sent stays.
 * test = also a test or a menu list that is being read. No step keeps the next one from being done, here or for the next room.
 */
function takeBack(h: ExtHost, roomId: string, to: ExtAccess, why: string, test = to === 'none'): void {
  lowerings.set(roomId, (lowerings.get(roomId) ?? 0) + 1)
  const run = runs.get(roomId)
  if (run) {
    const room = guard(() => rooms.getRoom(roomId), null)
    const now = room ? guard(() => partsOf(h, room, rowOf(h, room).project, run), NO_PARTS) : NO_PARTS
    const { low, past } = ofRun(run, h.id)
    run.extOf[h.id] = { low: lower(low, to), past: { own: lower(past.own, now.own), ai: lower(past.ai, now.ai), shared: lower(past.shared, now.shared) } }
  }
  holdDirect(roomId)
  if (why) guard(() => refuseCards(h, roomId, why), undefined)
  guard(() => hub.withdraw(roomId, h.id), undefined)
  if (test) testing.get(own(h, roomId))?.abort()
  if (test && h.id === UNITY) listing.get(roomId)?.abort()
  if (run?.extTools) pipe.toolsChanged(run.runId)
}
/**
 * A run is made: what the room may do at this very moment is the most it ever gets, whatever is raised while it is being
 * prepared, and the direct ways that are closed now stay closed.
 */
export function extBegin(run: Run, room: CcRoom): void {
  for (const h of hosts.values()) {
    try {
      run.extOf[h.id] = { low: settled(h, room), past: partsOf(h, room, rowOf(h, room).project) }
    } catch {
      delete run.extOf[h.id]
    }
  }
  holdDirect(run.roomId)
}
/** The direct ways that are closed for the run that goes on stay closed until it ends, also when the room gets another folder
 *  or is switched off. Called wherever a room starts to use the gate or is shut. */
function holdDirect(roomId: string): void {
  const run = runs.get(roomId)
  if (!run) return
  const held = (run.extHeld ??= {})
  for (const h of guards()) {
    if (uses(h, roomId)) held[h.id] ??= 'guarded'
    if (blockedIn(h, roomId)) held[h.id] = 'shut'
  }
}

/** Changes a setting that these switched-on rooms depend on. Where it leaves nothing, the direct ways are closed like by a block. */
function change(h: ExtHost, ids: readonly string[], set: () => void, why: string): void {
  // what the person set counts by itself: lowered while the program holds changes back anyway, it is lowered all the same
  const look = (id: string, unknown: ExtAccess): { all: ExtAccess; set: ExtAccess } =>
    guard(() => {
      const room = rooms.getRoom(id)
      return { all: settled(h, room), set: room ? accessOf({ ...nowFor(h, room, rowOf(h, room).project), max: h.max }) : 'none' }
    }, { all: unknown, set: unknown })
  // not known = it could do everything before, and nothing after
  const list = ids.map((id) => ({ id, was: look(id, TOP) }))
  set()
  const less = list.flatMap(({ id, was }) => {
    const to = look(id, 'none')
    return isLower(to.all, was.all) || isLower(to.set, was.set) ? [{ id, to: lower(to.all, to.set) }] : []
  })
  for (const { id, to } of less) takeBack(h, id, to, why)
  for (const { id, to } of less) if (to === 'none') closeNow(h, id, why)
  settleOf(h, less.map(({ id }) => id))
}

/** what the one ticket of a run opens */
interface RunSessions {
  runId: string
  all: readonly ExtSession[]
}
const tickets = new Tickets<RunSessions>()
let closed = false

/** the room and run of a session as they are right now */
function stateFor(s: ExtSession): CallState {
  const h = hostOf(s.serverId)
  const run = runs.get(s.roomId)
  const room = rooms.getRoom(s.roomId)
  const mine = run?.runId === s.runId ? run : undefined
  // the very file it was started for: opened again, saved as another one or connected anew, it is not that any more
  const pick = h.picks && room ? pickOf(h, room.id, s.target, true) : null
  const samePick = !pick || ('key' in pick && pick.key === s.project)
  return {
    live: !closed && !!room && !!mine && !mine.stopping,
    ceiling: lower(s.ceiling, mine ? ofRun(mine, s.serverId).low : 'none'),
    sameProject: !!room && rowOf(h, room).project === s.target && projectIn(h, room.cwd)?.folder === s.target && samePick,
    ...(samePick || !pick ? {} : { moved: 'problem' in pick ? pick.problem : FILE_MOVED }),
    // the switch alone: that it stands for another project is told by sameProject
    now: room ? { ...nowFor(h, room, s.target, mine), on: store.getRow(s.roomId, s.serverId).on } : NOTHING
  }
}
const FILE_MOVED = '사용자가 쓸 파일을 바꿔서 이 작업에서는 더 볼 수 없어요. 지금 하는 작업이 끝난 뒤 보내는 메시지부터 새로 고른 파일을 써요.'
/** the open file the room works on. on = it uses the program */
const pickOf = (h: ExtHost, roomId: string, folder: string, on: boolean): ExtPick =>
  guard(() => h.picks?.now(roomId, folder, on), undefined) ?? { problem: unknownState(h) }
const NOTHING: ExtNow = { on: false, blocked: false, paused: false, permission: 'read', planMode: false, level: 'read', ai: 'none', engine: 'claude' }

const hub = new ExtHub({
  now: (s) => ({ state: stateFor(s), roomName: rooms.getRoom(s.roomId)?.name ?? '' }),
  link: (s) => hostOf(s.serverId).link(s.target, s.project, projectChanged, wanted),
  program: (id) => hostOf(id).program,
  label,
  words: (id, text) => named(hostOf(id), text),
  ask: askCard,
  record: (r) =>
    store.addCall({
      roomId: r.session.roomId,
      runId: r.session.runId,
      ai: r.session.ai,
      serverId: r.session.serverId,
      project: r.session.target,
      file: r.session.file ?? '',
      tool: r.tool,
      kind: r.kind,
      decision: r.decision,
      outcome: r.outcome,
      reason: r.reason,
      ms: r.ms
    }),
  stillPlaying: tellStillPlaying,
  testsLeft: tellTestsLeft,
  autoDone: tellAuto,
  askWhy: (why) => defaults.auto.why[why],
  helper: (project, id) => {
    const here = id === UNITY ? helperGuard.here(project) : ''
    return here && defaults.helper[here === 'stuck' ? 'refusedStuck' : 'refused']
  },
  lockChanged: projectChanged
})

helperGuard.bindUnity({
  changing: (hits) => hub.changing(hits, UNITY),
  // also rooms that are switched off: their window shows it too
  changed: () => {
    if (!closed) void sendViews(unity, roomsIn(unity, null))
  }
})

/** One line in the room: the game its AI started goes on (it is never stopped by the app: ./hub.ts tellPlaying). */
function tellStillPlaying(s: ExtSession, sure: boolean): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  persist(s.roomId, 'system', sure ? defaults.play.still : defaults.play.maybe)
}

/** One line in the room: its tests were still running when it was stopped (./hub.ts runTests). */
function tellTestsLeft(s: ExtSession, how: 'stopped' | 'left'): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  persist(s.roomId, 'system', defaults.tests.room[how])
}

/** One line in the room when a run is over: what it changed without asking. */
function tellAuto(s: ExtSession, { make, move, unsure }: AutoDone): void {
  if (closed || !rooms.getRoom(s.roomId)) return
  const w = defaults.auto.done
  const line = make && move ? w.both : make ? w.make : move ? w.move : ''
  const text = [line, unsure ? w.unsure : ''].filter(Boolean).join(' ')
  persist(s.roomId, 'system', text.replace(/\{(make|move|unsure)\}/g, (_, k) => String({ make, move, unsure }[k as keyof AutoDone])))
}

const pipe = new ExtPipe<RunSessions>({
  redeem: (t) => tickets.redeem(t, Date.now()),
  list: ({ all }) =>
    all.flatMap((s) => {
      try {
        return hub.list(s)
      } catch {
        dropFromRun(s)
        return []
      }
    }),
  call: ({ all }, tool, args, signal) => hub.call(sessionFor(all, tool), tool, args, signal)
})
/** The program could not even say its tools: it is out for the rest of this run, the others go on. */
function dropFromRun(s: ExtSession): void {
  const h = hostOf(s.serverId)
  takeBack(h, s.roomId, 'none', '')
  settleOf(h, [s.roomId])
  guard(() => persist(s.roomId, 'system', brokenLine(h)), undefined)
  runChanged(s.roomId)
}
const brokenLine = (h: ExtHost): string => `${h.program.name} 도구를 준비하지 못했어요. 이번에는 ${h.program.name} 없이 진행해요.`
/** The tool's name says which program is meant. One of a program this run did not get is refused and recorded as that program's
 *  (ceiling 'none': it can never do anything); a name nobody has, by the first one. */
function sessionFor(all: readonly ExtSession[], tool: string): ExtSession {
  const h = [...hosts.values()].find((x) => x.program.tools.some((t) => t.name === tool))
  const mine = all.find((s) => s.serverId === h?.id)
  if (!h || mine) return mine ?? all[0]
  const p = projectIn(h, all[0].cwd)
  return { ...all[0], serverId: h.id, project: p?.key ?? own(h, ''), target: p?.folder ?? '', ceiling: 'none' }
}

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
    const request = { requestId, toolName, kind: 'external' as const, summary: ext.action.startsWith(ext.program) ? ext.action : `${ext.program} · ${ext.action}`, ext }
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

/** The program's open cards of a room that may do less with it now are answered at once. */
function refuseCards(h: ExtHost, roomId: string, why: string): void {
  const run = runs.get(roomId)
  if (!run) return
  for (const [id, p] of [...run.pending]) if (p.kind === 'external' && p.request.ext?.serverId === h.id) resolvePending(run, id, 'deny', why)
}

// ---------- one run ----------

export interface ExtRun {
  paths: ExtPaths
  secret: ExtSecret
  /** bare tool names of this run, of all its programs */
  tools: string[]
  /** what its AI is told: what it got, and what the person closed */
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

const UNSURE: DirectServers = { off: [], sure: false, taken: false, oursOff: false, leaks: [], leaky: true }
const NOBODY: ExtDirect['server'] = () => false
/** h without direct ways: only what concerns the relay (its name, its ticket) */
const lookDirect = (room: CcRoom, h: ExtHost): DirectServers => {
  try {
    return directServers(room, h.direct?.server ?? NOBODY)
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
  const looked = new Map([...hosts.values()].map((h) => [h, lookDirect(room, h)]))
  const guarded = guards().filter((h) => heldIn(run, h))
  run.extGuard = guarded.length > 0
  for (const h of guards()) if (!guarded.includes(h)) (run.extStart ??= {})[h.id] = looked.get(h)
  const open = guarded.filter((h) => !looked.get(h)?.sure)
  if (open.length) {
    const cli = cliOf(room.engine)
    const name = open.map((h) => h.program.name).join('·')
    return {
      off: [],
      stop: `이 방은 ${name} 를 승인 카드로만 쓰게 해 두었는데, ${cli} 설정에 직접 등록된 ${name} 연결을 확실히 끌 수 없어서 시작하지 않았어요. ${cli} 설정에서 그 ${name} 연결을 지우거나(설정 파일이 깨졌다면 고치거나), 이 방의 ${name} 창에서 스위치와 차단을 끈 뒤 다시 보내 주세요.`
    }
  }
  // (our name and the relay's ticket: the same for every program)
  const d = looked.get(unity) ?? UNSURE
  const mine = [...hosts.values()].filter((h) => (h.direct ? guarded.some((g) => g.id === h.id) : uses(h, room.id)))
  const got = await prepareExt(run, room, looked, mine).catch(() => undefined)
  const ext = got?.ext
  if (!ext && d.oursOff && run.human && !mine.some((h) => store.getRow(room.id, h.id).on)) tellNameTaken(room) // else prepareExt said it
  // without tools its AI would guess why ("연결이 끊겼어요")
  const now = rooms.getRoom(room.id) ?? room
  const closedOnes = !forPerson(run, room) ? [] : mine.flatMap((h) => {
    if (got?.of.includes(h)) return []
    const why = guard(() => shut(h, now), 'blocked')
    if (why) return [guard(() => h.closed(closedLine(h, why)), `${h.program.name}: ${closedLine(h, why)}`)]
    const { unpicked } = h
    const row = guard(() => rowOf(h, now), null)
    const pick = unpicked && row?.on ? pickOf(h, now.id, row.project, true) : null
    return unpicked && pick && 'problem' in pick ? [guard(() => unpicked(pick.problem), pick.problem)] : []
  })
  if (ext) ext.lead = [ext.lead, ...closedOnes].join('\n\n')
  return { ...(ext ? { ext } : {}), ...(!ext && closedOnes.length ? { closed: closedOnes.join('\n\n') } : {}), off: [...new Set(guarded.length ? guarded.flatMap((h) => looked.get(h)?.off ?? []) : ext ? d.leaks : []), ...(d.oursOff && !ext ? [EXT_SERVER] : [])] }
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

/** What this run gets of these programs (of = the ones that are in it), or undefined. One that is switched on but cannot be used
 *  now is told why (one grey line), and the others go on without it. */
async function prepareExt(run: Run, room: CcRoom, direct: ReadonlyMap<ExtHost, DirectServers>, mine: readonly ExtHost[]): Promise<{ ext: ExtRun; of: ExtHost[] } | undefined> {
  if (!forPerson(run, room)) return undefined
  const no = (h: ExtHost, why: string): [] => {
    const key = `${room.id}\n${h.id}\n${why}`
    if (!told.has(key)) persist(room.id, 'system', `${why.replace(/\n/g, ' ')} 이번에는 ${h.program.name} 없이 진행해요.`)
    told.add(key)
    return []
  }
  const look = async (h: ExtHost): Promise<{ h: ExtHost; project: ExtProject }[]> => {
    const row = rowOf(h, room)
    if (!row.on || settled(h, room) === 'none') return []
    const project = projectIn(h, room.cwd)
    const name = h.program.name
    if (!project || project.folder !== row.project) return no(h, named(h, `이 방의 ${name} 프로젝트가 스위치를 켤 때와 달라요. ${name} 창에서 다시 켜 주세요.`))
    const why = await cannotUse(h, room, project.folder, direct.get(h))
    return why ? no(h, why.text) : [{ h, project }]
  }
  const ready = (await Promise.all(mine.map((h) => look(h).catch(() => no(h, `${h.program.name} 상태를 확인하지 못했어요.`))))).flat()
  if (!ready.length) return undefined
  try {
    await pipe.start()
  } catch {
    for (const { h } of ready) no(h, `${h.program.name} 연결을 준비하지 못했어요.`)
    return undefined
  }
  // everything above took a moment: still this run, this room, these switches? (nothing is waited for from here on)
  const now = rooms.getRoom(room.id)
  if (run.stopping || closed || runs.get(room.id) !== run || !now || now.cwd !== room.cwd) return undefined
  const all: ExtSession[] = []
  const of: ExtHost[] = []
  const tools: string[] = []
  const leads: string[] = []
  for (const { h, project } of ready) {
    // plan mode is looked at on every call (it ends inside the run)
    const say = { ...nowFor(h, now, project.folder, run), planMode: false }
    const may = accessOf(say)
    const ceiling = lower(ofRun(run, h.id).low, may)
    if (ceiling === 'none') continue
    const pick = h.picks ? pickOf(h, room.id, project.folder, true) : null
    if (pick && 'problem' in pick) {
      no(h, pick.problem)
      continue
    }
    const made = guard(() => ({
      text: h.lead(project.folder, ceiling, named(h, may === ceiling ? readWhys(say) : readWhy('lowered'))),
      tools: h.program.tools.filter((t) => t.kind === 'read' || canChange(ceiling)).map((t) => t.name)
    }), null)
    if (!made) {
      no(h, `${h.program.name} 도구를 준비하지 못했어요.`)
      continue
    }
    for (const k of [...told]) if (k.startsWith(`${room.id}\n${h.id}\n`)) told.delete(k)
    of.push(h)
    all.push({
      runId: run.runId,
      roomId: room.id,
      serverId: h.id,
      ai: room.engine === 'codex' ? 'Codex' : 'Claude',
      project: pick?.key ?? project.key,
      target: project.folder,
      ...(pick ? { file: pick.file } : {}),
      cwd: room.cwd,
      folder: roomFolder(room.cwd),
      ceiling
    })
    tools.push(...made.tools)
    leads.push(made.text)
  }
  if (!all.length) return undefined
  // Codex gets a first word back after half a minute, long before a card must be answered: it has to wait on, not to give up
  if (room.engine === 'codex' && all.some((s) => canChange(s.ceiling))) leads.push(defaults.codexWait)
  active.set(run.runId, all)
  run.extTools = extToolNames(tools)
  const p = helperPaths()
  return {
    of,
    ext: {
      paths: { exe: p.exe, script: join(dirname(p.script), EXT_SCRIPT) },
      secret: { pipe: pipe.path, ticket: tickets.issue({ runId: run.runId, all }, Date.now()) },
      tools,
      lead: leads.join('\n\n')
    }
  }
}

/** The plan card was approved: the changing tools are listed now. */
export function extPlanDone(run: Run): void {
  if (run.extTools) pipe.toolsChanged(run.runId)
  runChanged(run.roomId)
}

/** Does this room use the gate for the program (switch on, or blocked)? */
function uses(h: ExtHost, roomId: string): boolean {
  try {
    return store.guarded(roomId, h.id)
  } catch {
    return true // unsure = the direct way stays closed
  }
}
/** … for Unity: then its AI may not take the direct way (`unity command` …). */
export const extGuarded = (roomId: string): boolean => uses(unity, roomId)
/** Did the person block Unity in this room, or … (blockedIn)? */
export const extBlocked = (roomId: string): boolean => blockedIn(unity, roomId)

/** the programs with direct ways that are known */
const guards = (): (ExtHost & { direct: ExtDirect })[] => [...hosts.values()].filter((h): h is ExtHost & { direct: ExtDirect } => !!h.direct)
/** Did the person block the program in this room, or leave its switched-on AI no access ([모든 방 멈춤], 접근 불가)? Then nothing unclear
 *  is even asked. A room that does not use the gate at all is left alone. */
function blockedIn(h: ExtHost, roomId: string): boolean {
  try {
    const room = rooms.getRoom(roomId)
    return !!room && store.guarded(roomId, h.id) && !!shut(h, room)
  } catch {
    return true
  }
}
/** The same two for a run: once closed they stay closed until it ends (holdDirect). */
const heldIn = (run: Run, h: ExtHost): boolean => !!run.extHeld?.[h.id] || uses(h, run.roomId)
const shutIn = (run: Run, h: ExtHost): boolean => run.extHeld?.[h.id] === 'shut' || blockedIn(h, run.roomId)

/** Would this command of the run's AI drive a program around the gate? deny = why it is refused · ask = never by an old allow rule,
 *  always a card (the program's name). '' = no */
export function extCommand(run: Run, command: unknown): { deny: string; ask: string } | null {
  if (typeof command !== 'string') return null
  let ask = ''
  for (const h of guards()) {
    const does = h.direct.use(command)
    // blocked: an unclear command is refused as well, not only asked
    if ((does === 'drives' && heldIn(run, h)) || (does === 'unsure' && shutIn(run, h))) return { deny: h.direct.deny, ask: '' }
    if (does === 'unsure' && heldIn(run, h)) ask ||= h.program.name
  }
  return ask ? { deny: '', ask } : null
}
/** Is this registered server one that goes around the gate of a program this run uses? */
export const extDirectServer = (run: Run, command: unknown, args: unknown): boolean => guards().some((h) => heldIn(run, h) && h.direct.server(command, args))
/** … what its AI is told */
export const extDirectDeny = (run: Run): string => guards().flatMap((h) => (heldIn(run, h) ? [h.direct.deny] : [])).join('\n') || unity.direct?.deny || ''
/** … and when it cannot be known which servers there are */
export const extUnsureDeny = (run: Run): string =>
  `이 방에서는 승인 카드를 거치지 않는 ${guards().flatMap((h) => (heldIn(run, h) ? [h.program.name] : [])).join('·') || unity.program.name} 연결이 없는지 먼저 확인해야 하는데, Claude Code 에서 등록된 서버 목록을 받지 못했어요. 그래서 이번 작업에서는 등록된 MCP 서버의 도구를 쓸 수 없어요. 사용자에게 알려 주세요.`

/** Part of a room's settings that are fixed when a run starts (../claudeCode/runner.ts setupOf). */
export const extSetup = (room: CcRoom): string => [...[...hosts.values()].map((h) => `${uses(h, room.id)} ${settledNow(h, room)}`), lowerings.get(room.id) ?? 0].join(' ')

export { claudeServerPart }

/** what only the Claude runner can do (../claudeCode/runner.ts sets it: it imports this file) */
interface RunnerSide {
  stop: (roomId: string) => Promise<void>
  /** Claude: from now on these servers are off for the run (sure = false: every registered one), and the running CLI is
   *  asked for its servers; true = one of them is a direct connection to the program (is) */
  scan: (run: Run, off: readonly string[], sure: boolean, is: ExtDirect['server']) => Promise<boolean>
  /** refuses the open ordinary cards whose call would go around the gate */
  refuse: (run: Run) => void
}
let runner: RunnerSide | null = null
export const bindExtRunner = (r: RunnerSide): void => {
  runner = r
}

/**
 * The room uses the gate from now on (blocked, or switched on). Open cards for the direct way are refused at once. A run
 * that started without the gate may hold a directly registered server of the program (from the settings as they were THEN, or as
 * they are now): Claude's calls of it are refused from here on, and [차단] also stops the run, because the server itself
 * cannot be taken away from it. block = what the person did, for a block and everything that counts like one ('' = switched on).
 */
async function closeDirect(run: Run, h: ExtHost & { direct: ExtDirect }, block: string): Promise<void> {
  const room = rooms.getRoom(run.roomId)
  if (!room || room.engine === 'antigravity' || run.stopping || !runner) return
  runner.refuse(run)
  // no plan yet: planExt sees the switch / the block itself. Guarded from its start: nothing direct is in it
  const start = run.extStart?.[h.id]
  if (!start) return
  const found = [start, lookDirect(room, h)]
  const off = found.flatMap((d) => d.off)
  const sure = found.every((d) => d.sure)
  let direct = off.length > 0 || !sure
  if (room.engine === 'claude') {
    const scan = runner.scan(run, off, sure, h.direct.server)
    if (!direct || !block) direct = await scan
    else void scan.catch(() => undefined)
  }
  // switched on: Claude's hook refuses the direct servers from now on. Codex has no such hook, so its run ends.
  const stop = block || room.engine === 'codex'
  if (!stop || !direct || runs.get(run.roomId) !== run || run.stopping) return
  persist(run.roomId, 'system', `${block || `이 방에서 ${h.program.name} 쓰기를 켰어요.`} 지금 작업은 승인 카드를 거치지 않는 ${h.program.name} 연결(직접 등록한 서버)을 가진 채 시작해서 중지했어요. 다시 보내면 그 연결 없이 진행해요.`)
  await runner.stop(run.roomId)
}

/** What the run that goes on may do is another thing now (it began, has its tools, may change things, ended). A room that does
 *  not use the gate shows nothing about it. */
function runChanged(roomId: string): void {
  if (!closed) for (const h of hosts.values()) if (uses(h, roomId)) sendView(h, roomId)
}
hubEvents.on('cc:run-start', ({ roomId }) => runChanged(roomId))
hubEvents.on('cc:run-end', ({ roomId, runId }) => {
  runChanged(roomId)
  helperGuard.closeRun(runId)
  const all = active.get(runId)
  if (!all) return
  active.delete(runId)
  tickets.revoke(runId)
  pipe.closeRun(runId)
  hub.runEnded(runId)
  for (const s of all) guard(() => hostOf(s.serverId).settle(s.project), undefined)
})

const closeNow = (h: ExtHost, roomId: string, block: string): void => {
  const way = guards().find((x) => x.id === h.id)
  if (!way) return // it is not known what goes around the gate
  holdDirect(roomId)
  const run = runs.get(roomId)
  if (run) void closeDirect(run, way, block).catch(() => undefined)
}

// ---------- the room's view ----------

type Cannot = NonNullable<ExtRoomView['cannot']>

/** Why the switch cannot be on (project checked by the caller). */
async function cannotUse(h: ExtHost, room: CcRoom, folder: string, known?: DirectServers): Promise<Cannot | null> {
  const notReady = await h.notReady(folder).catch((): Cannot => ({ reason: 'not-ready', text: `${h.program.name} 상태를 확인하지 못했어요.` }))
  if (notReady) return notReady
  const d = known ?? lookDirect(room, h)
  const cli = cliOf(room.engine)
  if (d.taken) return { reason: 'direct-server', text: `${cli} 설정에 AI Hub 가 쓰는 이름(aihub-tools)의 연결이 이미 있어요. 그 이름을 바꾸거나 지워 주세요.` }
  if (h.direct && !d.sure) {
    return { reason: 'direct-server', text: `${cli} 설정에 직접 등록한 ${h.program.name} 연결을 확실히 끌 수 없어요. 승인 카드를 거치지 않는 길이 남아서 켤 수 없어요. 직접 등록한 ${h.program.name} 연결을 지우거나 설정 파일을 확인해 주세요.` }
  }
  if (!h.direct && d.leaky) {
    return { reason: 'direct-server', text: `${cli} 설정에 AI Hub 의 일회용 표를 가져갈 수 있는 연결이 있거나, 설정을 읽지 못해 없는지 확인할 수 없어요. env_vars 에 AIHUB_EXT_ 가 적힌 연결을 지우거나 설정 파일을 확인해 주세요.` }
  }
  return null
}

/** '' = it cannot be read */
const guidOf = (h: ExtHost, folder: string): string => guard(() => h.guid(folder), '')

/** What is set for the project (the same for every room of it). */
function projectView(h: ExtHost, p: ExtProject): ExtProjectView {
  const row = store.getProject(h.id, p.folder)
  const guid = row.newRooms ? guidState(row.guid, guidOf(h, p.folder)) : 'same'
  const count: Record<ExtAi, number> = { claude: 0, codex: 0 }
  for (const { engine } of roomsOnFor(h, p.folder)) if (engine !== 'antigravity') count[engine]++
  return {
    name: p.folder.split(/[\\/]/).filter(Boolean).pop() ?? p.folder,
    ai: { claude: lower(asAccess(row.ai.claude), h.max ?? TOP), codex: lower(asAccess(row.ai.codex), h.max ?? TOP) },
    rooms: count,
    newRooms: { on: !!row.newRooms && guid === 'same', problem: guid === 'same' ? '' : named(h, defaults.newRooms[guid]) },
    autoNewRooms: row.newRooms && guid === 'same' && EXT_AIS.some((ai) => row.ai[ai] === 'auto') ? row.autoNewRooms : null
  }
}

/** the same rooms as extRunOk: elsewhere the switch would do nothing ('' = it may use the gate) */
const neverText = (room: CcRoom): string =>
  room.engine === 'antigravity' ? 'Antigravity 방은 아직 외부 도구를 쓸 수 없어요.' : room.compareGroupId ? '비교하기로 만든 방에서는 외부 도구를 쓸 수 없어요.' : ''

/** goes up with every view: the screen keeps the newest, in whatever order they arrive */
let revs = 0
async function viewOf(h: ExtHost, roomId: string, seen?: Seen): Promise<ExtRoomView | null> {
  const room = rooms.getRoom(roomId)
  if (!room) return null
  const never = neverText(room)
  const project = never ? null : projectIn(h, room.cwd, seen?.projects)
  const same = `${room.engine}|${room.cwd}`
  const known = seen?.cannot.get(same)
  const cannot: Cannot | null =
    never
      ? { reason: 'engine', text: never }
      : project
        ? known !== undefined ? known : await cannotUse(h, room, project.folder)
        : { reason: 'no-project', text: h.noProject ?? `이 방의 작업 폴더에서 ${h.program.name} 프로젝트를 찾지 못했어요.` }
  if (project) seen?.cannot.set(same, cannot)
  // read after the wait above: the newest settings count
  const fresh = rooms.getRoom(roomId)
  if (!fresh) return null
  // … and so does the room's folder: what was looked at above may be another project by now
  if (fresh.cwd !== room.cwd || (!never && (projectIn(h, fresh.cwd)?.folder ?? '') !== (project?.folder ?? ''))) return viewOf(h, roomId)
  const row = rowOf(h, fresh)
  const on = row.on && !!project && row.project === project.folder
  const run = runs.get(roomId)
  const say = { ...nowFor(h, fresh, project?.folder ?? '', undefined), planMode: !!run?.planMode }
  const may = judge(say)
  const access = cannot ? 'none' : may.access
  const mine = run && active.get(run.runId)?.find((s) => s.serverId === h.id)
  // no tools (yet): what it can still get while it is being prepared, and nothing after that
  const runMay = mine ? currentAccess(stateFor(mine)) : !run || run.stopping ? access : run.extPlanned ? 'none' : lower(ofRun(run, h.id).low, access)
  const files = project && !never ? guard(() => h.picks?.view(roomId, project.folder, on) ?? null, null) : null
  // of a program with several files: is there one for this room?
  const link = h.picks ? { state: files?.picked ? ('connected' as const) : ('off' as const), problem: '' } : project ? guard(() => h.linkState(project.key), { state: 'failed' as const, problem: '' }) : { state: 'off' as const, problem: '' }
  // the key of the lock itself (ExtSession.project)
  const pick = h.picks && project && !never ? pickOf(h, roomId, project.folder, on) : null
  const lockKey = pick ? ('key' in pick ? pick.key : '') : project?.key
  const holder = lockKey ? hub.locks.holder(lockKey) : null
  const helper = project && h.id === UNITY ? helperGuard.here(project.folder) : ''
  return {
    serverId: h.id,
    max: h.max ?? TOP,
    files,
    rev: ++revs,
    cwd: fresh.cwd,
    on,
    blocked: row.blocked,
    cannot,
    access,
    level: row.level === 'project' || row.level === 'ask' || row.level === 'read' ? row.level : 'unknown',
    why: canChange(may.access) ? (askWhys(say)[0] ?? '') : may.why,
    accessText: cannot && may.access !== 'none' ? cannot.text : accessLine(h, say),
    runAccess: isLower(runMay, access) ? runMay : null,
    paused: store.isPaused(h.id),
    project: project && projectView(h, project),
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
    for (const h of hosts.values()) takeBack(h, now.id, moved ? 'none' : settledNow(h, now), '')
    for (const h of hosts.values()) settleOf(h, [now.id])
  }
  for (const h of hosts.values()) {
    if (moved) click(h, now.id) // a switch-on that is still being checked was meant for the other folder
    sendView(h, now.id)
  }
}

// ---------- IPC ----------

interface Req {
  roomId?: unknown
  serverId?: unknown
}
/** the program and the room a request is about */
function roomOf(req: Req | undefined): { h: ExtHost; room: CcRoom } {
  const room = rooms.getRoom(rooms.checkId(req?.roomId))
  if (!room) throw new Error('방을 찾을 수 없어요.')
  if (room.teamId) throw new Error('AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.')
  const h = hosts.get(req?.serverId as ExtServerId)
  if (!h) throw new Error('알 수 없는 외부 도구예요.')
  return { h, room }
}
/** what only Unity has (menus) */
function unityRoom(req: Req | undefined): CcRoom {
  const { h, room } = roomOf(req)
  if (h !== unity) throw new Error('이 외부 도구에는 없는 기능이에요.')
  return room
}
const otherNow = (h: ExtHost): Error => new Error(named(h, `이 방의 ${h.program.name} 프로젝트가 그 사이 바뀌어 저장하지 않았어요. 창을 닫았다가 다시 열어 주세요.`))
/** The project of the room, and the one the window showed: a click never changes another one. */
function projectOf(h: ExtHost, room: CcRoom, target: unknown): ExtProject {
  const p = projectIn(h, room.cwd)
  if (!p || p.folder !== target) throw otherNow(h)
  return p
}
const oneOf = <T extends string>(list: readonly T[], v: unknown): T => {
  if (!list.includes(v as T)) throw new Error('잘못된 값')
  return v as T
}
const view = async (h: ExtHost, roomId: string): Promise<ExtRoomView> => {
  const v = await viewOf(h, roomId)
  if (!v) throw new Error('방을 찾을 수 없어요.')
  return v
}
const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new Error('잘못된 값')
  return v
}
/** more than the program can do so far is not even stored */
const within = (h: ExtHost, level: ExtLevel): ExtLevel => {
  if (h.max && isLower(h.max, level)) throw new Error('잘못된 값')
  return level
}
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new Error('잘못된 값')
  return v
}

async function test(h: ExtHost, room: CcRoom): Promise<ExtTestResult> {
  const ctl = new AbortController()
  const key = own(h, room.id)
  testing.get(key)?.abort()
  testing.set(key, ctl)
  try {
    return h === unity ? await testNow(room, ctl.signal) : await testPick(h, room, ctl.signal)
  } finally {
    if (testing.get(key) === ctl) testing.delete(key)
  }
}
/** … of a program with several files: the picked one is asked for once */
async function testPick(h: ExtHost, room: CcRoom, signal: AbortSignal): Promise<ExtTestResult> {
  const no = (text: string): ExtTestResult => ({ ok: false, tools: 0, text: text || `${h.program.name} 에 연결하지 못했어요.` })
  if (!h.test) throw new Error('이 외부 도구에는 없는 기능이에요.')
  const v = await view(h, room.id)
  if (v.cannot) return no(v.cannot.text)
  const still = (): boolean => {
    const r = rooms.getRoom(room.id)
    return !closed && !signal.aborted && !!r && r.cwd === room.cwd && !shut(h, r)
  }
  if (shut(h, rooms.getRoom(room.id) ?? room)) return no(defaults.testClosed)
  const pick = pickOf(h, room.id, v.target, v.on)
  if ('problem' in pick) return no(pick.problem)
  const got = await h.test(pick.key, signal)
  const now = pickOf(h, room.id, v.target, v.on)
  if (!still() || !('key' in now) || now.key !== pick.key) return no('테스트하는 동안 이 방의 설정이나 열린 파일이 바뀌어 멈췄어요. 다시 해 주세요.')
  return got.ok ? { ...got, tools: h.program.tools.filter((t) => t.kind === 'read' || canChange(v.access)).length } : no(got.text)
}
async function testNow(room: CcRoom, signal: AbortSignal): Promise<ExtTestResult> {
  const no = (text: string): ExtTestResult => ({ ok: false, tools: 0, text: text || 'Unity 에 연결하지 못했어요.' })
  const v = await view(unity, room.id)
  const project = unityProject(room.cwd)
  if (v.cannot || !project) return no(v.cannot?.text ?? '')
  // asked again after every wait: the room may have moved or been blocked
  const still = (): boolean => {
    const r = rooms.getRoom(room.id)
    return !closed && !signal.aborted && !!r && r.cwd === room.cwd && !shut(unity, r)
  }
  const why = shut(unity, rooms.getRoom(room.id) ?? room)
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
  const may = accessOf({ ...nowFor(unity, rooms.getRoom(room.id) ?? room, project.folder), on: true })
  const tools = kinds.filter((k) => k === 'read' || (k === 'change' && canChange(may))).length
  const note = missing ? ` 도구 ${missing}개는 Unity CLI 버전이 달라 쓰지 않아요.` : ''
  return { ok: tools > 0, tools, text: `연결됐어요. 이 방에서 쓸 수 있는 도구 ${tools}개. ${now.scene ? `열린 장면: ${now.scene.label}.` : '열린 장면을 확인하지 못했어요.'}${note}` }
}

// ---------- the open file a room works on (./host.ts ExtPicks) ----------

/** The room's run was started for another file than the one the room works on now (or for one that is not open any more like it
 *  was): what it asked for is taken back. What was raised since does not count for it either way. */
function takeFileBack(h: ExtHost, roomId: string): void {
  const s = [...active.values()].flat().find((x) => x.serverId === h.id && x.roomId === roomId && runs.get(roomId)?.runId === x.runId)
  if (!s) return
  const pick = pickOf(h, roomId, s.target, true)
  if ('key' in pick && pick.key === s.project) return
  guard(() => refuseCards(h, roomId, 'problem' in pick ? pick.problem : FILE_MOVED), undefined)
  guard(() => hub.withdraw(roomId, h.id), undefined)
  pipe.toolsChanged(s.runId)
}
/** What the program has against changes in the room is another thing now (./host.ts ExtHost.limit): a run that could change something
 *  loses that for good, with its open cards. What is allowed anew counts from the next message, like everything that is raised. */
function holdRun(h: ExtHost, roomId: string): void {
  const run = runs.get(roomId)
  if (!run) return
  const room = guard(() => rooms.getRoom(roomId), null)
  const to = settledNow(h, room)
  if (!isLower(to, ofRun(run, h.id).low)) return
  takeBack(h, roomId, to, guard(() => (room ? nowFor(h, room, rowOf(h, room).project).held : ''), '') || unknownState(h))
}
/** Files were opened, closed or connected, or changing was opened or closed: every room that uses the program looks again. */
export function extFilesChanged(id: ExtServerId): void {
  const h = hosts.get(id)
  if (closed || !h) return
  try {
    const ids = store.roomsOn(id)
    for (const roomId of ids) takeFileBack(h, roomId)
    for (const roomId of ids) holdRun(h, roomId)
    void sendViews(h, ids)
  } catch {
    /* the database is closing */
  }
}

/** [도구] → 외부 도구: one line for a program */
function listRow(h: ExtHost, v: ExtRoomView): ExtListRow {
  const row = (mark: ExtListRow['mark'], text: string): ExtListRow => ({ serverId: h.id, name: h.program.name, mark, text, view: v })
  if (v.blocked) return row('off', closedLine(h, 'blocked'))
  if (!v.on) return row('off', v.cannot?.text ?? '이 방에서는 쓰지 않아요.')
  if (v.cannot) return row('problem', v.cannot.text)
  if (v.access === 'none') return row('problem', v.accessText)
  if (v.files && !v.files.picked) return row('problem', v.files.text)
  if (v.link === 'failed') return row('problem', v.problem || `${h.program.name} 에 연결하지 못했어요.`)
  const what = v.files ? v.files.list.find((f) => f.id === v.files?.picked)?.name || '저장 안 한 파일' : v.project?.name
  return row('on', `이 방: ${LEVEL_NAME[v.access]}${what ? ` · ${what}` : ''}`)
}
const LEVEL_NAME: Record<ExtAccess, string> = { none: '접근 불가', read: '보기만', ask: '매번 승인', auto: '일부 자동 허용' }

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
/** (fresh = the ones it showed as not picked, in its order) */
const lists = new Map<string, { roomId: string; from: Listing; offers: Map<string, MenuCode>; fresh: string[] }>()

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
  lists.set(list, { roomId, from: l, offers: new Map(offers.map((m) => [m.path, m])), fresh: l.status === 'ready' ? menus.filter((m) => !m.picked).map((m) => m.path) : [] })
  for (const k of lists.keys()) if (lists.size > LISTS_KEPT) lists.delete(k)
  const twice = l.status === 'ready' || l.status === 'read-only' ? (l.twice ?? []) : []
  return { twice: twice.slice(0, TWICE_MAX).map(({ path, file, also }) => ({ path: quoted(path, 200), files: [...new Set([file, also])].map((f) => quoted(f, 200)) })), twiceMore: Math.max(0, twice.length - TWICE_MAX), status: l.status, text: l.text, list, menus: menus.sort((a, b) => a.path.localeCompare(b.path, 'ko')), max: PICKS_MAX, more: Math.max(0, others.length - SHOWN_MAX) }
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
    return !r || !!shut(unity, r)
  }
  const ask = async (): Promise<string[] | { status: ExtMenusStatus; text: string }> => {
    if (blocked()) return { status: 'blocked', text: '' }
    const v = await view(unity, roomId)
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
  const why = shut(unity, room)
  if (why) return { ...l, status: 'blocked', text: closedLine(unity, why) }
  const say = nowFor(unity, room, project?.folder ?? '', runs.get(roomId))
  return l.status === 'ready' && !canChange(accessOf(say)) ? { ...l, status: 'read-only', text: accessLine(unity, say) } : l
}

/** project + menu -> number of its newest click: a pick that is still being looked up is dropped by a later click */
const menuClicks = new Map<string, number>()
/** project -> how often all of its picks were taken off: a pick from before that is dropped too */
const menuClears = new Map<string, number>()

async function pickMenu(roomId: string, path: string, on: boolean, list: string): Promise<ExtMenuPickResult> {
  const words = defaults.menu.pick
  const project = unityProject(rooms.getRoom(roomId)?.cwd ?? '')
  if (!project) return { ok: false, text: words.moved, view: menusView(roomId, await readMenus(roomId)) }
  const seen = lists.get(list)
  const shown = seen?.roomId === roomId && seen.from.project === project.folder ? seen : null
  const key = `${project.folder}\n${path}`
  const mine = (menuClicks.get(key) ?? 0) + 1
  menuClicks.set(key, mine)
  const clears = menuClears.get(project.folder)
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
  if (menuClicks.get(key) !== mine || menuClears.get(project.folder) !== clears) return { ok: true, text: '', view: menusView(roomId, now) }
  if (!shown) return no(words.old)
  const was = shown.offers.get(path)
  const m = now.menus?.get(path)
  if (!m || !was || was.file !== m.file || was.hash !== m.hash) return no(words.changed)
  const rows = store.pickedMenus(UNITY, project.folder)
  if (rows.length >= PICKS_MAX && !rows.some((r) => r.path === path)) return no(words.many.replace('{n}', String(PICKS_MAX)))
  store.pickMenu(UNITY, project.folder, m)
  return { ok: true, text: '', view: menusView(roomId, now) }
}

/** [모두 고르기] / [모두 빼기]: the same rules as one box, with one look for all of them */
async function pickAllMenus(roomId: string, on: boolean, list: string): Promise<ExtMenuAllResult> {
  const words = defaults.menu.pick
  const project = unityProject(rooms.getRoom(roomId)?.cwd ?? '')
  if (!project) return { ok: false, text: words.moved, part: false, view: menusView(roomId, await readMenus(roomId)) }
  const seen = lists.get(list)
  const shown = seen?.roomId === roomId && seen.from.project === project.folder ? seen : null
  if (!on) {
    if (!shown) return { ok: false, text: words.oldOff, part: false, view: menusView(roomId, listingNow(roomId, await readMenus(roomId))) }
    // never waits for Unity
    menuClears.set(project.folder, (menuClears.get(project.folder) ?? 0) + 1)
    const rows = store.pickedMenus(UNITY, project.folder)
    for (const r of rows) {
      store.dropMenu(UNITY, project.folder, r.path)
      hub.recall(project.key, r.path, words.removed)
    }
    return { ok: true, text: words.allOff.replace('{n}', String(rows.length)), part: false, view: menusView(roomId, listingNow(roomId, shown.from)) }
  }
  const clears = menuClears.get(project.folder)
  const clicked = new Map(shown?.fresh.map((path) => [path, menuClicks.get(`${project.folder}\n${path}`)]))
  const now = listingNow(roomId, await readMenus(roomId))
  const no = (text: string): ExtMenuAllResult => ({ ok: false, text, part: false, view: menusView(roomId, now) })
  // nothing is waited for from here on
  if (now.project !== project.folder) return no(words.moved)
  if (now.status !== 'ready') return no(now.text || words.cannot)
  if (!shown) return no(words.old)
  if (menuClears.get(project.folder) !== clears) return no(words.allTaken)
  const rows = store.pickedMenus(UNITY, project.folder)
  const have = new Set(rows.map((r) => r.path))
  let changed = rows.filter((r) => stateOf(r, now.menus?.get(r.path)) === 'changed').length
  let room = PICKS_MAX - rows.length
  let picked = 0
  let over = 0
  let gone = 0
  for (const path of shown.fresh) {
    // meanwhile clicked by itself, here or in another room: that counts
    if (have.has(path) || menuClicks.get(`${project.folder}\n${path}`) !== clicked.get(path)) continue
    const was = shown.offers.get(path)
    const m = now.menus?.get(path)
    if (!m) gone++
    else if (!was || was.file !== m.file || was.hash !== m.hash) changed++
    else if (room <= 0) over++
    else {
      store.pickMenu(UNITY, project.folder, m)
      picked++
      room--
    }
  }
  const text = [
    picked ? words.allOn.replace('{n}', String(picked)) : words.allNone,
    changed > 0 && words.allChanged.replace('{n}', String(changed)),
    gone > 0 && words.allGone.replace('{n}', String(gone)),
    over > 0 && words.allOver.replace('{n}', String(over)).replace('{max}', String(PICKS_MAX))
  ]
  return { ok: true, text: text.filter(Boolean).join(' '), part: changed + gone + over > 0, view: menusView(roomId, now) }
}

/** program and room id -> number of its newest switch / block click: an older one that is still waiting is dropped */
const clicks = new Map<string, number>()
const click = (h: ExtHost, roomId: string): number => {
  const k = `${h.id}\n${roomId}`
  const n = (clicks.get(k) ?? 0) + 1
  clicks.set(k, n)
  return n
}

/** "이 방에서" 안 쓰기 / 보기만 / 매번 승인 / 프로젝트 설정대로. target = the project the window showed ('' = none) */
async function setRoom(h: ExtHost, from: CcRoom, use: ExtRoomUse, target: unknown): Promise<ExtRoomView> {
  const id = from.id
  const name = h.program.name
  const folder = (!neverText(from) && projectIn(h, from.cwd)?.folder) || '' // as in viewOf
  if (folder !== target) throw otherNow(h)
  const mine = click(h, id)
  const row = rowOf(h, from)
  if (use === 'off') {
    store.setOn(id, h.id, false, '')
    takeBack(h, id, 'none', `사용자가 이 방의 ${name} 사용을 껐어요.`, false)
    settleOf(h, [id])
  } else if (row.on && row.project === folder) {
    // on already: nothing to look up, so that lowering counts at once
    change(h, [id], () => store.setLevel(id, h.id, use), `사용자가 이 방의 ${name} 를 '${use === 'read' ? '보기만' : '매번 승인'}'으로 바꿨어요.`)
  } else {
    const v = await view(h, id)
    const room = rooms.getRoom(id)
    const project = room && projectIn(h, room.cwd)
    if (!room || !project || v.cannot) return v // the view says why
    // what was checked must be what is switched on, and by the newest click
    if (project.folder !== folder || clicks.get(`${h.id}\n${id}`) !== mine) return view(h, id)
    store.turnOn(id, h.id, project.folder, use, guidOf(h, project.folder))
    closeNow(h, id, settled(h, room) === 'none' ? `이 방에서 ${name} 쓰기를 켰지만 지금은 쓸 수 없게 해 두었어요.` : '')
    // the old way (AI 안내: `unity command` typed by the AI) ends here
    if (h.id === UNITY && room.unityHint) {
      rooms.setUnityHint(id, false)
      emitRoom(id)
    }
  }
  void sendViews(h, [...new Set([id, ...(folder ? roomsIn(h, folder) : [])])]) // the others show how many are on
  return view(h, id)
}

const CALLS_MAX = 20
const AUTO_TOOLS = new Set(UNITY_TOOLS.flatMap((t) => (t.auto ? [t.name] : [])))
function callView(h: ExtHost, c: store.RecentCall, roomId: string): ExtCallView {
  const w = defaults.calls
  const result = c.outcome === 'ok' || c.outcome === 'fail' ? c.outcome : c.outcome ? 'unsure' : 'refused'
  const reason = h.reasons?.[c.reason] ?? (w.reasons as Record<string, string>)[c.reason] ?? (defaults.tests.reasons as Record<string, string>)[c.reason] ?? (c.reason ? refusalDetail(c.reason as ExtRefuse) ?? '' : '')
  return {
    id: c.id,
    at: c.at,
    room: c.room,
    here: c.room_id === roomId,
    ai: c.ai,
    what: c.tool === '?' ? w.unknownTool : label(c.tool),
    file: c.file.split(/[\\/]/).pop() ?? '',
    change: c.kind !== 'read',
    // (looking, and stopping a game that does not play, are 'auto' in the record too; '' = it was not sent)
    auto: c.decision === 'auto' && AUTO_TOOLS.has(c.tool) && !!c.outcome,
    result,
    reason: named(h, reason || (c.outcome === 'called' ? w.called : result === 'unsure' ? w.unsure : result === 'fail' ? w.fail : ''))
  }
}

// ---------- a new room ----------

/**
 * What a room a person just made takes over (./inheritCore.ts), with a line about it in the room. from = the room it goes on
 * from. Called inside the transaction that makes the room, and never for rooms the app makes: meeting, compare, SDK upgrade,
 * 빠른 질문.
 */
export function extInherit(room: CcRoom, from: CcRoom | null): void {
  for (const h of hosts.values()) inheritOne(h, room, from)
}
function inheritOne(h: ExtHost, room: CcRoom, from: CcRoom | null): void {
  const project = projectIn(h, room.cwd)
  const folder = project?.folder ?? ''
  const row = store.getProject(h.id, folder)
  const was = from && nowFor(h, from, folder)
  const sameAi = from?.engine === room.engine
  const run = from && runs.get(from.id)
  const now = from ? partsOf(h, from, folder, run ?? undefined) : NO_PARTS
  const r = inherit({
    target: room.engine,
    project: !!project,
    newRooms: !!row.newRooms,
    from: from && was && {
      sameAi,
      on: was.on,
      blocked: was.blocked,
      level: was.level,
      cap: from.compareGroupId ? 'none' : lower(heldBack(run ? ofRun(run, h.id).past : now, now, sameAi), !sameAi && run?.planMode ? 'read' : TOP)
    },
    could: was ? accessOf({ ...was, max: undefined, blocked: false, paused: false, ai: TOP, permission: room.permission }) : 'none',
    askOnly: row.ai[room.engine] === 'auto' && !row.autoNewRooms,
    guid: () => guidState(row.guid, project ? guidOf(h, project.folder) : ''),
    directOff: () => {
      const d = lookDirect(room, h)
      return (h.direct ? d.sure : !d.leaky) && !d.taken
    }
  })
  if (r.on || r.blocked || r.level !== 'project') store.putRoom(room.id, h.id, { on: r.on, blocked: r.blocked, project: folder, level: r.level })
  const w = defaults.inherit
  if (r.blocked) rooms.addMessage(room.id, 'system', named(h, w.blocked))
  else if (r.on) {
    rooms.addMessage(room.id, 'system', `${named(h, from ? w.copy : w.on)} ${accessLine(h, nowFor(h, room, folder), false)}`)
  } else if (r.no) rooms.addMessage(room.id, 'system', named(h, w[r.no].replace('{cli}', cliOf(room.engine))))
}
const cliOf = (engine: CcEngine): string => (engine === 'codex' ? 'Codex' : 'Claude Code')
/** added to the line a room gets when its folder was changed, for each program that was on */
export const extFolderOff = (id: ExtServerId): string => guard(() => named(hostOf(id), defaults.inherit.folder), defaults.inherit.folder)

export function registerExtToolsIpc(): void {
  bindExtSide({
    using: (root) => {
      const use = hub.using(unityProjectKey(root), UNITY)
      if (use === 'unsure') return 'AI 가 Unity 를 바꾼 결과를 아직 확인하지 못했어요. Unity 창에서 [연결 테스트]를 누르거나 그 방에서 AI 에게 확인을 시켜 주세요.'
      return use || unityLinksUsed(root) ? 'AI 가 Unity 를 쓰고 있거나 승인을 기다리는 중이에요.' : ''
    },
    rest: restUnityLinks,
    ready: unitySeenReady
  })
  handle('cc:extList', async (req) => {
    const { room } = roomOf({ roomId: req?.roomId, serverId: UNITY })
    return Promise.all([...hosts.values()].map(async (h) => listRow(h, await view(h, room.id))))
  })
  handle('cc:extPickFile', (req) => {
    const { h, room } = roomOf(req)
    const { picks } = h
    if (!picks) throw new Error('이 외부 도구에는 없는 기능이에요.')
    const p = projectOf(h, room, req.target)
    const id = text(req.file, 100)
    if (neverText(room)) throw new Error(neverText(room))
    picks.choose(room.id, p.folder, id)
    takeFileBack(h, room.id)
    sendView(h, room.id)
    return view(h, room.id)
  })
  handle('cc:extState', (req) => {
    const { h, room } = roomOf(req)
    return view(h, room.id)
  })
  handle('cc:extSetRoom', (req) => {
    const { h, room } = roomOf(req)
    const use = oneOf(EXT_ROOM_USES, req.use)
    if (use === 'ask') within(h, use)
    return setRoom(h, room, use, req.target)
  })
  handle('cc:extSetAi', (req) => {
    const { h, room } = roomOf(req)
    const p = projectOf(h, room, req.target)
    const ai = oneOf(EXT_AIS, req.ai)
    const level = within(h, oneOf(EXT_LEVELS, req.level))
    const ids = roomsOnFor(h, p.folder).flatMap((r) => (r.engine === ai ? [r.id] : []))
    const name = ai === 'codex' ? 'Codex' : 'Claude'
    change(h, ids, () => store.setAi(h.id, p.folder, ai, level), `사용자가 이 프로젝트에서 ${name} 의 ${h.program.name} 권한을 낮췄어요.`)
    void sendViews(h, roomsIn(h, p.folder))
    return view(h, room.id)
  })
  handle('cc:extSetNewRooms', (req) => {
    const { h, room } = roomOf(req)
    const p = projectOf(h, room, req.target)
    const on = bool(req.on)
    const guid = on ? guidOf(h, p.folder) : ''
    if (on && !guid) throw new Error(defaults.newRooms.unread)
    store.setNewRooms(h.id, p.folder, on, guid)
    void sendViews(h, roomsIn(h, p.folder))
    return view(h, room.id)
  })
  handle('cc:extSetAutoNewRooms', (req) => {
    const { h, room } = roomOf(req)
    const p = projectOf(h, room, req.target)
    const on = bool(req.on)
    if (on && projectView(h, p).autoNewRooms === null) throw new Error(defaults.auto.newRoomsNo)
    store.setAutoNewRooms(h.id, p.folder, on)
    void sendViews(h, roomsIn(h, p.folder))
    return view(h, room.id)
  })
  handle('cc:extSetPaused', (req) => {
    const { h, room } = roomOf(req)
    const paused = bool(req.paused)
    change(h, store.roomsOn(h.id), () => store.setPaused(h.id, paused), `사용자가 모든 방의 ${h.program.name} 를 멈췄어요.`)
    // also a test or a menu list of a room that is off
    if (paused) for (const [k, ctl] of testing) if (k.startsWith(`${h.id}\n`) || (h.id === UNITY && !k.includes('\n'))) ctl.abort()
    if (paused && h.id === UNITY) for (const ctl of listing.values()) ctl.abort()
    void sendViews(h, roomsIn(h, null))
    return view(h, room.id)
  })
  handle('cc:extCalls', (req) => {
    const { h, room } = roomOf(req)
    const p = projectIn(h, room.cwd)
    if (!p) return []
    // An older line names the project without upper and lower case, and its room may have moved since: it is shown only where the
    // disk does not tell them apart, so that no second project can have that name
    const one = h.id === UNITY && [p.folder.toLowerCase(), p.folder.toUpperCase()].every((f) => sameFolder(f, p.folder))
    return store.recentCalls(h.id, p.folder, one ? p.key : p.folder, CALLS_MAX).map((c) => callView(h, c, room.id))
  })
  handle('cc:extSetBlocked', (req) => {
    const { h, room } = roomOf(req)
    const { id } = room
    const blocked = bool(req.blocked)
    click(h, id)
    store.setBlocked(id, h.id, blocked)
    if (blocked) {
      const why = `사용자가 이 방의 ${h.program.name} 연결을 차단했어요.`
      takeBack(h, id, 'none', why) // whatever it could do before: also a test that runs
      closeNow(h, id, why)
      settleOf(h, [id])
    }
    sendView(h, id)
    return view(h, id)
  })
  handle('cc:extTest', (req) => {
    const { h, room } = roomOf(req)
    return test(h, room)
  })
  handle('cc:extMenus', async (req) => {
    const id = unityRoom(req).id
    return menusView(id, listingNow(id, await readMenus(id)))
  })
  handle('cc:extMenuPick', (req) => {
    const id = unityRoom(req).id
    return pickMenu(id, text(req.path, MENU_PATH_MAX), bool(req.on), text(req.list, 100))
  })
  handle('cc:extMenuPickAll', (req) => pickAllMenus(unityRoom(req).id, bool(req.on), text(req.list, 100)))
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
  for (const h of hosts.values()) guard(() => h.dispose(), undefined)
}

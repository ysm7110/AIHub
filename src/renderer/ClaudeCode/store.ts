// [cc] Shared renderer state for every Claude Code / Codex pane: CLI status per engine, rooms (all engines;
// panes filter by room.engine), per-room chat.
// One cc:event subscription for the whole app; panes read via useCc().
import { useSyncExternalStore } from 'react'
import type {
  CcBoard,
  CcCliSetupState,
  CcCompareColumn,
  CcCompareTarget,
  CcEngine,
  CcEvent,
  CcInterrupted,
  CcReviewLive,
  CcLogEntry,
  CcMessage,
  CcPermissionRequest,
  CcQueueHold,
  CcQueuedMessage,
  CcRoom,
  CcSchedule,
  CcSection,
  CcStatus
} from '../../shared/ipc'
import { dropDraft } from './drafts'
import { setCatalog } from './models'

/** last compare send (기능 A), kept so the result window can be reopened */
export interface CompareState {
  groupId: string
  text: string
  startedAt: number
  columns: CcCompareColumn[]
  /** model / effort chosen for this send, per engine */
  targets: CcCompareTarget[]
}

export interface RoomChat {
  loaded: boolean
  messages: CcMessage[]
  pending: CcPermissionRequest[]
  running: boolean
  live: string
  lastCostUsd?: number
  /** the answer lastCostUsd belongs to (the newest answer of the run that reported it) */
  costAnswerId?: number
  /** newest message when the running / last run started */
  runFromId?: number
  /** running run's progress log (finished logs arrive as role 'log' messages) */
  runId?: string
  runStartedAt?: number
  log: CcLogEntry[]
  /** messages waiting for the run to end (main keeps them) */
  queue: CcQueuedMessage[]
  /** automatic sending paused (last run failed / stopped) */
  queueHold: CcQueueHold | null
  /** running run's 진행판 (to-do list + sub-agents); absent / null = nothing on it */
  board?: CcBoard | null
  /** the room's last run was cut off by the app closing (absent / null = no open notice) */
  interrupted?: CcInterrupted | null
  /** 자동 교차 검토 in progress (absent / null = none) */
  review?: CcReviewLive | null
}

/** progress of the CLI check while no status has arrived yet (or a re-check failed) */
export interface StatusCheck {
  /** last failure (timeout / IPC error / main-side checkFailed), null = none yet */
  error: string | null
  /** failures in a row (decides the retry delay) */
  failures: number
}

interface State {
  /** per engine; null = not checked yet. Once set it is only replaced by another real answer. */
  status: Record<CcEngine, CcStatus | null>
  statusCheck: Record<CcEngine, StatusCheck>
  rooms: CcRoom[]
  roomsLoaded: boolean
  /** user sections of every engine, sorted by sort (panes filter by engine) */
  sections: CcSection[]
  chats: Record<string, RoomChat>
  /** bumped when a run log is saved or a room is deleted: token usage cards refetch */
  usageTick: number
  /** bumped when a run that may change files starts / ends anywhere: the Composer asks cc:folderBusy again */
  folderBusyTick: number
  /** bumped when 휴지통 changed: its count and list are read again (Trash.tsx) */
  trashTick: number
  /** search result clicked: the chat showing this room scrolls to the message and flashes it */
  jump: { roomId: string; messageId: number; seq: number } | null
  /** every schedule (기능 C) */
  schedules: CcSchedule[]
  compare: CompareState | null
  /** compare result window open */
  compareOpen: boolean
  /** settings antigravity.enabled (default off): while false Antigravity is never offered as a choice */
  agyEnabled: boolean
}

const noCheck = (): StatusCheck => ({ error: null, failures: 0 })
const initialState = (): State => ({
  status: { claude: null, codex: null, antigravity: null },
  statusCheck: { claude: noCheck(), codex: noCheck(), antigravity: noCheck() },
  rooms: [],
  roomsLoaded: false,
  sections: [],
  chats: {},
  usageTick: 0,
  folderBusyTick: 0,
  trashTick: 0,
  jump: null,
  schedules: [],
  compare: null,
  compareOpen: false,
  agyEnabled: false
})

// Dev only (electron-vite HMR): editing this file re-creates the module while the panes stay mounted. The
// new copy used to start empty (status null = "확인 중…" in every pane) and nothing asked the status again.
// The new copy now takes over the old one's state and stops the old copy (Vite does not call this module's
// own hot.dispose when the update is accepted by an importing component, so a window slot is used).
interface HotMemory {
  readonly state: State
  holders: Record<CcEngine, number>
  dispose: () => void
}
const hotSlot = window as unknown as { __aihubCcStore?: HotMemory }
const carried = import.meta.hot ? hotSlot.__aihubCcStore : undefined
carried?.dispose()
let state: State = carried ? { ...initialState(), ...carried.state } : initialState()
/** mounted panes per engine: only these engines are retried after a failed check */
const holders: Record<CcEngine, number> = carried?.holders ?? { claude: 0, codex: 0, antigravity: 0 }
const listeners = new Set<() => void>()
const set = (next: Partial<State>): void => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

const emptyChat = (): RoomChat => ({
  loaded: false,
  messages: [],
  pending: [],
  running: false,
  live: '',
  log: [],
  queue: [],
  queueHold: null
})

function patchChat(roomId: string, fn: (c: RoomChat) => RoomChat): void {
  const cur = state.chats[roomId]
  if (!cur) return // not opened in any pane yet: loaded fresh on open
  set({ chats: { ...state.chats, [roomId]: fn(cur) } })
}

const sortRooms = (list: CcRoom[]): CcRoom[] => [...list].sort((a, b) => b.updatedAt - a.updatedAt)
const sortSections = (list: CcSection[]): CcSection[] =>
  [...list].sort((a, b) => a.sort - b.sort || a.createdAt - b.createdAt)

/** Fold / unfold a section at once (main confirms with a 'sections' event). */
export function setSectionCollapsed(id: string, collapsed: boolean): void {
  set({ sections: state.sections.map((s) => (s.id === id ? { ...s, collapsed } : s)) })
  void window.hub.invoke('cc:collapseSection', { id, collapsed }).catch(() => undefined)
}

/** The last compare result without a room that went to 휴지통; null = no room of it is left (nothing to reopen). */
function compareWithout(cmp: CompareState | null, roomId: string): CompareState | null {
  if (!cmp?.columns.some((c) => c.roomId === roomId)) return cmp
  const columns = cmp.columns.filter((c) => c.roomId !== roomId)
  return columns.some((c) => c.roomId) ? { ...cmp, columns } : null
}

/** rooms that went away in this session (a restored one is taken out again): an answer that arrives late may still name them */
const goneRooms = new Set<string>()

/** true = the rooms are loaded and this engine has no such room (휴지통, deleted). Reads the state of this moment, not
 *  of the last render: a room added just before a jump to it counts as there. */
export const roomMissing = (engine: CcEngine, roomId: string): boolean =>
  state.roomsLoaded && !state.rooms.some((r) => r.id === roomId && r.engine === engine)

function onEvent(ev: CcEvent): void {
  const id = ev.roomId
  switch (ev.type) {
    case 'sections': {
      const known = new Set(ev.sections.map((s) => s.id))
      set({
        sections: sortSections([...state.sections.filter((s) => s.engine !== ev.engine), ...ev.sections]),
        // rooms of a deleted section (their own 'room' events follow)
        rooms: state.rooms.map((r) =>
          r.engine === ev.engine && r.sectionId && !known.has(r.sectionId) ? { ...r, sectionId: null } : r
        )
      })
      return
    }
    case 'models':
      setCatalog(ev.catalog)
      return
    case 'schedules':
      set({ schedules: ev.schedules })
      return
    case 'folder-busy':
      set({ folderBusyTick: state.folderBusyTick + 1 })
      return
    case 'trash':
      set({ trashTick: state.trashTick + 1 })
      return
    case 'room': {
      if (!ev.room) {
        dropDraft(id)
        goneRooms.add(id)
        const chats = { ...state.chats }
        delete chats[id]
        const compare = compareWithout(state.compare, id)
        set({
          rooms: state.rooms.filter((r) => r.id !== id),
          chats,
          usageTick: state.usageTick + 1,
          compare,
          compareOpen: state.compareOpen && !!compare
        })
      } else {
        const room = ev.room
        goneRooms.delete(id)
        // AI 회의 participant rooms never show in the engine tabs (their chat is still followed for the meeting view)
        if (room.teamId) return patchChat(id, (c) => ({ ...c, running: room.running }))
        const exists = state.rooms.some((r) => r.id === id)
        set({
          rooms: sortRooms(exists ? state.rooms.map((r) => (r.id === id ? room : r)) : [...state.rooms, room])
        })
        patchChat(id, (c) => ({ ...c, running: room.running }))
      }
      return
    }
    case 'run-start':
      return patchChat(id, (c) => ({
        ...c,
        running: true,
        // (the last run's cost stays tied to its own answer: costAnswerId)
        runFromId: c.messages.length ? c.messages[c.messages.length - 1].id : -1,
        live: '',
        runId: ev.runId,
        runStartedAt: ev.startedAt,
        log: [],
        board: null
      }))
    case 'run-end':
      return patchChat(id, (c) => ({
        ...c,
        running: false,
        live: '',
        pending: [],
        runId: undefined,
        log: [],
        board: null
      }))
    case 'log':
      return patchChat(id, (c) => {
        if (c.runId && ev.entry.runId !== c.runId) return c
        const i = c.log.findIndex((e) => e.id === ev.entry.id)
        const log = i >= 0 ? c.log.map((e, k) => (k === i ? ev.entry : e)) : [...c.log, ev.entry]
        return { ...c, runId: ev.entry.runId, log }
      })
    case 'delta':
      return patchChat(id, (c) => ({ ...c, live: c.live + ev.text }))
    case 'message':
      if (ev.message.role === 'log') set({ usageTick: state.usageTick + 1 })
      return patchChat(id, (c) => {
        const i = c.messages.findIndex((m) => m.id === ev.message.id)
        const messages = i >= 0 ? c.messages.map((m, k) => (k === i ? ev.message : m)) : [...c.messages, ev.message]
        // a persisted assistant block / tool call replaces the streamed preview
        const live = ev.message.role === 'assistant' || (ev.message.role === 'tool' && i < 0) ? '' : c.live
        // the persisted run log replaces the live one
        const log = ev.message.role === 'log' && ev.message.log?.runId === c.runId ? [] : c.log
        return { ...c, messages, live, log }
      })
    case 'permission':
      return patchChat(id, (c) => ({
        ...c,
        pending: [...c.pending, ev.request]
      }))
    case 'permission-resolved':
      return patchChat(id, (c) => ({
        ...c,
        pending: c.pending.filter((p) => p.requestId !== ev.requestId)
      }))
    case 'queue':
      return patchChat(id, (c) => ({ ...c, queue: ev.items, queueHold: ev.hold }))
    case 'board':
      // a board of an older run that arrives late is dropped
      return patchChat(id, (c) => (c.runId && ev.board.runId !== c.runId ? c : { ...c, board: ev.board }))
    case 'interrupted':
      return patchChat(id, (c) => ({ ...c, interrupted: ev.info }))
    case 'review':
      return patchChat(id, (c) => ({ ...c, review: ev.review }))
    case 'result':
      return patchChat(id, (c) => {
        // (runFromId unknown = the chat was opened in the middle of the run: no answer can be told to be this run's)
        if (ev.costUsd === undefined || c.runFromId === undefined) return c
        // the cost goes under the newest answer this run wrote; a run that wrote none (stopped at a card, failed)
        // leaves the earlier answer's cost as it is
        let answer = -1
        for (let i = c.messages.length - 1; i >= 0 && c.messages[i].id > c.runFromId; i--) {
          if (c.messages[i].role === 'assistant') {
            answer = c.messages[i].id
            break
          }
        }
        return answer < 0 ? c : { ...c, lastCostUsd: ev.costUsd, costAnswerId: answer }
      })
  }
}

// ---------- Antigravity switch ----------

function applyAgyEnabled(enabled: boolean): void {
  if (enabled === state.agyEnabled) return
  // the old status (found / disabled) belongs to the other setting: ask again where a pane needs it
  set({
    agyEnabled: enabled,
    status: { ...state.status, antigravity: null },
    statusCheck: { ...state.statusCheck, antigravity: noCheck() }
  })
  if (holders.antigravity > 0) ensureStatus('antigravity')
}

function loadAgyEnabled(): void {
  void window.hub
    .invoke('cc:agyEnabled')
    .then((r) => applyAgyEnabled(!!r?.enabled))
    .catch(() => undefined)
}

let started = false
let offEvent: (() => void) | null = null
let offAgy: (() => void) | null = null
let offCliSetup: (() => void) | null = null
/** tools whose install / sign-in window was seen open (cc:cliSetupEvent) and has not settled yet */
const cliWindowOpen = new Set<CcEngine>()
/** cc:cliSetupEvent (main src/main/cliSetup/setup.ts): after the window closes (open -> checking -> a settled state),
 *  or when main found the program while this store still says "not found" (e.g. install skipped), ask that engine's
 *  status again, even while its pane is unmounted, so coming back shows the usual screen instead of the old one. */
function onCliSetupEvent(s: CcCliSetupState): void {
  const tool: CcEngine = s.tool
  if (!(tool in state.status)) return
  if (s.status === 'open') {
    cliWindowOpen.add(tool)
    return
  }
  if (s.status === 'checking') return // the window just closed: wait for the result line
  const closed = cliWindowOpen.delete(tool)
  const found = s.status === 'ready' || s.status === 'loginNeeded' || s.status === 'loginUnknown'
  const stale = found && state.status[tool] && !state.status[tool]!.found
  if (closed || stale) void refreshStatus(tool).catch(() => undefined)
}
function start(): void {
  if (started) return
  started = true
  offEvent = window.hub.on('cc:event', onEvent)
  // the switch emits services:changed (tabs refresh); the engine choices follow it here
  offAgy = window.hub.on('shell:servicesChanged', loadAgyEnabled)
  // install / sign-in window of any of the three programs: see onCliSetupEvent
  offCliSetup = window.hub.on('cc:cliSetupEvent', onCliSetupEvent)
  loadAgyEnabled()
  void window.hub.invoke('cc:listRooms').then((rooms) => set({ rooms: sortRooms(rooms), roomsLoaded: true }))
  void window.hub.invoke('cc:listSections').then((sections) => set({ sections: sortSections(sections) }))
  void window.hub.invoke('cc:listSchedules').then((schedules) => set({ schedules }))
}

/** Add / replace a room the renderer got from an invoke reply (before its 'room' event may have arrived). */
export function upsertRoom(room: CcRoom): void {
  const exists = state.rooms.some((r) => r.id === room.id)
  set({ rooms: sortRooms(exists ? state.rooms.map((r) => (r.id === room.id ? room : r)) : [...state.rooms, room]) })
}

export function setCompare(c: CompareState | null, open = !!c): void {
  // the answer of a compare send may arrive after one of its rooms already went to 휴지통
  const compare = (c?.columns ?? []).reduce((cur, col) => (goneRooms.has(col.roomId) ? compareWithout(cur, col.roomId) : cur), c)
  set({ compare, compareOpen: open && !!compare })
}
export function setCompareOpen(open: boolean): void {
  set({ compareOpen: open && !!state.compare })
}

// ---------- CLI status (claude / codex / antigravity) ----------
// A pane needs status before it can show anything. The check must never get stuck: a failed / lost / slow
// answer is retried (1s, 2s, 5s, then every 10s) while a pane of that engine is mounted, and again at once
// when the window becomes visible or focused. A status that was received once is never cleared by a failure.

const STATUS_TIMEOUT_MS = 8000
const RETRY_MS = [1000, 2000, 5000, 10_000]
const inflight = new Map<CcEngine, Promise<CcStatus>>()
const retryTimer = new Map<CcEngine, ReturnType<typeof setTimeout>>()

const errText = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')
    .slice(0, 200)

function setCheck(engine: CcEngine, c: StatusCheck): void {
  set({ statusCheck: { ...state.statusCheck, [engine]: c } })
}

function clearRetry(engine: CcEngine): void {
  const t = retryTimer.get(engine)
  if (t !== undefined) clearTimeout(t)
  retryTimer.delete(engine)
}

function scheduleRetry(engine: CcEngine, n: number): void {
  clearRetry(engine)
  if (state.status[engine] || holders[engine] <= 0) return
  const delay = RETRY_MS[Math.min(Math.max(n - 1, 0), RETRY_MS.length - 1)]
  retryTimer.set(
    engine,
    setTimeout(() => {
      retryTimer.delete(engine)
      ensureStatus(engine)
    }, delay)
  )
}

/** One cc:status call per engine at a time (8 s limit). Rejects on failure; the store records it. */
function askStatus(engine: CcEngine): Promise<CcStatus> {
  const running = inflight.get(engine)
  if (running) return running
  clearRetry(engine)
  const p = new Promise<CcStatus>((resolve, reject) => {
    let late = false
    const t = setTimeout(() => {
      late = true
      reject(new Error(`${STATUS_TIMEOUT_MS / 1000}초 동안 응답이 없어요.`))
    }, STATUS_TIMEOUT_MS)
    window.hub.invoke('cc:status', { engine }).then(
      (s) => {
        clearTimeout(t)
        // a real answer that arrives after the time limit is still used
        if (late && s && typeof s === 'object' && !s.checkFailed && !state.status[engine]) setStatus(engine, s)
        if (!s || typeof s !== 'object') reject(new Error('응답이 비어 있어요.'))
        else if (s.checkFailed) reject(new Error(s.error || '확인하지 못했어요.'))
        else resolve(s)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
  inflight.set(engine, p)
  p.then(
    (s) => {
      if (inflight.get(engine) === p) inflight.delete(engine)
      setStatus(engine, s)
    },
    (e) => {
      if (inflight.get(engine) === p) inflight.delete(engine)
      const failures = state.statusCheck[engine].failures + 1
      scheduleRetry(engine, failures) // before the state change: the pane's self-heal effect sees the timer
      setCheck(engine, { error: errText(e), failures })
    }
  )
  return p
}

/** Ask now (dialogs, "다시 찾기"). Keeps the previous status on failure; rejects then. */
export function refreshStatus(engine: CcEngine): Promise<CcStatus> {
  return askStatus(engine)
}

export function setStatus(engine: CcEngine, status: CcStatus): void {
  // a failed check never replaces a real answer (the pane keeps its rooms / chat)
  if (status.checkFailed && state.status[engine]) return
  // an Antigravity answer from before the switch changed (applyAgyEnabled asks again)
  if (engine === 'antigravity' && !status.checkFailed && !!status.disabled === state.agyEnabled) return
  clearRetry(engine)
  set({ status: { ...state.status, [engine]: status }, statusCheck: { ...state.statusCheck, [engine]: noCheck() } })
}

/** Make sure status is (being) fetched: no-op when known, already asking or waiting for a planned retry. */
export function ensureStatus(engine: CcEngine): void {
  if (state.status[engine] || inflight.has(engine) || retryTimer.has(engine)) return
  void askStatus(engine).catch(() => undefined)
}

/** Like ensureStatus, but skips a planned retry's wait (pane mounted, window shown / focused). */
function checkNow(engine: CcEngine): void {
  if (state.status[engine] || inflight.has(engine)) return
  void askStatus(engine).catch(() => undefined)
}

/** "다시 확인" button: ask now, restarting the retry schedule. */
export function retryStatus(engine: CcEngine): void {
  setCheck(engine, { ...state.statusCheck[engine], failures: 0 })
  void askStatus(engine).catch(() => undefined)
}

/** A pane of `engine` is mounted: fetch status and keep retrying until it arrives. Returns the release. */
export function holdStatus(engine: CcEngine): () => void {
  holders[engine]++
  checkNow(engine)
  return () => {
    holders[engine] = Math.max(0, holders[engine] - 1)
    if (holders[engine] === 0) clearRetry(engine)
  }
}

/** Window shown / focused again: missing statuses are asked at once (skipping the backoff wait). */
function recheckMissing(): void {
  if (document.visibilityState === 'hidden') return
  for (const e of Object.keys(holders) as CcEngine[]) if (holders[e] > 0) checkNow(e)
}
document.addEventListener('visibilitychange', recheckMissing)
window.addEventListener('focus', recheckMissing)
if (import.meta.hot) {
  hotSlot.__aihubCcStore = {
    get state() {
      return state
    },
    holders,
    dispose: () => {
      offEvent?.()
      offEvent = null
      offAgy?.()
      offAgy = null
      offCliSetup?.()
      offCliSetup = null
      cliWindowOpen.clear()
      for (const e of [...retryTimer.keys()]) clearRetry(e)
      document.removeEventListener('visibilitychange', recheckMissing)
      window.removeEventListener('focus', recheckMissing)
    }
  }
}
// carried-over panes (HMR) whose status is still missing
for (const e of Object.keys(holders) as CcEngine[]) if (holders[e] > 0 && !state.status[e]) ensureStatus(e)

/** Load (or reload) one room's messages + pending cards. */
export async function openRoom(roomId: string): Promise<void> {
  if (!state.chats[roomId]) set({ chats: { ...state.chats, [roomId]: emptyChat() } })
  const snap = await window.hub.invoke('cc:messages', { roomId })
  if (!state.chats[roomId]) return // deleted meanwhile
  set({
    chats: {
      ...state.chats,
      [roomId]: { ...state.chats[roomId], ...snap, loaded: true }
    }
  })
}

export function useCc(): State {
  start()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state
  )
}

let jumpSeq = 0
/** Ask the chat of `roomId` to scroll to a message (search result). messageId < 0 = to its newest end (작업실). */
export function requestJump(roomId: string, messageId: number): void {
  set({ jump: { roomId, messageId, seq: ++jumpSeq } })
}
/** The chat handled (or gave up on) the jump. */
export function clearJump(seq: number): void {
  if (state.jump?.seq === seq) set({ jump: null })
}

export const EMPTY_CHAT: RoomChat = emptyChat()

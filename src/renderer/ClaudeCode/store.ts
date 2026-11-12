// [cc] Shared renderer state for every Claude Code / Codex pane: CLI status per engine, rooms (all engines;
// panes filter by room.engine), per-room chat.
// One cc:event subscription for the whole app; panes read via useCc().
import { useSyncExternalStore } from 'react'
import type { CcEngine, CcEvent, CcLogEntry, CcMessage, CcPermissionRequest, CcRoom, CcStatus } from '../../shared/ipc'

export interface RoomChat {
  loaded: boolean
  messages: CcMessage[]
  pending: CcPermissionRequest[]
  running: boolean
  live: string
  lastCostUsd?: number
  /** running run's progress log (finished logs arrive as role 'log' messages) */
  runId?: string
  runStartedAt?: number
  log: CcLogEntry[]
}

interface State {
  /** per engine; null = not checked yet */
  status: Record<CcEngine, CcStatus | null>
  rooms: CcRoom[]
  roomsLoaded: boolean
  chats: Record<string, RoomChat>
  /** bumped when a run log is saved or a room is deleted: token usage cards refetch */
  usageTick: number
}

let state: State = {
  status: { claude: null, codex: null, antigravity: null },
  rooms: [],
  roomsLoaded: false,
  chats: {},
  usageTick: 0
}
const statusAsked = new Set<CcEngine>()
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
  log: []
})

function patchChat(roomId: string, fn: (c: RoomChat) => RoomChat): void {
  const cur = state.chats[roomId]
  if (!cur) return // not opened in any pane yet: loaded fresh on open
  set({ chats: { ...state.chats, [roomId]: fn(cur) } })
}

const sortRooms = (list: CcRoom[]): CcRoom[] => [...list].sort((a, b) => b.updatedAt - a.updatedAt)

function onEvent(ev: CcEvent): void {
  const id = ev.roomId
  switch (ev.type) {
    case 'room': {
      if (!ev.room) {
        const chats = { ...state.chats }
        delete chats[id]
        set({ rooms: state.rooms.filter((r) => r.id !== id), chats, usageTick: state.usageTick + 1 })
      } else {
        const room = ev.room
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
        live: '',
        runId: ev.runId,
        runStartedAt: ev.startedAt,
        log: []
      }))
    case 'run-end':
      return patchChat(id, (c) => ({
        ...c,
        running: false,
        live: '',
        pending: [],
        runId: undefined,
        log: []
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
    case 'result':
      return patchChat(id, (c) => ({
        ...c,
        lastCostUsd: ev.costUsd ?? c.lastCostUsd
      }))
  }
}

let started = false
function start(): void {
  if (started) return
  started = true
  window.hub.on('cc:event', onEvent)
  void window.hub.invoke('cc:listRooms').then((rooms) => set({ rooms: sortRooms(rooms), roomsLoaded: true }))
}

export async function refreshStatus(engine: CcEngine): Promise<CcStatus> {
  const status = await window.hub.invoke('cc:status', { engine })
  setStatus(engine, status)
  return status
}

export function setStatus(engine: CcEngine, status: CcStatus): void {
  set({ status: { ...state.status, [engine]: status } })
}

/** Check the engine's CLI once (first pane of that engine). */
export function ensureStatus(engine: CcEngine): void {
  if (statusAsked.has(engine)) return
  statusAsked.add(engine)
  void refreshStatus(engine)
}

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

export const EMPTY_CHAT: RoomChat = emptyChat()

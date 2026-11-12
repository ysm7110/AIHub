// [cc] AI 회의 renderer state: meetings, transcripts and live meeting state (one cc:teamEvent subscription).
// The speaker's streamed text / progress log / approval cards come from that participant room's chat (./store).
import { useSyncExternalStore } from 'react'
import type { CcTeam, CcTeamEvent, CcTeamMessage, CcTeamState } from '../../shared/ipc'

export interface TeamChat {
  loaded: boolean
  messages: CcTeamMessage[]
}

interface State {
  teams: CcTeam[]
  loaded: boolean
  chats: Record<string, TeamChat>
  states: Record<string, CcTeamState>
  /** bumped when a remark (= finished run) arrives or a meeting is deleted: usage cards refetch */
  usageTick: number
}

let state: State = { teams: [], loaded: false, chats: {}, states: {}, usageTick: 0 }
const listeners = new Set<() => void>()
const set = (next: Partial<State>): void => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

const sortTeams = (list: CcTeam[]): CcTeam[] => [...list].sort((a, b) => b.updatedAt - a.updatedAt)

function onEvent(ev: CcTeamEvent): void {
  const id = ev.teamId
  switch (ev.type) {
    case 'team': {
      if (!ev.team) {
        const chats = { ...state.chats }
        delete chats[id]
        set({ teams: state.teams.filter((t) => t.id !== id), chats, usageTick: state.usageTick + 1 })
        return
      }
      const t = ev.team
      const exists = state.teams.some((x) => x.id === id)
      set({ teams: sortTeams(exists ? state.teams.map((x) => (x.id === id ? t : x)) : [...state.teams, t]) })
      return
    }
    case 'message': {
      const cur = state.chats[id]
      const tick = ev.message.log ? { usageTick: state.usageTick + 1 } : {}
      if (!cur) return set(tick)
      const i = cur.messages.findIndex((m) => m.id === ev.message.id)
      const messages = i >= 0 ? cur.messages.map((m, k) => (k === i ? ev.message : m)) : [...cur.messages, ev.message]
      set({ chats: { ...state.chats, [id]: { ...cur, messages } }, ...tick })
      return
    }
    case 'state':
      set({ states: { ...state.states, [id]: ev.state } })
      return
  }
}

let started = false
function start(): void {
  if (started) return
  started = true
  window.hub.on('cc:teamEvent', onEvent)
  void window.hub.invoke('cc:teamList').then((teams) => set({ teams: sortTeams(teams), loaded: true }))
}

export function useTeams(): State {
  start()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state
  )
}

export async function openTeam(teamId: string): Promise<void> {
  if (!state.chats[teamId]) set({ chats: { ...state.chats, [teamId]: { loaded: false, messages: [] } } })
  const r = await window.hub.invoke('cc:teamMessages', { teamId })
  if (!state.chats[teamId]) return
  set({
    chats: { ...state.chats, [teamId]: { loaded: true, messages: r.messages } },
    states: { ...state.states, [teamId]: r.state }
  })
}

export function upsertTeam(t: CcTeam): void {
  const exists = state.teams.some((x) => x.id === t.id)
  set({ teams: sortTeams(exists ? state.teams.map((x) => (x.id === t.id ? t : x)) : [...state.teams, t]) })
}

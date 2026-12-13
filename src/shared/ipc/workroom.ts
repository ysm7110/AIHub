// [cc/workroom] 작업실: a view (in the chat's place) that shows what every AI of every room is doing right now, and the
// one picture the room list marks and the "내 답 필요 · 문제" chip of the room header are made from. Owner: claude-code-dev.
// Channels use the cc: prefix (already allowed by the preload bridge). Main: src/main/claudeCode/workroom.ts builds
// the rooms and their AI trees from the running runs (progress log, 진행판, waiting cards) with the pure functions of
// workroomCore.ts; the renderer draws them and decides what only the screen knows (which room is looked at, what is
// folded: src/shared/workroomView.ts). No model is ever called for this, and nothing is answered from the panel:
// approval / question / plan cards are still answered only on the card in the room.
import type { CcEngine } from './cc'

/** 일하는 중 / 내 답을 기다림 / 문제 생김 / 대기 중 (아직 안 부름) / 완료 (끝남) */
export type CcWrState = 'work' | 'wait' | 'error' | 'ready' | 'done'
export const CC_WR_STATES: CcWrState[] = ['work', 'wait', 'error', 'ready', 'done']

export interface CcWrNode {
  /** stable within a room (main AI: the room id; sub-agent: its tool call id; helper: "h:<...>") */
  id: string
  /** main = the AI that leads the room, agent = a sub-agent it started, helper = another AI asked through ask_codex /
   *  ask_claude / ask_antigravity */
  kind: 'main' | 'agent' | 'helper'
  /** which AI it is (the mark left of its name when no icon is registered for it) */
  engine: CcEngine
  /** icon key registered for this agent in config/workroom.default.json agentIcons (absent = the AI mark) */
  icon?: string
  name: string
  state: CcWrState
  /** what it is doing now, one line of easy Korean ('' = nothing to say) */
  text: string
  /** 맡긴 일. sub-agent / helper: what it was asked to do (the short description the asking AI wrote). Main AI: the
   *  first line of what the person said to start this run (only files sent: "사진 2장 첨부"); it stays after the run
   *  ended; absent when the app started the run by itself and the room has no request before it. Drawn on the
   *  작업실 card only: never in CcWrTodo, an event, a notification, the mini window or on disk. */
  task?: string
  /** main AI: the first line of the newest thing the person sent while the run was going on (the card's tooltip
   *  only; `task` stays what started the run) */
  taskMore?: string
  /** when this AI started working (epoch ms; only while state is 'work'): the "지금" line picks the newest */
  startedAt?: number
  /** when what the card says now began (epoch ms): the step it is on, the card it waits with, the failure */
  since?: number
  /** the app's own "오래 멈춘 작업" rule says this run has shown no movement for long; since when (epoch ms) */
  quietSince?: number
  /** only when this AI made a to-do list itself. now = the item it works on now (while the run goes on) */
  progress?: { done: number; total: number; now?: string }
  children: CcWrNode[]
}

export interface CcWrRoom {
  roomId: string
  engine: CcEngine
  name: string
  /** how many AIs of this room are in each state */
  counts: Record<CcWrState, number>
  /** the most urgent state in the room: error > wait > work > done > ready */
  state: CcWrState
  root: CcWrNode
  /** sub-agents not listed (over the per-room cap) */
  moreAgents?: number
}

/** one row of the "내 답 필요" / "문제" lists */
export interface CcWrTodo {
  /** stable key for the list */
  id: string
  roomId: string
  engine: CcEngine
  roomName: string
  who: string
  state: 'wait' | 'error'
  text: string
}

/** a Claude Code run started outside the app (자동 실행 보기 data): read-only, only that it runs */
export interface CcWrOutside {
  key: string
  /** last part of the work folder */
  name: string
  /** where it runs: 터미널 / VS Code / 다른 프로그램 … (config text place.*) */
  place: string
  /** full work folder path ('' = unknown) */
  folder: string
  /** quiet = running but its record did not grow for long */
  quiet: boolean
  text: string
  /** the same tree a room shows: its own Claude + the sub-agents it started (roomId "out:<key>", not a real room) */
  tree: CcWrRoom
}

/** values a person may change: config/workroom.default.json + %APPDATA%\ai-hub\workroom.user.json */
export interface CcWrUi {
  /** wideAt: a room box this wide (or wider) may draw its AI tree sideways; colMinWidth / maxCols: the room boxes are
   *  laid out in as many columns as fit with at least colMinWidth each (1..maxCols) */
  view: { wideAt: number; colMinWidth: number; maxCols: number }
  /** a branch of this many (or more) finished sub-agents is folded into one line */
  foldAt: number
  /** how often the open panel asks again even when nothing told it to (seconds) */
  pollSeconds: number
  outside: { enabled: boolean; pollSeconds: number }
  /** every wording of the panel */
  text: Record<string, string>
}

export interface CcWorkroom {
  at: number
  /** AIs working now, in every room */
  working: number
  /** 내 답 필요: every card that waits for the person */
  waits: CcWrTodo[]
  /** 문제: every AI in the 문제 생김 state */
  problems: CcWrTodo[]
  /** every room (busy ones first), also the resting ones the 작업실 hides at first (idleHidden) */
  rooms: CcWrRoom[]
  /** resting rooms the 작업실 leaves out until [쉬는 방 N개 보기] (the room a pane looks at is drawn in any case) */
  idleHidden: string[]
  /** resting rooms whose work ended a moment ago and that were not looked at since */
  recentDone: string[]
  ui: CcWrUi
}

export interface WorkroomInvoke {
  /** the whole picture, made from memory only (no model is called; of the conversation only the first line of what
   *  the person sent: CcWrNode.task). looking = the rooms whose chat is on the screen now (their ended run counts
   *  as seen) */
  'cc:workroom': { req: { looking?: string[] } | void; res: CcWorkroom }
  /** the person went to that room (작업실 card, chip list row, room list row): its "문제 생김" (last run failed) note
   *  is cleared */
  'cc:workroomSeen': { req: { roomId: string }; res: void }
  /** runs started outside the app that are going on now (reads the 자동 실행 보기 list; [] when switched off) */
  'cc:workroomOutside': { req: void; res: CcWrOutside[] }
}

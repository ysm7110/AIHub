// [cc] "AI 회의" tab (kind 'team'): Claude Code, Codex and Antigravity talk in one meeting room. Each participant is a
// hidden room of its engine (cc_rooms.team_id) that keeps its own CLI session; only the new remarks of the others
// are sent to it each turn ("[Codex] …"). Channels use the 'cc:' area prefix (main: src/main/claudeCode/team.ts).
import type { CcEffort, CcEngine, CcModel, CcRunLog, CcUsageTotals } from './cc'

/** services.default.json "kind" of the meeting tab (not an engine: never pass it to ccEngineOfKind) */
export const TEAM_KIND = 'team'
export const isTeamKind = (kind: string | undefined): boolean => kind === TEAM_KIND

/**
 * discuss = 차례대로 토론 (everyone in order, N rounds)
 * review  = 만들고 검토 (first participant writes, the others review, the writer applies; ends on approval)
 * mention = 지목 (only @mentioned participants answer; @mentions in answers chain up to the round limit)
 */
export type CcTeamMode = 'discuss' | 'review' | 'mention'
export const CC_TEAM_MODES: CcTeamMode[] = ['discuss', 'review', 'mention']

export const TEAM_ROUNDS_DEFAULT = 3
export const TEAM_ROUNDS_MAX = 10
export const TEAM_MEMBERS_MIN = 2
export const TEAM_NAME_MAX = 60
/** @handle per engine (also accepted: @antigravity) */
export const TEAM_HANDLE: Record<CcEngine, string> = { claude: 'claude', codex: 'codex', antigravity: 'agy' }

export interface CcTeamMember {
  engine: CcEngine
  /** hidden room of this participant (its session, messages and run logs) */
  roomId: string
  model: CcModel
  modelSlug: string
  effort: CcEffort
  /** full model id the CLI reported at this participant's last turn ('' / absent = unknown) */
  lastModel?: string
}

export interface CcTeam {
  id: string
  name: string
  cwd: string
  sectionId: string | null
  mode: CcTeamMode
  maxRounds: number
  /** stop after every round with [다음 라운드 ▶] / [끝내기] */
  pauseEachRound: boolean
  /** the only participant allowed to edit files (null = everyone read-only) */
  writer: CcEngine | null
  /** speaking order (review: the first one is the writer of the work) */
  members: CcTeamMember[]
  createdAt: number
  updatedAt: number
  /** a participant is speaking (not persisted) */
  running: boolean
}

export interface CcTeamMemberInput {
  engine: CcEngine
  model: CcModel
  modelSlug?: string
  effort?: CcEffort
}

export interface CcTeamInput {
  name: string
  cwd: string
  mode: CcTeamMode
  maxRounds: number
  pauseEachRound: boolean
  writer: CcEngine | null
  /** 2..3 different engines, speaking order */
  members: CcTeamMemberInput[]
  /** team section; null = none; absent = none on create, unchanged on update */
  sectionId?: string | null
}

export type CcTeamSpeaker = 'user' | 'system' | CcEngine

export interface CcTeamMessage {
  id: number
  teamId: string
  speaker: CcTeamSpeaker
  /** Markdown for participants, plain text for user / system */
  text: string
  /** round the remark belongs to (participants) */
  round?: number
  /** participant remark: the hidden room + run it came from (diff / revert of changed files) */
  ref?: { roomId: string; runId: string }
  /** participant remark: that run's finished log (tokens, steps, changed files) */
  log?: CcRunLog
  /** participant remark failed / system note about a problem */
  error?: boolean
  /** system note the participants must hear too (meeting settings changed) */
  notice?: boolean
  createdAt: number
}

export type CcTeamPhase = 'idle' | 'running' | 'paused' | 'stopping'

export interface CcTeamQueued {
  id: string
  text: string
  createdAt: number
}

export interface CcTeamState {
  teamId: string
  phase: CcTeamPhase
  /** 0 = no meeting yet */
  round: number
  maxRounds: number
  speaker: CcEngine | null
  /** hidden room of the speaker (live text / log / approval cards come from its chat) */
  speakerRoomId: string | null
  /** user messages sent while someone was speaking: they go in right after the current remark */
  queue: CcTeamQueued[]
  /** participants skipped in the current meeting, with the reason (e.g. limit 96%) */
  skipped: { engine: CcEngine; reason: string }[]
  /** why the last meeting ended / what is awaited */
  note: string
}

export type CcTeamEvent =
  | { teamId: string; type: 'team'; team: CcTeam | null }
  | { teamId: string; type: 'message'; message: CcTeamMessage }
  | { teamId: string; type: 'state'; state: CcTeamState }

export interface CcTeamUsage {
  total: CcUsageTotals
  byEngine: Partial<Record<CcEngine, CcUsageTotals>>
  byTeam: Record<string, CcUsageTotals>
  /** per team, per participant */
  byTeamEngine: Record<string, Partial<Record<CcEngine, CcUsageTotals>>>
  usdToKrw: number
}

export const TeamChannels = {
  list: 'cc:teamList',
  create: 'cc:teamCreate',
  update: 'cc:teamUpdate',
  remove: 'cc:teamDelete',
  messages: 'cc:teamMessages',
  send: 'cc:teamSend',
  stop: 'cc:teamStop',
  next: 'cc:teamContinue',
  end: 'cc:teamEnd',
  queueRemove: 'cc:teamQueueRemove',
  move: 'cc:teamMove',
  exportMd: 'cc:teamExport',
  usage: 'cc:teamUsage'
} as const

export interface TeamInvoke {
  'cc:teamList': { req: void; res: CcTeam[] }
  'cc:teamCreate': { req: CcTeamInput; res: CcTeam }
  /** refused while the meeting runs */
  'cc:teamUpdate': { req: { id: string } & CcTeamInput; res: CcTeam }
  'cc:teamDelete': { req: { id: string }; res: void }
  'cc:teamMessages': { req: { teamId: string }; res: { messages: CcTeamMessage[]; state: CcTeamState } }
  /** idle = start a meeting; running = waits for the current remark (queued); paused = goes into the next round */
  'cc:teamSend': {
    req: { teamId: string; text: string }
    res: { ok: boolean; error?: string; how?: 'started' | 'queued' | 'continued' }
  }
  /** [멈춤]: stop the speaker and the meeting */
  'cc:teamStop': { req: { teamId: string }; res: void }
  /** [다음 라운드 ▶] while paused */
  'cc:teamContinue': { req: { teamId: string }; res: { ok: boolean; error?: string } }
  /** [끝내기] while paused */
  'cc:teamEnd': { req: { teamId: string }; res: void }
  'cc:teamQueueRemove': { req: { teamId: string; id: string }; res: void }
  'cc:teamMove': { req: { teamId: string; sectionId: string | null }; res: CcTeam }
  'cc:teamExport': {
    req: { teamId: string }
    res: { ok: boolean; cancelled?: boolean; path?: string; error?: string }
  }
  /** tokens of every meeting's runs since (epoch ms; absent = all time) */
  'cc:teamUsage': { req: { since?: number } | void; res: CcTeamUsage }
}

export interface TeamEvents {
  'cc:teamEvent': CcTeamEvent
}

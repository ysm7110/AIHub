// [cc] Claude Code / Codex / Antigravity tabs: drive the local Claude Code CLI (Agent SDK), the OpenAI Codex
// CLI (codex-sdk) or the Google Antigravity CLI (agy, headless NDJSON) as an in-app chat. Rooms, messages and
// logs are shared; each room has an engine.

/** Which CLI a room drives. 'claude' = Claude Code (claude.exe), 'codex' = OpenAI Codex CLI (codex.exe),
 *  'antigravity' = Google Antigravity CLI (agy.exe) */
export type CcEngine = 'claude' | 'codex' | 'antigravity'
export const CC_ENGINES: CcEngine[] = ['claude', 'codex', 'antigravity']

/** Antigravity is OFF by default (settings antigravity.enabled). While off the app never runs agy (not even
 *  `where agy`); every agy path in main refuses with this message. */
export const AGY_OFF_MSG = 'Antigravity 가 꺼져 있어요 (설정 > 서비스)'
/** Engines offered as choices (compare, AI 회의, handoff) given the Antigravity switch. */
export const ccEnginesOn = (agyEnabled: boolean): CcEngine[] =>
  agyEnabled ? CC_ENGINES : CC_ENGINES.filter((e) => e !== 'antigravity')

/** Tab kind (services.default.json "kind") -> engine. Unknown / absent = 'claude'. */
export const ccEngineOfKind = (kind: string | undefined): CcEngine =>
  kind === 'codex' ? 'codex' : kind === 'antigravity' ? 'antigravity' : 'claude'
// NOTE: kind 'team' (AI 회의, ./team.ts) and 'terminal' are not engines: check isTeamKind / isTerminalKind first.

/** Who owns a section list / a search: one engine tab, or the AI 회의 tab ('team'). */
export type CcSectionScope = CcEngine | 'team'
export const CC_SECTION_SCOPES: CcSectionScope[] = ['claude', 'codex', 'antigravity', 'team']

/** Antigravity rooms: read = no extra flag (approval-needing actions are soft-denied),
 *  edit = `--mode accept-edits`. Never --dangerously-skip-permissions. */
export const AGY_PERMISSIONS: CcPermission[] = ['read', 'edit']
/** agy --model <slug>: '' = agy default. Must not start with '-' (never parsed as a flag). */
export const AGY_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,79}$/

/** Claude rooms: alias, or 'custom' = full model id in CcRoom.modelSlug. Other engines: always 'default'. */
export type CcModel = 'default' | 'opus' | 'sonnet' | 'haiku' | 'custom'
export const CC_MODELS: CcModel[] = ['default', 'opus', 'sonnet', 'haiku', 'custom']
/** Typed-in model id (Claude 'custom', Codex, Antigravity). Passed as a CLI value: never starts with '-', no spaces. */
export const CC_MODEL_ID_RE = AGY_MODEL_RE

/** read = 읽기만, ask = 매번 묻기 (default), edit = 파일 수정 자동 허용 */
export type CcPermission = 'read' | 'ask' | 'edit'
export const CC_PERMISSIONS: CcPermission[] = ['read', 'ask', 'edit']
/** Codex rooms: read = read-only sandbox (default), edit = workspace-write sandbox. Never danger-full-access. */
export const CODEX_PERMISSIONS: CcPermission[] = ['read', 'edit']

/** Reasoning effort ('default' = the CLI's own setting). Allowed values differ per engine (CC_EFFORTS_OF). */
export type CcEffort = 'default' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/**
 * Values each installed CLI version accepts:
 *  claude      = Agent SDK Options.effort (EffortLevel: low|medium|high|xhigh|max; downgraded silently per model)
 *  codex       = codex-sdk ThreadOptions.modelReasoningEffort (minimal..xhigh offered; model decides what works)
 *  antigravity = agy --effort (low|medium|high|xhigh|max, model dependent)
 */
export const CC_EFFORTS_OF: Record<CcEngine, CcEffort[]> = {
  claude: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['default', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  antigravity: ['default', 'low', 'medium', 'high', 'xhigh', 'max']
}
export const CODEX_EFFORTS: CcEffort[] = CC_EFFORTS_OF.codex

export interface CcRoom {
  id: string
  /** CLI this room drives (fixed at creation) */
  engine: CcEngine
  name: string
  /** Work folder (absolute path) */
  cwd: string
  /** Claude alias / 'custom'. Codex + Antigravity rooms: always 'default' (their model is modelSlug) */
  model: CcModel
  permission: CcPermission
  /** reasoning effort (one of CC_EFFORTS_OF[engine]) */
  effort: CcEffort
  /** typed model id: Claude (only when model = 'custom'), Codex, Antigravity ('' = CLI default model) */
  modelSlug: string
  /** Tool names auto-allowed in this room ("이 방에서 계속 허용") */
  allowedTools: string[]
  /** Claude Code session / Codex thread / Antigravity conversation id to resume on the next turn */
  sessionId: string | null
  createdAt: number
  updatedAt: number
  /** user section (cc_sections.id) of the same engine; null = "섹션 없음" */
  sectionId: string | null
  /** compare send: rooms (one per engine, same work folder) answering the same questions side by side */
  compareGroupId: string | null
  /** AI 회의 participant room (hidden from the engine tabs; driven only by the meeting) */
  teamId: string | null
  /** true while a run is in progress (not persisted) */
  running: boolean
}

/** User-made group of rooms in one engine tab's sidebar (0010_cc_sections.sql). */
export interface CcSection {
  id: string
  /** engine tab, or 'team' (AI 회의 tab) */
  engine: CcSectionScope
  name: string
  /** ascending = top to bottom */
  sort: number
  collapsed: boolean
  createdAt: number
}

export const CC_SECTION_NAME_MAX = 40
export const CC_SECTIONS_MAX = 50

/** 'log' = one finished run's progress log (진행 로그), stored after that turn's reply */
export type CcRole = 'user' | 'assistant' | 'tool' | 'system' | 'error' | 'log'

export interface CcToolInfo {
  /** tool_use id from the model */
  id: string
  name: string
  /** short human summary of the input, e.g. "hello.txt" or "npm test" */
  summary: string
  status: 'running' | 'ok' | 'error'
  /** short summary of the tool result */
  result?: string
}

/** One step of a run's progress log (진행 로그). Wording is chosen by the renderer from kind/tool. */
export type CcLogKind =
  | 'start' // run started; target = model name (from system init)
  | 'think' // thinking block (content never shown)
  | 'write' // assistant text block (답변 작성)
  | 'tool' // tool call; tool = tool name, target = short input summary, result = short result
  | 'permission' // approval card; tool = tool name, result = decision
  | 'compact' // conversation compaction
  | 'input' // message the user sent during the run (steer); target = start of the text, result = how it went
  | 'done' // finished OK
  | 'error' // failed
  | 'stop' // stopped by the user

export interface CcLogEntry {
  /** sequence number within the run (updates re-send the same id) */
  id: number
  runId: string
  /** ms since the run started */
  at: number
  kind: CcLogKind
  tool?: string
  target?: string
  status?: 'running' | 'ok' | 'error'
  durationMs?: number
  result?: string
}

/** Finished run log, persisted as a 'log' message. */
export interface CcRunLog {
  runId: string
  startedAt: number
  durationMs: number
  outcome: 'ok' | 'error' | 'stopped'
  model?: string
  /** reasoning effort sent to the CLI (absent = CLI default) */
  effort?: string
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  entries: CcLogEntry[]
  /** files changed in the work folder's git repo during this run (absent = logs from before this feature) */
  changes?: CcRunChanges
}

/** git status of one file between the run's start and end snapshot (renames are split into D + A) */
export type CcChangeStatus = 'A' | 'M' | 'D' | 'T'

export interface CcFileChange {
  /** path relative to the git repository's top folder ('/' separated, as git prints it) */
  path: string
  status: CcChangeStatus
  add: number
  del: number
  binary?: boolean
}

/**
 * Change tracking result of one run.
 * ok = git snapshot at start and end; nogit = work folder is not a git repository; nogitbin = git not installed;
 * error = snapshot failed (error has the reason).
 */
export interface CcRunChanges {
  state: 'ok' | 'nogit' | 'nogitbin' | 'error'
  error?: string
  /** capped at CC_CHANGES_MAX_FILES (total = real count) */
  files: CcFileChange[]
  total: number
  add: number
  del: number
  /** paths already reverted with cc:revert */
  reverted?: string[]
}

export const CC_CHANGES_MAX_FILES = 300
/** cc:runDiff text cap */
export const CC_DIFF_MAX_BYTES = 200 * 1024

export interface CcSearchHit {
  messageId: number
  roomId: string
  roomName: string
  role: 'user' | 'assistant'
  createdAt: number
  /** one line of context around the first match (no HTML; the renderer highlights `match`) */
  before: string
  match: string
  after: string
}

/** 'image' = png/jpg/gif/webp (sent as an image), 'text' = text/code file (contents or path sent as text) */
export type CcAttachmentKind = 'image' | 'text'

/** A file staged in main for the next cc:send (validated: exists, size/type limits). */
export interface CcAttachment {
  /** staging id (main-issued); pass these to cc:send */
  id: string
  name: string
  kind: CcAttachmentKind
  size: number
  /** images only: small data: URL thumbnail ('' = no preview) */
  preview?: string
}

/** What a sent user message remembers about its attachments (no paths, no contents). */
export interface CcAttachmentInfo {
  name: string
  kind: CcAttachmentKind
  size: number
}

export const CC_ATTACH_LIMITS = {
  maxFiles: 10,
  imageBytes: 5 * 1024 * 1024,
  textBytes: 1024 * 1024,
  /** clipboard paste: max raw bytes accepted over IPC */
  pasteBytes: 5 * 1024 * 1024
} as const

export interface CcMessage {
  id: number
  roomId: string
  role: CcRole
  /** Markdown for assistant, plain text for others */
  text: string
  tool?: CcToolInfo
  /** role 'log' only */
  log?: CcRunLog
  /** role 'user' only: files sent with this message */
  attachments?: CcAttachmentInfo[]
  /** role 'user': sent by a schedule (⏰), not typed */
  scheduled?: boolean
  /** role 'system': link to the room this conversation was handed to / taken over from */
  link?: CcRoomLink
  /** role 'user': sent while a run was in progress. steer = pushed into the running CLI (작업 중 전송),
   *  deny = also given as the reason for refusing the open approval card(s) */
  midRun?: 'steer' | 'deny'
  createdAt: number
}

// ---------- talking while a run is in progress ----------

/**
 * How cc:send delivers a message while the room is running (ignored when idle: the message just starts a run).
 * steer = push it into the running CLI so the next turn sees it (engines in CC_STEER_ENGINES only);
 * queue = send automatically after this run ends well; interrupt = stop this run and start a new one with it.
 */
export type CcSendMode = 'steer' | 'queue' | 'interrupt'
export const CC_SEND_MODES: CcSendMode[] = ['steer', 'queue', 'interrupt']
/** CLIs that accept input during a run: Claude (Agent SDK streaming input). Codex SDK runs one turn per call and
 *  agy gets its prompt on the command line, so they only offer queue / interrupt. */
export const CC_STEER_ENGINES: CcEngine[] = ['claude']
export const ccDefaultSendMode = (engine: CcEngine): CcSendMode =>
  CC_STEER_ENGINES.includes(engine) ? 'steer' : 'queue'

/** A message waiting for the current run to end (kept in main memory only; lost when the app quits). */
export interface CcQueuedMessage {
  id: string
  text: string
  attachments?: CcAttachmentInfo[]
  createdAt: number
}

/** Why the queue is not sent automatically: the last run failed / was stopped (or the next one could not start).
 *  null = sends by itself when the run ends. */
export interface CcQueueHold {
  reason: 'error' | 'stopped'
  note?: string
}

/** "→ Codex 방으로 이어감" / "← Claude 방에서 이어옴" */
export interface CcRoomLink {
  roomId: string
  engine: CcEngine
  /** to = this conversation continues there; from = this room took over from there */
  dir: 'to' | 'from'
  name: string
}

// ---------- compare send (기능 A) ----------

/** one engine of a compare send, with the model / effort for this send only */
export interface CcCompareTarget {
  engine: CcEngine
  model: CcModel
  modelSlug?: string
  effort: CcEffort
}

export interface CcCompareColumn {
  engine: CcEngine
  roomId: string
  /** set when the run started */
  runId?: string
  ok: boolean
  error?: string
}

// ---------- scheduled runs (기능 C) ----------

/** time = local "HH:MM"; days = 0 (Sun) .. 6 (Sat); interval hours >= 1 */
export type CcScheduleRule =
  | { type: 'once'; at: number }
  | { type: 'daily'; time: string }
  | { type: 'weekdays'; time: string }
  | { type: 'weekly'; days: number[]; time: string }
  | { type: 'interval'; hours: number }

export type CcScheduleStatus =
  | 'running'
  | 'ok'
  | 'error'
  | 'stopped'
  | 'skipped-busy' // the room was already running
  | 'skipped-limit' // engine limit >= 95%
  | 'skipped-cap' // daily cap of every schedule reached
  | 'failed-start' // CLI / folder missing etc.

export interface CcSchedule {
  id: string
  roomId: string
  prompt: string
  rule: CcScheduleRule
  enabled: boolean
  /** epoch ms; null = nothing planned */
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: CcScheduleStatus | null
  lastNote: string
  createdAt: number
}

export interface CcScheduleRun {
  id: number
  scheduleId: string
  roomId: string
  at: number
  status: CcScheduleStatus
  note: string
  /** missed while the app was off, run once at start */
  caughtUp: boolean
}

export const CC_SCHEDULE_PROMPT_MAX = 20_000
export const CC_SCHEDULES_PER_ROOM_MAX = 20
/** settings claudeCode.scheduleDailyMax default (every schedule together, per local day) */
export const CC_SCHEDULE_DAILY_DEFAULT = 24

/** Slash command (config/commands.default.json + %APPDATA%\ai-hub\commands.user.json) */
export interface CcCommand {
  /** without the leading '/' */
  name: string
  description: string
  /** expanded into the input box; {{input}} = text typed after the command */
  template: string
  /** absent = every engine */
  engines?: CcEngine[]
}

export interface CcPermissionRequest {
  requestId: string
  toolName: string
  /** short human summary of what the tool wants to do */
  summary: string
  /** optional longer detail (e.g. full command, truncated) */
  detail?: string
  reason?: string
}

export type CcDecision = 'allow' | 'deny' | 'allowAlways'

export interface CcStatus {
  engine: CcEngine
  found: boolean
  path: string | null
  version: string | null
  /** settings.json claudeCode.exePath / codex.exePath / antigravity.exePath ('' = auto) */
  configuredPath: string
  error?: string
  /** the check itself failed (timeout / unexpected error), not "not installed": the renderer keeps the last
   *  good status (or keeps waiting) and asks again */
  checkFailed?: boolean
  /** Antigravity only: switched off in settings (nothing was looked up; found is false) */
  disabled?: boolean
}

export interface CcRoomInput {
  name: string
  cwd: string
  model: CcModel
  permission: CcPermission
  /** create only (absent = 'claude'); ignored on update */
  engine?: CcEngine
  /** absent = 'default' */
  effort?: CcEffort
  /** model id (absent / '' = CLI default; Claude: required when model = 'custom') */
  modelSlug?: string
  /** section of the same engine; null = none; absent = none on create, unchanged on update */
  sectionId?: string | null
}

export interface CcRoomSnapshot {
  messages: CcMessage[]
  pending: CcPermissionRequest[]
  running: boolean
  /** streamed assistant text not yet persisted */
  live: string
  /** running run: id, start time (epoch ms) and its log so far */
  runId?: string
  runStartedAt?: number
  log: CcLogEntry[]
  /** messages waiting for the run to end, oldest first */
  queue: CcQueuedMessage[]
  queueHold: CcQueueHold | null
}

export type CcEvent =
  | { roomId: string; type: 'run-start'; runId: string; startedAt: number }
  | { roomId: string; type: 'run-end' }
  | { roomId: string; type: 'delta'; text: string }
  /** progress log step added or updated (same runId + id = update); only at step boundaries */
  | { roomId: string; type: 'log'; entry: CcLogEntry }
  /** a message was persisted (new) or updated (same id, e.g. tool result arrived) */
  | { roomId: string; type: 'message'; message: CcMessage }
  | { roomId: string; type: 'permission'; request: CcPermissionRequest }
  | {
      roomId: string
      type: 'permission-resolved'
      requestId: string
      decision: CcDecision | 'cancelled'
    }
  | {
      roomId: string
      type: 'result'
      ok: boolean
      costUsd?: number
      error?: string
    }
  /** room row changed (sessionId, allowedTools, running...) or list changed (room = null => deleted) */
  | { roomId: string; type: 'room'; room: CcRoom | null }
  /** one engine's section list changed (roomId = '') */
  | { roomId: string; type: 'sections'; engine: CcSectionScope; sections: CcSection[] }
  /** schedule list changed (roomId = ''; every schedule) */
  | { roomId: string; type: 'schedules'; schedules: CcSchedule[] }
  /** the room's waiting messages changed (whole list) */
  | { roomId: string; type: 'queue'; items: CcQueuedMessage[]; hold: CcQueueHold | null }

export const CcChannels = {
  status: 'cc:status',
  setExePath: 'cc:setExePath',
  listRooms: 'cc:listRooms',
  createRoom: 'cc:createRoom',
  updateRoom: 'cc:updateRoom',
  deleteRoom: 'cc:deleteRoom',
  pickFolder: 'cc:pickFolder',
  messages: 'cc:messages',
  send: 'cc:send',
  stop: 'cc:stop',
  answerPermission: 'cc:answerPermission',
  pickFiles: 'cc:pickFiles',
  attachPaths: 'cc:attachPaths',
  attachData: 'cc:attachData',
  discardAttachments: 'cc:discardAttachments',
  commands: 'cc:commands',
  models: 'cc:models',
  usageSummary: 'cc:usageSummary',
  runDiff: 'cc:runDiff',
  revert: 'cc:revert',
  search: 'cc:search',
  exportRoom: 'cc:exportRoom',
  listSections: 'cc:listSections',
  saveSection: 'cc:saveSection',
  deleteSection: 'cc:deleteSection',
  collapseSection: 'cc:collapseSection',
  reorderSections: 'cc:reorderSections',
  moveRoom: 'cc:moveRoom',
  setRoomModel: 'cc:setRoomModel',
  compareSend: 'cc:compareSend',
  handoff: 'cc:handoff',
  listSchedules: 'cc:listSchedules',
  saveSchedule: 'cc:saveSchedule',
  deleteSchedule: 'cc:deleteSchedule',
  scheduleRuns: 'cc:scheduleRuns',
  scheduleLimit: 'cc:scheduleLimit',
  queueEdit: 'cc:queueEdit',
  queueRemove: 'cc:queueRemove',
  queueSendNow: 'cc:queueSendNow',
  agyEnabled: 'cc:agyEnabled',
  setAgyEnabled: 'cc:setAgyEnabled'
} as const

/** Summed token usage of finished runs (role 'log' messages). costUsd: Claude only (estimate), others 0. */
export interface CcUsageTotals {
  in: number
  out: number
  runs: number
  costUsd: number
}

export interface CcUsageSummary {
  total: CcUsageTotals
  /** only rooms with at least one run in the range */
  byRoom: Record<string, CcUsageTotals>
  /** settings.api.usdToKrw (0 = no KRW conversion) */
  usdToKrw: number
}

/** One accepted file, or why a file was refused. */
export interface CcAttachResult {
  added: CcAttachment[]
  /** human-readable reasons for refused files (Korean) */
  errors: string[]
}

export interface CcInvoke {
  /** engine absent = 'claude' */
  'cc:status': { req: { engine?: CcEngine } | void; res: CcStatus }
  /** '' = auto-detect again. engine absent = 'claude' */
  'cc:setExePath': { req: { path: string; engine?: CcEngine }; res: CcStatus }
  /** engine absent = every room */
  'cc:listRooms': { req: { engine?: CcEngine } | void; res: CcRoom[] }
  'cc:createRoom': { req: CcRoomInput; res: CcRoom }
  'cc:updateRoom': { req: { id: string } & CcRoomInput; res: CcRoom }
  'cc:deleteRoom': { req: { id: string }; res: void }
  /** null = cancelled */
  'cc:pickFolder': { req: { defaultPath?: string } | void; res: string | null }
  'cc:messages': { req: { roomId: string }; res: CcRoomSnapshot }
  'cc:send': {
    /** attachments: staging ids from cc:pickFiles / cc:attachPaths / cc:attachData.
     *  mode: what to do when the room is running (absent = ccDefaultSendMode(engine)). steer on an engine that
     *  can't take input mid-run is queued instead. steer while approval cards are open (Claude) refuses them and
     *  gives the text to Claude as the reason. */
    req: { roomId: string; text: string; attachments?: string[]; mode?: CcSendMode }
    /** how it went: started = new run, steered = pushed into the running run, denied = given as the refusal
     *  reason of the open card(s), queued = waiting for the run to end, restarting = stopping the run first */
    res: { ok: boolean; error?: string; how?: 'started' | 'steered' | 'denied' | 'queued' | 'restarting' }
  }
  /** change a waiting message's text (empty text and no attachments = remove) */
  'cc:queueEdit': { req: { roomId: string; id: string; text: string }; res: { ok: boolean; error?: string } }
  'cc:queueRemove': { req: { roomId: string; id: string }; res: void }
  /** [지금 보내기]: start the first waiting message now (room idle) and resume automatic sending */
  'cc:queueSendNow': { req: { roomId: string }; res: { ok: boolean; error?: string } }
  /** main file dialog (renderer never touches fs). Empty added = cancelled.
   *  keep (all attach channels) = staging ids of the chips still shown for this room; main forgets the rest */
  'cc:pickFiles': { req: { roomId: string; keep: string[] }; res: CcAttachResult }
  /** dropped files: paths from preload webUtils.getPathForFile, re-checked in main */
  'cc:attachPaths': { req: { roomId: string; keep: string[]; paths: string[] }; res: CcAttachResult }
  /** pasted clipboard image (bytes); saved to a temp file in main */
  'cc:attachData': {
    req: { roomId: string; keep: string[]; name: string; data: ArrayBuffer }
    res: CcAttachResult
  }
  /** chips removed without sending: drop staged entries (pasted temp files are deleted) */
  'cc:discardAttachments': { req: { ids: string[] }; res: void }
  /** slash commands for an engine (default + user file merged) */
  'cc:commands': { req: { engine: CcEngine }; res: CcCommand[] }
  /** settings antigravity.enabled (default false) */
  'cc:agyEnabled': { req: void; res: { enabled: boolean } }
  /** Turn Antigravity on / off (the renderer shows the terms warning before turning it on). Off = running agy
   *  runs are killed and their waiting messages dropped. Emits services:changed (tabs refresh). */
  'cc:setAgyEnabled': { req: { enabled: boolean }; res: { enabled: boolean } }
  /** Antigravity: model slugs from `agy models` (suggestions only; empty + error when unavailable) */
  'cc:models': { req: { engine: CcEngine }; res: { models: string[]; error?: string } }
  /** token usage of one engine's rooms, summed in main (SQL). since = epoch ms (renderer's local midnight / Monday /
   *  1st of month); absent = all time */
  'cc:usageSummary': { req: { engine: CcEngine; since?: number }; res: CcUsageSummary }
  /** one file's diff between a run's start and end snapshot (git diff, capped at CC_DIFF_MAX_BYTES) */
  'cc:runDiff': {
    req: { roomId: string; runId: string; path: string }
    res: { ok: boolean; text: string; truncated?: boolean; binary?: boolean; error?: string }
  }
  /** Restore files to the run's start snapshot (paths absent = every file of the run). main shows the confirm
   *  dialog itself (cancel is the default when a file was edited again after the run). */
  'cc:revert': {
    req: { roomId: string; runId: string; paths?: string[] }
    res: { ok: boolean; cancelled?: boolean; reverted: string[]; skipped: string[]; error?: string }
  }
  /** user/assistant messages of one engine's rooms (max 50, newest first) */
  'cc:search': { req: { engine: CcSectionScope; query: string }; res: CcSearchHit[] }
  /** Markdown export through a main save dialog. path = saved file; cancelled = dialog closed */
  'cc:exportRoom': { req: { roomId: string }; res: { ok: boolean; cancelled?: boolean; path?: string; error?: string } }
  /** engine absent = every engine's sections (sorted by engine, sort) */
  'cc:listSections': { req: { engine?: CcSectionScope } | void; res: CcSection[] }
  /** id absent = new section at the bottom; id given = rename (engine must match) */
  'cc:saveSection': { req: { id?: string; engine: CcSectionScope; name: string }; res: CcSection }
  /** rooms inside go to "섹션 없음" (the renderer asks for confirmation first) */
  'cc:deleteSection': { req: { id: string }; res: void }
  'cc:collapseSection': { req: { id: string; collapsed: boolean }; res: void }
  /** ids = this engine's section ids top to bottom (unknown ids rejected, missing ones kept at the end) */
  'cc:reorderSections': { req: { engine: CcSectionScope; ids: string[] }; res: CcSection[] }
  /** sectionId null = "섹션 없음". Does not change the room's last-activity time. */
  'cc:moveRoom': { req: { roomId: string; sectionId: string | null }; res: CcRoom }
  /** model / effort only (header chip): applies from the next message, session kept */
  'cc:setRoomModel': {
    req: { roomId: string; model: CcModel; modelSlug?: string; effort: CcEffort }
    res: CcRoom
  }
  /** Same question to several engines at once. roomId = the room it was started from (its engine / work folder).
   *  Linked rooms of the other engines are reused (same compareGroupId) or created in each engine's "비교" section.
   *  permission applies to these runs only (default read). One engine failing never stops the others. */
  'cc:compareSend': {
    req: { roomId: string; text: string; permission: CcPermission; targets: CcCompareTarget[] }
    res: { groupId: string; columns: CcCompareColumn[] }
  }
  /** Continue this conversation in another engine: new room (same folder, same-named section) + context draft.
   *  Nothing is sent: the renderer puts draft into the new room's input box. */
  'cc:handoff': {
    req: { roomId: string; target: CcEngine }
    res: { room: CcRoom; draft: string; summaryBy: 'ai' | 'recent' }
  }
  /** roomId absent = every schedule */
  'cc:listSchedules': { req: { roomId?: string } | void; res: CcSchedule[] }
  /** id absent = new */
  'cc:saveSchedule': {
    req: { id?: string; roomId: string; prompt: string; rule: CcScheduleRule; enabled: boolean }
    res: CcSchedule
  }
  'cc:deleteSchedule': { req: { id: string }; res: void }
  /** newest first (max 100). scheduleId absent = every schedule */
  'cc:scheduleRuns': { req: { scheduleId?: string } | void; res: CcScheduleRun[] }
  /** daily cap of all scheduled runs (settings claudeCode.scheduleDailyMax). dailyMax absent = read only */
  'cc:scheduleLimit': { req: { dailyMax?: number } | void; res: { dailyMax: number; usedToday: number } }
  'cc:stop': { req: { roomId: string }; res: void }
  'cc:answerPermission': {
    req: { roomId: string; requestId: string; decision: CcDecision }
    res: void
  }
}

export interface CcEvents {
  'cc:event': CcEvent
}

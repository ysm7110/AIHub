// [cc] Claude Code / Codex / Antigravity tabs: drive the local Claude Code CLI (Agent SDK), the OpenAI Codex
// CLI (codex-sdk) or the Google Antigravity CLI (agy, headless NDJSON) as an in-app chat. Rooms, messages and
// logs are shared; each room has an engine.

/** Which CLI a room drives. 'claude' = Claude Code (claude.exe), 'codex' = OpenAI Codex CLI (codex.exe),
 *  'antigravity' = Google Antigravity CLI (agy.exe) */
export type CcEngine = 'claude' | 'codex' | 'antigravity'
export const CC_ENGINES: CcEngine[] = ['claude', 'codex', 'antigravity']

/** Tab kind (services.default.json "kind") -> engine. Unknown / absent = 'claude'. */
export const ccEngineOfKind = (kind: string | undefined): CcEngine =>
  kind === 'codex' ? 'codex' : kind === 'antigravity' ? 'antigravity' : 'claude'

/** Antigravity rooms: read = no extra flag (approval-needing actions are soft-denied),
 *  edit = `--mode accept-edits`. Never --dangerously-skip-permissions. */
export const AGY_PERMISSIONS: CcPermission[] = ['read', 'edit']
/** agy --model <slug>: '' = agy default. Must not start with '-' (never parsed as a flag). */
export const AGY_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,79}$/

export type CcModel = 'default' | 'opus' | 'sonnet' | 'haiku'
export const CC_MODELS: CcModel[] = ['default', 'opus', 'sonnet', 'haiku']

/** read = 읽기만, ask = 매번 묻기 (default), edit = 파일 수정 자동 허용 */
export type CcPermission = 'read' | 'ask' | 'edit'
export const CC_PERMISSIONS: CcPermission[] = ['read', 'ask', 'edit']
/** Codex rooms: read = read-only sandbox (default), edit = workspace-write sandbox. Never danger-full-access. */
export const CODEX_PERMISSIONS: CcPermission[] = ['read', 'edit']

/** Codex reasoning effort ('default' = Codex config). Claude rooms always 'default'. */
export type CcEffort = 'default' | 'low' | 'medium' | 'high'
export const CODEX_EFFORTS: CcEffort[] = ['default', 'low', 'medium', 'high']

export interface CcRoom {
  id: string
  /** CLI this room drives (fixed at creation) */
  engine: CcEngine
  name: string
  /** Work folder (absolute path) */
  cwd: string
  /** Codex rooms: always 'default' */
  model: CcModel
  permission: CcPermission
  /** Codex reasoning effort; Claude rooms: 'default' */
  effort: CcEffort
  /** Antigravity only: agy model slug ('' = agy default). Other engines: '' */
  modelSlug: string
  /** Tool names auto-allowed in this room ("이 방에서 계속 허용") */
  allowedTools: string[]
  /** Claude Code session / Codex thread / Antigravity conversation id to resume on the next turn */
  sessionId: string | null
  createdAt: number
  updatedAt: number
  /** true while a run is in progress (not persisted) */
  running: boolean
}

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
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  entries: CcLogEntry[]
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
  createdAt: number
}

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
}

export interface CcRoomInput {
  name: string
  cwd: string
  model: CcModel
  permission: CcPermission
  /** create only (absent = 'claude'); ignored on update */
  engine?: CcEngine
  /** Codex only (absent = 'default') */
  effort?: CcEffort
  /** Antigravity only (absent / '' = agy default model) */
  modelSlug?: string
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
  usageSummary: 'cc:usageSummary'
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
    /** attachments: staging ids from cc:pickFiles / cc:attachPaths / cc:attachData */
    req: { roomId: string; text: string; attachments?: string[] }
    res: { ok: boolean; error?: string }
  }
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
  /** Antigravity: model slugs from `agy models` (suggestions only; empty + error when unavailable) */
  'cc:models': { req: { engine: CcEngine }; res: { models: string[]; error?: string } }
  /** token usage of one engine's rooms, summed in main (SQL). since = epoch ms (renderer's local midnight / Monday /
   *  1st of month); absent = all time */
  'cc:usageSummary': { req: { engine: CcEngine; since?: number }; res: CcUsageSummary }
  'cc:stop': { req: { roomId: string }; res: void }
  'cc:answerPermission': {
    req: { roomId: string; requestId: string; decision: CcDecision }
    res: void
  }
}

export interface CcEvents {
  'cc:event': CcEvent
}

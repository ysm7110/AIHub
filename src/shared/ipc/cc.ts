// [cc] Claude Code / Codex / Antigravity tabs: drive the local Claude Code CLI (Agent SDK), the OpenAI Codex
// CLI (codex-sdk) or the Google Antigravity CLI (agy, headless NDJSON) as an in-app chat. Rooms, messages and
// logs are shared; each room has an engine.
import type { CcUnityCheckInfo } from './ccExtras'
import type { ExtCardInfo } from './ext'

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
/** Model value accepted from the UI for Claude / Codex rooms (catalog value or 직접 입력). Stricter than
 *  CC_MODEL_ID_RE; catalog entries that do not match are dropped in main, so nothing else reaches the CLI. */
export const CC_MODEL_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]{0,80}$/
/** Claude aliases stored in CcRoom.model itself (every other choice = model 'custom' + modelSlug) */
export const CC_MODEL_ALIASES: CcModel[] = ['default', 'opus', 'sonnet', 'haiku']

// ---------- model catalog (cc:modelCatalog) ----------

/** One selectable model of an engine, as its CLI reports it (Claude: Agent SDK supportedModels, Codex: app-server
 *  model/list). Nothing here is hardcoded in code: fallback list = config/models.default.json. */
export interface CcModelInfo {
  /** what is passed to the CLI: an alias ('opus') or a full id. Claude 'default' = no model option at all */
  value: string
  /** full model id `value` resolves to right now ('' = unknown, e.g. built-in fallback aliases) */
  id: string
  /** display name with the version: "Opus 5.5", "GPT-6-Luna" */
  name: string
  /** the CLI's own (English) description */
  description: string
  /** Claude: the 'default' row. Codex: the model used when the room has no model set */
  isDefault: boolean
  /** reasoning efforts this model accepts (without 'default'); [] = no effort setting */
  efforts: string[]
  defaultEffort?: string
  /** 'opus' | 'sonnet' | 'haiku' | 'fable' | 'gpt' ... (parsed from the id / name) */
  family?: string
  /** "5.5", "4.6", "6" */
  version?: string
}

/** live = read from the CLI in this app session, cache = last good list saved on disk, builtin = fallback file */
export type CcModelSource = 'live' | 'cache' | 'builtin'

export interface CcModelCatalog {
  engine: CcEngine
  /** Antigravity: always empty (its own `agy models` list stays behind cc:models) */
  models: CcModelInfo[]
  /** when the list was read from the CLI (epoch ms); null = never (builtin) */
  fetchedAt: number | null
  source: CcModelSource
  /** why the last live read failed (Korean) */
  error?: string
  /** a live read is running in the background; a 'models' event follows */
  refreshing?: boolean
}

/** read = 읽기만, ask = 매번 묻기 (default), edit = 파일 수정 자동 허용 */
export type CcPermission = 'read' | 'ask' | 'edit'
export const CC_PERMISSIONS: CcPermission[] = ['read', 'ask', 'edit']
/** Codex rooms: read = read-only sandbox (default), edit = workspace-write sandbox. Never danger-full-access. */
export const CODEX_PERMISSIONS: CcPermission[] = ['read', 'edit']

/** Reasoning effort ('default' = the CLI's own setting). Allowed values differ per engine (CC_EFFORTS_OF). */
export type CcEffort = 'default' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
/**
 * Values each installed CLI version accepts:
 *  claude      = Agent SDK Options.effort (EffortLevel: low|medium|high|xhigh|max; downgraded silently per model)
 *  codex       = codex-sdk ThreadOptions.modelReasoningEffort (minimal..ultra; the model's own list comes from
 *                the catalog entry, CcModelInfo.efforts)
 *  antigravity = agy --effort (low|medium|high|xhigh|max, model dependent)
 */
export const CC_EFFORTS_OF: Record<CcEngine, CcEffort[]> = {
  claude: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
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
  /** exact model choice: Claude (only when model = 'custom': a catalog value such as 'claude-fable-5-2' or a typed
   *  id), Codex, Antigravity ('' = CLI default model) */
  modelSlug: string
  /** full model id the CLI reported at this room's last run with its current model setting ('' = not run yet /
   *  unknown). Cleared when the model setting changes. */
  lastModel: string
  /** Tool names auto-allowed in this room ("이 방에서 계속 허용") */
  allowedTools: string[]
  /** 승인 규칙 (Claude rooms; others always []). Checked in main for every tool call: deny, then ask, then allow */
  rules: CcRule[]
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
  /** 대화 용량: how full the conversation is, as its CLI last reported (null / absent = not known yet) */
  context?: CcContext | null
  /** true while a run is in progress (not persisted) */
  running: boolean
  /** the room's last run was cut off when the app closed and its notice is still open (CcInterrupted) */
  interrupted?: boolean
  /** 계획 먼저 받기 (Claude Code rooms; 0017): a request the user sends starts in the CLI's plan mode. Claude changes
   *  nothing, shows a plan card and goes on only after [이대로 진행]; from then on the room's permission level, rules
   *  and approval cards apply as always. Not used by scheduled runs, compare sends or AI 회의, nor in 'read' rooms. */
  planFirst?: boolean
  /** 간결 답변 (Claude Code rooms; 0018): config conciseHint is added to the system prompt */
  concise?: boolean
  /** 긴 명령 결과 줄이기 (Claude Code rooms; 0018): long build / test output is kept in a log file and Claude reads
   *  the error lines, the last lines and the log path (src/main/claudeCode/trimOutput.ts) */
  trimOutput?: boolean
  /** Unity 연결 'AI 안내' (Claude Code + Codex rooms; 0019): config/unity.default.json hint is added to the
   *  system prompt (Claude) / to the first message of a thread (Codex) */
  unityHint?: boolean
  /** 자동 교차 검토 (Claude Code + Codex rooms; 0020): on = always, off = never, absent = follow the global switch
   *  (settings claudeCode.autoReview, default on) */
  reviewMode?: 'on' | 'off'
  /** OLD form, read only (worked out from helpers / delegate / quotaNote below; kept for screens not moved yet).
   *  Codex: 'review' | 'dev' = helpers has 'claude' (dev = delegate 'edit'); Claude: 'on' = quotaNote. */
  collab?: 'review' | 'dev' | 'on'
  /** 도우미 (Claude Code + Codex rooms; 0024): the AIs this room's AI may call by itself (never its own engine).
   *  Only in runs a person sent in the room's own chat. absent = none. src/main/codex/collabCore.ts */
  helpers?: CcHelper[]
  /** 맡기는 정도 (0024): 'edit' = Claude / Codex helpers may change files in the room folder. Only while the room is
   *  'edit' (absent = 'advice' = read only). Antigravity always reads only. */
  delegate?: CcDelegate
  /** AI 잔여량 안내 (Claude Code rooms; 0024, was collab 'on'): its own switch. A room with helpers gets it anyway. */
  quotaNote?: boolean
  /** 캐시 만료 전 안내 switched off for this room (Claude Code rooms; 0022; absent = on) */
  cacheWarnOff?: boolean
}

// ---------- 자동 교차 검토 (src/main/claudeCode/review.ts) ----------

/** room setting: auto = follow the global switch */
export type CcReviewMode = 'auto' | 'on' | 'off'
export const CC_REVIEW_MODES: CcReviewMode[] = ['auto', 'on', 'off']

// ---------- Claude 협업 (Codex 방이 스스로 Claude 를 부름: src/main/codex/collabCore.ts) ----------

/** room setting (default off). dev is refused unless the room's permission is 'edit'. */
export type CcCollabMode = 'off' | 'review' | 'dev'
export const CC_COLLAB_MODES: CcCollabMode[] = ['off', 'review', 'dev']
/** Claude Code rooms: 잔여량 안내 off / on (cc:setCollab takes these there) */
export type CcQuotaNoteMode = 'off' | 'on'

// ---------- 도우미 (방에서 다른 AI 부르기: src/main/codex/collabCore.ts, 0024) ----------

/** an AI a room may call (a room never lists its own engine) */
export type CcHelper = 'claude' | 'codex' | 'antigravity'
export const CC_HELPERS: CcHelper[] = ['claude', 'codex', 'antigravity']
/** advice = helpers read only; edit = Claude / Codex helpers may change files in the room folder ('edit' rooms only) */
export type CcDelegate = 'advice' | 'edit'
export const CC_DELEGATES: CcDelegate[] = ['advice', 'edit']
/** helpers a room of this engine may choose (never itself; must equal ENGINE_HELPERS in src/main/codex/collabCore.ts) */
export const helpersOfEngine = (engine: CcEngine): CcHelper[] =>
  engine === 'claude' ? ['codex', 'antigravity'] : engine === 'codex' ? ['claude', 'antigravity'] : ['claude', 'codex']
/** who reviews: a Claude room is reviewed by Codex, a Codex room by Claude */
export type CcReviewer = 'claude' | 'codex'

/** A finished review, stored on a role 'system' message (content JSON key "review"). */
export interface CcReviewInfo {
  reviewer: CcReviewer
  /** ok = 문제 없음, issues = 확인 필요, raw = the answer was not in the asked format (raw is shown as is) */
  verdict: 'ok' | 'issues' | 'raw'
  items: string[]
  raw: string
  durationMs: number
  /** the reviewed run */
  runId: string
  /** changed files of that run */
  files: number
  /** start of the user's request (to tell which work this review belongs to) */
  request: string
  /** what the user did with the card */
  state?: 'applied' | 'dismissed'
  /** 'plan' = 계획 검토 (Codex read a Claude plan card; files = 0). Absent = 결과 검토 of a finished run */
  kind?: 'plan'
  /** 계획 검토: the plan card it belongs to (shown inside that card while it is open) */
  requestId?: string
}

/** A review in progress (memory only). */
export interface CcReviewLive {
  reviewer: CcReviewer
  runId: string
  startedAt: number
  files: number
  /** 'plan' = 계획 검토 of the open plan card requestId */
  kind?: 'plan'
  requestId?: string
}

export interface CcReviewSettings {
  /** global switch (settings claudeCode.autoReview; absent = true) */
  enabled: boolean
  timeoutMin: number
  /** %APPDATA%\ai-hub\review.user.json (검토 지침 문구를 고치는 곳) */
  userFile: string
  /** reviewer model when Claude reviews (Codex rooms) / Codex reviews (Claude rooms); '' = CLI default */
  claudeModel: string
  codexModel: string
  /** Codex reasoning effort for reviews ('' = model default) */
  codexEffort: string
  /** the user's extra point for every review ('' = none, max CC_REVIEW_FOCUS_MAX chars) */
  focus: string
  /** 계획 검토: Codex also reads a Claude plan card (settings claudeCode.planReview; absent = true) */
  planReview: boolean
  /** screen words (config/review.default.json "text", review.user.json "text" over it): separate / ownModel /
   *  followHelper ({model} = the model name). [도우미 모델 따르기] = save claudeModel / codexModel / codexEffort ''. */
  text: Record<string, string>
}

export const CC_REVIEW_FOCUS_MAX = 500

/** cc:reviewSettings save: only the given fields change ('' = back to the default) */
export interface CcReviewSettingsPatch {
  enabled?: boolean
  planReview?: boolean
  claudeModel?: string
  codexModel?: string
  codexEffort?: string
  focus?: string
}

/** 지침 파일 무게: one instruction / memory file Claude Code loads into every request (size only) */
export interface CcInstructionFile {
  path: string
  /** project = the work folder or a folder above it; user = ~/.claude/CLAUDE.md; memory = the project's MEMORY.md */
  kind: 'project' | 'user' | 'memory'
  bytes: number
  /** estimate: bytes / 3 */
  tokens: number
}

export interface CcInstructionWeight {
  files: CcInstructionFile[]
  totalBytes: number
  totalTokens: number
  /** config token-saver warnTokens */
  warnTokens: number
  over: boolean
}

/** 모델 제안 (config token-saver modelHint): a short question sent to a big-model room gets one
 *  "작은 모델로 새 방" suggestion (never changed automatically). See src/renderer/ClaudeCode/suggestModel.ts. */
export interface CcModelHintConfig {
  enabled: boolean
  /** a "short question": at most this many characters and lines, none of heavyKeywords */
  maxChars: number
  maxLines: number
  heavyKeywords: string[]
  /** no suggestion once the conversation holds more than this (a model change mid-conversation loses the cache) */
  maxContextTokens: number
  /** catalog families / efforts that count as big, families offered instead (in this order) */
  bigFamilies: string[]
  bigEfforts: string[]
  smallFamilies: string[]
  /** regex (case-insensitive) on a model id / name that also counts as small (e.g. "-mini") */
  smallNamePattern: string
}

export interface CcSaverHints {
  /** 다시 읽기 안내: conversation at least this many tokens -> the hint above the input, whatever the % */
  absoluteWarnTokens: number
  modelHint: CcModelHintConfig
}

// ---------- 대화 용량 (context meter) + 정리하기 (cc:compact) ----------

/** How much of the model's context window the room's conversation fills (0015_cc_context.sql). */
export interface CcContext {
  /** tokens in the conversation now (system prompt, tools and messages together) */
  usedTokens: number
  /** the model's limit; null = unknown (the meter then shows tokens only) */
  windowTokens: number | null
  /** 0..100, rounded; null when windowTokens is unknown */
  pct: number | null
  /** when it was measured (epoch ms) */
  at: number
  /** usedTokens is only a rough estimate (Codex when its session file could not be read; Claude right after a
   *  compaction whose result could not be measured): shown as tokens only, never as a percentage */
  approx?: boolean
}
export const CC_CONTEXT_WARN_PCT = 70
export const CC_CONTEXT_DANGER_PCT = 90
/** cc:compact "무엇을 꼭 기억할지" */
export const CC_COMPACT_NOTE_MAX = 500
/** Engines whose CLI can compact its own conversation (Claude Code: /compact). The others offer
 *  "요약해서 새 방으로 이어가기" (cc:handoff with same = true) instead. */
export const CC_COMPACT_ENGINES: CcEngine[] = ['claude']

// ---------- 캐시 만료 전 안내 (src/main/claudeCode/cacheWarn.ts; Claude Code rooms only) ----------

/** What the room's banner shows (cc:cacheWarnGet / cc:cacheWarnEvent). null = nothing to show. */
export interface CcCacheWarn {
  roomId: string
  /** warn = the cache goes away soon (or is gone: expiresAt <= now); keeping = [2시간만 유지] is on */
  phase: 'warn' | 'keeping'
  /** when the cache is expected to be gone (epoch ms) */
  expiresAt: number
  /** tokens the next message would read again (the room's conversation size) */
  tokens: number
  /** tokens is only an estimate */
  approx: boolean
  /** keeping: when the next keep-alive message goes out (epoch ms) */
  keepNextAt?: number
  /** keeping: a keep-alive message is being answered right now */
  keepSending?: boolean
  /** keeping: no keep-alive message starts after this (epoch ms) */
  keepUntil?: number
  /** one line about what happened last (keep-alive stopped / finished) */
  note?: string
  /** [2시간만 유지] is not offered (a keep-alive failed during this break) */
  keepBlocked?: boolean
  /** how long [N시간만 유지] keeps sending (minutes; settings keepAliveMaxMin) */
  keepMaxMin: number
  /** a keep-alive message goes out this long after the previous one (minutes) */
  keepIntervalMin: number
}
export type CcCacheWarnAction = 'compact' | 'keep' | 'stopKeep' | 'dismiss'
export const CC_CACHE_WARN_ACTIONS: CcCacheWarnAction[] = ['compact', 'keep', 'stopKeep', 'dismiss']

// ---------- 답변 아래 빠른 버튼 (cc:quickActions) ----------

/** One follow-up button under an answer (config/quick-actions.default.json + quick-actions.user.json). Clicking
 *  sends `prompt` as a normal user message in that room. */
export interface CcQuickAction {
  id: string
  label: string
  prompt: string
  /** absent = every engine */
  engines?: CcEngine[]
  /** one emoji / character shown before the label */
  icon?: string
  /** only under the room's last answer (e.g. 이어서) */
  lastOnly?: boolean
}
export const CC_QUICK_ACTIONS_MAX = 12
export const CC_QUICK_LABEL_MAX = 20
export const CC_QUICK_PROMPT_MAX = 2000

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
  /** conversation (CLI session) of the run: costUsd is that conversation's running total (absent = older logs) */
  sessionId?: string
  entries: CcLogEntry[]
  /** files changed in the work folder's git repo during this run (absent = logs from before this feature) */
  changes?: CcRunChanges
  /** 진행판 as it was when the run ended (absent = nothing was on it) */
  board?: CcBoardSummary
  /** the run did not end by itself: the app was closed (quit) or died (crash) while it worked. The log was written
   *  at the next app start from what had been saved until then (outcome is 'stopped') */
  interrupted?: 'quit' | 'crash'
}

// ---------- 진행판: 할 일 + 하위 Agent of the running run (main: src/main/claudeCode/board.ts) ----------

export interface CcTodo {
  id: string
  text: string
  status: 'pending' | 'active' | 'done'
  /** "~하는 중" wording the CLI gave for the active state */
  activeText?: string
}

/** One sub-agent started by the run (Claude Code: Agent / Task tool). Only tool names and short input summaries
 *  are kept; thinking and answer text of a sub-agent never leave main. */
export interface CcSubAgent {
  /** tool_use id of the call that started it (or "task:<id>" when only the task is known) */
  id: string
  /** what it was asked to do (the short description the model wrote) */
  name: string
  /** agent type: "general-purpose", "Explore", a custom agent's name ... */
  type?: string
  status: 'running' | 'ok' | 'error' | 'stopped'
  /** ms since the run started */
  startedAt: number
  endedAt?: number
  /** its latest tool call: tool name + short input summary */
  tool?: string
  target?: string
  /** that tool call has finished (the agent is thinking / writing) */
  idle?: boolean
  /** tool calls so far */
  steps: number
  /** keeps working while the main agent goes on */
  background?: boolean
  /** started by another sub-agent (that agent's id) */
  parentId?: string
}

export interface CcBoardSummary {
  todos: CcTodo[]
  agents: CcSubAgent[]
  /** sub-agents beyond CC_BOARD_MAX_AGENTS (counted only) */
  moreAgents?: number
}
export interface CcBoard extends CcBoardSummary {
  runId: string
}
export const CC_BOARD_MAX_TODOS = 60
export const CC_BOARD_MAX_AGENTS = 40

// ---------- 끊긴 작업 (src/main/claudeCode/interrupted.ts, 0016_cc_interrupted.sql) ----------

/** A run that was still working when the app closed / died. Shown above the room's chat at the next start until the
 *  user continues it, closes the notice or sends a new message. Nothing is ever continued automatically. */
export interface CcInterrupted {
  runId: string
  /** epoch ms */
  startedAt: number
  /** quit: when the app was closed; crash: about when the app died (saved every few seconds while it lived) */
  at: number
  reason: 'quit' | 'crash'
  /** its log and changed files are in the chat now (false while the end snapshot is being taken after app start) */
  ready: boolean
  /** the step it was on (worded by the renderer) */
  last?: Pick<CcLogEntry, 'kind' | 'tool' | 'target'>
  /** its changed files, once ready */
  changes?: Pick<CcRunChanges, 'state' | 'total' | 'add' | 'del'>
  /** the CLI never confirmed the conversation: 이어서 하기 sends the original request again instead of "continue" */
  fresh?: boolean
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
 * ok = git snapshot at start and end; nogit = work folder is not a git repository (logs from before the private
 * snapshot folder existed); toobig = not a git repository and too large to snapshot; nogitbin = git not installed;
 * error = snapshot failed (error has the reason).
 */
export interface CcRunChanges {
  state: 'ok' | 'nogit' | 'nogitbin' | 'error' | 'toobig'
  error?: string
  /** capped at CC_CHANGES_MAX_FILES (total = real count) */
  files: CcFileChange[]
  total: number
  add: number
  del: number
  /** paths already reverted with cc:revert */
  reverted?: string[]
}

// ---------- 오늘 한 일 (cc:dailySummary) ----------
/** engine tab filter; 'team' = AI 회의 participant rooms */
export type CcDailyEngine = CcEngine | 'team'
export interface CcDailyRoom {
  roomId: string
  name: string
  engine: CcEngine
  team: boolean
  cwd: string
  /** last folder name of cwd */
  folder: string
  /** versioned model names used that day (most used first) */
  models: string[]
  /** typed questions (scheduled ones are in `scheduled`) */
  questions: number
  runs: number
  ok: number
  error: number
  stopped: number
  ms: number
  tokensIn: number
  tokensOut: number
  /** first question of the day, markdown stripped, ~120 chars */
  startedWith: string
  /** first sentence of the day's last answer */
  lastStatus: string
  /** top 8 changed files (status of the last change that day) */
  files: { path: string; status: CcChangeStatus }[]
  filesTotal: number
  errors: string[]
  scheduled: number
}
export interface CcDailyRun {
  roomId: string
  roomName: string
  engine: CcEngine
  /** run start, epoch ms */
  at: number
  label: string
  ms: number
  outcome: 'ok' | 'error' | 'stopped'
}
export interface CcDailyTotals {
  questions: number
  runs: number
  ok: number
  error: number
  stopped: number
  ms: number
  tokensIn: number
  tokensOut: number
  /** Claude rooms only, estimate */
  costUsd: number
  files: number
  approvalsAsked: number
  approvalsAllowed: number
  approvalsDenied: number
  scheduled: number
  /** runs of the day whose changes were (partly) reverted */
  reverted: number
}
export interface CcDailySummary {
  date: string
  engine: CcDailyEngine | null
  totals: CcDailyTotals
  rooms: CcDailyRoom[]
  timeline: CcDailyRun[]
  /** 24 entries, by run start hour */
  byHour: { runs: number; tokens: number }[]
  byModel: { label: string; tokens: number }[]
  /** more than 5,000 rows that day: only the first 5,000 were counted */
  truncated: boolean
  markdown: string
}
export interface CcDailyDay {
  date: string
  runs: number
  questions: number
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
/** 'video' = mp4 / webm / mov: copied into the app's own folder, given to the AI as a path (which AI watches it: ../videoView.ts) */
export type CcAttachmentKind = 'image' | 'text' | 'video'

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

/** A picture the AI drew (file name + size only; the path lives in main). */
export interface CcGenImageInfo {
  name: string
  size: number
}

/** What a sent user message remembers about its attachments (no paths, no contents). */
export interface CcAttachmentInfo {
  name: string
  kind: CcAttachmentKind
  size: number
  /** images: small data: URL picture kept with the message (absent on messages sent before 0.3.2) */
  preview?: string
}

export const CC_ATTACH_LIMITS = {
  maxFiles: 10,
  imageBytes: 5 * 1024 * 1024,
  textBytes: 1024 * 1024,
  videoBytes: 200 * 1024 * 1024,
  /** videos in one message */
  maxVideos: 1,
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
  /** role 'assistant': pictures the AI drew (Codex image_gen). Paths stay in main: load with cc:genImage */
  images?: CcGenImageInfo[]
  /** role 'user': sent by a schedule (⏰), not typed */
  scheduled?: boolean
  /** role 'system': link to the room this conversation was handed to / taken over from */
  link?: CcRoomLink
  /** role 'user': sent while a run was in progress. steer = pushed into the running CLI (작업 중 전송),
   *  deny = also given as the reason for refusing the open approval card(s) */
  midRun?: 'steer' | 'deny'
  /** role 'system': this line reports a revert that can still be undone once (cc:revertUndo). Removed when used,
   *  replaced by a newer revert, or when the next run starts. */
  undoId?: string
  /** role 'system': 자동 교차 검토 card */
  review?: CcReviewInfo
  /** role 'user': sent by [반영해 줘] of a review card (its run is never reviewed again) */
  reviewFix?: boolean
  /** role 'system': Unity 컴파일 오류 card (src/main/claudeCode/unityCheck.ts) */
  unityCheck?: CcUnityCheckInfo
  /** role 'user': sent by the app to keep the prompt cache alive (캐시 만료 전 안내, [2시간만 유지]) */
  keepAlive?: boolean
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

/** A message waiting for the current run to end (main memory + cc_queue, so the text survives an app restart). */
export interface CcQueuedMessage {
  id: string
  text: string
  attachments?: CcAttachmentInfo[]
  createdAt: number
  /** restored after an app restart: this many attached files were not kept (only the text is sent) */
  lostAttachments?: number
  /** … one of them was a video: this message is not sent at all ([지금 보내기] answers why); it has to be removed */
  lostVideo?: true
}

/** Why the queue is not sent automatically: the last run failed / was stopped (or the next one could not start);
 *  interrupted = the messages were waiting when the app closed and were restored at the next start (they stay
 *  until [지금 보내기], also across later runs). null = sends by itself when the run ends. */
export interface CcQueueHold {
  reason: 'error' | 'stopped' | 'interrupted'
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
  /** where a Claude Code skill / command file was found: 'folder' = the room's project (.claude of the work folder
   *  or a folder above it), 'user' = ~/.claude. Absent = an app command (template is expanded). */
  source?: 'folder' | 'user'
}

// ---------- 승인 규칙 (Claude Code rooms) ----------

export type CcRuleAction = 'allow' | 'ask' | 'deny'
export const CC_RULE_ACTIONS: CcRuleAction[] = ['allow', 'ask', 'deny']

/**
 * One approval rule of a room. Order of checking: every deny rule, then ask, then allow; no match = the room's
 * permission level decides as before. 'ask' also wins over "계속 허용" and over the 수정 자동 허용 level.
 */
export interface CcRule {
  id: string
  /** '*' = every tool, or an exact tool name (Bash, Edit, Write, Read, WebFetch, mcp__server__tool ...) */
  tool: string
  /** pattern on the tool's main argument (Bash / PowerShell: the command, file tools: the path, WebFetch: the url).
   *  Only * (anything) and ? (one character) are special; never a regular expression. Case is ignored.
   *  CC_RULE_OUTSIDE = a file path outside the room's work folder. Absent = every call of the tool. */
  match?: string
  action: CcRuleAction
}

export const CC_RULES_MAX = 100
export const CC_RULE_MATCH_MAX = 300
export const CC_RULE_TOOL_RE = /^(\*|[A-Za-z0-9_.:-]{1,128})$/
/** special CcRule.match: the file path is outside the room's work folder */
export const CC_RULE_OUTSIDE = '<outside-cwd>'

/** One-click rule suggestions (config/permission-presets.default.json + permission-presets.user.json) */
export interface CcRulePreset {
  id: string
  label: string
  description: string
  rules: Omit<CcRule, 'id'>[]
}

/** What a card in the chat asks of the user: tool = may this tool run (허용 / 거절); question = Claude asks the user
 *  something (AskUserQuestion: choices + free text); plan = Claude shows its plan and waits (ExitPlanMode:
 *  이대로 진행 / 고칠 점 말하기). Question and plan cards are only made in runs a person started in a room's chat. */
export type CcCardKind = 'tool' | 'question' | 'plan' | 'external'

/** One question of a question card (SDK AskUserQuestionInput: 1-4 questions, 2-4 options each). */
export interface CcQuestion {
  question: string
  /** very short label, e.g. "Library" */
  header: string
  multiSelect: boolean
  options: { label: string; description: string }[]
}
export const CC_QUESTION_ANSWER_MAX = 2000
/** plan text shown on a plan card (longer plans are cut; the CLI keeps the whole plan in its own plan file) */
export const CC_PLAN_TEXT_MAX = 20_000

export interface CcPermissionRequest {
  requestId: string
  toolName: string
  /** absent = 'tool' */
  kind?: CcCardKind
  /** kind 'question' */
  questions?: CcQuestion[]
  /** kind 'plan': the plan as Markdown */
  plan?: string
  /** short human summary of what the tool wants to do */
  summary: string
  /** optional longer detail (e.g. full command, truncated) */
  detail?: string
  reason?: string
  /** an 'ask' rule made this card appear, e.g. "git push* 는 항상 묻기" ("계속 허용" would not help, so it is hidden) */
  rule?: string
  /** "규칙으로 저장…" starting values: the tool and a pattern for this call's main argument ('' = whole tool) */
  suggest?: { tool: string; match: string }
  /** plain-Korean notes about this call, made in main from config/permission-explain.default.json (pattern
   *  matching only, no AI). caution = shown with the 주의 mark. There is no "safe" mark: absent = nothing known. */
  explain?: CcPermissionNote[]
  /** file edits (Edit / MultiEdit / Write / NotebookEdit): the changed lines for a − / + view */
  diff?: CcPermissionDiff
  /** kind 'external': 외부 도구 card, answered in the room only, allow / deny only */
  ext?: ExtCardInfo
}

export interface CcPermissionNote {
  text: string
  caution?: boolean
}

export interface CcPermissionDiff {
  /** the file, as the tool named it */
  path: string
  /** Write to a path that does not exist yet */
  created?: boolean
  /** one entry per edit; lines start with ' ' (unchanged), '-' (removed) or '+' (added), like a unified diff */
  hunks: string[][]
  /** long edits: lines were left out */
  truncated?: boolean
}
export const CC_EXPLAIN_MAX_NOTES = 3
export const CC_EXPLAIN_TEXT_MAX = 120

/** "쉬운 말로 풀어 줘" (cc:explainPermission): the small model's reading of a tool card that got no pattern note.
 *  A reading aid only: it never answers the card and carries no safe / unsafe verdict. ok false = no reading. */
export type CcAiExplain = { ok: true; text: string } | { ok: false }

/** One "쉬운 원인 한 줄" entry (config/error-explain.default.json + error-explain.user.json, cleaned in main).
 *  match: lower-case pieces looked for in an error message's text; * = anything in between. First fit wins. */
export interface CcErrorExplain {
  id: string
  match: string[]
  text: string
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

/** cc:agyEnabled / cc:agyAcceptTerms answer: the switch, the terms record and the texts the screens show */
export interface CcAgyInfo {
  enabled: boolean
  /** main has a valid settings antigravity.termsAcceptedAt (cc:cliSetup for antigravity needs this AND enabled) */
  termsAccepted: boolean
  /** terms note (config/antigravity.default.json only, the user file cannot change it) */
  terms: string
  /** terms dialog words only: confirm.title / confirm.yes / confirm.no (locked, config/antigravity.default.json) */
  text: Record<string, string>
}

// ---------- 설치·로그인 공통 (Claude Code · Codex · Antigravity, src/main/cliSetup/setup.ts, one state in main) ----------
export type CcCliTool = 'claude' | 'codex' | 'antigravity'
export type CcCliMode = 'install' | 'login'
/** the row's status word = text[`status.${status}`]:
 *  checking 확인 중 / missing 설치 안 됨 / loginNeeded 로그인 필요 / loginUnknown 로그인 확인 못 함 /
 *  open PowerShell 창 열림 / ready 준비됨 / failed 실패(reason) / off Antigravity 꺼짐·약관 미동의 */
export type CcCliStatus = 'checking' | 'missing' | 'loginNeeded' | 'loginUnknown' | 'open' | 'ready' | 'failed' | 'off'
/** skipped = install asked but already there (no window) / notFound = the install window closed without the program /
 *  badPath = the settings path has no file ([경로 고치기]) / otherInstall = another install method found (no window) /
 *  otherUnknown = could not check for another install (no window) / spawn = window could not open /
 *  needInstall = login asked but no program / lookup = the lookup itself failed / off | terms = Antigravity status off /
 *  expired = loginNeeded because a recent run lost its sign-in */
export type CcCliReason =
  | 'skipped'
  | 'notFound'
  | 'badPath'
  | 'otherInstall'
  | 'otherUnknown'
  | 'spawn'
  | 'needInstall'
  | 'lookup'
  | 'off'
  | 'terms'
  | 'expired'
export interface CcCliSetupState {
  tool: CcCliTool
  status: CcCliStatus
  reason?: CcCliReason
  /** what the open (or last) window does; null when no window is involved */
  mode: CcCliMode | null
  /** the one line to show (Korean, config/cli-setup.default.json, already filled; '' = nothing) */
  message: string
  /** ms epoch of the last change (0 = never checked yet) */
  at: number
  /** who holds the ONE install / sign-in window lock when this was sent (window starting / open / checked after
   *  closing), else null. Same value in every tool's state; the latest event wins. 'checking' alone (a background
   *  look) is NOT a lock. When the lock is released an event of the released tool comes with busy null. */
  busy: CcCliTool | null
}
export interface CcCliSetupInfo {
  tools: Record<CcCliTool, CcCliSetupState>
  /** the tool whose window is open / starting (one window for all three), else null */
  busy: CcCliTool | null
  /** Antigravity switch + terms record (status 'off' until both) */
  agy: { enabled: boolean; termsAccepted: boolean }
  /** status words, buttons, lines by key (config/cli-setup.default.json + user file); name.<tool> = display name */
  text: Record<string, string>
}

export interface CcRoomInput {
  /** Saved with the room. Omitted fields keep their values on edit. */
  roomOptions?: {
    reviewMode?: CcReviewMode
    /** OLD form (still accepted): Codex = helpers claude + delegate, Claude = quotaNote. Not together with the
     *  fields below. */
    collab?: CcCollabMode | CcQuotaNoteMode
    cacheWarnOff?: boolean
    /** 도우미 (Claude / Codex rooms): unique, never the room's own engine. A new folder clears them (see updateRoom). */
    helpers?: CcHelper[]
    /** 'edit' only while permission is 'edit' (refused otherwise) */
    delegate?: CcDelegate
    /** Claude rooms only */
    quotaNote?: boolean
  }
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
  /** 계획 먼저 받기 (Claude rooms only; absent = off on create, unchanged on update) */
  planFirst?: boolean
  /** 간결 답변 / 긴 명령 결과 줄이기 (Claude rooms only; absent = off on create, unchanged on update) */
  concise?: boolean
  trimOutput?: boolean
  /** create only: take over this room's own switches (same engine and work folder only; rooms.copyRoomSettings) */
  copyFrom?: string
  /** create only: made by 빠른 질문, not in the room dialog: 외부 도구 are not taken over from the project */
  quick?: boolean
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
  /** running run: its 진행판 (absent / null = nothing on it) */
  board?: CcBoard | null
  /** the room's last run was cut off by the app closing (null / absent = no open notice) */
  interrupted?: CcInterrupted | null
  /** 자동 교차 검토 in progress (null / absent = none) */
  review?: CcReviewLive | null
}

/** one room in 휴지통. folder = last part of its work folder only */
export interface CcTrashRoom {
  id: string
  name: string
  folder: string
  deletedAt: number
  /** epoch ms when it goes for good; null = never by itself */
  purgeAt: number | null
  /** its run is still ending: neither restore nor purge yet */
  stopping: boolean
}

/** text = Korean strings of config/room-trash.default.json for the window and the confirm boxes */
export interface CcTrashList {
  rooms: CcTrashRoom[]
  keepDays: number
  text: Record<string, string>
  /** the person's settings file cannot be used (Korean reason): how long a room would be kept is not known, so none may be
   *  moved now. keepDays is 0 then; the list, restoring and deleting work as ever. */
  configError?: string
}

export interface CcTrashResult {
  ok: boolean
  error?: string
  /** restore: the room has schedules, all switched off */
  schedulesOff?: boolean
}

export type CcEvent =
  /** a run that may change files started or ended in any room, meeting rooms too (roomId = ''): ask cc:folderBusy again */
  | { roomId: string; type: 'folder-busy' }
  /** 휴지통 changed (roomId = '') */
  | { roomId: string; type: 'trash' }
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
  /** an engine's model catalog was re-read (roomId = '') */
  | { roomId: string; type: 'models'; catalog: CcModelCatalog }
  /** the room's waiting messages changed (whole list) */
  | { roomId: string; type: 'queue'; items: CcQueuedMessage[]; hold: CcQueueHold | null }
  /** the running run's 진행판 changed (whole board; sent at most a few times per second) */
  | { roomId: string; type: 'board'; board: CcBoard }
  /** the room's 끊긴 작업 notice changed (null = closed / continued / replaced by a new run) */
  | { roomId: string; type: 'interrupted'; info: CcInterrupted | null }
  /** 자동 교차 검토 started (review) / ended (null; its card or failure line arrives as a 'message') */
  | { roomId: string; type: 'review'; review: CcReviewLive | null }

// ---------- MCP 연결 (cc:mcp*) ----------
// The app keeps no MCP configuration of its own: every action runs the official `claude mcp ...` /
// `codex mcp ...` command, so servers live in each CLI's own files and are shared with the terminal.

/** CLIs that have MCP commands (Antigravity: none, and it is never run for this) */
export type CcMcpEngine = 'claude' | 'codex'
export type CcMcpTransport = 'stdio' | 'http' | 'sse' | 'ws' | 'unknown'
export type CcMcpStatus = 'connected' | 'needs-login' | 'failed' | 'pending' | 'disabled' | 'unknown'
/** Claude Code only: user = every project (~/.claude.json), project = <folder>/.mcp.json (shared with the team),
 *  local = this PC + this folder only (~/.claude.json). Codex has one list (~/.codex/config.toml). */
export type CcMcpScope = 'user' | 'project' | 'local'

export interface CcMcpServer {
  name: string
  engine: CcMcpEngine
  transport: CcMcpTransport
  /** command line or URL, secrets masked */
  target: string
  /** Claude: where it is saved, when known (read from the config file names only) */
  scope?: CcMcpScope
  status: CcMcpStatus
  /** Korean status line */
  statusText: string
  /** claude.ai connector / plugin server: listed, but cannot be removed here */
  builtin?: boolean
  /** 로그인 / 로그아웃 make sense (HTTP / SSE server or claude.ai connector) */
  canLogin?: boolean
  /** Codex: an OAuth login is stored */
  loggedIn?: boolean
}

export interface CcMcpList {
  engine: CcMcpEngine
  servers: CcMcpServer[]
  /** when the CLI was asked (epoch ms; answers are reused for 30 s unless refresh) */
  fetchedAt: number
  /** folder the CLI ran in (Claude: the room's work folder, so its project / local servers show) */
  cwd: string
  /** the room's work folder when one was given and exists: where scope project / local would save */
  projectCwd: string | null
  /** Korean reason when the list could not be read */
  error?: string
}

/** What "연결 추가" sends. Secret values (env / header values) are only handed to the CLI as arguments: the app
 *  never stores, logs or returns them. */
export interface CcMcpAddSpec {
  engine: CcMcpEngine
  /** room whose work folder is used for scope project / local */
  roomId?: string
  name: string
  /** 'http' | 'stdio' | 'sse' (Codex: http | stdio). Ignored when json is given */
  transport?: CcMcpTransport
  url?: string
  /** stdio: program name / path, and its arguments one by one (never a shell string) */
  command?: string
  args?: string[]
  /** "KEY=VALUE" (stdio) */
  env?: string[]
  /** "Name: value" (Claude http / sse) */
  headers?: string[]
  /** Claude only (default user) */
  scope?: CcMcpScope
  /** Codex http: name of an environment variable holding a bearer token */
  bearerEnv?: string
  /** Claude only: one server object as JSON (`claude mcp add-json`) instead of the fields above */
  json?: string
}

export interface CcMcpPreview {
  /** exact command that cc:mcpAdd would run, secrets masked */
  command: string
  /** folder it runs in */
  cwd: string
  /** the server starts a program on this PC (show the warning) */
  stdio: boolean
  /** where the CLI saves it (Korean) */
  savedTo: string
  /** stdio only: the program was not found on this PC (adding still works, but the connection closes at once).
   *  hint = the preset's "install" text, '' when there is none */
  missing?: { command: string; hint: string }
}

export interface CcMcpResult {
  ok: boolean
  /** CLI output, secrets masked */
  output: string
  error?: string
  cancelled?: boolean
  timedOut?: boolean
}

export type CcMcpOp = 'add' | 'remove' | 'login' | 'logout'

/** one output line of a running add / remove / login / logout (login may print a sign-in address) */
export interface CcMcpEvent {
  /** 'antigravity': `agy mcp add/remove` from MCP 양쪽 맞추기 */
  engine: CcMcpEngine | 'antigravity'
  op: CcMcpOp
  name: string
  text: string
}

/** "자주 쓰는 연결": only fills in the add form (config/mcp-presets.default.json + mcp-presets.user.json) */
export interface CcMcpPreset {
  id: string
  name: string
  label: string
  description: string
  transport: 'http' | 'stdio' | 'sse'
  /** URL, or the command line split into [command, ...args] */
  target: string
  args: string[]
  docs: string
  /** stdio: how to install the program first (shown when it is not found on this PC) */
  install?: string
}

// ---------- 서로 도우미로 쓰기 (cc:subagent*) ----------
// AI Hub registers its own small stdio MCP server (resources/aihub-agents-mcp.cjs, name "aihub-agents") in the
// user's Claude Code / Codex config. Claude gets ask_codex, Codex gets ask_claude; both also get ask_antigravity
// (read-only, one fresh `agy -p --mode plan` run per call) only while Antigravity is on in Settings AND the user
// turned the Antigravity helper on (subagents.json antigravityHelper, default off). Main decides every path.

/** missing = not registered, ok = registered with this app's current paths, stale = registered with old paths
 *  (app moved / updated: connect again), unknown = the CLI list could not be read */
export type CcSubagentState = 'missing' | 'ok' | 'stale' | 'unknown'

export interface CcSubagentTarget {
  engine: CcMcpEngine
  state: CcSubagentState
  /** the CLI itself is installed / found */
  cliFound: boolean
  /** helpers this side gets (e.g. Claude: ['Codex', 'Antigravity']) */
  helpers: string[]
  error?: string
}

export interface CcSubagentStatus {
  targets: CcSubagentTarget[]
  /** Antigravity is on in Settings (ask_antigravity needs this AND antigravityHelper) */
  antigravityOn: boolean
  /** the Antigravity helper switch (subagents.json antigravityHelper, default off) */
  antigravityHelper: boolean
  /** the agy program as the app found it (null while Antigravity is off: nothing is looked up then). Login is not
   *  checked here (that would need a model call or reading credentials); the first ask_antigravity shows it. */
  antigravity: {
    found: boolean
    version: string | null
    error?: string
    /** last [연결 시험] this app session (one tiny read-only agy -p), null = not tested yet */
    test: { at: number; ok: boolean; text: string } | null
  } | null
  /** options from config/subagents.default.json + %APPDATA%\ai-hub\subagents.json */
  allowEdits: boolean
  timeoutMin: number
  /** what each helper is for (subagents.json claudeRole / codexRole / antigravityRole, '' = general). Keyed by the
   *  HELPER engine. Used in rooms (방 도우미) and outside the app alike. */
  roles: Record<CcEngine, string>
  /** screen words of the 도우미 settings (config/subagents.default.json "text", subagents.json "text" over it) */
  text: Record<string, string>
  /** Default model of each helper across rooms. Empty means the helper CLI chooses. */
  models: Record<CcEngine, string>
  /** Only Claude and Codex helpers accept an effort override. */
  efforts: Record<CcEngine, CcHelperEffort>
  /** where the user can change the options */
  optionsFile: string
}

/** Codex CLI only, when an installed model explicitly advertises persistent. */
export type CcHelperEffort = CcEffort | 'persistent'

/** Legacy helper IDs and Antigravity. Claude / Codex also accept CC_MODEL_VALUE_RE catalog IDs. */
export const SUBAGENT_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/

/** Role text limit (same as the MCP script) and quick picks for the 용도 field. */
export const SUBAGENT_ROLE_MAX = 1000
export const SUBAGENT_ROLE_PRESETS: { label: string; text: string }[] = [
  { label: '코드 리뷰', text: '코드 리뷰어: 바뀐 코드의 버그, 빠진 예외 처리, 보안 문제를 찾아 근거와 함께 짧게 알려준다. 직접 고치지 않는다.' },
  { label: '두 번째 의견', text: '두 번째 의견: 설계나 해결 방법을 독립적으로 검토하고, 더 나은 대안이 있으면 장단점과 함께 제안한다.' },
  { label: '버그 원인 찾기', text: '디버거: 오류 메시지와 코드를 읽고 가장 가능성 높은 원인과 확인 방법을 순서대로 제시한다.' },
  { label: '테스트 작성', text: '테스트 담당: 주어진 코드의 테스트 케이스(정상·경계·실패)를 설계하고 테스트 코드를 제안한다.' },
  { label: '조사·요약', text: '조사 담당: 프로젝트 파일을 읽고 질문에 대한 답을 파일 경로와 함께 간결하게 요약한다.' }
]

// ---------- Unity 연결 (cc:unity*) ----------

/** What the room's work folder is (cc:unityDetect; Claude Code + Codex rooms) */
export interface CcUnityDetect {
  isUnity: boolean
  /** Unity project root (the work folder or 1~2 levels up); '' = not a Unity project */
  projectPath: string
  /** ProjectSettings/ProjectVersion.txt m_EditorVersion ('' = unknown) */
  editorVersion: string
}

export type CcUnityEditorState =
  | 'ready'
  | 'closed'
  | 'busy'
  | 'dialog'
  | 'safeMode'
  | 'pipelinePending'
  | 'error'
  /** not checked (no CLI yet) */
  | 'unknown'

export interface CcUnityEditor {
  state: CcUnityEditorState
  /** first error code of the CLI's JSON envelope ('' = none) */
  code: string
  message: string
  exitCode: number | null
  compileErrors: string[]
  compileErrorCount: number
}

export interface CcUnityStatus extends CcUnityDetect {
  cli: { installed: boolean; version: string }
  /** latest: newest com.unity.pipeline from the daily check ('' = unknown); outdated: [올리기] is offered */
  pipeline: { installed: boolean; version: string; latest?: string; outdated?: boolean }
  editor: CcUnityEditor
  /** the room's AI 안내 switch */
  hintOn: boolean
  /** exactly what each button runs (shown in the confirm box) */
  commands: Record<CcUnityAction, string>
  /** safe mode: text for the input box (config fixPrompt; '' when not in safe mode) */
  fixPrompt: string
  /** where the user can change the wording (unity.user.json) */
  optionsFile: string
}

export type CcUnityAction = 'installCli' | 'installPipeline' | 'openEditor' | 'setupSkill' | 'upgradePipeline'
export const CC_UNITY_ACTIONS: CcUnityAction[] = ['installCli', 'installPipeline', 'openEditor', 'setupSkill', 'upgradePipeline']

export interface CcUnityActionResult {
  ok: boolean
  /** last part of the command's output (for the panel) */
  output: string
  error?: string
}

// ---- 자동 실행 보기 (read-only view of Claude Code runs started outside the app; main: src/main/claudeCode/watch.ts) ----
// The renderer only ever sends a folder key (a folder name under <claude config>/projects) and a session id,
// both [A-Za-z0-9_-]. Every real path is built and checked in main. Nothing is written under ~/.claude or the project.

/** running = 기록이 늘고 있음, done = 끝남, stalled = 진행 중인데 오래 기록이 안 늘어남 */
export type CcWatchState = 'running' | 'done' | 'stalled'

export interface CcWatchSession {
  id: string
  /** file modified time (epoch ms) */
  lastAt: number
  size: number
}

export interface CcWatchFolder {
  /** folder name under projects (the only id the renderer sends back) */
  key: string
  /** real work folder (cwd field of the record); '' = not found in the record */
  folder: string
  /** last part of the folder path (or the key when the folder is unknown) */
  name: string
  /** newest session */
  sessionId: string
  lastAt: number
  state: CcWatchState
  /** the newest session was run by an AI Hub room */
  hubRoom: boolean
  /** where the newest session was started: entrypoint of the record (cli = terminal, claude-vscode, sdk-ts, …); '' = unknown */
  via?: string
  /** 맡긴 일: 사람이 보낸 첫 뜻 있는 줄(100자). 못 찾으면 없음. 앱 화면(작업실)에만 가고 알림·저장에 쓰지 않는다 */
  ask?: string
  /** 지금/마지막 도구를 쉬운 말로(예: "파일 고치기 중 · report.md"). 명령 원문은 싣지 않는다 */
  doing?: string
  /** sub-agents of the newest session (its subagents folder), newest first; only for runs of the last hours */
  agents?: CcWatchAgent[]
  /** that room's name */
  roomName?: string
  /** 소식 받기 (watch.user.json folders[].notify) */
  notify: boolean
  /** a status / journal file is set for this folder in watch.user.json */
  hasStatus: boolean
  hasJournal: boolean
  /** recent sessions, newest first (at most CC_WATCH_SESSIONS_MAX) */
  sessions: CcWatchSession[]
}

/** one sub-agent of a run outside the app (read from <session>/subagents/agent-*.meta.json + its record) */
export interface CcWatchAgent {
  id: string
  /** agent type (general-purpose, Explore, claude-code-dev, …) */
  type: string
  /** the short task description the main AI wrote */
  desc: string
  state: CcWatchState
  /** last write of its record (epoch ms) */
  lastAt: number
}

export interface CcWatchList {
  folders: CcWatchFolder[]
  /** how far back the list looks (config days) */
  days: number
  stallMinutes: number
  /** how often the open screen reads again (seconds) */
  viewPollSeconds: number
  /** %APPDATA%\ai-hub\watch.user.json (shown so the person can edit it) */
  userFile: string
  /** projects folder that was read */
  root: string
}

/** user = 사용자 글, assistant = AI 답변, tool = 도구 사용 한 줄, result = 도구 결과 미리보기, error = 오류, note = 안내 */
export type CcWatchItemKind = 'user' | 'assistant' | 'tool' | 'result' | 'error' | 'note'

export interface CcWatchItem {
  /** unique inside one session file (byte offset of the line end + block index) */
  id: string
  kind: CcWatchItemKind
  /** epoch ms, null = the line had no time */
  at: number | null
  /** already cut to the per-kind limit in main */
  text: string
  /** tool: tool name */
  tool?: string
  /** tool / result: tool_use id (pairs a result with its tool line) */
  toolId?: string
  /** result: the tool reported an error */
  isError?: boolean
  /** text was cut */
  cut?: boolean
}

export interface CcWatchRead {
  sessionId: string
  /** newest session of the folder: different from sessionId = a newer run started (the screen moves on) */
  latestSessionId: string
  items: CcWatchItem[]
  /** pass back as offset on the next read */
  nextOffset: number
  /** file size now */
  size: number
  /** more is already waiting after nextOffset (read again right away) */
  more: boolean
  /** this read began in the middle of the file (long record: only the last part is shown) */
  skipped: boolean
  /** the file got smaller than the given offset: reading started over (drop what is shown) */
  reset: boolean
  state: CcWatchState
  lastAt: number
}

export interface CcWatchDoc {
  /** relative path as written in the settings */
  path: string
  text: string
  /** only part of the file is shown (status: the beginning, journal: the end) */
  cut: boolean
  /** modified time (epoch ms), 0 = not read */
  at: number
  /** Korean reason when it could not be read (text is '') */
  error?: string
}

export interface CcWatchStatus {
  status?: CcWatchDoc
  journal?: CcWatchDoc
  /** leading "- key: value" lines of the status file (what is being done now), shown above the conversation */
  fields?: { key: string; value: string }[]
  /** true = the files were found by themselves (settings autoStatus / autoJournal), not written for this folder */
  auto?: boolean
}

export const CC_WATCH_SESSIONS_MAX = 20
export const CC_WATCH_KEY_MAX = 255
export const CC_WATCH_SESSION_ID_MAX = 80

export const CcChannels = {
  status: 'cc:status',
  setExePath: 'cc:setExePath',
  listRooms: 'cc:listRooms',
  createRoom: 'cc:createRoom',
  updateRoom: 'cc:updateRoom',
  deleteRoom: 'cc:deleteRoom',
  trashList: 'cc:trashList',
  trashRestore: 'cc:trashRestore',
  trashPurge: 'cc:trashPurge',
  folderBusy: 'cc:folderBusy',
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
  modelCatalog: 'cc:modelCatalog',
  usageSummary: 'cc:usageSummary',
  runDiff: 'cc:runDiff',
  revert: 'cc:revert',
  revertUndo: 'cc:revertUndo',
  setRules: 'cc:setRules',
  rulePresets: 'cc:rulePresets',
  quickActions: 'cc:quickActions',
  compact: 'cc:compact',
  search: 'cc:search',
  exportRoom: 'cc:exportRoom',
  genImage: 'cc:genImage',
  genImageSave: 'cc:genImageSave',
  genImageOpen: 'cc:genImageOpen',
  genImageAttach: 'cc:genImageAttach',
  genImageToProject: 'cc:genImageToProject',
  openLocalFile: 'cc:openLocalFile',
  dailySummary: 'cc:dailySummary',
  dailyDays: 'cc:dailyDays',
  dailySave: 'cc:dailySave',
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
  answerQuestion: 'cc:answerQuestion',
  setPlanFirst: 'cc:setPlanFirst',
  setSaver: 'cc:setSaver',
  instructionWeight: 'cc:instructionWeight',
  saverHints: 'cc:saverHints',
  setModelHint: 'cc:setModelHint',
  resumeInterrupted: 'cc:resumeInterrupted',
  dismissInterrupted: 'cc:dismissInterrupted',
  agyEnabled: 'cc:agyEnabled',
  setAgyEnabled: 'cc:setAgyEnabled',
  agyAcceptTerms: 'cc:agyAcceptTerms',
  cliSetup: 'cc:cliSetup',
  cliSetupInfo: 'cc:cliSetupInfo',
  mcpList: 'cc:mcpList',
  mcpGet: 'cc:mcpGet',
  mcpPreview: 'cc:mcpPreview',
  mcpAdd: 'cc:mcpAdd',
  mcpRemove: 'cc:mcpRemove',
  mcpLogin: 'cc:mcpLogin',
  mcpLogout: 'cc:mcpLogout',
  mcpCancel: 'cc:mcpCancel',
  mcpPresets: 'cc:mcpPresets',
  unityDetect: 'cc:unityDetect',
  unityStatus: 'cc:unityStatus',
  unityAction: 'cc:unityAction',
  unitySetHint: 'cc:unitySetHint',
  subagentStatus: 'cc:subagentStatus',
  subagentConnect: 'cc:subagentConnect',
  subagentDisconnect: 'cc:subagentDisconnect',
  subagentSetRole: 'cc:subagentSetRole',
  subagentSetModel: 'cc:subagentSetModel',
  subagentSetAgy: 'cc:subagentSetAgy',
  subagentTestAgy: 'cc:subagentTestAgy',
  explainPermission: 'cc:explainPermission',
  errorExplain: 'cc:errorExplain',
  reviewStop: 'cc:reviewStop',
  reviewApply: 'cc:reviewApply',
  reviewDismiss: 'cc:reviewDismiss',
  setReviewMode: 'cc:setReviewMode',
  setCollab: 'cc:setCollab',
  reviewSettings: 'cc:reviewSettings',
  planReviewText: 'cc:planReviewText'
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
  /** Claude only: tokens of Claude Code conversations run outside the app's rooms in the same period (`claude -p`
   *  loops such as an autopilot script, the terminal), read from Claude Code's own records. NOT part of `total`
   *  (no run count / cost estimate exists for them). sessions = how many conversations. Absent = could not be read.
   *  helpers = tokens of helper agents (subagents) started in the rooms: a run log only has the main conversation's
   *  tokens, so these are NOT part of `total` either (their cost is: the CLI's cost estimate covers them).
   *  costUsd = estimate from the API price list (config/ledger.default.json "prices"); NOT part of total.costUsd. */
  outside?: { in: number; out: number; sessions: number; costUsd?: number; helpers?: { in: number; out: number } }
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
  /** moves the room to 휴지통 (main/claudeCode/trash.ts); its rows go only with cc:trashPurge or after keepDays */
  'cc:deleteRoom': { req: { id: string }; res: void }
  'cc:trashList': { req: { engine: CcEngine }; res: CcTrashList }
  /** only a room that is in the trash and whose run has ended; error = Korean reason */
  'cc:trashRestore': { req: { id: string }; res: CcTrashResult }
  'cc:trashPurge': { req: { id: string }; res: CcTrashResult }
  /** names of other rooms / meetings now changing files in the same project ([] = none). Never a path. */
  'cc:folderBusy': { req: { roomId: string }; res: { names: string[]; text: string } }
  /** null = cancelled */
  'cc:pickFolder': { req: { defaultPath?: string } | void; res: string | null }
  'cc:messages': { req: { roomId: string }; res: CcRoomSnapshot }
  'cc:send': {
    /** attachments: staging ids from cc:pickFiles / cc:attachPaths / cc:attachData.
     *  mode: what to do when the room is running (absent = ccDefaultSendMode(engine)). steer on an engine that
     *  can't take input mid-run is queued instead. steer while approval cards are open (Claude) refuses them and
     *  gives the text to Claude as the reason. */
    req: {
      roomId: string
      text: string
      attachments?: string[]
      mode?: CcSendMode
      /** Explicit, one-time Claude review in a Codex room. Never queued or inferred from model output. */
      claudeReviewOnce?: true
      /** Only a previous assistant message in the same room, instead of attachments. */
      reviewMessageId?: number
    }
    /** how it went: started = new run, steered = pushed into the running run, denied = given as the refusal
     *  reason of the open card(s), queued = waiting for the run to end, restarting = stopping the run first */
    res: { ok: boolean; error?: string; how?: 'started' | 'steered' | 'denied' | 'queued' | 'restarting' }
  }
  /** change a waiting message's text (empty text and no attachments = remove) */
  'cc:queueEdit': { req: { roomId: string; id: string; text: string }; res: { ok: boolean; error?: string } }
  'cc:queueRemove': { req: { roomId: string; id: string }; res: void }
  /** [지금 보내기]: start the first waiting message now (room idle) and resume automatic sending */
  'cc:queueSendNow': { req: { roomId: string }; res: { ok: boolean; error?: string } }
  /** [이어서 하기] of the 끊긴 작업 notice: starts a run in the same conversation (only ever from this click). The
   *  notice closes when the run starts. Refused while the room is running. */
  'cc:resumeInterrupted': { req: { roomId: string }; res: { ok: boolean; error?: string } }
  /** [닫기] of the notice (its log and changed files stay in the chat) */
  'cc:dismissInterrupted': { req: { roomId: string }; res: void }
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
  /** slash commands for an engine (default + user file merged). With roomId of a claude room: also the skills /
   *  commands found in that room's folders (source set), name clashes already resolved, app commands first. */
  'cc:commands': { req: { engine: CcEngine; roomId?: string }; res: CcCommand[] }
  /** settings antigravity.enabled (default false) + terms record + the terms dialog texts (install state: cc:cliSetupInfo) */
  'cc:agyEnabled': { req: void; res: CcAgyInfo }
  /** The person confirmed the terms dialog: main records antigravity.termsAcceptedAt and turns Antigravity on
   *  (same path as cc:setAgyEnabled true). Nothing is installed or run by this call. */
  'cc:agyAcceptTerms': { req: void; res: CcAgyInfo }
  /** [설치하기] / [설치 창 열기] / [로그인 창 열기] for one of the three programs. Only { tool, mode }; main window
   *  only. Looks first: found + install = no window (status from the official login check, reason 'skipped');
   *  missing + settings path broken / another install method / check failed = no window. One window for all three.
   *  ok false + error = refused or stopped; every change also comes as cc:cliSetupEvent. */
  'cc:cliSetup': {
    req: { tool: CcCliTool; mode: CcCliMode }
    res: { ok: boolean; error?: string; state: CcCliSetupState }
  }
  /** States + texts at once (no waiting). refresh true (or never checked yet) = main looks up the three programs
   *  and runs the official login status commands (5 s each, Antigravity never) in the background; results come as
   *  cc:cliSetupEvent. Call on opening the services screen; main never repeats it by itself. */
  /** tool set = only that program is looked up and only its login is asked (the others come back as they are). */
  'cc:cliSetupInfo': { req: { refresh?: boolean; tool?: CcCliTool } | void; res: CcCliSetupInfo }
  /** Turn Antigravity on / off (the renderer shows the terms warning before turning it on). Off = running agy
   *  runs are killed and their waiting messages dropped. Emits services:changed (tabs refresh). */
  'cc:setAgyEnabled': { req: { enabled: boolean }; res: { enabled: boolean } }
  /** Antigravity: model slugs from `agy models` (suggestions only; empty + error when unavailable) */
  'cc:models': { req: { engine: CcEngine }; res: { models: string[]; error?: string } }
  /** Model list with versions for the picker. Answers at once from memory / the saved list / the built-in file
   *  (starting a background read when older than 6 hours); refresh = read from the CLI now (up to 30 s; no prompt
   *  is sent, nothing is spent). Antigravity: empty list, agy is never run. */
  'cc:modelCatalog': { req: { engine: CcEngine; refresh?: boolean }; res: CcModelCatalog }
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
    /** through = "여기까지 되돌리기": also every file changed by the later runs of the room (each file goes back to
     *  how it was before the first of these runs that changed it; paths is ignored) */
    req: { roomId: string; runId: string; paths?: string[]; through?: boolean }
    res: { ok: boolean; cancelled?: boolean; reverted: string[]; skipped: string[]; error?: string }
  }
  /** "되돌리기 취소": put the files of the room's last revert back as they were right before it (one level; main
   *  confirms). undoId = CcMessage.undoId of the revert's system line. */
  'cc:revertUndo': {
    req: { roomId: string; undoId: string }
    res: { ok: boolean; cancelled?: boolean; restored: number; error?: string }
  }
  /** Replace a Claude room's 승인 규칙 (validated in main: count, tool name, pattern length, action). Applies from
   *  the next tool call, also in a running run. */
  'cc:setRules': { req: { roomId: string; rules: CcRule[] }; res: CcRoom }
  'cc:rulePresets': { req: void; res: CcRulePreset[] }
  /** 답변 아래 빠른 버튼 (default + user file merged, validated: <= 12, label <= 20, prompt <= 2000).
   *  engine absent = every button */
  'cc:quickActions': { req: { engine?: CcEngine } | void; res: CcQuickAction[] }
  /** 정리하기 (Claude Code rooms, not running): runs the CLI's own `/compact [instructions]` in the room's session.
   *  The result arrives as a system line ("대화를 정리했어요 · 62% → 18%") and a 'room' event (context). */
  'cc:compact': { req: { roomId: string; instructions?: string }; res: { ok: boolean; error?: string } }
  /** user/assistant messages of one engine's rooms (max 50, newest first) */
  'cc:search': { req: { engine: CcSectionScope; query: string }; res: CcSearchHit[] }
  /** Markdown export through a main save dialog. path = saved file; cancelled = dialog closed */
  'cc:exportRoom': { req: { roomId: string }; res: { ok: boolean; cancelled?: boolean; path?: string; error?: string } }
  /** A drawn picture of a message (CcMessage.images[index]) as a data: URL ('' = file gone) */
  'cc:genImage': { req: { roomId: string; messageId: number; index: number }; res: { dataUrl: string } }
  /** "저장": copy the picture where the user picks (main save dialog) */
  'cc:genImageSave': {
    req: { roomId: string; messageId: number; index: number }
    res: { ok: boolean; cancelled?: boolean; path?: string; error?: string }
  }
  /** "크게 보기" = open in the Windows photo viewer; folder = show it in Explorer */
  /** "수정": stage the drawn picture as an attachment of the room's draft (keep = chips already shown) */
  'cc:genImageAttach': {
    req: { roomId: string; keep: string[]; messageId: number; index: number }
    res: CcAttachResult
  }
  /** "프로젝트에 넣기": copy the picture into the room's folder (save dialog starts at <cwd>/Assets or <cwd>).
   *  path = where it went (relative to the room folder when inside it) */
  'cc:genImageToProject': {
    req: { roomId: string; messageId: number; index: number }
    res: { ok: boolean; cancelled?: boolean; path?: string; error?: string }
  }
  /** Clicked link in an answer to a file on this PC: a real picture opens (how 'open'), a web page inside
   *  the room's folder `cwd` opens in the browser ('web'), documents and source code are
   *  shown in Notepad ('text'), anything else is only shown in Explorer ('folder'), never run. Main checks the path
   *  (drive letter only, no network path). */
  'cc:openLocalFile': { req: { path: string; cwd?: string }; res: { ok: boolean; how?: 'open' | 'web' | 'text' | 'folder'; error?: string } }
  'cc:genImageOpen': { req: { roomId: string; messageId: number; index: number; folder?: boolean }; res: { ok: boolean } }
  /** 오늘 한 일: one local day (YYYY-MM-DD, default today) from stored rooms / run logs. engine absent = all tabs */
  'cc:dailySummary': { req: { date?: string; engine?: CcDailyEngine } | void; res: CcDailySummary }
  /** dates with activity in the last 60 days, newest first */
  'cc:dailyDays': { req: { engine?: CcDailyEngine } | void; res: CcDailyDay[] }
  /** save the day's Markdown report through a main save dialog */
  'cc:dailySave': {
    req: { date?: string; engine?: CcDailyEngine }
    res: { ok: boolean; cancelled?: boolean; path?: string; error?: string }
  }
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
    /** same = true: target may be the room's own engine ("요약해서 새 방으로 이어가기": the new room keeps the
     *  model / permission / section) */
    req: {
      roomId: string
      target: CcEngine
      same?: boolean
      /** same = true only: model of the new room (catalog value, as in the model picker) and its effort
       *  ("작은 모델로 새 방", the model suggestion). Absent = the source's model / effort. */
      model?: string
      effort?: CcEffort
    }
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
  /** MCP servers of one CLI (`claude mcp list` / `codex mcp list --json`; up to 40 s because Claude checks each
   *  server). roomId = run in that room's work folder so its project / local servers are listed. Never rejects
   *  for a CLI failure: error is set instead. */
  'cc:mcpList': { req: { engine: CcMcpEngine; roomId?: string; refresh?: boolean }; res: CcMcpList }
  /** `mcp get` text (Codex: JSON), secrets masked */
  'cc:mcpGet': { req: { engine: CcMcpEngine; name: string; roomId?: string }; res: CcMcpResult }
  /** validate an add request and return the exact command for the confirmation step (nothing is run) */
  'cc:mcpPreview': { req: CcMcpAddSpec; res: CcMcpPreview }
  /** run `mcp add` / `mcp add-json` (only after the user confirmed the preview). Output lines: cc:mcpEvent */
  'cc:mcpAdd': { req: CcMcpAddSpec; res: CcMcpResult }
  /** scope: Claude only, from the list row (absent = whichever scope has it) */
  'cc:mcpRemove': { req: { engine: CcMcpEngine; name: string; scope?: CcMcpScope; roomId?: string }; res: CcMcpResult }
  /** OAuth sign-in (may open the browser; up to 120 s; cc:mcpCancel stops it). Output lines: cc:mcpEvent */
  'cc:mcpLogin': { req: { engine: CcMcpEngine; name: string; roomId?: string }; res: CcMcpResult }
  'cc:mcpLogout': { req: { engine: CcMcpEngine; name: string; roomId?: string }; res: CcMcpResult }
  /** stop this engine's running add / remove / login / logout */
  'cc:mcpCancel': { req: { engine: CcMcpEngine | 'antigravity' }; res: void }
  'cc:mcpPresets': { req: void; res: CcMcpPreset[] }
  /** Unity 연결: is the room's work folder a Unity project (files only, no command runs) */
  'cc:unityDetect': { req: { roomId: string }; res: CcUnityDetect }
  /** Unity 연결 checklist. editor = also run `unity status` (when the CLI is installed) */
  'cc:unityStatus': { req: { roomId: string; editor?: boolean }; res: CcUnityStatus }
  /** Run one fixed step (only after the user confirmed in the panel). One at a time. */
  'cc:unityAction': { req: { roomId: string; action: CcUnityAction }; res: CcUnityActionResult }
  /** AI 안내 on / off (from the next run) */
  'cc:unitySetHint': { req: { roomId: string; on: boolean }; res: CcRoom }
  /** 서로 도우미로 쓰기: registration state per CLI (refresh = ask the CLIs again instead of the 30 s cache) */
  'cc:subagentStatus': { req: { refresh?: boolean } | void; res: CcSubagentStatus }
  /** register (or re-register with the current paths) "aihub-agents" in that CLI's user config */
  'cc:subagentConnect': { req: { engine: CcMcpEngine }; res: CcMcpResult }
  'cc:subagentDisconnect': { req: { engine: CcMcpEngine }; res: CcMcpResult }
  /** Save what a helper is for (helper = the engine that gets CALLED, e.g. 'codex' = ask_codex). '' = general. */
  'cc:subagentSetRole': { req: { helper: CcEngine; role: string }; res: CcSubagentStatus }
  'cc:subagentSetModel': { req: { helper: CcEngine; model: string; effort?: CcHelperEffort }; res: CcSubagentStatus }
  /** Antigravity 도우미 on / off (subagents.json antigravityHelper). On is refused while Antigravity is off. */
  'cc:subagentSetAgy': { req: { on: boolean }; res: CcSubagentStatus }
  /** [연결 시험]: one tiny read-only `agy -p` (uses a little of the Antigravity quota) to see that login works */
  'cc:subagentTestAgy': { req: void; res: CcSubagentStatus }
  'cc:stop': { req: { roomId: string }; res: void }
  /** Tool cards: allow / deny / allowAlways. Plan cards: allow = 이대로 진행 (the run leaves plan mode and continues
   *  under the room's own permission level), deny = do not go on. Question cards: only deny (건너뛰기); an answer
   *  goes through cc:answerQuestion. */
  'cc:answerPermission': {
    req: { roomId: string; requestId: string; decision: CcDecision }
    res: void
  }
  /** "쉬운 말로 풀어 줘": asks the small model once what an open tool card's call does (Claude Code rooms, cards
   *  without a pattern note only). Main sends the card's own tool name + summary / detail, nothing of the
   *  conversation; the same card is asked only once and its result is remembered. Never answers the card. */
  'cc:explainPermission': { req: { roomId: string; requestId: string }; res: CcAiExplain }
  /** "쉬운 원인 한 줄" entries for error messages, in the order they are tried */
  'cc:errorExplain': { req: void; res: CcErrorExplain[] }
  /** Answer a question card. answers: question text -> answer (the chosen label, several labels joined with ", "
   *  for a multi-select question, or what the user typed). Every question of the card must be answered. */
  'cc:answerQuestion': {
    req: { roomId: string; requestId: string; answers: Record<string, string> }
    res: { ok: boolean; error?: string }
  }
  /** 계획 먼저 받기 on / off (Claude Code rooms that are not 읽기만; applies from the next message) */
  'cc:setPlanFirst': { req: { roomId: string; on: boolean }; res: CcRoom }
  /** 간결 답변 / 긴 명령 결과 줄이기 on / off (Claude Code rooms; an absent key is unchanged; from the next run) */
  'cc:setSaver': { req: { roomId: string; concise?: boolean; trimOutput?: boolean }; res: CcRoom }
  /** 지침 파일 무게 of a room's work folder (paths decided in main from the saved room; sizes only) */
  'cc:instructionWeight': { req: { roomId: string }; res: CcInstructionWeight }
  /** 토큰 절약 hints of the input box (config/token-saver.default.json + user file): 다시 읽기 안내 / 모델 제안 */
  'cc:saverHints': { req: void; res: CcSaverHints }
  /** 모델 제안 on / off (saved in token-saver.user.json, modelHint.enabled) */
  'cc:setModelHint': { req: { enabled: boolean }; res: CcSaverHints }
  /** 자동 교차 검토: stop the room's running review */
  'cc:reviewStop': { req: { roomId: string }; res: void }
  /** [반영해 줘]: main builds the message from the stored card and sends it to the room (queued while running) */
  'cc:reviewApply': {
    req: { roomId: string; messageId: number }
    res: { ok: boolean; error?: string; how?: 'started' | 'steered' | 'denied' | 'queued' | 'restarting' }
  }
  /** [무시] */
  'cc:reviewDismiss': { req: { roomId: string; messageId: number }; res: void }
  /** room override (Claude Code + Codex rooms) */
  'cc:setReviewMode': { req: { roomId: string; mode: CcReviewMode }; res: CcRoom }
  /** Claude 협업 room setting (Codex rooms only; 'dev' is refused unless the room's permission is 'edit') */
  'cc:setCollab': { req: { roomId: string; mode: CcCollabMode | CcQuotaNoteMode }; res: CcRoom }
  /** read the review settings; fields given = save them first (models / effort / focus go to review.user.json) */
  'cc:reviewSettings': { req: CcReviewSettingsPatch | void; res: CcReviewSettings }
  /** 계획 검토 [이 의견으로 고칠 점 보내기]: main builds the 고칠 점 text from the stored plan review (the card's
   *  input box is filled with it; the person edits and sends it through the plan card's own [고칠 점] path) */
  'cc:planReviewText': { req: { roomId: string; messageId: number }; res: { ok: boolean; text?: string; error?: string } }
  /** 자동 실행 보기: folders with a record in the last days (read-only, ./watch.ts) */
  'cc:watchList': { req: void; res: CcWatchList }
  /** new items of a session from offset on (absent sessionId = newest; absent offset = the last part of the file) */
  'cc:watchRead': { req: { key: string; sessionId?: string; offset?: number }; res: CcWatchRead }
  /** content of the status / journal file set for the folder in watch.user.json (text as it is, size capped) */
  'cc:watchStatus': { req: { key: string }; res: CcWatchStatus }
  /** 소식 받기 on / off for a folder (saved in watch.user.json, the app's own file) */
  'cc:watchSetNotify': { req: { key: string; on: boolean }; res: CcWatchList }
}

export interface CcEvents {
  'cc:event': CcEvent
  'cc:mcpEvent': CcMcpEvent
  /** 캐시 만료 전 안내 of one room changed (info null = hide) */
  'cc:cacheWarnEvent': { roomId: string; info: CcCacheWarn | null }
  /** one program's install / sign-in state changed (src/main/cliSetup/setup.ts) */
  'cc:cliSetupEvent': CcCliSetupState
}

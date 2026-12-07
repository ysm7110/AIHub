// [cc/health] 도구 건강검진판 + MCP 양쪽 맞추기 (Claude <-> Codex <-> Antigravity when on). Owner: claude-code-dev.
// Channels use the cc: prefix (already allowed by the preload bridge). Main: src/main/claudeCode/health.ts,
// mcpSync.ts. The renderer only sends ids / names / indexes: every path, program and argument is decided in main.
import type { CcMcpEngine, CcMcpPreview, CcMcpResult, CcMcpStatus, CcMcpTransport } from './cc'

export type HealthToolId = 'claude' | 'codex' | 'node' | 'uv' | 'serena' | 'unity' | 'antigravity'

export interface HealthTool {
  id: HealthToolId
  label: string
  /** found on this PC */
  found: boolean
  /** turned off in the app's settings (Antigravity): not looked up */
  disabled?: boolean
  path: string | null
  /** '' = unknown (found, but the version could not be read) */
  version: string
  /** Korean: why it matters / how to install (config/health.default.json) */
  hint: string
  /** Korean note (e.g. an error) */
  note?: string
}

export interface HealthTools {
  tools: HealthTool[]
  checkedAt: number
}

/** language_servers state of one Serena project */
export type HealthSerenaState = 'ok' | 'empty' | 'noKey' | 'noFile' | 'noFolder' | 'unreadable'

export interface HealthSerenaProject {
  /** position in ~/.serena/serena_config.yml projects (what the renderer sends back) */
  index: number
  path: string
  name: string
  state: HealthSerenaState
  /** languages written now */
  languages: string[]
  /** suggested languages from the folder's files ([] = could not guess) */
  suggested: string[]
  /** Korean reasons for the suggestion, e.g. "tsconfig.json 이 있어요" */
  reasons: string[]
}

export interface HealthSerena {
  /** the Serena config file that was read */
  configFile: string
  found: boolean
  projects: HealthSerenaProject[]
  error?: string
  checkedAt: number
}

export interface HealthSerenaFixPreview {
  index: number
  file: string
  /** 1-based line number ('' line = the line is added at the end) */
  lineNo: number
  before: string
  after: string
  languages: string[]
  reasons: string[]
}

export interface HealthSerenaRun {
  ok: boolean
  timedOut?: boolean
  /** short Korean summary */
  summary: string
  /** important lines (errors / warnings / the final line) */
  lines: string[]
}

// ---------- MCP 양쪽 맞추기 ----------

/** sides of the compare: Antigravity only while it is turned on in Settings (agyAllowed) */
export type McpSyncEngine = CcMcpEngine | 'antigravity'

export interface McpSyncSide {
  status: CcMcpStatus
  statusText: string
  transport: CcMcpTransport
  target: string
}

/** both = on every compared side, partial = missing on at least one */
export type McpSyncKind = 'both' | 'partial' | 'app' | 'builtin'

export interface McpSyncRow {
  name: string
  kind: McpSyncKind
  claude?: McpSyncSide
  codex?: McpSyncSide
  antigravity?: McpSyncSide
  /** sides [OO 에도 추가] is offered for ([] = none) */
  copyTo: McpSyncEngine[]
  /** missing sides it can NOT be added to, with the Korean reason (e.g. Antigravity: SSE) */
  cannot?: Partial<Record<McpSyncEngine, string>>
  /** [Antigravity 에서 빼기] is offered (agy mcp remove) */
  agyRemovable?: boolean
  /** Korean: why it cannot be copied / what is special */
  note?: string
}

export interface McpSyncCompare {
  rows: McpSyncRow[]
  /** Antigravity is turned on in Settings: its column is shown */
  agyOn: boolean
  claudeError?: string
  codexError?: string
  antigravityError?: string
  checkedAt: number
}

export interface McpSyncPreview {
  to: McpSyncEngine
  name: string
  /** where the settings are copied from */
  from: McpSyncEngine | null
  preview: CcMcpPreview
  /** preset used instead of a plain copy (label), '' = copied from the other side */
  preset: string
  /** env names whose values were NOT copied (the user adds them by hand) */
  secretsLeft: string[]
  /** Korean notes */
  notes: string[]
}

// ---------- Unity 도구 자동 업데이트 (src/main/claudeCode/unityUpdate.ts) ----------

export interface UnityUpdResult {
  at: number
  kind: 'update' | 'rollback'
  ok: boolean
  /** started by a button (not by the schedule) */
  manual: boolean
  from: string
  to: string
  /** AI clients whose Unity skills were synced */
  skillClients: string[]
  /** number of skills that changed */
  skillsChanged: number
  /** Korean, one per failed client */
  skillErrors: string[]
  /** Korean ('' = ok) */
  error: string
}

export interface UnityUpdProject {
  /** a Claude Code / Codex room working in this project (what [올리기] sends back) */
  roomId: string
  roomName: string
  projectPath: string
  /** com.unity.pipeline in Packages/manifest.json ('' = not installed) */
  version: string
  /** a newer package exists (pipelineLatest) */
  outdated: boolean
  /** exactly what [올리기] runs */
  command: string
}

export interface UnityUpdView {
  /** Unity CLI found on this PC (none = the updater does nothing) */
  cliFound: boolean
  auto: boolean
  current: string
  latest: string
  updateAvailable: boolean
  latestIsBeta: boolean
  lastCheckAt: number | null
  /** Korean ('' = last check worked) */
  checkError: string
  /** Korean: why an available update waits ('' = not waiting) */
  waiting: string
  /** an install failed today: not tried again by itself today */
  failedToday: boolean
  /** version the user rolled back from: not installed again by itself */
  skipVersion: string
  running: '' | 'check' | 'install' | 'rollback'
  lastResult: UnityUpdResult | null
  nextCheckAt: number | null
  intervalHours: number
  commands: { install: string; rollback: string }
  pipelineLatest: string
  projects: UnityUpdProject[]
  optionsFile: string
}

export interface HealthInvoke {
  /** Unity CLI·스킬 자동 업데이트 state (files only; nothing runs) */
  'cc:unityUpdState': { req: void; res: UnityUpdView }
  /** switch automatic updates on / off (unity.user.json autoUpdate) */
  'cc:unityUpdSettings': { req: { auto: boolean }; res: UnityUpdView }
  /** check now (`self-update --check`, `pipeline list-versions`); with auto on, installs if Unity is free */
  'cc:unityUpdCheck': { req: void; res: UnityUpdView }
  /** install the newest CLI now + sync skills (after the user pressed [지금 업데이트]) */
  'cc:unityUpdInstall': { req: void; res: UnityUpdView }
  /** `self-update --rollback` (after the confirm box) */
  'cc:unityUpdRollback': { req: void; res: UnityUpdView }
  /** release notes of the last updated-to version (or the newest) */
  'cc:unityUpdChangelog': { req: void; res: { version: string; text: string } }

  /** installed programs + versions (several short `--version` runs) */
  'cc:healthTools': { req: void; res: HealthTools }
  /** Serena projects and their language_servers (files only, nothing runs) */
  'cc:healthSerena': { req: void; res: HealthSerena }
  /** the one line [고치기] would change (nothing is written) */
  'cc:healthSerenaFixPreview': { req: { index: number }; res: HealthSerenaFixPreview }
  /** write that line (after the user confirmed); `after` must still be what the preview showed */
  'cc:healthSerenaFix': { req: { index: number; after: string }; res: { ok: boolean; message: string } }
  /** `serena project health-check <path>` (up to a few minutes) */
  'cc:healthSerenaRun': { req: { index: number }; res: HealthSerenaRun }
  /** Claude / Codex (/ Antigravity when on) MCP servers side by side (user-wide lists) */
  'cc:mcpSyncCompare': { req: { refresh?: boolean } | void; res: McpSyncCompare }
  /** exact command that [OO 에도 추가] would run (nothing runs) */
  'cc:mcpSyncPreview': { req: { to: McpSyncEngine; name: string }; res: McpSyncPreview }
  /** run it (after the user confirmed). Output lines: cc:mcpEvent */
  'cc:mcpSyncApply': { req: { to: McpSyncEngine; name: string }; res: CcMcpResult }
  /** `agy mcp remove <name>` (after the user confirmed; only names Antigravity itself lists) */
  'cc:mcpSyncAgyRemove': { req: { name: string }; res: CcMcpResult }
}

export type HealthEvents = Record<never, never>

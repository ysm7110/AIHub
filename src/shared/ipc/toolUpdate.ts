// [cc/toolUpdate] AI 도구 자동 업데이트 + 업데이트 소식 (Claude Code, Codex, Antigravity). Owner: claude-code-dev.
// Main: src/main/claudeCode/toolUpdate.ts. Renderer: src/renderer/ClaudeCode/ToolUpdate.tsx (도구 점검 화면 +
// 소식 창). The renderer only sends a tool id / switch / news id: every command and URL is decided in main.

export type ToolUpdId = 'claude' | 'codex' | 'antigravity'

export interface ToolUpdResult {
  at: number
  /** update = to a newer version, rollback = back to the version before the last update */
  kind: 'update' | 'rollback'
  ok: boolean
  manual: boolean
  from: string
  to: string
  /** Korean ('' = ok) */
  error: string
}

export interface ToolUpdTool {
  id: ToolUpdId
  label: string
  /** found on this PC */
  found: boolean
  /** Antigravity turned off in the app's settings: nothing is looked up */
  disabled: boolean
  /** claude / codex: install by itself; antigravity: tell when its version changed */
  auto: boolean
  /** the app can install this tool ([지금 업데이트]) */
  canInstall: boolean
  /** Korean: why it cannot be installed by the app ('' = it can) */
  installNote: string
  current: string
  latest: string
  updateAvailable: boolean
  lastCheckAt: number | null
  checkError: string
  /** Korean: why an available update waits ('' = not waiting) */
  waiting: string
  failedToday: boolean
  running: '' | 'check' | 'install' | 'rollback'
  lastResult: ToolUpdResult | null
  /** exactly what [지금 업데이트] runs (the newest, no waiting) ('' = nothing) */
  command: string
  /** "나온 지 5시간" of latest ('' = unknown) */
  latestAge: string
  /** Korean: what the automatic install does with the newest (waits N days / skipped / only up to x) ('' = nothing to say) */
  targetNote: string
  /** Korean: automatic install refused by Claude Code's own setting (autoUpdates:false) ('' = not) */
  autoNote: string
  /** claude: channel used ('stable' | 'latest') */
  channel: string
  /** [이전 버전으로 되돌리기] goes back to this version ('' = not offered) */
  rollbackTo: string
  /** exactly what the rollback runs */
  rollbackCommand: string
  /** Korean: why the app can not roll back although there was an update ('' = nothing to say) */
  rollbackNote: string
  /** Korean: the app's built-in SDK for this tool is far behind the installed CLI ('' = fine) */
  sdkWarn: string
}

/** the error card: this room's tool was updated shortly before the error */
export interface ToolUpdRecent {
  tool: 'claude' | 'codex'
  label: string
  from: string
  to: string
  at: number
  /** '' = can not roll back from the app */
  rollbackTo: string
}

export interface ToolNews {
  id: string
  tool: ToolUpdId
  label: string
  from: string
  to: string
  at: number
  /** Korean summary ('' = none: show the notes) */
  summary: string
  /** why there is no summary */
  summaryNote: string
  /** original change notes (English) */
  notes: string
  notesUrl: string
  versions: string[]
  /** updated by the app (false = found changed: outside the app / by itself) */
  byApp: boolean
}

export interface ToolUpdView {
  enabled: boolean
  tools: ToolUpdTool[]
  news: ToolNews[]
  summarize: boolean
  summaryModel: string
  intervalHours: number
  nextCheckAt: number | null
  /** %APPDATA%\ai-hub\tool-update.user.json */
  optionsFile: string
}

export type ToolUpdSettingsReq = { tool: ToolUpdId; auto: boolean } | { summarize: boolean }

export interface ToolUpdInvoke {
  /** state (files only; nothing runs) */
  'cc:toolUpdState': { req: void; res: ToolUpdView }
  /** a tool's automatic switch, or the summary switch (tool-update.user.json) */
  'cc:toolUpdSettings': { req: ToolUpdSettingsReq; res: ToolUpdView }
  /** check versions now (all tools); with auto on, installs when nothing uses the tool */
  'cc:toolUpdCheck': { req: void; res: ToolUpdView }
  /** install now (after the confirm box) */
  'cc:toolUpdInstall': { req: { tool: ToolUpdId }; res: ToolUpdView }
  /** back to the version before the last update (after the confirm box) */
  'cc:toolUpdRollback': { req: { tool: ToolUpdId }; res: ToolUpdView }
  /** was this room's tool updated shortly before an error at `at`? (error card hint) */
  'cc:toolUpdRecent': { req: { roomId: string; at: number }; res: ToolUpdRecent | null }
  /** make the summary of a news item again (after it failed / was off) */
  'cc:toolNewsSummarize': { req: { id: string }; res: ToolUpdView }
}

export interface ToolUpdEvents {
  /** a news toast was clicked: show the 업데이트 소식 window (id = the item to show first) */
  'cc:toolNewsOpen': { id: string }
}

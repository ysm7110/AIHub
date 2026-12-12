// [shell] Window, tab and split-layout channels. Owner: electron-shell-dev

/** Minimal service info the shell needs to draw tabs. Full schema lives in the services registry. */
export interface ServiceInfo {
  id: string
  name: string
  url: string
  /** 'web' (default when absent) = website in a WebContentsView; 'claude-code' / 'codex' / 'antigravity' = in-app CLI chat,
   *  'terminal' = in-app terminal, 'team' = AI 회의 (several CLIs in one meeting room) */
  kind?: ServiceKind
  /** 'embedded' (default when absent) = in-app web view; 'external' = opens in the default browser, no view */
  openMode?: OpenMode
  /** false = left out of 한 번에 보내기 (services JSON `broadcast`); absent = a target */
  broadcast?: boolean
}

export type OpenMode = 'embedded' | 'external'

/** true for a website service that opens in the default browser (never gets a view). */
export const isExternalMode = (s: { kind?: string; openMode?: string } | undefined): boolean =>
  !!s && !isCliKind(s.kind) && s.openMode === 'external'

export type ServiceKind = 'web' | 'claude-code' | 'codex' | 'antigravity' | 'terminal' | 'team'

/** In-app tabs (no website, no views/broadcast/usage/custom editor): CLI chats + terminal + AI 회의.
 *  Use isTerminalKind (./terminal) and isTeamKind (./team) to tell those from the engine chat tabs. */
export const CLI_KINDS: ServiceKind[] = ['claude-code', 'codex', 'antigravity', 'terminal', 'team']
export const isCliKind = (kind: string | undefined): boolean => !!kind && (CLI_KINDS as string[]).includes(kind)

/** 'row' = side by side (가로), 'column' = stacked (세로), 'grid' = 2x2 (4분할 only). */
export type SplitDirection = 'row' | 'column' | 'grid'

export interface LayoutState {
  /** Number of panes: 1-4 */
  count: 1 | 2 | 3 | 4
  direction: SplitDirection
  /** row/column: one fraction per pane (sum 1). grid: [column split, row split]. */
  ratios: number[]
  /** serviceId shown in each pane, index = pane slot */
  panes: string[]
  /** Pane that receives a tab click */
  focused: number
}

export interface ShellState {
  services: ServiceInfo[]
  layout: LayoutState
  /** Last ratios used per mode key (e.g. "2-row") so switching back keeps them */
  ratiosByMode: Record<string, number[]>
  presets: Record<string, LayoutState>
}

export const ShellChannels = {
  getState: 'shell:getState',
  saveLayout: 'shell:saveLayout',
  savePreset: 'shell:savePreset',
  deletePreset: 'shell:deletePreset',
  backupNow: 'shell:backupNow',
  backupInfo: 'shell:backupInfo',
  backupOpenFolder: 'shell:backupOpenFolder'
} as const

/** Daily backup of hub.db + settings.json (no logins). lastAt = ms epoch of the newest backup, null if none. */
export interface BackupInfo {
  lastAt: number | null
  count: number
  dir: string
}
export interface BackupResult extends BackupInfo {
  ok: boolean
  error?: string
}

export interface ShellInvoke {
  'shell:getState': { req: void; res: ShellState }
  'shell:saveLayout': {
    req: { layout: LayoutState; ratiosByMode: Record<string, number[]> }
    res: void
  }
  'shell:savePreset': { req: { name: string; layout: LayoutState }; res: Record<string, LayoutState> }
  'shell:deletePreset': { req: { name: string }; res: Record<string, LayoutState> }
  'shell:backupNow': { req: void; res: BackupResult }
  'shell:backupInfo': { req: void; res: BackupInfo }
  'shell:backupOpenFolder': { req: void; res: void }
  /** 포커스 진단: a text box of the app lost focus (element names only; ignored while the diagnosis is off) */
  'shell:focusNote': { req: { what: string }; res: void }
  /** 포커스 진단: show the log file in its folder */
  'shell:focusDiagOpen': { req: void; res: void }
  /** 앱 배율: current zoom of the monitor the window is on */
  'shell:zoomGet': { req: void; res: ZoomInfo }
  /** 앱 배율: set the zoom (percent, snapped to a step) for this monitor */
  'shell:zoomSet': { req: { pct: number }; res: ZoomInfo }
}

/** 앱 배율 (whole app UI zoom, remembered per monitor). factor = pct / 100 (CSS px x factor = window px). */
export interface ZoomInfo {
  pct: number
  factor: number
  steps: number[]
  /** e.g. "1280x672 · 150%" : which monitor this value belongs to */
  monitorLabel: string
  /** true when this update came from a shortcut / monitor change and a short notice should be shown */
  notify: boolean
}

export interface ShellEvents {
  /** Main -> renderer: app zoom changed (shortcut, settings, or the window moved to another monitor) */
  'shell:zoom': ZoomInfo
  /** Main -> renderer: window became visible again (tray / shortcut). */
  'shell:shown': void
  /** Main -> renderer: service list / visibility / order changed; re-run shell:getState */
  'shell:servicesChanged': void
}

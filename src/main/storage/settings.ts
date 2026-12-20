// [shell] electron-store wrapper -> %APPDATA%\ai-hub\settings.json
// Other areas add their own keys to AppSettings + defaults (see local-storage-schema skill).
import Store from 'electron-store'
import type { AlertsSettings, LayoutState } from '../../shared/ipc'

export interface WindowBoundsSetting {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

export interface AppSettings {
  window: WindowBoundsSetting
  general: { closeToTray: boolean; startup: boolean; /** 포커스 진단 (windows/focusDiag.ts), absent = off */ focusDiag?: boolean; /** 왼쪽 메뉴에 API 설정 보이기, absent = hidden (저장된 api 값은 그대로) */ showApi?: boolean }
  layout: {
    current: LayoutState
    ratiosByMode: Record<string, number[]>
    presets: Record<string, LayoutState>
  }
  /** [custom] tab visibility/order. Applied by shell:getState */
  services: { hidden: string[]; order: string[] }
  /** [custom] mode 'custom' uses vars; vars override CSS variables in renderer styles.css */
  theme: { mode: 'dark' | 'light' | 'custom'; vars: Record<string, string> }
  /** [custom] Electron accelerator strings. toggleWindow + jumpNext = global, others in-app */
  shortcuts: { toggleWindow: string; broadcast: string; jumpNext: string; [action: string]: string }
  /** [usage] */
  usage: { intervalMin: number; alertPct: number; notify: boolean; /** [usage] 한도 도우미 on (absent = true) */ advisor?: boolean; /** [usage] schedule ids with deferral OFF */ deferOff?: string[] }
  /** [api] optional stage */
  api: { enabled: boolean; monthlyLimitKrw: number; usdToKrw: number }
  /** [cc] Claude Code tab. exePath '' = auto-detect (PATH, then %USERPROFILE%\.local\bin\claude.exe) */
  claudeCode: {
    exePath: string
    /** [cc] daily cap of all scheduled runs (absent = 24) */
    scheduleDailyMax?: number
    /** [cc] 자동 교차 검토 for every Claude Code / Codex room that follows the global switch (absent = true) */
    autoReview?: boolean
    /** [cc] 계획 검토: Codex also reads a Claude plan card in rooms that follow the global switch (absent = true) */
    planReview?: boolean
  }
  /** [cc] Codex tab. exePath '' = auto-detect (%APPDATA%\npm global install, then PATH) */
  codex: { exePath: string }
  /** [cc] Antigravity tab. exePath '' = auto-detect (%LOCALAPPDATA%\agy\bin, then PATH) */
  /** enabled: default false. While not exactly true the app never runs agy (see antigravity/exe.ts agyAllowed()) */
  antigravity: { exePath: string; enabled?: boolean; /** ISO time the terms were confirmed ([설치하고 켜기], antigravity/install.ts) */ termsAcceptedAt?: string }
  /** [activity] mini status window, notifications, taskbar, sounds. Read through activity/alerts.ts (fills missing keys) */
  alerts: AlertsSettings
  /** [quick] quick ask window: folder for "새 방으로", open the main window after sending, last target (room id or 'new:<engine>') */
  quickAsk: { defaultCwd: string; openAfterSend: boolean; lastRoomId: string }
  /** [cc] richHint: tell the model that the chat draws mermaid / tables / math (claudeCode/richHint.ts). absent = true */
  chat?: { richHint?: boolean }
  /** [update] sourceDir: git folder the in-app updater uses. '' = the folder baked in at build time (src/main/update) */
  update: { sourceDir: string }
  /** [shell] 앱 배율 (percent, 67..150) per monitor. Key = "<work area w>x<h>@<Windows scale>" (windows/zoomCore.ts); absent key = 100 */
  display?: { zoomByMonitor: Record<string, number> }
}

export const DEFAULT_ZOOM_IN_SHORTCUT = 'Control+='
export const DEFAULT_ZOOM_OUT_SHORTCUT = 'Control+-'
export const DEFAULT_ZOOM_RESET_SHORTCUT = 'Control+0'
export const DEFAULT_JUMP_SHORTCUT = 'Control+Shift+J'
/** [quick] global shortcuts (may be missing in an older settings.json: read through custom/index.ts) */
export const DEFAULT_QUICK_SHORTCUT = 'Control+Alt+Q' // not Ctrl+Alt+Space: the Claude desktop app's quick entry already uses it
export const DEFAULT_CAPTURE_SHORTCUT = 'Control+Alt+S'

export const DEFAULT_ALERTS: AlertsSettings = {
  phone: {
    enabled: false,
    server: 'https://ntfy.sh',
    topic: '',
    onDone: true,
    onApproval: true,
    onError: true,
    onStall: true,
    includeRoomName: true,
    onlyWhenAway: true,
    idleSeconds: 180,
    dedupeSeconds: 60,
    dailyLimit: 50,
    sentToday: { date: '', count: 0 }
  },
  quiet: { enabled: false, start: '23:00', end: '07:00' },
  miniWindow: true,
  notifyDone: true,
  notifyApproval: true,
  taskbar: true,
  stall: { enabled: true, minutes: 20 },
  sound: {
    enabled: true,
    volume: 0.6,
    done: { builtin: 'chime', file: '' },
    approval: { builtin: 'double', file: '' }
  },
  miniPos: null
}

export const DEFAULT_LAYOUT: LayoutState = {
  count: 1,
  direction: 'row',
  ratios: [1],
  panes: ['claude', 'chatgpt', 'gemini', ''],
  focused: 0
}

const defaults: AppSettings = {
  window: { width: 1400, height: 900, maximized: false },
  general: { closeToTray: true, startup: false },
  layout: { current: DEFAULT_LAYOUT, ratiosByMode: {}, presets: {} },
  services: { hidden: [], order: [] },
  theme: { mode: 'dark', vars: {} },
  shortcuts: { toggleWindow: 'Control+Shift+Space', broadcast: 'Control+Shift+B', jumpNext: DEFAULT_JUMP_SHORTCUT,
    quickAsk: DEFAULT_QUICK_SHORTCUT,
    quickCapture: DEFAULT_CAPTURE_SHORTCUT
  },
  usage: { intervalMin: 5, alertPct: 80, notify: true },
  api: { enabled: false, monthlyLimitKrw: 0, usdToKrw: 0 },
  claudeCode: { exePath: '' },
  codex: { exePath: '' },
  antigravity: { exePath: '', enabled: false },
  alerts: DEFAULT_ALERTS,
  quickAsk: { defaultCwd: '', openAfterSend: false, lastRoomId: '' },
  chat: { richHint: true },
  update: { sourceDir: '' },
  display: { zoomByMonitor: {} }
}

let store: Store<AppSettings> | null = null

/** Call after app 'ready' (userData path must be final). */
export function settings(): Store<AppSettings> {
  // Cast: electron-store's DefaultsOf<> type rejects Record<string, ...> fields; the shape is still AppSettings.
  if (!store) store = new Store<AppSettings>({ name: 'settings', defaults: defaults as never })
  return store
}

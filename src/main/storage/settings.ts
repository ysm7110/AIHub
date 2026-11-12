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
  general: { closeToTray: boolean; startup: boolean }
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
  usage: { intervalMin: number; alertPct: number; notify: boolean }
  /** [api] optional stage */
  api: { enabled: boolean; monthlyLimitKrw: number; usdToKrw: number }
  /** [cc] Claude Code tab. exePath '' = auto-detect (PATH, then %USERPROFILE%\.local\bin\claude.exe) */
  claudeCode: { exePath: string; /** [cc] daily cap of all scheduled runs (absent = 24) */ scheduleDailyMax?: number }
  /** [cc] Codex tab. exePath '' = auto-detect (%APPDATA%\npm global install, then PATH) */
  codex: { exePath: string }
  /** [cc] Antigravity tab. exePath '' = auto-detect (%LOCALAPPDATA%\agy\bin, then PATH) */
  /** enabled: default false. While not exactly true the app never runs agy (see antigravity/exe.ts agyAllowed()) */
  antigravity: { exePath: string; enabled?: boolean }
  /** [activity] mini status window, notifications, taskbar, sounds. Read through activity/alerts.ts (fills missing keys) */
  alerts: AlertsSettings
}

export const DEFAULT_JUMP_SHORTCUT = 'Control+Shift+J'

export const DEFAULT_ALERTS: AlertsSettings = {
  miniWindow: true,
  notifyDone: true,
  notifyApproval: true,
  taskbar: true,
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
  shortcuts: { toggleWindow: 'Control+Shift+Space', broadcast: 'Control+Shift+B', jumpNext: DEFAULT_JUMP_SHORTCUT },
  usage: { intervalMin: 5, alertPct: 80, notify: true },
  api: { enabled: false, monthlyLimitKrw: 0, usdToKrw: 0 },
  claudeCode: { exePath: '' },
  codex: { exePath: '' },
  antigravity: { exePath: '', enabled: false },
  alerts: DEFAULT_ALERTS
}

let store: Store<AppSettings> | null = null

/** Call after app 'ready' (userData path must be final). */
export function settings(): Store<AppSettings> {
  // Cast: electron-store's DefaultsOf<> type rejects Record<string, ...> fields; the shape is still AppSettings.
  if (!store) store = new Store<AppSettings>({ name: 'settings', defaults: defaults as never })
  return store
}

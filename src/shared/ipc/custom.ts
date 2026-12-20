// [custom] Settings, theme, shortcuts, prompt library, custom editor channels. Owner: customization-dev

export type SettingsKey = 'general' | 'services' | 'theme' | 'shortcuts' | 'usage' | 'api'

export interface SettingsSnapshot {
  general: { closeToTray: boolean; startup: boolean; focusDiag?: boolean; showApi?: boolean }
  services: { hidden: string[]; order: string[] }
  theme: { mode: 'dark' | 'light' | 'custom'; vars: Record<string, string> }
  shortcuts: { toggleWindow: string; broadcast: string; jumpNext: string; quickAsk: string; quickCapture: string; zoomIn: string; zoomOut: string; zoomReset: string }
  usage: { intervalMin: number; alertPct: number; notify: boolean }
  api: { enabled: boolean; monthlyLimitKrw: number; usdToKrw: number }
}

export interface ServiceRow {
  id: string
  name: string
  url: string
  hidden: boolean
  /** true = added by the user (can be removed); false = built in (can only be hidden) */
  userAdded: boolean
  usageMode: string
  /** absent = 'web' */
  kind?: 'web' | 'claude-code' | 'codex' | 'antigravity' | 'terminal' | 'team'
  /** web services only; absent = 'embedded' */
  openMode?: 'embedded' | 'external'
  /** services JSON `loginHint`: one line shown under the row (optional) */
  loginHint?: string
  /** settings list only: the Antigravity row while it is switched off (not a tab yet) */
  off?: true
}

export interface PromptItem {
  id: number
  title: string
  body: string
  /** tags as a list */
  tags: string[]
  updatedAt: number
}

export interface CustomCodeDto {
  css: string
  js: string
  enabled: { css: boolean; js: boolean }
}

export interface GlobalShortcutStatus {
  accelerator: string
  ok: boolean
  reason?: string
}

export type ShortcutAction = { action: 'broadcast' } | { action: 'tab'; index: number }

export interface CustomInvoke {
  'custom:getSettings': { req: void; res: SettingsSnapshot }
  /** Partial update of one top-level key. Returns the full snapshot + warnings (e.g. shortcut conflicts). */
  'custom:setSettings': {
    req: { key: SettingsKey; value: Record<string, unknown> }
    res: { settings: SettingsSnapshot; warnings: string[] }
  }
  'custom:shortcutStatus': { req: void; res: GlobalShortcutStatus }
  /** [activity] "나를 기다리는 곳으로" global shortcut */
  'custom:jumpShortcutStatus': { req: void; res: GlobalShortcutStatus }
  'custom:listServices': { req: void; res: ServiceRow[] }
  'custom:addService': {
    req: { name: string; url: string; allowedHosts?: string[] }
    res: { ok: boolean; error?: string; services: ServiceRow[] }
  }
  'custom:setOpenMode': { req: { id: string; openMode: 'embedded' | 'external' }; res: ServiceRow[] }
  'custom:removeService': { req: { id: string }; res: ServiceRow[] }
  /** Apply a saved layout preset to the live tab/pane layout */
  'custom:applyPreset': { req: { name: string }; res: boolean }
  'custom:promptList': { req: { query?: string }; res: PromptItem[] }
  'custom:promptSave': { req: { id?: number; title: string; body: string; tags: string[] }; res: PromptItem }
  'custom:promptDelete': { req: { id: number }; res: void }
  'custom:codeRead': { req: { serviceId: string }; res: CustomCodeDto }
  'custom:codeWrite': { req: { serviceId: string; css?: string; js?: string }; res: void }
  'custom:codeEnable': { req: { serviceId: string; css?: boolean; js?: boolean }; res: void }
  'custom:codeDefault': { req: { serviceId: string }; res: { css: string; js: string } }
  'custom:codeDevtools': { req: { serviceId: string }; res: void }
}

export interface CustomEvents {
  /** Main -> renderer: an in-app shortcut was pressed (caught by the window menu, works over web views) */
  'custom:shortcut': ShortcutAction
}

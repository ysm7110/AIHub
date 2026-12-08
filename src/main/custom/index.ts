// [custom] Main-side customization entry: global shortcut, in-app shortcut menu, login item. Owner: customization-dev
import { app, BrowserWindow, globalShortcut, Menu, type MenuItemConstructorOptions } from 'electron'
import type { GlobalShortcutStatus, ShortcutAction } from '../../shared/ipc'
import { jumpNext } from '../activity'
import { startQuickCapture, toggleQuickAsk } from '../quickAsk'
import {
  DEFAULT_CAPTURE_SHORTCUT,
  DEFAULT_JUMP_SHORTCUT,
  DEFAULT_QUICK_SHORTCUT,
  DEFAULT_ZOOM_IN_SHORTCUT,
  DEFAULT_ZOOM_OUT_SHORTCUT,
  DEFAULT_ZOOM_RESET_SHORTCUT,
  settings
} from '../storage/settings'
import { toggleMainWindow } from '../windows/mainWindow'
import { setZoom } from '../windows/monitor'

let mainWin: BrowserWindow | null = null
let status: GlobalShortcutStatus = { accelerator: '', ok: true }
let jumpStatus: GlobalShortcutStatus = { accelerator: '', ok: true }
let quickStatus: GlobalShortcutStatus = { accelerator: '', ok: true }
let captureStatus: GlobalShortcutStatus = { accelerator: '', ok: true }

const MODS = ['control', 'ctrl', 'alt', 'shift', 'super', 'meta', 'commandorcontrol', 'cmdorctrl', 'command', 'cmd', 'option']

/** Loose Electron accelerator check: zero or more modifiers + exactly one key. */
export function isValidAccelerator(acc: string): boolean {
  const parts = acc.split('+').map((p) => p.trim())
  if (parts.some((p) => !p) || parts.length < 2) return false
  const key = parts[parts.length - 1]
  const mods = parts.slice(0, -1)
  if (!mods.every((m) => MODS.includes(m.toLowerCase()))) return false
  return !MODS.includes(key.toLowerCase()) && (key.length === 1 || /^(F\d{1,2}|Space|Tab|Enter|Escape|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Backspace)$/i.test(key))
}

/** Canonical form used to compare accelerators for conflicts. */
export function normalizeAccelerator(acc: string): string {
  const parts = acc.split('+').map((p) => p.trim().toLowerCase())
  const key = parts.pop() ?? ''
  const canon = (m: string): string =>
    m === 'ctrl' || m === 'commandorcontrol' || m === 'cmdorctrl' ? 'control' : m === 'option' ? 'alt' : m === 'cmd' || m === 'command' || m === 'meta' ? 'super' : m
  return [...new Set(parts.map(canon))].sort().concat(key).join('+')
}

/** jumpNext may be missing in an older settings.json */
export const jumpAccelerator = (): string => settings().get('shortcuts').jumpNext || DEFAULT_JUMP_SHORTCUT

/** [quick] 빠른 질문 창 / 화면 캡처 질문 (missing in an older settings.json) */
export const quickAccelerator = (): string => settings().get('shortcuts').quickAsk || DEFAULT_QUICK_SHORTCUT
export const captureAccelerator = (): string => settings().get('shortcuts').quickCapture || DEFAULT_CAPTURE_SHORTCUT
/** [shell] 앱 배율 shortcuts (in-app, work while a web view has focus) */
export const zoomInAccelerator = (): string => settings().get('shortcuts').zoomIn || DEFAULT_ZOOM_IN_SHORTCUT
export const zoomOutAccelerator = (): string => settings().get('shortcuts').zoomOut || DEFAULT_ZOOM_OUT_SHORTCUT
export const zoomResetAccelerator = (): string => settings().get('shortcuts').zoomReset || DEFAULT_ZOOM_RESET_SHORTCUT

/** Duplicate accelerators inside the app (global, broadcast, jumpNext, quick ask, capture, Ctrl+1..9). */
export function findShortcutConflicts(s: {
  toggleWindow: string
  broadcast: string
  jumpNext?: string
  quickAsk?: string
  quickCapture?: string
}): string[] {
  const warnings: string[] = []
  const named: [string, string][] = [
    ['창 호출', normalizeAccelerator(s.toggleWindow)],
    ['한 번에 보내기', normalizeAccelerator(s.broadcast)],
    ['나를 기다리는 곳으로', normalizeAccelerator(s.jumpNext || DEFAULT_JUMP_SHORTCUT)],
    ['빠른 질문 창', normalizeAccelerator(s.quickAsk || DEFAULT_QUICK_SHORTCUT)],
    ['화면 캡처 질문', normalizeAccelerator(s.quickCapture || DEFAULT_CAPTURE_SHORTCUT)]
  ]
  for (let a = 0; a < named.length; a++) {
    for (let b = a + 1; b < named.length; b++) {
      if (named[a][1] === named[b][1]) warnings.push(`${named[a][0]}와(과) ${named[b][0]}에 같은 단축키가 지정되어 있어요.`)
    }
  }
  for (let i = 1; i <= 9; i++) {
    const t = `control+${i}`
    for (const [label, acc] of named) if (acc === t) warnings.push(`${label} 단축키가 탭 이동(Ctrl+${i})과 겹쳐요.`)
  }
  return warnings
}

export function getGlobalShortcutStatus(): GlobalShortcutStatus {
  return status
}

/** [activity] "나를 기다리는 곳으로" global shortcut status */
export function getJumpShortcutStatus(): GlobalShortcutStatus {
  return jumpStatus
}

/** [quick] statuses of the two quick ask shortcuts */
export function getQuickShortcutStatus(): { quickAsk: GlobalShortcutStatus; quickCapture: GlobalShortcutStatus } {
  return { quickAsk: quickStatus, quickCapture: captureStatus }
}

function registerOne(accelerator: string, fn: () => void): GlobalShortcutStatus {
  if (!isValidAccelerator(accelerator)) return { accelerator, ok: false, reason: '올바른 단축키 형식이 아니에요.' }
  try {
    const ok = globalShortcut.register(accelerator, fn)
    return ok ? { accelerator, ok } : { accelerator, ok, reason: '다른 프로그램이 이미 사용 중이에요.' }
  } catch {
    return { accelerator, ok: false, reason: '이 단축키는 등록할 수 없어요.' }
  }
}

function registerGlobal(): void {
  globalShortcut.unregisterAll()
  const toggle = settings().get('shortcuts.toggleWindow')
  status = registerOne(toggle, toggleMainWindow)
  const jump = jumpAccelerator()
  jumpStatus =
    normalizeAccelerator(jump) === normalizeAccelerator(toggle)
      ? { accelerator: jump, ok: false, reason: '창 호출 단축키와 같아요.' }
      : registerOne(jump, jumpNext)
  // [quick] a key already given to an earlier global shortcut is reported instead of silently overridden
  const used = [toggle, jump].map(normalizeAccelerator)
  const reg = (acc: string, fn: () => void): GlobalShortcutStatus => {
    const n = isValidAccelerator(acc) ? normalizeAccelerator(acc) : ''
    if (n && used.includes(n)) return { accelerator: acc, ok: false, reason: '다른 앱 내 전체 단축키와 같아요.' }
    const r = registerOne(acc, fn)
    if (n) used.push(n)
    return r
  }
  quickStatus = reg(quickAccelerator(), toggleQuickAsk)
  captureStatus = reg(captureAccelerator(), startQuickCapture)
}

function send(payload: ShortcutAction): void {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('custom:shortcut', payload)
}

/** Window menu with accelerators: keeps working while a native web view has keyboard focus. Menu bar stays hidden. */
function buildMenu(): void {
  const bcast = settings().get('shortcuts.broadcast')
  const items: MenuItemConstructorOptions[] = [
    ...(isValidAccelerator(bcast)
      ? [{ label: '한 번에 보내기', accelerator: bcast, click: () => send({ action: 'broadcast' }) }]
      : []),
    ...Array.from({ length: 9 }, (_, i) => ({
      label: `탭 ${i + 1}`,
      accelerator: `Control+${i + 1}`,
      click: () => send({ action: 'tab', index: i })
    }))
  ]
  // 앱 배율: the chosen key plus the usual alternatives (Ctrl++ , numpad). Duplicates of the chosen key are skipped.
  const zoomItems: MenuItemConstructorOptions[] = []
  const seen = new Set<string>()
  const addZoom = (label: string, accs: string[], run: () => void): void => {
    for (const acc of accs) {
      if (!isValidAccelerator(acc) && !/^Control\+(Plus|Shift\+Plus|numadd|numsub|num0)$/.test(acc)) continue
      const n = normalizeAccelerator(acc)
      if (seen.has(n)) continue
      seen.add(n)
      zoomItems.push({ label, accelerator: acc, click: run })
    }
  }
  addZoom('화면 크게', [zoomInAccelerator(), 'Control+Plus', 'Control+Shift+Plus', 'Control+numadd'], () => setZoom({ step: 1 }))
  addZoom('화면 작게', [zoomOutAccelerator(), 'Control+numsub'], () => setZoom({ step: -1 }))
  addZoom('화면 배율 100%', [zoomResetAccelerator(), 'Control+num0'], () => setZoom({ reset: true }))
  items.push(...zoomItems)
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '단축키', submenu: items }]))
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.setAutoHideMenuBar(false) // Alt must not reveal the bar
    mainWin.setMenuBarVisibility(false)
  }
}

/** Re-apply everything derived from settings.shortcuts. */
export function applyShortcuts(): void {
  registerGlobal()
  buildMenu()
}

/** Only meaningful for an installed app: a dev run would register electron.exe. */
export function applyLoginItem(): void {
  if (!app.isPackaged) return
  app.setLoginItemSettings({ openAtLogin: settings().get('general.startup') })
}

/** Called once after the main window exists. */
export function initCustom(win: BrowserWindow): void {
  mainWin = win
  win.on('closed', () => {
    if (mainWin === win) mainWin = null
  })
  applyShortcuts()
  applyLoginItem()
}

/** Called on quit: unregister global shortcuts. */
export function disposeCustom(): void {
  globalShortcut.unregisterAll()
}

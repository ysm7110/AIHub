// [shell] Main app window: secure options, size/position restore, close-to-tray.
import { join } from 'node:path'
import { BrowserWindow, app, screen, shell } from 'electron'
import { settings, type WindowBoundsSetting } from '../storage/settings'
import iconPath from '../../../resources/icon.png?asset'

let mainWindow: BrowserWindow | null = null
let quitting = false

export const getMainWindow = (): BrowserWindow | null => mainWindow
export const markQuitting = (): void => {
  quitting = true
}

/**
 * Close button → tray only in the installed app. In dev (dev.bat / npm run dev) the console window is the
 * app's lifeline: hiding to tray there left an invisible electron.exe running after the console was closed.
 */
export const closesToTray = (): boolean => app.isPackaged && settings().get('general.closeToTray')

/** Keep the saved position only if it is still on a connected monitor. */
function restoreBounds(saved: WindowBoundsSetting): Partial<WindowBoundsSetting> {
  const { x, y, width, height } = saved
  if (x === undefined || y === undefined) return { width, height }
  const visible = screen.getAllDisplays().some(({ workArea: a }) =>
    x + 100 > a.x && y + 50 > a.y && x + 100 < a.x + a.width && y + 50 < a.y + a.height
  )
  return visible ? { x, y, width, height } : { width, height }
}

export function createMainWindow(): BrowserWindow {
  const saved = settings().get('window')
  const win = new BrowserWindow({
    ...restoreBounds(saved),
    minWidth: 800,
    minHeight: 500,
    show: false,
    title: 'AI Hub',
    icon: iconPath,
    backgroundColor: '#16171d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/app.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  mainWindow = win

  win.once('ready-to-show', () => {
    if (saved.maximized) win.maximize()
    win.show()
  })

  // Persist size/position (debounced)
  let timer: NodeJS.Timeout | undefined
  const save = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized()) return
      const maximized = win.isMaximized()
      const b = maximized ? win.getNormalBounds() : win.getBounds()
      settings().set('window', { ...b, maximized })
    }, 400)
  }
  win.on('resize', save)
  win.on('move', save)
  win.on('maximize', save)
  win.on('unmaximize', save)

  // Close button hides to tray unless the user really quits (tray menu / app.quit)
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    // 트레이 설정이면 숨기기만. 아니면 일반 종료 경로(app.quit → before-quit 의 작업 중 확인)로 보낸다.
    if (closesToTray()) win.hide()
    else app.quit()
  })
  win.on('closed', () => {
    mainWindow = null
    // Hidden helper windows (usage poller, mini status, toasts) would otherwise keep the app alive:
    // window-all-closed never fires while they exist. The main window really closing = quit.
    app.quit()
  })

  // The app UI never navigates away or opens popups; links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))

  return win
}

export function showMainWindow(): void {
  const win = mainWindow ?? createMainWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.send('shell:shown')
}

export function toggleMainWindow(): void {
  const win = mainWindow
  if (win && win.isVisible() && win.isFocused()) win.hide()
  else showMainWindow()
}

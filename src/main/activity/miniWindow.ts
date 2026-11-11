// [activity] Floating mini status window (always on top, no taskbar button, never steals focus).
// Loads the same renderer with #mini; uses the app preload (window.hub) as a trusted sender.
import { join } from 'node:path'
import { BrowserWindow, screen } from 'electron'
import { trustSender } from '../ipc/handle'
import { readAlerts, setMiniPos } from './alerts'

const WIDTH = 300
const MIN_H = 44
const MAX_H = 420
const MARGIN = 16

let mini: BrowserWindow | null = null
let height = 120
let ready = false
let wantShow = false

function onScreen(x: number, y: number): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) => x + 40 > a.x && y + 20 > a.y && x + 40 < a.x + a.width && y + 20 < a.y + a.height)
}

function defaultPos(h: number): { x: number; y: number } {
  const a = screen.getPrimaryDisplay().workArea
  return { x: a.x + a.width - WIDTH - MARGIN, y: a.y + a.height - h - MARGIN }
}

function create(): BrowserWindow {
  const saved = readAlerts().miniPos
  const pos = saved && onScreen(saved.x, saved.y) ? saved : defaultPos(height)
  const win = new BrowserWindow({
    ...pos,
    width: WIDTH,
    height,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    title: 'AI Hub 상태',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/app.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  win.setAlwaysOnTop(true, 'floating')
  trustSender(win.webContents)

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  // Remember where the user dragged it
  win.on('moved', () => {
    if (!win.isDestroyed()) setMiniPos(win.getBounds())
  })
  win.on('closed', () => {
    if (mini === win) mini = null
    ready = false
  })
  win.webContents.once('did-finish-load', () => {
    ready = true
    if (wantShow) win.showInactive()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(`${devUrl}#mini`)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash: 'mini' })
  return win
}

/** Show (without focusing) or hide. Created lazily on first show. */
export function setMiniVisible(show: boolean): void {
  wantShow = show
  if (!show) {
    if (mini && !mini.isDestroyed() && mini.isVisible()) mini.hide()
    return
  }
  if (!mini || mini.isDestroyed()) mini = create()
  if (ready && !mini.isVisible()) mini.showInactive()
}

/** Renderer reports content height: grow/shrink keeping the bottom edge in place. */
export function resizeMini(h: number): void {
  const next = Math.min(MAX_H, Math.max(MIN_H, Math.round(h)))
  if (next === height && mini) return
  height = next
  if (!mini || mini.isDestroyed()) return
  const b = mini.getBounds()
  const bottom = b.y + b.height
  mini.setBounds({ x: b.x, y: bottom - next, width: WIDTH, height: next })
}

export function sendToMini(channel: string, payload: unknown): void {
  if (mini && !mini.isDestroyed()) mini.webContents.send(channel, payload)
}

export function destroyMini(): void {
  if (mini && !mini.isDestroyed()) mini.destroy()
  mini = null
}

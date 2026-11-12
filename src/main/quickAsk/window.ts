// [quick] The quick ask window: small frameless always-on-top window that takes keyboard focus.
// Loads the same renderer with #quick; app preload (window.hub), trusted sender. Created lazily, then only
// hidden / shown (so the draft text typed in it survives a blur).
import { join } from 'node:path'
import { BrowserWindow, screen } from 'electron'
import type { QuickCapture } from '../../shared/ipc'
import { trustSender } from '../ipc/handle'

const WIDTH = 640
const MIN_H = 90
const MAX_H = 560

let win: BrowserWindow | null = null
let ready = false
let height = 150
let shownAt = 0
let blurLock = 0
let pendingError: string | undefined
let wantShow = false

/** capture waiting to be sent (memory only) */
let capture: { buf: Buffer; info: QuickCapture } | null = null
export const getCapture = (): { buf: Buffer; info: QuickCapture } | null => capture
export function setCapture(c: { buf: Buffer; info: QuickCapture } | null): void {
  capture = c
}

function live(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null
}

function place(w: BrowserWindow): void {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const a = d.workArea
  const x = Math.round(a.x + (a.width - WIDTH) / 2)
  const y = Math.round(a.y + Math.min(a.height * 0.22, Math.max(0, a.height - height - 20)))
  w.setBounds({ x, y, width: WIDTH, height })
}

function present(w: BrowserWindow): void {
  place(w)
  blurLock = 0
  shownAt = Date.now()
  w.show()
  w.focus()
  w.webContents.focus()
  w.webContents.send('quick:shown', { capture: capture?.info ?? null, error: pendingError })
  pendingError = undefined
}

function create(): BrowserWindow {
  const w = new BrowserWindow({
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
    hasShadow: false,
    title: 'AI Hub 빠른 질문',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/app.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  w.setAlwaysOnTop(true, 'floating')
  trustSender(w.webContents)
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())

  // click elsewhere = hide (draft stays). Ignore the focus flicker right after showing and while a dialog is open.
  w.on('blur', () => {
    if (Date.now() - shownAt < 400 || Date.now() < blurLock) return
    hideQuick()
  })
  w.on('closed', () => {
    if (win === w) win = null
    ready = false
  })
  w.webContents.once('did-finish-load', () => {
    ready = true
    if (wantShow) present(w)
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void w.loadURL(`${devUrl}#quick`)
  else void w.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash: 'quick' })
  return w
}

export const isQuickVisible = (): boolean => !!live()?.isVisible()

/** Show centered on the display under the cursor and focus the input. error = shown once as a hint. */
export function showQuick(error?: string): void {
  wantShow = true
  pendingError = error
  let w = live()
  if (!w) w = win = create()
  if (ready) present(w)
}

export function hideQuick(): void {
  wantShow = false
  const w = live()
  if (w && w.isVisible()) w.hide()
}

export function toggleQuickAsk(): void {
  if (isQuickVisible()) hideQuick()
  else showQuick()
}

/** Keep the window open while a native dialog (folder picker) takes the focus. */
export function lockBlur(ms: number): void {
  blurLock = Date.now() + ms
}

export function resizeQuick(h: number): void {
  const next = Math.min(MAX_H, Math.max(MIN_H, Math.round(h)))
  if (next === height) return
  height = next
  const w = live()
  if (!w) return
  const b = w.getBounds()
  w.setBounds({ x: b.x, y: b.y, width: WIDTH, height: next })
}

export function destroyQuick(): void {
  const w = live()
  if (w) w.destroy()
  win = null
  capture = null
}

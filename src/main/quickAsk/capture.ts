// [quick] Screen capture question. Only ever started by the user's shortcut / the 📷 button (never automatic).
// 1) grab the display under the cursor BEFORE any overlay is shown, 2) fullscreen overlay (#capture) shows the frozen
// image and the user drags a rectangle, 3) main crops it (scale-factor aware), 4) the encoded image waits in memory
// (QuickCapture) until it is sent; only then it is written as a staged attachment (see index.ts quick:stage).
import { join } from 'node:path'
import { BrowserWindow, desktopCapturer, screen, type Display, type NativeImage } from 'electron'
import { CC_ATTACH_LIMITS } from '../../shared/ipc'
import { trustSender } from '../ipc/handle'
import { hideQuick, isQuickVisible, setCapture, showQuick } from './window'

interface Session {
  display: Display
  image: NativeImage
  win: BrowserWindow
  /** reopen the quick window when cancelled (started from its 📷 button) */
  reopenOnCancel: boolean
  finished: boolean
}

let session: Session | null = null
let starting = false

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const LIMIT = CC_ATTACH_LIMITS.pasteBytes - 64 * 1024

/** PNG if it fits the paste limit, else JPEG, else shrink step by step. */
function encode(src: NativeImage): { buf: Buffer; img: NativeImage } | null {
  let img = src
  for (let i = 0; i < 8; i++) {
    const png = img.toPNG()
    if (png.length <= LIMIT) return { buf: png, img }
    const jpg = img.toJPEG(85)
    if (jpg.length <= LIMIT) return { buf: jpg, img }
    const { width, height } = img.getSize()
    img = img.resize({ width: Math.max(1, Math.round(width * 0.75)), height: Math.max(1, Math.round(height * 0.75)), quality: 'best' })
  }
  return null
}

function finish(s: Session): void {
  s.finished = true
  if (session === s) session = null
  if (!s.win.isDestroyed()) s.win.destroy()
}

function cancel(s: Session): void {
  if (s.finished) return
  finish(s)
  if (s.reopenOnCancel) showQuick()
}

function createOverlay(d: Display): BrowserWindow {
  const w = new BrowserWindow({
    x: d.bounds.x,
    y: d.bounds.y,
    width: d.bounds.width,
    height: d.bounds.height,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#000000',
    title: 'AI Hub 화면 캡처',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/app.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  w.setAlwaysOnTop(true, 'screen-saver')
  trustSender(w.webContents)
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void w.loadURL(`${devUrl}#capture`)
  else void w.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash: 'capture' })
  return w
}

/** Shortcut / 📷 button entry. */
export async function startCapture(fromQuick = false): Promise<void> {
  if (session || starting) return
  starting = true
  try {
    const wasOpen = isQuickVisible()
    if (wasOpen) {
      hideQuick()
      await sleep(180) // let the window disappear before the screen is grabbed
    }
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const sf = display.scaleFactor || 1
    let image: NativeImage | null = null
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) }
      })
      const all = screen.getAllDisplays()
      const src =
        sources.find((s) => s.display_id === String(display.id)) ??
        (sources.length === 1 ? sources[0] : sources[all.findIndex((x) => x.id === display.id)])
      if (src && !src.thumbnail.isEmpty()) image = src.thumbnail
    } catch {
      image = null
    }
    if (!image) {
      showQuick('화면을 가져오지 못했어요. 잠시 뒤에 다시 시도해 보세요.')
      return
    }
    const win = createOverlay(display)
    const s: Session = { display, image, win, reopenOnCancel: fromQuick || wasOpen, finished: false }
    session = s
    win.webContents.once('did-finish-load', () => {
      if (s.finished || win.isDestroyed()) return
      win.setBounds(display.bounds)
      win.show()
      win.focus()
      win.webContents.focus()
    })
    // alt-tab / another window took the focus: do not leave a frozen screen on top
    win.once('focus', () => win.on('blur', () => setTimeout(() => cancel(s), 150)))
    win.on('closed', () => cancel(s))
  } finally {
    starting = false
  }
}

/** quick:captureInit: the frozen screenshot for the overlay (JPEG data: URL, shown at window size). */
export function captureInit(): { image: string; width: number; height: number } | null {
  if (!session || session.finished) return null
  const { width, height } = session.image.getSize()
  return { image: `data:image/jpeg;base64,${session.image.toJPEG(88).toString('base64')}`, width, height }
}

/** quick:captureDone: rect in window DIP coordinates (window = display.bounds). */
export function captureDone(rect: unknown, whole: unknown): void {
  const s = session
  if (!s || s.finished) return
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN)
  const o = (rect && typeof rect === 'object' ? rect : null) as Record<string, unknown> | null
  const { width: iw, height: ih } = s.image.getSize()
  let crop = { x: 0, y: 0, width: iw, height: ih }
  if (whole !== true) {
    const x = num(o?.x)
    const y = num(o?.y)
    const w = num(o?.width)
    const h = num(o?.height)
    if (![x, y, w, h].every(Number.isFinite) || w < 4 || h < 4) return cancel(s)
    // image pixels per window DIP (from the real thumbnail size, so odd scale factors stay correct)
    const kx = iw / s.display.bounds.width
    const ky = ih / s.display.bounds.height
    const cx = Math.min(iw - 1, Math.max(0, Math.round(x * kx)))
    const cy = Math.min(ih - 1, Math.max(0, Math.round(y * ky)))
    crop = {
      x: cx,
      y: cy,
      width: Math.max(1, Math.min(iw - cx, Math.round(w * kx))),
      height: Math.max(1, Math.min(ih - cy, Math.round(h * ky)))
    }
  }
  const cropped = whole === true ? s.image : s.image.crop(crop)
  finish(s)
  const enc = encode(cropped)
  if (!enc) {
    showQuick('이미지가 너무 커서 붙일 수 없어요. 더 작은 영역을 골라 주세요.')
    return
  }
  const size = enc.img.getSize()
  const thumb = size.width > 360 ? enc.img.resize({ width: 360 }) : enc.img
  setCapture({
    buf: enc.buf,
    info: { preview: thumb.toDataURL(), width: size.width, height: size.height, bytes: enc.buf.length }
  })
  showQuick()
}

export function disposeCapture(): void {
  if (session) finish(session)
  setCapture(null)
}

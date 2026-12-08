// [shell] Keeps the main window on-screen when monitors change, and remembers the app zoom per monitor.
// Pure rules live in fitCore.ts / zoomCore.ts. The zoom itself is applied by the renderer (preload webFrame, so the
// small helper windows that load the same page do not inherit it); main only decides and stores the value.
import { screen, type BrowserWindow, type Display } from 'electron'
import type { ZoomInfo } from '../../shared/ipc'
import { settings } from '../storage/settings'
import { fitInto, overlapArea, pickDisplay, restoreFit, sameRect, type Rect } from './fitCore'
import { snapZoom, stepZoom, ZOOM_DEFAULT, ZOOM_STEPS, zoomKey } from './zoomCore'

export { restoreFit }

/** Current app zoom factor (1 = 100%). Read by the views code to turn CSS px into window px. */
let currentFactor = 1
export const getZoomFactor = (): number => currentFactor

let win: BrowserWindow | null = null

const displayOf = (w: BrowserWindow): Display => screen.getDisplayMatching(w.getBounds())

function info(d: Display, notify: boolean): ZoomInfo {
  const pct = zoomFor(d)
  currentFactor = pct / 100
  return {
    pct,
    factor: pct / 100,
    steps: [...ZOOM_STEPS],
    monitorLabel: `${d.workArea.width}x${d.workArea.height} · ${Math.round(d.scaleFactor * 100)}%`,
    notify
  }
}

const keyOf = (d: Display): string => zoomKey(d.workArea, d.scaleFactor, d.label ?? '')

function zoomFor(d: Display): number {
  const map = settings().get('display')?.zoomByMonitor ?? {}
  return snapZoom(map[keyOf(d)] ?? ZOOM_DEFAULT)
}

function push(notify: boolean): ZoomInfo | null {
  if (!win || win.isDestroyed()) return null
  const i = info(displayOf(win), notify)
  win.webContents.send('shell:zoom', i)
  return i
}

export function getZoomInfo(): ZoomInfo {
  if (!win || win.isDestroyed()) return { pct: ZOOM_DEFAULT, factor: 1, steps: [...ZOOM_STEPS], monitorLabel: '', notify: false }
  return info(displayOf(win), false)
}

/** Set (pct) or step (+1 / -1) the zoom of the monitor the window is on. */
export function setZoom(change: { pct: number } | { step: 1 | -1 } | { reset: true }): ZoomInfo {
  if (!win || win.isDestroyed()) return getZoomInfo()
  const d = displayOf(win)
  const cur = zoomFor(d)
  const next = 'pct' in change ? snapZoom(change.pct) : 'step' in change ? stepZoom(cur, change.step) : ZOOM_DEFAULT
  const prev = settings().get('display')?.zoomByMonitor ?? {}
  const map = { ...prev }
  if (next === ZOOM_DEFAULT) delete map[keyOf(d)] // default needs no entry
  else map[keyOf(d)] = next
  settings().set('display', { zoomByMonitor: map })
  return push(true) ?? getZoomInfo()
}

/** Shrink / move the window if it no longer fits the display it is on. Maximized / full-screen windows are left alone. */
function refit(monitorChanged: boolean): void {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized() || !win.isVisible()) return
  const b = win.getBounds()
  const displays = screen.getAllDisplays()
  const d = pickDisplay(b, displays)
  const a = d.workArea
  // On a move / resize, only act when the window is bigger than its monitor or its title bar is unreachable; a
  // window the user placed partly off-screen on purpose is left alone. After a monitor was added / removed /
  // changed, the window is brought fully onto its monitor (its old spot may now hang off the edge).
  // 3px slack: at 150% scaling Windows rounds the size up by a pixel, which must not retrigger the fit
  const tooBig = b.width > a.width + 3 || b.height > a.height + 3
  const titleBar: Rect = { x: b.x, y: b.y, width: b.width, height: 40 }
  const lost = !displays.some((x) => overlapArea(titleBar, x.workArea) >= 100 * 30)
  const sticksOut = b.x < a.x - 3 || b.y < a.y - 3 || b.x + b.width > a.x + a.width + 3 || b.y + b.height > a.y + a.height + 3
  if (!tooBig && !lost && !(monitorChanged && sticksOut)) return
  const next: Rect = fitInto(b, a)
  if (!sameRect(b, next)) win.setBounds(next)
}

export function initMonitorWatch(w: BrowserWindow): void {
  win = w
  let timer: NodeJS.Timeout | undefined
  let lastKey = ''
  let monitorChanged = false
  const settle = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!win || win.isDestroyed()) return
      refit(monitorChanged)
      monitorChanged = false
      const k = keyOf(displayOf(win))
      if (k !== lastKey) {
        lastKey = k
        push(true)
      }
    }, 350)
  }
  // 'move' keeps firing during a drag; settle() runs once the window stops
  w.on('move', settle)
  w.on('resize', settle)
  w.on('maximize', settle)
  w.on('unmaximize', settle)
  w.on('restore', settle)
  w.on('show', settle)
  const onMetrics = (): void => {
    // resolution / scale / plug changes: re-measure everything
    lastKey = ''
    monitorChanged = true
    settle()
  }
  screen.on('display-metrics-changed', onMetrics)
  screen.on('display-removed', onMetrics)
  screen.on('display-added', onMetrics)
  w.on('closed', () => {
    screen.removeListener('display-metrics-changed', onMetrics)
    screen.removeListener('display-removed', onMetrics)
    screen.removeListener('display-added', onMetrics)
    clearTimeout(timer)
    if (win === w) win = null
  })
  // The renderer asks for the value itself on load (shell:zoomGet); this only primes the factor for the first layout
  lastKey = keyOf(displayOf(w))
  currentFactor = zoomFor(displayOf(w)) / 100
}

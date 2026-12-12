// [webview] WebContentsView manager. Owner: webview-integrator
// One WebContentsView per service (created on demand), persist:<id> session, secure webPreferences.
import { join } from 'node:path'
import { BrowserWindow, WebContentsView, session, shell, type Session, type WebContents } from 'electron'
import type { ViewBounds, ViewLayoutPayload } from '../../shared/ipc'
import { hubEvents } from '../events'
import { canInject, getService, getWebService, inNoInjectZone } from '../services'
import { hostAllowed, urlAllowed } from '../services/hosts'
import { applyCustomOnLoad, disposeCustomFor } from '../inject/custom'
import { installDetector, startDetectorPolling, stopDetectorPolling } from '../inject/detect'
import { allViews, deleteView, getView, setView } from './registry'

let host: BrowserWindow | null = null
const configuredSessions = new Set<string>()
const lastBounds = new Map<string, ViewBounds>()
const shown = new Set<string>()

/** Called once by the shell after the main window is created. */
export function initViews(win: BrowserWindow): void {
  host = win
  startDetectorPolling()
  // A service removed from the registry loses its view
  hubEvents.on('services:changed', () => {
    for (const [id] of allViews()) if (!getWebService(id)) destroyView(id)
    for (const [id, v] of allViews()) void installDetector(id, v.webContents)
  })
}

/** Standard Chrome UA: drop "Electron/x" and the app-name token. */
function chromeUserAgent(): string {
  const keep = /^(Mozilla|AppleWebKit|Chrome|Safari|Gecko|Version|Mobile)\//
  return session
    .defaultSession.getUserAgent()
    .replace(/\b[\w.-]+\/[\d.]+/g, (tok) => (keep.test(tok) ? tok : ''))
    .replace(/\s{2,}/g, ' ')
    .replace(/\(KHTML, like Gecko\)\s+Chrome/, '(KHTML, like Gecko) Chrome')
    .trim()
}

function openExternal(url: string): void {
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') void shell.openExternal(url)
  } catch {
    /* ignore malformed urls */
  }
}

/** Permission handlers read the registry on every call (no hardcoding). */
function configureSession(id: string, ses: Session): void {
  if (configuredSessions.has(id)) return
  configuredSessions.add(id)
  ses.setUserAgent(chromeUserAgent())
  const allowed = (permission: string, originUrl: string): boolean => {
    const def = getService(id)
    if (!def) return false
    if (!urlAllowed(originUrl, def.allowedHosts)) return false
    return !!def.permissions?.includes(permission)
  }
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(allowed(permission, details.requestingUrl || wc.getURL()))
  })
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowed(permission, requestingOrigin))
}

/** Block navigation leaving the service's allowed hosts; send it to the default browser instead. */
function guardNavigation(id: string, wc: WebContents): void {
  const check = (e: { preventDefault: () => void }, url: string): void => {
    if (url.startsWith('about:blank')) return
    if (urlAllowed(url, getService(id)?.allowedHosts)) return
    e.preventDefault()
    console.warn(`[views] ${id} left allowedHosts → opened externally: ${safeHost(url)}`)
    openExternal(url)
  }
  wc.on('will-navigate', (e) => check(e, e.url))
  wc.on('will-redirect', (e) => check(e, e.url))
}

/** Host only (no path/query) so tokens in login URLs never reach the log. */
function safeHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return '(invalid url)'
  }
}

function sameFamily(a: string, b: string): boolean {
  const base = (h: string): string => h.split('.').slice(-2).join('.')
  return base(a) === base(b)
}

function wireWindowOpen(id: string, wc: WebContents): void {
  wc.setWindowOpenHandler((details) => {
    const def = getService(id)
    let u: URL
    try {
      u = new URL(details.url)
    } catch {
      return { action: 'deny' }
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { action: 'deny' }
    if (!hostAllowed(u.hostname, def?.allowedHosts)) {
      openExternal(details.url)
      return { action: 'deny' }
    }
    let ownHost = ''
    try {
      ownHost = new URL(def?.url ?? '').hostname
    } catch {
      /* no own host */
    }
    const isPopup = !!details.features && details.features.length > 0
    // Plain target=_blank link inside the same site: stay in this view
    if (!isPopup && ownHost && sameFamily(ownHost, u.hostname) && u.hostname === ownHost) {
      void wc.loadURL(details.url).catch(() => {})
      return { action: 'deny' }
    }
    // Login / OAuth popup: child window shares the opener's session (cookies stay in the partition)
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent: host ?? undefined,
        width: 520,
        height: 720,
        autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
      }
    }
  })
  wc.on('did-create-window', (child) => {
    const cwc = child.webContents
    const check = (e: { preventDefault: () => void }, url: string): void => {
      if (url.startsWith('about:blank') || urlAllowed(url, getService(id)?.allowedHosts)) return
      e.preventDefault()
      // Shows which host to add to allowedHosts when a login flow breaks
      console.warn(`[views] ${id} login popup left allowedHosts → opened externally: ${safeHost(url)}`)
      openExternal(url)
    }
    cwc.on('will-navigate', (e) => check(e, e.url))
    cwc.on('will-redirect', (e) => check(e, e.url))
    cwc.setWindowOpenHandler((d) => {
      openExternal(d.url)
      return { action: 'deny' }
    })
  })
}

/** Create (or reuse) the view for a service. */
export function createView(serviceId: string): WebContentsView | null {
  const existing = getView(serviceId)
  if (existing && !existing.webContents.isDestroyed()) return existing
  // In-app tabs (kind 'claude-code' / 'codex') and openMode 'external' services never get a WebContentsView
  const def = getWebService(serviceId)
  if (!def || !host || host.isDestroyed()) return null

  const ses = session.fromPartition(`persist:${serviceId}`)
  configureSession(serviceId, ses)
  const inject = canInject(serviceId)

  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // noInject services get no preload at all (the page sees no hubSite bridge). Decided when the view is made:
      // a changed flag applies the next time the view is created (app restart).
      ...(inject ? { preload: join(import.meta.dirname, '../preload/site.cjs') } : {})
    }
  })
  const wc = view.webContents
  wc.setUserAgent(chromeUserAgent())
  setView(serviceId, view)
  view.setVisible(false)
  host.contentView.addChildView(view)

  guardNavigation(serviceId, wc)
  wireWindowOpen(serviceId, wc)

  // true while the current document may hold code the app put in (detector / custom JS)
  let touched = false
  const onLoad = (): void => {
    if (!canInject(serviceId, wc.getURL())) return
    touched = true
    void applyCustomOnLoad(serviceId, wc)
    void installDetector(serviceId, wc)
  }
  wc.on('did-navigate', () => {
    touched = false // new document: nothing of ours is in it yet
    disposeCustomFor(serviceId) // forget CSS key / JS stamp
  })
  wc.on('did-finish-load', onLoad)
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (!isMainFrame) return
    // Another tab walked into a noInject service's pages without a page load (e.g. the Claude tab going to /duet):
    // the detector from the earlier page is still in this document. Load the address afresh so the page is clean.
    if (touched && inNoInjectZone(url)) {
      void wc.loadURL(url).catch(() => {})
      return
    }
    onLoad()
  })
  // F12 / Ctrl+Shift+I opens devtools for this view (to find selectors)
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      e.preventDefault()
      openDevTools(serviceId)
    }
  })

  void wc.loadURL(def.url).catch(() => {})

  const b = lastBounds.get(serviceId)
  if (b) view.setBounds(roundBounds(b))
  return view
}

const roundBounds = (b: ViewBounds): Electron.Rectangle => ({
  x: Math.round(b.x),
  y: Math.round(b.y),
  width: Math.max(0, Math.round(b.width)),
  height: Math.max(0, Math.round(b.height))
})

export function setBounds(serviceId: string, bounds: ViewBounds): void {
  lastBounds.set(serviceId, bounds)
  getView(serviceId)?.setBounds(roundBounds(bounds))
}

export function destroyView(serviceId: string): void {
  const view = getView(serviceId)
  deleteView(serviceId)
  lastBounds.delete(serviceId)
  shown.delete(serviceId)
  disposeCustomFor(serviceId)
  if (!view) return
  try {
    host?.contentView.removeChildView(view)
  } catch {
    /* already removed */
  }
  if (!view.webContents.isDestroyed()) view.webContents.close()
}

function setShown(serviceId: string, visible: boolean): void {
  const view = getView(serviceId)
  if (!view) return
  view.setVisible(visible)
  if (visible) shown.add(serviceId)
  else shown.delete(serviceId)
}

/**
 * Shell entry point: show the listed services at their bounds, hide every other view.
 * When payload.visible is false (splitter drag), hide all views.
 */
export function applyLayout(payload: ViewLayoutPayload): void {
  if (!host || host.isDestroyed()) return
  if (!payload.visible) {
    for (const [id] of allViews()) setShown(id, false)
    return
  }
  const wanted = new Set<string>()
  for (const item of payload.items) {
    if (!createView(item.serviceId)) continue
    wanted.add(item.serviceId)
    setBounds(item.serviceId, item.bounds)
    setShown(item.serviceId, true)
  }
  for (const [id] of allViews()) if (!wanted.has(id)) setShown(id, false)
}

export function openDevTools(serviceId: string): void {
  const wc = getView(serviceId)?.webContents
  if (wc && !wc.isDestroyed()) wc.openDevTools({ mode: 'detach' })
}

/** Called on app quit. */
export function destroyAllViews(): void {
  stopDetectorPolling()
  for (const [id] of allViews()) destroyView(id)
  host = null
}

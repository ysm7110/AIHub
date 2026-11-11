// [usage] Reads an official usage page in a hidden window (same partition as the service tab). Read-only.
import { BrowserWindow, app, session } from 'electron'
import { hasUsage, looksLoggedOut, parseUsageText, type ParsedUsage } from './parse'

export type PollResult =
  | { ok: true; data: ParsedUsage }
  | { ok: false; loggedOut: boolean; error: string }

/** Standard Chrome UA: drop Electron/x and app-name tokens (same rule as the webview area). */
export function chromeUserAgent(partition: string): string {
  const ua = session.fromPartition(partition).getUserAgent()
  const keep = /^(Mozilla|AppleWebKit|Chrome|Safari|Gecko)\//
  const appTok = app.getName().toLowerCase().replace(/\s+/g, '-') + '/'
  return ua
    .split(' ')
    .filter((tok) => keep.test(tok) || !/^[^\s/()]+\/[\w.-]+$/.test(tok))
    .filter((tok) => !tok.toLowerCase().startsWith(appTok))
    .join(' ')
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let win: BrowserWindow | null = null
let winPartition = ''

function ensureWindow(partition: string): BrowserWindow {
  if (win && !win.isDestroyed() && winPartition === partition) return win
  if (win && !win.isDestroyed()) win.destroy()
  winPartition = partition
  win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    skipTaskbar: true,
    webPreferences: {
      partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.webContents.setUserAgent(chromeUserAgent(partition))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('closed', () => {
    win = null
  })
  return win
}

async function readOnce(w: BrowserWindow, url: string): Promise<PollResult> {
  try {
    await w.loadURL(url)
  } catch (e) {
    // ERR_ABORTED from redirects is common; keep going if a page exists
    if (!w.webContents.getURL()) return { ok: false, loggedOut: false, error: String(e) }
  }
  for (let i = 0; i < 20; i++) {
    await sleep(1000)
    if (w.isDestroyed()) return { ok: false, loggedOut: false, error: 'window closed' }
    let text = ''
    try {
      text = (await w.webContents.executeJavaScript('document.body ? document.body.innerText : ""')) as string
    } catch {
      continue
    }
    const parsed = parseUsageText(text)
    if (hasUsage(parsed)) return { ok: true, data: parsed }
    if (i >= 4 && looksLoggedOut(text, w.webContents.getURL())) {
      return { ok: false, loggedOut: true, error: 'login required' }
    }
  }
  return { ok: false, loggedOut: false, error: 'usage text not found' }
}

/** Load usage url; on failure retry once via the site root, then in-app navigation. */
export async function pollUsagePage(partition: string, url: string): Promise<PollResult> {
  const w = ensureWindow(partition)
  const first = await readOnce(w, url)
  if (first.ok || first.loggedOut) return first
  try {
    await w.loadURL(new URL(url).origin + '/').catch(() => undefined)
    await sleep(2500)
    if (w.isDestroyed()) return first
    await w.webContents.executeJavaScript(`location.assign(${JSON.stringify(url)})`).catch(() => undefined)
    await sleep(3000)
  } catch {
    /* fall through to a final read */
  }
  if (w.isDestroyed()) return first
  // page is already navigating to url; read without reloading
  for (let i = 0; i < 15; i++) {
    let text = ''
    try {
      text = (await w.webContents.executeJavaScript('document.body ? document.body.innerText : ""')) as string
    } catch {
      /* page still loading */
    }
    const parsed = parseUsageText(text)
    if (hasUsage(parsed)) return { ok: true, data: parsed }
    if (looksLoggedOut(text, w.webContents.getURL())) return { ok: false, loggedOut: true, error: 'login required' }
    await sleep(1000)
  }
  return { ok: false, loggedOut: false, error: 'usage text not found after retry' }
}

export function disposePoller(): void {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}

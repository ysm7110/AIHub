// [webview] Preload for external AI sites. Owner: webview-integrator
// Exposes exactly ONE API: hubSite.report(type, payload). Keep it minimal (electron-secure-webview skill).
// Main side (stage 2): ipcMain.on('site:report') must verify event.sender is a registered service view.
import { contextBridge, ipcRenderer } from 'electron'

const ALLOWED = new Set(['message-sent', 'limit-hit', 'inject-error'])

contextBridge.exposeInMainWorld('hubSite', {
  report(type: string, payload?: unknown): void {
    if (!ALLOWED.has(type)) return
    let safe: unknown = null
    try {
      safe = JSON.parse(JSON.stringify(payload ?? null))
    } catch {
      return
    }
    ipcRenderer.send('site:report', { type, payload: safe })
  }
})

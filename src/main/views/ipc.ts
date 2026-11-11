// [webview] views:* / site:report handlers (except views:setLayout, wired by shell). Owner: webview-integrator
import { ipcMain, shell } from 'electron'
import { ViewsChannels } from '../../shared/ipc'
import { broadcast, sendToService } from '../inject/broadcast'
import { emitSiteEvent } from '../inject/detect'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getService } from '../services'
import { serviceIdOf } from './registry'

const MAX_TEXT = 100_000

export function registerWebviewIpc(): void {
  handle(ViewsChannels.broadcast, async ({ text, targets }) => {
    if (typeof text !== 'string' || !text.trim() || !Array.isArray(targets)) return []
    return broadcast(text.slice(0, MAX_TEXT), targets.filter((t) => typeof t === 'string'))
  })

  handle(ViewsChannels.openExternal, async ({ serviceId }) => {
    const def = typeof serviceId === 'string' ? getService(serviceId) : undefined
    if (!def || def.kind === 'claude-code' || def.kind === 'codex') return { ok: false, reason: 'unknown-service' }
    try {
      const u = new URL(def.url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'bad-url' }
      await shell.openExternal(u.toString())
      return { ok: true }
    } catch {
      return { ok: false, reason: 'bad-url' }
    }
  })

  handle(ViewsChannels.insertText, async ({ serviceId, text }) => {
    if (typeof text !== 'string') return { ok: false, reason: 'bad-request' }
    return sendToService(serviceId, text.slice(0, MAX_TEXT), false)
  })

  // hubSite.report from a service page: only registered service views are accepted
  ipcMain.on('site:report', (event, msg: { type?: string; payload?: unknown }) => {
    const serviceId = serviceIdOf(event.sender)
    if (!serviceId || !msg) return
    const p = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as { text?: unknown; message?: unknown }
    const text = typeof p.text === 'string' ? p.text.slice(0, 20000) : ''
    switch (msg.type) {
      case 'message-sent':
        emitSiteEvent(serviceId, 'message-sent', text, Date.now())
        break
      case 'limit-hit':
        emitSiteEvent(serviceId, 'limit-hit', text, Date.now())
        break
      case 'inject-error':
        hubEvents.emit('site:inject-error', {
          serviceId,
          message: typeof p.message === 'string' ? p.message.slice(0, 300) : 'inject error',
          at: Date.now()
        })
        break
    }
  })
}

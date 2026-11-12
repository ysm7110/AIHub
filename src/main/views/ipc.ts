// [webview] views:* / site:report handlers (except views:setLayout, wired by shell). Owner: webview-integrator
import { ipcMain, shell } from 'electron'
import { isCliKind, ViewsChannels } from '../../shared/ipc'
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
    if (!def || isCliKind(def.kind)) return { ok: false, reason: 'unknown-service' }
    try {
      const u = new URL(def.url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'bad-url' }
      await shell.openExternal(u.toString())
      return { ok: true }
    } catch {
      return { ok: false, reason: 'bad-url' }
    }
  })

  // A link clicked in a chat message. The text comes from an AI answer, so it is checked here again:
  // web / mail links only, no embedded credentials, no control characters. Never file:, javascript:, custom schemes.
  handle(ViewsChannels.openLink, async ({ url }) => {
    if (typeof url !== 'string' || url.length > 2048 || /[\u0000-\u001f\u007f]/.test(url)) return { ok: false, reason: 'bad-url' }
    try {
      const u = new URL(url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return { ok: false, reason: 'bad-scheme' }
      if (u.username || u.password) return { ok: false, reason: 'bad-url' }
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

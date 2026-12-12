// [webview] Message detection. An injected script (isolated world 1002) queues events;
// main polls it (hubSite is MAIN-world only, so the isolated script cannot call it).
import type { WebContents } from 'electron'
import { hubEvents } from '../events'
import { canInject, getService } from '../services'
import { clearInjectError } from '../usage'
import { allViews, getWebContents } from '../views/registry'
import detectScript from './scripts/detect.js?raw'

/** Isolated world shared by the detector and broadcast scripts. */
export const HUB_WORLD = 1002

const POLL_MS = 2000
let timer: NodeJS.Timeout | null = null

/** Run a raw "(cfg) => ..." script file with a JSON config in the hub world. */
export function runScript<T>(wc: WebContents, raw: string, cfg: unknown): Promise<T> {
  const code = `(${raw}\n)(${JSON.stringify(cfg)})`
  return wc.executeJavaScriptInIsolatedWorld(HUB_WORLD, [{ code }]) as Promise<T>
}

/** Detector config = the service selectors. */
export function selectorsOf(serviceId: string): Record<string, string[]> {
  const s = getService(serviceId)?.selectors ?? {}
  return {
    input: s.input ?? [],
    send: s.send ?? [],
    userMessage: s.userMessage ?? [],
    assistantMessage: s.assistantMessage ?? [],
    streaming: s.streaming ?? [],
    stop: s.stop ?? [],
    limitText: s.limitText ?? []
  }
}

/** Install (idempotent) or refresh the detector in a view. Called on every page load. */
export async function installDetector(serviceId: string, wc: WebContents): Promise<void> {
  if (wc.isDestroyed() || !canInject(serviceId, wc.getURL())) return
  try {
    const how = await runScript<string>(wc, detectScript, selectorsOf(serviceId))
    clearInjectError(serviceId, 'detect')
    // a freshly loaded page knows nothing about an answer the old page was waiting for: no "working" left behind
    if (how === 'installed') hubEvents.emit('site:idle', { serviceId, at: Date.now() })
  } catch (e) {
    hubEvents.emit('site:inject-error', {
      serviceId,
      message: `메시지 감지 설치 실패: ${(e as Error).message}`,
      at: Date.now(),
      source: 'detect'
    })
  }
}

interface QueuedEvent {
  type: 'message-sent' | 'response' | 'limit-hit' | 'idle'
  text?: string
  at?: number
}

async function drain(serviceId: string, wc: WebContents): Promise<void> {
  if (wc.isDestroyed() || wc.isLoading() || !canInject(serviceId, wc.getURL())) return
  let events: QueuedEvent[] | null = null
  try {
    events = (await wc.executeJavaScriptInIsolatedWorld(HUB_WORLD, [
      { code: 'window.__hubDetect ? window.__hubDetect.drain() : null' }
    ])) as QueuedEvent[] | null
  } catch {
    return
  }
  for (const ev of events ?? []) emitSiteEvent(serviceId, ev.type, ev.text ?? '', ev.at ?? Date.now())
}

export function emitSiteEvent(serviceId: string, type: string, text: string, at: number): void {
  if (type === 'message-sent') hubEvents.emit('site:message-sent', { serviceId, text: text || undefined, at })
  else if (type === 'response') hubEvents.emit('site:response', { serviceId, text, at })
  else if (type === 'limit-hit') hubEvents.emit('site:limit-hit', { serviceId, text, at })
  else if (type === 'idle') hubEvents.emit('site:idle', { serviceId, at })
}

export function startDetectorPolling(): void {
  if (timer) return
  timer = setInterval(() => {
    for (const [id] of allViews()) {
      const wc = getWebContents(id)
      if (wc) void drain(id, wc)
    }
  }, POLL_MS)
}

export function stopDetectorPolling(): void {
  if (timer) clearInterval(timer)
  timer = null
}

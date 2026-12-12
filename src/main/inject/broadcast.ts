// [webview] Broadcast / insert text into service inputs (broadcast-injection skill).
import type { BroadcastResult } from '../../shared/ipc'
import { hubEvents } from '../events'
import { canInject, getWebService } from '../services'
import { createView } from '../views'
import { getWebContents } from '../views/registry'
import broadcastScript from './scripts/broadcast.js?raw'
import { runScript, selectorsOf } from './detect'

const LOAD_TIMEOUT_MS = 15000

async function waitLoaded(id: string): Promise<boolean> {
  if (!createView(id)) return false
  const t0 = Date.now()
  while (Date.now() - t0 < LOAD_TIMEOUT_MS) {
    const wc = getWebContents(id)
    if (!wc) return false
    if (!wc.isLoading() && wc.getURL()) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

const REASON_TEXT: Record<string, string> = {
  'input-not-found': '입력창 못 찾음 → 로그인 상태/선택자 확인 필요',
  'insert-failed': '입력창에 글 넣기 실패 → 선택자 확인 필요',
  'send-not-confirmed': '전송 확인 안 됨 → 전송 버튼 선택자 확인 필요'
}

/** Insert text into one service; send=true also submits it. */
export async function sendToService(
  id: string,
  text: string,
  send: boolean
): Promise<{ ok: boolean; reason?: string }> {
  if (!getWebService(id)) return { ok: false, reason: 'unknown-service' }
  if (!canInject(id)) return { ok: false, reason: 'no-inject-service' }
  if (!(await waitLoaded(id))) return { ok: false, reason: 'view-not-loaded' }
  const wc = getWebContents(id)
  if (!wc) return { ok: false, reason: 'view-not-loaded' }
  // asked again after the wait, with the page now shown (a noInject service's page in another tab is refused too)
  if (!canInject(id, wc.getURL())) return { ok: false, reason: 'no-inject-service' }
  try {
    const res = await runScript<{ ok: boolean; reason?: string }>(wc, broadcastScript, {
      text,
      send,
      replace: send,
      selectors: selectorsOf(id)
    })
    if (res.ok && send) hubEvents.emit('site:message-sent', { serviceId: id, text, at: Date.now() })
    if (!res.ok && res.reason && REASON_TEXT[res.reason]) {
      hubEvents.emit('site:inject-error', { serviceId: id, message: REASON_TEXT[res.reason], at: Date.now() })
    }
    return res
  } catch (e) {
    const message = (e as Error).message
    hubEvents.emit('site:inject-error', { serviceId: id, message: `주입 오류: ${message}`, at: Date.now() })
    return { ok: false, reason: `script-error: ${message}` }
  }
}

/** One user action -> same text to every target in parallel. */
export async function broadcast(text: string, targets: string[]): Promise<BroadcastResult[]> {
  const ids = [...new Set(targets)]
  return Promise.all(ids.map(async (id) => ({ id, ...(await sendToService(id, text, true)) })))
}

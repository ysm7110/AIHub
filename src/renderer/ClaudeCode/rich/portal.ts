// [cc] One container for Streamdown's full-screen overlays (diagram / table "크게 보기").
// While it has a child, the shell hides the native web views (useOverlay) so the overlay is not covered.
import { createElement, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { useOverlay } from '../../layout/overlay'

let host: HTMLDivElement | null = null
let open = false
const subs = new Set<() => void>()

const subscribe = (l: () => void): (() => void) => {
  subs.add(l)
  return () => subs.delete(l)
}

function OverlayGuard(): null {
  useOverlay(useSyncExternalStore(subscribe, () => open))
  return null
}

/** Portal target passed to every <Streamdown portal={...}> (created on first use). */
export function richPortal(): HTMLElement {
  if (host) return host
  const el = document.createElement('div')
  el.className = 'cc-rich-portal'
  document.body.appendChild(el)
  new MutationObserver(() => {
    const now = el.childElementCount > 0
    if (now === open) return
    open = now
    subs.forEach((l) => l())
  }).observe(el, { childList: true })
  // a tiny separate React root: one useOverlay() for all messages instead of one per message
  createRoot(document.createElement('div')).render(createElement(OverlayGuard))
  host = el
  return el
}

// [webview] Live view table shared by views / inject modules (avoids import cycles).
import type { WebContents, WebContentsView } from 'electron'

const views = new Map<string, WebContentsView>()

export function setView(id: string, view: WebContentsView): void {
  views.set(id, view)
}

export function deleteView(id: string): void {
  views.delete(id)
}

export function getView(id: string): WebContentsView | undefined {
  return views.get(id)
}

export function allViews(): [string, WebContentsView][] {
  return [...views.entries()]
}

/** Live webContents of a service view, or null if not created / destroyed. */
export function getWebContents(id: string): WebContents | null {
  const wc = views.get(id)?.webContents
  return wc && !wc.isDestroyed() ? wc : null
}

/** Reverse lookup used to verify IPC senders. */
export function serviceIdOf(wc: WebContents): string | null {
  for (const [id, v] of views) if (v.webContents === wc) return id
  return null
}

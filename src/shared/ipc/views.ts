// [webview] Web view placement channels. Owner: webview-integrator
// Stage 1 (shell) defines only the layout contract; stage 2 adds broadcast, inject, etc.

/** Rectangle in window content coordinates (DIP = CSS px at zoom 1). */
export interface ViewBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewLayoutItem {
  serviceId: string
  bounds: ViewBounds
}

export interface ViewLayoutPayload {
  /** false while a splitter is being dragged: views must hide so the renderer gets mouse events */
  visible: boolean
  items: ViewLayoutItem[]
}

export const ViewsChannels = {
  setLayout: 'views:setLayout',
  insertText: 'views:insertText',
  broadcast: 'views:broadcast',
  openExternal: 'views:openExternal',
  openLink: 'views:openLink'
} as const

/** Per-service outcome of a broadcast. reason: input-not-found | insert-failed | send-not-confirmed | view-not-loaded | ... */
export interface BroadcastResult {
  id: string
  ok: boolean
  reason?: string
}

export interface ViewsInvoke {
  'views:setLayout': { req: ViewLayoutPayload; res: void }
  /** Put text into a service's input box without sending (prompt library). Implemented by webview. */
  'views:insertText': { req: { serviceId: string; text: string }; res: { ok: boolean; reason?: string } }
  /** Type the same text into every target's input and send (one user action = one send). */
  /** Open a registry service's url in the default browser (http/https only). */
  'views:openExternal': { req: { serviceId: string }; res: { ok: boolean; reason?: string } }
  /** Open a link the user clicked in a chat message in the default browser / mail app (http, https, mailto only). */
  'views:openLink': { req: { url: string }; res: { ok: boolean; reason?: string } }
  'views:broadcast': { req: { text: string; targets: string[] }; res: BroadcastResult[] }
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ViewsEvents {}

// [shell] Preload for the app UI (React). Exposes window.hub with a typed, area-restricted IPC bridge.
// Never loaded into external sites (they get site.ts).
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import {
  IPC_AREA_PATTERN,
  type EventChannel,
  type EventMap,
  type InvokeChannel,
  type InvokeReq,
  type InvokeRes
} from '../shared/ipc'

const api = {
  invoke<K extends InvokeChannel>(channel: K, req?: InvokeReq<K>): Promise<InvokeRes<K>> {
    if (!IPC_AREA_PATTERN.test(channel)) return Promise.reject(new Error(`blocked channel ${channel}`))
    return ipcRenderer.invoke(channel, req)
  },
  /** Subscribe to a main -> renderer event. Returns an unsubscribe function. */
  on<K extends EventChannel>(channel: K, cb: (payload: EventMap[K]) => void): () => void {
    if (!IPC_AREA_PATTERN.test(channel)) throw new Error(`blocked channel ${channel}`)
    const listener = (_e: Electron.IpcRendererEvent, payload: EventMap[K]): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
  /** [shell] 앱 배율: zoom of this page only (not shared with other windows that load the same page). Clamped 0.5-2. */
  setZoomFactor(factor: number): void {
    if (typeof factor === 'number' && Number.isFinite(factor)) webFrame.setZoomFactor(Math.min(2, Math.max(0.5, factor)))
  },
  /** [cc] Local path of a dropped/pasted File ('' = not a local file, e.g. clipboard image bytes).
   *  Only the path string crosses over; main re-checks it (no fs in the renderer). */
  pathForFile(file: File): string {
    try {
      return file instanceof File ? webUtils.getPathForFile(file) : ''
    } catch {
      return ''
    }
  }
}

export type HubApi = typeof api

contextBridge.exposeInMainWorld('hub', api)

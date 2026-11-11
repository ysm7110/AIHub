// [shell] Preload for the app UI (React). Exposes window.hub with a typed, area-restricted IPC bridge.
// Never loaded into external sites (they get site.ts).
import { contextBridge, ipcRenderer } from 'electron'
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
  }
}

export type HubApi = typeof api

contextBridge.exposeInMainWorld('hub', api)

// [shell] Typed ipcMain.handle helper. Only the app UI window's webContents may call these.
import { ipcMain, type WebContents } from 'electron'
import type { InvokeChannel, InvokeReq, InvokeRes } from '../../shared/ipc'

const trusted = new Set<number>()

/** Register a webContents (the app UI, never an external site) as allowed to invoke. */
export function trustSender(wc: WebContents): void {
  trusted.add(wc.id)
  wc.once('destroyed', () => trusted.delete(wc.id))
}

export function handle<K extends InvokeChannel>(
  channel: K,
  fn: (req: InvokeReq<K>) => InvokeRes<K> | Promise<InvokeRes<K>>
): void {
  ipcMain.handle(channel, (event, req: InvokeReq<K>) => {
    if (!trusted.has(event.sender.id)) {
      throw new Error(`IPC ${channel} rejected: untrusted sender`)
    }
    return fn(req)
  })
}

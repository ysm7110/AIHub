// [cc/ext] Blender joins the gate (./index.ts addExtProgram), and the cc:blender* IPC: is it ready, install the add-on, connect with the
// number the person copied in Blender, disconnect. The number is only handed on: it is never stored, logged, sent back or put
// into an error or event. What it opens and when it is used up: ./servers/blenderPipe.ts, ./servers/blenderLink.ts.
import { shell } from 'electron'
import words from '../../../config/external-tools-blender.default.json'
import { BLENDER_OPENS, type BlenderDone, type BlenderSetupView } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { addExtProgram, extFilesChanged } from './index'
import { blenderHost, blenderName } from './servers/blender'
import { blenders, connectBlender, disconnectBlender, onBlenders, type Blender } from './servers/blenderLink'
import { blenderReady, installAddon } from './servers/blenderSetup'

const W = words.ipc
const PAGE = 'https://www.blender.org/download/'
/** 26 characters, written in groups: nothing longer is a number */
const CODE_MAX = 200

const setup = (): BlenderSetupView => ({
  ...blenderReady(),
  connected: blenders().map((b) => ({ id: b.id, name: b.name, program: blenderName(b.version), text: b.trusted ? '' : words.files.untrusted }))
})
const done = (r: { ok: boolean; text: string }): BlenderDone => ({ ok: r.ok, text: r.text, setup: setup() })

/** what a room or the window shows of them (not: unsaved changes, mode) */
const shown = (list: readonly Blender[]): string => JSON.stringify(list.map((b) => [b.id, b.file, b.name, b.opens, b.trusted]))

let connecting = false

export function registerBlenderIpc(): void {
  addExtProgram(blenderHost)
  let last = shown([])
  onBlenders((list) => {
    const now = shown(list)
    if (now === last) return
    last = now
    extFilesChanged('blender')
    const w = getMainWindow()
    if (w && !w.isDestroyed()) w.webContents.send('cc:blenderChanged', null)
  })
  handle('cc:blenderSetup', () => setup())
  handle('cc:blenderInstall', async () => done(await installAddon().catch(() => ({ ok: false, text: W.installFail }))))
  handle('cc:blenderConnect', async (req) => {
    const code: unknown = req?.code
    if (typeof code !== 'string' || !code || code.length > CODE_MAX) throw new Error('잘못된 값')
    if (connecting) return done({ ok: false, text: W.connecting })
    connecting = true
    try {
      return done(await connectBlender(code))
    } catch {
      return done({ ok: false, text: W.connectFail })
    } finally {
      connecting = false
    }
  })
  handle('cc:blenderDisconnect', (req) => {
    const id: unknown = req?.id
    if (typeof id !== 'string' || id.length > 100) throw new Error('잘못된 값')
    if (!blenders().some((b) => b.id === id)) return done({ ok: false, text: W.gone })
    disconnectBlender(id)
    return done({ ok: true, text: W.disconnected })
  })
  handle('cc:blenderOpen', async (req) => {
    if (!BLENDER_OPENS.includes(req?.what)) throw new Error('잘못된 값')
    try {
      await shell.openExternal(PAGE)
      return { ok: true, text: W.opened }
    } catch {
      return { ok: false, text: W.openFail }
    }
  })
}

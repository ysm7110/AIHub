// [cc/ext] Blender joins the gate (./index.ts addExtProgram), and the cc:blender* IPC: is it ready, install the add-on, connect with the
// number the person copied in Blender, open changing (both sides show six digits and the person presses on both), disconnect. The
// digits leave main only in the answer to cc:blenderEditStart: never in a list, event, record or anything an AI reads.
// The number is only handed on: it is never stored, logged, sent back or put
// into an error or event. What it opens and when it is used up: ./servers/blenderPipe.ts, ./servers/blenderLink.ts.
import { shell } from 'electron'
import words from '../../../config/external-tools-blender.default.json'
import { BLENDER_OPENS, type BlenderDone, type BlenderEditAnswer, type BlenderSetupView } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { addExtProgram, extFilesChanged } from './index'
import { blenderHost, blenderName } from './servers/blender'
import { blenders, cancelEdit, confirmEdit, connectBlender, disconnectBlender, onBlenders, startEdit, type Blender } from './servers/blenderLink'
import { blenderReady, installAddon } from './servers/blenderSetup'

const W = words.ipc
const PAGE = 'https://www.blender.org/download/'
/** 26 characters, written in groups: nothing longer is a number */
const CODE_MAX = 200

const setup = (): BlenderSetupView => ({
  ...blenderReady(),
  connected: blenders().map((b) => ({ id: b.id, name: b.name, program: blenderName(b.version), text: b.trusted ? '' : words.files.untrusted, edit: b.edit }))
})
const done = (r: { ok: boolean; text: string }): BlenderDone => ({ ok: r.ok, text: r.text, setup: setup() })

/** what a room or the window shows of them (not: unsaved changes, mode) */
const shown = (list: readonly Blender[]): string => JSON.stringify(list.map((b) => [b.id, b.file, b.name, b.opens, b.trusted, b.edit, b.addonDir]))

/** the connection a request names ('' = it is over) */
const idOf = (req: { id?: unknown } | undefined): string => {
  const id = req?.id
  if (typeof id !== 'string' || !id || id.length > 100) throw new Error('잘못된 값')
  return blenders().some((b) => b.id === id) ? id : ''
}
/** one step of opening the changes. Whatever goes wrong is told without its own words */
const step = async (req: { id?: unknown } | undefined, f: (id: string) => Promise<{ ok: boolean; text: string }>): Promise<BlenderDone> => {
  const id = idOf(req)
  if (!id) return done({ ok: false, text: W.gone })
  return done(await f(id).catch(() => ({ ok: false, text: words.edit.failed })))
}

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
    const id = idOf(req)
    if (!id) return done({ ok: false, text: W.gone })
    disconnectBlender(id)
    return done({ ok: true, text: W.disconnected })
  })
  handle('cc:blenderEditStart', async (req): Promise<BlenderEditAnswer> => {
    let digits = ''
    const r = await step(req, async (id) => {
      const got = await startEdit(id)
      if (got.ok && /^\d{6}$/.test(got.digits ?? '')) digits = got.digits ?? ''
      return { ok: !!digits, text: got.text }
    })
    return { ...r, digits }
  })
  handle('cc:blenderEditConfirm', (req) => step(req, confirmEdit))
  handle('cc:blenderEditCancel', (req) => step(req, cancelEdit))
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

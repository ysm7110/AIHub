// [phoneLink] "폰에서 방 쓰기": the app's side (docs/plans/2026-12-30-phone-rooms.md). Off until the user presses [연결하기].
// The team installer does not have it (§8): nothing is made, nothing opens, every request is refused.
import { join } from 'node:path'
import { app } from 'electron'
import type { PhoneLinkStatus } from '../../shared/ipc/phoneLink'
import { phoneRooms } from '../claudeCode/phoneRooms'
import { handle } from '../ipc/handle'
import { isTeamBuild } from '../update/buildInfo'
import { getMainWindow } from '../windows/mainWindow'
import { skipQuitConfirm } from '../windows/quitGuard'
import { isId, pickPort } from './core'
import { PhoneLink } from './link'
import { PhoneLog } from './log'
import { loadPage } from './page'
import { PhoneStore } from './store'
import { Tailscale } from './tailscale'
import { T } from './text'

/** quitting waits at most this long for the connection to go away */
const QUIT_MS = 3000

let link: PhoneLink | null = null
let quit: 'no' | 'waiting' | 'done' = 'no'

/** null = not in this build */
function get(): PhoneLink | null {
  if (isTeamBuild()) return null
  link ??= new PhoneLink({
    port: pickPort(app.isPackaged, process.env.AIHUB_PHONE_PORT),
    store: new PhoneStore(join(app.getPath('userData'), 'phone-devices.json')),
    log: new PhoneLog(join(app.getPath('userData'), 'phone-log.jsonl')),
    rooms: phoneRooms,
    tailscale: new Tailscale(),
    page: () => loadPage(join(import.meta.dirname, '../renderer')),
    changed: (s) => {
      const w = getMainWindow()
      if (w && !w.isDestroyed()) w.webContents.send('activity:phoneLinkChanged', s)
    }
  })
  return link
}

const short = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 400
const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error })
const NONE: PhoneLinkStatus = { available: false, state: 'off', address: '', devices: [], unasked: false, codeUntil: 0 }

export function registerPhoneLinkIpc(): void {
  const none = refuse(T.notInBuild)
  const bad = refuse(T.badInput)
  handle('activity:phoneLinkStatus', () => get()?.status() ?? NONE)
  handle('activity:phoneLinkLook', () => get()?.look() ?? none)
  handle('activity:phoneLinkOn', (req) =>
    short(req?.address) && req.address.startsWith('https://') && short(req.account) ? (get()?.on(req.address, req.account) ?? none) : bad
  )
  handle('activity:phoneLinkOff', () => get()?.off() ?? none)
  handle('activity:phoneLinkCode', () => get()?.code() ?? none)
  handle('activity:phoneLinkKick', (req) => (isId(req?.id) ? (get()?.kick(req.id) ?? none) : bad))
  handle('activity:phoneLinkUnasked', (req) => (typeof req?.on === 'boolean' ? (get()?.unasked(req.on) ?? none) : bad))
}

/** Opens again only what the user had turned on. */
export function initPhoneLink(): void {
  get()?.resume()
}

/** 'before-quit', after the user's own answer: true = held back; the app quits by itself once the connection is gone, or after QUIT_MS. */
export function phoneLinkHoldsQuit(e: { preventDefault: () => void }): boolean {
  if (quit === 'done' || (quit === 'no' && !link?.busy())) return false
  e.preventDefault()
  if (quit === 'no' && link) {
    quit = 'waiting'
    void Promise.race([link.quit(), new Promise((r) => setTimeout(r, QUIT_MS))]).finally(() => {
      quit = 'done'
      skipQuitConfirm() // already asked
      app.quit()
    })
  }
  return true
}

export function disposePhoneLink(): void {
  link?.dispose()
}

// [phoneLink] The registered devices, the saved connection and the switch: <userData>\phone-devices.json.
// NOT in settings.json / hub.db: the daily backup (storage/backup.ts) copies those two only, so a restore never brings back a removed phone.
// A file that cannot be read completely lets nobody in and is never written over.
// [끊기] / [끄기] must not come undone by a failed write: a mark (<file>.blocked) is made first and taken away after the save. While it is there
// nobody gets in and nothing opens by itself; the next start finishes what it names. A mark that cannot be read could mean any device: it goes
// away only when every device has been removed. Any mark also means that the switch (unasked) starts off.
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import type { PhoneDevice } from '../../shared/ipc/phoneLink'
import { isId, isObj } from './core'

export const DEVICES_MAX = 10

export interface SavedLink {
  /** name only: pc.tailnet.ts.net */
  host: string
  account: string
}

export interface SavedDevice extends PhoneDevice {
  /** the address it was registered for: the key works nowhere else */
  host: string
  /** credential id (base64url) */
  keyId: string
  /** base64url */
  publicKey: string
  counter: number
  transports: string[]
}

interface Data {
  version: 1
  link: SavedLink | null
  unasked: boolean
  devices: SavedDevice[]
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const B64 = /^[A-Za-z0-9_-]+$/

function isDevice(v: unknown): v is SavedDevice {
  return (
    isObj(v) && isId(v.id) && str(v.name, 200) && num(v.createdAt) && num(v.lastUsedAt) && typeof v.synced === 'boolean' &&
    str(v.host, 253) && str(v.keyId, 2000) && B64.test(v.keyId) && str(v.publicKey, 8000) && B64.test(v.publicKey) &&
    num(v.counter) && Array.isArray(v.transports) && v.transports.every((t) => str(t, 40))
  )
}

/** null = not a file this app wrote completely */
export function parseData(raw: string): Data | null {
  try {
    const v: unknown = JSON.parse(raw)
    if (!isObj(v) || v.version !== 1 || typeof v.unasked !== 'boolean' || !Array.isArray(v.devices)) return null
    if (v.devices.length > DEVICES_MAX || !v.devices.every(isDevice)) return null
    if (v.link !== null && !(isObj(v.link) && str(v.link.host, 253) && str(v.link.account, 320))) return null
    if (new Set(v.devices.map((d) => d.id)).size !== v.devices.length || new Set(v.devices.map((d) => d.keyId)).size !== v.devices.length) return null
    return v as unknown as Data
  } catch {
    return null
  }
}

export class PhoneStore {
  readonly file: string
  private readonly markFile: string
  readonly broken: boolean
  /** an earlier [끊기] / [끄기] was finished only now, at this start */
  readonly finished: boolean = false
  private data: Data = { version: 1, link: null, unasked: false, devices: [] }
  /** asked for but not saved yet */
  private pending: { kick: Set<string>; off: boolean } | null = null
  /** a mark that does not say what was asked for: only removing every device settles it */
  private unknown = false
  /** the switch is off, but only in memory; the mark is there for the next start */
  private offUnsaved = false
  private switched = 0

  constructor(file: string) {
    this.file = file
    this.markFile = `${file}.blocked`
    let raw: string | null = null
    let broken = false
    try {
      raw = readFileSync(file, 'utf8')
    } catch (e) {
      broken = (e as NodeJS.ErrnoException).code !== 'ENOENT'
    }
    if (raw !== null) {
      const d = parseData(raw)
      if (d) this.data = d
      else broken = true
    }
    this.broken = broken
    const mark = this.readMark()
    if (mark === null || broken) return
    this.pending = { kick: new Set(mark?.kick), off: true } // opening by itself is over in any case
    this.unknown = !mark
    this.data = { ...this.data, unasked: false }
    this.finished = this.finish()
  }

  /** null = no mark, undefined = there is one but it cannot be understood */
  private readMark(): { kick: string[] } | null | undefined {
    try {
      const v: unknown = JSON.parse(readFileSync(this.markFile, 'utf8'))
      return isObj(v) && Array.isArray(v.kick) && v.kick.every(isId) ? { kick: v.kick } : undefined
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
    }
  }

  /** a [끊기] / [끄기] is not saved */
  get blocked(): boolean {
    return this.pending !== null
  }
  /** … and nobody can tell which device it was */
  get blockedAll(): boolean {
    return this.unknown
  }
  /** nobody may be in */
  get locked(): boolean {
    return this.broken || this.blocked
  }

  get link(): SavedLink | null {
    return this.data.link
  }
  get unasked(): boolean {
    return !this.locked && this.data.unasked
  }
  /** another number after every turn of the switch, so that off and on again is not "unchanged" */
  get unaskedNo(): number {
    return this.switched
  }
  get devices(): readonly SavedDevice[] {
    return this.data.devices
  }
  devicesOf(host: string): SavedDevice[] {
    return this.data.devices.filter((d) => d.host === host)
  }
  has(id: string): boolean {
    return this.data.devices.some((d) => d.id === id)
  }

  private save(next: Data): boolean {
    if (this.locked || !this.write(next)) return false
    if (this.offUnsaved) this.unmark() // it is saved now, with this
    return true
  }

  private putMark(kick: string[]): void {
    try {
      writeFileSync(this.markFile, JSON.stringify({ kick }), { mode: 0o600, flush: true })
    } catch (e) {
      console.warn('[phoneLink] could not write the mark:', (e as NodeJS.ErrnoException)?.code)
    }
  }
  private unmark(): void {
    this.offUnsaved = false
    try {
      rmSync(this.markFile, { force: true })
    } catch {
      /* the next start does the same once more and stays off */
    }
  }

  private write(next: Data): boolean {
    if (this.broken) return false
    const raw = JSON.stringify(next, null, 2)
    if (!parseData(raw)) return false // never write what the next start would refuse
    const tmp = `${this.file}.tmp`
    try {
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeSync(fd, raw)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, this.file)
      this.data = next
      return true
    } catch (e) {
      console.warn('[phoneLink] could not save the devices:', (e as NodeJS.ErrnoException)?.code)
      try {
        rmSync(tmp, { force: true })
      } catch {
        /* written over next time */
      }
      return false
    }
  }

  /** Mark, save, take the mark away. false = not saved: everybody stays out, the devices stay listed so that it can be asked again. */
  private settle(kick: string | null, off: boolean): boolean {
    if (this.broken) return false
    const before = this.pending
    if (this.unknown) {
      // saved one by one; the mark is left as it is until nobody is in the list
      if (!this.write({ ...this.data, link: null, devices: this.data.devices.filter((d) => d.id !== kick) })) return false
      if (this.data.devices.length) return true
      this.unknown = false
      this.pending = null
      this.unmark()
      return true
    }
    const p = { kick: new Set([...(before?.kick ?? []), ...(kick ? [kick] : [])]), off: off || !!before?.off }
    this.pending = p
    this.putMark([...p.kick])
    // after a failure the user connects again by hand
    const link = before || p.off ? null : this.data.link
    if (!this.write({ ...this.data, link, devices: this.data.devices.filter((d) => !p.kick.has(d.id)) })) return false
    this.pending = null
    this.unmark()
    return true
  }

  /** once more, for what is still not saved. true = nothing is blocked any more */
  finish(): boolean {
    if (this.blocked) this.settle(null, true)
    return !this.locked
  }

  setLink(link: SavedLink): boolean {
    return this.save({ ...this.data, link })
  }
  /** [끄기]. false = not saved, see settle */
  forgetLink(): boolean {
    return this.link || this.blocked ? this.settle(null, true) : !this.broken
  }
  /** Off counts at once, saved or not (false = not saved: the next start is off as well). On counts only when it is saved. */
  setUnasked(unasked: boolean): boolean {
    if (!unasked) {
      this.switched++
      this.data = { ...this.data, unasked: false }
      if (this.locked) return false // off anyway while it is
      this.offUnsaved = true
      this.putMark([])
    }
    if (!this.save({ ...this.data, unasked })) return false
    this.switched++
    return true
  }
  add(d: Omit<SavedDevice, 'id'>): SavedDevice | null {
    const device = { ...d, id: randomUUID() }
    return this.save({ ...this.data, devices: [...this.data.devices, device] }) ? device : null
  }
  /** used just now; counter = the key's own count (never goes down) */
  used(id: string, at: number, counter = 0): boolean {
    return this.save({
      ...this.data,
      devices: this.data.devices.map((d) => (d.id === id ? { ...d, lastUsedAt: at, counter: Math.max(d.counter, counter) } : d))
    })
  }
  /** [끊기]. false = not saved, see settle */
  remove(id: string): boolean {
    return this.settle(id, false)
  }
}

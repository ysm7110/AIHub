// [phoneLink] On and off; what the settings screen shows and asks (src/shared/ipc/phoneLink.ts).
// Opening: the port first, then Tailscale. Closing: everybody out -> the port refuses all -> Tailscale's side seen gone -> the port is let go.
import type { PhoneLinkDone, PhoneLinkPlan, PhoneLinkStatus } from '../../shared/ipc/phoneLink'
import type { PhoneRoomsPort } from '../../shared/phoneApi'
import { PhoneAuth } from './auth'
import type { PhoneLog } from './log'
import type { PageFile } from './page'
import { PhoneServer } from './server'
import { DEVICES_MAX, type PhoneStore, type SavedLink } from './store'
import { slotError, type Serving, type Tailscale } from './tailscale'
import { T } from './text'

/** A connection the user turned on is tried again after these (Tailscale starts later than the app, or was updated). The last one repeats. */
const AGAIN_MS = [5000, 15_000, 60_000, 5 * 60_000]

export interface LinkDeps {
  /** null = this run may not open (./core.ts pickPort) */
  port: number | null
  store: PhoneStore
  log: PhoneLog
  rooms: PhoneRoomsPort
  tailscale: Tailscale
  page: () => Map<string, PageFile> | null
  changed: (s: PhoneLinkStatus) => void
  now?: () => number
  againMs?: number[]
}

interface Open {
  want: SavedLink
  auth: PhoneAuth
  server: PhoneServer
  serving: Serving | null
}
/** stay = trying again by itself cannot help */
type Failure = { error: string; stay?: boolean }

export class PhoneLink {
  private d: LinkDeps
  private now: () => number
  private state: PhoneLinkStatus['state'] = 'off'
  private why: string | undefined
  private open: Open | null = null
  /** closed for everybody, but the port is kept until Tailscale's side is seen gone. Nothing new opens before that. */
  private holding: Open | null = null
  private lettingGo: Promise<boolean> | null = null
  /** goes up with every on / off: an opening that is no longer wanted stops at its next step */
  private turn = 0
  private tries = 0
  private timer: NodeJS.Timeout | null = null
  private quitting = false

  constructor(d: LinkDeps) {
    this.d = d
    this.now = d.now ?? Date.now
    if (d.store.broken) this.mark('failed', T.broken(d.store.file))
    else if (d.store.blocked) this.mark('failed', this.blockedWhy())
    else if (d.store.finished) this.mark('off', T.finished)
    else if (d.port === null) this.mark('off', T.testOnly)
  }

  status(): PhoneLinkStatus {
    const on = this.state === 'open' && this.open
    return {
      available: true,
      state: this.state,
      ...(this.why ? { why: this.why } : {}),
      address: on ? `https://${on.want.host}` : '',
      devices: this.d.store.devices.map(({ id, name, createdAt, lastUsedAt, synced }) => ({ id, name, createdAt, lastUsedAt, synced })),
      unasked: this.d.store.unasked,
      codeUntil: on ? on.auth.codeUntil() : 0
    }
  }

  private tell(): void {
    this.d.changed(this.status())
  }
  private mark(state: PhoneLinkStatus['state'], why?: string): void {
    this.state = state
    this.why = why
  }
  private set(state: PhoneLinkStatus['state'], why?: string): void {
    this.mark(state, why)
    this.tell()
  }

  /** why nothing can be opened at all */
  private never(): string | null {
    if (this.quitting) return T.quitting
    if (this.d.store.broken) return T.broken(this.d.store.file)
    return this.d.port === null ? T.testOnly : null
  }

  private blockedWhy(): string {
    return this.d.store.blockedAll ? T.blockedAll : T.blocked
  }

  // ---------- asked by the settings screen ----------

  async look(): Promise<PhoneLinkPlan> {
    const never = this.never()
    if (never || this.d.port === null) return { ok: false, error: never ?? T.testOnly }
    if (this.d.store.blocked) return { ok: false, error: this.blockedWhy() }
    const who = await this.d.tailscale.who()
    if (!who.ok) return who
    if (!this.open && !this.holding) {
      const slot = await this.d.tailscale.slot(who.host, this.d.port)
      if (slot !== 'free') return { ok: false, error: slotError(slot) }
    }
    return { ok: true, address: `https://${who.host}`, account: who.account }
  }

  async on(address: string, account: string): Promise<PhoneLinkDone> {
    const never = this.never()
    if (never) return { ok: false, error: never }
    if (!this.d.store.finish()) return { ok: false, error: this.blockedWhy() }
    if (this.state === 'opening') return { ok: false, error: T.opening }
    const want = { host: address.replace(/^https:\/\//, ''), account }
    if (this.state === 'open') {
      const now = this.open?.want
      return now?.host === want.host && now.account === want.account ? { ok: true } : { ok: false, error: T.changed }
    }
    this.tries = 0
    const turn = this.begin()
    let f = await this.connect(want, turn)
    if (turn !== this.turn) return { ok: false, error: T.canceled }
    // remembered only once it worked
    if (!f && !this.d.store.setLink(want)) f = { error: T.saveFailed }
    if (!f) {
      this.opened()
      return { ok: true }
    }
    const gone = await this.shut()
    if (turn !== this.turn) return { ok: false, error: T.canceled }
    if (this.d.store.link) this.failed(f)
    else this.rest(gone)
    return { ok: false, error: f.error }
  }

  async off(): Promise<PhoneLinkDone> {
    const turn = this.stopAll()
    const closed = this.shut()
    if (this.d.store.broken) return { ok: false, error: T.broken(this.d.store.file) } // nothing may be written
    const saved = this.d.store.forgetLink()
    this.tell()
    const gone = await closed
    if (turn !== this.turn) return { ok: false, error: T.canceled }
    if (!saved) {
      this.set('failed', T.offNotSaved)
      return { ok: false, error: T.offNotSaved }
    }
    this.rest(gone)
    if (this.d.store.blocked) return { ok: false, error: this.blockedWhy() }
    return gone ? { ok: true } : { ok: false, error: T.stillThere }
  }

  code(): { ok: true; code: string; until: number } | { ok: false; error: string } {
    if (this.state !== 'open' || !this.open) return { ok: false, error: T.notOpen }
    if (this.d.store.devices.length >= DEVICES_MAX) return { ok: false, error: T.tooManyDevices }
    return { ok: true, ...this.open.auth.makeCode() }
  }

  /** Works in every state. Not saved: the whole entrance closes and the device stays in the list to be removed again. */
  kick(id: string): PhoneLinkDone {
    const { store } = this.d
    const dev = store.devices.find((x) => x.id === id)
    if (!dev) return { ok: false, error: T.noSuchDevice }
    this.open?.auth.dropDevice(id)
    const wasBlocked = store.blocked
    const saved = store.remove(id)
    this.d.log.add({ at: this.now(), deviceId: id, device: dev.name, what: 'kick', ok: saved })
    if (!saved) {
      this.stopAll()
      void this.shut()
      this.set('failed', T.kickNotSaved)
      return { ok: false, error: T.kickNotSaved }
    }
    if (wasBlocked) this.rest(!this.holding)
    else this.tell()
    return { ok: true }
  }

  unasked(on: boolean): PhoneLinkDone {
    if (this.d.store.broken) return { ok: false, error: T.broken(this.d.store.file) }
    const saved = this.d.store.setUnasked(on)
    this.tell()
    if (this.d.store.blocked) return { ok: false, error: this.blockedWhy() }
    return saved ? { ok: true } : { ok: false, error: on ? T.saveFailed : T.unaskedNotSaved }
  }

  // ---------- opening ----------

  /** App start: only a connection the user turned on before. */
  resume(): void {
    if (this.never() || this.d.store.blocked || !this.d.store.link || this.state === 'open' || this.state === 'opening') return
    void this.again()
  }

  private async again(): Promise<void> {
    const want = this.d.store.link
    if (!want || this.d.store.blocked || this.quitting) return
    const turn = this.begin()
    const f = await this.connect(want, turn)
    if (turn !== this.turn) return
    if (!f) return this.opened()
    await this.shut()
    if (turn === this.turn) this.failed(f)
  }

  private begin(): number {
    const turn = this.stopAll()
    void this.shut()
    this.set('opening')
    return turn
  }

  private failed(f: Failure): void {
    this.set('failed', f.error)
    if (f.stay) return
    this.later(() => void this.again())
  }

  private later(fn: () => void): void {
    this.stopTimer()
    const list = this.d.againMs ?? AGAIN_MS
    this.timer = setTimeout(fn, list[Math.min(this.tries++, list.length - 1)])
    this.timer.unref()
  }

  /** Off, or still waiting for Tailscale's side to go away. */
  private rest(gone: boolean): void {
    if (gone && this.d.store.blocked) return this.set('failed', this.blockedWhy())
    if (gone) return this.set('off', this.d.port === null ? T.testOnly : undefined)
    this.set('failed', T.stillThere)
    const turn = this.turn
    this.later(() => {
      void this.letGo().then((now) => {
        if (turn === this.turn) this.rest(now)
      })
    })
  }

  private async connect(want: SavedLink, turn: number): Promise<Failure | null> {
    const { port, store, log, rooms, tailscale } = this.d
    const stale: Failure = { error: T.canceled }
    if (port === null) return { error: T.testOnly, stay: true }
    if (!(await this.letGo())) return { error: T.stillThere }
    if (turn !== this.turn) return stale
    const files = this.d.page()
    if (!files) return { error: T.noPage, stay: true }
    const auth = new PhoneAuth({ store, log, host: want.host, now: this.now, changed: () => this.tell() })
    const server = new PhoneServer({ ...want, auth, rooms, unasked: () => store.unasked, unaskedNo: () => store.unaskedNo, log, files, now: this.now })
    // the port first: Tailscale must never lead to a port that another program holds. It refuses everything until opened().
    try {
      await server.listen(port)
    } catch (e) {
      server.close()
      return { error: (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? T.portTaken(port) : T.portFailed(port) }
    }
    if (turn !== this.turn) {
      server.close()
      return stale
    }
    const open: Open = { want, auth, server, serving: null }
    this.open = open
    const who = await tailscale.who()
    if (turn !== this.turn) return stale
    if (!who.ok) return who
    if (who.host !== want.host || who.account !== want.account) return { error: T.changed, stay: true }
    const slot = await tailscale.slot(want.host, port)
    if (turn !== this.turn) return stale
    if (slot !== 'free') return { error: slotError(slot) }
    const serving = tailscale.serve(want.host, port)
    open.serving = serving
    const no = await serving.ready
    if (turn !== this.turn) return stale
    return no ? { error: no } : null
  }

  /** Only once the state is settled: a command that ended right away must not be shown as open. */
  private opened(): void {
    const open = this.open
    this.tries = 0
    open?.server.admit()
    this.set('open')
    void open?.serving?.ended.then(() => {
      if (this.open !== open) return
      this.stopAll()
      void this.shut()
      this.failed({ error: T.lost })
    })
  }

  // ---------- closing ----------

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
  private stopAll(): number {
    this.stopTimer()
    return ++this.turn
  }

  /** At once: nobody is in and everything is refused. Then as letGo(). (While something is held, nothing new is open: connect waits for it.) */
  private shut(): Promise<boolean> {
    const o = this.open
    this.open = null
    if (o) {
      o.server.refuse()
      o.serving?.stop()
      this.holding = o
    }
    return this.letGo()
  }

  /** true = the port is free again. false = Tailscale may still lead to it: it stays ours and refuses. */
  private letGo(): Promise<boolean> {
    const o = this.holding
    if (!o) return Promise.resolve(true)
    this.lettingGo ??= (async () => {
      if (o.serving && !(await o.serving.gone())) return false
      o.server.close()
      this.holding = null
      return true
    })().finally(() => {
      this.lettingGo = null
    })
    return this.lettingGo
  }

  /** Is there anything that quitting should wait for? */
  busy(): boolean {
    return !!(this.open?.serving || this.holding)
  }

  /** The app is quitting: the same order. The caller waits only a few seconds for it. The saved connection stays. */
  async quit(): Promise<void> {
    this.quitting = true
    this.stopAll()
    const closed = this.shut()
    this.set('off', T.quitting)
    await closed
  }

  /** The very end, nothing can be waited for. */
  dispose(): void {
    this.quitting = true
    this.stopAll()
    void this.shut()
    this.holding?.server.close()
  }
}

// [phoneLink] Who is in: the register number, 본인 확인 (passkeys, @simplewebauthn/server) and logins. Everything here but the devices lives in
// memory only and belongs to ONE opening of the entrance: close() ends all of it.
import { createHash, randomBytes, randomInt } from 'node:crypto'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON
} from '@simplewebauthn/server'
import { PHONE_FRESH_MS, PHONE_LOGIN_MS, type PhoneAuthFinishReq, type PhoneAuthStart, type PhoneState } from '../../shared/phoneApi'
import { deviceName, Limit, Once, sameText } from './core'
import type { PhoneLog } from './log'
import { DEVICES_MAX, type PhoneStore, type SavedDevice } from './store'
import { Refuse, T } from './text'

const CODE_MS = 5 * 60_000
const CODE_TRIES = 5
const CHALLENGE_MS = 3 * 60_000
const CHALLENGES_MAX = 20
const LOGINS_MAX = 20
const TOUCH_MS = 5 * 60_000
/** ES256, RS256: fixed, so that an update of the library cannot widen it */
const ALGS = [-7, -257]
const TRANSPORTS = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']

/** Never gains anything once it is in (freshAt only ever ends): a request holds on to the one it came with, so it cannot profit from a later confirmation. */
export interface Login {
  deviceId: string
  madeAt: number
  until: number
  freshAt: number
  token: string
  once: Once
  /** PhoneState.session */
  session: string
}
interface Challenge {
  kind: 'register' | 'login'
  value: string
  madeAt: number
  codeNo: number
  /** the login it was begun in, null = none */
  from: Login | null
  endings: number
}

const secret = (): string => randomBytes(32).toString('base64url')
const keyOf = (cookie: string): string => createHash('sha256').update(cookie).digest('hex')
/** also false when the PC's clock was set back to before `from` */
const within = (now: number, from: number, ms: number): boolean => now >= from && now < from + ms

export interface AuthDeps {
  store: PhoneStore
  log: PhoneLog
  host: string
  now: () => number
  /** devices or the register number changed (settings screen) */
  changed: () => void
}

export class PhoneAuth {
  private d: AuthDeps
  private closed = false
  private code: { text: string; madeAt: number; tries: number } | null = null
  private codeTimer: NodeJS.Timeout | null = null
  /** a new number also ends a registration begun with the earlier one */
  private codeNo = 0
  /** goes up when a device is removed: a confirmation begun before that no longer counts */
  private endings = 0
  private challenges = new Map<string, Challenge>()
  private logins = new Map<string, Login>()
  private anonToken = secret()
  private starts = new Limit(30, 60_000)
  private fails = new Limit(15, 10 * 60_000)

  constructor(d: AuthDeps) {
    this.d = d
  }

  close(): void {
    this.closed = true
    this.endCode()
    this.challenges.clear()
    this.logins.clear()
  }

  // ---------- logins ----------

  find(cookie: string | null): Login | null {
    const l = cookie ? this.logins.get(keyOf(cookie)) : undefined
    return l && this.alive(l) ? l : null
  }

  /** Asked again after every wait: removed device, logout, [끄기] and the 12 hours all end a request that is still under way. */
  alive(l: Login): boolean {
    if (this.closed || this.d.store.locked) return false
    // over is over, also when the PC's clock is set back later
    if (!within(this.d.now(), l.madeAt, PHONE_LOGIN_MS) || !this.d.store.has(l.deviceId)) this.drop(l)
    for (const v of this.logins.values()) if (v === l) return true
    return false
  }

  fresh(l: Login): boolean {
    if (!within(this.d.now(), l.freshAt, PHONE_FRESH_MS)) l.freshAt = -Infinity
    return l.freshAt > 0
  }

  token(l: Login | null): string {
    return l ? l.token : this.anonToken
  }

  tokenOk(l: Login | null, given: unknown): boolean {
    return typeof given === 'string' && given.length <= 200 && sameText(given, this.token(l))
  }

  state(l: Login | null): PhoneState {
    const now = this.d.now()
    return {
      loggedIn: !!l,
      leftMs: l ? Math.max(0, l.until - now) : 0,
      freshMs: l && this.fresh(l) ? l.freshAt + PHONE_FRESH_MS - now : 0,
      hasDevices: !this.d.store.locked && this.d.store.devicesOf(this.d.host).length > 0,
      token: this.token(l),
      session: l?.session ?? ''
    }
  }

  drop(l: Login): void {
    for (const [k, v] of this.logins) if (v === l) this.logins.delete(k)
  }

  dropDevice(deviceId: string): void {
    this.endings++
    for (const [k, v] of this.logins) if (v.deviceId === deviceId) this.logins.delete(k)
  }

  device(l: Login): SavedDevice | undefined {
    return this.d.store.devices.find((x) => x.id === l.deviceId)
  }

  touch(l: Login): void {
    const dev = this.device(l)
    const now = this.d.now()
    if (dev && Math.abs(now - dev.lastUsedAt) > TOUCH_MS && this.d.store.used(dev.id, now)) this.d.changed()
  }

  /** The same device confirms again: a new login takes over only the 12 hours, the one-time ids and the session name; the old one is over.
   *  Otherwise all is new. Returns the cookie value. */
  private enter(deviceId: string, before: Login | null): { cookie: string; login: Login } {
    const now = this.d.now()
    const same = before && before.deviceId === deviceId && this.alive(before) ? before : null
    if (before) this.drop(before)
    const { madeAt, until, once, session } = same ?? { madeAt: now, until: now + PHONE_LOGIN_MS, once: new Once(), session: randomBytes(9).toString('base64url') }
    const login: Login = { deviceId, madeAt, until, once, session, freshAt: now, token: secret() }
    while (this.logins.size >= LOGINS_MAX) this.logins.delete(this.logins.keys().next().value as string)
    const cookie = secret()
    this.logins.set(keyOf(cookie), login)
    return { cookie, login }
  }

  // ---------- register number ----------

  makeCode(): { code: string; until: number } {
    const text = String(randomInt(100_000_000)).padStart(8, '0')
    const madeAt = this.d.now()
    this.endCode()
    this.code = { text, madeAt, tries: 0 }
    this.codeNo++
    this.codeTimer = setTimeout(() => {
      this.endCode()
      this.d.changed()
    }, CODE_MS)
    this.codeTimer.unref()
    this.d.changed()
    return { code: text, until: madeAt + CODE_MS }
  }

  /** 0 = no number works now */
  codeUntil(): number {
    return this.code && within(this.d.now(), this.code.madeAt, CODE_MS) ? this.code.madeAt + CODE_MS : 0
  }

  private endCode(): void {
    this.code = null
    if (this.codeTimer) clearTimeout(this.codeTimer)
    this.codeTimer = null
  }

  private useCode(given: unknown): void {
    if (!this.codeUntil()) this.endCode()
    const text = typeof given === 'string' ? given.slice(0, 40).replace(/[\s-]/g, '') : ''
    if (this.code && sameText(text, this.code.text)) {
      this.endCode() // one use, taken before anything is waited for
      this.d.changed()
      return
    }
    if (this.code && ++this.code.tries >= CODE_TRIES) {
      this.endCode()
      this.d.changed()
    }
    this.fails.hit(this.d.now())
    throw new Refuse(403, 'bad', T.code)
  }

  // ---------- 본인 확인 ----------

  private guard(): void {
    const now = this.d.now()
    if (this.closed || this.d.store.locked) throw new Refuse(403, 'blocked', T.refused)
    if (this.starts.full(now) || this.fails.full(now)) throw new Refuse(429, 'busy', T.tooMany)
    this.starts.hit(now)
  }

  /** What a confirmation starts from. It must still be so at its very end: see still(). */
  private begin(from: Login | null): Pick<Challenge, 'from' | 'endings' | 'codeNo'> {
    return { from, endings: this.endings, codeNo: this.codeNo }
  }

  /** Right before anybody is let in (no await after this): logout, [끊기], [끄기] and the 12 hours win over a check that ends late. */
  private still(c: Challenge, before: Login | null): void {
    const ok = !this.closed && !this.d.store.locked && c.endings === this.endings && c.from === before && (!before || this.alive(before))
    if (!ok) throw this.failed()
  }

  private issue(kind: Challenge['kind'], value: string, begun: Pick<Challenge, 'from' | 'endings' | 'codeNo'>): string {
    const now = this.d.now()
    for (const [k, v] of this.challenges) if (!within(now, v.madeAt, CHALLENGE_MS)) this.challenges.delete(k)
    while (this.challenges.size >= CHALLENGES_MAX) this.challenges.delete(this.challenges.keys().next().value as string)
    const id = randomBytes(18).toString('base64url')
    this.challenges.set(id, { kind, value, madeAt: now, ...begun })
    return id
  }

  /** Taken out at once (no await before this): one use, also when two requests race. */
  private take(kind: Challenge['kind'], id: string): Challenge {
    const c = this.challenges.get(id)
    this.challenges.delete(id)
    if (!c || c.kind !== kind || !within(this.d.now(), c.madeAt, CHALLENGE_MS)) throw this.failed()
    return c
  }

  private failed(why?: unknown): Refuse {
    if (why) console.warn('[phoneLink] confirmation refused:', (why as Error)?.message?.slice(0, 200))
    this.fails.hit(this.d.now())
    return new Refuse(403, 'failed', T.confirm)
  }

  async registerStart(code: unknown, from: Login | null): Promise<PhoneAuthStart> {
    this.guard()
    this.useCode(code)
    const begun = this.begin(from)
    if (this.d.store.devices.length >= DEVICES_MAX) throw new Refuse(403, 'blocked', T.tooManyDevices)
    const options = await generateRegistrationOptions({
      rpName: 'AI Hub',
      rpID: this.d.host,
      userName: 'AI Hub',
      attestationType: 'none',
      supportedAlgorithmIDs: ALGS,
      excludeCredentials: this.d.store.devicesOf(this.d.host).map((x) => ({ id: x.keyId })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    })
    if (this.closed || begun.codeNo !== this.codeNo) throw this.failed()
    return { id: this.issue('register', options.challenge, begun), options }
  }

  async registerFinish(req: PhoneAuthFinishReq, before: Login | null): Promise<{ cookie: string; login: Login }> {
    this.guard()
    const c = this.take('register', req.id)
    const v = await verifyRegistrationResponse({
      response: req.response as RegistrationResponseJSON,
      expectedChallenge: c.value,
      expectedOrigin: `https://${this.d.host}`,
      expectedRPID: this.d.host,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGS
    }).catch((e) => {
      throw this.failed(e)
    })
    if (!v.verified || !v.registrationInfo.userVerified) throw this.failed()
    // things may have changed while the check ran
    this.still(c, before)
    if (c.codeNo !== this.codeNo) throw this.failed()
    if (this.d.store.devices.length >= DEVICES_MAX) throw new Refuse(403, 'blocked', T.tooManyDevices)
    const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo
    if (this.d.store.devices.some((x) => x.keyId === credential.id)) throw this.failed()
    const now = this.d.now()
    const dev = this.d.store.add({
      name: deviceName(req.name),
      createdAt: now,
      lastUsedAt: now,
      synced: credentialDeviceType === 'multiDevice' || credentialBackedUp,
      host: this.d.host,
      keyId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (Array.isArray(credential.transports) ? credential.transports : []).filter((t) => TRANSPORTS.includes(t))
    })
    if (!dev) throw new Refuse(500, 'failed', T.saveFailed)
    this.d.log.add({ at: now, deviceId: dev.id, device: dev.name, what: 'register', ok: true })
    this.d.changed()
    return this.enter(dev.id, before)
  }

  async loginStart(from: Login | null): Promise<PhoneAuthStart> {
    this.guard()
    const begun = this.begin(from)
    const list = this.d.store.devicesOf(this.d.host)
    if (!list.length) throw new Refuse(403, 'blocked', T.noDevice)
    const options = await generateAuthenticationOptions({
      rpID: this.d.host,
      userVerification: 'required',
      allowCredentials: list.map((x) => ({ id: x.keyId, transports: x.transports as AuthenticatorTransport[] }))
    })
    if (this.closed) throw this.failed()
    return { id: this.issue('login', options.challenge, begun), options }
  }

  async loginFinish(req: PhoneAuthFinishReq, before: Login | null): Promise<{ cookie: string; login: Login }> {
    this.guard()
    const c = this.take('login', req.id)
    const response = req.response as AuthenticationResponseJSON
    const dev = this.d.store.devicesOf(this.d.host).find((x) => x.keyId === response.id)
    if (!dev) throw this.failed()
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: c.value,
      expectedOrigin: `https://${this.d.host}`,
      expectedRPID: this.d.host,
      requireUserVerification: true,
      credential: { id: dev.keyId, publicKey: new Uint8Array(Buffer.from(dev.publicKey, 'base64url')), counter: dev.counter }
    }).catch((e) => {
      throw this.failed(e)
    })
    if (!v.verified || !v.authenticationInfo.userVerified) throw this.failed()
    this.still(c, before)
    if (!this.d.store.has(dev.id)) throw this.failed()
    const now = this.d.now()
    this.d.store.used(dev.id, now, v.authenticationInfo.newCounter)
    this.d.log.add({ at: now, deviceId: dev.id, device: dev.name, what: 'login', ok: true })
    this.d.changed()
    return this.enter(dev.id, before)
  }
}

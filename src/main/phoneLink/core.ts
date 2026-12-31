// [phoneLink] Pure checks of the entrance: request heads, bodies, one-time ids. No electron, no network (scripts/phone-link.test.mjs).
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  PHONE_FILES_MAX,
  PHONE_FILE_BYTES,
  PHONE_ROUTES,
  PHONE_TEXT_MAX,
  type PhoneAnswerReq,
  type PhoneAuthFinishReq,
  type PhoneFileReq,
  type PhoneResult,
  type PhoneRoute,
  type PhoneSendReq,
  type PhoneStopReq
} from '../../shared/phoneApi'
import { Refuse, T } from './text'

/** default port on 127.0.0.1 */
export const PHONE_PORT = 5391
export const COOKIE = '__Host-aihub'
export const BODY_MAX = 64 * 1024
/** POST /api/file: one file as base64, and its few other fields */
export const FILE_BODY_MAX = Math.ceil(PHONE_FILE_BYTES / 3) * 4 + 4096

/** The installed app always uses PHONE_PORT; every other run opens only with a port of its own (AIHUB_PHONE_PORT). null = never open */
export function pickPort(packaged: boolean, env: string | undefined): number | null {
  if (packaged) return PHONE_PORT
  if (!env || !/^\d{4,5}$/.test(env)) return null
  const n = Number(env)
  return n >= 1024 && n <= 65535 && n !== PHONE_PORT ? n : null
}

/** equal strings, in a time that does not depend on where they differ */
export function sameText(a: string, b: string): boolean {
  const h = (s: string): Buffer => createHash('sha256').update(s).digest()
  return timingSafeEqual(h(a), h(b))
}

/** These may appear only once: node keeps the first Host and joins others, so a second one must not hide. */
const SINGLE = new Set(['host', 'origin', 'tailscale-user-login', 'x-aihub-token', 'x-aihub-once', 'content-type', 'content-length', 'cookie'])

export interface Head {
  headers: Record<string, string | string[] | undefined>
  rawHeaders: string[]
}

/** Host and account exactly as saved, and nothing that came through the public internet (funnel). */
export function headOk(q: Head, host: string, account: string): boolean {
  const seen = new Set<string>()
  for (let i = 0; i < q.rawHeaders.length; i += 2) {
    const name = q.rawHeaders[i].toLowerCase()
    if (name === 'tailscale-funnel-request') return false
    if (!SINGLE.has(name)) continue
    if (seen.has(name)) return false
    seen.add(name)
  }
  return !!host && !!account && q.headers.host === host && q.headers['tailscale-user-login'] === account
}

export function routeOf(method: string | undefined, path: string): PhoneRoute | null {
  const key = `${method} ${path}`
  return Object.hasOwn(PHONE_ROUTES, key) ? (key as PhoneRoute) : null
}

export const isJson = (type: unknown): boolean =>
  typeof type === 'string' && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type)

/** null = none, or more than one (then none of them counts) */
export function cookieOf(header: unknown): string | null {
  if (typeof header !== 'string') return null
  const found = header
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.startsWith(`${COOKIE}=`))
  const v = found.length === 1 ? found[0].slice(COOKIE.length + 1) : ''
  return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null
}

// ---------- bodies: only the known fields go on ----------

const ID = /^[A-Za-z0-9_-]{1,128}$/
const ONCE = /^[A-Za-z0-9_-]{8,64}$/
type Obj = Record<string, unknown>
const bad = (): Refuse => new Refuse(400, 'bad', T.badRequest)

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v)

export function parseBody(raw: Buffer): Obj {
  try {
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    if (isObj(v)) return v
  } catch {
    /* below */
  }
  throw bad()
}

function id(v: unknown, re = ID): string {
  if (typeof v !== 'string' || !re.test(v)) throw bad()
  return v
}

export function sendReq(b: Obj): PhoneSendReq {
  const files = b.files === undefined ? [] : b.files
  if (!Array.isArray(files) || files.length > PHONE_FILES_MAX || new Set(files).size !== files.length) throw bad()
  if (typeof b.text !== 'string' || (!b.text.trim() && !files.length)) throw bad()
  if (b.text.length > PHONE_TEXT_MAX) throw new Refuse(413, 'bad', T.tooBig)
  return { onceId: id(b.onceId, ONCE), roomId: id(b.roomId), text: b.text, ...(files.length ? { files: files.map((f) => id(f)) } : {}) }
}

export function fileReq(b: Obj): PhoneFileReq {
  const { name, kind, data } = b
  if ((kind !== 'image' && kind !== 'text') || typeof name !== 'string' || name.length > 1000) throw bad()
  if (typeof data !== 'string' || !data || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) throw bad()
  const bytes = Buffer.from(data, 'base64')
  // a '=' in the middle ends the decoding early
  if (bytes.length !== (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)) throw bad()
  if (bytes.length > PHONE_FILE_BYTES) throw new Refuse(413, 'bad', T.fileBig)
  return { roomId: id(b.roomId), fileId: id(b.fileId), name, kind, data: bytes }
}

const KINDS = ['tool', 'question', 'plan', 'external'] as const

export function answerReq(b: Obj): PhoneAnswerReq {
  const kind = KINDS.find((k) => k === b.kind)
  if (!kind || (b.decision !== 'allow' && b.decision !== 'deny')) throw bad()
  const out: PhoneAnswerReq = {
    onceId: id(b.onceId, ONCE),
    roomId: id(b.roomId),
    runId: id(b.runId),
    requestId: id(b.requestId),
    kind,
    decision: b.decision
  }
  if (b.seal !== undefined) out.seal = id(b.seal)
  if (b.answers !== undefined) {
    if (!isObj(b.answers) || kind !== 'question') throw bad()
    const list = Object.entries(b.answers)
    if (list.length > 20 || list.some(([k, v]) => k.length > 4000 || typeof v !== 'string' || v.length > PHONE_TEXT_MAX)) throw bad()
    if (b.decision === 'allow') out.answers = Object.fromEntries(list) as Record<string, string>
  }
  return out
}

export const stopReq = (b: Obj): PhoneStopReq => ({ onceId: id(b.onceId, ONCE), roomId: id(b.roomId), runId: id(b.runId) })

export function finishReq(b: Obj): PhoneAuthFinishReq {
  if (!isObj(b.response) || !isObj(b.response.response) || typeof b.response.id !== 'string') throw bad()
  return { id: id(b.id), response: b.response, name: typeof b.name === 'string' ? b.name : undefined }
}

/** the onceId in its header */
export const isOnce = (v: unknown): v is string => typeof v === 'string' && ONCE.test(v)

/** one line without control or direction-changing characters */
export function deviceName(v: unknown): string {
  const s = typeof v === 'string' ? v.slice(0, 200).replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim() : ''
  return [...s].slice(0, 40).join('').trim() || T.noName
}

// ---------- one-time ids ----------

export const ONCE_MAX = 1000
/** ids that came but never led to a valid request: only the latest ones are remembered */
export const ONCE_LOOSE_MAX = 200
const ONCE_AT_ONCE = 8

/** The same id again gets the first result, also while the first is still being worked on. One per login and kept as long as it:
 *  nothing is forgotten to make room, a full list refuses new things instead. */
export class Once {
  private seen = new Map<string, { sig: string; done: boolean; result: Promise<PhoneResult> }>()

  /** The switch number (PhoneStore.unaskedNo) under which each id first came, taken before the body is read: a repetition is still the old
   *  request, also when it overtakes the first one or nothing was done then. Only a new id is a new wish. */
  private began = new Map<string, { no: number; kept: boolean; using: number }>()
  private kept = 0

  /** keep() = it was a valid request. release() = this request is over; an id that was never kept does not count towards the limit. */
  reserve(onceId: string, no: number): { no: number; keep: () => void; release: () => void } {
    const mine = this.began.get(onceId) ?? { no, kept: false, using: 0 }
    if (!this.began.has(onceId)) {
      if (this.kept >= ONCE_MAX) throw new Refuse(429, 'blocked', T.onceFull)
      this.began.set(onceId, mine)
    }
    mine.using++
    return {
      no: mine.no,
      keep: () => {
        if (!mine.kept) this.kept++
        mine.kept = true
      },
      release: () => {
        mine.using--
        let loose = this.began.size - this.kept
        if (loose <= ONCE_LOOSE_MAX) return
        for (const [k, v] of this.began) {
          if (v.kept || v.using) continue
          this.began.delete(k)
          if (--loose <= ONCE_LOOSE_MAX) return
        }
      }
    }
  }

  run(onceId: string, what: unknown, fn: () => Promise<PhoneResult>): Promise<PhoneResult> {
    const sig = createHash('sha256').update(JSON.stringify(what)).digest('hex')
    const old = this.seen.get(onceId)
    if (old) {
      if (old.sig !== sig) throw new Refuse(409, 'bad', T.onceOther)
      return old.result
    }
    const open = [...this.seen.values()].filter((v) => !v.done).length
    if (this.seen.size >= ONCE_MAX) throw new Refuse(429, 'blocked', T.onceFull)
    if (open >= ONCE_AT_ONCE) throw new Refuse(429, 'busy', T.busy)
    const entry = { sig, done: false, result: null as unknown as Promise<PhoneResult> }
    this.seen.set(onceId, entry) // before fn runs: a second request cannot slip in
    entry.result = (async () => fn())()
      .catch((e): PhoneResult => {
        console.warn('[phoneLink] action failed:', (e as Error)?.message)
        return { ok: false, error: 'failed', message: T.failed }
      })
      .then((r) => {
        entry.done = true
        // 'login' / 'fresh' = nothing was done, only the login ended or was replaced meanwhile: the same id may try again
        if (!r.ok && (r.error === 'login' || r.error === 'fresh')) this.seen.delete(onceId)
        return r
      })
    return entry.result
  }
}

/** at most `max` in `ms` */
export class Limit {
  private hits: number[] = []
  private max: number
  private ms: number
  constructor(max: number, ms: number) {
    this.max = max
    this.ms = ms
  }
  full(now: number): boolean {
    this.hits = this.hits.filter((t) => Math.abs(now - t) < this.ms)
    return this.hits.length >= this.max
  }
  /** never keeps more than `max` times */
  hit(now: number): void {
    if (!this.full(now)) this.hits.push(now)
  }
}

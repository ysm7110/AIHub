// [cc/ext] The pipe between AI Hub and the Blender add-on (resources/blender-addon/aihub_link/protocol.py says the same).
// Blender makes a one-time code, the person gives it to AI Hub. AI Hub opens the pipe whose name follows from the code,
// proves FIRST that it knows the code, then Blender proves it. After that every message is numbered and signed with a key
// of this connection, one per direction. The code is never stored or logged. Not for the AI's relay (../pipe.ts).
// To CHANGE things a second key is made (../../../../resources/blender-addon/aihub_link/edit.py says the same):
// Diffie-Hellman group 14 with a commitment first and six digits the person compares on both screens.
// No electron here.
import { createHash, createHmac, getDiffieHellman, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'

const VERSION = 1
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_RE = new RegExp(`^[${ALPHABET}]{26}$`)
export const MAX_HANDSHAKE = 4096
export const MAX_TO_BLENDER = 1024 * 1024
export const MAX_FROM_BLENDER = 8 * 1024 * 1024
/** connections that may be proving themselves at the same time */
const MAX_PENDING = 4

/** what the person pasted, or null when it is not a code */
export function normalizeCode(text: unknown): string | null {
  if (typeof text !== 'string' || text.length > 200) return null
  const s = text.replace(/[\s-]/g, '').toUpperCase()
  return CODE_RE.test(s) ? s : null
}

export const mac = (key: string | Buffer, ...parts: string[]): Buffer => createHmac('sha256', key).update(parts.join('|'), 'utf8').digest()

export const pipeName = (code: string): string => `\\\\.\\pipe\\aihub-blender-${mac(code, 'aihub-blender/1 pipe').toString('hex').slice(0, 32)}`

/** a mark of a code that tells nothing about it, to know a used one again */
export const codeMark = (code: string): string => createHash('sha256').update(pipeName(code)).digest('hex')

const same = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b)

export function encodeFrame(key: Buffer, seq: number, message: unknown, limit: number): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  if (body.length > limit) throw new Error('message too long')
  const signed = Buffer.alloc(8 + body.length)
  signed.writeBigUInt64BE(BigInt(seq))
  body.copy(signed, 8)
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length)
  return Buffer.concat([head, signed, createHmac('sha256', key).update(signed).digest()])
}

// ---------- the second key ----------

/** bytes of a public value and of the shared one */
const DH_SIZE = 256

/** every part with its length (4 bytes, big end first); text as UTF-8 */
export function fields(...parts: (string | Buffer)[]): Buffer {
  return Buffer.concat(
    parts.flatMap((part) => {
      const raw = typeof part === 'string' ? Buffer.from(part, 'utf8') : part
      const length = Buffer.alloc(4)
      length.writeUInt32BE(raw.length)
      return [length, raw]
    })
  )
}

const padded = (v: Buffer): Buffer => (v.length >= DH_SIZE ? v : Buffer.concat([Buffer.alloc(DH_SIZE - v.length), v]))

export const commitment = (bPublic: Buffer): Buffer => createHash('sha256').update(fields('commit', bPublic)).digest()

/** what the first handshake said, as it went over the pipe */
export interface Bound {
  nc: string
  ns: string
  hello: Buffer
}

export interface EditKeys {
  digits: string
  toBlender: Buffer
  toApp: Buffer
}

export function editValues(z: Buffer, bound: Bound, c: Buffer, a: Buffer, b: Buffer): EditKeys {
  const t = createHash('sha256').update(fields(String(VERSION), 'app', 'blender', bound.nc, bound.ns, bound.hello, c, a, b)).digest()
  const of = (...parts: (string | Buffer)[]): Buffer => createHmac('sha256', z).update(fields(...parts)).digest()
  return { digits: String(of('sas', t).readBigUInt64BE(0) % 1_000_000n).padStart(6, '0'), toBlender: of('edit', 'a2b', t), toApp: of('edit', 'b2a', t) }
}

/** the app's half: its public value, and what follows from Blender's (null = not a value we take, or not what was promised) */
export function editExchange(): { a: Buffer; finish: (bound: Bound, c: Buffer, b: Buffer) => EditKeys | null } {
  const dh = getDiffieHellman('modp14')
  const a = padded(dh.generateKeys())
  const p = BigInt(`0x${dh.getPrime('hex')}`)
  return {
    a,
    finish: (bound, c, b) => {
      if (b.length !== DH_SIZE || !same(commitment(b), c)) return null
      const value = BigInt(`0x${b.toString('hex')}`)
      if (value < 2n || value > p - 2n) return null
      return editValues(padded(dh.computeSecret(b)), bound, c, a, b)
    }
  }
}

/** length(4) + number(8) + content + HMAC(32). Throws at any surprise: the connection is over then. */
export class Decoder {
  private seq = 0
  private parts: Buffer[] = []
  private size = 0
  private need = 12

  private key: Buffer
  private limit: number

  constructor(key: Buffer, limit: number) {
    this.key = key
    this.limit = limit
  }

  push(data: Buffer): void {
    this.parts.push(data)
    this.size += data.length
  }

  /** bytes that are not a message yet, or not looked at */
  get waiting(): number {
    return this.size
  }

  /** one message, or null. One at a time: the key may change between two */
  next(): { message: unknown } | null {
    // joined only when a whole message can be there: a large one comes in many pieces
    if (this.size < this.need) return null
    const buf = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
    this.parts = [buf]
    this.need = 12
    if (buf.length < 12) return null
    const size = buf.readUInt32BE(0)
    if (size > this.limit) throw new Error('message too long')
    const end = 12 + size + 32
    if (buf.length < end) {
      this.need = end
      return null
    }
    const signed = buf.subarray(4, 12 + size)
    if (signed.readBigUInt64BE(0) !== BigInt(this.seq) || !same(buf.subarray(12 + size, end), createHmac('sha256', this.key).update(signed).digest())) throw new Error('bad message')
    this.seq++
    this.parts = [buf.subarray(end)]
    this.size = buf.length - end
    return { message: JSON.parse(signed.subarray(8).toString('utf8')) }
  }
}

/** Blender counts as connected only when it is sent { welcome: true }: send that after checking the hello */
export interface BlenderSession {
  /** what Blender said about itself, not checked yet */
  hello: unknown
  /** what the second key is tied to */
  bound: Bound
  send: (message: unknown) => void
  /** from now on only the new keys, both numbers from 0. false = bytes of the old talk are left over: the connection is
   *  closed then. Call it while the last old message is being handled */
  rekey: (toBlender: Buffer, toApp: Buffer) => boolean
  /** set once; messages that came earlier are handed over at once */
  listen: (message: (m: unknown) => void, closed: () => void) => void
  close: () => void
}

export type PairFail = 'format' | 'taken' | 'timeout' | 'too-many' | 'failed'
export type Paired = { ok: true; session: BlenderSession } | { ok: false; why: PairFail }

export interface PairOptions {
  /** how long Blender is waited for */
  waitMs?: number
  handshakeMs?: number
  maxFails?: number
  signal?: AbortSignal
}

/** Opens the code's pipe and hands over the first connection that proves it knows the code; all others are cut off and
 *  nothing new gets in. */
export function pairBlender(input: string, options: PairOptions = {}): Promise<Paired> {
  const code = normalizeCode(input)
  if (!code) return Promise.resolve({ ok: false, why: 'format' })
  const { waitMs = 15_000, handshakeMs = 5000, maxFails = 20, signal } = options
  return new Promise((resolve) => {
    let secret = code
    const pending = new Set<Socket>()
    let fails = 0
    let over = false
    const server: Server = createServer()
    const end = (result: Paired, keep?: Socket): void => {
      if (over) return
      over = true
      secret = ''
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      server.close()
      for (const s of pending) if (s !== keep) s.destroy()
      pending.clear()
      resolve(result)
    }
    const abort = (): void => end({ ok: false, why: 'failed' })
    const timer = setTimeout(() => end({ ok: false, why: 'timeout' }), waitMs)
    signal?.addEventListener('abort', abort, { once: true })

    server.on('connection', (socket) => {
      socket.on('error', () => socket.destroy())
      if (over || pending.size >= MAX_PENDING) return void socket.destroy()
      pending.add(socket)
      let got = Buffer.alloc(0)
      let step: 0 | 1 = 0
      let nc = ''
      let ns = ''
      const failed = (): void => {
        if (over || !pending.delete(socket)) return
        socket.destroy()
        if (++fails >= maxFails) end({ ok: false, why: 'too-many' })
      }
      const slow = setTimeout(failed, handshakeMs)
      const read = (data: Buffer): void => {
        if (over) return
        got = Buffer.concat([got, data])
        const at = got.indexOf(10)
        if (at < 0 ? got.length > MAX_HANDSHAKE : at >= MAX_HANDSHAKE) return failed()
        if (at < 0) return
        const line = got.subarray(0, at).toString('utf8')
        const rest = got.subarray(at + 1)
        got = Buffer.alloc(0)
        let m: { v?: unknown; nc?: unknown; hello?: unknown; mac?: unknown }
        try {
          m = JSON.parse(line)
          if (!m || typeof m !== 'object') return failed()
        } catch {
          return failed()
        }
        if (step === 0) {
          // nothing may come before our proof
          if (m.v !== VERSION || typeof m.nc !== 'string' || !/^[0-9a-f]{64}$/.test(m.nc) || rest.length) return failed()
          nc = m.nc
          ns = randomBytes(32).toString('hex')
          step = 1
          socket.write(`${JSON.stringify({ ns, mac: mac(secret, 'app', String(VERSION), nc, ns).toString('hex') })}\n`)
          return
        }
        if (typeof m.hello !== 'string' || typeof m.mac !== 'string' || !/^[0-9a-f]{64}$/.test(m.mac)) return failed()
        if (!same(Buffer.from(m.mac, 'hex'), mac(secret, 'blender', String(VERSION), nc, ns, m.hello))) return failed()
        let hello: unknown
        try {
          hello = JSON.parse(m.hello)
        } catch {
          return failed()
        }
        clearTimeout(slow)
        socket.off('data', read)
        const session = open(socket, mac(secret, 'key', 'a2b', nc, ns), mac(secret, 'key', 'b2a', nc, ns), hello, { nc, ns, hello: Buffer.from(m.hello, 'utf8') }, rest)
        pending.delete(socket)
        end({ ok: true, session }, socket)
      }
      socket.on('data', read)
      socket.on('close', () => {
        clearTimeout(slow)
        failed()
      })
    })
    server.on('error', (e: NodeJS.ErrnoException) => end({ ok: false, why: e.code === 'EADDRINUSE' ? 'taken' : 'failed' }))
    // the default rights of the pipe: never readableAll / writableAll (a sandboxed command could connect then)
    server.listen(pipeName(code))
  })
}

function open(socket: Socket, toBlender: Buffer, toApp: Buffer, hello: unknown, bound: Bound, early: Buffer): BlenderSession {
  let decoder = new Decoder(toApp, MAX_FROM_BLENDER)
  let outKey = toBlender
  const queue: unknown[] = []
  let seq = 0
  let onMessage: ((m: unknown) => void) | null = null
  let onClosed: (() => void) | null = null
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    socket.destroy()
    onClosed?.()
  }
  const feed = (data: Buffer): void => {
    if (closed) return
    try {
      decoder.push(data)
      // `decoder` may be another one after a message
      for (let got = decoder.next(); got && !closed; got = decoder.next()) {
        if (onMessage) onMessage(got.message)
        else if (queue.push(got.message) > 32) throw new Error('too many')
      }
    } catch {
      close()
    }
  }
  socket.on('data', feed)
  socket.on('close', close)
  if (early.length) feed(early)
  return {
    hello,
    bound,
    send: (message) => {
      if (closed) return
      socket.write(encodeFrame(outKey, seq++, message, MAX_TO_BLENDER))
    },
    rekey: (nextToBlender, nextToApp) => {
      if (closed) return false
      if (decoder.waiting) {
        close()
        return false
      }
      outKey = nextToBlender
      seq = 0
      decoder = new Decoder(nextToApp, MAX_FROM_BLENDER)
      return true
    },
    listen: (message, done) => {
      onMessage = message
      onClosed = done
      for (const m of queue.splice(0)) message(m)
      if (closed) done()
    },
    close
  }
}

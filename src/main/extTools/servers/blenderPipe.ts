// [cc/ext] The pipe between AI Hub and the Blender add-on (resources/blender-addon/aihub_link/protocol.py says the same).
// Blender makes a one-time code, the person gives it to AI Hub. AI Hub opens the pipe whose name follows from the code,
// proves FIRST that it knows the code, then Blender proves it. After that every message is numbered and signed with a key
// of this connection, one per direction. The code is never stored or logged. Not for the AI's relay (../pipe.ts).
// No electron here.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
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

  feed(data: Buffer): unknown[] {
    this.parts.push(data)
    this.size += data.length
    const out: unknown[] = []
    // joined only when a whole message can be there: a large one comes in many pieces
    if (this.size < this.need) return out
    let buf = Buffer.concat(this.parts)
    for (;;) {
      this.need = 12
      if (buf.length < 12) break
      const size = buf.readUInt32BE(0)
      if (size > this.limit) throw new Error('message too long')
      this.need = 12 + size + 32
      if (buf.length < this.need) break
      const signed = buf.subarray(4, 12 + size)
      if (signed.readBigUInt64BE(0) !== BigInt(this.seq) || !same(buf.subarray(12 + size, this.need), createHmac('sha256', this.key).update(signed).digest())) throw new Error('bad message')
      this.seq++
      out.push(JSON.parse(signed.subarray(8).toString('utf8')))
      buf = buf.subarray(this.need)
    }
    this.parts = [buf]
    this.size = buf.length
    return out
  }
}

/** Blender counts as connected only when it is sent { welcome: true }: send that after checking the hello */
export interface BlenderSession {
  /** what Blender said about itself, not checked yet */
  hello: unknown
  send: (message: unknown) => void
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
        const session = open(socket, mac(secret, 'key', 'a2b', nc, ns), mac(secret, 'key', 'b2a', nc, ns), hello, rest)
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

function open(socket: Socket, toBlender: Buffer, toApp: Buffer, hello: unknown, early: Buffer): BlenderSession {
  const decoder = new Decoder(toApp, MAX_FROM_BLENDER)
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
      for (const m of decoder.feed(data)) {
        if (onMessage) onMessage(m)
        else if (queue.push(m) > 32) throw new Error('too many')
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
    send: (message) => {
      if (closed) return
      socket.write(encodeFrame(toBlender, seq++, message, MAX_TO_BLENDER))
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

// [cc/ext] The local pipe the relays connect to (Windows named pipe with a random name per app start; no network port).
// A connection is nothing until its first line is a ticket that opens; before that every other line closes it.
import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { refuseText, type ExtRefuse } from './gateCore'
import { MAX_AT_ONCE, type Reply } from './hub'
import { Lines, parseRelay, type GateMsg } from './wire'

/** a CLI asks for the tool list when it starts and after a change; more than this in a minute is no CLI any more */
const LISTS_A_MINUTE = 60
const HELLO_MS = 10_000
const MAX_CONNECTIONS = 64
/** answers a relay does not read pile up only this far (a full tool list is about 6 KB, a result at most ~160 KB) */
const MAX_WAITING_BYTES = 4 * 1024 * 1024

export interface PipeDeps<S> {
  redeem: (ticket: string) => S | null
  list: (s: S) => unknown[]
  call: (s: S, tool: string, args: unknown, signal: AbortSignal) => Promise<Reply>
}

export class ExtPipe<S extends { runId: string }> {
  readonly path: string
  private server: Server | null = null
  private open = new Map<Socket, S | null>()

  private d: PipeDeps<S>

  constructor(d: PipeDeps<S>) {
    this.d = d
    const name = `aihub-ext-${randomBytes(16).toString('hex')}`
    this.path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`)
  }

  start(): Promise<void> {
    if (this.server) return Promise.resolve()
    const server = createServer((s) => this.accept(s))
    server.maxConnections = MAX_CONNECTIONS
    this.server = server
    return new Promise((resolve, reject) => {
      server.once('error', (e) => {
        this.server = null
        reject(e)
      })
      server.listen(this.path, () => {
        server.on('error', () => undefined)
        server.unref()
        resolve()
      })
    })
  }

  private accept(sock: Socket): void {
    this.open.set(sock, null)
    const lines = new Lines()
    const calls = new Map<number, AbortController>()
    let session: S | null = null
    let last = 0
    let lists = 0
    let minute = 0
    const send = (m: GateMsg): void => {
      if (sock.destroyed) return
      if (sock.writableLength > MAX_WAITING_BYTES) return void sock.destroy()
      sock.write(`${JSON.stringify(m)}\n`)
    }
    const refuse = (id: number, reason: ExtRefuse): void => send({ t: 'refused', id, reason, text: refuseText(reason) })
    const timer = setTimeout(() => !session && sock.destroy(), HELLO_MS)
    sock.on('error', () => undefined)
    sock.on('close', () => {
      clearTimeout(timer)
      this.open.delete(sock)
      for (const c of calls.values()) c.abort() // waiting cards are taken back
    })
    sock.on('data', (chunk: Buffer) => {
      const got = lines.push(chunk)
      if (!got) return void sock.destroy()
      for (const line of got) {
        if (sock.destroyed) return
        const m = parseRelay(line)
        if (!m) return void sock.destroy()
        if (!session) {
          session = m.t === 'hello' ? this.d.redeem(m.ticket) : null
          if (!session) return void sock.destroy()
          clearTimeout(timer)
          this.open.set(sock, session)
          send({ t: 'ready' })
          continue
        }
        if (m.t === 'hello') return void sock.destroy()
        if (m.t === 'list') {
          const now = Math.floor(Date.now() / 60_000)
          if (now !== minute) lists = 0
          minute = now
          if (++lists > LISTS_A_MINUTE) return void sock.destroy()
          send({ t: 'tools', tools: this.d.list(session) })
        } else if (m.t === 'cancel') calls.get(m.id)?.abort()
        else {
          if (m.id <= last) {
            refuse(m.id, 'bad-call') // the same number again
            continue
          }
          last = m.id
          if (calls.size >= MAX_AT_ONCE) {
            refuse(m.id, 'too-many')
            continue
          }
          const id = m.id
          const ctl = new AbortController()
          calls.set(id, ctl)
          void this.d.call(session, m.tool, m.args, ctl.signal).then(
            (r) => {
              calls.delete(id)
              send(r.ok ? { t: 'result', id, text: r.text, isError: r.isError } : { t: 'refused', id, reason: r.reason, text: r.text })
            },
            () => {
              calls.delete(id)
              refuse(id, 'not-connected')
            }
          )
        }
      }
    })
  }

  /** the tool list of this run is another one now (a plan was approved) */
  toolsChanged(runId: string): void {
    for (const [sock, s] of this.open) if (s?.runId === runId) sock.write(`${JSON.stringify({ t: 'changed' } satisfies GateMsg)}\n`)
  }

  closeRun(runId: string): void {
    for (const [sock, s] of [...this.open]) if (s?.runId === runId) sock.destroy()
  }

  dispose(): void {
    for (const sock of [...this.open.keys()]) sock.destroy()
    this.server?.close()
    this.server = null
  }
}

// [cc/ext] A small MCP client over stdio (newline-delimited JSON-RPC 2.0): starts ONE program without a shell, talks to
// it and ends it. No electron here, so it can be tried without the app.
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

/** a single answer longer than this ends the connection (a huge scene; the gate cuts what the AI gets much shorter) */
const BUFFER_MAX = 64 * 1024 * 1024
const PROTOCOL = '2025-06-18'
/** after stdin is closed, how long the program may take to end by itself */
const END_MS = 2000

export interface McpAnswer {
  text: string
  isError: boolean
  /** as they came: whoever uses one checks it first */
  pictures?: { data: string; mimeType: string }[]
}

/** lost = the program ended or did not answer in time: what it did with the request is not known */
export class LinkLost extends Error {}
/** … because it did not answer in time (asking the same again would only take as long again) */
export class LinkSlow extends LinkLost {}
/** nothing was sent: this connection is over */
export class NotSent extends Error {}

type Waiter = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

export class StdioClient {
  private child: ChildProcess
  private waiting = new Map<number, Waiter>()
  private seq = 0
  private buf = ''
  /** nothing is sent or answered any more (the process itself may still run: exited) */
  private gone = false
  private exited = false
  onExit: () => void = () => undefined
  /** the server tells something by itself (e.g. its tool list changed) */
  onNotice: (method: string) => void = () => undefined
  /** the process is really over (its exe file is free again), not only given up on */
  readonly ended: Promise<void>

  constructor(exe: string, args: readonly string[], opts: { cwd: string; env: Record<string, string> }) {
    if (/\.(cmd|bat)$/i.test(exe)) throw new Error('a script file is not started (it would need a shell)')
    this.child = spawn(exe, [...args], { cwd: opts.cwd, env: opts.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const child = this.child
    this.ended = new Promise((r) => {
      const over = (): void => {
        this.exited = true
        r()
      }
      child.once('exit', over)
      child.on('error', () => child.pid === undefined && over()) // it never started
    })
    const dec = new StringDecoder('utf8')
    this.child.stdout?.on('data', (d: Buffer) => this.feed(dec.write(d)))
    // a broken input is not the end of the process: that one is ended for certain
    this.child.stdin?.on('error', () => this.kill())
    this.child.on('error', () => this.end())
    this.child.on('exit', () => this.end())
  }

  get alive(): boolean {
    return !this.gone
  }
  get pid(): number | undefined {
    return this.child.pid
  }

  private end(): void {
    if (this.gone) return
    this.gone = true
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer)
      w.reject(new LinkLost('ended'))
    }
    this.waiting.clear()
    this.onExit()
  }

  private write(o: unknown): void {
    if (!this.gone) this.child.stdin?.write(`${JSON.stringify(o)}\n`)
  }

  private feed(s: string): void {
    this.buf += s
    if (this.buf.length > BUFFER_MAX) return this.kill()
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      let m: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } }
      try {
        m = JSON.parse(line) as typeof m
      } catch {
        continue // a banner line
      }
      if (!m || typeof m !== 'object') continue
      if (typeof m.method === 'string') {
        // the server asks something: only ping is answered
        if (m.id !== undefined) this.write({ jsonrpc: '2.0', id: m.id, ...(m.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'not supported' } }) })
        else this.onNotice(m.method)
        continue
      }
      const w = typeof m.id === 'number' ? this.waiting.get(m.id) : undefined
      if (!w) continue
      this.waiting.delete(m.id as number)
      clearTimeout(w.timer)
      if ('error' in m && m.error) w.reject(new Error(typeof m.error.message === 'string' ? m.error.message.slice(0, 500) : 'error'))
      // neither an error nor a result: what happened is not known
      else if (!m.result || typeof m.result !== 'object') w.reject(new LinkLost('no result'))
      else w.resolve(m.result)
    }
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.gone) return Promise.reject(new NotSent('ended'))
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new LinkSlow('timeout'))
      }, timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async open(timeoutMs: number): Promise<unknown[]> {
    await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'ai-hub', version: '1' } }, timeoutMs)
    this.write({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return this.tools(timeoutMs)
  }

  async tools(timeoutMs: number): Promise<unknown[]> {
    const tools: unknown[] = []
    let cursor: unknown
    for (let page = 0; page < 20; page++) {
      const r = (await this.request('tools/list', cursor ? { cursor } : {}, timeoutMs)) as { tools?: unknown; nextCursor?: unknown } | null
      if (Array.isArray(r?.tools)) tools.push(...r.tools)
      cursor = r?.nextCursor
      if (!cursor) break
    }
    return tools
  }

  /** Text parts and pictures (anything else is left out). */
  async call(name: string, args: unknown, timeoutMs: number): Promise<McpAnswer> {
    const r = (await this.request('tools/call', { name, arguments: args }, timeoutMs)) as { content?: unknown; isError?: unknown }
    // an answer without the parts every tool result has is no answer: a change must not count as done
    const parts = r.content as ({ type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown } | null)[]
    const isPart = (p: (typeof parts)[number]): boolean => !!p && typeof p === 'object' && typeof p.type === 'string' && (p.type !== 'text' || typeof p.text === 'string')
    if (!Array.isArray(parts) || !parts.length || !parts.every(isPart) || (r.isError !== undefined && typeof r.isError !== 'boolean')) throw new LinkLost('no tool result')
    const text = parts
      .flatMap((p) => (p?.type === 'text' ? [p.text as string] : []))
      .filter(Boolean)
      .join('\n')
    const pictures = parts.flatMap((p) => (p?.type === 'image' && typeof p.data === 'string' && typeof p.mimeType === 'string' ? [{ data: p.data, mimeType: p.mimeType }] : []))
    return { text, isError: r.isError === true, ...(pictures.length ? { pictures } : {}) }
  }

  /** Ends politely (the program sees its input close), then for certain. */
  close(): void {
    if (this.exited) return
    if (this.gone) return this.kill()
    this.child.stdin?.end()
    setTimeout(() => this.kill(), END_MS).unref()
  }

  kill(): void {
    if (!this.exited) this.child.kill()
    this.end()
  }
}

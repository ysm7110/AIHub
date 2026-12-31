// [phoneLink] The entrance itself: plain HTTP on 127.0.0.1, reached only through Tailscale's own HTTPS (./tailscale.ts).
// Order of every request: Host + account -> known address -> origin, JSON -> login -> token -> body -> login again -> fresh -> rooms -> login again.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  PHONE_FILE_MS,
  PHONE_LOGIN_MS,
  PHONE_ONCE_HEADER,
  PHONE_ROUTES,
  PHONE_TOKEN_HEADER,
  type PhoneError,
  type PhoneResult,
  type PhoneRoomsPort,
  type PhoneRoute
} from '../../shared/phoneApi'
import type { Login, PhoneAuth } from './auth'
import { answerReq, BODY_MAX, COOKIE, cookieOf, FILE_BODY_MAX, fileReq, finishReq, headOk, isId, isJson, isOnce, Limit, parseBody, routeOf, sendReq, stopReq } from './core'
import type { PhoneDeed, PhoneLog } from './log'
import type { PageFile } from './page'
import { Refuse, T } from './text'

const AT_ONCE = 16
const BODY_MS = 10_000
/** files on their way at the same time, and in ten minutes */
const FILES_AT_ONCE = 2
const FILES_MAX = 60
const FILES_MS = 10 * 60_000
/** the phone is told "still working"; the same onceId gets the result later */
const WAIT_MS = 45_000

const HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store'
}

export interface ServerDeps {
  host: string
  account: string
  auth: PhoneAuth
  rooms: PhoneRoomsPort
  unasked: () => boolean
  /** goes up each time that switch is turned */
  unaskedNo: () => number
  log: PhoneLog
  files: Map<string, PageFile>
  now: () => number
}

/** what was fixed for this onceId before the body came (./core.ts Once.reserve) */
interface Place {
  onceId: string
  no: number
  keep: () => void
}

interface Reply {
  body: unknown
  cookie?: string
}

export class PhoneServer {
  private d: ServerDeps
  private server: Server
  private working = 0
  private filesNow = 0
  private filesLately = new Limit(FILES_MAX, FILES_MS)
  /** the port is ours, but nobody is answered: before every check of the opening is done, and while closing */
  private state: 'waiting' | 'open' | 'closed' = 'waiting'

  constructor(d: ServerDeps) {
    this.d = d
    this.server = createServer(
      // requestTimeout is for the slowest one, a file. Every other body has BODY_MS (readBody), one nobody reads too (send)
      { maxHeaderSize: 16 * 1024, headersTimeout: 10_000, requestTimeout: PHONE_FILE_MS + 10_000, connectionsCheckingInterval: 5000, keepAliveTimeout: 120_000 },
      (q, r) => void this.handle(q, r)
    )
    this.server.maxConnections = 64
    this.server.on('clientError', (_e, sock) => sock.destroy())
  }

  /** rejects with the system's error (EADDRINUSE = the port is taken) */
  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        this.server.off('error', reject)
        this.server.on('error', (e) => console.warn('[phoneLink] entrance:', e.message))
        resolve()
      })
    })
  }

  /** The connection was checked to the end: from now on requests are answered. */
  admit(): void {
    if (this.state === 'waiting') this.state = 'open'
  }

  /** Everybody is out and every request is refused, but the port stays ours: nobody else can answer in its place. */
  refuse(): void {
    this.state = 'closed'
    this.d.auth.close()
  }

  close(): void {
    this.refuse()
    this.server.close()
    this.server.closeAllConnections()
  }

  private send(q: IncomingMessage, r: ServerResponse, status: number, type: string, body: string | Buffer, more: Record<string, string> = {}): void {
    if (r.headersSent || r.destroyed) return
    if (!q.complete) {
      r.shouldKeepAlive = false // refused before the body was read: nothing more is taken from this connection
      q.resume()
      const cut = setTimeout(() => !q.complete && q.socket.destroy(), BODY_MS)
      q.once('close', () => clearTimeout(cut))
    }
    r.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...more })
    r.end(body)
  }

  private json(q: IncomingMessage, r: ServerResponse, status: number, body: unknown, cookie?: string): void {
    this.send(q, r, status, 'application/json; charset=utf-8', JSON.stringify(body), cookie === undefined ? {} : { 'Set-Cookie': cookie })
  }

  private async handle(q: IncomingMessage, r: ServerResponse): Promise<void> {
    let counted = false
    try {
      if (this.state !== 'open') throw new Refuse(503, 'blocked', this.state === 'waiting' ? T.preparing : T.closing)
      if (!headOk(q, this.d.host, this.d.account)) throw new Refuse(403, 'blocked', T.refused)
      const url = q.url ?? ''
      const cut = url.indexOf('?')
      const path = cut < 0 ? url : url.slice(0, cut)
      if (q.method === 'GET' && cut < 0) {
        const f = this.d.files.get(path)
        if (f) return this.send(q, r, 200, f.type, f.body, path === '/' ? {} : { 'Cache-Control': 'private, max-age=86400, immutable' })
      }
      const route = routeOf(q.method, path)
      if (!route || (cut >= 0 && route !== 'GET /api/room' && route !== 'GET /api/card')) throw new Refuse(404, 'bad', T.notFound)
      const site = q.headers['sec-fetch-site']
      if (site !== undefined && site !== 'same-origin') throw new Refuse(403, 'blocked', T.refused)
      if (this.working >= AT_ONCE) throw new Refuse(429, 'busy', T.busy)
      this.working++
      counted = true
      const reply = await this.answer(q, route, cut < 0 ? '' : url.slice(cut + 1))
      this.json(q, r, 200, reply.body, reply.cookie)
    } catch (e) {
      const no = e instanceof Refuse ? e : new Refuse(500, 'failed', T.failed)
      if (no !== e) console.warn('[phoneLink] request failed:', (e as Error)?.message)
      const body: { ok: false } & PhoneError = { ok: false, error: no.error, message: no.message }
      this.json(q, r, no.status, body)
    } finally {
      if (counted) this.working--
    }
  }

  private async answer(q: IncomingMessage, route: PhoneRoute, query: string): Promise<Reply> {
    const { auth } = this.d
    const post = q.method === 'POST'
    if (post) {
      if (q.headers.origin !== `https://${this.d.host}`) throw new Refuse(403, 'blocked', T.refused)
      if (!isJson(q.headers['content-type']) || q.headers['content-encoding'] !== undefined) throw new Refuse(415, 'bad', T.badRequest)
    }
    const login = auth.find(cookieOf(q.headers.cookie))
    if (PHONE_ROUTES[route].login && !login) throw new Refuse(401, 'login', T.login)
    if (post && !auth.tokenOk(login, q.headers[PHONE_TOKEN_HEADER])) throw new Refuse(403, 'login', T.login)
    if (login && route === 'POST /api/file') {
      // before any of it is read
      if (this.filesNow >= FILES_AT_ONCE) throw new Refuse(429, 'busy', T.fileBusy)
      if (this.filesLately.full(this.d.now())) throw new Refuse(429, 'busy', T.fileMany)
      this.filesLately.hit(this.d.now())
      this.filesNow++
      const no = this.d.unaskedNo()
      try {
        return await this.go(q, route, query, login, undefined, no)
      } finally {
        this.filesNow--
      }
    }
    if (!login || (route !== 'POST /api/send' && route !== 'POST /api/answer' && route !== 'POST /api/stop')) return this.go(q, route, query, login)
    const onceId = q.headers[PHONE_ONCE_HEADER]
    if (!isOnce(onceId)) throw new Refuse(400, 'bad', T.badRequest)
    const place = login.once.reserve(onceId, this.d.unaskedNo())
    try {
      return await this.go(q, route, query, login, { onceId, no: place.no, keep: place.keep })
    } finally {
      place.release()
    }
  }

  private async go(q: IncomingMessage, route: PhoneRoute, query: string, login: Login | null, place?: Place, began?: number): Promise<Reply> {
    const { auth } = this.d
    const body = q.method === 'POST' ? parseBody(await (route === 'POST /api/file' ? readBody(q, FILE_BODY_MAX, PHONE_FILE_MS, T.fileBig) : readBody(q))) : {}
    if (place && body.onceId !== place.onceId) throw new Refuse(400, 'bad', T.badRequest)
    // the body may have taken its time
    if (login && !auth.alive(login)) throw new Refuse(401, 'login', T.login)
    if (PHONE_ROUTES[route].fresh && !(login && auth.fresh(login))) throw new Refuse(401, 'fresh', T.fresh)

    // like underSwitch: turned while the file was on its way
    if (began !== undefined && this.d.unaskedNo() !== began) throw new Refuse(409, 'blocked', T.switched)

    if (!login || !PHONE_ROUTES[route].login) return this.enter(route, body, login)
    const reply = await this.inside(route, body, query, login, place)
    if (route !== 'POST /api/logout' && !auth.alive(login)) throw new Refuse(401, 'login', T.login)
    return reply
  }

  /** addresses that work without a login; no room data here */
  private async enter(route: PhoneRoute, body: Record<string, unknown>, login: Login | null): Promise<Reply> {
    const { auth } = this.d
    switch (route) {
      case 'GET /api/state':
        return { body: auth.state(login) }
      case 'POST /api/register/start':
        return { body: await auth.registerStart(body.code, login) }
      case 'POST /api/login/start':
        return { body: await auth.loginStart(login) }
      case 'POST /api/register/finish':
      case 'POST /api/login/finish': {
        const req = finishReq(body)
        const r = await (route === 'POST /api/login/finish' ? auth.loginFinish(req, login) : auth.registerFinish(req, login))
        const left = Math.max(0, Math.floor((r.login.until - this.d.now()) / 1000))
        return { body: auth.state(r.login), cookie: cookieLine(r.cookie, Math.min(left, PHONE_LOGIN_MS / 1000)) }
      }
      default:
        throw new Refuse(404, 'bad', T.notFound)
    }
  }

  private async inside(route: PhoneRoute, body: Record<string, unknown>, query: string, login: Login, place?: Place): Promise<Reply> {
    const { auth, rooms } = this.d
    const no = place?.no ?? this.d.unaskedNo()
    const unasked = this.d.unasked()
    switch (route) {
      case 'GET /api/rooms':
        return { body: rooms.list(unasked) }
      case 'GET /api/room': {
        const p = [...new URLSearchParams(query)]
        if (p.length !== 1 || p[0][0] !== 'id' || !isId(p[0][1])) throw new Refuse(400, 'bad', T.badRequest)
        const view = rooms.view(p[0][1], unasked)
        if (!view) throw new Refuse(404, 'gone', T.gone)
        return { body: view }
      }
      case 'GET /api/card': {
        const p = [...new URLSearchParams(query)]
        if (p.length !== 3 || ['id', 'run', 'request'].some((k, i) => p[i][0] !== k || !isId(p[i][1]))) throw new Refuse(400, 'bad', T.badRequest)
        const card = rooms.card(p[0][1], p[1][1], p[2][1], unasked)
        if (!card) throw new Refuse(404, 'gone', T.gone)
        return { body: card }
      }
      case 'POST /api/logout': {
        this.note(login, auth.device(login)?.name ?? '', 'logout', true)
        auth.drop(login)
        return { body: auth.state(null), cookie: cookieLine('', 0) }
      }
      case 'POST /api/file':
        return { body: rooms.addFile(fileReq(body), unasked, this.holds(login, no, false)) }
      case 'POST /api/send': {
        const req = sendReq(body)
        place?.keep()
        return this.act(login, route, req, 'send', this.underSwitch(no, () => rooms.send(req, unasked, this.holds(login, no, true))))
      }
      case 'POST /api/answer': {
        const req = answerReq(body)
        place?.keep()
        if (req.decision !== 'deny' && !auth.fresh(login)) throw new Refuse(401, 'fresh', T.fresh)
        const what: PhoneDeed = req.decision === 'deny' ? 'deny' : req.kind === 'question' ? 'answer' : req.kind === 'plan' ? 'plan' : 'allow'
        return this.act(login, route, req, what, this.underSwitch(no, () => rooms.answer(req, unasked, this.holds(login, no, req.decision !== 'deny'))))
      }
      case 'POST /api/stop': {
        const req = stopReq(body)
        place?.keep()
        return this.act(login, route, req, 'stop', () => rooms.stop(req))
      }
      default:
        throw new Refuse(404, 'bad', T.notFound)
    }
  }

  /** Asked by the rooms right before anything really happens: is all that let this request in still so? Once no, always no. */
  private holds(login: Login, no: number, fresh: boolean): () => boolean {
    let held = true
    return () => (held &&= this.state === 'open' && this.d.auth.alive(login) && this.d.unaskedNo() === no && (!fresh || this.d.auth.fresh(login)))
  }

  /** The switch was turned since this request first came: not done, and that is its result for good (unlike 'login' / 'fresh', see Once). */
  private underSwitch(no: number, fn: () => Promise<PhoneResult>): () => Promise<PhoneResult> {
    const turned: PhoneResult = { ok: false, error: 'blocked', message: T.switched }
    return async () => {
      if (this.d.unaskedNo() !== no) return turned
      const r = await fn()
      return !r.ok && (r.error === 'login' || r.error === 'fresh') && this.d.unaskedNo() !== no ? turned : r
    }
  }

  private async act(login: Login, route: PhoneRoute, req: { onceId: string; roomId: string }, what: PhoneDeed, fn: () => Promise<PhoneResult>): Promise<Reply> {
    this.d.auth.touch(login)
    const device = this.d.auth.device(login)?.name ?? '' // now: it may be removed before the result
    const result = login.once.run(req.onceId, [route, req], async () => {
      let ok = false
      try {
        const r = await fn()
        ok = r.ok
        return r
      } finally {
        this.note(login, device, what, ok, req.roomId)
      }
    })
    let timer: NodeJS.Timeout | undefined
    const slow = new Promise<PhoneResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: 'slow', message: T.slow }), WAIT_MS)
    })
    try {
      return { body: await Promise.race([result, slow]) }
    } finally {
      clearTimeout(timer)
    }
  }

  private note(login: Login, device: string, what: PhoneDeed, ok: boolean, roomId?: string): void {
    let room: string | undefined
    try {
      room = roomId ? this.d.rooms.list(this.d.unasked()).find((x) => x.id === roomId)?.name : undefined
    } catch {
      /* the id is enough */
    }
    this.d.log.add({ at: this.d.now(), deviceId: login.deviceId, device, what, ok, roomId, room })
  }
}

const cookieLine = (value: string, seconds: number): string =>
  `${COOKIE}=${value}; Max-Age=${seconds}; Path=/; Secure; HttpOnly; SameSite=Strict`

function readBody(q: IncomingMessage, most = BODY_MAX, ms = BODY_MS, tooBig: string = T.tooBig): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(q.headers['content-length'] ?? 0) > most) return reject(new Refuse(413, 'bad', tooBig))
    const parts: Buffer[] = []
    let size = 0
    const end = (e?: Refuse): void => {
      clearTimeout(timer)
      q.off('data', take)
      if (e) reject(e)
      else resolve(Buffer.concat(parts))
    }
    const take = (b: Buffer): void => {
      size += b.length
      if (size > most) return end(new Refuse(413, 'bad', tooBig))
      parts.push(b)
    }
    const timer = setTimeout(() => end(new Refuse(408, 'bad', T.badRequest)), ms)
    q.on('data', take)
    q.once('end', () => end())
    q.once('error', () => end(new Refuse(400, 'bad', T.badRequest)))
    q.once('close', () => end(new Refuse(400, 'bad', T.badRequest)))
  })
}

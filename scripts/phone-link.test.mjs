// "폰에서 방 쓰기"의 입구 시험, 앱·Tailscale·네트워크 없이(가짜 tailscale, 가짜 방, 진짜 HTTP·진짜 본인 확인 서명): node scripts/phone-link.test.mjs
import assert from 'node:assert/strict'
import { ChildProcess, spawn } from 'node:child_process'
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const hooks = registerHooks({ resolve: (id, c, next) => next(id.startsWith('.') && !c.parentURL?.includes('/node_modules/') && !/\.[a-z]+$/i.test(id) ? id + '.ts' : id, c) })
const [core, { PhoneStore }, { PhoneLog }, { loadPage }, { PhoneLink }, { Tailscale }, tsCore, { T }] = await Promise.all(
  ['core', 'store', 'log', 'page', 'link', 'tailscale', 'tailscaleCore', 'text'].map((f) => import(`../src/main/phoneLink/${f}.ts`))
)
hooks.deregister()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// this file started again as "the app" that will be killed
if (process.argv[2] === '--hold') {
  const s = new Tailscale(process.execPath, [process.argv[3], process.argv[4]]).serve('pc.example.ts.net', Number(process.argv[5]))
  console.log(`ready:${await s.ready}`)
  setInterval(() => {}, 1000)
  await new Promise(() => {})
}

console.warn = () => {} // refusals are logged there
const HOST = 'pc.example.ts.net'
const ME = 'me@example.com'
const ORIGIN = `https://${HOST}`
const dir = mkdtempSync(join(tmpdir(), 'aihub-phone-'))
let count = 0
const only = process.env.PHONE_TEST // part of a name: run just those
const test = async (name, fn) => {
  if (only && !name.includes(only)) return
  await fn()
  count++
  console.log(`ok ${name}`)
}

// ---------- 가짜 tailscale: 상태는 파일 하나, 앞쪽 serve 는 그 프로세스가 살아 있는 동안만 있음(진짜와 같은 모양) ----------
const fake = join(dir, 'fake.mjs')
writeFileSync(
  fake,
  `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const [file, ...a] = process.argv.slice(2)
appendFileSync(file + '.args', JSON.stringify(a) + '\\n')
const s = JSON.parse(readFileSync(file, 'utf8'))
const alive = (p) => { try { process.kill(Number(p), 0); return true } catch { return false } }
if (a[0] === 'status') console.log(JSON.stringify(s.status))
else if (a[0] === 'serve' && a[1] === 'status') {
  const c = s.serve ?? {}
  let fg = {}
  try { fg = JSON.parse(readFileSync(file + '.fg', 'utf8')) } catch {}
  const live = Object.fromEntries(Object.entries(fg).filter(([p]) => s.sticky || alive(p)))
  console.log(JSON.stringify(Object.keys(live).length || c.Foreground ? { ...c, Foreground: { ...c.Foreground, ...live } } : c))
} else if (a[0] === 'serve') {
  if (s.refuse) { console.error('listener already exists for port 443'); process.exit(1) }
  const host = s.status.Self.DNSName.slice(0, -1)
  writeFileSync(file + '.fg', JSON.stringify({ [process.pid]: { TCP: { 443: { HTTPS: true } }, Web: { [host + ':443']: { Handlers: { '/': { Proxy: a.at(-1) } } } } } }))
  setInterval(() => {}, 1000)
}
`
)
const status = (more = {}) => ({
  BackendState: 'Running',
  Self: { DNSName: `${HOST}.`, UserID: 7 },
  User: { 7: { LoginName: ME } },
  CurrentTailnet: { MagicDNSEnabled: true },
  CertDomains: [HOST],
  ...more
})
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

const page = join(dir, 'renderer')
mkdirSync(join(page, 'phone-assets'), { recursive: true })
mkdirSync(join(page, 'assets'))
writeFileSync(join(page, 'phone.html'), '<!doctype html><title>phone</title>')
writeFileSync(join(page, 'index.html'), 'APP')
writeFileSync(join(page, 'assets', 'app.js'), 'APP')
writeFileSync(join(page, 'phone-assets', 'a-1.js'), 'PHONE')
writeFileSync(join(page, 'phone-assets', 'a-1.js.map'), 'MAP')

let n = 0
async function make(more = {}) {
  const base = join(dir, `t${++n}`)
  mkdirSync(base)
  const tsFile = join(base, 'ts.json')
  const world = { status: status(), serve: {} }
  const save = () => writeFileSync(tsFile, JSON.stringify(world))
  save()
  const clock = { add: 0 }
  const calls = []
  const rooms = {
    hold: null,
    list: (unasked) => [{ id: 'r1', name: '방 하나', engine: 'claude', folder: 'x', state: 'idle', updatedAt: 1, open: true, unasked }],
    view: (id) => (id === 'r1' ? { room: { id }, messages: [], more: false, live: '', runId: null, cards: [], canSend: true } : null),
    card: (id, run, request) => (id === 'r1' && run === 'run1' && request === 'q1' ? { requestId: 'q1', detail: '전부' } : null),
    act: async (what, req, unasked, alive) => {
      calls.push([what, req, unasked])
      rooms.alive = alive
      if (rooms.hold) await rooms.hold
      if (rooms.obey && alive && !alive()) return { ok: false, error: 'login', message: '' } // as phoneRooms.ts does
      if (rooms.boom) throw new Error('secret detail')
      return { ok: true }
    },
    addFile: (req, unasked, alive) => (calls.push(['file', req, unasked]), alive() ? { ok: true } : { ok: false, error: 'login', message: '' }),
    send: (r, u, a) => rooms.act('send', r, u, a),
    answer: (r, u, a) => rooms.act('answer', r, u, a),
    stop: (r) => rooms.act('stop', r)
  }
  const port = more.port ?? (await freePort())
  const file = join(base, 'phone-devices.json')
  const told = []
  const build = () =>
    new PhoneLink({
      port, rooms, store: new PhoneStore(file), log: new PhoneLog(join(base, 'log.jsonl')), tailscale: new Tailscale(process.execPath, [fake, tsFile], more.goneMs),
      page: () => loadPage(page), changed: (s) => told.push(s), now: () => Date.now() + clock.add, againMs: [200], ...more.deps
    })
  const w = { base, tsFile, world, save, clock, calls, rooms, port, file, told, build, link: build() }
  w.on = () => w.link.on(ORIGIN, ME)
  w.log = () => readFileSync(join(base, 'log.jsonl'), 'utf8')
  return w
}

const HEAD = { host: HOST, 'tailscale-user-login': ME }
function raw(port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, async (r) => {
      let text = ''
      for await (const c of r) text += c
      let json = null
      try { json = JSON.parse(text) } catch { /* a file */ }
      resolve({ status: r.statusCode, headers: r.headers, text, json })
    })
    q.on('error', reject)
    q.end(body)
  })
}

/** a phone: cookie, token, and a real P-256 key that signs as a passkey does */
const cbor = (v) => {
  const head = (major, len) => (len < 24 ? Buffer.from([(major << 5) | len]) : len < 256 ? Buffer.from([(major << 5) | 24, len]) : Buffer.from([(major << 5) | 25, len >> 8, len & 255]))
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v])
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
}
const sha = (b) => createHash('sha256').update(b).digest()
const b64 = (b) => Buffer.from(b).toString('base64url')
class Phone {
  constructor(w) {
    this.w = w
    this.cookie = ''
    this.token = ''
    this.keyId = randomBytes(16)
    this.pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  }
  get(path, headers = {}) {
    return raw(this.w.port, 'GET', path, { ...HEAD, ...(this.cookie ? { cookie: this.cookie } : {}), ...headers })
  }
  async post(path, body = {}, headers = {}) {
    const h = { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': this.token, 'x-aihub-once': body?.onceId ?? 'once-0000', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers }
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k]
    const r = await raw(this.w.port, 'POST', path, h, typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
    const c = r.headers['set-cookie']?.[0]
    if (c) this.cookie = c.split(';')[0]
    if (r.json?.token) this.token = r.json.token
    return r
  }
  async state() {
    const r = await this.get('/api/state')
    this.token = r.json.token
    return r.json
  }
  auth(flags, extra = Buffer.alloc(0)) {
    return Buffer.concat([sha(this.rp ?? HOST), Buffer.from([flags, 0, 0, 0, 0]), extra])
  }
  client(type, challenge) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin ?? ORIGIN, crossOrigin: false }))
  }
  create(options, uv = true) {
    const jwk = this.pair.publicKey.export({ format: 'jwk' })
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]))
    const authData = this.auth(uv ? 0x45 : 0x41, Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.keyId.length]), this.keyId, cose]))
    return {
      id: b64(this.keyId), rawId: b64(this.keyId), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64(this.client('webauthn.create', options.challenge)), attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))), transports: ['internal', 'made-up'] }
    }
  }
  sign(options, uv = true) {
    const authenticatorData = this.auth(uv ? 0x05 : 0x01)
    const clientData = this.client('webauthn.get', options.challenge)
    return {
      id: b64(this.keyId), rawId: b64(this.keyId), type: 'public-key', clientExtensionResults: {},
      response: { authenticatorData: b64(authenticatorData), clientDataJSON: b64(clientData), signature: b64(createSign('sha256').update(Buffer.concat([authenticatorData, sha(clientData)])).sign(this.pair.privateKey)) }
    }
  }
  async register(name = '내 폰') {
    await this.state()
    const { code } = this.w.link.code()
    const s = await this.post('/api/register/start', { code })
    assert.equal(s.status, 200, s.text)
    return this.post('/api/register/finish', { id: s.json.id, response: this.create(s.json.options), name })
  }
  async login() {
    await this.state()
    const s = await this.post('/api/login/start')
    assert.equal(s.status, 200, s.text)
    return this.post('/api/login/finish', { id: s.json.id, response: this.sign(s.json.options) })
  }
}
const no = (r, status, error) => assert.deepEqual([r.status, r.json?.error], [status, error], r.text)
const opened = async (more) => {
  const w = await make(more)
  assert.deepEqual(await w.on(), { ok: true })
  w.phone = new Phone(w)
  return w
}
const inside = async (more) => {
  const w = await opened(more)
  const r = await w.phone.register()
  assert.equal(r.status, 200, r.text)
  return w
}
const send = (onceId = 'once-0001', text = '안녕') => ({ onceId, roomId: 'r1', text })
const answer = (more = {}) => ({ onceId: 'once-0002', roomId: 'r1', runId: 'run1', requestId: 'q1', kind: 'tool', decision: 'allow', ...more })

const live = []
const keep = (w) => (live.push(w), w)
try {
  await test('번호 고르기: 설치본만 5391, 나머지는 따로 준 번호만', () => {
    assert.equal(core.pickPort(true, '6000'), 5391)
    for (const v of [undefined, '', '5391', '80', '70000', 'abcd', '60x0']) assert.equal(core.pickPort(false, v), null)
    assert.equal(core.pickPort(false, '6001'), 6001)
  })

  await test('Tailscale 상태 읽기: 모르는 것은 모두 거절', () => {
    const { parseWho, slot443 } = tsCore
    assert.deepEqual(parseWho(status()), { ok: true, host: HOST, account: ME })
    for (const [more, error] of [
      [{ BackendState: 'NeedsLogin' }, T.needLogin], [{ BackendState: 'Stopped' }, T.notRunning], [{ CertDomains: null }, T.noCert], [{ CertDomains: ['other.example.ts.net'] }, T.noCert],
      [{ CurrentTailnet: { MagicDNSEnabled: false } }, T.noDns], [{ Self: { DNSName: `${HOST}.`, UserID: 7, Tags: ['tag:x'] } }, T.tagged],
      [{ Self: { DNSName: 'evil.example.com.', UserID: 7 } }, T.unread], [{ User: {} }, T.unread], [{ User: { 7: { LoginName: '한글@x' } } }, T.unread]
    ]) assert.deepEqual(parseWho(status(more)), { ok: false, error })
    for (const v of [undefined, null, 'x', [], {}]) assert.equal(parseWho(v).ok, false)

    const mine = (proxy = 'http://127.0.0.1:6001', more = {}) => ({ TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: proxy } } } }, ...more })
    const slot = (v) => slot443(v, HOST, 6001)
    for (const v of [null, {}, { TCP: { 8080: { HTTP: true } } }, { Foreground: { a: { TCP: { 80: { HTTP: true } } } } }]) assert.equal(slot(v), 'free')
    assert.equal(slot({ Foreground: { a: mine() } }), 'ours')
    for (const v of [
      mine(), // the same forward, but not a foreground one
      { Foreground: { a: mine('http://127.0.0.1:3000') } }, { Foreground: { a: mine(), b: mine() } }, { TCP: { 443: { TCPForward: 'x' } } }, { AllowFunnel: { [`${HOST}:443`]: true } },
      { Foreground: { a: mine(undefined, { AllowFunnel: { [`${HOST}:443`]: true } }) } }, { AllowFunnel: { [`${HOST}:443`]: true }, Foreground: { a: mine() } }
    ]) assert.equal(slot(v), 'taken')
    // another HTTPS port of the same address would be sent the login cookie
    for (const h of [{ HTTPS: true }, { TCPForward: '127.0.0.1:1' }, {}, null]) {
      assert.equal(slot({ TCP: { 8443: h } }), 'beside')
      assert.equal(slot({ Foreground: { a: { TCP: { 8443: h } } } }), 'beside')
      assert.equal(slot({ TCP: { 8443: h }, Foreground: { a: mine() } }), 'beside')
    }
    // gone = nothing leads to our port, whoever set it and wherever it listens
    const { leadsTo } = tsCore
    for (const v of [{ Foreground: { a: mine() } }, mine(), { TCP: { 9: { TCPForward: '127.0.0.1:6001' } } }, mine('localhost:6001/x'), mine('6001')]) assert.equal(leadsTo(v, 6001), true)
    for (const v of [null, {}, { TCP: { 6001: { HTTPS: true } } }, mine('http://127.0.0.1:16001'), mine('http://127.0.0.1:60010')]) assert.equal(leadsTo(v, 6001), false)
    for (const v of [undefined, 'x', []]) assert.equal(leadsTo(v, 6001), null)
    for (const v of [undefined, [], 'x', { TCP: 3 }, { Foreground: { a: 1 } }]) assert.equal(slot(v), 'unread')
  })

  await test('처음에는 꺼짐: 다시 켜기를 불러도 열리지 않음', async () => {
    const w = await make()
    w.link.resume()
    await sleep(100)
    assert.equal(w.link.status().state, 'off')
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
    assert.ok(!existsSync(w.tsFile + '.args') && !existsSync(w.file))
    assert.equal(w.link.code().ok, false)
    const t = await make({ deps: { port: null } })
    assert.deepEqual([t.link.status().state, (await t.on()).error, (await t.link.look()).error], ['off', T.testOnly, T.testOnly])
  })

  await test('연결: 본 그대로일 때만, 앞쪽 실행으로만, funnel 없이', async () => {
    const w = keep(await make())
    assert.deepEqual(await w.link.look(), { ok: true, address: ORIGIN, account: ME })
    assert.equal((await w.link.on(ORIGIN, 'other@example.com')).error, T.changed)
    assert.equal(w.link.status().state, 'off')
    assert.deepEqual(await w.on(), { ok: true })
    const s = w.link.status()
    assert.deepEqual([s.state, s.address, s.codeUntil, s.unasked], ['open', ORIGIN, 0, false])
    const args = readFileSync(w.tsFile + '.args', 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(args.filter((a) => a[0] === 'serve' && a[1] !== 'status'), [['serve', '--bg=false', '--https=443', `http://127.0.0.1:${w.port}`]])
    assert.ok(!args.flat().some((a) => /funnel|reset/.test(a)))
    assert.deepEqual(await w.link.off(), { ok: true })
    assert.equal(w.link.status().state, 'off')
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
    const again = w.build()
    again.resume()
    assert.equal(again.status().state, 'off')
  })

  await test('남의 serve 는 덮지 않음, 쓰이는 번호면 입구만 안 열림, 화면 파일이 없으면 안 열림', async () => {
    const w = await make()
    w.world.serve = { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }
    w.save()
    assert.equal((await w.link.look()).error, T.taken)
    assert.equal((await w.on()).error, T.taken)
    assert.ok(!existsSync(w.tsFile + '.fg'))
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
    // taken in the moment between the look and the command
    w.world.serve = {}
    w.world.refuse = true
    w.save()
    assert.equal((await w.on()).error, T.serveFailed)
    const port = await freePort()
    const other = net.createServer().listen(port, '127.0.0.1')
    const b = await make({ port })
    assert.equal((await b.on()).error, T.portTaken(port))
    assert.ok(!existsSync(b.tsFile + '.args')) // Tailscale is not even asked
    other.close()
    const c = await make({ deps: { page: () => null } })
    assert.equal((await c.on()).error, T.noPage)
  })

  await test('앱을 다시 켜면 저장한 연결을 다시 열고 로그인은 무효, 끊기면 이유를 알리고 다시 이음', async () => {
    const w = keep(await inside())
    assert.equal((await w.phone.get('/api/rooms')).status, 200)
    w.link.dispose()
    await sleep(300)
    w.world.status = status({ BackendState: 'Stopped' })
    w.save()
    w.link = w.build()
    w.link.resume()
    for (let i = 0; i < 50 && w.link.status().state !== 'failed'; i++) await sleep(50)
    assert.deepEqual([w.link.status().state, w.link.status().why], ['failed', T.notRunning])
    assert.equal(w.link.status().devices.length, 1) // shown and removable while it is not open
    w.world.status = status()
    w.save()
    for (let i = 0; i < 100 && w.link.status().state !== 'open'; i++) await sleep(50)
    assert.equal(w.link.status().state, 'open')
    no(await w.phone.get('/api/rooms'), 401, 'login')
    assert.equal((await w.phone.login()).status, 200)
    process.kill(Number(Object.keys(JSON.parse(readFileSync(w.tsFile + '.fg', 'utf8')))[0]), 'SIGKILL')
    for (let i = 0; i < 50 && !w.told.some((s) => s.why === T.lost); i++) await sleep(50)
    assert.ok(w.told.some((s) => s.state === 'failed' && s.why === T.lost))
    for (let i = 0; i < 100 && w.link.status().state !== 'open'; i++) await sleep(50)
    no(await w.phone.get('/api/rooms'), 401, 'login')
    // another account on this PC: not tried again
    w.link.dispose()
    w.world.status = status({ User: { 7: { LoginName: 'other@example.com' } } })
    w.save()
    w.link = w.build()
    w.link.resume()
    for (let i = 0; i < 50 && w.link.status().state !== 'failed'; i++) await sleep(50)
    assert.equal(w.link.status().why, T.changed)
  })

  await test('여는 도중 끄면 열리지 않음', async () => {
    const w = await make()
    const p = w.on()
    await sleep(30)
    assert.equal((await w.link.off()).ok, true)
    assert.equal((await p).ok, false)
    await sleep(300)
    assert.equal(w.link.status().state, 'off')
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
  })

  // Windows only: there the system ends the children of a killed node/Electron; Linux (GitHub's check) leaves them running. The app is Windows only.
  if (process.platform !== 'win32') console.log('skip 앱을 강제로 끝내면 … (Windows 에서만)')
  else await test('앱을 강제로 끝내면 tailscale 자식도 끝나고 연결이 사라짐', async () => {
    const w = await make()
    const app = spawn(process.execPath, [fileURLToPath(import.meta.url), '--hold', fake, w.tsFile, '6001'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const line = await new Promise((r) => app.stdout.once('data', (d) => r(String(d).trim())))
    assert.equal(line, 'ready:null')
    const ts = new Tailscale(process.execPath, [fake, w.tsFile])
    assert.equal(await ts.slot(HOST, 6001), 'ours')
    app.kill('SIGKILL')
    for (let i = 0; i < 30 && (await ts.slot(HOST, 6001)) !== 'free'; i++) await sleep(100)
    assert.equal(await ts.slot(HOST, 6001), 'free')
  })

  await test('Host·계정·겹친 머리글·funnel 은 화면 파일까지 거절', async () => {
    const w = keep(await opened())
    const at = (headers, path = '/') => raw(w.port, 'GET', path, headers)
    assert.equal((await at(HEAD)).status, 200)
    for (const h of [
      { ...HEAD, host: `127.0.0.1:${w.port}` }, { ...HEAD, host: `${HOST}:443` }, { ...HEAD, host: HOST.toUpperCase() }, { ...HEAD, host: `x.${HOST}` }, { host: HOST },
      { ...HEAD, 'tailscale-user-login': 'other@example.com' }, { ...HEAD, 'tailscale-user-login': ME.toUpperCase() }, { ...HEAD, 'tailscale-user-login': [ME, ME] }, { ...HEAD, 'Tailscale-Funnel-Request': '?1' }
    ]) {
      no(await at(h), 403, 'blocked')
      no(await at(h, '/api/state'), 403, 'blocked')
    }
    // a second Host line: node alone would keep the first and hide the other
    const twice = await new Promise((resolve) => {
      const s = net.connect(w.port, '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\nHost: ${HOST}\r\nHost: evil\r\nTailscale-User-Login: ${ME}\r\nConnection: close\r\n\r\n`))
      let t = ''
      s.on('data', (d) => (t += d)).on('close', () => resolve(t)).on('error', () => resolve(t))
    })
    assert.ok(!twice.startsWith('HTTP/1.1 200'))
  })

  await test('화면 파일만, 경로 벗어나기·목록 밖 주소 거절, 응답 머리글', async () => {
    const w = keep(await opened())
    const root = await w.phone.get('/')
    assert.match(root.text, /phone/)
    const csp = root.headers['content-security-policy']
    assert.match(csp, /default-src 'none'.*frame-ancestors 'none'/)
    assert.ok(!/unsafe|https?:|\*|data:/.test(csp))
    assert.deepEqual([root.headers['x-content-type-options'], root.headers['referrer-policy'], root.headers['cache-control']], ['nosniff', 'no-referrer', 'no-store'])
    assert.equal(root.headers['access-control-allow-origin'], undefined)
    const js = await w.phone.get('/phone-assets/a-1.js')
    assert.equal(js.text, 'PHONE')
    assert.match(js.headers['cache-control'], /immutable/)
    for (const p of [
      '/phone.html', '/index.html', '/assets/app.js', '/phone-assets/a-1.js.map', '/phone-assets/../index.html', '/phone-assets/..%2findex.html', '/phone-assets/%2e%2e/index.html', '/phone-assets/..\\index.html',
      '//etc', '/?x=1', '/api', '/api/', '/api/state/', '/api/state?x=1', '/API/state', '/api/settings', '/constructor', '/__proto__', `http://${HOST}/`
    ]) no(await w.phone.get(p), 404, 'bad')
    await w.phone.state()
    for (const p of ['/api/state', '/api/rooms', '/api/delete', '/']) no(await w.phone.post(p), 404, 'bad')
    for (const m of ['PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH']) assert.equal((await raw(w.port, m, '/api/state', HEAD)).status, 404)
    assert.equal((await w.phone.get('/api/state')).headers['cache-control'], 'no-store')
  })

  await test('로그인 전에는 방 자료 없음', async () => {
    const w = keep(await opened())
    const s = await w.phone.state()
    assert.deepEqual({ ...s, token: '' }, { loggedIn: false, leftMs: 0, freshMs: 0, hasDevices: false, token: '', session: '' })
    for (const p of ['/api/rooms', '/api/room?id=r1', '/api/card?id=r1&run=run1&request=q1']) no(await w.phone.get(p), 401, 'login')
    for (const p of ['send', 'answer', 'stop', 'logout']) no(await w.phone.post(`/api/${p}`, send()), 401, 'login')
    no(await w.phone.get('/api/rooms', { cookie: `__Host-aihub=${'a'.repeat(43)}` }), 401, 'login')
    no(await w.phone.post('/api/login/start'), 403, 'blocked')
    assert.equal(w.calls.length, 0)
  })

  await test('바꾸는 요청: 출처·토큰·JSON·본문 크기', async () => {
    const w = keep(await inside())
    for (const origin of [null, 'null', 'https://evil.example', `${ORIGIN}:443`, `${ORIGIN}/`, `http://${HOST}`]) {
      no(await w.phone.post('/api/send', send(), { origin }), 403, 'blocked')
      no(await w.phone.post('/api/login/start', {}, { origin }), 403, 'blocked')
    }
    for (const t of [null, '', 'x', 'a'.repeat(43)]) {
      no(await w.phone.post('/api/send', send(), { 'x-aihub-token': t }), 403, 'login')
      no(await w.phone.post('/api/register/start', {}, { 'x-aihub-token': t }), 403, 'login')
    }
    no(await w.phone.post('/api/send', send(), { 'sec-fetch-site': 'cross-site' }), 403, 'blocked')
    no(await w.phone.get('/api/state', { 'sec-fetch-site': 'same-site' }), 403, 'blocked')
    for (const type of [null, 'text/plain', 'application/x-www-form-urlencoded', 'application/json; charset=utf-16']) no(await w.phone.post('/api/send', send(), { 'content-type': type }), 415, 'bad')
    no(await w.phone.post('/api/send', send(), { 'content-encoding': 'gzip' }), 415, 'bad')
    for (const body of ['', '{', '[]', 'null', '"x"', Buffer.from([0x7b, 0xff, 0x7d])]) no(await w.phone.post('/api/send', body), 400, 'bad')
    no(await w.phone.post('/api/send', 'x'.repeat(core.BODY_MAX + 1)), 413, 'bad')
    no(await w.phone.post('/api/send', 'x'.repeat(core.BODY_MAX + 1), { 'transfer-encoding': 'chunked' }), 413, 'bad')
    no(await w.phone.post('/api/send', send('once-0009', 'a'.repeat(8001))), 413, 'bad')
    for (const b of [{ ...send(), text: ' ' }, { ...send(), text: 1 }, { ...send(), onceId: 'x' }, { ...send(), roomId: '../x' }, { text: 'a' }]) no(await w.phone.post('/api/send', b), 400, 'bad')
    for (const more of [{ kind: 'x' }, { decision: 'always' }, { runId: '' }, { answers: { a: 1 } }, { answers: { a: 'b' } }, { kind: 'question', answers: [] }]) no(await w.phone.post('/api/answer', answer(more)), 400, 'bad')
    for (const q of ['', '?id=', '?id=r1&id=r2', '?id=r1&x=1', '?x=r1', '?id=..%2f']) no(await w.phone.get(`/api/room${q}`), 400, 'bad')
    no(await w.phone.get('/api/room?id=nope'), 404, 'gone')
    for (const q of ['', '?id=r1', '?id=r1&run=run1&request=q1&x=1', '?run=run1&id=r1&request=q1', '?id=r1&run=run1&request=..%2f', '?id=r1&run=&request=q1']) no(await w.phone.get(`/api/card${q}`), 400, 'bad')
    no(await w.phone.get('/api/card?id=r1&run=run2&request=q1'), 404, 'gone')
    assert.equal((await w.phone.get('/api/card?id=r1&run=run1&request=q1')).json.detail, '전부')
    assert.equal(w.calls.length, 0)
  })

  await test('사진·파일 올리기: 검사는 본문 전에, 크기·동시·횟수 한도, 다른 요청은 그대로 64KB', async () => {
    const file = (more = {}) => ({ roomId: 'r1', fileId: 'f-1', name: 'a.png', kind: 'image', data: Buffer.from('사진').toString('base64'), ...more })
    const out = keep(await opened())
    await out.phone.state()
    no(await out.phone.post('/api/file', file()), 401, 'login')
    const w = keep(await inside())
    no(await w.phone.post('/api/file', file(), { origin: 'https://evil.example' }), 403, 'blocked')
    no(await w.phone.post('/api/file', file(), { 'x-aihub-token': 'x' }), 403, 'login')
    assert.equal(w.calls.length, 0)
    w.clock.add = 11 * 60_000 // 본인 확인이 지나도 올리기는 됨, 보내기는 안 됨
    assert.deepEqual((await w.phone.post('/api/file', file())).json, { ok: true })
    no(await w.phone.post('/api/send', { ...send(), files: ['f-1'] }), 401, 'fresh')
    assert.deepEqual([w.calls[0][0], w.calls[0][1].data.toString(), w.calls.length], ['file', '사진', 1])
    for (const more of [{ data: '' }, { data: 'a' }, { data: 'ab=c' }, { data: '====' }, { data: '한글한글' }, { kind: 'video' }, { name: 5 }, { fileId: '../x' }, { roomId: '' }]) no(await w.phone.post('/api/file', file(more)), 400, 'bad')
    const most = 4 * 1024 * 1024
    assert.equal((await w.phone.post('/api/file', file({ data: Buffer.alloc(most, 1).toString('base64') }))).status, 200)
    no(await w.phone.post('/api/file', file({ data: Buffer.alloc(most + 1, 1).toString('base64') })), 413, 'bad')
    no(await w.phone.post('/api/file', 'x'.repeat(core.FILE_BODY_MAX + 1), { 'transfer-encoding': 'chunked' }), 413, 'bad')
    // 둘이 오는 중이면 셋째는 거절, 하나가 끊기면 다시 됨
    const slow = () => {
      const q = http.request({ host: '127.0.0.1', port: w.port, method: 'POST', path: '/api/file', agent: false, headers: { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': w.phone.token, cookie: w.phone.cookie, 'content-length': 1000 } })
      q.on('error', () => {})
      q.write('{')
      return q
    }
    // 받는 사이 스위치가 바뀌면 받지 않음
    const before = w.calls.length
    const late = new Promise((resolve) => {
      const body = JSON.stringify(file())
      const q = http.request({ host: '127.0.0.1', port: w.port, method: 'POST', path: '/api/file', agent: false, headers: { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': w.phone.token, cookie: w.phone.cookie, 'content-length': Buffer.byteLength(body) } }, (r) => (r.resume(), resolve(r.statusCode)))
      q.write(body.slice(0, 5))
      setTimeout(() => { w.link.unasked(true); w.link.unasked(false); q.end(body.slice(5)) }, 200)
    })
    assert.equal(await late, 409)
    assert.equal(w.calls.length, before)
    const [a, b] = [slow(), slow()]
    await sleep(200)
    no(await w.phone.post('/api/file', file()), 429, 'busy')
    a.destroy()
    b.destroy()
    await sleep(200)
    assert.equal((await w.phone.post('/api/file', file())).status, 200)
    let last
    for (let i = 0; i < 60 && last?.status !== 429; i++) last = await w.phone.post('/api/file', file())
    no(last, 429, 'busy')
    w.clock.add += 10 * 60_000
    assert.equal((await w.phone.post('/api/file', file())).status, 200)
  })

  await test('보내기에 파일 번호: 글 없이도, 잘못된 목록은 거절, 같은 onceId 에 다른 파일은 거절', async () => {
    const w = keep(await inside())
    for (const files of ['f1', [1], ['../x'], ['a', 'a'], ['a', 'b', 'c', 'd', 'e', 'f'], {}]) no(await w.phone.post('/api/send', { ...send(), files }), 400, 'bad')
    no(await w.phone.post('/api/send', { ...send(), text: '', files: [] }), 400, 'bad')
    assert.deepEqual((await w.phone.post('/api/send', { ...send(), text: '', files: ['a', 'b'] })).json, { ok: true })
    assert.deepEqual(w.calls[0][1].files, ['a', 'b'])
    assert.deepEqual((await w.phone.post('/api/send', { ...send(), text: '', files: ['a', 'b'] })).json, { ok: true })
    no(await w.phone.post('/api/send', { ...send(), text: '', files: ['a'] }), 409, 'bad')
    assert.equal(w.calls.length, 1)
  })

  await test('등록과 로그인(진짜 서명): 쿠키 모양, 기기 목록, 다시 확인하면 번호 교체', async () => {
    const w = keep(await opened())
    const r = await w.phone.register('  내\u202e 폰\n')
    assert.equal(r.status, 200, r.text)
    assert.match(r.headers['set-cookie'][0], /^__Host-aihub=[\w-]{43}; Max-Age=(43200|43199); Path=\/; Secure; HttpOnly; SameSite=Strict$/)
    assert.equal(r.json.loggedIn, true)
    const [d] = w.link.status().devices
    assert.deepEqual([d.name, d.synced, Object.keys(d).sort().join()], ['내 폰', false, 'createdAt,id,lastUsedAt,name,synced'])
    assert.equal((await w.phone.get('/api/rooms')).json[0].id, 'r1')
    assert.equal((await w.phone.get('/api/room?id=r1')).json.canSend, true)
    const { cookie, token } = w.phone
    assert.match(r.json.session, /^[\w-]{12}$/)
    w.clock.add = 60 * 60_000
    const l = await w.phone.login()
    assert.equal(l.status, 200, l.text)
    assert.ok(w.phone.cookie !== cookie && w.phone.token !== token)
    assert.equal(l.json.session, r.json.session)
    assert.ok(l.json.freshMs > 9 * 60_000 && l.json.leftMs <= 11 * 60 * 60_000) // the 12 hours do not start again
    no(await w.phone.get('/api/rooms', { cookie }), 401, 'login')
    no(await w.phone.get('/api/rooms', { cookie: `${w.phone.cookie}; ${cookie}` }), 401, 'login')
    assert.equal((await w.phone.post('/api/logout')).json.loggedIn, false)
    no(await w.phone.get('/api/rooms', { cookie: w.phone.cookie }), 401, 'login')
  })

  await test('등록 번호: 한 번, 5분, 5번, 새 번호가 앞 번호를 없앰, 상태 알림', async () => {
    const w = keep(await opened())
    const p = w.phone
    await p.state()
    const start = (code) => p.post('/api/register/start', { code })
    no(await start('12345678'), 403, 'bad')
    let c = w.link.code()
    assert.match(c.code, /^\d{8}$/)
    assert.equal(w.told.at(-1).codeUntil, c.until)
    const ok = await start(` ${c.code.slice(0, 4)}-${c.code.slice(4)} `)
    assert.equal(ok.status, 200)
    assert.equal(w.told.at(-1).codeUntil, 0)
    no(await start(c.code), 403, 'bad')
    // a registration begun with a number that was replaced
    w.link.code()
    no(await p.post('/api/register/finish', { id: ok.json.id, response: p.create(ok.json.options) }), 403, 'failed')
    c = w.link.code()
    const wrong = c.code === '00000000' ? '11111111' : '00000000'
    for (let i = 0; i < 5; i++) no(await start(wrong), 403, 'bad')
    assert.equal(w.link.status().codeUntil, 0)
    assert.equal(w.told.at(-1).codeUntil, 0)
    no(await start(c.code), 403, 'bad')
    c = w.link.code()
    w.clock.add = 5 * 60_000 + 1
    no(await start(c.code), 403, 'bad')
    // many refusals: everybody waits
    for (let i = 0; i < 30; i++) await start('1')
    no(await start(w.link.code().code), 429, 'busy')
  })

  await test('본인 확인 거절: 다시 쓴 요청, 동시에 둘, 다른 출처·주소, 본인 확인 없음, 고친 서명, 남의 열쇠, 시간', async () => {
    const w = keep(await inside())
    const p = w.phone
    const step = async (fn) => {
      w.clock.add += 11 * 60_000 // past the limit for refusals
      await p.state()
      const s = (await p.post('/api/login/start')).json
      return fn(s, (response) => p.post('/api/login/finish', { id: s.id, response }))
    }
    await step(async (s, fin) => {
      const good = p.sign(s.options)
      const two = await Promise.all([fin(good), fin(good)])
      assert.deepEqual(two.map((r) => r.status).sort(), [200, 403])
      await p.state()
      no(await fin(good), 403, 'failed')
    })
    for (const [name, value] of [['origin', 'https://evil.example'], ['rp', 'evil.example']]) {
      p[name] = value
      await step(async (s, fin) => no(await fin(p.sign(s.options)), 403, 'failed'))
      p[name] = undefined
    }
    await step(async (s, fin) => no(await fin(p.sign(s.options, false)), 403, 'failed'))
    await step(async (s, fin) => {
      const x = p.sign(s.options)
      const sig = Buffer.from(x.response.signature, 'base64url')
      sig[sig.length - 1] ^= 1
      x.response.signature = b64(sig)
      no(await fin(x), 403, 'failed')
    })
    await step(async (s, fin) => no(await fin(new Phone(w).sign(s.options)), 403, 'failed'))
    await step(async (s, fin) => {
      const x = p.sign(s.options)
      w.clock.add += 3 * 60_000
      no(await fin(x), 403, 'failed')
    })
    await step(async (s, fin) => no(await fin({ id: 'x', response: {} }), 403, 'failed'))
    // registration: without 본인 확인, and a login answer used for it
    const q = new Phone(w)
    await q.state()
    const begin = async () => (await q.post('/api/register/start', { code: w.link.code().code })).json
    w.clock.add += 11 * 60_000
    let s = await begin()
    no(await q.post('/api/register/finish', { id: s.id, response: q.create(s.options, false) }), 403, 'failed')
    s = await begin()
    no(await q.post('/api/login/finish', { id: s.id, response: p.sign(s.options) }), 403, 'failed')
    no(await q.post('/api/register/finish', { id: s.id, response: q.create(s.options) }), 403, 'failed')
    assert.equal(w.link.status().devices.length, 1)
  })

  await test('12시간·10분: 거절과 보기·중지는 되고 보내기·허락은 다시 확인', async () => {
    const w = keep(await inside())
    const p = w.phone
    assert.equal((await p.post('/api/answer', answer())).json.ok, true)
    w.clock.add = 10 * 60_000 + 1000
    no(await p.post('/api/send', send()), 401, 'fresh')
    for (const more of [{}, { kind: 'plan' }, { kind: 'question', answers: { a: 'b' } }]) no(await p.post('/api/answer', answer({ ...more, onceId: 'once-0100' })), 401, 'fresh')
    assert.equal((await p.post('/api/answer', answer({ onceId: 'once-0003', decision: 'deny' }))).json.ok, true)
    assert.equal((await p.post('/api/stop', { onceId: 'once-0004', roomId: 'r1', runId: 'run1' })).json.ok, true)
    assert.equal((await p.get('/api/rooms')).status, 200)
    // the refused request goes through with the same onceId after confirming
    assert.equal((await p.login()).status, 200)
    assert.equal((await p.post('/api/send', send())).json.ok, true)
    assert.deepEqual(w.calls.map((c) => c[0]), ['answer', 'answer', 'stop', 'send'])
    w.clock.add = 12 * 60 * 60_000 + 1000
    no(await p.get('/api/rooms'), 401, 'login')
    assert.equal((await p.state()).loggedIn, false)
    w.clock.add = -1000 * 60 * 60 // the PC's clock set back
    no(await p.get('/api/rooms'), 401, 'login')
  })

  await test('같은 onceId 는 첫 결과만(동시에 와도, 다시 로그인해도), 내용이 다르면 거절', async () => {
    const w = keep(await inside())
    const p = w.phone
    let go
    w.rooms.hold = new Promise((r) => (go = r))
    const both = [p.post('/api/send', send()), p.post('/api/send', send())]
    await sleep(100)
    go()
    assert.deepEqual((await Promise.all(both)).map((r) => r.json.ok), [true, true])
    await p.login()
    assert.equal((await p.post('/api/send', send())).json.ok, true)
    assert.equal(w.calls.length, 1)
    no(await p.post('/api/send', send('once-0001', '다른 글')), 409, 'bad')
    w.rooms.boom = true
    for (let i = 0; i < 2; i++) assert.deepEqual((await p.post('/api/send', send('once-0005'))).json, { ok: false, error: 'failed', message: T.failed })
    assert.equal(w.calls.length, 2)
    // hours later in the same login: still the first result
    w.rooms.boom = false
    for (let h = 1; h <= 11; h += 5) {
      w.clock.add = h * 60 * 60_000
      assert.equal((await p.login()).status, 200)
      assert.equal((await p.post('/api/send', send())).json.ok, true)
    }
    assert.equal(w.calls.length, 2)
    // full: new things are refused, old results stay
    const o = new core.Once()
    let ran = 0
    const good = async () => (ran++, { ok: true })
    for (let i = 0; i < core.ONCE_MAX; i++) await o.run(`k${i}`, i, good)
    assert.throws(() => o.run('more', 1, good), /로그아웃/)
    assert.deepEqual(await o.run('k0', 0, good), { ok: true })
    assert.equal(ran, core.ONCE_MAX)
    // 'login' = nothing was done: the same id may go again
    const q = new core.Once()
    assert.equal((await q.run('a', 1, async () => ({ ok: false, error: 'login', message: '' }))).ok, false)
    assert.equal((await q.run('a', 1, good)).ok, true)
  })

  await test('방에는 아는 칸만 넘어가고, 스위치는 PC 값', async () => {
    const w = keep(await inside())
    const r = await w.phone.post('/api/answer', answer({ kind: 'question', answers: { q: '답' }, unasked: true, always: true }))
    assert.equal(r.json.ok, true)
    assert.deepEqual(w.calls[0], ['answer', { onceId: 'once-0002', roomId: 'r1', runId: 'run1', requestId: 'q1', kind: 'question', decision: 'allow', answers: { q: '답' } }, false])
    assert.equal(w.link.unasked(true).ok, true)
    await w.phone.post('/api/send', send())
    assert.equal(w.calls[1][2], true)
  })

  await test('끊기: 로그인과 열쇠가 함께 없어지고, 처리 중이던 요청도 결과를 못 받음', async () => {
    const w = keep(await inside())
    const p = w.phone
    const other = new Phone(w)
    other.pair = p.pair
    other.keyId = p.keyId // the same key copied to another device
    assert.equal((await other.login()).status, 200)
    const late = await p.post('/api/login/start')
    let go
    w.rooms.hold = new Promise((r) => (go = r))
    const busy = p.post('/api/send', send())
    await sleep(100)
    const [{ id }] = w.link.status().devices
    assert.deepEqual(w.link.kick(id), { ok: true })
    go()
    no(await busy, 401, 'login')
    for (const x of [p, other]) no(await x.get('/api/rooms'), 401, 'login')
    await p.state()
    no(await p.post('/api/login/finish', { id: late.json.id, response: p.sign(late.json.options) }), 403, 'failed')
    assert.equal(w.link.kick(id).ok, false)
    assert.ok(!readFileSync(w.file, 'utf8').includes(id))
    // the record: what, who, where; no text
    const log = w.log()
    assert.deepEqual(log.trim().split('\n').map((l) => JSON.parse(l).what), ['register', 'login', 'kick', 'send'])
    assert.match(log, /방 하나/)
    assert.ok(!log.includes('안녕'))
  })

  await test('확인하는 사이에 끊은 기기는 들어오지 못함', async () => {
    const w = keep(await inside())
    const p = w.phone
    const s = (await p.post('/api/login/start')).json
    const { verify } = globalThis.crypto.subtle
    globalThis.crypto.subtle.verify = async function (...a) {
      const r = await verify.apply(this, a)
      w.link.kick(w.link.status().devices[0].id)
      return r
    }
    try {
      no(await p.post('/api/login/finish', { id: s.id, response: p.sign(s.options) }), 403, 'failed')
      assert.equal(w.link.status().devices.length, 0)
    } finally {
      delete globalThis.crypto.subtle.verify
    }
  })

  await test('기기 파일: 깨지면 아무도 못 들어오고 덮지 않음', async () => {
    const w = await inside()
    const good = readFileSync(w.file, 'utf8')
    w.link.dispose()
    const data = JSON.parse(good)
    for (const raw of ['', '{', good.slice(0, -20), '{"version":2}', JSON.stringify({ ...data, devices: [{ ...data.devices[0], publicKey: 5 }] }), JSON.stringify({ ...data, devices: [data.devices[0], data.devices[0]] })]) {
      writeFileSync(w.file, raw)
      const l = w.build()
      l.resume()
      const s = l.status()
      assert.deepEqual([s.state, s.why, s.devices.length, s.unasked], ['failed', T.broken(w.file), 0, false])
      assert.equal((await l.on(ORIGIN, ME)).ok, false)
      assert.equal(l.unasked(true).ok, false)
      assert.equal((await l.off()).ok, false)
      assert.equal(readFileSync(w.file, 'utf8'), raw)
    }
    writeFileSync(w.file, good)
    const l = w.build() // not opened: still listed, still removable
    assert.equal(l.status().devices.length, 1)
    assert.equal(l.kick(l.status().devices[0].id).ok, true)
  })

  await test('본문을 읽는 사이에 다시 본인 확인해도, 앞서 온 요청은 새 확인을 물려받지 않음', async () => {
    const w = keep(await inside())
    const p = w.phone
    w.clock.add = 11 * 60_000 // not fresh any more
    const body = JSON.stringify(send())
    const late = new Promise((resolve, reject) => {
      const q = http.request(
        { host: '127.0.0.1', port: w.port, method: 'POST', path: '/api/send', agent: false, headers: { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': p.token, 'x-aihub-once': 'once-0001', cookie: p.cookie, 'content-length': Buffer.byteLength(body) } },
        async (r) => {
          let text = ''
          for await (const c of r) text += c
          resolve({ status: r.statusCode, json: JSON.parse(text), text })
        }
      )
      q.on('error', reject)
      q.write(body.slice(0, 5))
      setTimeout(async () => {
        assert.equal((await p.login()).status, 200)
        q.end(body.slice(5))
      }, 100)
    })
    no(await late, 401, 'login')
    assert.equal(w.calls.length, 0)
    assert.equal((await p.post('/api/send', send())).json.ok, true)
  })

  await test('준비하는 사이에 끊기·로그아웃·끄기·스위치·10분·다시 확인: 방에 넘긴 alive 가 거짓이 됨', async () => {
    const during = async (path, body, change) => {
      const w = keep(await inside())
      let go
      w.rooms.hold = new Promise((r) => (go = r))
      const busy = w.phone.post(path, body).catch(() => null)
      for (let i = 0; i < 40 && !w.rooms.alive; i++) await sleep(25)
      assert.equal(w.rooms.alive(), true)
      await change(w)
      const after = w.rooms.alive()
      go()
      await busy
      return after
    }
    const again = async (w) => {
      const { cookie, token } = w.phone
      const q = Object.assign(new Phone(w), { pair: w.phone.pair, keyId: w.phone.keyId, cookie, token })
      assert.equal((await q.login()).status, 200)
    }
    const late = (w) => void (w.clock.add = 10 * 60_000 + 1000)
    for (const change of [
      (w) => w.link.kick(w.link.status().devices[0].id), (w) => w.phone.post('/api/logout'), (w) => w.link.off(), (w) => w.link.unasked(true), again, late
    ]) assert.equal(await during('/api/send', send(), change), false, String(change))
    assert.equal(await during('/api/answer', answer(), late), false)
    assert.equal(await during('/api/answer', answer({ decision: 'deny' }), late), true) // refusing needs no fresh confirmation
    assert.equal(await during('/api/answer', answer({ decision: 'deny' }), (w) => void (w.clock.add = 12 * 60 * 60_000)), false)
  })

  await test('finish 를 되풀이해도 시도 제한에 걸리고, 실패 기록은 늘지 않음', async () => {
    const w = keep(await inside())
    const p = w.phone
    const s = (await p.post('/api/login/start')).json
    for (const path of ['/api/login/finish', '/api/register/finish']) {
      for (let i = 0; i < 20; i++) await p.post(path, { id: 'nope', response: p.sign(s.options) })
      no(await p.post(path, { id: s.id, response: p.sign(s.options) }), 429, 'busy')
    }
    const l = new core.Limit(15, 1000)
    for (let i = 0; i < 5000; i++) l.hit(0)
    assert.equal(l.hits.length, 15)
    assert.equal(l.full(2000), false)
    l.hit(2000)
    assert.equal(l.hits.length, 1)
  })

  await test('끊기·끄기를 저장하지 못하면: 모두 닫히고, 다시 켜도 되살아나지 않고, 다시 끊을 수 있음', async () => {
    const jam = (w) => mkdirSync(w.file + '.tmp') // neither writable nor removable as a file
    const free = (w) => rmSync(w.file + '.tmp', { recursive: true })
    const until = async (w, want) => {
      for (let i = 0; i < 60 && w.link.status().state !== want; i++) await sleep(50)
      assert.equal(w.link.status().state, want)
    }
    const closed = async (w) => {
      for (let i = 0; i < 60; i++) {
        const r = await w.phone.get('/').catch(() => null)
        if (!r) return
        assert.equal(r.status, 503)
        await sleep(50)
      }
      assert.fail('still open')
    }
    // kick
    const w = keep(await inside())
    const [{ id }] = w.link.status().devices
    jam(w)
    assert.deepEqual(w.link.kick(id), { ok: false, error: T.kickNotSaved })
    assert.deepEqual([w.link.status().state, w.link.status().why, w.link.status().devices.length], ['failed', T.kickNotSaved, 1])
    await closed(w)
    assert.ok(readFileSync(w.file, 'utf8').includes(id)) // on the disk it is still in
    // started again, still not writable
    w.link.dispose()
    w.link = w.build()
    w.link.resume()
    await sleep(300)
    assert.deepEqual([w.link.status().state, w.link.status().why], ['failed', T.blocked])
    assert.equal((await w.on()).error, T.blocked)
    assert.equal((await w.link.look()).error, T.blocked)
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
    assert.equal(w.link.kick(id).ok, false)
    free(w)
    assert.deepEqual(w.link.kick(id), { ok: true })
    assert.deepEqual([w.link.status().state, w.link.status().devices.length], ['off', 0])
    assert.ok(!existsSync(w.file + '.blocked'))
    assert.deepEqual(await w.on(), { ok: true })
    // started again, writable by then: finished by itself, but not opened
    const x = keep(await inside())
    jam(x)
    x.link.kick(x.link.status().devices[0].id)
    x.link.dispose()
    free(x)
    x.link = x.build()
    x.link.resume()
    await sleep(300)
    assert.deepEqual([x.link.status().state, x.link.status().why, x.link.status().devices.length], ['off', T.finished, 0])
    assert.equal(JSON.parse(readFileSync(x.file, 'utf8')).link, null)
    // off
    const y = keep(await inside())
    jam(y)
    assert.deepEqual(await y.link.off(), { ok: false, error: T.offNotSaved })
    assert.equal(y.link.status().why, T.offNotSaved)
    await closed(y)
    y.link.dispose()
    y.link = y.build()
    y.link.resume()
    await sleep(200)
    assert.equal(y.link.status().why, T.blocked)
    free(y)
    assert.deepEqual(await y.link.off(), { ok: true })
    await until(y, 'off')
    assert.equal(y.link.status().devices.length, 1) // [끄기] keeps the devices
    // a mark that says nothing: stays, until a device is removed again
    y.link.dispose()
    writeFileSync(y.file + '.blocked', '')
    y.link = y.build()
    assert.equal(y.link.status().why, T.blockedAll)
    assert.equal((await y.on()).ok, false)
    assert.equal((await y.link.off()).ok, false)
    assert.equal(readFileSync(y.file + '.blocked', 'utf8'), '')
    assert.deepEqual(y.link.kick(y.link.status().devices[0].id), { ok: true })
    assert.ok(!existsSync(y.file + '.blocked'))
  })

  await test('저장하는 것도 읽을 때와 같은 검사, 기기 수 상한', () => {
    const file = join(dir, 'many.json')
    const s = new PhoneStore(file)
    const dev = (i, more = {}) => ({ name: 'x', createdAt: 1, lastUsedAt: 1, synced: false, host: HOST, keyId: `k${i}`, publicKey: 'aa', counter: 0, transports: [], ...more })
    for (const more of [{ keyId: '' }, { keyId: 'a b' }, { publicKey: 'x'.repeat(9000) }, { counter: -1 }, { name: '' }]) assert.equal(s.add(dev(0, more)), null)
    assert.ok(!existsSync(file))
    for (let i = 0; i < 10; i++) assert.ok(s.add(dev(i)))
    assert.equal(s.add(dev(10)), null)
    assert.equal(new PhoneStore(file).devices.length, 10)
  })

  await test('끄기: Tailscale 에서 사라진 것을 볼 때까지 포트를 쥔 채 모두 거절', async () => {
    const taken = (port) => new Promise((r) => { const s = net.createServer().once('error', () => r(true)).listen({ host: '127.0.0.1', port, exclusive: true }, () => s.close(() => r(false))) })
    // slow
    const a = keep(await inside())
    a.world.sticky = true
    a.save()
    let done = false
    const off = a.link.off().then((r) => ((done = true), r))
    await sleep(700)
    assert.equal(done, false)
    assert.equal(await taken(a.port), true)
    const shut = await a.phone.get('/api/rooms')
    no(shut, 503, 'blocked')
    assert.equal(shut.json.message, T.closing)
    assert.equal((await a.phone.get('/')).status, 503)
    a.world.sticky = false
    a.save()
    assert.deepEqual(await off, { ok: true })
    assert.equal(await taken(a.port), false)
    // not in time; also when a permanent forward to our port was put there meanwhile
    for (const set of [(w, on) => (w.world.sticky = on), (w, on) => (w.world.serve = on ? { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${w.port}` } } } } } : {})]) {
      const b = keep(await inside({ goneMs: 300 }))
      set(b, true)
      b.save()
      assert.deepEqual(await b.link.off(), { ok: false, error: T.stillThere })
      assert.deepEqual([b.link.status().state, b.link.status().why], ['failed', T.stillThere])
      assert.equal(await taken(b.port), true)
      no(await b.phone.get('/api/rooms'), 503, 'blocked')
      assert.equal((await b.on()).error, T.stillThere)
      set(b, false)
      b.save()
      for (let i = 0; i < 60 && b.link.status().state !== 'off'; i++) await sleep(50)
      assert.equal(b.link.status().state, 'off')
      assert.equal(await taken(b.port), false)
      assert.deepEqual(await b.on(), { ok: true })
    }
  })

  await test('같은 주소의 다른 HTTPS 포트가 있으면 연결하지 않음', async () => {
    const w = await make()
    w.world.serve = { TCP: { 8443: { HTTPS: true } }, Web: { [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }
    w.save()
    assert.equal((await w.link.look()).error, T.beside)
    assert.equal((await w.on()).error, T.beside)
    assert.ok(!existsSync(w.tsFile + '.fg'))
  })

  await test('앱 쪽(index.ts): 팀 배포판에는 없음, 종료는 연결이 풀린 뒤(몇 초까지만)', async () => {
    const load = (team, link) => {
      const require = createRequire(import.meta.url)
      const src = readFileSync(new URL('../src/main/phoneLink/index.ts', import.meta.url), 'utf8').replace('import.meta.dirname', '"."')
      const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
      const io = { made: 0, handlers: new Map(), quits: 0, skipped: 0 }
      const count = class { constructor() { io.made++ } }
      const mods = {
        electron: { app: { isPackaged: true, getPath: () => dir, quit: () => io.quits++ } },
        '../claudeCode/phoneRooms': { phoneRooms: {} },
        '../ipc/handle': { handle: (k, f) => io.handlers.set(k, f) },
        '../update/buildInfo': { isTeamBuild: () => team },
        '../windows/mainWindow': { getMainWindow: () => null },
        '../windows/quitGuard': { skipQuitConfirm: () => io.skipped++ },
        './core': core, './text': { T }, './page': {}, './log': { PhoneLog: count }, './store': { PhoneStore: count }, './tailscale': { Tailscale: count },
        './link': { PhoneLink: class { constructor() { io.made++; return link } } }
      }
      const exports = {}
      new Function('exports', 'require', outputText)(exports, (n) => mods[n] ?? require(n))
      exports.registerPhoneLinkIpc()
      return { ...exports, io }
    }
    const t = load(true, null)
    t.initPhoneLink()
    const req = { address: ORIGIN, account: ME, id: 'x', on: true }
    for (const [k, f] of t.io.handlers) {
      const r = await f(req)
      if (k === 'activity:phoneLinkStatus') assert.deepEqual([r.available, r.state, r.devices.length], [false, 'off', 0])
      else assert.deepEqual(r, { ok: false, error: T.notInBuild }, k)
    }
    assert.equal(t.io.handlers.size, 7)
    assert.equal(t.phoneLinkHoldsQuit({ preventDefault: () => assert.fail() }), false)
    t.disposePhoneLink()
    assert.equal(t.io.made, 0)

    for (const [name, wait, least, most] of [['gone soon', 100, 80, 1500], ['never gone', 60_000, 2800, 4500]]) {
      const a = load(false, { resume() {}, busy: () => true, quit: () => new Promise((r) => setTimeout(r, wait).unref()), dispose() {} })
      a.initPhoneLink()
      let held = 0
      const e = { preventDefault: () => held++ }
      const from = Date.now()
      assert.equal(a.phoneLinkHoldsQuit(e), true)
      assert.equal(a.phoneLinkHoldsQuit(e), true) // pressed twice
      assert.equal(a.io.quits, 0)
      while (!a.io.quits) await sleep(20)
      const took = Date.now() - from
      assert.ok(took >= least && took <= most, `${name}: ${took}`)
      assert.deepEqual([held, a.io.skipped, a.phoneLinkHoldsQuit(e)], [2, 1, false])
    }
    // the real one: quitting refuses first, lets the port go last, and nothing opens again
    const w = await inside()
    const done = w.link.quit()
    no(await w.phone.get('/api/rooms'), 503, 'blocked')
    await done
    assert.equal(w.link.busy(), false)
    await assert.rejects(raw(w.port, 'GET', '/', HEAD))
    assert.equal((await w.on()).ok, false)
    const next = w.build() // the saved connection is still there for the next start
    next.resume()
    assert.equal(next.status().state, 'opening')
    next.dispose()
  })

  /** something happens while the signature is being checked */
  const amid = async (change, fn) => {
    const { verify } = globalThis.crypto.subtle
    let did = 0
    globalThis.crypto.subtle.verify = async function (...a) {
      const r = await verify.apply(this, a)
      if (!did++) await change()
      return r
    }
    try {
      const r = await fn()
      assert.equal(did > 0, true)
      return r
    } finally {
      delete globalThis.crypto.subtle.verify
    }
  }
  const second = async (w, name = '둘째') => {
    const q = new Phone(w)
    assert.equal((await q.register(name)).status, 200)
    return q
  }
  const twin = (p) => Object.assign(new Phone(p.w), { pair: p.pair, keyId: p.keyId, cookie: p.cookie, token: p.token })

  await test('늦은 확인 1: 확인하는 사이 로그아웃하면 새 로그인이 생기지 않음', async () => {
    const w = keep(await inside())
    const p = w.phone
    const other = twin(p)
    const s = (await p.post('/api/login/start')).json
    const r = await amid(() => other.post('/api/logout'), () => p.post('/api/login/finish', { id: s.id, response: p.sign(s.options) }))
    no(r, 403, 'failed')
    assert.equal(r.headers['set-cookie'], undefined)
  })
  await test('늦은 확인 2: 로그인에서 시작한 확인을 로그아웃한 뒤 쿠키 없이 끝내도 거절', async () => {
    const w = keep(await inside())
    const p = w.phone
    const s = (await p.post('/api/login/start')).json
    await twin(p).post('/api/logout')
    p.cookie = ''
    await p.state()
    no(await p.post('/api/login/finish', { id: s.id, response: p.sign(s.options) }), 403, 'failed')
    assert.equal((await p.login()).status, 200) // begun anew it works
  })
  await test('늦은 확인 3: 로그인 없이 시작한 확인도 그 사이 끊기·끄기가 있으면 거절(등록도)', async () => {
    const w = keep(await inside())
    await second(w)
    const third = await second(w, '셋째')
    const kick = (name) => () => w.link.kick(w.link.status().devices.find((d) => d.name === name).id)
    third.cookie = ''
    await third.state()
    let s = (await third.post('/api/login/start')).json
    no(await amid(kick('둘째'), () => third.post('/api/login/finish', { id: s.id, response: third.sign(s.options) })), 403, 'failed')
    const q = new Phone(w)
    await q.state()
    s = (await q.post('/api/register/start', { code: w.link.code().code })).json
    kick('셋째')()
    no(await q.post('/api/register/finish', { id: s.id, response: q.create(s.options) }), 403, 'failed')
    assert.equal(w.link.status().devices.length, 1)
    const p = w.phone
    p.cookie = ''
    await p.state()
    s = (await p.post('/api/login/start')).json
    let off
    const r = await amid(() => void (off = w.link.off()), () => p.post('/api/login/finish', { id: s.id, response: p.sign(s.options) }).catch(() => null))
    assert.ok(r?.status !== 200)
    assert.deepEqual(await off, { ok: true })
  })

  await test('끝내기 실패(error)는 끝난 것이 아님: 자식이 살아 있으면 포트를 놓지 않음', async () => {
    const w = keep(await inside({ goneMs: 300 }))
    const { kill } = ChildProcess.prototype
    ChildProcess.prototype.kill = function () {
      this.emit('error', new Error('kill EPERM'))
      return false
    }
    try {
      rmSync(w.tsFile + '.fg') // Tailscale's state alone would look clean
      assert.deepEqual(await w.link.off(), { ok: false, error: T.stillThere })
      no(await w.phone.get('/api/rooms'), 503, 'blocked')
    } finally {
      ChildProcess.prototype.kill = kill
    }
    for (let i = 0; i < 60 && w.link.status().state !== 'off'; i++) await sleep(50) // tried again by itself
    assert.equal(w.link.status().state, 'off')
    // a program that cannot be started at all has ended
    const none = new Tailscale(join(dir, 'none.exe'), [], 300).serve(HOST, 6001)
    assert.equal(await none.ready, T.serveFailed)
    await none.ended
  })

  await test('연결 검사가 끝날 때까지 503', async () => {
    const w = keep(await make())
    let open = false
    const on = w.on().then((r) => ((open = true), r))
    const seen = []
    while (!open) {
      const r = await raw(w.port, 'GET', '/api/state', HEAD).catch(() => null)
      if (r && !open && w.link.status().state === 'opening') seen.push(`${r.status} ${r.json?.message}`)
      await sleep(5)
    }
    assert.deepEqual(await on, { ok: true })
    assert.ok(seen.length > 2)
    assert.deepEqual([...new Set(seen)], [`503 ${T.preparing}`])
    assert.equal((await raw(w.port, 'GET', '/api/state', HEAD)).status, 200)
  })

  await test('읽을 수 없는 막음 표시: 기기를 모두 끊어야만 풀림', async () => {
    const w = keep(await inside())
    await second(w)
    w.link.dispose()
    writeFileSync(w.file + '.blocked', '{')
    w.link = w.build()
    assert.deepEqual([w.link.status().state, w.link.status().why], ['failed', T.blockedAll])
    const ids = w.link.status().devices.map((d) => d.id)
    assert.deepEqual(w.link.kick(ids[0]), { ok: true }) // this one is really gone ...
    assert.deepEqual([w.link.status().state, w.link.status().why, w.link.status().devices.length], ['failed', T.blockedAll, 1]) // ... but nothing opens yet
    assert.equal((await w.on()).error, T.blockedAll)
    w.link = w.build() // also after another start
    w.link.resume()
    assert.deepEqual([w.link.status().state, w.link.status().devices.length], ['failed', 1])
    assert.equal(readFileSync(w.file + '.blocked', 'utf8'), '{')
    assert.deepEqual(w.link.kick(ids[1]), { ok: true })
    assert.equal(w.link.status().state, 'off')
    assert.ok(!existsSync(w.file + '.blocked'))
    assert.deepEqual(await w.on(), { ok: true })
  })

  const sending = async (w) => {
    let go
    w.rooms.alive = null
    w.rooms.hold = new Promise((r) => (go = r))
    const busy = w.phone.post('/api/send', send(`once-${randomBytes(6).toString('hex')}`)).catch(() => null)
    for (let i = 0; i < 40 && !w.rooms.alive; i++) await sleep(25)
    assert.equal(w.rooms.alive(), true)
    return { alive: w.rooms.alive, end: () => (go(), busy) }
  }
  await test('스위치 1: 껐다 다시 켜도 옛 요청은 살아나지 않음', async () => {
    const w = keep(await inside())
    w.link.unasked(true)
    const s = await sending(w)
    w.link.unasked(false)
    w.link.unasked(true)
    assert.equal(s.alive(), false)
    await s.end()
  })
  await test('스위치 2: 끄기는 저장하지 못해도 곧바로, 다음 실행에서도 꺼짐', async () => {
    const w = keep(await inside())
    w.link.unasked(true)
    const s = await sending(w)
    mkdirSync(w.file + '.tmp')
    assert.deepEqual(w.link.unasked(false), { ok: false, error: T.unaskedNotSaved })
    assert.equal(w.link.status().unasked, false)
    assert.equal(s.alive(), false)
    await s.end()
    assert.equal((await w.phone.get('/api/rooms')).json[0].unasked, false)
    assert.equal(w.link.status().state, 'open')
    assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).unasked, true) // on the disk still on
    for (const free of [false, true]) {
      w.link.dispose()
      if (free) rmSync(w.file + '.tmp', { recursive: true })
      w.link = w.build()
      assert.equal(w.link.status().unasked, false)
    }
    assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).unasked, false)
    assert.ok(!existsSync(w.file + '.blocked'))
    assert.equal(w.link.status().devices.length, 1)
  })
  /** the head arrives, then something happens, then the body */
  const slowBody = (w, path, data, change) =>
    new Promise((resolve, reject) => {
      const p = w.phone
      const body = JSON.stringify(data)
      const headers = { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': p.token, 'x-aihub-once': data.onceId, cookie: p.cookie, 'content-length': Buffer.byteLength(body) }
      const q = http.request({ host: '127.0.0.1', port: w.port, method: 'POST', path, agent: false, headers }, async (r) => {
        let text = ''
        for await (const c of r) text += c
        resolve({ status: r.statusCode, json: JSON.parse(text), text })
      })
      q.on('error', reject)
      q.write(body.slice(0, 5))
      setTimeout(async () => {
        await change()
        q.end(body.slice(5))
      }, 100)
    })
  const turn = (w) => () => {
    w.link.unasked(false)
    w.link.unasked(true)
  }
  const switched = { ok: false, error: 'blocked', message: T?.switched }
  await test('스위치 3: 본문을 받는 사이 껐다 켜면 거절하고, 같은 onceId 재시도도 거절', async () => {
    const w = keep(await inside())
    const p = w.phone
    w.link.unasked(true)
    for (const [path, body] of [['/api/send', send()], ['/api/answer', answer()]]) {
      const r = await slowBody(w, path, body, turn(w))
      assert.deepEqual([r.status, r.json], [200, switched]) // 200: a result, not "try again"
      assert.deepEqual((await p.post(path, body)).json, switched)
      assert.equal(w.calls.length, 0)
    }
    // the login was replaced as well: that request itself is told 'login', its repetition does not get through either
    const body = send('once-0020')
    no(await slowBody(w, '/api/send', body, async () => (turn(w)(), await p.login())), 401, 'login')
    assert.deepEqual((await p.post('/api/send', body)).json, switched)
    // not fresh, then the switch, then confirmed: the same
    w.clock.add = 11 * 60_000
    no(await p.post('/api/send', send('once-0021')), 401, 'fresh')
    turn(w)()
    await p.login()
    assert.deepEqual((await p.post('/api/send', send('once-0021'))).json, switched)
    assert.equal(w.calls.length, 0)
    assert.equal((await p.post('/api/send', send('once-0022'))).json.ok, true) // pressed anew
  })
  await test('스위치 4: 처리 중에 껐다 켜서 취소된 요청은, 응답을 잃고 다시 보내도 거절', async () => {
    const w = keep(await inside())
    const p = w.phone
    w.rooms.obey = true
    w.link.unasked(true)
    for (const [path, body] of [['/api/send', send()], ['/api/answer', answer()], ['/api/answer', answer({ onceId: 'once-0030', decision: 'deny' })]]) {
      let go
      w.rooms.alive = null
      w.rooms.hold = new Promise((r) => (go = r))
      const before = w.calls.length
      const first = p.post(path, body)
      for (let i = 0; i < 40 && !w.rooms.alive; i++) await sleep(25)
      turn(w)()
      go()
      assert.deepEqual((await first).json, switched)
      assert.deepEqual((await p.post(path, body)).json, switched)
      assert.equal(w.calls.length, before + 1)
      assert.equal((await p.post(path, { ...body, onceId: `new-${body.onceId}` })).json.ok, true)
    }
    // only the login was confirmed again meanwhile: nothing was done, the same id goes through
    let go
    w.rooms.alive = null
    w.rooms.hold = new Promise((r) => (go = r))
    const first = p.post('/api/send', send('once-0040'))
    for (let i = 0; i < 40 && !w.rooms.alive; i++) await sleep(25)
    const q = twin(p)
    await q.login()
    go()
    no(await first, 401, 'login')
    assert.equal((await q.post('/api/send', send('once-0040'))).json.ok, true)
    // what was done stays done, whatever the switch does later
    turn(w)()
    const n = w.calls.length
    assert.equal((await q.post('/api/send', send('once-0040'))).json.ok, true)
    assert.equal(w.calls.length, n)
    // stopping never depends on the switch
    assert.equal((await slowBody({ ...w, phone: q }, '/api/stop', { onceId: 'once-0050', roomId: 'r1', runId: 'run1' }, turn(w))).json.ok, true)
  })
  await test('스위치 5: 첫 요청의 본문이 늦고 같은 onceId 의 둘째가 먼저 끝나도 둘 다 거절', async () => {
    const w = keep(await inside())
    const p = w.phone
    w.link.unasked(true)
    for (const [path, body] of [['/api/send', send()], ['/api/answer', answer()]]) {
      let second
      const first = await slowBody(w, path, body, async () => {
        turn(w)()
        second = await p.post(path, body)
      })
      assert.deepEqual([second.json, first.json], [switched, switched])
      assert.equal(w.calls.length, 0)
    }
    // the first one broke off before its body came
    const cut = http.request({ host: '127.0.0.1', port: w.port, method: 'POST', path: '/api/send', agent: false, headers: { ...HEAD, origin: ORIGIN, 'content-type': 'application/json', 'x-aihub-token': p.token, 'x-aihub-once': 'once-0060', cookie: p.cookie, 'content-length': 50 } })
    cut.on('error', () => {})
    cut.write('{')
    await sleep(100)
    cut.destroy()
    await sleep(100)
    turn(w)()
    assert.deepEqual((await p.post('/api/send', send('once-0060'))).json, switched)
    assert.equal(w.calls.length, 0)
  })
  await test('onceId 머리글: 없거나 둘이거나 본문과 다르면 거절, 잘못된 요청이 자리를 채우지 못함', async () => {
    const w = keep(await inside())
    const p = w.phone
    const stop = { onceId: 'once-0003', roomId: 'r1', runId: 'run1' }
    for (const [path, body] of [['/api/send', send()], ['/api/answer', answer()], ['/api/stop', stop]]) {
      for (const h of [null, '', 'x', 'once-9999', 'once 0001']) no(await p.post(path, body, { 'x-aihub-once': h }), 400, 'bad')
      no(await p.post(path, body, { 'x-aihub-once': [body.onceId, body.onceId] }), 403, 'blocked')
    }
    assert.equal(w.calls.length, 0)
    for (let i = 0; i <= core.ONCE_MAX; i += 20) {
      const all = await Promise.all(Array.from({ length: 10 }, (_, k) => [p.post('/api/send', '{', { 'x-aihub-once': `broken-${i + k}` }), p.post('/api/send', send('once-0001'), { 'x-aihub-once': `differs-${i + k}` })]).flat().slice(0, 14))
      for (const r of all) no(r, 400, 'bad')
    }
    for (const [path, body] of [['/api/send', send()], ['/api/answer', answer()], ['/api/stop', stop]]) assert.equal((await p.post(path, body)).json.ok, true)
    // left-over places are few, those still under way are never given up
    const o = new core.Once()
    const held = o.reserve('held', 1)
    for (let i = 0; i < 5000; i++) o.reserve(`x${i}`, 1).release()
    assert.ok(o.began.size <= core.ONCE_LOOSE_MAX + 1)
    assert.equal(o.reserve('held', 2).no, 1)
    held.release()
    for (let i = 0; i < core.ONCE_MAX; i++) o.reserve(`y${i}`, 1).keep()
    assert.throws(() => o.reserve('more', 1), /로그아웃/)
    assert.equal(o.reserve('y0', 2).no, 1)
  })
  await test('시계를 되돌려도 끝난 로그인·지난 본인 확인·옛 요청은 살아나지 않음', async () => {
    const w = keep(await inside())
    const s = await sending(w)
    w.clock.add = 11 * 60_000
    assert.equal(s.alive(), false)
    no(await w.phone.post('/api/send', send()), 401, 'fresh')
    w.clock.add = 60_000
    assert.equal(s.alive(), false)
    no(await w.phone.post('/api/send', send()), 401, 'fresh')
    await s.end()
    w.clock.add = 13 * 60 * 60_000
    no(await w.phone.get('/api/rooms'), 401, 'login')
    w.clock.add = 60_000
    no(await w.phone.get('/api/rooms'), 401, 'login')
  })

  await test('기록은 30일, 매일 백업에는 기기 파일이 없음', () => {
    const file = join(dir, 'log.jsonl')
    const day = 24 * 60 * 60_000
    const line = (at) => ({ at, deviceId: 'd', device: 'x', what: 'send', ok: true })
    const l = new PhoneLog(file)
    const now = Date.now()
    writeFileSync(file, [line(now - 31 * day), line(now - 29 * day)].map((x) => JSON.stringify(x)).join('\n') + '\n깨진 줄\n')
    l.add(line(now))
    assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map((x) => JSON.parse(x).at), [now - 29 * day, now])
    const backup = readFileSync(new URL('../src/main/storage/backup.ts', import.meta.url), 'utf8')
    assert.deepEqual([...backup.matchAll(/copyFileSync\((\w+), join\(tmp/g)].map((m) => m[1]), ['settingsFile'])
    assert.ok(!backup.includes('phone-'))
  })
} finally {
  for (const w of live) w.link.dispose()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${count} tests passed`)
process.exit(0)

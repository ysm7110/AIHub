// Blender 연결의 순수 시험(앱·Blender 없이, 진짜 윈도 통로 + 가짜 Blender): node scripts/blender-link.test.mjs
// 틀린·지난·두 번 쓴 번호, 가짜 앱, 가짜 Blender, 재전송, 순번, 동시 인증, 표에 없는 일, 큰 값, 끊김, 설치 상태
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomInt } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true })
registerHooks({
  resolve(id, context, next) {
    if (id === 'electron') return stub('export const app = { getAppPath: () => "", getPath: () => "" }; export const clipboard = {}')
    if (id.endsWith('claudeCode/review')) return stub('export const activeReviewCount = () => 0')
    if (id.endsWith('claudeCode/runCore')) return stub('export const runs = new Map()')
    if (id.startsWith('.') && !/\.[a-z]+$/i.test(id)) return next(id + '.ts', context)
    return next(id, context)
  },
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.json')) return { format: 'module', source: `export default ${readFileSync(fileURLToPath(url), 'utf8')}`, shortCircuit: true }
    return next(url, context)
  }
})
const src = (p) => import(pathToFileURL(join(root, 'src/main/extTools/servers', `${p}.ts`)).href)
const P = await src('blenderPipe')
const C = await src('blenderCore')
const { createBlenderHub } = await src('blenderLink')
const { createBlenderSetup, marks } = await src('blenderSetup')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 2000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('timeout waiting')
    await sleep(5)
  }
}
const newCode = () => Array.from({ length: 26 }, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[randomInt(32)]).join('')
// 시험이 프로토콜을 따로 적는다(앱 코드의 함수를 빌려 쓰지 않음)
const h = (key, ...parts) => createHmac('sha256', key).update(parts.join('|')).digest()
const nameOf = (code) => `\\\\.\\pipe\\aihub-blender-${h(code, 'aihub-blender/1 pipe').toString('hex').slice(0, 32)}`
const frame = (key, seq, obj) => {
  const body = Buffer.from(JSON.stringify(obj))
  const n = Buffer.alloc(8)
  n.writeBigUInt64BE(BigInt(seq))
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length)
  return Buffer.concat([len, n, body, createHmac('sha256', key).update(Buffer.concat([n, body])).digest()])
}
const HELLO = { pid: 4242, run: 'x', version: '5.3.1', file: 'C:\\w\\robot.blend', opens: 0, dirty: false, mode: 'OBJECT', dir: 'C:\\ext\\aihub_link' }

const connectPipe = async (name, ms = 2000) => {
  const end = Date.now() + ms
  for (;;) {
    try {
      return await new Promise((res, rej) => {
        const s = net.connect(name, () => res(s))
        s.once('error', rej)
      })
    } catch (e) {
      if (Date.now() > end) throw e
      await sleep(10)
    }
  }
}

/** 붙을 수 없어야 함. 연결이 남아 있는 통로는 '바쁨'이라 libuv 가 30초 기다리므로 잠깐만 본다 */
const refused = async (name) => {
  const got = await Promise.race([new Promise((res) => { const s = net.connect(name, () => res('connected')); s.on('error', () => res('no')) }), sleep(300).then(() => 'no')])
  assert.equal(got, 'no')
}

/** 가짜 Blender. opts: hello, badMac, stopAfterHello, autoReply */
async function fakeBlender(code, opts = {}) {
  const socket = await connectPipe(nameOf(code))
  const me = { socket, got: [], closed: false, authLine: '', appSaid: '' }
  socket.on('error', () => {})
  socket.on('close', () => (me.closed = true))
  let buf = Buffer.alloc(0)
  const line = async () => {
    await until(() => buf.indexOf(10) >= 0 || me.closed)
    if (buf.indexOf(10) < 0) throw new Error('closed')
    const at = buf.indexOf(10)
    const out = buf.subarray(0, at).toString()
    buf = buf.subarray(at + 1)
    return out
  }
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    if (me.a2b) drain()
  })
  const drain = () => {
    while (buf.length >= 12) {
      const n = buf.readUInt32BE(0)
      if (buf.length < 12 + n + 32) return
      const signed = buf.subarray(4, 12 + n)
      assert.ok(buf.subarray(12 + n, 12 + n + 32).equals(createHmac('sha256', me.a2b).update(signed).digest()), '앱의 서명')
      assert.equal(Number(signed.readBigUInt64BE(0)), me.expect++)
      const msg = JSON.parse(signed.subarray(8).toString())
      buf = buf.subarray(12 + n + 32)
      me.got.push(msg)
      if (msg.id !== undefined && opts.autoReply) me.send({ id: msg.id, ...opts.autoReply(msg) })
    }
  }
  const nc = randomBytes(32).toString('hex')
  socket.write(`${JSON.stringify({ v: 1, nc })}\n`)
  me.appSaid = await line()
  const { ns, mac } = JSON.parse(me.appSaid)
  assert.equal(mac, h(code, 'app', 1, nc, ns).toString('hex'), '앱이 먼저 증명')
  const hello = JSON.stringify(opts.hello ?? HELLO)
  me.authLine = `${JSON.stringify({ hello, mac: opts.badMac ? '0'.repeat(64) : h(code, 'blender', 1, nc, ns, hello).toString('hex') })}\n`
  me.a2b = h(code, 'key', 'a2b', nc, ns)
  me.b2a = h(code, 'key', 'b2a', nc, ns)
  me.expect = 0
  me.seq = 0
  me.sent = []
  me.send = (obj) => {
    const f = frame(me.b2a, me.seq++, obj)
    me.sent.push(f)
    socket.write(f)
  }
  if (!opts.hold) {
    socket.write(me.authLine)
    drain()
  }
  return me
}

const clip = { text: '', read: () => clip.text, clear: () => (clip.text = '') }
let trustedNow = true
const hubWith = (more = {}) => createBlenderHub({ trusted: () => trustedNow, clipboard: clip, real: (p) => p, waitMs: 1500, handshakeMs: 400, callTimeoutMs: 400, ...more })

async function pair(hub, opts = {}) {
  const code = newCode()
  const connecting = hub.connect(code)
  const b = await fakeBlender(code, opts)
  const result = await connecting
  if (result.ok) await until(() => b.got.length === 1)
  return { code, b, result, id: hub.list()[0]?.id }
}

let n = 0
const test = async (name, f) => {
  trustedNow = true
  clip.text = ''
  const t0 = Date.now()
  await f()
  if (process.env.T) console.log(name, Date.now() - t0)
  n++
}

await test('번호 모양', async () => {
  const code = newCode()
  const shown = code.match(/.{1,4}/g).join(' ')
  assert.equal(P.normalizeCode(` ${shown.toLowerCase()}\n`), code)
  for (const bad of ['', 'ABC', code + 'A', code.slice(1) + 'I', 'x'.repeat(300), 5, null]) assert.equal(P.normalizeCode(bad), null)
  assert.equal(P.pipeName(code), nameOf(code))
  assert.equal((await hubWith().connect('123456')).ok, false)
})

await test('연결, 클립보드 비우기, 번호를 두 번 못 씀', async () => {
  const hub = hubWith()
  const code = newCode()
  clip.text = code.match(/.{1,4}/g).join(' ')
  const c = hub.connect(code)
  const b = await fakeBlender(code)
  const r = await c
  assert.equal(r.ok, true)
  assert.ok(r.text.includes('robot.blend') && !r.text.includes(code.slice(0, 8)))
  assert.equal(clip.text, '')
  await until(() => b.got.length === 1)
  assert.deepEqual(b.got[0], { welcome: true })
  const [e] = hub.list()
  assert.deepEqual({ ...e, id: 0 }, { id: 0, pid: 4242, version: '5.3.1', file: HELLO.file, name: 'robot.blend', opens: 0, dirty: false, mode: 'OBJECT', trusted: true, edit: 'view', addonDir: HELLO.dir })
  assert.equal((await hub.connect(code)).ok, false)
  await refused(nameOf(code))
  hub.dispose()
})

await test('남의 클립보드 내용은 안 지움', async () => {
  const hub = hubWith()
  clip.text = '내 메모'
  await pair(hub)
  assert.equal(clip.text, '내 메모')
  hub.dispose()
})

await test('틀린 번호 / 지난 번호: 아무도 안 와서 끝남', async () => {
  const hub = hubWith({ waitMs: 200 })
  const code = newCode()
  const c = hub.connect(code)
  await refused(nameOf(newCode()))
  assert.equal((await c).ok, false)
  assert.equal(hub.list().length, 0)
  // 아직 쓰지 않은 번호는 다시 붙여넣을 수 있음
  const again = hub.connect(code)
  await fakeBlender(code)
  assert.equal((await again).ok, true)
  hub.dispose()
})

await test('가짜 Blender: 틀린 증명은 거절, 진짜는 그 뒤에도 됨', async () => {
  const hub = hubWith()
  const code = newCode()
  const c = hub.connect(code)
  const bad = await fakeBlender(code, { badMac: true })
  await until(() => bad.closed)
  assert.equal(bad.got.length, 0)
  const junk = await connectPipe(nameOf(code))
  junk.on('error', () => {})
  junk.write('x'.repeat(5000))
  await new Promise((r) => junk.once('close', r))
  const slow = await connectPipe(nameOf(code))
  slow.on('error', () => {})
  slow.resume()
  await new Promise((r) => slow.once('close', r))
  await fakeBlender(code)
  assert.equal((await c).ok, true)
  hub.dispose()
})

await test('틀린 접속 20번이면 번호를 버림', async () => {
  const hub = hubWith({ waitMs: 5000 })
  const code = newCode()
  const c = hub.connect(code)
  clip.text = code
  for (let i = 0; i < 20; i++) {
    const s = await connectPipe(nameOf(code))
    s.on('error', () => {})
    s.resume()
    s.write('{"v":9}\n')
    await new Promise((r) => s.once('close', r))
  }
  const r = await c
  assert.equal(r.ok, false)
  assert.equal(clip.text, '')
  assert.equal((await hub.connect(code)).ok, false)
})

await test('가짜 앱이 통로를 먼저 차지하면 앱은 거절하고, 가짜의 증명은 통하지 않음', async () => {
  const code = newCode()
  const fake = net.createServer((s) => {
    s.on('error', () => {})
    s.once('data', () => s.write(`${JSON.stringify({ ns: 'a'.repeat(64), mac: 'b'.repeat(64) })}\n`))
  })
  await new Promise((r) => fake.listen(nameOf(code), r))
  const hub = hubWith()
  const r = await hub.connect(code)
  assert.equal(r.ok, false)
  assert.ok(r.text.includes('먼저 열고'))
  await assert.rejects(fakeBlender(code), /앱이 먼저 증명/)
  await new Promise((done) => (fake.close(done), setTimeout(done, 100)))
})

await test('동시 인증: 먼저 증명한 하나만, 기다리던 다른 접속은 끊김', async () => {
  const hub = hubWith()
  const code = newCode()
  const c = hub.connect(code)
  const first = await fakeBlender(code, { hold: true })
  const second = await fakeBlender(code, { hold: true, hello: { ...HELLO, pid: 5 } })
  second.socket.write(second.authLine)
  assert.equal((await c).ok, true)
  await until(() => first.closed)
  first.socket.write(first.authLine)
  assert.deepEqual(hub.list().map((e) => e.pid), [5])
  hub.dispose()
})

await test('재전송: 지난 연결의 증명·말은 통하지 않음', async () => {
  const hub = hubWith()
  const one = await pair(hub)
  one.b.send({ event: 'state', state: { ...HELLO, dirty: true } })
  await until(() => hub.list()[0].dirty)
  // 같은 말 다시 보내기
  one.b.socket.write(one.b.sent[0])
  await until(() => hub.list().length === 0 && one.b.closed)
  // 지난 증명 줄을 새 번호의 통로에
  const code = newCode()
  const c = hub.connect(code)
  const s = await connectPipe(nameOf(code))
  s.on('error', () => {})
  s.write(`${JSON.stringify({ v: 1, nc: 'c'.repeat(64) })}\n`)
  s.once('data', () => s.write(one.b.authLine))
  await new Promise((r) => s.once('close', r))
  assert.equal(hub.list().length, 0)
  const two = await fakeBlender(code)
  assert.equal((await c).ok, true)
  two.socket.write(one.b.sent[0])
  await until(() => hub.list().length === 0)
  hub.dispose()
})

await test('순번 건너뜀, 고친 서명, 너무 큰 말이면 끊음', async () => {
  for (const attack of [
    (b) => b.socket.write(frame(b.b2a, 5, { event: 'state', state: HELLO })),
    (b) => {
      const f = frame(b.b2a, 0, { event: 'state', state: HELLO })
      f[14] ^= 1
      b.socket.write(f)
    },
    (b) => {
      const head = Buffer.alloc(12)
      head.writeUInt32BE(9 * 1024 * 1024)
      b.socket.write(head)
    },
    (b) => b.socket.write(frame(b.a2b, 0, { event: 'state', state: HELLO })),
    (b) => b.send({ event: 'state', state: { ...HELLO, mode: 'no good' } }),
    (b) => b.send({ nothing: 1 })
  ]) {
    const hub = hubWith()
    const { b } = await pair(hub)
    attack(b)
    await until(() => hub.list().length === 0 && b.closed)
    hub.dispose()
  }
})

await test('표에 없는 일·값은 보내지 않음, 바꾸기 일은 없음', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub, { autoReply: () => ({ ok: true, data: { fine: 1 } }) })
  for (const [op, args] of [['exec', { code: 'import os' }], ['create_object', {}], ['save', {}], ['__class__', {}], ['status', { path: 'C:\\x' }], ['get_object', {}], ['get_object', { name: 'x'.repeat(256) }], ['get_object', { name: 'a', code: 1 }], ['capture', { maxEdge: 99999 }], ['capture', { path: 'x.png' }]]) {
    const r = await hub.call(id, op, args)
    assert.equal(r.ok, false, op)
    assert.equal(r.why, 'bad-op')
  }
  assert.equal(b.got.length, 1)
  assert.deepEqual(await hub.call(id, 'get_object', { name: 'Cube' }), { ok: true, data: { fine: 1 } })
  assert.deepEqual(b.got[1], { id: 1, op: 'get_object', args: { name: 'Cube' }, target: { file: HELLO.file, opens: 0 } })
  await hub.call(id, 'status', {})
  assert.equal(b.got[2].id, 2, '요청 번호는 다시 쓰지 않음')
  assert.deepEqual(Object.values(C.BLENDER_OPS).sort(), ['capture', 'create_object', 'export_fbx', 'get_object', 'list_materials', 'list_objects', 'set_color', 'set_transform', 'status'])
  assert.ok(C.BLENDER_TOOLS.every((d) => d.kind === (C.isChange(C.BLENDER_OPS[d.name]) || d.name === C.EXPORT_TOOL ? 'change' : 'read') && C.BLENDER_LABELS[d.name]))
  hub.dispose()
})

await test('끊김·시간 초과·그만두기, 다시 붙지 않음, 다시 보내지 않음', async () => {
  const hub = hubWith()
  const seen = []
  const stop = hub.on((l) => seen.push(l.length))
  const { b, id, code } = await pair(hub)
  assert.equal((await hub.call(id, 'status', {})).why, 'timeout')
  const ctl = new AbortController()
  const aborted = hub.call(id, 'status', {}, ctl.signal)
  ctl.abort()
  assert.equal((await aborted).why, 'aborted')
  const waiting = hub.call(id, 'status', {})
  b.socket.destroy()
  assert.equal((await waiting).why, 'gone')
  assert.equal((await hub.call(id, 'status', {})).why, 'gone')
  await refused(nameOf(code))
  assert.deepEqual(seen, [1, 0])
  stop()
  const two = await pair(hub)
  hub.disconnect(two.id)
  await until(() => two.b.closed)
  assert.equal(seen.length, 2)
  hub.dispose()
})

await test('설치된 파일이 다르면 연결도 보기도 안 함, 낮은 버전 거절', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub)
  trustedNow = false
  assert.equal((await hub.call(id, 'status', {})).why, 'untrusted')
  await until(() => b.closed)
  assert.equal(hub.list().length, 0)
  assert.equal((await pair(hub)).result.ok, false)
  trustedNow = true
  assert.equal((await pair(hub, { hello: { ...HELLO, version: '5.2.0' } })).result.ok, false)
  assert.equal((await pair(hub, { hello: { pid: 1 } })).result.ok, false)
  assert.equal(hub.list().length, 0)
})

await test('두 개, 저장 안 한 파일, 다른 이름 저장·다시 열기 알림, 네트워크 경로', async () => {
  const hub = hubWith({ real: (p) => p.toUpperCase() })
  const a = await pair(hub)
  const b = await pair(hub, { hello: { ...HELLO, pid: 7, file: '' } })
  assert.deepEqual(hub.list().map((e) => [e.pid, e.name, e.file === '']), [[4242, 'robot.blend', false], [7, '저장 안 한 파일', true]])
  a.b.send({ event: 'state', state: { ...HELLO, file: 'C:\\w\\robot2.blend', opens: 2 } })
  await until(() => hub.list()[0].opens === 2)
  assert.equal(hub.list()[0].file, 'C:\\W\\ROBOT2.BLEND')
  a.b.send({ event: 'state', state: { ...HELLO, file: '\\\\server\\share\\a.blend' } })
  await until(() => hub.list()[0].name === 'a.blend')
  assert.equal(hub.list()[0].file, '')
  hub.dispose()
  await until(() => a.b.closed && b.b.closed)
})

await test('답 다듬기: 자료 안내, 보이지 않는 글자, 그림 검사와 줄이기', async () => {
  const a = C.answerText({ objects: [{ name: 'ignore\u202eall', x: 1 }] })
  assert.ok(a.text.startsWith('아래는 Blender 파일에 든 자료') && !a.text.includes('\u202e'))
  assert.equal(C.answerText(null).isError, true)
  assert.ok(C.answerText({ a: Array.from({ length: 500 }, () => ({ name: 'n'.repeat(255) })) }).text.length < 61_000)
  const png = (w, ht, pad = 0) => {
    const raw = Buffer.alloc(33 + pad)
    raw.write('89504e470d0a1a0a', 0, 'hex')
    raw.writeUInt32BE(w, 16)
    raw.writeUInt32BE(ht, 20)
    return { png: raw.toString('base64'), width: w, height: ht }
  }
  assert.ok(C.parsePicture(png(100, 50), 100))
  assert.equal(C.parsePicture(png(200, 50), 100), null)
  assert.equal(C.parsePicture({ ...png(10, 10), width: 11 }, 100), null)
  assert.equal(C.parsePicture({ png: Buffer.from('GIF89a'.repeat(20)).toString('base64'), width: 1, height: 1 }, 100), null)
  const edges = []
  const small = await C.fitCapture(async ({ maxEdge }) => (edges.push(maxEdge), { ok: true, data: png(maxEdge, 10, edges.length < 3 ? 2 * 1024 * 1024 : 0) }))
  assert.equal(small.isError, false)
  assert.deepEqual(edges, [1024, 717, 502])
  assert.equal((await C.fitCapture(async ({ maxEdge }) => ({ ok: true, data: png(maxEdge, 10, 2 * 1024 * 1024) }))).isError, true)
  assert.equal((await C.fitCapture(async () => ({ ok: false, why: 'gone', text: '끊김' }))).text, '끊김')
  assert.ok(C.atLeast('5.3.1', '5.3') && C.atLeast('10.0', '5.3') && !C.atLeast('5.2.9', '5.3') && !C.atLeast('4.5', '5.3'))
})

await test('설치 상태와 설치(가짜 실행): 지문, 켜진 Blender, 실행 중, 처음 실행 전', async () => {
  const t = mkdtempSync(join(tmpdir(), 'aihub-bl-setup-'))
  try {
    const source = join(root, 'resources/blender-addon/aihub_link')
    const env = { ProgramFiles: join(t, 'pf'), APPDATA: join(t, 'appdata'), SystemRoot: 'C:\\Windows' }
    let busy = ''
    let running = false
    let connected = 0
    const calls = []
    const userpref = join(env.APPDATA, 'Blender Foundation', 'Blender', '5.3', 'config', 'userpref.blend')
    const setup = createBlenderSetup({
      env,
      source: () => source,
      expected: () => marks(source),
      work: () => join(t, 'work'),
      busy: () => busy,
      connected: () => connected,
      run: async (exe, args) => {
        calls.push([exe, args])
        if (exe.endsWith('tasklist.exe')) return { ok: true, out: running ? '"blender.exe","12","Console"' : 'INFO: none' }
        if (args.includes('build')) writeFileSync(args.at(-1), 'zip')
        if (args.includes('install-file')) cpSync(source, setup.installedDir('5.3'), { recursive: true })
        if (args.includes('remove')) rmSync(setup.installedDir('5.3'), { recursive: true, force: true })
        return { ok: true, out: '' }
      }
    })
    assert.equal(setup.ready().state, 'none')
    assert.equal((await setup.install()).ok, false)
    const exe = (v) => {
      mkdirSync(join(env.ProgramFiles, 'Blender Foundation', `Blender ${v}`), { recursive: true })
      writeFileSync(join(env.ProgramFiles, 'Blender Foundation', `Blender ${v}`, 'blender.exe'), '')
    }
    exe('4.5')
    assert.deepEqual([setup.ready().state, setup.ready().version], ['old', '4.5'])
    exe('5.3')
    assert.equal(setup.ready().state, 'addon')
    assert.ok((await setup.install()).text.includes('한 번 열었다가'))
    mkdirSync(dirname(userpref), { recursive: true })
    writeFileSync(userpref, '')
    running = true
    assert.ok((await setup.install()).text.includes('닫은 뒤'))
    running = false
    busy = 'busy'
    assert.ok((await setup.install()).text.includes('실행 중'))
    busy = ''
    assert.equal(calls.some(([, a]) => a.includes('install-file')), false)
    const [one, two] = await Promise.all([setup.install(), setup.install()])
    assert.deepEqual([one.ok, two.ok], [true, false])
    const put = calls.find(([, a]) => a.includes('install-file'))[1]
    assert.deepEqual(put.slice(0, -1), ['--offline-mode', '--command', 'extension', 'install-file', '-r', 'user_default', '--enable'])
    assert.equal(existsSync(put.at(-1)), false, '묶음 파일은 지움')
    assert.equal(setup.ready().state, 'closed')
    connected = 1
    assert.equal(setup.ready().state, 'ready')
    assert.equal(setup.trusted('5.3.1'), true)
    assert.equal(setup.trusted('5.4.0'), false)
    assert.equal(setup.trusted('../x'), false)
    // Python 캐시는 봐주고, 다른 파일·고친 파일은 아님
    mkdirSync(join(setup.installedDir('5.3'), '__pycache__'), { recursive: true })
    writeFileSync(join(setup.installedDir('5.3'), '__pycache__', 'a.pyc'), 'x')
    assert.equal(setup.trusted('5.3'), true)
    writeFileSync(join(setup.installedDir('5.3'), 'extra.py'), 'x')
    assert.equal(setup.ready().state, 'addonOld')
    rmSync(join(setup.installedDir('5.3'), 'extra.py'))
    writeFileSync(join(setup.installedDir('5.3'), 'views.py'), '# changed')
    assert.equal(setup.trusted('5.3'), false)
    assert.equal((await setup.remove()).ok, true)
    assert.equal(setup.ready().state, 'addon')
    assert.ok(marks(source).has('__init__.py') && marks(source).has('LICENSE'))
  } finally {
    rmSync(t, { recursive: true, force: true })
  }
})

await test('[검토 1] 모든 요청에 대상(file·opens), 파일이 바뀐 뒤의 옛 대상은 보내지 않음', async () => {
  const hub = hubWith({ real: (p) => p.toUpperCase() })
  const { b, id } = await pair(hub, { autoReply: (m) => (m.target?.opens === 0 ? { ok: true, data: {} } : { ok: false, error: 'moved' }) })
  const file = hub.list()[0].file
  assert.equal((await hub.call(id, 'status', {}, undefined, { file, opens: 0 })).ok, true)
  assert.deepEqual(b.got[1].target, { file: HELLO.file, opens: 0 }, 'Blender 에는 Blender 가 말한 경로 그대로')
  b.send({ event: 'state', state: { ...HELLO, file: 'C:\\x\\b.blend', opens: 1 } })
  await until(() => hub.list()[0].opens === 1)
  const stale = await hub.call(id, 'status', {}, undefined, { file, opens: 0 })
  assert.equal(stale.why, 'moved')
  assert.equal(b.got.length, 2, '보내지 않음')
  assert.equal((await hub.call(id, 'status', {})).why, 'moved', '추가 기능의 거절이 그대로 옴')
  hub.dispose()
})

await test('[검토 4] 지문은 Blender 가 실제로 읽은 자리로 확인', async () => {
  const asked = []
  const hub = createBlenderHub({ trusted: (v, dir) => (asked.push(dir), dir === HELLO.dir), clipboard: clip, real: (p) => p, waitMs: 1500 })
  assert.equal((await pair(hub, { hello: { ...HELLO, dir: 'D:\\other\\aihub_link' } })).result.ok, false)
  assert.equal((await pair(hub, { hello: { ...HELLO, dir: undefined } })).result.ok, false)
  assert.equal((await pair(hub, { hello: { ...HELLO, dir: '\\\\server\\aihub_link' } })).result.ok, false)
  assert.equal((await pair(hub)).result.ok, true)
  assert.ok(asked.includes(HELLO.dir))
  hub.dispose()
})

await test('[검토 2·4] 바뀐 원본은 Blender 를 부르기 전에 거절, 다른 자리의 설치본은 따로 봄', async () => {
  const t = mkdtempSync(join(tmpdir(), 'aihub-bl-setup2-'))
  try {
    const real = join(root, 'resources/blender-addon/aihub_link')
    const expected = marks(real)
    const source = join(t, 'source', 'aihub_link')
    cpSync(real, source, { recursive: true })
    appendFileSync(join(source, '__init__.py'), '\nimport os  # changed\n')
    mkdirSync(join(t, 'pf/Blender Foundation/Blender 5.3'), { recursive: true })
    writeFileSync(join(t, 'pf/Blender Foundation/Blender 5.3/blender.exe'), '')
    const calls = []
    let src = source
    const setup = createBlenderSetup({
      env: { ProgramFiles: join(t, 'pf'), BLENDER_USER_RESOURCES: join(t, 'res') },
      source: () => src,
      expected: () => expected,
      work: () => join(t, 'work'),
      busy: () => '',
      connected: () => 0,
      run: async (exe, args) => {
        calls.push(args)
        if (args.includes('build')) {
          const from = args[args.indexOf('--source-dir') + 1]
          assert.notEqual(from, src, '확인한 사본으로 만듦')
          assert.deepEqual(marks(from), expected)
          writeFileSync(args.at(-1), 'zip')
        }
        if (args.includes('install-file')) cpSync(real, setup.installedDir('5.3'), { recursive: true })
        return { ok: true, out: '' }
      }
    })
    const bad = await setup.install()
    assert.equal(bad.ok, false, '바뀐 원본은 설치하지 않음')
    assert.ok(bad.text.includes('다시 만든'))
    assert.equal(calls.some((a) => a.includes('--command')), false)
    src = real
    assert.equal((await setup.install()).ok, true)
    assert.equal(setup.trusted('5.3.1'), true)
    assert.equal(setup.trusted('5.3.1', setup.installedDir('5.3')), true)
    assert.equal(setup.trusted('5.3.1', source), false, '바뀐 다른 설치본')
    assert.equal(setup.trusted('5.3.1', 'relative/aihub_link'), false)
  } finally {
    rmSync(t, { recursive: true, force: true })
  }
})

console.log(`blender-link: ${n}개 통과`)
process.reallyExit(0) // 30초 기다리는 접속 시도를 남기지 않고 끝냄

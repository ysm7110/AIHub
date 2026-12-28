// Blender 바꾸기의 앱 쪽 순수 시험(앱·Blender 없이, 가짜 Blender 와 가운데 끼는 중계자): node scripts/blender-edit.test.mjs
// 두 번째 열쇠, 확인 숫자, 양쪽 확인, 계획과 실행. 번호·숫자·열쇠는 출력하지 않아요. 추가 기능 쪽은 blender-addon.test.mjs.
import assert from 'node:assert/strict'
import { createDiffieHellman, createHash, createHmac, getDiffieHellman, randomBytes, randomInt } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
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
// 윈도 밖(GitHub 검사)에서는 통로 이름이 파일이 됨: 저장소 밖에서
if (process.platform !== 'win32') process.chdir(mkdtempSync(join(tmpdir(), 'aihub-bl-edit-')))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 2000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('timeout waiting')
    await sleep(5)
  }
}
const newCode = () => Array.from({ length: 26 }, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[randomInt(32)]).join('')

// ---------- 시험이 프로토콜을 따로 적는다(앱의 함수를 빌려 쓰지 않음) ----------
const h = (key, ...parts) => createHmac('sha256', key).update(parts.join('|')).digest()
const nameOf = (code) => `\\\\.\\pipe\\aihub-blender-${h(code, 'aihub-blender/1 pipe').toString('hex').slice(0, 32)}`
const lp = (...parts) =>
  Buffer.concat(
    parts.flatMap((p) => {
      const raw = Buffer.from(p)
      const n = Buffer.alloc(4)
      n.writeUInt32BE(raw.length)
      return [n, raw]
    })
  )
const PRIME = BigInt(`0x${getDiffieHellman('modp14').getPrime('hex')}`)
const big = (n) => Buffer.from(n.toString(16).padStart(512, '0'), 'hex')
const commitOf = (b) => createHash('sha256').update(lp('commit', b)).digest()
const valuesOf = (z, bound, c, a, b) => {
  const t = createHash('sha256').update(lp('1', 'app', 'blender', bound.nc, bound.ns, bound.hello, c, a, b)).digest()
  const of = (...p) => createHmac('sha256', z).update(lp(...p)).digest()
  return { digits: String(of('sas', t).readBigUInt64BE(0) % 1000000n).padStart(6, '0'), a2b: of('edit', 'a2b', t), b2a: of('edit', 'b2a', t) }
}
const dhHalf = () => {
  const d = getDiffieHellman('modp14')
  const pub = d.generateKeys()
  return { pub: Buffer.concat([Buffer.alloc(256 - pub.length), pub]), shared: (other) => big(BigInt(`0x${d.computeSecret(other).toString('hex')}`)) }
}

const frame = (key, seq, obj) => {
  const body = Buffer.from(JSON.stringify(obj))
  const n = Buffer.alloc(8)
  n.writeBigUInt64BE(BigInt(seq))
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length)
  return Buffer.concat([len, n, body, createHmac('sha256', key).update(Buffer.concat([n, body])).digest()])
}
/** reads signed messages with whatever key `key()` gives now */
const reader = (key, got) => {
  let buf = Buffer.alloc(0)
  return (data) => {
    buf = Buffer.concat([buf, data])
    while (buf.length >= 12) {
      const n = buf.readUInt32BE(0)
      if (buf.length < 12 + n + 32) return
      const signed = buf.subarray(4, 12 + n)
      const good = buf.subarray(12 + n, 12 + n + 32).equals(createHmac('sha256', key()).update(signed).digest())
      const msg = JSON.parse(signed.subarray(8).toString())
      buf = buf.subarray(12 + n + 32)
      got(msg, good, Number(signed.readBigUInt64BE(0)))
    }
  }
}

const HELLO = { pid: 4242, version: '5.3.1', file: 'C:\\w\\robot.blend', opens: 0, dirty: false, mode: 'OBJECT', dir: 'C:\\ext\\aihub_link' }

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

/** A fake Blender add-on. opts: cheat (change one step), plan (answer of the plan op), reply(msg) for other requests */
async function fakeBlender(code, opts = {}, pipeAt = nameOf(code)) {
  const socket = await connectPipe(pipeAt)
  const me = { socket, got: [], closed: false, seq: 0, expect: 0, bad: 0, digits: '', keys: null }
  socket.on('error', () => {})
  socket.on('close', () => (me.closed = true))
  const nc = randomBytes(32).toString('hex')
  let line = Buffer.alloc(0)
  socket.write(`${JSON.stringify({ v: 1, nc })}\n`)
  const first = await new Promise((res) => {
    const read = (d) => {
      line = Buffer.concat([line, d])
      if (line.indexOf(10) < 0) return
      socket.off('data', read)
      res(line.subarray(0, line.indexOf(10)).toString())
    }
    socket.on('data', read)
  })
  const { ns, mac } = JSON.parse(first)
  assert.equal(mac, h(code, 'app', 1, nc, ns).toString('hex'))
  const hello = JSON.stringify(opts.hello ?? HELLO)
  const bound = { nc, ns, hello }
  me.keys = { a2b: h(code, 'key', 'a2b', nc, ns), b2a: h(code, 'key', 'b2a', nc, ns) }
  me.old = me.keys
  me.send = (obj) => socket.write(frame(me.keys.b2a, me.seq++, obj))
  const x = dhHalf()
  let c, a
  const handle = (msg, good, seq) => {
    if (!good || seq !== me.expect++) return void me.bad++
    me.got.push(msg)
    if (msg.edit === 'begin') {
      c = commitOf(x.pub)
      me.send({ edit: 'commit', c: c.toString('hex') })
    } else if (msg.edit === 'A') {
      a = Buffer.from(msg.a, 'hex')
      const b = opts.otherB ? dhHalf().pub : (opts.b ?? x.pub)
      if (opts.b) c = null
      const reveal = frame(me.keys.b2a, me.seq++, { edit: 'B', b: b.toString('hex') })
      const v = valuesOf(x.shared(a), bound, c ?? commitOf(b), a, b)
      socket.write(opts.across ? Buffer.concat([reveal, frame(me.keys.b2a, me.seq, { edit: 'confirm' })]) : reveal)
      me.keys = v
      me.digits = v.digits
      me.seq = 0
      me.expect = 0
    } else if (msg.id !== undefined) {
      const answer = msg.op === 'plan' ? opts.plan?.(msg.args) : opts.reply?.(msg)
      if (answer) me.send({ id: msg.id, ...answer })
    }
  }
  // the value the app promised to accept: a bad one still comes with a matching commitment
  if (opts.b) {
    const real = me.send
    me.send = (obj) => real(obj.edit === 'commit' ? { edit: 'commit', c: commitOf(opts.b).toString('hex') } : obj)
  }
  socket.on('data', reader(() => me.keys.a2b, handle))
  socket.write(`${JSON.stringify({ hello, mac: h(code, 'blender', 1, nc, ns, hello).toString('hex') })}\n`)
  await until(() => me.got.some((m) => m.welcome) || me.closed)
  return me
}

const PLAN = (args) => {
  const v = args.args
  const after = Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'name'))
  return {
    ok: true,
    data: {
      op: args.op,
      before: args.op === 'create_object' ? {} : args.op === 'set_color' ? { material: null, color: null } : Object.fromEntries(Object.keys(after).map((k) => [k, [0, 0, 0]])),
      after: args.op === 'create_object' ? { location: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...after } : after,
      names: { object: v.name ?? 'Cube', scene: 'Scene', ...(args.op === 'set_color' ? { material: 'AIHub_Cube' } : args.op === 'create_object' ? { collection: 'Collection' } : {}) },
      mark: createHash('sha256').update(JSON.stringify(args)).digest('hex')
    }
  }
}

const clip = { read: () => '', clear: () => {} }
const hubWith = (more = {}) => createBlenderHub({ trusted: () => true, clipboard: clip, real: (p) => p, waitMs: 1500, handshakeMs: 800, callTimeoutMs: 400, editMs: 5000, ...more })
async function pair(hub, opts = {}) {
  const code = newCode()
  const connecting = hub.connect(code)
  const b = await fakeBlender(code, { plan: PLAN, ...opts })
  assert.equal((await connecting).ok, true)
  const id = hub.list().find((e) => e.pid === (opts.hello ?? HELLO).pid).id
  return { code, b, id }
}
const state = (hub, id) => hub.list().find((e) => e.id === id)?.edit
const target = (hub, id) => {
  const e = hub.list().find((x) => x.id === id)
  return { file: e.file, opens: e.opens }
}
/** both buttons; returns when open */
async function openEdit(hub, id, b) {
  const started = await hub.startEdit(id)
  assert.equal(started.ok, true)
  assert.ok(started.digits === b.digits && /^\d{6}$/.test(b.digits), '두 화면의 숫자가 같음')
  assert.equal(hub.confirmEdit(id).ok, true)
  b.send({ edit: 'confirm' })
  await until(() => state(hub, id) === 'open')
}
const changes = (b) => b.got.filter((m) => m.op && m.op !== 'status')

let n = 0
const test = async (name, f) => {
  await f()
  n++
  if (process.env.T) console.log('통과:', name)
}

await test('Node 와 Python 의 공통 시험값', async () => {
  const v = JSON.parse(readFileSync(join(root, 'scripts/blender-edit-vectors.json'), 'utf8'))
  const prime = getDiffieHellman('modp14').getPrime()
  const side = (hex) => {
    const d = createDiffieHellman(prime, 2)
    d.setPrivateKey(Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex'))
    return d
  }
  const [a, b] = [side(v.a), side(v.b)]
  const pad = (x) => big(BigInt(`0x${x.toString('hex')}`))
  const A = pad(a.generateKeys())
  const B = pad(b.generateKeys())
  const z = pad(a.computeSecret(B))
  const bound = { nc: v.nc, ns: v.ns, hello: Buffer.from(v.hello, 'utf8') }
  assert.equal(P.commitment(B).toString('hex'), v.commitment)
  const got = P.editValues(z, bound, P.commitment(B), A, B)
  assert.deepEqual([got.digits, got.toBlender.toString('hex'), got.toApp.toString('hex')], [v.digits, v.a2b, v.b2a])
})

await test('양쪽이 눌러야 열림: 보기 → 확인 중 → (앱만 누름) → 열림, 순서는 어느 쪽이든', async () => {
  for (const first of ['app', 'blender']) {
    const hub = hubWith()
    const { b, id } = await pair(hub)
    assert.equal(state(hub, id), 'view')
    const before = await hub.plan(id, 'set_transform', { name: 'Cube', location: [1, 0, 0] }, target(hub, id))
    assert.equal(before.why, 'not-open', '확인 전 plan')
    assert.equal(b.got.length, 1, '보내지 않음')
    const started = await hub.startEdit(id)
    assert.ok(started.digits === b.digits)
    assert.equal(state(hub, id), 'checking')
    assert.ok(!JSON.stringify(hub.list()).includes(started.digits), '숫자는 목록에 없음')
    assert.equal((await hub.plan(id, 'set_color', { name: 'Cube', color: [1, 0, 0] }, target(hub, id))).why, 'checking')
    assert.equal((await hub.call(id, 'status', {})).why, 'checking')
    if (first === 'app') {
      assert.equal(hub.confirmEdit(id).ok, true)
      assert.equal(state(hub, id), 'waiting')
      assert.equal(hub.confirmEdit(id).ok, false, '두 번 누름')
      assert.equal((await hub.plan(id, 'set_color', { name: 'Cube', color: [1, 0, 0] }, target(hub, id))).ok, false, '한쪽만 확인')
      b.send({ edit: 'confirm' })
    } else {
      b.send({ edit: 'confirm' })
      await sleep(40)
      assert.equal(state(hub, id), 'checking', '한쪽만 확인')
      assert.equal((await hub.plan(id, 'set_color', { name: 'Cube', color: [1, 0, 0] }, target(hub, id))).ok, false)
      assert.equal(hub.confirmEdit(id).ok, true)
    }
    await until(() => state(hub, id) === 'open')
    await until(() => b.got.some((m) => m.edit === 'confirm'))
    assert.equal(b.bad, 0, '모두 새 열쇠와 0 부터의 순번')
    assert.equal((await hub.startEdit(id)).ok, false)
    hub.dispose()
  }
})

await test('새 열쇠 뒤에 옛 열쇠의 말이 오면 끊음 (번호를 아는 중계자의 끼워 넣기)', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub)
  await openEdit(hub, id, b)
  b.socket.write(frame(b.old.b2a, 1, { event: 'state', state: { ...HELLO, dirty: true } }))
  await until(() => hub.list().length === 0 && b.closed)
})

/** A relay that knows the code. It puts its own value in the middle (swap), or only passes on. */
async function relayed(hub, swap) {
  const code = newCode()
  const connecting = hub.connect(code)
  // the real Blender's side of the relay: a pipe of its own
  const inner = nameOf(newCode())
  const out = []
  let up
  const server = net.createServer((down) => {
    let lines = 0
    let keys, bound, toApp, toBlender, mitm, cFromBlender
    down.on('error', () => {})
    up.on('error', () => {})
    const seq = { up: 0, down: 0 }
    const sendUp = (m) => up.write(frame(keys.b2a, seq.up++, m))
    const sendDown = (m) => down.write(frame(keys.a2b, seq.down++, m))
    let nc, ns
    const fromUp = reader(() => keys.a2b, (m) => {
      if (swap && m.edit === 'A') {
        toBlender = dhHalf()
        return sendDown({ edit: 'A', a: toBlender.pub.toString('hex') })
      }
      sendDown(m)
    })
    const fromDown = reader(() => keys.b2a, (m) => {
      if (swap && m.edit === 'commit') {
        mitm = dhHalf()
        cFromBlender = m.c
        return sendUp({ edit: 'commit', c: commitOf(mitm.pub).toString('hex') })
      }
      if (swap && m.edit === 'B') return sendUp({ edit: 'B', b: mitm.pub.toString('hex') })
      sendUp(m)
    })
    // handshake lines pass as they are
    const lineThrough = (from, to, then) => {
      let buf = Buffer.alloc(0)
      const read = (d) => {
        buf = Buffer.concat([buf, d])
        const at = buf.indexOf(10)
        if (at < 0) return
        from.off('data', read)
        to.write(buf.subarray(0, at + 1))
        then(JSON.parse(buf.subarray(0, at).toString()))
      }
      from.on('data', read)
    }
    lineThrough(down, up, (one) => {
      nc = one.nc
      lineThrough(up, down, (two) => {
        ns = two.ns
        lineThrough(down, up, () => {
          keys = { a2b: h(code, 'key', 'a2b', nc, ns), b2a: h(code, 'key', 'b2a', nc, ns) }
          down.on('data', fromDown)
          up.on('data', fromUp)
        })
      })
    })
  })
  await new Promise((r) => server.listen(inner, r))
  up = await connectPipe(nameOf(code))
  const b = await fakeBlender(code, {}, inner)
  assert.equal((await connecting).ok, true)
  return { b, id: hub.list()[0].id, close: () => (server.close(), up.destroy(), b.socket.destroy()) }
}

await test('가운데에서 공개값을 바꾸면 두 화면의 숫자가 다름', async () => {
  const hub = hubWith()
  const r = await relayed(hub, true)
  const started = await hub.startEdit(r.id)
  assert.equal(started.ok, true)
  assert.ok(started.digits !== r.b.digits, '숫자가 다름')
  r.close()
  hub.dispose()
})

await test('가운데에서 그대로 전달만 하면 새 열쇠를 모름: 옛 열쇠로 끼워 넣으면 끊김', async () => {
  const hub = hubWith()
  const code = newCode()
  const c = hub.connect(code)
  const b = await fakeBlender(code, { plan: PLAN })
  await c
  const id = hub.list()[0].id
  await openEdit(hub, id, b)
  // what the relay has: the code and both nonces -> the old keys only
  b.socket.write(frame(b.old.b2a, b.seq, { id: 1, ok: true, data: {} }))
  await until(() => hub.list().length === 0)
})

await test('commit 과 다른 B, 범위 밖 공개값, 전환 경계를 넘은 바이트 → 끊음', async () => {
  for (const opts of [{ otherB: true }, { b: big(1n) }, { b: big(PRIME - 1n) }, { b: big(0n) }, { b: big(5n).subarray(1) }, { across: true }]) {
    const hub = hubWith()
    const { b, id } = await pair(hub, opts)
    const r = await hub.startEdit(id)
    assert.equal(r.ok, false, Object.keys(opts)[0])
    assert.equal(r.digits, undefined)
    await until(() => hub.list().length === 0 && b.closed)
  }
})

await test('순서가 아닌 말은 끊음: 시작하지 않은 확인, 두 번 확인, 확인 중의 답과 상태 알림', async () => {
  for (const act of [async (b, hub, id) => (await hub.startEdit(id), b.send({ event: 'state', state: { ...HELLO, dirty: true } })), async (b, hub, id) => (await hub.startEdit(id), b.send({ edit: 'confirm', event: 'state', state: { ...HELLO, dirty: true } })), (b) => b.send({ edit: 'confirm' }), (b) => b.send({ edit: 'B', b: '00' }), async (b, hub, id) => (await hub.startEdit(id), b.send({ edit: 'confirm' }), b.send({ edit: 'confirm' })), async (b, hub, id) => (await hub.startEdit(id), b.send({ id: 1, ok: true, data: {} }))]) {
    const hub = hubWith()
    const { b, id } = await pair(hub)
    await act(b, hub, id)
    await until(() => hub.list().length === 0 && b.closed)
    assert.equal(hub.confirmEdit(id).ok, false)
  }
})

await test('60초(시험에서는 짧게) 넘으면 연결을 버림, 그만두기, 다시 연결한 뒤 옛 단추', async () => {
  const hub = hubWith({ editMs: 300 })
  const one = await pair(hub)
  await hub.startEdit(one.id)
  await until(() => one.b.closed, 3000)
  assert.equal(hub.confirmEdit(one.id).ok, false)
  const two = await pair(hub)
  assert.equal(hub.confirmEdit(two.id).ok, false, '숫자를 보기 전에는 누를 수 없음')
  await hub.startEdit(two.id)
  assert.equal(hub.cancelEdit(two.id).ok, true)
  await until(() => two.b.closed)
  assert.equal(two.b.got.at(-1).edit, 'cancel')
  const three = await pair(hub)
  await hub.startEdit(three.id)
  assert.equal(hub.confirmEdit(two.id).ok, false, '옛 연결의 단추')
  assert.equal(state(hub, three.id), 'checking')
  hub.dispose()
})

await test('60초가 지난 뒤 온 확인·단추로는 열리지 않음 (시간 재기가 아직 안 돌았어도)', async () => {
  // the button: the app was busy past the time, the timer has not run yet
  const busy = hubWith({ editMs: 150 })
  const one = await pair(busy)
  await busy.startEdit(one.id)
  one.b.send({ edit: 'confirm' })
  await sleep(30)
  const end = performance.now() + 200
  while (performance.now() < end);
  assert.equal(busy.confirmEdit(one.id).ok, false, '앱 단추')
  await until(() => busy.list().length === 0)
  // Blender's word, and its second value, after the time (the clock moved, the timer is far off)
  for (const when of ['confirm', 'reveal']) {
    let later = 0
    const hub = hubWith({ now: () => performance.now() + later })
    const { b, id } = await pair(hub)
    if (when === 'reveal') {
      const started = hub.startEdit(id)
      later = 6000
      assert.equal((await started).ok, false, '늦은 공개값')
    } else {
      await hub.startEdit(id)
      assert.equal(hub.confirmEdit(id).ok, true)
      later = 6000
      b.send({ edit: 'confirm' })
    }
    await until(() => hub.list().length === 0 && b.closed)
  }
})

await test('기다리던 요청은 확인을 시작하면 버림', async () => {
  const hub = hubWith()
  const { id } = await pair(hub)
  const waiting = hub.call(id, 'status', {})
  const started = hub.startEdit(id)
  assert.equal((await waiting).why, 'checking')
  assert.equal((await started).ok, true)
  hub.dispose()
})

await test('계획은 카드 그대로 한 번만: 고친 계획·두 번·바뀐 파일은 안 보냄, 기한을 넣음', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub, { reply: () => ({ ok: true, data: { done: true } }) })
  await openEdit(hub, id, b)
  const t = target(hub, id)
  const ask = (args, op = 'set_transform') => hub.plan(id, op, args, t)
  const p = await ask({ name: 'Cube', location: [1, 2, 3] })
  assert.equal(p.ok, true)
  assert.equal((await hub.run(id, { ...p.plan, after: { location: [9, 9, 9] } }, t)).why, 'stale')
  assert.equal((await hub.run(id, { ...p.plan, mark: '0'.repeat(64) }, t)).why, 'stale')
  const sent = Date.now()
  assert.equal((await hub.run(id, p.plan, t)).ok, true)
  const req = changes(b).at(-1)
  assert.equal(req.op, 'set_transform')
  assert.deepEqual(req.args, { plan: p.plan })
  assert.ok(req.until >= sent && req.until <= Date.now() + 400, '벽시계 기한')
  assert.deepEqual(req.target, { file: HELLO.file, opens: 0 })
  assert.equal((await hub.run(id, p.plan, t)).why, 'stale', '같은 계획 두 번')
  assert.equal(changes(b).filter((m) => m.op === 'set_transform').length, 1)
  const old = await ask({ name: 'Cube', location: [5, 0, 0] })
  b.send({ event: 'state', state: { ...HELLO, opens: 1 } })
  await until(() => hub.list()[0].opens === 1)
  assert.equal((await hub.run(id, old.plan, t)).why, 'moved')
  assert.equal((await hub.run(id, old.plan, target(hub, id))).why, 'stale', '파일이 바뀌면 계획은 버림')
  hub.dispose()
})

await test('카드 뒤에 링크가 다른 곳을 가리키면 안 보냄, 풀 수 없는 경로는 바꾸지 않음, 저장 안 한 파일 보기는 그대로', async () => {
  let at = (p) => p
  const hub = hubWith({ real: (p) => at(p) })
  const { b, id } = await pair(hub, { reply: () => ({ ok: true, data: {} }) })
  await openEdit(hub, id, b)
  const t = target(hub, id)
  const ask = () => hub.plan(id, 'set_color', { name: 'Cube', color: [1, 0, 0] }, target(hub, id))
  const p = await ask()
  const sent = changes(b).length
  at = () => 'D:\\outside\\robot.blend'
  assert.equal((await hub.run(id, p.plan, t)).why, 'moved')
  assert.equal((await ask()).why, 'moved')
  at = () => {
    throw new Error('gone')
  }
  assert.equal((await hub.run(id, p.plan, t)).why, 'moved')
  // unresolvable already when Blender told of it
  b.send({ event: 'state', state: { ...HELLO, opens: 1 } })
  await until(() => hub.list()[0].opens === 1)
  assert.equal(hub.list()[0].file, '')
  assert.equal((await ask()).why, 'moved')
  assert.equal((await hub.run(id, p.plan, target(hub, id))).why, 'moved')
  assert.equal(changes(b).length, sent, '아무것도 보내지 않음')
  at = (x) => x
  b.send({ event: 'state', state: { ...HELLO, file: '', opens: 2 } })
  await until(() => hub.list()[0].opens === 2)
  assert.equal((await hub.call(id, 'status', {}, undefined, target(hub, id))).ok, true, '저장 안 한 파일 보기')
  hub.dispose()
})

await test('보냈는데 답이 없으면 확인 필요, 보내기 전에 그만두면 아님', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub)
  await openEdit(hub, id, b)
  const t = target(hub, id)
  const plan = async (x) => (await hub.plan(id, 'set_color', { name: 'Cube', color: [x, 0, 0] }, t)).plan
  assert.equal((await hub.run(id, await plan(0.1), t)).why, 'unsure', '시간 초과')
  const ctl = new AbortController()
  const first = await plan(0.2)
  ctl.abort()
  assert.equal((await hub.run(id, first, t, ctl.signal)).why, 'aborted')
  const later = new AbortController()
  const running = hub.run(id, first, t, later.signal)
  later.abort()
  assert.equal((await running).why, 'unsure')
  const lost = hub.run(id, await plan(0.3), t)
  b.socket.destroy()
  assert.equal((await lost).why, 'unsure', '끊김')
  assert.equal((await hub.run(id, first, t)).why, 'gone')
})

await test('카드에 꼭 있어야 할 것이 빠지거나 더 있는 계획은 받지 않음', async () => {
  const asked = { create_object: { kind: 'cube' }, set_transform: { name: 'Cube', location: [1, 2, 3] }, set_color: { name: 'Cube', color: [1, 0, 0] } }
  for (const [op, args] of Object.entries(asked)) {
    const good = PLAN({ op, args }).data
    assert.ok(C.parsePlan(good, op, args), op)
    for (const part of ['before', 'after', 'names']) {
      for (const key of Object.keys(good[part])) {
        const { [key]: _, ...rest } = good[part]
        assert.equal(C.parsePlan({ ...good, [part]: rest }, op, args), null, `${op} ${part}.${key} 없음`)
      }
    }
    assert.equal(C.parsePlan({ ...good, before: { ...good.before, scale: [1, 1, 1] } }, op, args), null, `${op} 묻지 않은 값`)
  }
  const make = PLAN({ op: 'create_object', args: asked.create_object }).data
  for (const wrong of [{ location: [10, 0, 0] }, { scale: [0, 0, 0] }, { rotation: [0, 0, 1] }]) assert.equal(C.parsePlan({ ...make, after: { ...make.after, ...wrong } }, 'create_object', asked.create_object), null, '말하지 않은 값은 기본값')
  const paint = PLAN({ op: 'set_color', args: asked.set_color }).data
  assert.ok(C.parsePlan({ ...paint, before: { material: 'Wood', color: [0.8, 0.8, 0.8] } }, 'set_color', asked.set_color))
  for (const color of [[], [1], [1, 1, 1, 1]]) assert.equal(C.parsePlan({ ...paint, before: { material: 'Wood', color } }, 'set_color', asked.set_color), null)
  const move = PLAN({ op: 'set_transform', args: asked.set_transform }).data
  assert.equal(C.parsePlan({ ...move, before: { location: [0, 0] } }, 'set_transform', asked.set_transform), null)
})

await test('계획을 기다리다 그만두면 바로 끝나고, 늦게 온 계획은 쓰지 못함', async () => {
  const hub = hubWith({ callTimeoutMs: 3000 })
  const { b, id } = await pair(hub, { plan: () => null })
  await openEdit(hub, id, b)
  const t = target(hub, id)
  const args = { name: 'Cube', location: [1, 2, 3] }
  const ctl = new AbortController()
  const waiting = hub.plan(id, 'set_transform', args, t, ctl.signal)
  await until(() => changes(b).length === 1)
  ctl.abort()
  assert.equal((await waiting).why, 'aborted')
  const { data } = PLAN({ op: 'set_transform', args })
  b.send({ id: changes(b)[0].id, ok: true, data })
  await sleep(40)
  assert.equal((await hub.run(id, data, t)).why, 'stale')
  hub.dispose()
})

await test('값과 계획 검사: 요청과 다른 계획, 상한, 코드·경로', async () => {
  const hub = hubWith()
  const { b, id } = await pair(hub, { plan: (a) => ({ ok: true, data: { ...PLAN(a).data, after: { location: [7, 7, 7] } } }) })
  await openEdit(hub, id, b)
  const t = target(hub, id)
  assert.equal((await hub.plan(id, 'set_transform', { name: 'Cube', location: [1, 2, 3] }, t)).why, 'bad-answer')
  const sent = changes(b).length
  for (const [op, args] of [['exec', { code: 'x' }], ['set_transform', { name: 'Cube' }], ['set_transform', { name: 'Cube', scale: [0, 1, 1] }], ['set_transform', { name: 'Cube', location: [1e9, 0, 0] }], ['set_transform', { name: 'Cube', location: [NaN, 0, 0] }], ['set_color', { name: 'Cube', color: [2, 0, 0] }], ['set_color', { name: 'Cube', color: [-0.1, 0, 0] }], ['create_object', { kind: 'monkey' }], ['create_object', { kind: 'cube', path: 'C:\\x' }], ['delete', { name: 'Cube' }]]) {
    const r = await hub.plan(id, op, args, t)
    assert.equal(r.ok, false, `${op}`)
    assert.ok(r.why === 'bad-args' || r.why === 'bad-op')
  }
  assert.equal(changes(b).length, sent, '아무것도 보내지 않음')
  assert.equal((await hub.call(id, 'create_object', { kind: 'cube' })).why, 'bad-op', '보기 길로는 바꿀 수 없음')
  assert.equal(C.changeArgs('create_object', { kind: 'cube', scale: [1, 1, 1] }).kind, 'cube')
  assert.equal((await hub.plan(id, 'set_color', { name: 'Cube', color: [1, 0, 0] }, undefined)).why, 'moved')
  hub.dispose()
})

// ---------- 내보내기 ----------
/** 가짜 추가 기능: 계획에 답하고, 파일 하나를 들고 조각으로 줌. change = 답 하나를 바꿔치기 */
const exporter = (data, change = {}) => {
  const id = 'e'.repeat(32)
  const file = { id, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  return {
    plan: (a) => ({ ok: true, data: { op: 'export_fbx', objects: a.args.names, faces: 6, nested: false, scene: 'Scene', mark: createHash('sha256').update(JSON.stringify(a)).digest('hex'), ...change.plan } }),
    reply: (m) => {
      if (m.op === 'export_fbx') return change.file === null ? null : { ok: true, data: { ...file, ...change.file } }
      if (m.op !== 'export_part') return null
      const at = m.args.at
      return change.part?.(at, m) ?? { ok: true, data: { id, at, data: data.subarray(at, at + C.EXPORT_PART).toString('base64') } }
    }
  }
}
const exported = async (data, change, f, more) => {
  const hub = hubWith(more)
  const { b, id } = await pair(hub, exporter(data, change))
  await openEdit(hub, id, b)
  const t = target(hub, id)
  const plan = async (names = ['Cube']) => hub.planExport(id, names, t)
  try {
    await f({ hub, b, id, t, plan, run: async () => hub.runExport(id, (await plan()).plan, t) })
  } finally {
    hub.dispose()
  }
}
const BIG = randomBytes(C.EXPORT_PART * 2 + 5)

await test('내보내기: 계획 그대로 한 번, 조각을 순서대로 모아 확인, 경로는 보내지 않음', async () => {
  await exported(BIG, {}, async ({ hub, b, id, t, plan }) => {
    const p = await plan(['Cube', '팔'])
    assert.deepEqual([p.ok, p.plan.objects], [true, ['Cube', '팔']])
    assert.equal((await hub.runExport(id, { ...p.plan, objects: ['Cube'] }, t)).why, 'stale')
    const got = await hub.runExport(id, p.plan, t)
    assert.ok(got.ok && got.data.equals(BIG))
    const sent = changes(b).filter((m) => m.op.startsWith('export'))
    assert.deepEqual(sent.map((m) => [m.op, m.args.at]), [['export_fbx', undefined], ['export_part', 0], ['export_part', C.EXPORT_PART], ['export_part', C.EXPORT_PART * 2]])
    assert.deepEqual(sent[0].args, { plan: p.plan })
    assert.ok(sent.slice(1).every((m) => m.args.id === 'e'.repeat(32) && Object.keys(m.args).length === 2 && m.target.file === HELLO.file))
    assert.equal((await hub.runExport(id, p.plan, t)).why, 'stale', '같은 계획 두 번')
    // 보기 길과 3C 의 길로는 갈 수 없음
    for (const op of ['export_fbx', 'export_part']) assert.deepEqual([(await hub.call(id, op, {})).why, (await hub.plan(id, op, {}, t)).why], ['bad-op', 'bad-op'])
    assert.equal(hub.problem(id, t), '')
    assert.deepEqual([hub.problem(id, { ...t, opens: 9 }), hub.problem('x', t)], ['moved', 'gone'])
  })
})
await test('내보내기: 요청과 다른 계획·엉뚱한 조각·다른 sha256·너무 큰 파일은 버림', async () => {
  for (const plan of [{ objects: ['Other'] }, { objects: ['Cube', 'Cube'] }, { faces: 500_001 }, { faces: -1 }, { nested: 1 }, { scene: '' }, { mark: 'x' }, { path: 'C:/x' }]) await exported(BIG, { plan }, async (x) => assert.equal((await x.plan()).why, 'bad-answer', JSON.stringify(plan)))
  const small = Buffer.from('hello')
  const part = (more) => () => ({ ok: true, data: { id: 'e'.repeat(32), at: 0, data: small.toString('base64'), ...more } })
  for (const [name, change] of Object.entries({
    sha256: { file: { sha256: '0'.repeat(64) } }, '큰 파일': { file: { size: C.EXPORT_BYTES + 1 } }, '빈 파일': { file: { size: 0 } }, 번호: { file: { id: 'x' } }, '다른 번호의 조각': { part: part({ id: 'f'.repeat(32) }) }, '다른 자리': { part: part({ at: 1 }) }, 짧음: { part: part({ data: 'aGVs' }) }, '글자가 이상함': { part: part({ data: 'aGVsbG8' }) }
  })) await exported(small, change, async (x) => assert.equal((await x.run()).why, 'bad-answer', name))
  for (const names of [[], ['a', 'a'], Array(21).fill(0).map((_, i) => `o${i}`), ['a\u202eb'], ['']]) await exported(small, {}, async (x) => assert.equal((await x.plan(names)).why, 'bad-args', JSON.stringify(names)))
})
await test('내보내기: 하나씩만. 도중에 파일이 바뀌거나 끊기거나 늦으면 끝, 확인 필요가 아니라 하지 않음', async () => {
  await exported(BIG, {}, async ({ hub, b, id, t, plan }) => {
    const [one, two] = [await plan(['A']), await plan(['B'])]
    const first = hub.runExport(id, one.plan, t)
    assert.deepEqual([(await hub.runExport(id, two.plan, t)).why, (await plan(['C'])).why], ['export-busy', 'export-busy'])
    assert.equal((await first).ok, true)
    assert.equal((await hub.runExport(id, two.plan, t)).ok, true, '끝난 뒤에는 됨')
    void b
  })
  // 둘째 조각 앞에서 다른 파일이 열림
  let blender
  const change = { part: (at) => (at === 0 && blender.send({ event: 'state', state: { ...HELLO, opens: 1 } }), null) }
  await exported(BIG, change, async (x) => {
    blender = x.b
    assert.equal((await x.run()).why, 'moved')
    assert.equal(changes(x.b).filter((m) => m.op === 'export_part').length, 1)
  })
  await exported(BIG, { file: null }, async (x) => {
    assert.equal((await x.run()).why, 'timeout')
    assert.equal((await x.plan()).ok, true, '차례가 풀림')
    const running = x.run()
    await until(() => changes(x.b).filter((m) => m.op === 'export_fbx').length === 2)
    x.b.socket.destroy()
    assert.equal((await running).why, 'gone')
  }, { exportTimeoutMs: 150 })
  // 마지막 조각까지 다 왔어도 그 사이 기한이 지났으면 만들지 않음
  let clock = 0
  await exported(BIG, { part: (at) => ((clock += at === C.EXPORT_PART * 2 ? 1e9 : 0), null) }, async (x) => assert.equal((await x.run()).why, 'timeout'), { now: () => performance.now() + clock })
  await exported(BIG, { part: () => ({ ok: false, error: 'no-export' }) }, async (x) => assert.equal((await x.run()).why, 'no-export'))
  // 열리지 않은 연결
  const hub = hubWith()
  const { id } = await pair(hub, exporter(BIG))
  assert.equal((await hub.planExport(id, ['Cube'], target(hub, id))).why, 'not-open')
  hub.dispose()
})

console.log(`blender-edit: ${n}개 통과`)
process.reallyExit(0)

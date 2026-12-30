// 도우미와 부딪히지 않기 시험, 앱·AI·Unity 없이: node scripts/helper-guard.test.mjs (Node 22.18+). ONLY=글자 TIMES=20 도 됨
// 진짜 통로(helperGuard), 진짜 방 규칙(roomHelpers), 진짜 창구(hub), 진짜 도우미 스크립트(aihub-agents-mcp.cjs). 가짜는 Unity 와 codex 뿐:
// codexExe 자리에 node 를 넣으면 첫 인자가 exec 라서 방 폴더의 exec 파일을 실행함
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('.') && !/\.[a-z]+$/i.test(id)) {
      try {
        return next(id + '.ts', context)
      } catch {
        return next(id + '/index.ts', context)
      }
    }
    return next(id, context)
  }
})
const core = { ...(await import('../src/main/codex/collabCore.ts')) }
const { HelperGuard, parseHelper } = await import('../src/main/extTools/helperGuard.ts')
const { ExtHub } = await import('../src/main/extTools/hub.ts')
const { projectKey } = await import('../src/main/extTools/gateCore.ts')
const { UNITY_TOOLS } = await import('../src/main/extTools/servers/unityCore.ts')
hooks.deregister()

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(root, 'resources', 'aihub-agents-mcp.cjs')
const script = require(SCRIPT)
const T = script.COLLAB_TEXT
const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, what) => {
  for (let i = 0; i < 2000; i++) {
    const v = await f()
    if (v) return v
    await sleep(5)
  }
  throw new Error(`기다리다 끝남: ${what}`)
}
const TMP = realpathSync.native(mkdtempSync(join(tmpdir(), 'helper-guard-')))
/** 이미 끝난 프로그램의 번호: 통로에 바로 붙는 시험에서 '물어본 스크립트는 사라졌음' */
const DEAD = spawnSync(process.execPath, ['-e', '']).pid
const strays = new Set()
process.on('exit', () => {
  for (const c of strays) c.kill('SIGKILL')
  try {
    rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    /* 아직 쓰는 중 */
  }
})
let node = process.execPath
if (!/\.exe$/i.test(node)) symlinkSync(node, (node = join(TMP, 'node.exe'))) // 스크립트는 .exe 만 실행함
const HOME = join(TMP, 'codex-home') // 사용자의 Codex 설정을 읽지 않게
mkdirSync(HOME)
const FAKE = join(TMP, 'fake-codex.js')
writeFileSync(FAKE, `const fs = require('fs'), path = require('path')
const here = path.dirname(process.argv[1])
fs.writeFileSync(path.join(here, 'args.json'), JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env) }))
fs.writeFileSync(path.join(here, 'started'), String(process.pid))
const t = setInterval(() => {
  if (!fs.existsSync(path.join(here, 'stop'))) return
  clearInterval(t)
  fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], fs.existsSync(path.join(here, 'say')) ? fs.readFileSync(path.join(here, 'say'), 'utf8') : '끝')
}, 10)
`)

function load(file, modules) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => (name.startsWith('node:') ? require(name) : new Proxy(modules[name.split('/').at(-1)] ?? {}, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) }))
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}

let nth = 0
const worlds = []
/** 앱 하나: 방·실행, 통로, 창구. 폴더는 up/game(Unity 프로젝트)/Assets, other */
async function world({ start = true, name, stuckMs = 60_000 } = {}) {
  const dir = join(TMP, `w${++nth}`)
  const f = { up: join(dir, 'up'), game: join(dir, 'up', 'game'), assets: join(dir, 'up', 'game', 'Assets'), other: join(dir, 'other'), data: join(dir, 'data') }
  for (const d of Object.values(f)) mkdirSync(d, { recursive: true })
  for (const d of [f.up, f.game, f.assets, f.other]) copyFileSync(FAKE, join(d, 'exec'))
  writeFileSync(join(f.data, 'subagents.runtime.json'), JSON.stringify({ version: 1, claudeExe: null, codexExe: node, agy: null, defaults: {} }))
  const guard = new HelperGuard({ stepMs: 20, stuckMs, name })
  const runs = new Map()
  const list = new Map()
  const lines = []
  const helpers = load('claudeCode/roomHelpers', {
    electron: { app: { getPath: () => f.data } },
    collabCore: core,
    exe: { agyAllowed: () => true },
    events: { hubEvents: { on: noop } },
    helperGuard: { helperGuard: guard },
    rooms: { getRoom: (id) => list.get(id) ?? null },
    runCore: { runs, persist: (id, _r, text) => lines.push([id, text]) },
    review: { claudeCollabAuthProblem: async () => '' },
    winSandbox: { codexConfigTexts: () => ({ tomls: [], unreadable: false }) },
    subagents: { subagentOptions: () => ({ timeoutMin: 10 }), collabSetup: async () => ({ ok: true, paths: { exe: node, script: SCRIPT, data: f.data }, claudeExe: 'x', missing: [], maxCalls: 2, timeoutSec: 660 }), helperText: () => ({}) }
  })
  const w = { ...f, guard, runs, list, lines, helpers, shown: 0, sent: [], cards: [], reads: 0 }
  /** 방 하나를 만들고 실행을 시작 (사람이 보낸 것) */
  w.room = async (id, cwd, more = {}, prepare = true) => {
    list.set(id, { id, name: id, engine: 'claude', cwd, permission: 'edit', helpers: ['codex'], delegate: 'edit', ...more })
    const run = { roomId: id, runId: `${id}-run`, permission: more.permission ?? 'edit', cwd, human: true, scheduled: false, stopping: false }
    runs.set(id, run)
    if (prepare) run.got = await helpers.prepareHelpers(run, list.get(id))
    helpers.writeLive()
    return run
  }
  const STATE = { ready: true, playMode: 'stopped', compiling: false, reloading: false, dirty: false, loads: 1, frame: 1 }
  w.play = 'stopped'
  const link = {
    ensure: async () => ({ ok: true, gen: 1 }),
    verdict: (t) => UNITY_TOOLS.find((x) => x.name === t)?.kind ?? null,
    look: async () => ({ state: { ...STATE, playMode: w.play }, editor: 'E', scene: { label: 'S', key: 'S', place: 'S', saved: true, roots: ['1'], count: 1, open: [] }, targets: [] }),
    where: async () => 'S',
    call: async (_g, tool) => {
      w.sent.push(tool)
      if (tool === 'editor_playmode_stop') w.play = 'stopped'
      await w.slow
      return { text: 'ok', isError: false }
    },
    hold: () => ({ release: noop })
  }
  w.hub = new ExtHub({
    now: (s) => ({ state: { live: runs.has(s.roomId), ceiling: 'ask', sameProject: true, now: { on: true, blocked: false, permission: 'ask', planMode: false, paused: false, level: 'project', ai: 'ask', engine: 'claude' } }, roomName: s.roomId }),
    link: () => link,
    program: () => ({ name: 'Unity', tools: UNITY_TOOLS, busy: () => '', passing: () => false, word: (_f, v) => v, reads: noop, prepare: async () => {}, refuse: () => '', check: () => ({ key: [], notes: [] }), result: () => ({ done: true, id: '5' }), stopNotes: [] }),
    label: (t) => t,
    ask: () => new Promise((ok) => w.cards.push(ok)),
    record: noop,
    lockChanged: noop,
    helper: (p) => guard.here(p),
    playStepMs: 5
  })
  guard.bindUnity({ changing: (hits) => w.hub.changing(hits), changed: () => w.shown++ })
  /** 방 id 의 AI 가 Unity 도구를 부름 */
  w.unity = (id, target, tool = 'gameobject_create', args = tool === 'gameobject_create' ? { name: '상자' } : {}, signal = new AbortController().signal) =>
    w.hub.call({ runId: `${id}-run`, roomId: id, serverId: 'unity', ai: 'Claude', project: projectKey(target), target, cwd: target, folder: target, ceiling: 'ask' }, tool, args, signal)
  if (start) assert.equal(await guard.start(), true)
  w.scripts = []
  /** 그 실행의 도우미 서버 */
  w.server = (id, more = {}) => {
    const cwd = list.get(id).cwd
    const env = { ...process.env, CODEX_HOME: HOME, AIHUB_EXT_PIPE: 'p', AIHUB_EXT_TOKEN: 't', AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: cwd, AIHUB_COLLAB_MAX: '2', AIHUB_COLLAB_HELPERS: 'codex', AIHUB_COLLAB_ROOM: id, AIHUB_COLLAB_RUN: `${id}-run`, ...more }
    delete env.AIHUB_SUBAGENT_DEPTH
    const child = spawn(process.execPath, [SCRIPT, '--for', 'claude', '--data', f.data], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    strays.add(child)
    const waits = new Map()
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i))
        waits.get(m.id)?.(m.result)
      }
    })
    const over = new Promise((ok) => child.on('exit', () => (strays.delete(child), ok())))
    let n = 0
    const say = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
    const s = {
      child,
      over,
      ask: (args = {}) => {
        const id = ++n
        const p = new Promise((ok) => waits.set(id, (r) => ((s.after = r.content[1]?.text), ok({ ok: !r.isError, text: r.content[0].text, meta: r._meta }))))
        say({ id, method: 'tools/call', params: { name: 'ask_codex', arguments: { prompt: 'x', ...args } } })
        return Object.assign(p, { cancel: () => say({ method: 'notifications/cancelled', params: { requestId: id } }) })
      },
      end: () => (child.stdin.end(), over)
    }
    w.scripts.push(s)
    return s
  }
  w.on = (dir) => until(() => existsSync(join(dir, 'started')) && readFileSync(join(dir, 'started'), 'utf8'), '도우미 시작').then(Number)
  w.stop = (dir) => writeFileSync(join(dir, 'stop'), '')
  w.clean = (dir) => ['started', 'stop', 'args.json'].forEach((x) => existsSync(join(dir, x)) && unlinkSync(join(dir, x)))
  w.args = (dir) => JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8'))
  /** 통로에 바로 붙기 */
  w.raw = (...msgs) => {
    const got = []
    const sock = connect(guard.path)
    sock.on('error', noop)
    sock.on('data', (d) => got.push(...String(d).trim().split('\n').map((x) => JSON.parse(x))))
    const closed = new Promise((ok) => sock.on('close', ok))
    const say = (m) => sock.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`)
    msgs.forEach(say)
    return { sock, got, say, closed, first: () => until(() => got[0], '통로의 답') }
  }
  w.ask = (id, more = {}) => ({ t: 'ask', room: id, run: `${id}-run`, helper: 'codex', by: DEAD, ...more })
  worlds.push(w)
  return w
}
const FAIL = '[ask_codex 실패] '
let n = 0
const test = async (name, fn) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  for (let i = 0; i < (+process.env.TIMES || 1); i++) {
    await fn()
    for (const w of worlds.splice(0)) {
      for (const d of [w.up, w.game, w.assets, w.other]) w.stop(d)
      for (const c of w.cards) c({ ok: false, why: 'denied' })
      await Promise.all(w.scripts.map((s) => s.end()))
      w.guard.dispose()
    }
  }
  n++
  console.log(`ok - ${name}`)
}

await test('통로의 말: 정해진 모양만', () => {
  const ask = { t: 'ask', room: 'a', run: 'b', helper: 'codex', by: 5 }
  assert.deepEqual(parseHelper(JSON.stringify(ask)), ask)
  assert.deepEqual(parseHelper('{"t":"pid","pid":7}'), { t: 'pid', pid: 7 })
  assert.deepEqual(parseHelper('{"t":"free"}'), { t: 'free' })
  for (const bad of [{ ...ask, helper: 'antigravity' }, { ...ask, cwd: 'C:/' }, { ...ask, edit: true }, { ...ask, room: '../x' }, { ...ask, run: '' }, { ...ask, by: 0 }, { ...ask, by: undefined }, { t: 'pid', pid: 0 }, { t: 'pid', pid: '7' }, { t: 'pid', pid: 1.5 }, { t: 'call' }, [], null, 5]) assert.equal(parseHelper(JSON.stringify(bad)), null, JSON.stringify(bad))
  assert.equal(parseHelper('x'), null)
})

await test('도우미가 고치는 동안 다른 방의 바꾸기는 카드 없이 거절, 보기는 됨, 끝나면 바로 됨', async () => {
  const w = await world()
  await w.room('A', w.game)
  await w.room('B', w.game, { permission: 'ask', helpers: [] })
  w.runs.delete('B') // B 는 도우미가 시작한 뒤에 보냄 (그 전이면 전부터 있던 '다른 방' 규칙)
  w.helpers.writeLive()
  const s = w.server('A')
  const p = s.ask()
  await w.on(w.game)
  await w.room('B', w.game, { permission: 'ask', helpers: [] })
  for (const id of ['A', 'B']) {
    const r = await w.unity(id, w.game)
    assert.deepEqual([r.ok, r.reason], [false, 'helper'])
  }
  assert.equal(w.cards.length, 0)
  assert.equal((await w.unity('B', w.game, 'scene_get_hierarchy')).ok, true)
  assert.deepEqual(w.args(w.game).args.slice(0, 3), ['--sandbox', 'workspace-write', '-c'])
  assert.deepEqual(w.args(w.game).env.filter((k) => /^AIHUB_(EXT|COLLAB)_/i.test(k)), []) // 표도 통로도 물려주지 않음
  w.stop(w.game)
  assert.deepEqual([(await p).ok, (await p).text], [true, '끝'])
  assert.equal(w.guard.here(w.game), '') // 답이 나갈 때 이미 풀려 있음
  const make = w.unity('B', w.game)
  await until(() => w.cards.length, '카드')
  w.cards[0]({ ok: true })
  assert.equal((await make).ok, true)
  assert.ok(w.shown >= 2)
})

await test('Unity 카드가 떠 있으면(같은 방·다른 방) 도우미는 이유와 함께 거절, 횟수에 안 셈. 답한 뒤에는 됨', async () => {
  for (const other of [false, true]) {
    const w = await world()
    const who = other ? 'B' : 'A'
    if (other) await w.room('B', w.game, { permission: 'ask', helpers: [] })
    await w.room('A', w.game, {}, !other)
    const make = w.unity(who, w.game)
    await until(() => w.cards.length, '카드')
    // Unity 때문이면 시작할 때 낮추지 않음
    const run = await w.room('A', w.game)
    assert.deepEqual([run.got.mode, w.lines.length], ['dev', 0])
    const s = w.server('A')
    for (let i = 0; i < 4; i++) assert.deepEqual(await s.ask(), { ok: false, text: FAIL + T.unity, meta: undefined })
    assert.ok(!existsSync(join(w.game, 'started')))
    w.cards[0]({ ok: true })
    assert.equal((await make).ok, true)
    if (other) {
      // 그 방이 아직 일하는 중: 전부터 있던 규칙대로 읽기 전용과 안내
      w.stop(w.game)
      const r = await s.ask()
      assert.ok(r.ok && r.text.startsWith(T.readOnly.busy), r.text)
      assert.equal(w.args(w.game).args[1], 'read-only')
      w.runs.delete('B')
      w.helpers.writeLive()
      w.clean(w.game)
    }
    w.stop(w.game) // 끝난 뒤 쥐고 있는 잠금은 도우미를 막지 않음
    assert.equal((await s.ask()).text, '끝')
    assert.equal(w.args(w.game).args[1], 'workspace-write')
  }
})

await test('다른 방이 정말 일하는 중이면 전과 같이 시작할 때 의견 전용으로', async () => {
  const w = await world()
  await w.room('B', w.game, { permission: 'ask', helpers: [] })
  await w.room('C', w.assets, { permission: 'ask', helpers: [] })
  const make = w.unity('B', w.game)
  await until(() => w.cards.length, '카드')
  const run = await w.room('A', w.game) // B 는 Unity 때문이지만 C 는 아님
  assert.equal(run.got.mode, 'review')
  assert.match(w.lines[0][1], /'C' 방이 같은 폴더에서/)
  assert.deepEqual((await w.raw(w.ask('A')).first()).why, 'permission') // 통로가 다시 올려 주지 않음
  w.cards[0]({ ok: false, why: 'denied' })
  await make
})

await test('변경의 준비·카드·전송·확인 중에는 거절, 조회와 끝난 뒤 쥔 잠금은 아님', async () => {
  const w = await world()
  await w.room('A', w.game)
  const no = async () => (await w.raw(w.ask('A')).first()).why
  let go
  w.slow = new Promise((r) => (go = r))
  const read = w.unity('A', w.game, 'scene_get_hierarchy')
  await until(() => w.sent.length === 1, '조회 전송')
  let r = w.raw(w.ask('A'))
  assert.equal((await r.first()).t, 'ok')
  r.say({ t: 'free' })
  await r.closed
  go()
  await read
  w.slow = new Promise((ok) => (go = ok))
  const make = w.unity('A', w.game)
  assert.equal(await no(), 'unity') // 준비
  await until(() => w.cards.length, '카드')
  assert.equal(await no(), 'unity')
  w.cards[0]({ ok: true })
  await until(() => w.sent.includes('gameobject_create'), '전송')
  assert.equal(await no(), 'unity')
  go()
  await make
  assert.ok(w.hub.locks.holder(projectKey(w.game)))
  r = w.raw(w.ask('A'))
  assert.equal((await r.first()).t, 'ok')
})

await test('같은 순간에 시작: 먼저 온 쪽만, 양쪽이 함께 되는 일은 없음', async () => {
  const w = await world()
  await w.room('A', w.game)
  let helperFirst = 0
  for (let i = 0; i < 30; i++) {
    const raw = w.raw()
    await new Promise((ok) => raw.sock.on('connect', ok))
    const ctl = new AbortController()
    raw.say(w.ask('A'))
    if (i % 2) await sleep(i % 5)
    const cards = w.cards.length
    const make = w.unity('A', w.game, undefined, undefined, ctl.signal)
    const a = await raw.first()
    if (a.t === 'ok') {
      helperFirst++
      assert.equal((await make).reason, 'helper')
      assert.equal(w.cards.length, cards)
    } else {
      assert.equal(a.why, 'unity')
      await until(() => w.cards.length > cards, '카드')
      ctl.abort()
      w.cards.at(-1)({ ok: false, why: 'cancelled' })
      assert.equal((await make).ok, false)
    }
    raw.sock.destroy()
    await until(() => !w.guard.here(w.game), '풀림')
  }
  assert.ok(helperFirst > 0 && helperFirst < 30, String(helperFirst))
})

await test('폴더: 같은·위·아래·링크는 겹침, 다른 폴더는 아님. 확인 못 하면 고치지 않음', async () => {
  const w = await world()
  const link = join(w.data, 'link')
  symlinkSync(w.game, link, 'junction')
  for (const [cwd, hit] of [[w.game, true], [w.up, true], [w.assets, true], [link, true], [process.platform === 'win32' ? w.game.toUpperCase() : w.game, true], [w.other, false]]) {
    await w.room('A', cwd)
    const r = w.raw(w.ask('A'))
    assert.equal((await r.first()).t, 'ok', cwd)
    assert.equal(w.guard.here(w.game), hit ? 'busy' : '', cwd)
    assert.equal(w.guard.here(link), hit ? 'busy' : '', cwd)
    r.say({ t: 'free' })
    await r.closed
    // 반대쪽도 같은 판정
    const make = w.unity('A', w.game)
    const other = w.raw(w.ask('A'))
    const back = await other.first()
    other.sock.destroy()
    assert.equal(back.t === 'no' ? back.why : '', hit ? 'unity' : '', cwd)
    await until(() => w.cards.length, '카드')
    w.cards.pop()({ ok: false, why: 'denied' })
    await make
    await until(() => !w.guard.here(w.game) && !w.guard.here(w.other), '풀림')
  }
  // 프로젝트의 실제 위치를 모르면 겹친 것으로
  await w.room('A', w.other)
  const r = w.raw(w.ask('A'))
  await r.first()
  assert.equal(w.guard.here(join(w.data, 'gone')), 'busy')
  // 방 폴더의 실제 위치를 모르면 맡기지 않음
  w.list.get('A').cwd = w.runs.get('A').cwd = join(w.data, 'gone')
  assert.equal((await w.raw(w.ask('A')).first()).why, 'path')
})

await test('가짜 실행 번호·끝난 실행·고르지 않은 도우미·낮춘 권한은 자리를 못 잡음', async () => {
  const w = await world()
  await w.room('A', w.game)
  const why = async (more) => (await w.raw(w.ask('A', more)).first()).why
  assert.equal(await why({ run: 'fake' }), 'ended')
  assert.equal(await why({ room: 'Z' }), 'ended')
  assert.equal(await why({ helper: 'claude' }), 'ended')
  const [run, room] = [w.runs.get('A'), w.list.get('A')]
  for (const [o, k, v, want] of [[run, 'collab', 'review', 'permission'], [run, 'permission', 'ask', 'permission'], [room, 'permission', 'ask', 'permission'], [room, 'delegate', 'advice', 'permission'], [room, 'helpers', [], 'ended'], [run, 'stopping', true, 'ended'], [run, 'helpers', [], 'ended'], [room, 'cwd', w.other, 'ended']]) {
    const was = o[k]
    o[k] = v
    assert.equal(await why(), want, k)
    o[k] = was
  }
  assert.equal(w.guard.here(w.game), '')
  // 모르는 말이면 끊음
  for (const bad of ['x', '{"t":"pid","pid":5}', '{"t":"free"}', '{"t":"call","id":1,"tool":"gameobject_create","args":{}}', 'y'.repeat(5000)]) {
    const r = w.raw(bad)
    await r.closed
    assert.deepEqual(r.got, [])
  }
  const two = w.raw(w.ask('A'), w.ask('A')) // 연결 하나에 하나
  await two.closed
  await until(() => !w.guard.here(w.game), '풀림')
})

await test('대답을 기다리는 동안 취소하거나 서버가 끝나면 도우미를 띄우지 않음', async () => {
  const w = await world()
  await w.room('A', w.game)
  // 답하지 않는 통로
  const { createServer } = await import('node:net')
  const { randomBytes } = await import('node:crypto')
  const name = `aihub-guard-${randomBytes(16).toString('hex')}`
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(TMP, `${name}.sock`)
  const socks = []
  const mute = createServer((s) => (s.on('error', noop), socks.push(s)))
  await new Promise((ok) => mute.listen(path, ok))
  const file = join(w.data, 'rooms.live.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), guard: path }))
  const s = w.server('A')
  const p = s.ask()
  await until(() => socks.length === 1, '붙음')
  assert.equal((await s.ask()).text, FAIL + T.busy) // 기다리는 동안에도 자리는 하나
  p.cancel()
  assert.equal((await p).text, FAIL + T.cancelled)
  const q = s.ask()
  void q
  await until(() => socks.length === 2, '붙음')
  await s.end()
  for (const x of socks) if (!x.destroyed) x.write('{"t":"ok"}\n') // 늦은 허락
  await sleep(50)
  assert.ok(!existsSync(join(w.game, 'started')))
  mute.close()
})

await test('통로가 없거나 닫혔으면 고치기로 띄우지 않고 이유를 말함, 횟수에 안 셈', async () => {
  const w = await world()
  await w.room('A', w.other)
  const file = join(w.data, 'rooms.live.json')
  const text = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(text.guard, w.guard.path)
  const s = w.server('A')
  for (const guard of ['', undefined, 5, '\\\\.\\pipe\\other', w.guard.path.replace(/[0-9a-f]{32}/, '0'.repeat(32))]) {
    writeFileSync(file, JSON.stringify({ ...text, guard }))
    assert.equal((await s.ask()).text, FAIL + T.offline)
  }
  for (const version of [2, 4]) {
    writeFileSync(file, JSON.stringify({ ...text, version })) // 앱과 스크립트의 버전이 다름
    assert.equal((await s.ask()).text, FAIL + T.notAllowed)
  }
  assert.ok(!existsSync(join(w.other, 'started')))
  writeFileSync(file, JSON.stringify(text))
  w.stop(w.other)
  for (let i = 0; i < 2; i++) assert.equal((await s.ask()).text, '끝')
  assert.equal((await s.ask()).text, FAIL + T.limit(2))
})

await test('의견만 묻는 도우미는 통로에 묻지도 막지도 않음', async () => {
  const w = await world({ start: false })
  const run = await w.room('A', w.game, { delegate: 'advice' })
  assert.equal(run.got.mode, 'review')
  assert.equal(w.guard.address(), '')
  const s = w.server('A', { AIHUB_COLLAB_MODE: 'review' })
  const p = s.ask()
  await w.on(w.game)
  assert.equal(w.guard.here(w.game), '')
  w.stop(w.game)
  assert.equal((await p).text, '끝')
  assert.equal(w.args(w.game).args[1], 'read-only')
})

await test('게임 정지는 도우미가 고치는 동안에도 카드로 됨, 정지 카드도 도우미를 막지 않음. 시작은 거절', async () => {
  const w = await world()
  await w.room('A', w.game)
  w.play = 'playing'
  const stop = w.unity('A', w.game, 'editor_playmode_stop')
  await until(() => w.cards.length, '카드')
  const r = w.raw(w.ask('A'))
  assert.equal((await r.first()).t, 'ok')
  assert.equal((await w.unity('A', w.game, 'editor_playmode_start')).reason, 'helper')
  w.cards[0]({ ok: true })
  const got = await stop
  assert.ok(got.ok && !got.isError, got.text)
  w.play = 'playing'
  const again = w.unity('A', w.game, 'editor_playmode_stop')
  await until(() => w.cards.length === 2, '카드')
  w.cards[1]({ ok: true })
  assert.equal((await again).isError, false)
})

await test('못 띄우면 바로 풀림', async () => {
  const w = await world()
  await w.room('A', w.game)
  writeFileSync(join(w.data, 'subagents.runtime.json'), JSON.stringify({ version: 1, codexExe: join(w.data, 'none.exe'), defaults: {} }))
  const s = w.server('A')
  assert.match((await s.ask()).text, /찾지 못했어요/)
  assert.equal(w.guard.here(w.game), '')
  // 파일은 있지만 실행할 수 없음
  const bad = join(w.data, 'bad.exe')
  writeFileSync(bad, 'not a program')
  writeFileSync(join(w.data, 'subagents.runtime.json'), JSON.stringify({ version: 1, codexExe: bad, defaults: {} }))
  assert.equal((await s.ask()).ok, false)
  assert.equal(w.guard.here(w.game), '')
})

await test('일하는 중 취소하면 멈추고 풀림', async () => {
  const w = await world()
  await w.room('A', w.game)
  const s = w.server('A')
  const p = s.ask()
  const pid = await w.on(w.game)
  await until(() => w.guard.here(w.game), '막힘')
  p.cancel()
  assert.match((await p).text, /취소했어요/)
  await until(() => !w.guard.here(w.game), '풀림')
  assert.throws(() => process.kill(pid, 0))
})

await test('실행이 끝나거나 앱이 꺼져 통로가 끊기면 도우미를 멈추고, 사라진 뒤 풀림', async () => {
  for (const how of ['closeRun', 'dispose']) {
    const w = await world()
    await w.room('A', w.game)
    const s = w.server('A')
    const p = s.ask()
    const pid = await w.on(w.game)
    if (how === 'dispose') w.guard.dispose()
    else w.guard.closeRun('A-run')
    assert.equal((await p).text, FAIL + T.lost)
    assert.throws(() => process.kill(pid, 0))
    if (how === 'closeRun') await until(() => !w.guard.here(w.game), '풀림')
  }
})

await test('연결 프로그램만 갑자기 꺼지고 도우미가 남으면 막음 유지와 이유, 정말 끝나야 풀림', async () => {
  const w = await world({ stuckMs: 60 })
  await w.room('A', w.game)
  const left = spawn(process.execPath, [join(w.game, 'exec'), '-o', join(w.data, 'last')], { stdio: 'ignore' })
  strays.add(left)
  left.on('exit', () => strays.delete(left))
  await w.on(w.game)
  const r = w.raw(w.ask('A'))
  await r.first()
  r.say({ t: 'pid', pid: left.pid })
  r.say({ t: 'free' }) // 끝났다고 해도 정말 끝났는지 봄
  await r.closed
  assert.equal(w.guard.here(w.game), 'busy')
  await until(() => w.guard.here(w.game) === 'stuck', '남아 있음')
  w.runs.delete('A') // 실행이 끝나도
  assert.equal(w.guard.here(w.game), 'stuck')
  await w.room('B', w.game)
  assert.equal((await w.raw(w.ask('B')).first()).why, 'busy') // 남은 도우미와 또 겹치지 않음
  assert.equal((await w.unity('B', w.game)).reason, 'helper')
  w.stop(w.game)
  await until(() => !w.guard.here(w.game), '풀림')
})

await test('연결 프로그램을 강제로 끄면: 도우미가 살아 있는 동안만 막힘', async () => {
  const w = await world()
  await w.room('A', w.game)
  const s = w.server('A')
  void s.ask()
  const pid = await w.on(w.game)
  await until(() => w.guard.here(w.game), '막힘')
  s.child.kill('SIGKILL')
  await s.over
  // Windows 는 node 가 띄운 프로그램을 함께 끔. 다른 곳에서는 남을 수 있음
  if (process.platform !== 'win32') w.stop(w.game)
  await until(() => !w.guard.here(w.game), '풀림')
  assert.throws(() => process.kill(pid, 0))
})

await test('앱이 도우미의 끝을 먼저 알아채도 자리만 풀고 연결은 스크립트가 닫음', async () => {
  const w = await world()
  await w.room('A', w.game)
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const r = w.raw(w.ask('A'))
  await r.first()
  r.say({ t: 'pid', pid: left.pid })
  await sleep(60)
  assert.equal(w.guard.here(w.game), 'busy')
  left.kill('SIGKILL')
  await until(() => !w.guard.here(w.game), '풀림')
  await sleep(50)
  assert.equal(r.sock.destroyed, false)
  r.say({ t: 'free' })
  await r.closed
})

await test('번호를 다른 프로그램이 물려받았으면 풀림', async () => {
  const NAMES = ['script.exe', 'codex.exe']
  const w = await world({ name: async () => NAMES.shift() ?? 'other.exe' })
  await w.room('A', w.game)
  const r = w.raw(w.ask('A'))
  await r.first()
  r.say({ t: 'pid', pid: process.pid })
  await sleep(60)
  assert.equal(w.guard.here(w.game), 'busy') // 연결이 있는 동안은 그대로
  r.sock.destroy()
  await until(() => !w.guard.here(w.game), '풀림')
})

await test('[검토] 띄운 직후 번호를 말하기 전에 실행이 끝나도: 멈추라고만 하고 번호를 듣고, 도우미가 사라져야 풀림', async () => {
  const w = await world({ stuckMs: 60 })
  await w.room('A', w.game)
  const left = spawn(process.execPath, [join(w.game, 'exec'), '-o', join(w.data, 'last')], { stdio: 'ignore' })
  strays.add(left)
  left.on('exit', () => strays.delete(left))
  await w.on(w.game)
  const r = w.raw(w.ask('A', { by: process.pid }))
  await r.first()
  w.guard.closeRun('A-run') // 도우미는 이미 떴고 번호는 아직 가는 중
  await until(() => r.got.length === 2 || r.sock.destroyed, '멈추라는 말')
  assert.deepEqual(r.got[1], { t: 'stop' })
  r.say({ t: 'pid', pid: left.pid })
  r.say({ t: 'free' })
  await r.closed
  await sleep(80)
  assert.ok(w.guard.here(w.game))
  w.stop(w.game)
  await until(() => !w.guard.here(w.game), '풀림')
})
await test('[검토] 번호를 끝내 못 들으면: 물어본 스크립트가 살아 있는 동안 막고, 사라지면 풀림. 시작 안 했다고 하면 바로', async () => {
  const w = await world({ stuckMs: 60 })
  await w.room('A', w.game)
  const by = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  strays.add(by)
  let r = w.raw(w.ask('A', { by: by.pid }))
  await r.first()
  r.sock.destroy()
  await sleep(120)
  assert.equal(w.guard.here(w.game), 'stuck')
  by.kill('SIGKILL')
  await until(() => !w.guard.here(w.game), '풀림')
  strays.delete(by)
  r = w.raw(w.ask('A', { by: process.pid }))
  await r.first()
  r.say({ t: 'free' })
  await r.closed
  assert.equal(w.guard.here(w.game), '')
})
await test('[검토] 실행 파일 이름이 다르거나 이름을 알 수 없어도 살아 있는 도우미는 그대로 막음', async () => {
  const odd = join(TMP, 'codex-v2.exe')
  if (!existsSync(odd)) process.platform === 'win32' ? copyFileSync(process.execPath, odd) : symlinkSync(process.execPath, odd)
  let n = 0
  // 진짜 이름 묻기 · 전혀 모름 · 처음에만 모름
  for (const name of [undefined, async () => '', async () => (n++ < 2 ? '' : 'codex-v2.exe')]) {
    const w = await world({ name })
    await w.room('A', w.game)
    const left = spawn(odd, [join(w.game, 'exec'), '-o', join(w.data, 'last')], { stdio: 'ignore' })
    strays.add(left)
    left.on('exit', () => strays.delete(left))
    await w.on(w.game)
    const r = w.raw(w.ask('A'), { t: 'pid', pid: left.pid })
    await r.first()
    await sleep(name ? 50 : 1500)
    r.sock.destroy()
    await sleep(name ? 100 : 1500)
    assert.equal(w.guard.here(w.game), 'busy')
    w.stop(w.game)
    await until(() => !w.guard.here(w.game), '풀림')
  }
})
await test('[검토] 다른 방 때문에 읽기 전용으로 시작한 호출은 묻는 사이 그 방이 끝나도 수정으로 올라가지 않음', async () => {
  const w = await world()
  await w.room('A', w.game)
  await w.room('B', w.game, { permission: 'ask', helpers: [] })
  const s = w.server('A')
  await s.ask({ prompt: '' }) // 스크립트가 다 뜬 뒤에
  w.runs.delete('B') // 앱은 이미 알고 파일에는 아직: 스크립트의 첫 검사는 '다른 방'
  const look = w.guard.rooms.look
  w.guard.bindRooms({ ...w.guard.rooms, look: (a) => (w.helpers.writeLive(), look(a)) })
  const p = s.ask()
  await w.on(w.game)
  assert.equal(w.args(w.game).args[1], 'read-only')
  assert.equal(w.guard.here(w.game), '')
  w.stop(w.game)
  assert.ok((await p).text.startsWith(T.readOnly.busy))
  w.clean(w.game)
  w.stop(w.game)
  assert.equal((await s.ask()).text, '끝')
  assert.equal(w.args(w.game).args[1], 'workspace-write') // 다음 호출은 됨
})
await test('[검토] 묻는 중 취소: 막 허락한 자리도 바로 풀림', async () => {
  const w = await world()
  await w.room('A', w.game)
  const s = w.server('A')
  for (let i = 0; i < 6; i++) {
    const p = s.ask()
    await sleep(i)
    p.cancel()
    assert.equal((await p).ok, false)
    await until(() => !w.guard.here(w.game), '풀림')
  }
})

await test('빈 답은 실패로 치고 세지 않음, 받은 답마다 남은 횟수, 다 쓰면 거절', async () => {
  const w = await world()
  await w.room('A', w.game)
  const s = w.server('A')
  const say = (t) => writeFileSync(join(w.game, 'say'), t)
  w.stop(w.game)
  say(' \n')
  let r = await s.ask()
  assert.deepEqual([r.ok, r.text, r.meta && Object.values(r.meta)[0].ok, s.after], [false, FAIL + T.empty(true), false, undefined])
  // 다른 방 때문에 읽기 전용으로 돌았으면 그 이유를 남기고, 바뀐 파일 이야기는 안 함
  await w.room('B', w.game, { permission: 'ask', helpers: [] })
  r = await s.ask()
  assert.deepEqual([r.ok, r.text], [false, `${FAIL}${T.empty(false)}\n${T.readOnly.busy}`])
  w.runs.delete('B')
  w.helpers.writeLive()
  say('(빈 답변)') // 도우미가 정말 이렇게 답한 것은 답
  r = await s.ask()
  assert.deepEqual([r.ok, r.text, s.after], [true, '(빈 답변)', T.left(1)])
  say('끝')
  r = await s.ask()
  assert.deepEqual([r.ok, r.text, s.after], [true, '끝', T.left(0)])
  assert.deepEqual([(await s.ask()).text, s.after], [FAIL + T.limit(2), undefined])
})

console.log(`\n${n} tests passed`)
process.exit(0)

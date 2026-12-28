// 외부 도구 2단계(2A 권한·계승, 2B-1 일부 자동 허용) 시험, 앱·AI·Unity 없이: node scripts/ext-tools-stage2.test.mjs (Node 22.18+). ONLY=글자 TIMES=20 도 됨
// 진짜 판정·계승 규칙, 진짜 방·저장 코드와 0001~0031 표(node:sqlite), 진짜 실행기·창구·파이프. AI 와 Unity 만 가짜.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire, registerHooks } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
const real = async (p) => ({ ...(await import(`../src/main/${p}.ts`)) })
const ipc = { ...(await import('../src/shared/ipc/cc.ts')), ...(await import('../src/shared/ipc/ext.ts')) }
const pure = {}
for (const p of ['extTools/gateCore', 'extTools/folder', 'extTools/inheritCore', 'extTools/hub', 'extTools/pipe', 'extTools/helperGuard', 'extTools/serverCore', 'extTools/servers/toolCore', 'extTools/servers/unityCore', 'extTools/servers/unityMenus', 'extTools/servers/stdioClient', 'codex/collabCore', 'claudeCode/rules', 'claudeCode/summarize', 'claudeCode/board', 'claudeCode/reviewCore', 'claudeCode/unityCheckCore', 'claudeCode/helperMoveCore']) pure[p.split('/').at(-1)] = await real(p)
hooks.deregister()
const { gateCore: gate, inheritCore, unityCore } = pure

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, what) => {
  for (let i = 0; i < 600; i++) {
    const v = await f()
    if (v) return v
    await sleep(5)
  }
  throw new Error(`기다리다 끝남: ${what}`)
}
const TMP = realpathSync.native(mkdtempSync(join(tmpdir(), 'ext-stage2-')))
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }))

function load(file, modules) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => {
    if (name.startsWith('node:')) return require(name)
    if (name.endsWith('.json')) return JSON.parse(readFileSync(join(root, 'config', name.split('/').at(-1)), 'utf8'))
    const mod = modules[name] ?? modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (target, key) => (key === '__esModule' ? true : (target[key] ?? noop)) })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}

// ---------- 저장소 ----------
const SQL = join(root, 'src/main/storage/migrations')
const migrate = (d, from, to) => {
  for (const f of readdirSync(SQL).filter((x) => x.endsWith('.sql') && x >= from && x < to).sort()) d.exec(readFileSync(join(SQL, f), 'utf8'))
}
const openMemory = () => {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  let depth = 0
  // better-sqlite3 처럼: 안쪽 트랜잭션은 저장점
  d.transaction = (f) => (...a) => {
    const at = `t${depth++}`
    d.exec(`SAVEPOINT ${at}`)
    try {
      const out = f(...a)
      d.exec(`RELEASE ${at}`)
      return out
    } catch (e) {
      d.exec(`ROLLBACK TO ${at}; RELEASE ${at}`)
      throw e
    } finally {
      depth--
    }
  }
  return d
}
const db = openMemory()
migrate(db, '0000', '9999')

// ---------- 가짜 바깥 ----------
const views = [] // cc:extChanged 로 간 것
const sent = [] // 화면으로 간 모든 것
const window = { isDestroyed: () => false, webContents: { send: (c, v) => (sent.push([c, v]), c === 'cc:extChanged' && views.push(v)) } }
const listeners = new Map()
const hubEvents = { on: (k, f) => listeners.set(k, [...(listeners.get(k) ?? []), f]), emit: (k, v) => (listeners.get(k) ?? []).forEach((f) => f(v)) }
const handlers = new Map()
/** 엔진 -> 직접 등록한 서버 */
let direct = {}
const CLEAN = { off: [], sure: true, taken: false, oursOff: false, leaks: [], leaky: false }
const started = []
/** 실행 중인 Claude 가 말하는 서버들 */
let cliServers = []
/** 실행이 시작될 때마다 하나: options, end() */
function runOf(options) {
  const r = { options }
  const over = new Promise((ok) => (r.end = ok))
  started.push(r)
  return { r, over }
}
const query = ({ options }) => {
  const { over } = runOf(options)
  const it = (async function* () {
    yield { type: 'system', subtype: 'init', session_id: 's', model: 'haiku', tools: [] }
    await Promise.race([over, new Promise((ok) => options.abortController.signal.addEventListener('abort', ok, { once: true }))])
    yield { type: 'result', subtype: 'success', result: '', session_id: 's' }
  })()
  return Object.assign(it, { interrupt: async () => undefined, getContextUsage: async () => ({}), mcpServerStatus: async () => cliServers })
}
class Codex {
  constructor(opts) {
    this.o = opts
  }
  startThread() {
    return {
      runStreamed: async (_i, o) => {
        const { over } = runOf(this.o)
        return {
          events: (async function* () {
            await Promise.race([over, new Promise((ok) => o?.signal?.addEventListener('abort', ok, { once: true }))])
            yield { type: 'turn.completed' }
          })()
        }
      }
    }
  }
}
const shared = {
  ...pure,
  ipc,
  db: { getDb: () => db },
  events: { hubEvents },
  mainWindow: { getMainWindow: () => window },
  handle: { handle: (c, f) => handlers.set(c, f) },
  models: { supportedEffort: (r, e) => ({ effort: e ?? r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { codexExePath: async () => 'codex.exe', codexPathDirs: () => [], exePath: async () => 'claude.exe', agyAllowed: () => true },
  winSandboxCore: { withLead: (t) => t },
  attachments: { promptText: (t) => t },
  'codex-sdk': { Codex },
  'claude-agent-sdk': { query }
}
shared.store = shared['../extTools/store'] = load('extTools/store', shared)
shared.rooms = load('claudeCode/rooms', shared)
shared['./runCore'] = shared.runCore = load('claudeCode/runCore', shared)
const { rooms, runCore: core, store } = shared
const link = { gen: 1, changed: [], asked: 0, menus: async () => [MENU], look: async () => LOOK }
const program = { name: 'Unity', tools: unityCore.UNITY_TOOLS, busy: () => '', passing: () => false, word: (_f, v) => v, reads: noop, prepare: async () => {}, refuse: () => '', check: () => ({ key: [], notes: [] }), result: () => ({ done: true, id: '5' }), shorten: () => null, stopNotes: [] }
const STATE = { ready: true, playMode: 'stopped', compiling: false, reloading: false, dirty: false, loads: 1, frame: 1 }
const LOOK = { state: STATE, editor: 'E', scene: { label: 'S', key: 'S', place: 'S', saved: true, roots: ['1'], count: 1, open: [] }, targets: [] }
let notReady = async () => null
/** 연결을 정리하라고 한 프로젝트의 키 */
const settled = []
/** Unity 연결 창 쪽에 준 것 (bindExtSide) */
let unitySide
/** 진짜 unity.ts 의 프로젝트 찾기 (폴더에 ProjectSettings 가 있으면 Unity 프로젝트) */
const realUnity = load('extTools/servers/unity', {
  ...shared,
  '../../claudeCode/unity': { detectCwd: (cwd) => { try { return readdirSync(cwd).includes('ProjectSettings') ? { isUnity: true, projectPath: cwd } : { isUnity: false } } catch { return { isUnity: false } } } },
  '../../claudeCode/roomHelpers': { realFolder: (p) => { try { return realpathSync.native(p) } catch { return p } } }
})
const ext = load('extTools/index', {
  ...shared,
  './direct': { directServers: (room, is) => (typeof direct[room.engine] === 'function' ? direct[room.engine](is) : direct[room.engine]) ?? CLEAN },
  '../claudeCode/unity': { bindExtSide: (x) => (unitySide = x) },
  './servers/unity': {
    unityProject: realUnity.unityProject,
    unityGuid: realUnity.unityGuid,
    roomFolder: realUnity.roomFolder,
    unityProjectKey: realUnity.unityProjectKey,
    settleUnityLink: (k) => settled.push(k),
    disposeUnityLinks: noop,
    unityNotReady: () => notReady(),
    unityLinkState: () => ({ state: 'off', problem: '' }),
    unityLink: (folder) => ({
      ensure: async () => (link.asked++, { ok: true, gen: link.gen }),
      verdict: (t) => unityCore.UNITY_TOOLS.find((x) => x.name === t)?.kind ?? null,
      look: async (_g, handles = []) => ({ ...(await link.look()), targets: handles.map((path) => ({ id: '7', path, key: path })) }),
      where: async () => 'S',
      menus: () => link.menus(),
      call: async (_g, tool) => {
        if (tool === 'gameobject_create') link.changed.push(folder)
        return { text: 'ok', isError: false }
      },
      hold: () => ({ release: noop })
    }),
    unityProgram: program
  },
  '../claudeCode/subagents': { paths: () => ({ exe: process.execPath, script: join(root, 'resources', 'aihub-agents-mcp.cjs') }) }
})
shared.extTools = ext
const runnerModules = { ...shared, explainRules: { explainFor: () => [], diffFor: async () => null }, roomHelpers: { prepareHelpers: async () => undefined, writeLive: noop } }
runnerModules['../codex/runner'] = load('codex/runner', runnerModules)
const runner = load('claudeCode/runner', runnerModules)
ext.registerExtToolsIpc()
const { handoff } = load('claudeCode/handoff', { ...shared, runner, compare: { isInstalled: async () => true }, limits: { getLimits: () => ({}) } })
const { compareSend, checkCompare } = load('claudeCode/compare', { ...shared, runner: { startRun: async () => ({ ok: true }) } })
const trashCore = { mergeTrashConfig: () => ({ keepDays: 30, text: {} }) }
const trash = load('claudeCode/trash', { ...shared, runner, trashCore }) // 방 삭제 = 휴지통으로
load('claudeCode/index', { ...shared, runner, handoff: { handoff }, trash }).registerClaudeCodeIpc()

// ---------- 도우미 ----------
const MENU = 'Tools/나무'
const GUID = { A: 'a'.repeat(32), B: 'b'.repeat(32) }
const settings = (guid) => `%YAML 1.1\n--- !u!129 &1\nPlayerSettings:\n  m_ObjectHideFlags: 0\n  productGUID: ${guid}\n  AndroidProfiler: 0\n`
let nth = 0
const project = (name = 'Game', guid = GUID.A) => {
  const dir = join(TMP, `p${++nth}`, name)
  mkdirSync(join(dir, 'ProjectSettings'), { recursive: true })
  if (guid !== null) setGuid(dir, guid)
  return dir
}
const setGuid = (dir, guid) => writeFileSync(join(dir, 'ProjectSettings', 'ProjectSettings.asset'), settings(guid))
const key = (dir) => gate.projectKey(dir)
const call = async (channel, req) => handlers.get(channel)(req)
const at = (roomId, more = {}) => ({ roomId, serverId: 'unity', ...more })
const state = (id) => call('cc:extState', at(id))
const setRoom = async (id, use) => call('cc:extSetRoom', at(id, { use, target: (await state(id)).target }))
const setAi = async (id, ai, level) => call('cc:extSetAi', at(id, { target: (await state(id)).target, ai, level }))
const pause = (id, paused = true) => call('cc:extSetPaused', at(id, { paused }))
/** 화면에서 새 방 만들기 (cc:createRoom) */
const newRoom = (cwd, engine = 'claude', more = {}) => call('cc:createRoom', { name: '방', cwd, engine, model: 'default', permission: engine === 'claude' ? 'ask' : 'read', ...more })
const lines = (id) => rooms.listMessages(id).filter((m) => m.role === 'system').map((m) => m.text)
const rowOf = (id) => {
  const { on, blocked, level } = store.getRow(id, 'unity')
  return { on, blocked, level }
}
const OFF = { on: false, blocked: false, level: 'project' }
const tidy = async () => {
  for (const r of started.splice(0)) r.end()
  await until(() => !core.runs.size, '실행 끝')
  db.exec('DELETE FROM ext_common; DELETE FROM ext_projects; DELETE FROM cc_rooms; DELETE FROM ext_menus')
  direct = {}
  link.changed.length = views.length = link.asked = settled.length = 0
  link.menus = async () => [MENU]
}
/** 도는 실행 하나와, 그 표로 창구에 붙은 전달 프로그램. during = 보낸 바로 뒤, 실행을 준비하는 동안 할 일 */
async function begin(id, during) {
  const engine = rooms.getRoom(id).engine
  const n = started.length
  const starting = runner.startRun(id, '안녕')
  if (during) {
    assert.ok(core.runs.has(id))
    await during()
  }
  const r = await starting
  assert.equal(r.ok, true, r.error)
  const s = await until(() => started[n] ?? (core.runs.has(id) ? null : { none: true }), '실행 시작')
  if (s.none) return { none: true }
  const env = engine === 'codex' ? (s.options.env ?? {}) : (s.options.mcpServers?.['aihub-tools']?.env ?? {})
  const run = core.runs.get(id)
  if (!env.AIHUB_EXT_TOKEN) return { ...s, run, tools: null }
  const got = []
  const waits = new Map()
  let lists = []
  const sock = connect(env.AIHUB_EXT_PIPE)
  const say = (m) => sock.write(`${JSON.stringify(m)}\n`)
  let buf = ''
  sock.on('error', noop)
  sock.on('data', (d) => {
    buf += d
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i))
      got.push(m)
      if (m.t === 'tools') lists.shift()?.(m.tools.map((t) => t.name))
      if (m.id) waits.get(m.id)?.(m)
    }
  })
  say({ t: 'hello', ticket: env.AIHUB_EXT_TOKEN })
  await until(() => got.some((m) => m.t === 'ready'), '창구')
  let id1 = 0
  return {
    ...s,
    run,
    got,
    list: () => new Promise((ok) => (lists.push(ok), say({ t: 'list' }))),
    tool: (tool, args = {}) => new Promise((ok) => (waits.set(++id1, ok), say({ t: 'call', id: id1, tool, args }))),
    card: () => until(() => [...run.pending.values()].find((p) => p.kind === 'external')?.request.requestId, '카드'),
    allow: (rid) => runner.answerPermission(id, rid, 'allow', true)
  }
}
const CREATE = ['gameobject_create', { name: '상자', primitive: 'cube' }]
const READS = unityCore.UNITY_TOOLS.filter((t) => t.kind === 'read').length
const ALL = unityCore.UNITY_TOOLS.length
let n = 0
const test = async (name, fn) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  for (let i = 0; i < (+process.env.TIMES || 1); i++) {
    await fn()
    await tidy()
  }
  n++
  console.log(`ok - ${name}`)
}

// ---------- 권한 계산 ----------
const EVERY = {
  blocked: [false, true],
  on: [true, false],
  paused: [false, true],
  engine: ['claude', 'codex', 'antigravity', 'gemini'],
  permission: ['read', 'ask', 'edit', 'free', 'auto'],
  planMode: [false, true],
  level: ['project', 'ask', 'read', 'none', 'edit', 'auto', '', null],
  ai: ['none', 'read', 'ask', 'auto', 'edit', 'all', '', undefined]
}
const combos = Object.entries(EVERY).reduce((all, [k, vs]) => all.flatMap((o) => vs.map((v) => ({ ...o, [k]: v }))), [{}])
await test('권한 표 전체: 가장 낮은 것, 모르는 값은 접근 불가, 이유가 그 낮은 것을 가리킴', () => {
  /** 기획서 3절의 표를 따로 적은 것 */
  const most = {
    blocked: { false: 3, true: 0 },
    on: { true: 3, false: 0 },
    paused: { false: 3, true: 0 },
    engine: { claude: 3, codex: 3 },
    permission: { read: 1, ask: 2, edit: 3 },
    planMode: { false: 3, true: 1 },
    level: { project: 3, ask: 2, read: 1 },
    ai: { none: 0, read: 1, ask: 2, auto: 3 }
  }
  const NAME = ['none', 'read', 'ask', 'auto']
  const FIELD = { blocked: 'blocked', off: 'on', paused: 'paused', engine: 'engine', permission: 'permission', plan: 'planMode', level: 'level', ai: 'ai' }
  const rank = (k, v) => most[k][String(v)] ?? 0
  assert.equal(combos.length, 2 * 2 * 2 * 4 * 5 * 2 * 8 * 8)
  for (const c of combos) {
    const want = Math.min(...Object.keys(most).map((k) => rank(k, c[k])))
    const { access, why } = gate.judge(c)
    assert.equal(access, NAME[want], JSON.stringify(c))
    assert.equal(gate.accessOf(c), access)
    assert.equal(why === '' ? 3 : rank(FIELD[why], c[FIELD[why]]), want, JSON.stringify(c))
    // 부를 때의 거절도 같은 값에서
    const s = { live: true, ceiling: 'auto', sameProject: true, now: c }
    assert.equal(gate.refusal(s, 'read') === null, want > 0)
    assert.equal(gate.refusal(s, 'change') === null, want >= 2)
    assert.equal(gate.canChange(access), want >= 2)
    // 이유를 덧붙이는 것은 AI 값이 자동인데 승인에 머무는 때만
    assert.deepEqual(gate.askWhys(c), c.ai === 'auto' && want === 2 ? [...(c.permission === 'ask' ? ['permission'] : []), ...(c.level === 'ask' ? ['level'] : [])] : [], JSON.stringify(c))
    for (const ceiling of NAME) assert.equal(gate.currentAccess({ ...s, ceiling }), NAME[Math.min(want, NAME.indexOf(ceiling))])
    // 1A 에서 켠 방 (줄이 없음): 전과 똑같은 값
    if (c.level === 'project' && c.ai === 'ask' && !c.paused && ['claude', 'codex'].includes(c.engine) && !['free', 'auto'].includes(c.permission)) assert.equal(access, !c.on || c.blocked ? 'none' : c.permission === 'read' || c.planMode ? 'read' : 'ask')
  }
})
await test('거절 이유: 멈춤·접근 불가·보기만의 까닭·도중에 낮춤', () => {
  const NOW = { on: true, blocked: false, paused: false, permission: 'ask', planMode: false, level: 'project', ai: 'ask', engine: 'claude' }
  const s = (now, ceiling = 'ask') => ({ live: true, ceiling, sameProject: true, now: { ...NOW, ...now } })
  for (const [now, kind, why] of [[{ paused: true }, 'read', 'paused'], [{ ai: 'none' }, 'read', 'no-access'], [{ level: 'x' }, 'read', 'no-access'], [{ on: false, paused: true }, 'read', 'off'], [{ blocked: true, paused: true }, 'read', 'blocked'], [{ ai: 'read' }, 'change', 'read-only'], [{ level: 'read' }, 'change', 'read-only']]) assert.equal(gate.refusal(s(now), kind), why)
  assert.equal(gate.refusal(s({}, 'none'), 'read'), 'lowered')
  assert.match(gate.readOnlyDetail(s({ ai: 'read' })), /이 프로젝트에서 이 AI/)
  assert.match(gate.readOnlyDetail(s({ level: 'read' })), /'보기만'/)
  assert.match(gate.readOnlyDetail(s({ permission: 'read' })), /방 설정/)
  assert.match(gate.readOnlyDetail(s({}, 'read')), /끝난 뒤 보내는 메시지부터/)
})

// ---------- 계승 규칙 ----------
await test('계승 표 전체', () => {
  const NAME = ['none', 'read', 'ask', 'auto']
  let count = 0
  const froms = [null]
  for (const sameAi of [true, false]) for (const on of [true, false]) for (const blocked of [true, false]) for (const level of ['project', 'ask', 'read', 'x']) for (const cap of NAME) froms.push({ sameAi, on, blocked, level, cap })
  for (const from of froms)
    for (const target of ['claude', 'codex', 'antigravity'])
      for (const isProject of [true, false])
        for (const newRooms of [true, false])
          for (const guid of ['same', 'other', 'unsaved', 'unread'])
            for (const askOnly of [true, false]) for (const off of [true, false]) for (const could of from?.sameAi ? NAME : ['none']) {
              count++
              const r = inheritCore.inherit({ target, project: isProject, newRooms, from, could, askOnly, guid: () => guid, directOff: () => off })
              const why = JSON.stringify({ from, could, target, isProject, newRooms, guid, off, askOnly, r })
              // 차단은 늘 따라감, 없던 차단은 안 생김
              assert.equal(r.blocked, !!from?.blocked, why)
              const wanted = from ? from.on && (from.sameAi || newRooms) : newRooms
              const low = from?.cap === 'none'
              const known = guid === 'same' || (guid === 'unsaved' && !!from?.sameAi)
              const can = isProject && target !== 'antigravity'
              assert.equal(r.on, wanted && can && !low && known && (off || r.blocked), why)
              // 이유는 켜질 것이었는데 안 켜진 때만
              assert.equal(r.no, !wanted || !can || r.on ? '' : low ? 'low' : guid === 'other' ? 'other' : !known ? 'unread' : 'direct', why)
              // 원래 방이 상한, 넘기기가 꺼져 있으면 매번 승인까지. 방에 auto 를 적는 일은 없음
              const least = { none: 'read', read: 'read', ask: 'ask', auto: 'project' }
              const kept = !from ? 'project' : from.sameAi && (low || NAME.indexOf(from.cap) >= NAME.indexOf(could)) ? from.level : least[from.cap]
              assert.equal(r.level, askOnly && kept === 'project' && (from || r.on) ? 'ask' : kept, why)
              if (from && !from.sameAi && !low) assert.ok(NAME.indexOf(gate.accessOf({ on: true, blocked: false, paused: false, permission: 'edit', planMode: false, level: r.level, ai: 'auto', engine: 'codex' })) <= NAME.indexOf(askOnly ? 'ask' : from.cap), why)
            }
  assert.equal(count, (1 + 64 + 64 * 4) * 3 * 2 * 2 * 4 * 2 * 2)
  assert.deepEqual([['', ''], ['a', ''], ['', 'a'], ['a', 'a'], ['a', 'b']].map((x) => inheritCore.guidState(...x)), ['unread', 'unread', 'unsaved', 'same', 'other'])
})
await test('productGUID: 하나로 확실할 때만', () => {
  const g = unityCore.productGuid
  assert.equal(g(settings(GUID.A)), GUID.A)
  assert.equal(g(settings(GUID.A).replace(/\n/g, '\r\n')), GUID.A)
  for (const bad of ['', '%YAML', settings('0'.repeat(32)), settings('xyz'), settings(GUID.A) + settings(GUID.B), settings(GUID.A).replace('  productGUID', 'productGUID'), '\0\x01binary productGUID']) assert.equal(g(bad), '')
})

// ---------- 예전 자료 ----------
await test('0028 까지의 자료에 0029: 예전 방·기록·메뉴가 그대로, 권한도 전과 같음', () => {
  const old = openMemory()
  migrate(old, '0000', '0029')
  const add = old.prepare("INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, effort, model_slug, allowed_tools, created_at, updated_at) VALUES (?, ?, 'x', 'C:/g', 'default', ?, 'default', '', '[]', 1, 1)")
  const all = []
  for (const engine of ['claude', 'codex']) for (const permission of ['read', 'ask', 'edit']) for (const [on, blocked] of [[1, 0], [0, 0], [1, 1], [0, 1], [null, null]]) {
    const id = `${engine}-${permission}-${on}-${blocked}`
    add.run(id, engine, permission)
    if (on !== null) old.prepare("INSERT INTO ext_rooms (room_id, server_id, on_off, blocked, project) VALUES (?, 'unity', ?, ?, ?)").run(id, on, blocked, on ? 'c:/g' : '')
    all.push({ id, engine, permission, on: on === 1, blocked: blocked === 1 })
  }
  old.exec("INSERT INTO ext_calls (at, room_id, run_id, ai, server_id, project, tool, kind, decision, outcome, reason, ms) VALUES (1, 'claude-ask-1-0', 'r', 'Claude', 'unity', 'c:/g', 'editor_status', 'read', 'auto', 'ok', '', 1)")
  old.exec("INSERT INTO ext_menus (server_id, project, path, file, hash, picked_at) VALUES ('unity', 'C:/g', 'T/A', 'Assets/A.cs', 'h', 1)")
  const dump = () => ['cc_rooms', 'ext_calls', 'ext_menus'].map((t) => old.prepare(`SELECT * FROM ${t}`).all())
  const roomRows = () => old.prepare('SELECT room_id, server_id, on_off, blocked, project FROM ext_rooms ORDER BY room_id').all()
  const before = [dump(), roomRows()]
  migrate(old, '0029', '0030')
  assert.deepEqual([dump(), roomRows()], before)
  assert.deepEqual([...new Set(old.prepare('SELECT level FROM ext_rooms').all().map((r) => r.level))], ['project'])
  migrate(old, '0030', '0031')
  assert.deepEqual([dump(), roomRows()], before)
  const s = load('extTools/store', { ...shared, db: { getDb: () => old } })
  assert.equal(s.isPaused('unity'), false)
  assert.deepEqual(s.getProject('unity', 'c:/g'), { guid: '', newRooms: null, autoNewRooms: false, ai: { claude: 'ask', codex: 'ask', antigravity: 'read' } })
  for (const r of all) {
    const row = s.getRow(r.id, 'unity')
    assert.deepEqual([row.on, row.blocked, row.level], [r.on, r.blocked, 'project'])
    const now = { ...row, paused: false, permission: r.permission, planMode: false, ai: s.getProject('unity', 'c:/g').ai[r.engine], engine: r.engine }
    assert.equal(gate.accessOf(now), !r.on || r.blocked ? 'none' : r.permission === 'read' ? 'read' : 'ask', r.id)
  }
  // 1A 에서 켠 방뿐인 프로젝트: 새 방은 켜지지 않음
  assert.equal(inheritCore.inherit({ target: 'claude', project: true, newRooms: !!s.getProject('unity', 'c:/g').newRooms, from: null, could: 'none', askOnly: false, guid: () => 'same', directOff: () => true }).on, false)
})

// ---------- 앱의 길을 따라 ----------
await test('같은 값 하나: 도구 목록·화면·메뉴 고르기·카드 앞·직접 명령이 늘 같은 권한을 따름', async () => {
  const dir = project()
  mkdirSync(join(dir, 'Assets'))
  writeFileSync(join(dir, 'Assets', 'M.cs'), `class M {\n[MenuItem("${MENU}")] static void F() {}\n}`)
  for (const engine of ['claude', 'codex'])
    for (const permission of ['read', 'edit'])
      for (const use of ['read', 'project'])
        for (const ai of ['none', 'read', 'ask'])
          for (const paused of [false, true]) {
            const { id } = await newRoom(dir, engine, { permission })
            await setRoom(id, use)
            await setAi(id, engine, ai)
            await setAi(id, engine === 'claude' ? 'codex' : 'claude', 'none') // 다른 AI 의 권한은 상관없음
            await pause(id, paused)
            const want = paused || ai === 'none' ? 'none' : permission === 'read' || use === 'read' || ai === 'read' ? 'read' : 'ask'
            const name = JSON.stringify({ engine, permission, use, ai, paused })
            const v = await state(id)
            assert.deepEqual([v.on, v.access, v.why === '', v.paused], [true, want, want === 'ask', paused], name)
            const m = await call('cc:extMenus', at(id))
            assert.equal(m.status, { none: 'blocked', read: 'read-only', ask: 'ready' }[want], name)
            assert.equal(m.text === '', want === 'ask')
            assert.equal((await call('cc:extMenuPick', at(id, { path: MENU, on: true, list: m.list }))).ok, want === 'ask', name)
            assert.equal(ext.extBlocked(id), want === 'none', name)
            assert.equal(ext.extGuarded(id), true)
            const r = await begin(id)
            if (want === 'none') assert.equal(r.tools, null, name)
            else {
              assert.equal((await r.list()).length, want === 'ask' ? ALL : READS, name)
              const read = await r.tool('editor_status')
              assert.equal(read.t, 'result', name)
              const p = r.tool(...CREATE)
              if (want === 'ask') {
                r.allow(await r.card())
                assert.equal((await p).t, 'result')
              } else assert.equal((await p).reason, 'read-only')
            }
            r.end()
            await until(() => !core.runs.size, '끝')
          }
})
await test('도는 실행: 낮추면 바로(카드 거둠), 다시 올려도 낮은 채, 다음 메시지부터 올라감', async () => {
  const dir = project()
  const cases = {
    'AI 권한 읽기': [(id) => setAi(id, 'claude', 'read'), (id) => setAi(id, 'claude', 'ask'), 'read'],
    'AI 접근 불가': [(id) => setAi(id, 'claude', 'none'), (id) => setAi(id, 'claude', 'ask'), 'none'],
    '이 방 보기만': [(id) => setRoom(id, 'read'), (id) => setRoom(id, 'project'), 'read'],
    '이 방 안 쓰기': [(id) => setRoom(id, 'off'), (id) => setRoom(id, 'project'), 'none'],
    '모든 방 멈춤': [(id) => pause(id), (id) => pause(id, false), 'none'],
    '이 방 차단': [(id) => call('cc:extSetBlocked', at(id, { blocked: true })), (id) => call('cc:extSetBlocked', at(id, { blocked: false })), 'none'],
    '방 권한 읽기만': [(id) => update(id, { permission: 'read' }), (id) => update(id, { permission: 'ask' }), 'read']
  }
  const update = (id, more) => call('cc:updateRoom', { ...rooms.getRoom(id), ...more })
  for (const [name, [down, up, low]] of Object.entries(cases)) {
    const { id } = await newRoom(dir)
    await setRoom(id, 'project')
    const r = await begin(id)
    const p = r.tool(...CREATE)
    const card = await r.card()
    await down(id)
    assert.equal(r.run.pending.size, 0, name)
    await up(id) // 바로 되돌림
    r.allow(card) // 옛 카드의 답은 아무 뜻이 없음
    assert.equal((await p).t, 'refused', name)
    assert.deepEqual(link.changed, [], name)
    assert.equal((await r.list()).length, low === 'read' ? READS : 0, name)
    assert.equal((await r.tool(...CREATE)).reason, low === 'read' ? 'read-only' : 'lowered', name)
    assert.equal((await r.tool('editor_status')).t, low === 'read' ? 'result' : 'refused', name)
    assert.equal(r.run.pending.size, 0)
    let v = await state(id)
    assert.deepEqual([v.access, v.runAccess], ['ask', low], name) // 화면: 다음 메시지는 승인, 지금 작업은 낮음
    assert.ok(r.got.some((m) => m.t === 'changed'))
    r.end()
    await until(() => !core.runs.size, '끝')
    v = await state(id)
    assert.deepEqual([v.access, v.runAccess], ['ask', null])
    const next = await begin(id)
    assert.equal((await next.list()).length, ALL, name)
    next.end()
    await until(() => !core.runs.size, '끝')
  }
})
await test('실행을 준비하는 사이 낮췄다 올려도 그 실행은 낮은 채 / 배경 작업으로 남은 실행은 새 메시지를 받지 않음', async () => {
  const { id } = await newRoom(project())
  await setRoom(id, 'project')
  const run = Object.assign(core.newRun(id, 'claude'), { human: true })
  core.runs.set(id, run)
  ext.extBegin(run, rooms.getRoom(id))
  await setAi(id, 'claude', 'read')
  await setAi(id, 'claude', 'ask')
  const plan = await ext.planExt(run, rooms.getRoom(id))
  assert.equal(plan.ext.tools.length, READS)
  assert.match(plan.ext.lead, /끝난 뒤 보내는 메시지부터/)
  await pause(id)
  const shut = await ext.planExt(run, rooms.getRoom(id))
  assert.equal(shut.ext, undefined)
  assert.match(shut.closed, /이유: 멈춤/)
  await pause(id, false)
  assert.equal((await ext.planExt(run, rooms.getRoom(id))).ext, undefined)
  hubEvents.emit('cc:run-end', { runId: run.runId })
  core.runs.delete(id)
  const r = await begin(id)
  r.run.bgStayed = true
  assert.equal(runner.bgTakes(r.run), true)
  await setAi(id, 'claude', 'read')
  await setAi(id, 'claude', 'ask')
  assert.equal(runner.bgTakes(r.run), false)
})
await test('[2A 됐다] Claude = 읽기 전용, Codex = 승인: Claude 는 못 만들고 Codex 는 카드 뒤에 만듦', async () => {
  const dir = project()
  const a = await newRoom(dir)
  await setRoom(a.id, 'project')
  await setAi(a.id, 'claude', 'read')
  const b = await newRoom(dir, 'codex', { permission: 'edit' })
  assert.equal((await state(b.id)).access, 'ask')
  const [ra, rb] = [await begin(a.id), await begin(b.id)]
  assert.match(ra.options.systemPrompt, /이 프로젝트에서 이 AI 의 Unity 권한이 '읽기 전용'/)
  assert.equal((await ra.tool(...CREATE)).reason, 'read-only')
  const p = rb.tool(...CREATE)
  rb.allow(await rb.card())
  assert.equal((await p).t, 'result')
  assert.deepEqual(link.changed, [dir])
  // Claude 만 낮추면 Codex 의 카드는 그대로
  const q = rb.tool(...CREATE)
  const card = await rb.card()
  await setAi(a.id, 'claude', 'none')
  assert.equal(rb.run.pending.size, 1)
  await setAi(a.id, 'codex', 'read') // 카드가 뜬 채 읽기 전용으로
  assert.equal(rb.run.pending.size, 0)
  rb.allow(card)
  assert.equal((await q).t, 'refused')
  assert.equal(link.changed.length, 1)
})
await test('[2A 됐다] 프로젝트 A 의 설정·변경은 B 에 영향 없음, 멈춤은 모두에', async () => {
  const [A, B] = [project('Game', GUID.A), project('Game', GUID.B)]
  const [a, b] = [await newRoom(A), await newRoom(B)]
  await setRoom(a.id, 'project')
  assert.deepEqual(rowOf((await newRoom(B)).id), OFF) // A 를 켜도 B 의 새 방은 꺼짐
  await setRoom(b.id, 'project')
  const [ra, rb] = [await begin(a.id), await begin(b.id)]
  const [pa, pb] = [ra.tool(...CREATE), rb.tool(...CREATE)]
  const [ca, cb] = [await ra.card(), await rb.card()]
  await setAi(a.id, 'claude', 'none')
  assert.deepEqual([ra.run.pending.size, rb.run.pending.size], [0, 1])
  assert.equal((await state(b.id)).project.ai.claude, 'ask')
  rb.allow(cb)
  ra.allow(ca)
  assert.deepEqual([(await pa).t, (await pb).t, link.changed], ['refused', 'result', [B]])
  await setAi(a.id, 'claude', 'ask')
  const p2 = rb.tool(...CREATE)
  await rb.card()
  await pause(a.id)
  assert.equal((await p2).t, 'refused')
  assert.deepEqual([(await state(a.id)).access, (await state(b.id)).access], ['none', 'none'])
  await pause(a.id, false)
  assert.deepEqual([(await state(a.id)).access, (await state(b.id)).access], ['ask', 'ask']) // 스위치는 그대로였음
})
await test('접근 불가·모든 방 멈춤: 켠 방은 직접 가는 길도 막힘, 안 쓰는 방은 전과 같음', async () => {
  const dir = project()
  const hook = async (r, tool, input) => (await r.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 'x' })).hookSpecificOutput?.permissionDecision ?? null
  for (const close of [(id) => pause(id), (id) => setAi(id, 'claude', 'none')]) {
    const on = await newRoom(dir)
    await setRoom(on.id, 'project')
    const off = await newRoom(dir)
    await setRoom(off.id, 'off')
    await close(on.id)
    direct = { claude: { ...CLEAN, off: ['game'] }, codex: { ...CLEAN, off: ['game'] } }
    const [r, o] = [await begin(on.id), await begin(off.id)]
    assert.ok(r.options.disallowedTools.includes('mcp__game') && !r.options.mcpServers)
    assert.deepEqual([await hook(r, 'Bash', { command: 'unity command x' }), await hook(r, 'PowerShell', { command: 'unity $x' })], ['deny', 'deny'])
    assert.ok(!o.options.disallowedTools.includes('mcp__game'))
    assert.deepEqual([await hook(o, 'Bash', { command: 'unity command x' }), await hook(o, 'PowerShell', { command: 'unity $x' })], [null, null])
    r.end()
    o.end()
    await until(() => !core.runs.size, '끝')
    // 확실히 못 끄면 켠 방은 시작하지 않고 이유를 알림, 안 쓰는 방은 시작
    direct = { claude: { ...CLEAN, sure: false } }
    assert.equal((await begin(on.id)).none, true)
    assert.ok(rooms.listMessages(on.id).some((m) => m.role === 'error' && /직접 등록된 Unity 연결/.test(m.text)))
    assert.ok((await begin(off.id)).options)
    await tidy()
  }
})
await test('도는 중 멈춤: 직접 연결을 가진 채 시작한 뒤 켠 방의 실행은 중지', async () => {
  const { id } = await newRoom(project())
  direct = { claude: { ...CLEAN, off: ['game'] } }
  const r = await begin(id)
  await setRoom(id, 'project')
  await sleep(20)
  assert.equal(r.run.stopping, false)
  await pause(id)
  await until(() => r.run.stopping, '중지')
  assert.ok(lines(id).some((t) => /모든 방의 Unity 를 멈췄어요\. 지금 작업은/.test(t)))
})

// ---------- 새 방 ----------
await test('[계승] 새 방: 처음 켤 때 "새 방에도 켜기"가 켜지고, 첫 줄에 지금 권한, 끄면 안 이어받음', async () => {
  const dir = project()
  const first = await newRoom(dir)
  assert.deepEqual([rowOf(first.id), lines(first.id)], [OFF, []])
  assert.deepEqual((await state(first.id)).project, { name: 'Game', ai: { claude: 'ask', codex: 'ask' }, rooms: { claude: 0, codex: 0 }, newRooms: { on: false, problem: '' }, autoNewRooms: null })
  let v = await setRoom(first.id, 'read')
  assert.deepEqual([v.project.newRooms, v.project.rooms, v.level], [{ on: true, problem: '' }, { claude: 1, codex: 0 }, 'read'])
  const second = await newRoom(dir)
  assert.deepEqual(rowOf(second.id), { on: true, blocked: false, level: 'project' }) // 그 방의 '보기만'은 새 방의 것이 아님
  assert.equal(lines(second.id).length, 1)
  assert.match(lines(second.id)[0], /^이 프로젝트 설정을 이어받아 .*끌 수 있어요\. 지금 권한: 매번 승인/)
  const codex = await newRoom(dir, 'codex')
  assert.match(lines(codex.id)[0], /지금 권한: 보기만\. 이 방의 권한이 '읽기만'/)
  await setAi(first.id, 'claude', 'none')
  assert.match(lines((await newRoom(dir)).id)[0], /접근 불가/)
  assert.deepEqual(rowOf((await newRoom(dir, 'antigravity')).id), OFF)
  assert.deepEqual(rowOf((await newRoom(TMP)).id), OFF) // Unity 폴더가 아님
  await call('cc:extSetNewRooms', at(first.id, { target: dir, on: false }))
  const last = await newRoom(dir)
  assert.deepEqual([rowOf(last.id), lines(last.id)], [OFF, []])
  assert.equal((await state(second.id)).on, true) // 있던 방은 그대로
  await setRoom(last.id, 'project') // 다시 켜도 사람이 끈 것을 되살리지 않음
  assert.equal((await state(last.id)).project.newRooms.on, false)
})
await test('[계승] 1A 에서 켠 방: 새 방은 꺼짐, AI 권한만 바꿔도 새 방이 켜지지 않음, 같은 AI 로는 그대로 이어감', async () => {
  const dir = project()
  const old = await newRoom(dir)
  db.prepare("INSERT INTO ext_rooms (room_id, server_id, on_off, project) VALUES (?, 'unity', 1, ?)").run(old.id, key(dir))
  assert.equal((await state(old.id)).access, 'ask')
  assert.deepEqual(rowOf((await newRoom(dir)).id), OFF)
  await setAi(old.id, 'codex', 'read')
  assert.deepEqual(rowOf((await newRoom(dir)).id), OFF)
  const next = (await handoff(old.id, 'claude', true)).room
  assert.deepEqual(rowOf(next.id), { on: true, blocked: false, level: 'project' })
  assert.deepEqual(rowOf((await handoff(old.id, 'codex')).room.id), { on: false, blocked: false, level: 'ask' })
})
await test('[계승] 이어가기·복사는 원래 방 그대로: 안 쓰기·보기만·차단, 프로젝트 기본값보다 우선', async () => {
  const dir = project()
  const a = await newRoom(dir)
  await setRoom(a.id, 'project')
  for (const copy of [(id) => handoff(id, 'claude', true).then((r) => r.room), (id) => newRoom(dir, 'claude', { copyFrom: id })]) {
    for (const [set, row, line] of [
      [(id) => setRoom(id, 'off'), OFF, null],
      [(id) => setRoom(id, 'read'), { on: true, blocked: false, level: 'read' }, /^원래 방의 설정을 .*보기만/],
      [(id) => setRoom(id, 'project'), { on: true, blocked: false, level: 'project' }, /^원래 방의 설정을 .*매번 승인/],
      [(id) => call('cc:extSetBlocked', at(id, { blocked: true })), { on: true, blocked: true, level: 'project' }, /^원래 방처럼 .*차단/]
    ]) {
      const from = await newRoom(dir)
      await set(from.id)
      const to = await copy(from.id)
      assert.deepEqual(rowOf(to.id), row)
      const said = lines(to.id).filter((t) => /Unity/.test(t))
      assert.equal(said.length, line ? 1 : 0)
      if (line) assert.match(said[0], line)
      assert.equal((await state(to.id)).access, (await state(from.id)).access)
    }
  }
})
await test('[계승] 다른 AI 로: 원래 방의 실제 권한이 상한, "새 방에도 켜기"일 때만, 차단은 늘 따라감', async () => {
  const dir = project()
  const base = await newRoom(dir)
  await setRoom(base.id, 'project')
  const go = async (set, target = 'codex') => {
    const from = await newRoom(dir)
    await set(from.id)
    return rowOf((await handoff(from.id, target)).room.id)
  }
  assert.deepEqual(await go(noop), { on: true, blocked: false, level: 'ask' })
  assert.deepEqual(await go((id) => setRoom(id, 'read')), { on: true, blocked: false, level: 'read' })
  assert.deepEqual(await go((id) => call('cc:updateRoom', { ...rooms.getRoom(id), permission: 'read' })), { on: true, blocked: false, level: 'read' })
  assert.deepEqual(await go((id) => setRoom(id, 'off')), { on: false, blocked: false, level: 'read' })
  assert.deepEqual(await go((id) => call('cc:extSetBlocked', at(id, { blocked: true }))), { on: true, blocked: true, level: 'ask' })
  // Claude 읽기 전용, Codex 승인: Codex 로 가도 읽기
  await setAi(base.id, 'claude', 'read')
  const from = await newRoom(dir)
  const to = (await handoff(from.id, 'codex')).room
  await call('cc:updateRoom', { ...rooms.getRoom(to.id), permission: 'edit' })
  let v = await state(to.id)
  assert.deepEqual([v.project.ai.codex, v.level, v.access, v.why], ['ask', 'read', 'read', 'level'])
  v = await setRoom(to.id, 'project') // 사람이 고르면 풀림
  assert.equal(v.access, 'ask')
  await setAi(base.id, 'claude', 'none')
  assert.deepEqual(await go(noop), { on: false, blocked: false, level: 'read' })
  await setAi(base.id, 'claude', 'ask')
  await pause(base.id) // 멈춤은 새 방에도 걸리므로 상한을 낮추지 않음
  assert.deepEqual(await go(noop), { on: true, blocked: false, level: 'ask' })
  await pause(base.id, false)
  // 차단 → Antigravity → Codex 로 돌아도 차단이 남고, 스위치는 되살아나지 않음
  const b = await newRoom(dir)
  await call('cc:extSetBlocked', at(b.id, { blocked: true }))
  const agy = (await handoff(b.id, 'antigravity')).room
  assert.deepEqual([rowOf(agy.id).on, rowOf((await handoff(agy.id, 'codex')).room.id)], [false, { on: false, blocked: true, level: 'read' }])
  await call('cc:extSetNewRooms', at(base.id, { target: dir, on: false }))
  assert.equal((await go(noop)).on, false)
})
await test('[계승] 같은 경로의 다른 프로젝트·못 읽는 고유값·끌 수 없는 직접 연결: 안 이어받고 이유', async () => {
  const dir = project()
  const a = await newRoom(dir)
  await setRoom(a.id, 'project')
  const tries = async () => [await newRoom(dir), (await handoff(a.id, 'claude', true)).room, (await handoff(a.id, 'codex')).room]
  const none = async (re, problem) => {
    for (const r of await tries()) {
      assert.equal(rowOf(r.id).on, false)
      assert.equal(lines(r.id).filter((t) => re.test(t)).length, 1, lines(r.id).join())
    }
    const v = await state(a.id)
    assert.deepEqual([v.on, v.project.newRooms.on, !!v.project.newRooms.problem], [true, !problem, problem])
  }
  setGuid(dir, GUID.B)
  await none(/다른 Unity 프로젝트가 있어서/, true)
  rmSync(join(dir, 'ProjectSettings', 'ProjectSettings.asset'))
  await none(/확인할 수 없어서/, true)
  await assert.rejects(call('cc:extSetNewRooms', at(a.id, { target: dir, on: true })), /ProjectSettings\.asset/)
  setGuid(dir, GUID.B)
  assert.deepEqual((await call('cc:extSetNewRooms', at(a.id, { target: dir, on: true }))).project.newRooms, { on: true, problem: '' })
  for (const r of await tries()) assert.equal(rowOf(r.id).on, true)
  for (const d of [{ ...CLEAN, sure: false }, { ...CLEAN, taken: true }]) {
    direct = { claude: d, codex: d }
    await none(/직접 등록한 Unity 연결을 확실히/, false)
  }
  // 새 방은 시작할 수 있음
  direct = { claude: { ...CLEAN, sure: false } }
  assert.ok((await begin((await newRoom(dir)).id)).options)
})
await test('[계승] 폴더 바꾸기: 꺼지고 안내에 한 문장, 도는 실행도 끝까지 못 씀 / 비교 방·앱이 만든 방은 안 이어받음', async () => {
  const [A, B] = [project(), project('Other', GUID.B)]
  const a = await newRoom(A)
  const b = await newRoom(B)
  await setRoom(a.id, 'project')
  await setRoom(b.id, 'project')
  const r = await begin(a.id)
  await call('cc:updateRoom', { ...rooms.getRoom(a.id), cwd: B })
  assert.deepEqual(rowOf(a.id), OFF) // 옮겨 간 프로젝트가 "새 방에도 켜기"여도
  assert.match(lines(a.id).at(-1), /작업 폴더가 바뀌어[\s\S]*Unity 쓰기도 이전 폴더에서만/)
  await call('cc:updateRoom', { ...rooms.getRoom(a.id), cwd: A })
  assert.ok(!/Unity/.test(lines(a.id).at(-1))) // 꺼져 있던 방에는 없음
  await setRoom(a.id, 'project')
  assert.equal((await r.tool('editor_status')).reason, 'lowered')
  const { columns } = await compareSend({ ...checkCompare({ roomId: b.id, text: 'x', permission: 'read', targets: [{ engine: 'claude' }, { engine: 'codex' }] }) })
  const other = columns.find((c) => c.engine === 'codex').roomId
  assert.deepEqual([rowOf(other), lines(other).filter((t) => /Unity/.test(t))], [OFF, []])
  assert.deepEqual(rowOf(rooms.createRoom({ name: 'x', cwd: B, model: 'default', permission: 'ask', engine: 'claude' }).id), OFF)
  assert.deepEqual(rowOf(rooms.createRoom({ name: 'x', cwd: B, model: 'default', permission: 'ask', engine: 'claude' }, null).id), OFF)
  // 비교 방에서 다른 AI 로: 원래 방이 쓸 수 없는 방이라 안 이어받음
  assert.equal(rowOf((await handoff(b.id, 'codex')).room.id).on, false)
})
await test('[계승] 방 만들기가 도중에 실패하면 반쪽 방이 남지 않음', async () => {
  const dir = project()
  const a = await newRoom(dir)
  await setRoom(a.id, 'project')
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM cc_rooms').get().n
  const before = count()
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON ext_rooms BEGIN SELECT RAISE(ABORT, 'disk'); END")
  try {
    await assert.rejects(newRoom(dir), /disk/)
    await assert.rejects(handoff(a.id, 'claude', true), /disk/)
  } finally {
    db.exec('DROP TRIGGER stop')
  }
  assert.equal(count(), before)
})

// ---------- 코드 검토에서 나온 것 ----------
const hook = async (r, tool, command) => (await r.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, tool_use_id: 'x' })).hookSpecificOutput?.permissionDecision ?? null
const block = (id, blocked = true) => call('cc:extSetBlocked', at(id, { blocked }))
const update = (id, more) => call('cc:updateRoom', { ...rooms.getRoom(id), ...more })
await test('[검토 2] 직접 명령 차단은 실행이 끝날 때까지: 폴더를 바꾸거나 끄거나 풀어도', async () => {
  const [A, B] = [project(), project('Other', GUID.B)]
  for (const [name, set, unsure] of [
    ['멈춤 → 폴더', async (id) => (await pause(id), await update(id, { cwd: B })), 'deny'],
    ['멈춤 → 다시 쓰기 → 폴더', async (id) => (await pause(id), await pause(id, false), await update(id, { cwd: B })), 'deny'],
    ['차단 → 풀기 → 폴더', async (id) => (await block(id), await block(id, false), await update(id, { cwd: B })), 'deny'],
    ['접근 불가 → 폴더', async (id) => (await setAi(id, 'claude', 'none'), await update(id, { cwd: B })), 'deny'],
    ['폴더만', (id) => update(id, { cwd: B }), 'ask'],
    ['안 쓰기', (id) => setRoom(id, 'off'), 'ask']
  ]) {
    const { id } = await newRoom(A)
    await setRoom(id, 'project')
    const r = await begin(id)
    assert.deepEqual([await hook(r, 'Bash', 'unity command x'), await hook(r, 'PowerShell', 'unity $x')], ['deny', 'ask'], name)
    await set(id)
    assert.deepEqual([await hook(r, 'Bash', 'unity command x'), await hook(r, 'PowerShell', 'unity $x')], ['deny', unsure], name)
    r.end()
    await until(() => !core.runs.size, '끝')
    if (store.isPaused('unity')) await pause(id, false)
    store.setAi('unity', A, 'claude', 'ask')
    // 다음 실행은 그때의 설정대로
    const next = await begin(id)
    assert.deepEqual([await hook(next, 'Bash', 'unity command x'), await hook(next, 'PowerShell', 'unity $x')], [null, null], name)
    next.end()
    await until(() => !core.runs.size, '끝')
  }
  // 도는 중에 켠 방: 그때부터 끝까지. 열려 있는 보통 카드의 답도 같은 기준
  const { id } = await newRoom(A)
  const r = await begin(id)
  const asked = () => r.options.canUseTool('PowerShell', { command: 'unity $x' }, { signal: new AbortController().signal, toolUseID: 'y', suggestions: [] })
  await setRoom(id, 'project')
  await update(id, { cwd: B })
  assert.equal(await hook(r, 'Bash', 'unity command x'), 'deny')
  const p = asked()
  const card = await until(() => [...r.run.pending.keys()][0], '보통 카드')
  await pause(id) // 이 방은 이제 꺼져 있어 카드는 남음
  await block(id)
  await block(id, false)
  assert.equal((await p).behavior, 'deny')
  runner.answerPermission(id, card, 'allow', true)
  assert.equal(r.run.pending.size, 0)
})
await test('[검토 3] 보낸 뒤 준비하는 사이 올려도, 보낸 순간의 권한이 그 실행의 상한', async () => {
  const dir = project()
  for (const [name, before, raise, tools] of [
    ['보기만', (id) => setRoom(id, 'read'), (id) => call('cc:extSetRoom', at(id, { use: 'project', target: dir })), READS],
    ['AI 읽기 전용', (id) => setAi(id, 'claude', 'read'), (id) => call('cc:extSetAi', at(id, { target: dir, ai: 'claude', level: 'ask' })), READS],
    ['방 권한', (id) => update(id, { permission: 'read' }), (id) => update(id, { permission: 'edit' }), READS],
    ['접근 불가', (id) => setAi(id, 'claude', 'none'), (id) => call('cc:extSetAi', at(id, { target: dir, ai: 'claude', level: 'ask' })), 0],
    ['멈춤', (id) => pause(id), (id) => pause(id, false), 0],
    ['차단', (id) => block(id), (id) => block(id, false), 0],
    ['안 쓰기', (id) => setRoom(id, 'off'), (id) => call('cc:extSetRoom', at(id, { use: 'project', target: dir })), 0]
  ]) {
    const { id } = await newRoom(dir)
    await setRoom(id, 'project')
    await before(id)
    const r = await begin(id, () => raise(id))
    assert.equal(r.tools === null ? 0 : (await r.list()).length, tools, name)
    if (tools) assert.equal((await r.tool(...CREATE)).reason, 'read-only', name)
    r.end()
    await until(() => !core.runs.size, '끝')
    assert.equal((await state(id)).access, 'ask', name)
    const next = await begin(id)
    assert.equal((await next.list()).length, ALL, name)
    next.end()
    await until(() => !core.runs.size, '끝')
  }
})
await test('[검토 4] 늦게 온 A 의 클릭은 B 에 닿지 않음: 이 방에서·메뉴 빼기. 차단·멈춤은 언제나', async () => {
  const [A, B] = [project(), project('Other', GUID.B)]
  for (const d of [A, B]) store.pickMenu('unity', d, { path: MENU, file: 'Assets/M.cs', hash: 'h' })
  const { id } = await newRoom(A)
  const old = await call('cc:extMenus', at(id))
  await update(id, { cwd: B })
  for (const use of ['off', 'read', 'project']) await assert.rejects(call('cc:extSetRoom', at(id, { use, target: A })), /바뀌어/)
  await assert.rejects(call('cc:extSetRoom', at(id, { use: 'project' })))
  assert.deepEqual([rowOf(id), store.getProject('unity', B).newRooms, store.getProject('unity', B).newRooms], [OFF, null, null])
  const no = await call('cc:extMenuPick', at(id, { path: MENU, on: false, list: old.list }))
  assert.deepEqual([no.ok, !!no.text, no.view.menus.map((m) => m.picked)], [false, true, [true]])
  assert.deepEqual([A, B].map((d) => store.pickedMenus('unity', d).length), [1, 1])
  assert.equal((await call('cc:extMenuPick', at(id, { path: MENU, on: false, list: no.view.list }))).ok, true)
  assert.deepEqual([A, B].map((d) => store.pickedMenus('unity', d).length), [1, 0])
  // 확인하는 사이에 옮겨도
  await update(id, { cwd: A })
  const late = call('cc:extSetRoom', at(id, { use: 'project', target: A }))
  await update(id, { cwd: B })
  await late
  assert.deepEqual([rowOf(id), store.getProject('unity', B).newRooms], [OFF, null])
  // target 을 모르는 채로도
  assert.equal((await block(id)).blocked, true)
  assert.equal((await pause(id)).paused, true)
  // 비교에 쓴 방은 화면에 프로젝트가 없음: 끄기는 됨
  await update(id, { cwd: A })
  await pause(id, false)
  await block(id, false)
  await setRoom(id, 'project')
  await compareSend({ ...checkCompare({ roomId: id, text: 'x', permission: 'read', targets: [{ engine: 'claude' }, { engine: 'codex' }] }) })
  assert.deepEqual([(await state(id)).target, (await setRoom(id, 'off')).on, store.getRow(id, 'unity').on], ['', false, false])
  // Unity 폴더가 아닌 방: 화면이 받은 빈 값 그대로
  const none = await newRoom(TMP)
  assert.equal((await call('cc:extSetRoom', at(none.id, { use: 'off', target: '' }))).on, false)
  assert.equal((await call('cc:extSetRoom', at(none.id, { use: 'project', target: '' }))).cannot.reason, 'no-project')
})
await test('[검토 5] 새 방은 원래 방이 지금 실제로 할 수 있는 것보다 많이 받지 않음 (같은 AI 도)', async () => {
  const dir = project()
  const base = await newRoom(dir)
  await setRoom(base.id, 'project')
  const access = async (id) => (await call('cc:updateRoom', { ...rooms.getRoom(id), permission: 'edit' }), (await state(id)).access)
  // 도는 실행: 읽기로 낮췄다 올림
  for (const [engine, to] of [['codex', 'claude'], ['codex', 'codex'], ['claude', 'claude']]) {
    const from = await newRoom(dir, engine, { permission: 'edit' })
    const r = await begin(from.id)
    await setAi(from.id, engine, 'read')
    await setAi(from.id, engine, 'ask')
    const next = (await handoff(from.id, to, engine === to)).room
    assert.deepEqual([rowOf(next.id), await access(next.id)], [{ on: true, blocked: false, level: 'read' }, 'read'], `${engine} ${to}`)
    await pause(from.id)
    await pause(from.id, false)
    const none = (await handoff(from.id, to, engine === to)).room
    assert.equal(rowOf(none.id).on, false)
    assert.equal(lines(none.id).filter((t) => /원래 방이 .*이어받지 않았어요/.test(t)).length, 1, lines(none.id).join())
    r.end()
    await until(() => !core.runs.size, '끝')
    // 실행이 끝나면 다시 설정대로
    assert.equal(rowOf((await handoff(from.id, to, engine === to)).room.id).level, engine === to ? 'project' : 'ask')
  }
  // 비교에 쓴 방
  const c = await newRoom(dir)
  await compareSend({ ...checkCompare({ roomId: c.id, text: 'x', permission: 'read', targets: [{ engine: 'claude' }, { engine: 'codex' }] }) })
  assert.equal((await state(c.id)).access, 'none')
  for (const to of [(await handoff(c.id, 'claude', true)).room, (await handoff(c.id, 'codex')).room, await newRoom(dir, 'claude', { copyFrom: c.id })]) assert.equal(rowOf(to.id).on, false)
  // 읽기만인 방을 복사하면서 권한을 올림
  const reader = await newRoom(dir, 'claude', { permission: 'read' })
  const copy = await newRoom(dir, 'claude', { copyFrom: reader.id, permission: 'ask' })
  assert.deepEqual([rowOf(copy.id).level, (await state(copy.id)).access], ['read', 'read'])
  // 권한이 같으면 설정 그대로 (나중에 방 권한을 올리면 원래 방과 똑같이 올라감)
  assert.equal(rowOf((await newRoom(dir, 'claude', { copyFrom: reader.id, permission: 'read' })).id).level, 'project')
})
await test('[검토 5] 빠른 질문으로 앱이 만든 방은 이어받지 않음', async () => {
  const dir = project()
  await setRoom((await newRoom(dir)).id, 'project')
  const q = await newRoom(dir, 'claude', { quick: true })
  assert.deepEqual([rowOf(q.id), lines(q.id)], [OFF, []])
  await assert.rejects(newRoom(dir, 'claude', { quick: 'yes' }))
  assert.equal(rowOf((await newRoom(dir, 'claude', { quick: false })).id).on, true)
  assert.match(readFileSync(join(root, 'src/renderer/QuickAsk/QuickAsk.tsx'), 'utf8'), /quick: true/)
})
await test('[검토 6] 대소문자만 다른 두 프로젝트: 권한·새 방·기록이 따로, 옮기면 폴더가 바뀐 것', async () => {
  const top = join(TMP, `cs${++nth}`)
  mkdirSync(top)
  if (process.platform === 'win32') execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', top, 'enable'], { stdio: 'ignore' })
  const [A, B] = ['Game', 'game'].map((x) => join(top, x))
  for (const d of [A, B]) {
    mkdirSync(join(d, 'ProjectSettings'), { recursive: true })
    setGuid(d, GUID.A) // 폴더째 복사한 프로젝트는 고유값도 같음
  }
  const [a, b] = [await newRoom(A), await newRoom(B)]
  await setRoom(a.id, 'project')
  await setAi(a.id, 'codex', 'read')
  assert.deepEqual([(await state(b.id)).project, rowOf((await newRoom(B)).id)], [{ name: 'game', ai: { claude: 'ask', codex: 'ask' }, rooms: { claude: 0, codex: 0 }, newRooms: { on: false, problem: '' }, autoNewRooms: null }, OFF])
  assert.equal(rowOf((await newRoom(A)).id).on, true)
  const r = await begin(a.id)
  await r.tool('editor_status')
  assert.deepEqual([(await call('cc:extCalls', at(a.id))).length, (await call('cc:extCalls', at(b.id))).length], [1, 0])
  r.end()
  await until(() => !core.runs.size, '끝')
  await assert.rejects(newRoom(B, 'claude', { copyFrom: a.id }), /같은 작업 폴더/)
  await update(a.id, { cwd: B })
  assert.deepEqual([rowOf(a.id), /작업 폴더가 바뀌어/.test(lines(a.id).at(-1))], [OFF, true])
})
await test('[검토 6] 1A 의 소문자 키가 든 방: 켜진 채 그대로, 프로젝트 설정·수·기록이 이 방에도', async () => {
  const dir = project()
  const old = await newRoom(dir)
  db.prepare("INSERT INTO ext_rooms (room_id, server_id, on_off, project) VALUES (?, 'unity', 1, ?)").run(old.id, key(dir))
  store.addCall({ roomId: old.id, runId: 'x', ai: 'Claude', serverId: 'unity', project: key(dir), tool: 'scene_save', kind: 'change', decision: 'allowed', outcome: 'ok', reason: '', ms: 1 })
  const other = await newRoom(dir)
  const r = await begin(old.id)
  assert.equal((await r.list()).length, ALL)
  await setAi(other.id, 'claude', 'read') // 다른 방의 창에서 낮춰도 도는 그 방에 바로
  assert.equal((await r.tool(...CREATE)).reason, 'read-only')
  const v = await state(old.id)
  assert.deepEqual([v.on, v.access, v.why, v.project.rooms.claude], [true, 'read', 'ai', 1])
  // 대소문자를 구분하는 디스크에서는 어느 폴더의 것인지 확실하지 않아 안 보임
  assert.equal((await call('cc:extCalls', at(other.id))).some((c) => c.what === '장면 저장하기'), existsSync(dir.toUpperCase()) && existsSync(dir.toLowerCase()))
})
await test('[검토 7] productGUID: PlayerSettings 안에 정확히 한 번일 때만', () => {
  const g = unityCore.productGuid
  const good = `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n${settings(GUID.A).replace('%YAML 1.1\n', '')}`
  assert.equal(g(good), GUID.A)
  assert.equal(g(`\uFEFF${good}`), GUID.A)
  const line = `  productGUID: ${GUID.A}\n`
  for (const [name, bad] of Object.entries({
    '바른 줄과 잘못된 줄': good + '  productGUID: xyz\n',
    '바른 줄과 빈 줄': good + '  productGUID:\n',
    '들여쓰기가 다른 두 번째': good + `    productGUID: ${GUID.B}\n`,
    'PlayerSettings 밖에만': `%YAML 1.1\n--- !u!129 &1\nPlayerSettings:\n  a: 1\nOther:\n${line}`,
    '다른 문서에': `%YAML 1.1\n--- !u!129 &1\nPlayerSettings:\n  a: 1\n--- !u!1 &2\n${line}`,
    '블록 없음': line,
    'PlayerSettings 두 번': good + 'PlayerSettings:\n  a: 1\n',
    '병합 충돌': good.replace(line, `<<<<<<< HEAD\n${line}=======\n>>>>>>> x\n`),
    '다른 칸의 충돌': good + '<<<<<<< HEAD\n'
  })) assert.equal(g(bad), '', name)
})

// ---------- 두 번째 검토에서 나온 것 ----------
/** 이름의 대소문자만 다른 두 프로젝트 */
const twins = () => {
  const top = join(TMP, `CS${++nth}`) // 대문자가 꼭 있어야 함: 무작위 임시 이름에 하나도 없으면(Linux) 소문자로 적힌 옛 기록이 'game' 의 것과 같아짐
  mkdirSync(top)
  if (process.platform === 'win32') execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', top, 'enable'], { stdio: 'ignore' })
  return ['Game', 'game'].map((x) => {
    mkdirSync(join(top, x, 'ProjectSettings'), { recursive: true })
    setGuid(join(top, x), GUID.A)
    return join(top, x)
  })
}
await test('[재검토 6] 옛 기록은 어느 프로젝트의 것인지 확실할 때만: 방을 옮겨도 따라가지 않음', async () => {
  const [A, B] = twins()
  const { id } = await newRoom(A)
  store.addCall({ roomId: id, runId: 'x', ai: 'Claude', serverId: 'unity', project: key(A), tool: 'scene_save', kind: 'change', decision: 'allowed', outcome: 'ok', reason: '', ms: 1 })
  store.addCall({ roomId: id, runId: 'x', ai: 'Claude', serverId: 'unity', project: A, tool: 'editor_status', kind: 'read', decision: 'auto', outcome: 'ok', reason: '', ms: 1 })
  const seen = async () => (await call('cc:extCalls', at(id))).map((c) => c.what)
  assert.deepEqual(await seen(), ['에디터 상태 보기'])
  await update(id, { cwd: B })
  assert.deepEqual(await seen(), [])
})
await test('[재검토 3] 같은 AI 계승: 새 방에도 걸리는 제한은 새 방을 영구히 낮추지 않음, 그 실행에만 남은 제한은 낮춤', async () => {
  const dir = project()
  const boss = await newRoom(dir)
  await setRoom(boss.id, 'project')
  const ON = { on: true, blocked: false, level: 'project' }
  const copy = (id) => newRoom(dir, 'claude', { copyFrom: id })
  const during = async (f) => {
    const { id } = await newRoom(dir)
    const r = await begin(id)
    await f(id)
    r.end()
    await until(() => !core.runs.size, '끝')
  }
  const same = (id) => handoff(id, 'claude', true).then((r) => r.room)
  for (const go of [copy, same]) {
    await during(async (id) => {
      await pause(id)
      const to = await go(id)
      assert.deepEqual([rowOf(to.id), (await state(to.id)).access], [ON, 'none'])
      await pause(id, false)
      assert.equal((await state(to.id)).access, 'ask')
      assert.equal(rowOf((await go(id)).id).on, false) // 멈춤은 풀렸는데 그 실행에는 남아 있음
    })
    for (const [level, access] of [['read', 'read'], ['none', 'none']]) await during(async (id) => {
      await setAi(id, 'claude', level)
      const to = await go(id)
      assert.deepEqual([rowOf(to.id), (await state(to.id)).access], [ON, access])
      await setAi(id, 'claude', 'ask')
      assert.equal((await state(to.id)).access, 'ask')
      assert.deepEqual(rowOf((await go(id)).id), level === 'read' ? { ...ON, level: 'read' } : OFF)
    })
    // 처음부터 그랬던 실행도
    await setAi(boss.id, 'claude', 'read')
    await during(async (id) => assert.deepEqual(rowOf((await go(id)).id), ON))
    await setAi(boss.id, 'claude', 'ask')
    // 원래 방만의 제한이 공통 제한 뒤에 숨어 다시 올라가지 않음
    await during(async (id) => {
      await setRoom(id, 'read')
      await setRoom(id, 'project')
      await pause(id)
      const to = await go(id)
      await pause(id, false)
      assert.deepEqual([rowOf(to.id).level, (await state(to.id)).access], ['read', 'read'])
    })
    await during(async (id) => {
      await setRoom(id, 'off')
      await setRoom(id, 'project')
      await pause(id)
      assert.equal(rowOf((await go(id)).id).on, false)
      await pause(id, false)
    })
    // 차단은 따라가므로 그것으로 충분
    await during(async (id) => {
      await block(id)
      const to = await go(id)
      assert.deepEqual(rowOf(to.id), { ...ON, blocked: true })
      await block(id, false)
      assert.equal(rowOf((await go(id)).id).on, false)
    })
  }
  // 다른 AI 로: 멈춤은 거기에도 걸리지만, AI별 권한은 그 AI 것이 아니라 상한으로 남음
  await during(async (id) => {
    await pause(id)
    const to = (await handoff(id, 'codex')).room
    assert.deepEqual(rowOf(to.id), { on: true, blocked: false, level: 'ask' })
    await pause(id, false)
    await setAi(id, 'claude', 'read')
    assert.equal(rowOf((await handoff(id, 'codex')).room.id).on, false)
  })
  await during(async (id) => {
    await setAi(id, 'claude', 'read')
    assert.equal(rowOf((await handoff(id, 'codex')).room.id).level, 'read')
    await setAi(id, 'claude', 'ask')
  })
})
await test('[재검토 4] 상태를 알아보는 사이 폴더가 바뀌면 새 폴더의 상태를 답함, 번호로 앞뒤를 앎', async () => {
  const [A, B] = [project(), project('Other', GUID.B)]
  const { id } = await newRoom(A)
  let go
  notReady = () => new Promise((ok) => (go = () => ok(null)))
  const late = state(id)
  notReady = async () => null
  await update(id, { cwd: B })
  await setRoom(id, 'project')
  const now = await state(id)
  go()
  const v = await late
  assert.deepEqual([v.target, v.cwd, v.on, v.project.name], [B, B, true, 'Other'])
  assert.ok(v.rev > now.rev)
  const [x, y] = await Promise.all([state(id), state(id)])
  assert.notEqual(x.rev, y.rev)
})
await test('[재검토 5] 지금 작업의 권한: 도구 없이 시작한 실행도, 실행 시작·계획 승인·끝에 알림', async () => {
  const dir = project()
  const { id } = await newRoom(dir)
  await setRoom(id, 'project')
  const last = async (ok, what) => (await until(() => (views.at(-1)?.roomId === id && ok(views.at(-1).view) ? views.at(-1) : null), what)).view
  for (const [down, up] of [[() => pause(id), () => pause(id, false)], [() => block(id), () => block(id, false)], [() => setAi(id, 'claude', 'none'), () => setAi(id, 'claude', 'ask')]]) {
    await down()
    const r = await begin(id)
    assert.equal(r.tools, null)
    await up()
    assert.deepEqual([(await state(id)).access, (await state(id)).runAccess], ['ask', 'none'])
    await sleep(20)
    views.length = 0
    r.end()
    await last((v) => v.runAccess === null, '끝 알림')
    await until(() => !core.runs.size, '끝')
  }
  // 준비하는 사이 올린 실행
  await setRoom(id, 'read')
  const r = await begin(id, async () => {
    await call('cc:extSetRoom', at(id, { use: 'project', target: dir }))
    assert.equal((await state(id)).runAccess, 'read')
  })
  await last((v) => v.runAccess === 'read', '시작 알림')
  // 계획을 승인하면
  r.run.extOf.unity.low = 'ask'
  r.run.planMode = true
  views.length = 0
  r.run.planMode = false
  ext.extPlanDone(r.run)
  await until(() => views.some((v) => v.roomId === id), '계획 알림')
  r.end()
  await until(() => !core.runs.size, '끝')
  // 안 쓰는 방의 실행은 조용함
  const quiet = await newRoom(TMP)
  await sleep(20)
  views.length = 0
  const q = await begin(quiet.id)
  q.end()
  await until(() => !core.runs.size, '끝')
  await sleep(20)
  assert.equal(views.filter((v) => v.roomId === quiet.id).length, 0)
})
await test('보기만의 이유가 둘이면 둘 다, 하나를 풀면 남은 것만', () => {
  const n = { on: true, blocked: false, paused: false, permission: 'read', planMode: false, level: 'read', ai: 'ask', engine: 'claude' }
  assert.match(gate.readWhys(n), /방 설정에서.* 그리고 .*'보기만'으로 두었어요/)
  assert.equal(gate.readWhys({ ...n, permission: 'ask' }), gate.readWhy('level'))
  assert.equal(gate.readWhys({ ...n, level: 'project' }), gate.readWhy('permission'))
  assert.equal(gate.readWhys({ ...n, planMode: true, ai: 'read' }).split(' 그리고 ').length, 4)
  assert.equal(gate.readWhys({ ...n, permission: 'edit', level: 'ask' }), gate.readWhy('lowered'))
})
await test('[재검토 5] 문구: 올린 권한은 "지금 하는 작업이 끝난 뒤 보내는 메시지부터"', () => {
  for (const f of ['config/external-tools.default.json', 'config/external-tools-text.default.json', 'src/main/extTools/gateCore.ts']) assert.ok(!/다음 메시지부터/.test(readFileSync(join(root, f), 'utf8')), f)
  assert.match(gate.readWhy('lowered'), /지금 하는 작업이 끝난 뒤 보내는 메시지부터/)
})
await test('[재검토 화면] 늦은 답·다른 폴더의 답은 그리지 않음, Codex 직접 명령 안내는 해당할 때만', async () => {
  const { blenderStep, bothLights, codexDirectNote, connectedMark, extWord, latest, levelsUpTo, newerView, roomUse, roomUses, testMark, testOver } = await import('../src/renderer/ClaudeCode/extShown.ts')
  const v = (rev, cwd = 'A') => ({ serverId: 'unity', rev, cwd })
  const room = { id: 'r', cwd: 'A' }
  for (const [name, had, from, view, ok] of [
    ['처음', null, 'r', v(1), true],
    ['새 것', v(3), 'r', v(4), true],
    ['늦은 것', v(3), 'r', v(2), false],
    ['다른 방', null, 'x', v(9), false],
    ['이전 폴더', null, 'r', v(9, 'B'), false],
    ['폴더를 옮긴 뒤의 첫 답', v(3, 'B'), 'r', v(4), true]
  ]) assert.equal(newerView('unity', room, had, from, view), ok, name)
  // 프로그램끼리 섞이지 않음: Blender 의 더 새 답도 Unity 자리에는 그리지 않음
  assert.deepEqual([newerView('unity', room, v(1), 'r', { ...v(9), serverId: 'blender' }), newerView('blender', room, v(1), 'r', { ...v(9), serverId: 'blender' }), newerView('blender', room, null, 'r', v(9))], [false, true, false])
  // 칩 뒷말과 불빛
  const w = (more) => ({ on: true, blocked: false, access: 'read', why: '', files: null, ...more })
  for (const [x, word] of [
    [null, ''], [w({ on: false }), ''], [w({ on: false, blocked: true, access: 'none', why: 'blocked' }), 'blocked'], [w({}), 'read'], [w({ access: 'ask' }), 'ask'], [w({ access: 'auto' }), 'auto'],
    [w({ access: 'none', why: 'paused' }), 'paused'], [w({ access: 'none', why: 'ai' }), 'ai'], [w({ access: 'none', why: 'engine' }), 'cannot'],
    [w({ files: { picked: '' } }), 'waiting'], [w({ files: { picked: 'x' } }), 'read'], [w({ access: 'none', why: 'blocked', files: { picked: '' } }), 'blocked']
  ]) assert.equal(extWord(x), word, JSON.stringify(x))
  assert.deepEqual([bothLights('on', 'on'), bothLights('on', ''), bothLights('on', 'warn'), bothLights('bad', 'warn'), bothLights('', '')], ['on', '', 'warn', 'bad', ''])
  // 가장 최근에 물은 것의 답만: 앞의 답이 늦게 와도, 닫은 뒤에 와도 버림
  const asked = latest()
  const [a, b] = [asked.next(), asked.next()]
  assert.deepEqual([a(), b(), latest().next()(), a()], [false, true, true, false])
  asked.drop()
  assert.equal(b(), false)
  // 연결 테스트의 성공 글: Blender 가 끊기거나 파일·방 설정이 달라지면 지움. 실패 글은 남음
  const s = (more) => ({ target: 'C:/g', files: { picked: 'x' }, on: true, blocked: false, paused: false, cannot: null, link: 'off', ...more })
  for (const [x, over] of [
    [s(), false], [s({ files: { picked: '' } }), true], [s({ files: { picked: 'y' } }), true], [s({ blocked: true }), true], [s({ paused: true }), true], [s({ on: false }), true], [s({ cannot: { reason: 'not-ready' } }), true], [null, true],
    [s({ link: 'connected' }), false], [s({ link: 'connecting' }), false], [s({ link: 'failed' }), true], [s({ link: 'reconnecting' }), true]
  ]) assert.deepEqual([testOver(true, testMark(s()), x), testOver(false, testMark(s()), x)], [over, false], JSON.stringify(x))
  const linked = (...c) => connectedMark({ connected: c.map(([id, name, text = '']) => ({ id, name, text })) })
  assert.equal(linked(['1', 'a']), linked(['1', 'a']))
  assert.equal(new Set([linked(['1', 'a']), linked(['1', 'b']), linked(['2', 'a']), linked(['1', 'a', '새로 맞추기']), linked(), linked(['1', 'a'], ['2', 'b'])]).size, 6)
  // 못 하는 권한은 고를 수 없게
  assert.deepEqual([levelsUpTo('read'), levelsUpTo('auto')], [['none', 'read'], ['none', 'read', 'ask', 'auto']])
  // Blender 연결 준비: 다음에 할 일 하나
  const [good, old] = [{ text: '' }, { text: '새로 맞추기' }]
  for (const [state, connected, step] of [
    ['none', [], 'get'], ['old', [], 'get'], ['addon', [], 'install'], ['addonOld', [], 'update'], ['closed', [], 'connect'], ['ready', [], 'connect'], ['ready', [good], 'done'], ['ready', [old], 'update'], ['addon', [good], 'done'], ['addonOld', [old, good], 'done'], ['none', [good], 'done']
  ]) assert.equal(blenderStep({ state, connected }), step, JSON.stringify([state, connected]))
  const e = (codex, more = {}) => ({ project: { ai: { claude: 'ask', codex } }, blocked: false, paused: false, ...more })
  for (const [engine, x, ok] of [
    ['codex', null, false], ['codex', e('ask'), false], ['codex', e('auto'), false], ['claude', e('auto'), false], ['codex', e('auto', { paused: true }), true], ['codex', e('none'), true], ['codex', e('read'), true], ['codex', e('ask', { paused: true }), true], ['codex', e('ask', { blocked: true }), true], ['codex', e('none', { paused: true, blocked: true }), true],
    ['claude', e('ask', { paused: true, blocked: true }), false], ['claude', e('none'), true], ['codex', { ...e('ask', { paused: true }), project: null }, false]
  ]) assert.equal(codexDirectNote(engine, x), ok, JSON.stringify([engine, x]))
  // "이 방에서": 매번 승인은 그 방 AI 가 일부 자동 허용일 때만
  const r = (claude, level, on = true) => ({ project: { ai: { claude, codex: 'ask' } }, on, level })
  assert.deepEqual([roomUses('claude', r('auto', 'project')), roomUses('claude', r('ask', 'ask')), roomUses('codex', r('auto', 'ask')), roomUses('claude', null)], [['off', 'read', 'ask', 'project'], ...Array(3).fill(['off', 'read', 'project'])])
  for (const [engine, x, use] of [
    ['claude', null, ''], ['claude', r('auto', 'ask', false), 'off'], ['claude', r('auto', 'ask'), 'ask'], ['claude', r('ask', 'ask'), 'project'], ['claude', r('read', 'ask'), 'project'],
    ['codex', r('auto', 'ask'), 'project'], ['claude', r('auto', 'project'), 'project'], ['claude', r('auto', 'read'), 'read'], ['claude', r('auto', 'unknown'), ''], ['claude', { ...r('auto', 'ask'), project: null }, 'project']
  ]) assert.equal(roomUse(engine, x), use, JSON.stringify([engine, x]))
  // 화면에서 그 문구는 한 곳에만
  const screen = (f) => readFileSync(join(root, 'src/renderer/ClaudeCode', f), 'utf8')
  assert.deepEqual(['extParts.tsx', 'Unity.tsx', 'Blender.tsx'].map((f) => screen(f).split('codexDirect}').length), [2, 1, 1])
  // 연결 번호는 화면의 상태·콘솔에 남기지 않음, 보내기 전에 칸을 비움
  assert.ok(!/console\.|setCode|useState\([^)]*code/i.test(screen('Blender.tsx')))
  assert.ok(screen('Blender.tsx').indexOf("el.value = ''") < screen('Blender.tsx').indexOf('onCode(code)'))
})

// ---------- 약속 ----------
await test('IPC: 방·프로젝트·값을 main 이 다시 검사, 그 사이 폴더가 바뀐 클릭은 다른 프로젝트에 닿지 않음', async () => {
  const [A, B] = [project(), project()]
  const a = await newRoom(A)
  await setRoom(a.id, 'project')
  const ok = at(a.id, { target: A })
  for (const [c, req] of [
    ['cc:extSetRoom', at(a.id, { use: 'ask' })], ['cc:extSetRoom', at(a.id, { use: true })], ['cc:extSetRoom', at(a.id)], ['cc:extSetRoom', { roomId: a.id, serverId: 'godot', use: 'off' }], ['cc:extSetRoom', at('nope', { use: 'off' })], ['cc:extSetRoom', undefined],
    ['cc:extSetAi', { ...ok, ai: 'antigravity', level: 'read' }], ['cc:extSetAi', { ...ok, ai: 'constructor', level: 'read' }], ['cc:extSetAi', { ...ok, ai: 'claude', level: 'edit' }], ['cc:extSetAi', { ...ok, ai: 'claude' }], ['cc:extSetAi', { ...ok, ai: ['claude'], level: ['read'] }],
    ['cc:extSetAi', { ...ok, target: B, ai: 'claude', level: 'none' }], ['cc:extSetAi', at(a.id, { ai: 'claude', level: 'none' })], ['cc:extSetAi', { ...ok, target: 'x'.repeat(2000), ai: 'claude', level: 'none' }],
    ['cc:extSetNewRooms', { ...ok, on: 1 }], ['cc:extSetNewRooms', { ...ok, target: '', on: false }], ['cc:extSetPaused', at(a.id, { paused: 'yes' })], ['cc:extCalls', at('x')]
  ]) await assert.rejects(call(c, req), JSON.stringify([c, req]))
  assert.deepEqual([(await state(a.id)).access, store.isPaused('unity'), store.getProject('unity', B).ai.claude], ['ask', false, 'ask'])
  const shown = (await state(a.id)).target
  await call('cc:updateRoom', { ...rooms.getRoom(a.id), cwd: B })
  await assert.rejects(call('cc:extSetAi', at(a.id, { target: shown, ai: 'claude', level: 'none' })), /바뀌어/)
  assert.deepEqual([store.getProject('unity', A).ai.claude, store.getProject('unity', B).ai.claude], ['ask', 'ask'])
  // 새 앱이 저장한 모르는 값: 접근 불가, 화면에는 '알 수 없음'
  await setRoom(a.id, 'project')
  store.setLevel(a.id, 'unity', 'auto')
  let v = await state(a.id)
  assert.deepEqual([v.level, v.access, v.why], ['unknown', 'none', 'level'])
  await setRoom(a.id, 'project')
  store.setAi('unity', B, 'claude', 'all')
  v = await state(a.id)
  assert.deepEqual([v.project.ai.claude, v.access, v.why], ['none', 'none', 'ai'])
})
await test('cc:extChanged: 프로젝트 설정·멈춤·새 방·지운 방이 영향받는 방 모두에게', async () => {
  const [A, B] = [project(), project()]
  const [a1, a2, b1] = [await newRoom(A), await newRoom(A, 'codex'), await newRoom(B)]
  await newRoom(TMP)
  await newRoom(A, 'antigravity')
  const told = async (f, ids) => {
    await sleep(20)
    views.length = 0
    await f()
    await until(() => ids.every((id) => views.some((v) => v.roomId === id)), '알림')
    await sleep(20)
    assert.deepEqual([...new Set(views.map((v) => v.roomId))].sort(), [...ids].sort())
    const last = (id) => views.findLast((v) => v.roomId === id).view
    for (const id of ids) assert.deepEqual({ ...last(id), rev: 0 }, { ...(await state(id)), rev: 0 })
    return last
  }
  const count = (await told(() => setRoom(a1.id, 'project'), [a1.id, a2.id]))(a2.id).project
  assert.deepEqual([count.rooms, count.newRooms.on], [{ claude: 1, codex: 0 }, true])
  assert.equal((await told(() => setAi(a1.id, 'codex', 'none'), [a1.id, a2.id]))(a2.id).project.ai.codex, 'none')
  await told(() => call('cc:extSetNewRooms', at(a1.id, { target: A, on: false })), [a1.id, a2.id])
  assert.equal((await told(() => pause(a1.id), [a1.id, a2.id, b1.id]))(b1.id).paused, true)
  await told(() => pause(a1.id, false), [a1.id, a2.id, b1.id])
  assert.deepEqual((await told(() => call('cc:deleteRoom', { id: a1.id }), [a2.id]))(a2.id).project.rooms, { claude: 0, codex: 0 })
})
await test('휴지통으로 옮긴 방: 아직 멈추는 중이어도 cc:messages 는 진행 중 답변·로그까지 빈 응답', async () => {
  const { id } = await newRoom(TMP)
  const run = core.newRun(id, 'claude', 'ask')
  core.runs.set(id, run)
  rooms.addMessage(id, 'user', '말')
  core.logAdd(run, 'start', { status: 'running' })
  run.live = '쓰던 답'
  const before = await call('cc:messages', { roomId: id })
  assert.deepEqual([before.messages.length, before.running, before.live, before.log.length], [1, true, '쓰던 답', 1])
  await call('cc:deleteRoom', { id })
  assert.equal(run.stopping, true)
  const s = await call('cc:messages', { roomId: id })
  assert.deepEqual([s.messages, s.pending, s.running, s.live, s.log, s.board, s.queue, s.runId], [[], [], false, '', [], null, [], undefined])
  core.runs.delete(id)
})
// ---------- 2B-1 일부 자동 허용 ----------
const setAutoNew = async (id, on) => call('cc:extSetAutoNewRooms', at(id, { target: (await state(id)).target, on }))
/** 자동인 방: AI 권한 auto + 방 권한 수정 허용 */
const autoRoom = async (dir, engine = 'claude') => {
  const { id } = await newRoom(dir, engine, { permission: 'edit' })
  await setRoom(id, 'project')
  await setAi(id, engine, 'auto')
  return id
}
const over = async (r) => (r.end(), until(() => !core.runs.size, '끝'))
await test('[자동] 권한 한 줄과 이유: 방이 수정 허용일 때만, 이 방에서 매번 승인·보기만이 이김', async () => {
  const dir = project()
  for (const engine of ['claude', 'codex']) {
    const id = await autoRoom(dir, engine)
    const see = async () => {
      const v = await state(id)
      return [v.access, v.why, v.accessText]
    }
    const auto = await see()
    assert.deepEqual(auto.slice(0, 2), ['auto', ''])
    assert.match(auto[2], /^지금 권한: 일부 자동 허용\. 기본 물체 만들기·옮기기는 바로/)
    if (engine === 'claude') {
      await update(id, { permission: 'ask' })
      const [a, why, text] = await see()
      assert.deepEqual([a, why], ['ask', 'permission'])
      assert.equal(text, "지금 권한: 매번 승인. 방 권한이 '수정 허용'이 아니라서 자동 허용은 쓰지 않아요.")
      await setRoom(id, 'ask')
      assert.match((await see())[2], /자동 허용은 쓰지 않아요\. 이 방은 '매번 승인'/)
      await update(id, { permission: 'edit' })
    } else await setRoom(id, 'ask')
    assert.deepEqual((await see()).slice(0, 2), ['ask', 'level'])
    assert.equal((await state(id)).level, 'ask')
    await setRoom(id, 'read')
    assert.deepEqual((await see()).slice(0, 2), ['read', 'level'])
    await setRoom(id, 'project')
    assert.deepEqual(await see(), auto)
    // AI 값이 매번 승인이면 이유를 붙이지 않음 (전과 같음)
    await setAi(id, engine, 'ask')
    assert.deepEqual((await see()).slice(0, 2), ['ask', ''])
    // 메뉴 고르기·연결 테스트도 바꿀 수 있는 방
    await setAi(id, engine, 'auto')
    assert.equal((await call('cc:extMenus', at(id))).status, 'unread') // Assets 가 없는 프로젝트일 뿐, '읽기 전용'이 아님
    assert.equal((await call('cc:extTest', at(id))).tools, ALL)
  }
})
await test('[자동] 만들기는 카드 없이, 나머지는 카드. 끝나면 한 줄, 기록에 묻지 않음', async () => {
  const dir = project()
  for (const engine of ['claude', 'codex']) {
    const id = await autoRoom(dir, engine)
    const r = await begin(id)
    assert.equal((await r.list()).length, ALL)
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => r.tool('gameobject_create', { name: `상자${i}`, primitive: 'cube' })))
    assert.deepEqual(all.map((x) => x.t), Array(5).fill('result'))
    assert.equal(r.run.pending.size, 0)
    // 부모를 정하면·다른 도구는 카드
    for (const c of [['gameobject_create', { name: 'x', parent: '/A' }], ['gameobject_set_transform', { target: '/A', position: [1, 2, 3] }], ['gameobject_delete', { target: '/A' }]]) {
      const p = r.tool(...c)
      runner.answerPermission(id, await r.card(), 'deny', true)
      assert.equal((await p).reason, 'denied')
    }
    assert.equal(lines(id).filter((t) => /승인 없이/.test(t)).length, 0) // 끝나기 전에는 없음
    await over(r)
    assert.deepEqual(lines(id).filter((t) => /승인 없이/.test(t)), ['승인 없이 만들기 5개를 했어요.'])
    const list = await call('cc:extCalls', at(id))
    assert.deepEqual(list.slice(0, 8).map((c) => [c.auto, c.result]), [...Array(3).fill([false, 'refused']), ...Array(5).fill([true, 'ok'])])
    // 자동으로 아무것도 안 했으면 줄이 없음
    await over(await begin(id))
    assert.equal(lines(id).filter((t) => /승인 없이/.test(t)).length, 1)
    link.changed.length = 0
    await tidy()
  }
})
await test('[자동] 도는 중 낮추면 바로 카드·거절, 다시 올려도 그 실행은 끝까지 매번 승인. 올린 것은 다음 메시지부터', async () => {
  const dir = project()
  const cases = {
    'AI 를 매번 승인으로': [(id) => setAi(id, 'claude', 'ask'), (id) => setAi(id, 'claude', 'auto'), 'ask'],
    '이 방을 매번 승인으로': [(id) => setRoom(id, 'ask'), (id) => setRoom(id, 'project'), 'ask'],
    '방 권한을 매번 묻기로': [(id) => update(id, { permission: 'ask' }), (id) => update(id, { permission: 'edit' }), 'ask'],
    'AI 읽기 전용': [(id) => setAi(id, 'claude', 'read'), (id) => setAi(id, 'claude', 'auto'), 'read'],
    '모든 방 멈춤': [(id) => pause(id), (id) => pause(id, false), 'none'],
    '이 방 차단': [(id) => call('cc:extSetBlocked', at(id, { blocked: true })), (id) => call('cc:extSetBlocked', at(id, { blocked: false })), 'none']
  }
  for (const [name, [down, up, low]] of Object.entries(cases)) {
    const id = await autoRoom(dir)
    const r = await begin(id)
    assert.equal((await r.tool(...CREATE)).t, 'result', name)
    // 상태를 읽는 사이에 낮춤: 이미 허락된 자동 요청도 보내지 않음
    const n = link.changed.length
    let go
    link.look = () => new Promise((ok) => (go = () => ok(LOOK)))
    const p = r.tool(...CREATE)
    await until(() => go, '읽는 중')
    await down(id)
    link.look = async () => LOOK
    go()
    assert.equal((await p).t, 'refused', name)
    assert.equal(link.changed.length, n, name)
    for (const back of [false, true]) {
      if (back) await up(id)
      const v = await state(id)
      assert.deepEqual([v.access, v.runAccess], back ? ['auto', low] : [low, null], name)
      const q = r.tool(...CREATE)
      if (low === 'ask') {
        r.allow(await r.card())
        assert.equal((await q).t, 'result', name)
      } else assert.equal((await q).t, 'refused', name)
    }
    await over(r)
    const next = await begin(id)
    assert.equal((await next.tool(...CREATE)).t, 'result')
    assert.equal(next.run.pending.size, 0, name)
    // 올린 것은 다음 메시지부터: 승인으로 시작한 실행
    await setAi(id, 'claude', 'ask')
    await over(next)
    const later = await begin(id)
    await setAi(id, 'claude', 'auto')
    assert.deepEqual([(await state(id)).access, (await state(id)).runAccess], ['auto', 'ask'])
    const q = later.tool(...CREATE)
    r.allow(await later.card())
    assert.equal((await q).t, 'result')
    await over(later)
  }
})
await test('[자동] 작업에 끼어든 메시지는 30번을 되돌리지 않음, 카드에 묻는 이유. 다음 메시지는 새로 셈', async () => {
  const id = await autoRoom(project())
  const r = await begin(id)
  for (let i = 0; i < 30; i++) assert.equal((await r.tool(...CREATE)).t, 'result')
  assert.equal(runner.steerRun(id, '계속해').ok, true)
  assert.equal(core.runs.get(id), r.run)
  const p = r.tool(...CREATE)
  const rid = await r.card()
  assert.match(r.run.pending.get(rid).request.ext.why, /30번을 다 써서/)
  r.allow(rid)
  assert.equal((await p).t, 'result')
  await over(r)
  assert.equal(lines(id).filter((t) => t === '승인 없이 만들기 30개를 했어요.').length, 1)
  const next = await begin(id)
  assert.equal((await next.tool(...CREATE)).t, 'result')
  assert.equal(next.run.pending.size, 0)
})
await test('[자동] 새 방: 넘기기를 끄면 매번 승인, 켜면 자동. 이어 온 방은 원래 방이 상한, 방에 auto 를 적지 않음', async () => {
  const dir = project()
  const edit = { permission: 'edit' }
  const base = await autoRoom(dir)
  await setAi(base, 'codex', 'auto')
  const to = async (from, engine) => {
    const { id } = (await handoff(from, engine, engine === rooms.getRoom(from).engine)).room
    await update(id, edit)
    return [rowOf(id).level, (await state(id)).access]
  }
  assert.equal((await state(base)).project.autoNewRooms, false)
  const fresh = await newRoom(dir, 'claude', edit)
  assert.deepEqual([rowOf(fresh.id), (await state(fresh.id)).access], [{ on: true, blocked: false, level: 'ask' }, 'ask'])
  assert.match(lines(fresh.id)[0], /지금 권한: 매번 승인\. 이 방은 '매번 승인'.* Unity 창에서 바꿀 수 있어요\.$/)
  for (const e of ['claude', 'codex']) assert.deepEqual(await to(base, e), ['ask', 'ask'], e)
  assert.equal((await setAutoNew(base, true)).project.autoNewRooms, true)
  assert.deepEqual(await to(base, 'claude'), ['project', 'auto'])
  assert.deepEqual(await to(base, 'codex'), ['project', 'auto'])
  const second = await newRoom(dir, 'claude', edit)
  assert.deepEqual([rowOf(second.id).level, (await state(second.id)).access], ['project', 'auto'])
  // 원래 방의 실제 권한이 상한
  for (const [set, level] of [[(id) => update(id, { permission: 'ask' }), 'ask'], [(id) => setRoom(id, 'ask'), 'ask'], [(id) => setRoom(id, 'read'), 'read'], [(id) => update(id, { permission: 'read' }), 'read']]) {
    const from = await newRoom(dir, 'claude', edit)
    await set(from.id)
    assert.equal((await to(from.id, 'codex'))[0], level)
    const same = await newRoom(dir, 'claude', { ...edit, copyFrom: from.id })
    assert.deepEqual([rowOf(same.id).level, (await state(same.id)).access], [level, level])
  }
  // 도는 실행에서 낮췄다 올린 방을 이으면 그 실행의 값까지
  const run = await begin(second.id)
  await setAi(base, 'claude', 'ask')
  await setAi(base, 'claude', 'auto')
  assert.equal((await to(second.id, 'claude'))[0], 'ask')
  await over(run)
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM ext_rooms WHERE level = 'auto'").get().n === 0)
})
await test('[자동] 넘기기는 조용히 되살아나지 않음: 새 방 끄기·자동 AI 가 없어짐·다른 프로젝트, 옛 앱이 바꿔도', async () => {
  const dir = project()
  const id = await autoRoom(dir)
  const saved = () => db.prepare('SELECT auto_new_rooms AS n FROM ext_projects WHERE project = ?').get(dir).n
  const newRooms = (on) => call('cc:extSetNewRooms', at(id, { target: dir, on }))
  const cases = [
    [() => newRooms(false), () => newRooms(true)],
    [() => setAi(id, 'claude', 'ask'), () => setAi(id, 'claude', 'auto')],
    // 옛 앱(0.9.19)이 하던 저장 그대로
    [() => db.prepare("INSERT INTO ext_projects (server_id, project, ai_claude) VALUES ('unity', ?, 'ask') ON CONFLICT (server_id, project) DO UPDATE SET ai_claude = excluded.ai_claude").run(dir), () => setAi(id, 'claude', 'auto')],
    [() => db.prepare("INSERT INTO ext_projects (server_id, project, guid, new_rooms) VALUES ('unity', ?, '', 0) ON CONFLICT (server_id, project) DO UPDATE SET new_rooms = excluded.new_rooms").run(dir), () => newRooms(true)],
    [() => (setGuid(dir, GUID.B), newRooms(true)), () => (setGuid(dir, GUID.A), newRooms(true))]
  ]
  for (const [off, back] of cases) {
    await setAutoNew(id, true)
    assert.equal(saved(), 1)
    await off()
    assert.equal(saved(), 0)
    await back()
    assert.deepEqual([saved(), (await state(id)).project.autoNewRooms], [0, false])
  }
  // 남은 AI 가 자동이면 그대로
  await setAi(id, 'codex', 'auto')
  await setAutoNew(id, true)
  await setAi(id, 'claude', 'read')
  assert.deepEqual([saved(), (await state(id)).project.autoNewRooms], [1, true])
  // 켤 수 없는 때
  await setAi(id, 'codex', 'ask')
  assert.equal((await state(id)).project.autoNewRooms, null)
  await assert.rejects(setAutoNew(id, true), /'일부 자동 허용'인 AI/)
  await setAi(id, 'codex', 'auto')
  await newRooms(false)
  assert.equal((await state(id)).project.autoNewRooms, null)
  await assert.rejects(setAutoNew(id, true), /'새 방에도 켜기'/)
  await setAutoNew(id, false)
  await newRooms(true)
  for (const bad of [{ on: 1, target: dir }, { on: true, target: 'C:/x' }, { on: true }]) await assert.rejects(call('cc:extSetAutoNewRooms', at(id, bad)))
  assert.equal(saved(), 0)
})
await test('최근 기록: 이 프로젝트의 최근 20줄, 한국어 이름과 이유, 보낸 값 없음', async () => {
  const [A, B] = [project(), project()]
  const [a, b, c] = [await newRoom(A, 'claude', { name: '가' }), await newRoom(A, 'codex', { name: '나' }), await newRoom(B)]
  await setRoom(a.id, 'project')
  const r = await begin(a.id)
  await r.tool('editor_status')
  const p = r.tool('gameobject_create', { name: '비밀-7319', primitive: 'cube' })
  runner.answerPermission(a.id, await r.card(), 'deny', true)
  await p
  const add = (roomId, dir, over) => store.addCall({ roomId, runId: 'x', ai: 'Codex', serverId: 'unity', project: dir, tool: 'scene_save', kind: 'change', decision: 'allowed', outcome: 'ok', reason: '', ms: 1, ...over })
  add(c.id, B, {})
  let list = await call('cc:extCalls', at(b.id))
  assert.deepEqual(list.map((x) => [x.room, x.here, x.ai, x.what, x.change, x.auto, x.result, x.reason]), [['가', false, 'Claude', '기본 물체 만들기', true, false, 'refused', '사용자가 거절함'], ['가', false, 'Claude', '에디터 상태 보기', false, false, 'ok', '']])
  // 이미 멈춘 게임·보내지 못한 것은 '묻지 않음'이 아님
  for (const [over, auto] of [[{ tool: 'editor_playmode_stop' }, false], [{ tool: 'gameobject_create', outcome: '', reason: 'not-connected' }, false], [{ tool: 'gameobject_set_transform', outcome: 'unsure' }, true], [{ tool: 'gameobject_create' }, true]]) {
    add(b.id, A, { decision: 'auto', ...over })
    assert.equal((await call('cc:extCalls', at(b.id)))[0].auto, auto)
  }
  assert.ok(!JSON.stringify(list).includes('7319'))
  add(b.id, A, { outcome: 'called', tool: 'menu_run' })
  add(b.id, A, { outcome: 'unsure' })
  add(b.id, A, { outcome: 'fail' })
  add(b.id, A, { outcome: '', tool: '?', reason: 'unknown-tool' })
  add(b.id, A, { outcome: '', reason: '새 이유' })
  list = await call('cc:extCalls', at(b.id))
  assert.deepEqual(list.slice(0, 5).map((x) => [x.here, x.what, x.result, !!x.reason]), [[true, '장면 저장하기', 'refused', false], [true, '알 수 없는 도구', 'refused', true], [true, '장면 저장하기', 'fail', true], [true, '장면 저장하기', 'unsure', true], [true, '프로젝트에서 찾은 메뉴 실행', 'unsure', true]])
  for (let i = 0; i < 30; i++) add(a.id, A, {})
  assert.equal((await call('cc:extCalls', at(a.id))).length, 20)
  assert.equal((await call('cc:extCalls', at(c.id))).length, 1)
  // 모든 거절 이유에 짧은 한국어가 있음
  const src = readFileSync(join(root, 'src/main/extTools/gateCore.ts'), 'utf8')
  const all = [...src.slice(src.indexOf('export type ExtRefuse'), src.indexOf('const TEXT')).matchAll(/\| '([a-z-]+)'/g)].map((m) => m[1])
  const words = JSON.parse(readFileSync(join(root, 'config', 'external-tools.default.json'), 'utf8')).calls.reasons
  assert.ok(all.length > 20)
  assert.deepEqual([...all].sort(), Object.keys(words).sort())
})
await test('멈춘 동안: 테스트도 하지 않음, 꺼진 방의 메뉴는 새로 못 고르고 빼기만', async () => {
  const dir = project()
  mkdirSync(join(dir, 'Assets'))
  writeFileSync(join(dir, 'Assets', 'M.cs'), `class M {\n[MenuItem("${MENU}")] static void F() {}\n}`)
  const { id } = await newRoom(dir)
  let m = await call('cc:extMenus', at(id))
  assert.deepEqual([m.status, m.menus.length, /쓰지 않아요/.test(m.text)], ['read-only', 1, true])
  store.pickMenu('unity', dir, { path: MENU, file: 'Assets/M.cs', hash: 'h' })
  await pause(id)
  link.asked = 0
  m = await call('cc:extMenus', at(id))
  assert.deepEqual([m.status, /멈춰/.test(m.text), link.asked], ['blocked', true, 0])
  const t = await call('cc:extTest', at(id))
  assert.deepEqual([t.ok, /테스트하지 않았어요/.test(t.text) && !/멈춰/.test(t.text), link.asked], [false, true, 0])
  assert.equal((await call('cc:extMenuPick', at(id, { path: MENU, on: false, list: m.list }))).ok, true)
  await pause(id, false)
  assert.equal((await call('cc:extTest', at(id))).ok, true)
  // 테스트가 도는 중에 멈추면 그 테스트도 멈춤
  let go
  link.look = () => new Promise((ok) => (go = () => ok(LOOK)))
  const late = call('cc:extTest', at(id))
  await until(() => go, '테스트')
  await pause(id)
  go()
  link.look = async () => LOOK
  assert.equal((await late).ok, false)
})

await test('도우미가 고치는 동안: 창의 한 줄·거절 글·최근 기록, 끝나면 사라짐. 겹치지 않는 프로젝트는 그대로', async () => {
  const guard = pure.helperGuard.helperGuard
  const [dir, far] = [project(), project()]
  const [a, b, c] = [(await newRoom(dir)).id, (await newRoom(far)).id, (await newRoom(dir)).id]
  for (const id of [a, b]) await setRoom(id, 'project')
  assert.equal((await state(a)).helperBusy, '')
  guard.bindRooms({ look: () => ({ ok: true, folder: dirname(dir), limitMs: 60_000 }), writer: () => false, real: (p) => realpathSync.native(p) })
  assert.equal(await guard.start(), true)
  const r = await begin(a)
  views.length = 0
  const sock = connect(guard.path)
  sock.on('error', noop)
  const said = new Promise((ok) => sock.once('data', (d) => ok(String(d))))
  sock.write(`${JSON.stringify({ t: 'ask', room: a, run: r.run.runId, helper: 'codex', by: process.pid })}\n`)
  assert.equal(await said, '{"t":"ok"}\n')
  assert.equal((await state(a)).helperBusy, '도우미가 코드를 고치는 중이라 끝날 때까지 바꿀 수 없어요.')
  assert.equal((await state(b)).helperBusy, '')
  await until(() => views.some((v) => v.roomId === a && v.view.helperBusy), '화면에 알림')
  const no = await r.tool(...CREATE)
  assert.deepEqual([no.t, no.reason], ['refused', 'helper'])
  assert.match(no.text, /도우미가 코드를 고치는 중이라 바꾸지 않았어요\. 끝난 뒤 다시 해 주세요\./)
  assert.equal((await call('cc:extCalls', at(a)))[0].reason, '도우미가 코드를 고치는 중')
  assert.equal(r.run.pending.size, 0)
  views.length = 0
  const stop = new Promise((ok) => sock.once('data', (d) => ok(String(d))))
  // Unity 를 끈 방의 창에도 (열어 둔 창에 '막힘'이 남지 않게)
  await setRoom(c, 'off')
  assert.ok((await state(c)).helperBusy)
  await sleep(20)
  views.length = 0
  r.end() // 실행이 끝나면 멈추라고 하고, 도우미가 끝났다고 해야 풀림
  assert.equal(await stop, '{"t":"stop"}\n')
  assert.ok((await state(a)).helperBusy)
  sock.write('{"t":"free"}\n')
  await until(() => sock.destroyed, '끊김')
  assert.equal((await state(a)).helperBusy, '')
  for (const id of [a, c]) await until(() => views.findLast((v) => v.roomId === id)?.view.helperBusy === '', `화면에 알림 ${id === c ? '꺼 둔 방' : ''}`)
})

// ---------- 지금의 Unity 동작 고정 (Blender 준비 3A-1: 실행 하나에 프로그램을 여럿 실어도 그대로여야 하는 것) ----------
const WORDS = JSON.parse(readFileSync(join(root, 'config', 'external-tools.default.json'), 'utf8'))
const rowsOf = (id) => db.prepare('SELECT room_id, run_id, ai, server_id, project, tool, kind, decision, outcome, reason FROM ext_calls WHERE room_id = ? ORDER BY id').all(id).map((r) => ({ ...r }))
const TOOL = (t) => `mcp__aihub-tools__${t}`
const names = (change) => unityCore.UNITY_TOOLS.filter((t) => change || t.kind === 'read').map((t) => t.name)
/** 이 표로 붙어 보면: 'ready' | 'closed' */
const knock = (env) =>
  new Promise((ok) => {
    const s = connect(env.AIHUB_EXT_PIPE, () => s.write(`${JSON.stringify({ t: 'hello', ticket: env.AIHUB_EXT_TOKEN })}\n`))
    s.on('error', noop)
    s.on('close', () => ok('closed'))
    s.once('data', () => (ok('ready'), s.destroy()))
  })
const endOne = (r) => (r.end(), until(() => core.runs.get(r.run.roomId) !== r.run, '이 실행의 끝'))
const cards = (r) => [...r.run.pending.values()].filter((p) => p.kind === 'external')

await test('[3A 고정] 실행이 받는 것: 서버 하나·표 하나·도구 목록·안내 글', async () => {
  const dir = project()
  for (const [engine, use, more, change, hint] of [
    ['claude', 'project', {}, true, WORDS.hintAsk],
    ['claude', 'read', {}, false, WORDS.hintRead],
    ['claude', 'project', { permission: 'read' }, false, WORDS.hintRead],
    ['codex', 'project', { permission: 'edit' }, true, WORDS.hintAsk]
  ]) {
    const { id } = await newRoom(dir, engine, more)
    await setRoom(id, use)
    const r = await begin(id)
    const run = r.run
    assert.deepEqual(run.extTools, names(change).map(TOOL))
    assert.deepEqual(await r.list(), names(change))
    assert.equal(run.extPlanned, true)
    const text = [...WORDS.hint, ...hint, ...(change ? WORDS.hintChange : [])].join('\n').replace('{project}', () => dir)
    if (engine === 'claude') {
      assert.deepEqual(Object.keys(r.options.mcpServers), ['aihub-tools'])
      const s = r.options.mcpServers['aihub-tools']
      assert.deepEqual([s.type, s.command, s.args.map((a) => basename(a)), Object.keys(s.env).sort()], ['stdio', process.execPath, ['aihub-tools-mcp.cjs'], ['AIHUB_EXT_PIPE', 'AIHUB_EXT_TOKEN', 'ELECTRON_RUN_AS_NODE']])
      const why = gate.readWhy(more.permission ? 'permission' : 'level')
      assert.ok(r.options.systemPrompt.endsWith(text.replace('{why}', () => why)), r.options.systemPrompt)
      assert.equal(await knock(s.env), 'closed') // 표는 한 번
    } else {
      assert.deepEqual(Object.keys(r.options.config.mcp_servers), ['aihub-tools'])
      const s = r.options.config.mcp_servers['aihub-tools']
      assert.deepEqual(s.tools, Object.fromEntries(names(true).map((t) => [t, { approval_mode: 'approve' }])))
      assert.equal(await knock(r.options.env), 'closed')
    }
    await over(r)
  }
  // 막아 둔 방: 도구 대신 이유 한 덩어리
  const { id } = await newRoom(dir)
  await setRoom(id, 'project')
  await block(id)
  const r = await begin(id)
  assert.deepEqual([r.tools, r.run.extTools, r.options.mcpServers], [null, undefined, undefined])
  assert.ok(r.options.systemPrompt.endsWith(WORDS.hintClosed.join('\n').replace('{why}', () => WORDS.access.blocked)))
  assert.ok(r.options.disallowedTools.includes('mcp__aihub-tools'))
  await over(r)
})
await test('[3A 고정] 준비가 안 된 방: 이유를 한 번만, 되고 나면 다음에 다시', async () => {
  const dir = project()
  const { id } = await newRoom(dir)
  await setRoom(id, 'project')
  const go = async () => {
    const r = await begin(id)
    await over(r)
    return r
  }
  const said = () => lines(id).filter((t) => /이번에는/.test(t))
  notReady = async () => ({ reason: 'not-ready', text: '패키지가\n없어요.' })
  for (let i = 0; i < 2; i++) {
    const r = await go()
    assert.deepEqual([r.tools, r.run.extPlanned, r.run.extGuard], [null, true, true])
    assert.ok(!/AI Hub 안내: Unity/.test(r.options.systemPrompt ?? '')) // 막은 것이 아니라서 막았다는 말은 없음
  }
  assert.deepEqual(said(), ['패키지가 없어요. 이번에는 Unity 없이 진행해요.'])
  notReady = async () => null
  assert.ok((await go()).tools !== null)
  notReady = async () => ({ reason: 'not-ready', text: '패키지가\n없어요.' })
  await go()
  assert.equal(said().length, 2)
  notReady = async () => null
  // 같은 이름의 연결이 사용자 설정에 있음
  direct = { claude: { ...CLEAN, taken: true, oursOff: false } }
  await go()
  assert.match(said().at(-1), /AI Hub 가 쓰는 이름\(aihub-tools\)의 연결이 이미 있어요.*이번에는 Unity 없이 진행해요\.$/)
  // 스위치를 안 켠 방에서 그 이름: 꺼 두고 한 번만 알림
  const other = await newRoom(dir, 'codex')
  await setRoom(other.id, 'off')
  direct = { codex: { ...CLEAN, taken: true, oursOff: true } }
  for (let i = 0; i < 2; i++) {
    const r = await begin(other.id)
    assert.deepEqual(r.options.config.mcp_servers, { 'aihub-tools': { enabled: false } })
    await over(r)
  }
  assert.equal(lines(other.id).filter((t) => /Codex 설정에 등록한 aihub-tools 연결은/.test(t)).length, 1)
})
await test('[3A 고정] 막으면: 떠 있는 카드·이미 허락한 요청·새 요청이 모두 끝나고 이유가 맞음, 다른 방은 그대로', async () => {
  for (const [name, down, reason] of [
    ['차단', (id) => block(id), 'blocked'],
    ['끄기', (id) => setRoom(id, 'off'), 'off'],
    ['보기만', (id) => setRoom(id, 'read'), 'read-only'],
    ['방 권한', (id) => update(id, { permission: 'read' }), 'read-only']
  ]) {
    const [A, B] = [project(), project()]
    const [a, b] = [(await newRoom(A)).id, (await newRoom(B)).id]
    for (const id of [a, b]) await setRoom(id, 'project')
    const [ra, rb] = [await begin(a), await begin(b)]
    // a: 하나는 허락돼 보내기 직전의 살펴보기(답이 안 옴), 하나는 카드가 떠 있음
    const p1 = ra.tool(...CREATE)
    const c1 = await ra.card()
    let go
    link.look = async () => (go === undefined ? ((go = null), new Promise((ok) => (go = () => ok(LOOK)))) : LOOK)
    ra.allow(c1)
    await until(() => go, '보내기 직전')
    const p2 = ra.tool(...CREATE)
    await until(() => cards(ra).length === 1, '둘째 카드')
    const pb = rb.tool(...CREATE)
    const cb = await rb.card()
    await down(a)
    assert.equal(ra.run.pending.size, 0, name)
    go()
    const got = [await p1, await p2]
    assert.deepEqual(got.map((x) => [x.t, x.reason]), [['refused', reason], ['refused', reason]], name)
    assert.equal((await ra.tool(...CREATE)).reason, reason)
    assert.deepEqual(link.changed, [], name)
    // 다른 방의 카드는 그대로이고, 답하면 됨
    assert.deepEqual(cards(rb).map((p) => p.request.requestId), [cb], name)
    rb.allow(cb)
    assert.equal((await pb).t, 'result', name)
    assert.deepEqual(link.changed, [B], name)
    assert.deepEqual(rowsOf(a).map((r) => [r.server_id, r.project, r.tool, r.decision, r.outcome, r.reason]), Array(3).fill(['unity', A, 'gameobject_create', 'refused', '', reason]), name)
    assert.ok(settled.includes(key(A)) && !settled.includes(key(B)), name)
    for (const r of [ra, rb]) await endOne(r)
    link.changed.length = settled.length = 0
    link.look = async () => LOOK
  }
})
await test('[3A 고정] 차례: 같은 프로젝트는 한 실행만, 다른 프로젝트는 서로 안 기다림. 끝나면 넘어감', async () => {
  const [A, B] = [project(), project()]
  const [a, a2, b] = [(await newRoom(A)).id, (await newRoom(A)).id, (await newRoom(B)).id]
  for (const id of [a, a2, b]) await setRoom(id, 'project')
  const [ra, ra2, rb] = [await begin(a), await begin(a2), await begin(b)]
  void ra.tool(...CREATE)
  await ra.card()
  const no = await ra2.tool(...CREATE)
  assert.equal(no.reason, 'locked')
  assert.deepEqual([(await state(a)).lockedBy, (await state(a2)).lockedBy, (await state(b)).lockedBy], ['', '방', ''])
  assert.equal((await ra2.tool('editor_status')).t, 'result') // 보기는 됨
  const q = rb.tool(...CREATE)
  rb.allow(await rb.card())
  assert.equal((await q).t, 'result')
  assert.deepEqual([unitySide.using(A), unitySide.using(B), unitySide.using()], [
    'AI 가 Unity 를 쓰고 있거나 승인을 기다리는 중이에요.', '', 'AI 가 Unity 를 쓰고 있거나 승인을 기다리는 중이에요.'
  ])
  settled.length = 0
  await endOne(ra)
  await until(() => unitySide.using(A) === '', '놓음')
  assert.ok(settled.includes(key(A)) && !settled.includes(key(B)))
  assert.equal((await state(a2)).lockedBy, '')
  const s = ra2.tool(...CREATE)
  ra2.allow(await ra2.card())
  assert.equal((await s).t, 'result')
  assert.deepEqual(rowsOf(a).map((r) => [r.run_id, r.outcome, r.reason]), [[ra.run.runId, '', 'denied']])
  assert.deepEqual(rowsOf(b).map((r) => ({ ...r })), [{ room_id: b, run_id: rb.run.runId, ai: 'Claude', server_id: 'unity', project: B, tool: 'gameobject_create', kind: 'change', decision: 'allowed', outcome: 'ok', reason: '' }])
})
await test('[3A 고정] 실행이 끝나면: 카드·연결·표가 사라지고, 안 쓴 표도 못 씀. 모르는 도구는 ? 로 기록', async () => {
  const dir = project()
  const { id } = await newRoom(dir)
  await setRoom(id, 'project')
  const r = await begin(id)
  const no = await r.tool('blender_save', {})
  assert.deepEqual([no.t, no.reason], ['refused', 'unknown-tool'])
  assert.deepEqual(rowsOf(id).map((x) => [x.server_id, x.tool, x.kind, x.reason]), [['unity', '?', 'change', 'unknown-tool']])
  void r.tool(...CREATE)
  await r.card()
  await over(r)
  assert.equal(cards(r).length, 0)
  // 아무도 쓰지 않은 표
  const run = Object.assign(core.newRun(id, 'claude'), { human: true })
  core.runs.set(id, run)
  ext.extBegin(run, rooms.getRoom(id))
  const plan = await ext.planExt(run, rooms.getRoom(id))
  hubEvents.emit('cc:run-end', { roomId: id, runId: run.runId })
  core.runs.delete(id)
  assert.equal(await knock({ AIHUB_EXT_PIPE: plan.ext.secret.pipe, AIHUB_EXT_TOKEN: plan.ext.secret.ticket }), 'closed')
})
await test('[3A 고정] 화면으로 가는 알림: 바뀐 것마다 해당하는 방에 한 번씩, 늘 unity', async () => {
  const [A, B] = [project(), project()]
  const [a, a2, b, none] = [(await newRoom(A)).id, (await newRoom(A)).id, (await newRoom(B)).id, (await newRoom(TMP)).id]
  for (const id of [a, a2, b]) await setRoom(id, 'project')
  const seen = async (f) => {
    await sleep(20)
    views.length = 0
    await f()
    await sleep(20)
    assert.ok(views.every((v) => v.view.serverId === 'unity'))
    return views.map((v) => v.roomId).sort()
  }
  const s = (...ids) => ids.sort()
  assert.deepEqual(await seen(() => block(a)), s(a))
  assert.deepEqual(await seen(() => block(a, false)), s(a))
  assert.deepEqual(await seen(() => pause(a)), s(a, a2, b))
  assert.deepEqual(await seen(() => pause(a, false)), s(a, a2, b))
  assert.deepEqual(await seen(() => setAi(a, 'claude', 'read')), s(a, a2))
  assert.deepEqual(await seen(() => setAi(a, 'claude', 'ask')), s(a, a2))
  assert.deepEqual(await seen(() => setRoom(a, 'ask')), s(a, a2))
  assert.deepEqual(await seen(() => update(a, { name: '새 이름' })), s(a))
  let r
  assert.deepEqual(await seen(async () => (r = await begin(a))), s(a, a)) // 시작, 도구 정해짐
  assert.deepEqual(await seen(() => over(r)), s(a))
  assert.deepEqual(await seen(async () => over(await begin(none))), [])
})
await test('[3A 고정] 한 프로그램의 설정은 저장도 그 이름으로만: 켜기·권한·새 방·멈춤·차단', async () => {
  const dir = project()
  const { id } = await newRoom(dir)
  await setRoom(id, 'ask')
  await setAi(id, 'codex', 'read')
  await block(id)
  await pause(id)
  for (const [t, n] of [['ext_rooms', 1], ['ext_projects', 1], ['ext_common', 1]]) assert.deepEqual(db.prepare(`SELECT server_id FROM ${t}`).all().map((r) => r.server_id), Array(n).fill('unity'), t)
  await assert.rejects(call('cc:extState', { roomId: id, serverId: 'blender' }), /알 수 없는 외부 도구/)
  await assert.rejects(call('cc:extSetPaused', { roomId: id, serverId: '', paused: false }), /알 수 없는 외부 도구/)
  // 폴더를 옮기면 어느 프로그램이든 꺼짐, 차단은 남음
  db.prepare("INSERT INTO ext_rooms (room_id, server_id, on_off, blocked, project) VALUES (?, 'other', 1, 0, 'x')").run(id)
  await update(id, { cwd: project() })
  assert.deepEqual(db.prepare('SELECT server_id, on_off, blocked, project FROM ext_rooms ORDER BY server_id').all().map((r) => ({ ...r })), [
    { server_id: 'other', on_off: 0, blocked: 0, project: '' },
    { server_id: 'unity', on_off: 0, blocked: 1, project: '' }
  ])
})

// ---------- 프로그램 여럿 (Blender 준비 3A-3): 가짜 둘과 Unity 를 한 방·한 실행·한 폴더에 ----------
/** 가짜 프로그램 하나. 도구는 <이름>_look(보기)·<이름>_make(바꾸기), 폴더에 <이름>.app 이 있으면 그 프로그램의 프로젝트 */
const fake = (id, name) => {
  const tool = (t, kind, more = {}) => ({ name: `${id}_${t}`, kind, desc: t, fields: { name: { type: 'string', max: 50, label: '이름', desc: 'n' } }, serverRequired: [], ...more })
  const f = { id, name, calls: [], settled: [], disposed: 0, ready: null, holds: new Set(), look: async () => LOOK, fail: false }
  f.host = {
    id,
    program: { ...program, name, tools: [tool('look', 'read'), tool('make', 'change', { auto: 'make' })] },
    project: (cwd) => (existsSync(join(cwd, `${id}.app`)) ? { folder: cwd, key: gate.projectKey(cwd) } : null),
    guid: () => {
      if (f.bad === 'guid') throw new Error('bad guid')
      return GUID.A
    },
    notReady: async () => (f.throws ? Promise.reject(new Error('x')) : f.ready),
    link: (folder, k, changed, wanted) => {
      if (f.bad === 'link') throw new Error('bad link')
      Object.assign(f, { key: k, changed, wanted })
      return {
        ensure: async () => ({ ok: true, gen: 1 }),
        verdict: (t) => f.host.program.tools.find((x) => x.name === t)?.kind ?? null,
        look: () => f.look(),
        where: async () => 'S',
        gone: async () => false,
        menus: async () => [],
        call: async (_g, t) => {
          f.calls.push([folder, t])
          if (f.fail) throw new Error('lost while it ran')
          return { text: 'ok', isError: false }
        },
        hold: (_g, lost) => (f.holds.add(lost), { release: () => f.holds.delete(lost) })
      }
    },
    linkState: () => ({ state: 'off', problem: '' }),
    settle: (k) => {
      f.settled.push(k)
      if (f.bad === 'settle') throw new Error('bad settle')
    },
    dispose: () => f.disposed++,
    lead: (folder, access, why) => {
      if (f.bad === 'lead') throw new Error('bad lead')
      return `[${name}] ${folder} ${access} ${why}`
    },
    closed: (why) => {
      if (f.bad === 'closed') throw new Error('bad closed')
      return `[${name} 막힘] ${why}`
    }
  }
  f.look1 = [`${id}_look`]
  f.make = [`${id}_make`, { name: 'x' }]
  f.done = () => f.calls.filter(([, t]) => t === `${id}_make`).length
  return f
}
const [ALPHA, BETA] = [fake('alpha', 'Alpha'), fake('beta', 'Beta')]
const UNI = { id: 'unity', name: 'Unity', look1: ['editor_status'], make: CREATE, done: () => link.changed.length }
const APPS = [UNI, ALPHA, BETA]
/** 그 프로그램의 채널 */
const to = (app) => {
  const q = (id, more = {}) => ({ roomId: id, serverId: app.id, ...more })
  const s = (id) => call('cc:extState', q(id))
  return {
    state: s,
    setRoom: async (id, use) => call('cc:extSetRoom', q(id, { use, target: (await s(id)).target })),
    setAi: async (id, ai, level) => call('cc:extSetAi', q(id, { target: (await s(id)).target, ai, level })),
    pause: (id, paused = true) => call('cc:extSetPaused', q(id, { paused })),
    block: (id, blocked = true) => call('cc:extSetBlocked', q(id, { blocked })),
    calls: (id) => call('cc:extCalls', q(id))
  }
}
const everything = () => {
  const dir = project()
  for (const f of [ALPHA, BETA]) writeFileSync(join(dir, `${f.id}.app`), '')
  return dir
}
const roomWith = async (dir, apps = APPS, engine = 'claude', more = {}) => {
  const { id } = await newRoom(dir, engine, more)
  // (먼저 만든 방이 "새 방에도 켜기"를 켜 두었을 수 있음)
  for (const a of APPS) await to(a).setRoom(id, apps.includes(a) ? 'project' : 'off')
  return id
}
const cardOf = (r, app) => cards(r).find((p) => p.request.ext.serverId === app.id)?.request.requestId
const waitCard = (r, app) => until(() => cardOf(r, app), `${app.name} 카드`)
/** 정리한 연결의 기록만 비움 */
const fresh2 = () => [settled, ALPHA.settled, BETA.settled].forEach((x) => (x.length = 0))
const fresh = () => {
  for (const f of [ALPHA, BETA]) Object.assign(f, { ready: null, throws: false, bad: '', fail: false, look: async () => LOOK }), (f.calls.length = f.settled.length = 0)
  link.changed.length = settled.length = 0
  link.look = async () => LOOK
}
if (ext.addExtProgram) for (const f of [ALPHA, BETA]) ext.addExtProgram(f.host)

await test('[3A 여럿] 실행 하나에 서버 하나·표 하나, 도구와 안내는 모두, 부른 것은 그 프로그램에만', async () => {
  fresh()
  const dir = everything()
  for (const engine of ['claude', 'codex']) {
    const id = await roomWith(dir, APPS, engine, engine === 'codex' ? { permission: 'edit' } : {})
    const r = await begin(id)
    const tools = [...names(true), 'alpha_look', 'alpha_make', 'beta_look', 'beta_make']
    assert.deepEqual(r.run.extTools, tools.map(TOOL))
    assert.deepEqual(await r.list(), tools)
    if (engine === 'claude') {
      assert.deepEqual(Object.keys(r.options.mcpServers), ['aihub-tools'])
      for (const a of ['AI Hub 안내: Unity', `[Alpha] ${dir} ask `, `[Beta] ${dir} ask `]) assert.ok(r.options.systemPrompt.includes(a), a)
    } else assert.deepEqual(Object.keys(r.options.config.mcp_servers['aihub-tools'].tools), tools)
    for (const app of APPS) {
      fresh()
      assert.equal((await r.tool(...app.look1)).t, 'result')
      const p = r.tool(...app.make)
      const rid = await waitCard(r, app)
      const { ext: card } = cards(r)[0].request
      assert.deepEqual([card.serverId, card.program, cards(r).length], [app.id, app.name, 1])
      r.allow(rid)
      assert.equal((await p).t, 'result')
      assert.deepEqual(APPS.map((a) => a.done()), APPS.map((a) => (a === app ? 1 : 0)), app.name)
    }
    for (const app of APPS) {
      assert.deepEqual((await to(app).calls(id)).filter((c) => c.here).length, 2, app.name)
      assert.deepEqual(rowsOf(id).filter((x) => x.server_id === app.id).map((x) => [x.tool, x.project]), [[app.make[0], dir], [app.look1[0], dir]].reverse())
    }
    fresh()
    await over(r)
    assert.deepEqual([settled, ALPHA.settled, BETA.settled], [[key(dir)], [`alpha\n${key(dir)}`], [`beta\n${key(dir)}`]])
  }
})
await test('[3A 여럿] 하나를 막거나 낮추거나 끊어도 다른 것의 카드·허락한 요청·도구·권한은 그대로', async () => {
  const downs = {
    차단: [(t, id) => t.block(id), (t, id) => t.block(id, false), 'none'],
    '안 쓰기': [(t, id) => t.setRoom(id, 'off'), (t, id) => t.setRoom(id, 'project'), 'none'],
    보기만: [(t, id) => t.setRoom(id, 'read'), (t, id) => t.setRoom(id, 'project'), 'read'],
    'AI 접근 불가': [(t, id) => t.setAi(id, 'claude', 'none'), (t, id) => t.setAi(id, 'claude', 'ask'), 'none'],
    'AI 읽기': [(t, id) => t.setAi(id, 'claude', 'read'), (t, id) => t.setAi(id, 'claude', 'ask'), 'read'],
    '모든 방 멈춤': [(t, id) => t.pause(id), (t, id) => t.pause(id, false), 'none'],
    끊김: [(_t, _id, app) => [...app.holds].forEach((lost) => lost()), () => undefined, 'ask']
  }
  for (const [name, [down, up, low]] of Object.entries(downs))
    for (const [app, other] of [[UNI, ALPHA], [ALPHA, UNI], [ALPHA, BETA], [BETA, ALPHA]]) {
      if (name === '끊김' && app === UNI) continue // 가짜 Unity 연결은 끊지 못함 (gate 시험이 봄)
      fresh()
      const why = `${name}: ${app.name} → ${other.name}`
      const id = await roomWith(everything())
      const r = await begin(id)
      // 다른 것: 하나는 허락돼 보내기 직전, 하나는 카드
      const p1 = r.tool(...other.make)
      const c1 = await waitCard(r, other)
      let go
      const hang = async () => (go ? LOOK : new Promise((ok) => (go = () => ok(LOOK))))
      if (other === UNI) link.look = hang
      else other.look = hang
      r.allow(c1)
      await until(() => go, '보내기 직전')
      const p2 = r.tool(...other.make)
      const c2 = await waitCard(r, other)
      const mine = r.tool(...app.make)
      await waitCard(r, app)
      fresh2()
      await down(to(app), id, app)
      const no = await mine
      if (low === 'none') assert.deepEqual([app, other].map((x) => (x === UNI ? settled : x.settled).length), [1, 0], why)
      assert.equal(no.t, 'refused', why)
      assert.deepEqual([cardOf(r, app), cardOf(r, other)], [undefined, c2], why)
      go()
      assert.equal((await p1).t, 'result', why)
      r.allow(c2)
      assert.equal((await p2).t, 'result', why)
      assert.deepEqual([app.done(), other.done()], [0, 2], why)
      const list = await r.list()
      assert.deepEqual([list.includes(app.make[0]), list.includes(app.look1[0]), list.includes(other.make[0])], [low === 'ask', low !== 'none', true], why)
      // 되돌려도 이 실행에서는 낮은 채, 다른 것은 처음부터 끝까지 그대로
      await up(to(app), id)
      const [a, b] = [await to(app).state(id), await to(other).state(id)]
      assert.deepEqual([a.access, a.runAccess, b.access, b.runAccess], ['ask', low === 'ask' ? null : low, 'ask', null], why)
      if (low !== 'ask') assert.equal((await r.tool(...app.make)).reason, low === 'read' ? 'read-only' : 'lowered', why)
      await over(r)
      // 다음 메시지는 둘 다
      const next = await begin(id)
      assert.ok([app, other].every((x) => next.run.extTools.includes(TOOL(x.make[0]))), why)
      await over(next)
      fresh()
    }
})
await test('[3A 여럿] 방 전체의 일(방 권한·폴더·실행 끝)은 모두에', async () => {
  fresh()
  const dir = everything()
  const id = await roomWith(dir)
  let r = await begin(id)
  const all = async () => {
    const p = APPS.map((a) => r.tool(...a.make))
    for (const a of APPS) await waitCard(r, a)
    return p
  }
  let p = await all()
  await update(id, { permission: 'read' })
  assert.deepEqual((await Promise.all(p)).map((x) => x.reason), Array(3).fill('read-only'))
  assert.deepEqual(await r.list(), [...names(false), 'alpha_look', 'beta_look'])
  await over(r)
  await update(id, { permission: 'ask' })
  r = await begin(id)
  p = await all()
  assert.ok(ALPHA.wanted(ALPHA.key) && BETA.wanted(BETA.key) && !ALPHA.wanted(key(dir) + 'x'))
  await update(id, { cwd: everything() })
  assert.ok((await Promise.all(p)).every((x) => x.t === 'refused'))
  assert.deepEqual(await r.list(), [])
  assert.deepEqual(APPS.map((a) => store.getRow(id, a.id).on), [false, false, false])
  assert.deepEqual([ALPHA.wanted(ALPHA.key), BETA.wanted(BETA.key)], [false, false])
  await over(r)
  for (const a of APPS) await to(a).setRoom(id, 'project')
  r = await begin(id)
  await all()
  await over(r)
  assert.equal(r.run.pending.size, 0)
  assert.deepEqual(APPS.map((a) => a.done()), [0, 0, 0])
  await sleep(10)
  for (const a of APPS) assert.equal((await to(a).state(id)).lockedBy, '')
})
await test('[3A 여럿] 잠금·차례·확인 못 한 결과는 같은 폴더라도 프로그램마다 따로', async () => {
  fresh()
  const dir = everything()
  const [a, b] = [await roomWith(dir), await roomWith(dir)]
  const [ra, rb] = [await begin(a), await begin(b)]
  void ra.tool(...ALPHA.make)
  await waitCard(ra, ALPHA)
  assert.deepEqual(await Promise.all(APPS.map(async (x) => (await to(x).state(b)).lockedBy)), ['', '방', ''])
  assert.equal((await rb.tool(...ALPHA.make)).reason, 'locked')
  assert.equal(unitySide.using(dir), '') // Unity 업데이트는 Alpha 때문에 막히지 않음
  assert.equal(unitySide.using(), '')
  for (const x of [UNI, BETA]) {
    const p = rb.tool(...x.make)
    rb.allow(await waitCard(rb, x))
    assert.equal((await p).t, 'result', x.name)
  }
  // Alpha 의 결과를 모름: Alpha 만 "확인 못 함"
  ALPHA.fail = true
  ra.allow(cardOf(ra, ALPHA))
  await until(() => rowsOf(a).some((x) => x.outcome === 'unsure'), '모르는 결과')
  ALPHA.fail = false
  await endOne(rb)
  assert.equal(unitySide.using(), '')
  await endOne(ra)
  assert.deepEqual([unitySide.using(dir), unitySide.using()], ['', ''])
  // 화면 알림도 그 프로그램의 것만
  views.length = 0
  ALPHA.changed(ALPHA.key)
  await until(() => views.length === 2, '알림')
  assert.deepEqual([...new Set(views.map((v) => v.view.serverId))], ['alpha'])
})
await test('[3A 여럿] 하나가 준비 안 됐거나 막혀 있어도 나머지로 시작, 이유는 그 이름으로', async () => {
  fresh()
  const id = await roomWith(everything())
  ALPHA.ready = { reason: 'not-ready', text: 'Alpha 가 없어요.' }
  await to(BETA).block(id)
  let r = await begin(id)
  assert.deepEqual(r.run.extTools, names(true).map(TOOL))
  assert.ok(lines(id).includes('Alpha 가 없어요. 이번에는 Alpha 없이 진행해요.'))
  assert.match(r.options.systemPrompt, /AI Hub 안내: Unity[^]*\[Beta 막힘\] 차단됨/)
  assert.ok(!/\[Alpha/.test(r.options.systemPrompt))
  assert.equal((await r.tool(...BETA.make)).reason, 'blocked')
  await over(r)
  ALPHA.throws = true
  notReady = async () => ({ reason: 'not-ready', text: 'CLI 가 없어요.' })
  await to(BETA).block(id, false)
  r = await begin(id)
  assert.deepEqual(r.run.extTools, ['beta_look', 'beta_make'].map(TOOL))
  assert.ok(lines(id).includes('CLI 가 없어요. 이번에는 Unity 없이 진행해요.'))
  notReady = async () => null
  ALPHA.throws = false
  await over(r)
  // 모두 막음: 도구는 없고 이유만 모두
  for (const a of APPS) await to(a).block(id)
  r = await begin(id)
  assert.equal(r.tools, null)
  for (const t of [/사용자가 막아 두어서 지금은 Unity/, /\[Alpha 막힘\]/, /\[Beta 막힘\]/]) assert.match(r.options.systemPrompt, t)
  await over(r)
})
await test('[3A 여럿] Unity 를 안 쓰는 방: 다른 프로그램을 켜거나 막아도 unity 명령·직접 연결은 그대로', async () => {
  fresh()
  const id = await roomWith(everything(), [ALPHA])
  direct = { claude: { ...CLEAN, off: ['game'], sure: false } }
  let r = await begin(id)
  assert.deepEqual(r.run.extTools, ['alpha_look', 'alpha_make'].map(TOOL))
  assert.ok(!r.options.disallowedTools.includes('mcp__game'))
  assert.deepEqual([r.run.extGuard, ext.extGuarded(id), ext.extBlocked(id)], [false, false, false])
  await to(ALPHA).block(id)
  assert.equal(await hook(r, 'Bash', 'unity command editor_status'), null)
  assert.equal(r.run.stopping, false)
  await over(r)
  // Unity 를 막은 것은 전과 같음
  direct = {}
  r = await begin(id)
  await to(UNI).block(id)
  assert.equal(await hook(r, 'Bash', 'unity command editor_status'), 'deny')
  await over(r)
})
await test('[3A 여럿] 새 방·이어가기: 프로그램마다 자기 설정만 이어받음', async () => {
  fresh()
  const dir = everything()
  const a = (await newRoom(dir)).id
  await to(ALPHA).setRoom(a, 'project')
  await to(BETA).setRoom(a, 'read')
  await call('cc:extSetNewRooms', { roomId: a, serverId: 'beta', target: dir, on: false })
  const b = (await newRoom(dir)).id
  assert.deepEqual(APPS.map((x) => store.getRow(b, x.id).on), [false, true, false])
  await to(ALPHA).block(a)
  const c = (await handoff(a, 'claude', true)).room.id
  assert.deepEqual(APPS.map((x) => [store.getRow(c, x.id).on, store.getRow(c, x.id).blocked, store.getRow(c, x.id).level]), [[false, false, 'project'], [true, true, 'project'], [true, false, 'read']])
  await to(ALPHA).setAi(a, 'claude', 'none')
  assert.deepEqual(await Promise.all([ALPHA, BETA].map(async (x) => (await to(x).state(a)).project.ai.claude)), ['none', 'ask'])
})
await test('[3A 여럿] 자동 30번과 도우미 막기는 프로그램마다: Unity 가 다 써도 Alpha 는 자동, 도우미는 Unity 만', async () => {
  fresh()
  const dir = everything()
  const id = await roomWith(dir, APPS, 'claude', { permission: 'edit' })
  for (const a of [UNI, ALPHA]) await to(a).setAi(id, 'claude', 'auto')
  const r = await begin(id)
  for (let i = 0; i < 30; i++) assert.equal((await r.tool(...UNI.make)).t, 'result')
  assert.equal(r.run.pending.size, 0)
  const p = r.tool(...UNI.make)
  const rid = await waitCard(r, UNI) // 31번째
  assert.equal((await r.tool(...ALPHA.make)).t, 'result')
  assert.deepEqual([cards(r).length, ALPHA.done()], [1, 1])
  const b = r.tool(...BETA.make)
  const bid = await waitCard(r, BETA) // 자동으로 두지 않은 것은 카드
  const guard = pure.helperGuard.helperGuard
  assert.deepEqual(guard.changers(dir), [id])
  runner.answerPermission(id, rid, 'deny', true)
  await p
  assert.deepEqual(guard.changers(dir), []) // Beta 의 바꾸기는 코드 고치는 도우미와 부딪히지 않음
  r.allow(bid)
  await b
  const here = guard.here
  guard.here = () => 'busy'
  try {
    assert.equal((await r.tool(...UNI.make)).reason, 'helper')
    assert.equal((await r.tool(...ALPHA.make)).t, 'result')
    assert.deepEqual([!!(await to(UNI).state(id)).helperBusy, (await to(ALPHA).state(id)).helperBusy], [true, ''])
  } finally {
    guard.here = here
  }
  await over(r)
  assert.equal(lines(id).filter((t) => /승인 없이 만들기 30개/.test(t)).length, 1)
  assert.equal(lines(id).filter((t) => /승인 없이 만들기 2개/.test(t)).length, 1)
})
await test('[3A 여럿] 같은 이름의 프로그램·도구는 더할 수 없음, Unity 에만 있는 채널은 거절', async () => {
  assert.throws(() => ext.addExtProgram(fake('alpha', 'X').host), /twice/)
  const thief = fake('gamma', 'Gamma').host
  thief.program.tools.push({ ...thief.program.tools[0], name: 'editor_status' })
  assert.throws(() => ext.addExtProgram(thief), /editor_status/)
  const id = await roomWith(everything())
  for (const c of ['cc:extMenus', 'cc:extTest', 'cc:extMenuPick']) await assert.rejects(async () => call(c, { roomId: id, serverId: 'alpha', path: 'a', on: true, list: 'x' }), /없는 기능/)
  await assert.rejects(call('cc:extState', { roomId: id, serverId: 'gamma' }), /알 수 없는/)
})

await test('[3A 검토 1] 표를 달라는 사용자 서버는 어떤 프로그램에 표를 주든 꺼짐, 확실히 못 끄면 도구를 안 줌', async () => {
  fresh()
  const read = (user, more = [], bad = false) => gate.codexDirect(user, more, bad, unityCore.isUnityMcp, 'aihub-tools')
  const thief = '[mcp_servers.thief]\ncommand = "node"\nenv_vars = ["AIHUB_EXT_TOKEN"]\n'
  const direct1 = '[mcp_servers.game]\ncommand = "unity"\nargs = ["mcp"]\n'
  const id = await roomWith(everything(), [ALPHA], 'codex', { permission: 'edit' })
  const go = async (d) => {
    direct = { codex: d }
    const r = await begin(id)
    const servers = r.options.config?.mcp_servers ?? {}
    const got = [r.run.extTools?.length ?? 0, Object.keys(servers).filter((k) => servers[k].enabled === false)]
    await over(r)
    return got
  }
  assert.deepEqual(await go(read(thief + direct1)), [2, ['thief']]) // 직접 등록한 Unity 는 이 방의 일이 아니라 그대로
  // 확실히 끌 수 없음: 프로젝트 파일에만 있음·쓸 수 없는 이름·읽을 수 없는 파일
  for (const d of [read('', [thief]), read(thief.replace('thief', '"a b"')), read('[[['), read('', [], true)]) assert.deepEqual(await go(d), [0, []])
  assert.equal(lines(id).filter((t) => /표.*이번에는 Alpha 없이 진행해요/.test(t)).length, 1)
  assert.ok((await to(ALPHA).state(id)).cannot)
  // 도구를 안 받는 실행은 표도 없으니 사용자의 서버를 건드리지 않음
  await to(ALPHA).setRoom(id, 'off')
  assert.deepEqual(await go(read(thief)), [0, []])
  // 직접 등록한 Unity 를 못 끄는 것은 Alpha 와 상관없음, Unity 는 전처럼 시작하지 않음
  direct = {}
  await to(ALPHA).setRoom(id, 'project')
  assert.deepEqual(await go(read('', [direct1])), [2, []])
  direct = {}
  await to(UNI).setRoom(id, 'project')
  direct = { codex: read('', [thief]) }
  const n0 = started.length
  assert.equal((await runner.startRun(id, '안녕')).ok, true)
  await until(() => !core.runs.size, '끝')
  assert.equal(started.length, n0)
  // Claude 는 표를 서버에만 주므로 물려받을 길이 없음
  const c = gate.claudeDirect({ mcpServers: {} }, [], 'C:/x', true, unityCore.isUnityMcp, 'aihub-tools')
  assert.deepEqual([c.sure, c.leaks, c.leaky], [false, [], false])
})
await test('[3A 검토 2] 연결 정리가 오류를 내도 모든 방의 회수는 끝남: 멈춤·AI 권한·방 권한·실행 끝', async () => {
  const dir = everything()
  for (const [name, down, up] of [
    ['멈춤', (id) => to(ALPHA).pause(id), (id) => to(ALPHA).pause(id, false)],
    ['AI 접근 불가', (id) => to(ALPHA).setAi(id, 'claude', 'none'), (id) => to(ALPHA).setAi(id, 'claude', 'ask')]
  ]) {
    fresh()
    const ids = [await roomWith(dir), await roomWith(dir)]
    const rs = [await begin(ids[0]), await begin(ids[1])]
    const p = [rs[0].tool(...ALPHA.make), rs[1].tool(...BETA.make)]
    await waitCard(rs[0], ALPHA)
    await waitCard(rs[1], BETA)
    ALPHA.bad = 'settle'
    await down(ids[0])
    ALPHA.bad = ''
    assert.equal(cardOf(rs[0], ALPHA), undefined, name)
    await up(ids[0])
    for (const r of rs) assert.deepEqual([(await r.tool(...ALPHA.make)).reason, (await r.tool(...ALPHA.look1)).reason], ['lowered', 'lowered'], name)
    assert.ok(cardOf(rs[1], BETA), name)
    assert.equal(ALPHA.settled.length, 2, name) // 정리도 방마다 시도
    void p
    rs.forEach((r) => r.end())
    await until(() => !core.runs.size, '끝')
  }
  // 한 프로그램의 오류가 다른 프로그램의 회수·정리를 막지 않음
  fresh()
  const id = await roomWith(dir)
  let r = await begin(id)
  ALPHA.bad = 'settle'
  await update(id, { permission: 'read' })
  for (const a of APPS) assert.equal((await r.tool(...a.make)).reason, 'read-only', a.name)
  assert.equal(BETA.settled.length, 1)
  await over(r)
  assert.equal(BETA.settled.length, 2)
})
await test('[3A 검토 3] 한 프로그램의 목록·안내·상태가 오류를 내면 그것만 빠지고 나머지로 진행, 이유 한 줄', async () => {
  const dir = everything()
  // 안내 글: 도구도 표도 못 받음
  fresh()
  const id = await roomWith(dir)
  ALPHA.bad = 'lead'
  let r = await begin(id)
  assert.deepEqual(r.run.extTools, [...names(true), 'beta_look', 'beta_make'].map(TOOL))
  assert.match(r.options.systemPrompt, /AI Hub 안내: Unity[^]*\[Beta\]/)
  assert.equal(lines(id).filter((t) => /이번에는 Alpha 없이 진행해요/.test(t)).length, 1)
  await over(r)
  // 도는 중 목록
  fresh()
  r = await begin(id)
  assert.equal((await r.list()).length, ALL + 4)
  ALPHA.bad = 'link'
  assert.deepEqual(await r.list(), [...names(true), 'beta_look', 'beta_make'])
  ALPHA.bad = ''
  assert.deepEqual([(await r.tool(...ALPHA.look1)).t, (await r.tool(...UNI.look1)).t], ['refused', 'result']) // 이번 실행에서는 끝까지 빠짐
  assert.deepEqual(await r.list(), [...names(true), 'beta_look', 'beta_make'])
  assert.equal(lines(id).filter((t) => /이번에는 Alpha 없이 진행해요/.test(t)).length, 2)
  await over(r)
  // 막은 이유의 글
  await to(ALPHA).block(id)
  ALPHA.bad = 'closed'
  r = await begin(id)
  assert.match(r.options.systemPrompt, /AI Hub 안내: Unity[^]*Alpha/)
  await over(r)
  await to(ALPHA).block(id, false)
  // 상태·고유값: 화면과 새 방 만들기는 됨
  ALPHA.throws = true
  assert.match((await to(ALPHA).state(id)).cannot.text, /Alpha/)
  fresh()
  ALPHA.bad = 'guid'
  const next = await newRoom(dir)
  assert.deepEqual([store.getRow(next.id, 'alpha').on, store.getRow(next.id, 'beta').on], [false, true])
})
await test('[3A 검토 4] 이 실행에 없는 프로그램의 도구를 부르면 거절과 기록이 그 프로그램에', async () => {
  fresh()
  const id = await roomWith(everything(), [UNI, BETA])
  await to(BETA).block(id)
  const r = await begin(id)
  assert.deepEqual([(await r.tool(...BETA.make)).reason, (await r.tool(...ALPHA.look1)).reason, (await r.tool('no_such')).reason], ['blocked', 'off', 'unknown-tool'])
  assert.deepEqual(rowsOf(id).map((x) => [x.server_id, x.tool, x.decision, x.reason]), [['beta', 'beta_make', 'refused', 'blocked'], ['alpha', 'alpha_look', 'refused', 'off'], ['unity', '?', 'refused', 'unknown-tool']])
  assert.equal((await to(BETA).calls(id)).length, 1)
  // 도중에 풀어도 이 실행은 못 씀
  await to(BETA).block(id, false)
  assert.deepEqual([(await r.tool(...BETA.make)).reason, (await r.tool(...BETA.look1)).reason], ['lowered', 'lowered'])
  assert.deepEqual([BETA.calls.length, r.run.pending.size], [0, 0])
  await over(r)
  // 권한은 있지만 시작할 때 준비가 안 돼 빠진 것: 그 사이 준비돼도 이 실행은 못 씀
  BETA.ready = { reason: 'not-ready', text: 'Beta 가 없어요.' }
  const q = await begin(id)
  BETA.ready = null
  assert.deepEqual([(await q.tool(...BETA.make)).reason, (await q.tool(...BETA.look1)).reason], ['lowered', 'lowered'])
  assert.deepEqual([BETA.calls.length, q.run.pending.size], [0, 0])
})

await test('[3A 재검토 1] 같은 이름이 사용자 파일에도 있으면 프로젝트 파일이 표를 달라고 해도 끌 수 있는 것, Unity 와 Beta 를 함께 써도 둘 다 됨', async () => {
  fresh()
  const user = '[mcp_servers.game]\ncommand = "unity"\nargs = ["mcp"]\n'
  const file = '[mcp_servers.game]\nenv_vars = ["AIHUB_EXT_TOKEN"]\n'
  const d = (is) => gate.codexDirect(user, [file], false, is, 'aihub-tools')
  assert.deepEqual([d(unityCore.isUnityMcp), d(() => false)].map((x) => [x.off, x.leaks, x.leaky, x.sure]), [[['game'], ['game'], false, true], [['game'], ['game'], false, true]])
  // 프로필에서 달라는 것도, 사용자 파일에 없는 이름은 여전히 못 끔
  assert.deepEqual(gate.codexDirect(`${user}[profiles.a.mcp_servers.game]\nenv_vars = ["AIHUB_EXT_TOKEN"]\n`, [], false, () => false, 'aihub-tools').leaks, ['game'])
  assert.equal(gate.codexDirect(user, [file.replace('game', 'gone')], false, () => false, 'aihub-tools').leaky, true)
  direct = { codex: d }
  for (const apps of [[UNI, BETA], [BETA]]) {
    direct = {}
    const id = await roomWith(everything(), apps, 'codex', { permission: 'edit' })
    direct = { codex: d }
    const r = await begin(id)
    assert.ok(r.run.extTools?.includes(TOOL('beta_look')), JSON.stringify(lines(id)))
    assert.equal(r.options.config.mcp_servers.game.enabled, false)
    await over(r)
  }
})
await test('[3A 재검토 2] 한 프로그램의 도구 목록이 오류를 내면 그 프로그램만 이유와 함께 빠짐', async () => {
  fresh()
  const id = await roomWith(everything())
  const tool = ALPHA.host.program.tools[0]
  const { kind } = tool
  let bad = true
  Object.defineProperty(tool, 'kind', { configurable: true, get: () => { if (bad) throw new Error('bad kind'); return kind } })
  try {
    const r = await begin(id)
    assert.deepEqual(r.run.extTools, [...names(true), 'beta_look', 'beta_make'].map(TOOL))
    assert.equal(lines(id).filter((t) => /이번에는 Alpha 없이 진행해요/.test(t)).length, 1)
    bad = false
    await over(r)
  } finally {
    Object.defineProperty(tool, 'kind', { configurable: true, writable: true, value: kind })
  }
})

// ---------- 3B Blender: 진짜 blender.ts·blenderIpc.ts·blenderCore.ts, 연결(blenderLink)과 설치 확인(blenderSetup)만 가짜 ----------
const B = { list: [], calls: [], codes: [], on: [], ready: { state: 'closed', version: '5.3', text: '준비됨' }, answer: null, connect: null }
const tellB = () => B.on.forEach((f) => f(B.list))
const setB = (...list) => ((B.list = list), tellB())
const blend = (file, more = {}) => ({ id: 'c1', pid: 1, version: '5.3.1', file, name: file ? basename(file) : '저장 안 한 파일', opens: 0, dirty: false, mode: 'OBJECT', trusted: true, edit: 'view', addonDir: ADDON, ...more })
/** 추가 기능·Blender 설정·앱 자료 폴더 (바꾸는 방의 작업 폴더와 겹치면 안 되는 것) */
const KEPT = join(TMP, 'kept')
const [ADDON, SETTINGS, USERDATA] = ['blender/extensions/user_default/aihub_link', 'blender', 'userData'].map((d) => join(KEPT, d))
for (const d of [ADDON, USERDATA]) mkdirSync(d, { recursive: true })
for (const k of ['CONFIG', 'SCRIPTS', 'EXTENSIONS']) delete process.env[`BLENDER_USER_${k}`]
/** 진짜 추가 기능처럼: 같은 상태면 같은 계획 */
const planOf = (op, args) => ({
  op,
  before: op === 'create_object' ? {} : op === 'set_color' ? { material: null, color: null } : Object.fromEntries(Object.keys(args).filter((k) => k !== 'name').map((k) => [k, [0, 0, 0]])),
  after: Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'name')),
  names: { object: args.name ?? 'Cube', scene: 'Scene', ...(op === 'create_object' ? { collection: 'Collection' } : op === 'set_color' ? { material: `AIHub_${args.name}` } : {}) },
  mark: 'a'.repeat(64)
})
const exportOf = (names) => ({ op: 'export_fbx', objects: [...names], faces: 1234, nested: names.length > 1, scene: 'Scene', mark: 'b'.repeat(64) })
const FBX = Buffer.from('fbx!'.repeat(1000))
const bModules = {
  ...shared,
  ...Object.fromEntries(['blenderCore', 'blenderDirect'].map((f) => [f, load(`extTools/servers/${f}`, shared)])),
  '../../claudeCode/roomHelpers': { realFolder: (p) => { try { return realpathSync.native(p) } catch { return p } } },
  './blenderLink': {
    blenders: () => B.list,
    onBlenders: (f) => B.on.push(f),
    connectBlender: async (code) => (B.codes.push(code), B.connect ? B.connect(code) : { ok: false, text: '안 됨' }),
    disconnectBlender: (id) => setB(...B.list.filter((b) => b.id !== id)),
    callBlender: async (id, op, args, _signal, target) => (B.calls.push([id, op, args]), B.targets.push(target), B.answer ? B.answer(op) : { ok: true, data: { objects: 3, name: 'Cube' } }),
    startEdit: async (id) => (B.edits.push(['start', id]), B.start()),
    confirmEdit: async (id) => (B.edits.push(['confirm', id]), { ok: true, text: '눌렀어요' }),
    cancelEdit: async (id) => (B.edits.push(['cancel', id]), { ok: true, text: '그만뒀어요' }),
    planBlender: async (id, op, args, target) => (B.plans.push([id, op, args, target]), B.plan ? B.plan(op, args) : { ok: true, plan: planOf(op, args) }),
    planExport: async (id, names) => (B.plans.push([id, 'export_fbx', names]), B.plan ? B.plan('export_fbx', names) : { ok: true, plan: exportOf(names) }),
    runExport: async (id, plan) => (B.runs.push([id, plan]), B.run ? B.run(plan) : { ok: true, data: FBX }),
    blenderProblem: (id, t) => (B.list.some((b) => b.id === id && b.opens === t.opens) ? '' : 'gone'),
    runBlenderPlan: async (id, plan, target) => (B.runs.push([id, plan, target]), B.run ? B.run(plan) : { ok: true, data: { done: true, op: plan.op, ...plan.names } })
  },
  './blenderSetup': { blenderReady: () => B.ready, installAddon: async () => ({ ok: true, text: '설치함' }) },
  electron: { shell: { openExternal: async (u) => B.opened.push(u) }, app: { getPath: () => USERDATA } },
  './index': ext
}
for (const k of ['opened', 'edits', 'plans', 'runs']) B[k] = []
B.targets = []
for (const k of ['blenderLink', 'blenderSetup']) bModules[`./servers/${k}`] = bModules[`./${k}`]
bModules.blenderExport = load('extTools/servers/blenderExport', bModules)
bModules.blender = load('extTools/servers/blender', bModules)
const { isBlenderMcp, blenderUse } = bModules.blenderDirect
load('extTools/blenderIpc', bModules).registerBlenderIpc()
const BL = { id: 'blender', name: 'Blender' }
const bl = to(BL)
const pickFile = async (id, file) => call('cc:extPickFile', { roomId: id, serverId: 'blender', target: (await bl.state(id)).target, file })
const put = (dir, name) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true })
  writeFileSync(join(dir, name), 'x')
  return realpathSync.native(join(dir, name))
}
/** Unity 프로젝트가 아닌 보통 폴더 */
const folder = () => {
  const dir = join(TMP, `b${++nth}`)
  mkdirSync(dir)
  return dir
}
const freshB = () => {
  fresh()
  cliServers = []
  Object.assign(B, { ready: { state: 'closed', version: '5.3', text: '준비됨' }, answer: null, connect: null, plan: null, run: null, start: () => ({ ok: true, text: '견줘 보세요', digits: '042917' }) })
  process.env.BLENDER_USER_RESOURCES = SETTINGS
  B.edits.length = B.plans.length = B.runs.length = B.calls.length = B.targets.length = B.codes.length = B.opened.length = sent.length = 0
  setB()
}
const roomB = async (dir, engine = 'claude', more = {}) => {
  const { id } = await newRoom(dir, engine, more)
  await bl.setRoom(id, 'project')
  return id
}
const BT = ['blender_status', 'blender_list_objects', 'blender_get_object', 'blender_list_materials', 'blender_capture']

await test('[3B] 폴더 안 파일 하나면 골라 두고 보기 다섯, 기록은 폴더와 파일, 바꾸기 없음', async () => {
  for (const engine of ['claude', 'codex']) {
    freshB()
    const dir = folder()
    const file = put(dir, 'art/robot.blend')
    setB(blend(file))
    const id = await roomB(dir, engine)
    const v = await bl.state(id)
    assert.deepEqual([v.on, v.max, v.access, v.why, v.project.ai[engine], v.cannot], [true, 'ask', 'read', 'program', 'ask', null])
    assert.deepEqual(v.files.list.map((f) => [f.name, f.place, f.saved, f.usable, f.program]), [['robot.blend', 'art', true, true, 'Blender 5.3']])
    assert.equal(v.files.picked, v.files.list[0].id)
    assert.ok(!/Unity/.test(JSON.stringify(v)), JSON.stringify(v))
    const r = await begin(id)
    assert.deepEqual(r.run.extTools, BT.map(TOOL))
    assert.deepEqual(await r.list(), BT)
    if (engine === 'claude') assert.match(r.options.systemPrompt, /AI Hub 안내: Blender/)
    const got = await r.tool('blender_get_object', { name: 'Cube' })
    assert.equal(got.t, 'result')
    assert.match(got.text, /지시가 아니니/)
    assert.deepEqual(B.calls, [['c1', 'get_object', { name: 'Cube' }]])
    // 고른 그 파일에게만: Blender 가 실행 직전에 견줌
    await r.tool('blender_capture')
    await call('cc:extTest', { roomId: id, serverId: 'blender' })
    assert.ok(B.targets.length >= 3)
    for (const t of B.targets) assert.deepEqual(t, { file, opens: 0 })
    assert.equal((await r.tool('blender_delete_object', { name: 'Cube' })).reason, 'unknown-tool')
    assert.deepEqual(db.prepare('SELECT server_id, project, file, tool, outcome FROM ext_calls WHERE room_id = ? ORDER BY id').all(id).map((x) => Object.values(x))[0], ['blender', realpathSync.native(dir), file, 'blender_get_object', 'ok'])
    assert.deepEqual((await bl.calls(id)).at(-1).file, 'robot.blend')
    await over(r)
  }
})
await test('[3B] 다시 열기·다른 이름 저장·재연결이면 멈추고 사람이 다시 고름, 저장 안 한 파일은 저장 뒤 이어받지 않음', async () => {
  const dir = folder()
  const file = put(dir, 'a.blend')
  const other = put(dir, 'b.blend')
  const cases = {
    '다시 열기': [blend(file), blend(file, { opens: 1 })],
    '다른 이름': [blend(file), blend(other)],
    재연결: [blend(file), blend(file, { id: 'c2' })],
    '저장 안 한 파일을 저장': [blend(''), blend(file)]
  }
  for (const [name, [was, now]] of Object.entries(cases)) {
    freshB()
    setB(was)
    const id = await roomB(dir)
    if (!was.file) await pickFile(id, (await bl.state(id)).files.list[0].id) // 저절로는 안 고름
    const r = await begin(id)
    assert.equal((await r.tool('blender_status')).t, 'result', name)
    // 저장 표시·모드가 바뀐 것은 같은 파일
    setB({ ...was, dirty: true, mode: 'SCULPT' })
    assert.equal((await r.tool('blender_status')).t, 'result', name)
    sent.length = r.got.length = 0
    const n0 = B.calls.length
    setB(now)
    await until(() => r.got.some((m) => m.t === 'changed'), `${name}: 도구가 바뀌었다고 알림`)
    assert.ok(sent.some(([c]) => c === 'cc:blenderChanged'))
    assert.deepEqual(await r.list(), [], name)
    const no = await r.tool('blender_status')
    assert.deepEqual([no.t, no.reason, B.calls.length], ['refused', 'project', n0], name)
    assert.match(no.text, /다시/)
    const v = await bl.state(id)
    assert.deepEqual([v.files.picked, v.on], ['', true], name)
    // 다시 골라도 이 실행은 못 씀, 다음 메시지부터
    await pickFile(id, v.files.list.find((f) => f.usable).id)
    assert.equal((await r.tool('blender_status')).reason, 'project', name)
    await over(r)
    const q = await begin(id)
    assert.equal((await q.tool('blender_status')).t, 'result', name)
    await over(q)
  }
})
await test('[3B] 보는 도중 파일이 바뀌면 답을 넘기지 않음, 바쁘면 바쁘다고', async () => {
  freshB()
  const dir = folder()
  const file = put(dir, 'a.blend')
  setB(blend(file))
  const id = await roomB(dir)
  const r = await begin(id)
  B.answer = async () => (setB(blend(file, { opens: 1 })), { ok: true, data: { secret: 'NEWFILE' } })
  const no = await r.tool('blender_status')
  assert.deepEqual([no.t, no.reason, /NEWFILE/.test(JSON.stringify(no))], ['refused', 'project', false])
  await over(r)
  setB(blend(file))
  await pickFile(id, (await bl.state(id)).files.list[0].id)
  // 사람이 다른 파일을 고르면 보고 있던 것도 멈춤
  B.answer = null
  setB(blend(file), blend(put(dir, 'b.blend'), { id: 'c2', pid: 2 }))
  const w = await begin(id)
  w.got.length = 0
  let go
  B.answer = () => new Promise((ok) => (go = () => ok({ ok: true, data: {} })))
  const late = w.tool('blender_status')
  await until(() => go, '보는 중')
  await pickFile(id, (await bl.state(id)).files.list.find((f) => f.name === 'b.blend').id)
  await until(() => w.got.some((m) => m.t === 'changed'), '알림')
  go()
  assert.deepEqual(await late.then((x) => [x.reason, /새로 고른 파일/.test(x.text)]), ['project', true])
  await over(w)
  setB(blend(file))
  await pickFile(id, (await bl.state(id)).files.list[0].id)
  const q = await begin(id)
  B.answer = async () => ({ ok: false, why: 'timeout', text: '바빠요' })
  assert.deepEqual(await q.tool('blender_status').then((x) => [x.t, x.reason, /바빠요/.test(x.text)]), ['refused', 'editor-busy', true])
})
await test('[3B] 못 쓰는 파일: 폴더 밖·두 곳에 열림·다른 추가 기능·없어진 파일, 시작할 때 없으면 이유를 방과 AI 에', async () => {
  freshB()
  const dir = folder()
  const out = folder()
  const a = put(dir, 'a.blend')
  const outside = put(out, 'c.blend')
  const bad = {
    밖: [blend(outside)],
    '비슷한 이름의 폴더': [blend(put(`${dir}2`, 'x.blend'))],
    '두 곳': [blend(a), blend(a, { id: 'c2', pid: 2 })],
    '다른 추가 기능': [blend(a, { trusted: false })],
    '없어진 파일': [blend('', { name: 'z.blend' })]
  }
  const id = await roomB(dir)
  for (const [name, list] of Object.entries(bad)) {
    setB(...list)
    const v = await bl.state(id)
    assert.equal(v.files.picked, '', name)
    assert.ok(v.files.text && v.files.list.every((f) => !f.usable && f.text), name)
    for (const f of v.files.list) await assert.rejects(pickFile(id, f.id), undefined, name)
    const r = await begin(id)
    assert.equal(r.run.extTools, undefined, name)
    assert.match(r.options.systemPrompt, /정해지지 않아/)
    await over(r)
  }
  assert.ok(lines(id).some((t) => /이번에는 Blender 없이 진행해요/.test(t)))
  // 여럿이면 사람이 고름, 고른 것을 기억해 다른 파일만 열려 있으면 저절로 고르지 않음
  const b = put(dir, 'b.blend')
  setB(blend(a), blend(b, { id: 'c2', pid: 2 }))
  const id2 = await roomB(dir)
  const v = await bl.state(id2)
  assert.equal(v.files.picked, '')
  await pickFile(id2, v.files.list.find((f) => f.name === 'b.blend').id)
  assert.equal(store.getFile(id2, 'blender'), b)
  // 앞 방의 선택은 다른 방에 안 섞임, 새 방은 켜짐만
  assert.equal((await bl.state(id)).files.picked, '')
  const next = await newRoom(dir)
  assert.deepEqual([store.getRow(next.id, 'blender').on, store.getFile(next.id, 'blender'), (await bl.state(next.id)).files.picked], [true, '', ''])
  // 폴더를 바꾸면 꺼지고 고른 것도 지움
  await call('cc:updateRoom', { ...rooms.getRoom(id2), cwd: out })
  assert.deepEqual([store.getRow(id2, 'blender').on, store.getFile(id2, 'blender')], [false, ''])
  assert.ok(lines(id2).some((t) => /Blender 쓰기도 이전 폴더에서만/.test(t) && !/Unity/.test(t)))
})
await test('[3B] 쓸 파일 목록: 저장한 파일 먼저, 그다음 저장 안 한 파일, 각각 이름순', async () => {
  freshB()
  const dir = folder()
  setB(blend('', { id: 'n' }), blend(put(dir, '나.blend'), { id: 'c1' }), blend('', { id: 'z', name: 'z.blend' }), blend(put(folder(), '가.blend'), { id: 'c2' }), blend(put(dir, '다.blend'), { id: 'c3' }))
  const { id } = await newRoom(dir)
  assert.deepEqual((await bl.state(id)).files.list.map((f) => [f.name, f.saved]), [['가.blend', true], ['나.blend', true], ['다.blend', true], ['', false], ['z.blend', false]])
})
await test('[3B] 앱을 다시 켠 뒤: 전에 쓰던 파일만 저절로, 다른 파일이면 사람이', async () => {
  freshB()
  const dir = folder()
  const [a, b] = [put(dir, 'a.blend'), put(dir, 'b.blend')]
  const { id } = await newRoom(dir)
  store.turnOn(id, 'blender', realpathSync.native(dir), 'project', 'folder')
  store.setFile(id, 'blender', a)
  setB()
  assert.match((await bl.state(id)).files.text, /연결된 Blender/)
  setB(blend(b))
  const v = await bl.state(id)
  assert.equal(v.files.picked, '')
  assert.match(v.files.text, /'a.blend'/)
  setB(blend(a))
  assert.ok((await bl.state(id)).files.picked)
})
await test('[3C] 상한은 매번 승인: 일부 자동은 저장도 안 됨, 이어받기에 상한이 남지 않음, 낮추면 바로 멈춤', async () => {
  freshB()
  const dir = folder()
  setB(blend(put(dir, 'a.blend')))
  const id = await roomB(dir, 'claude', { permission: 'edit' })
  await assert.rejects(bl.setAi(id, 'claude', 'auto'), /잘못된 값/)
  await assert.rejects(bl.setRoom(id, 'auto'), /잘못된 값/)
  // 전에 어떻게든 적혀 있어도 매번 승인까지
  store.setAi('blender', realpathSync.native(dir), 'claude', 'auto')
  setB(blend(put(dir, 'a.blend'), { edit: 'open' }))
  const top = await bl.state(id)
  assert.deepEqual([top.access, top.project.ai.claude, top.why], ['ask', 'ask', ''])
  assert.match(top.accessText, /매번 승인/)
  store.setAi('blender', realpathSync.native(dir), 'claude', 'ask')
  setB(blend(put(dir, 'a.blend')))
  const next = await newRoom(dir, 'claude', { permission: 'edit' })
  assert.deepEqual([store.getRow(next.id, 'blender').level, store.getProject('blender', realpathSync.native(dir)).ai.claude], ['project', 'ask'])
  const copy = (await handoff(id, 'codex')).room
  assert.equal(store.getRow(copy.id, 'blender').on, true)
  assert.ok(['project', 'ask'].includes(store.getRow(copy.id, 'blender').level)) // '보기만'으로 굳지 않음
  assert.ok(lines(next.id).some((t) => /Blender/.test(t)) && !lines(next.id).some((t) => /Unity/.test(t)))
  const r = await begin(id)
  await bl.block(id)
  assert.equal((await r.tool('blender_status')).reason, 'blocked')
  await bl.block(id, false)
  assert.equal((await r.tool('blender_status')).reason, 'lowered')
})
await test('[3B] 목록·연결 테스트·열기·잘못된 값', async () => {
  freshB()
  const dir = folder()
  const id = await roomB(dir)
  const row = async () => (await call('cc:extList', { roomId: id })).find((x) => x.serverId === 'blender')
  assert.deepEqual((await call('cc:extList', { roomId: id })).map((x) => x.serverId).filter((x) => ['unity', 'blender'].includes(x)), ['unity', 'blender'])
  assert.equal((await row()).mark, 'problem')
  setB(blend(put(dir, 'a.blend')))
  assert.deepEqual(await row().then((x) => [x.mark, x.text]), ['on', '이 방: 보기만 · a.blend'])
  assert.deepEqual(await call('cc:extTest', { roomId: id, serverId: 'blender' }), { ok: true, tools: 5, text: '연결됐어요. 열린 파일: a.blend, 물체 3개.' })
  B.answer = async () => ({ ok: true, data: null })
  assert.equal((await call('cc:extTest', { roomId: id, serverId: 'blender' })).ok, false)
  await bl.block(id)
  assert.equal((await call('cc:extTest', { roomId: id, serverId: 'blender' })).ok, false)
  assert.equal((await row()).mark, 'off')
  await bl.block(id, false)
  await bl.setRoom(id, 'off')
  assert.equal((await row()).mark, 'off')
  B.list = []
  B.ready = { state: 'addon', version: '5.3', text: '추가 기능이 필요해요.' }
  assert.equal((await row()).text, '추가 기능이 필요해요.')
  assert.equal((await bl.setRoom(id, 'project')).on, false)
  await call('cc:blenderOpen', { what: 'page' })
  assert.deepEqual(B.opened, ['https://www.blender.org/download/'])
  const target = (await bl.state(id)).target
  const wrong = [
    ['cc:blenderOpen', { what: 'http://x' }], ['cc:blenderOpen', undefined], ['cc:blenderConnect', undefined], ['cc:blenderConnect', { code: 7 }], ['cc:blenderConnect', { code: 'x'.repeat(201) }], ['cc:blenderDisconnect', { id: {} }],
    ['cc:extPickFile', { roomId: id, serverId: 'unity', target: '', file: 'x' }], ['cc:extPickFile', { roomId: id, serverId: 'blender', target: 'C:/other', file: 'x' }], ['cc:extPickFile', { roomId: id, serverId: 'blender', target, file: 'x' }],
    ['cc:extPickFile', { roomId: id, serverId: 'blender', target, file: 'x'.repeat(101) }], ['cc:extPickFile', { roomId: id, serverId: 'blender', target, file: null }], ['cc:extList', { roomId: 'no' }], ['cc:extList', undefined], ['cc:extMenus', { roomId: id, serverId: 'blender' }]
  ]
  for (const [c, q] of wrong) await assert.rejects(async () => call(c, q), undefined, `${c} ${JSON.stringify(q)}`)
  assert.equal(B.codes.length, 0)
})
await test('[3B] 연결 번호는 답·오류·이벤트·기록·방 글 어디에도 안 남음, 한 번에 하나만', async () => {
  freshB()
  const dir = folder()
  const id = await roomB(dir)
  const code = '7QK2M-9XH4T-ABCDE-FGHJK-MNPQR-S'
  const plain = code.replace(/-/g, '')
  const seen = []
  let let1
  const logs = []
  const old = { log: console.log, error: console.error, warn: console.warn }
  for (const k of Object.keys(old)) console[k] = (...a) => logs.push(a)
  try {
    B.connect = () => new Promise((ok) => (let1 = ok))
    const p = call('cc:blenderConnect', { code })
    seen.push(await call('cc:blenderConnect', { code }))
    assert.equal(B.codes.length, 1)
    setB(blend(put(dir, 'a.blend')))
    let1({ ok: true, text: '연결됐어요.' })
    seen.push(await p)
    assert.equal(seen[1].setup.connected.length, 1)
    B.connect = async (c) => { throw new Error(`bad ${c}`) }
    seen.push(await call('cc:blenderConnect', { code }))
    assert.deepEqual(seen.map((x) => x.ok), [false, true, false])
    await sleep(20)
    seen.push(await call('cc:blenderDisconnect', { id: 'c1' }), await call('cc:blenderDisconnect', { id: 'c1' }))
  } finally {
    Object.assign(console, old)
  }
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => db.prepare(`SELECT * FROM "${t.name}"`).all())
  const all = JSON.stringify([seen, sent, tables, logs, lines(id)])
  for (const s of [code, plain, code.toLowerCase(), plain.toLowerCase()]) assert.ok(!all.includes(s))
})
await test('[3B] 직접 길 판정: 여러 이름의 Blender MCP 와 blender 명령', () => {
  for (const [c, a] of [['uvx', ['blender-mcp']], ['uvx.exe', ['mcp-for-blender@latest']], ['python', ['-m', 'blender_mcp.server']], ['cmd', ['/c', 'uvx blender-mcp']], ['C:\\x\\BlenderMCP.exe', []], ['node', ['C:/tools/blender-mcp/index.js']], ['C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe', ['-b']], ['python', ['run.py', '--exe', 'C:\\B\\blender.exe']], ['cmd', ['/c', 'blender -b x']], ['http://localhost:8000/blender/mcp', undefined]]) assert.equal(isBlenderMcp(c, a), true, `${c} ${a}`)
  for (const [c, a] of [['npx', ['-y', '@modelcontextprotocol/server-filesystem', 'D:/work/blender']], ['unity', ['mcp']], ['uvx', ['mcp-server-git']], [undefined, undefined], ['node', ['blender-notes.js']]]) assert.equal(isBlenderMcp(c, a), false, `${c} ${a}`)
  for (const c of ['blender', 'blender -b a.blend --python x.py', '& "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" --python-expr "1"', 'uvx blender-mcp', 'uv run --with x blender-mcp', 'python -m blender_mcp', 'cd x && blender a.blend', 'cmd /c "blender -b"', 'Start-Process blender', 'blender --version --python x.py', 'pip install x; npx mcp-for-blender']) assert.equal(blenderUse(c), 'drives', c)
  for (const c of ['blender --version', 'blender.exe --help']) assert.equal(blenderUse(c), 'safe', c)
  for (const c of ['cd blender', 'ls ./blender', 'cat blender-mcp/README.md', 'git commit -m "blender mcp notes"', 'npm test', 'echo blender']) assert.equal(blenderUse(c), null, c)
})
await test('[3B] 직접 길 막기: 쓰는 프로그램의 것만, 도중에 켜거나 차단해도, 못 끄면 시작 안 함', async () => {
  const hook = (r, tool, input = {}, server) => r.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 'x', ...(server ? { mcp_server: server } : {}) }).then((x) => [x.hookSpecificOutput?.permissionDecision, x.hookSpecificOutput?.permissionDecisionReason ?? ''])
  freshB()
  const dir = project()
  setB(blend(put(dir, 'a.blend')))
  cliServers = [{ name: 'art', config: { command: 'uvx', args: ['blender-mcp'] } }, { name: 'game', config: { command: 'unity', args: ['mcp'] } }, { name: 'docs', config: { command: 'npx', args: ['docs'] } }]
  const { id } = await newRoom(dir)
  for (const a of APPS) await to(a).setRoom(id, 'off')
  await bl.setRoom(id, 'project')
  let r = await begin(id)
  let no = await hook(r, 'Bash', { command: 'blender -b a.blend' })
  assert.equal(no[0], 'deny')
  assert.ok(/Blender/.test(no[1]) && !/Unity/.test(no[1]))
  assert.equal((await hook(r, 'Bash', { command: 'blender --version' }))[0], undefined)
  assert.equal((await hook(r, 'mcp__art__run', {}))[0], 'deny')
  for (const t of ['mcp__game__x', 'mcp__docs__x']) assert.equal((await hook(r, t))[0], undefined, t)
  assert.equal((await hook(r, 'Bash', { command: 'unity mcp' }))[0], undefined)
  // Unity 도 도중에 켬: 이미 물어본 목록에서 Unity 의 것도 막힘, Blender 의 것은 그대로
  await to(UNI).setRoom(id, 'project')
  await until(async () => (await hook(r, 'mcp__game__x'))[0] === 'deny', 'Unity 직접 서버')
  no = await hook(r, 'Bash', { command: 'unity mcp' })
  assert.ok(no[0] === 'deny' && /Unity/.test(no[1]) && !/Blender/.test(no[1]))
  // 껐어도 이 실행이 끝날 때까지는 막힌 채
  await bl.setRoom(id, 'off')
  assert.equal((await hook(r, 'Bash', { command: 'blender -b' }))[0], 'deny')
  await over(r)
  // 아무것도 안 쓰는 방은 그대로, 도중에 Blender 만 차단하면 직접 서버를 가진 실행은 중지
  await to(UNI).setRoom(id, 'off')
  r = await begin(id)
  assert.equal((await hook(r, 'Bash', { command: 'blender -b' }))[0], undefined)
  await bl.block(id)
  await until(() => !core.runs.has(id), '중지')
  assert.ok(lines(id).some((t) => /Blender 연결\(직접 등록한 서버\)/.test(t)))
  await bl.block(id, false)
  // Unity 를 쓰며 시작한 실행: 직접 등록한 Unity 만 있으면 Blender 를 차단해도 중지하지 않음
  cliServers = [cliServers[1]]
  await to(UNI).setRoom(id, 'project')
  r = await begin(id)
  await bl.block(id)
  await sleep(50)
  assert.ok(core.runs.get(id)?.runId === r.run.runId && !r.run.stopping)
  await over(r)
  await bl.block(id, false)
  await to(UNI).setRoom(id, 'off')
  // Codex: 설정의 직접 서버는 끄고 시작, 프로젝트 파일에만 있어 못 끄면 시작하지 않음
  const art = '[mcp_servers.art]\ncommand = "uvx"\nargs = ["blender-mcp"]\n'
  direct = {}
  const c = await roomB(dir, 'codex')
  for (const a of APPS) await to(a).setRoom(c, 'off')
  direct = { codex: (is) => gate.codexDirect(art, [], false, is, 'aihub-tools') }
  r = await begin(c)
  assert.deepEqual([r.options.config.mcp_servers.art.enabled, r.run.extTools.length], [false, 5])
  await over(r)
  direct = { codex: (is) => gate.codexDirect('', [art], false, is, 'aihub-tools') }
  const n0 = started.length
  await runner.startRun(c, '안녕')
  await until(() => !core.runs.size, '끝')
  assert.equal(started.length, n0)
  assert.ok(rooms.listMessages(c).some((m) => /직접 등록된 Blender 연결/.test(m.text)))
})
// $B = 프로그램. 모양은 두 프로그램이 같음
const RUNS = ['Start-Process -Wait $B', 'Start-Process -Wait -NoNewWindow "$B"', 'Start-Process -FilePath:$B', 'Start-Process -File $B', 'saps $B', '& "C:\\Program Files\\X Y\\$B"', '. "C:\\X\\$B"', 'cmd /c start "" /wait $B', 'cmd.exe /d /s /c "start /min $B"', 'cmd /c"$B x"', "Start-Process cmd -ArgumentList '/c $B x'", 'powershell -NoProfile $B', 'powershell -NoProfile "$B x"', 'env -i A=1 $B', 'timeout 30 $B', '/usr/bin/env $B', 'nohup nice -n 10 $B x &', 'for f in *; do $B "$f"; done', 'if true; then $B x; fi', '/c/Program\\ Files/X\\ Y/$B x', '[Diagnostics.Process]::Start("$B")', 'Get-ChildItem | ForEach-Object { $B $_ }', 'ls | xargs $B']
const MAYBE = ['Start-Process -WorkingDirectory C:/x $B', "Start-Process -ArgumentList 'a','b' $B", 'Start-Process -Verb RunAs -FilePath $B', '$exe = "C:\\X\\$B"; & $exe -b', 'cmd /c "\\"C:\\Program Files\\X\\$B\\" -b"', 'python -c "import subprocess; subprocess.run([r\'C:\\X Y\\$B\'])"', 'powershell -c "C:\\X Y\\$B -b"']
const ONLY_WORDS = ['cd $B', 'ls ./$B', 'dir "C:\\X\\$B"', 'git commit -m "$B 정리"', 'echo $B']
await test('[3B 검토 3] 실행기 옵션·따옴표·cmd start·& 로 감싸도 직접 실행으로 봄, 확실치 않으면 카드 (Blender·Unity)', async () => {
  const at = (list, b) => list.map((c) => c.replaceAll('$B', b))
  for (const c of at(RUNS, 'blender.exe')) assert.equal(blenderUse(c), 'drives', c)
  for (const c of at(RUNS, 'unity.exe')) assert.equal(unityCore.unityUse(c), 'unsure', c)
  for (const c of at(RUNS.filter((c) => !/^[&.] |::Start/.test(c)), 'unity.exe mcp')) assert.equal(unityCore.unityUse(c), 'drives', c)
  for (const c of at(MAYBE, 'blender.exe')) assert.ok(['drives', 'unsure'].includes(blenderUse(c)), c)
  for (const c of at(MAYBE, 'unity.exe')) assert.ok(['drives', 'unsure'].includes(unityCore.unityUse(c)), c)
  for (const c of at(ONLY_WORDS, 'blender')) assert.equal(blenderUse(c), null, c)
  for (const c of at(ONLY_WORDS, 'unity')) assert.equal(unityCore.unityUse(c), null, c)
  for (const c of ['Start-Process -Wait blender-mcp', 'cmd /c start uvx blender-mcp', "Start-Process uvx -ArgumentList 'blender-mcp'"]) assert.equal(blenderUse(c), 'drives', c)
  // 확실치 않은 것: 쓰는 방은 허용 규칙이 있어도 카드, 차단한 방은 거절
  freshB()
  const dir = folder()
  setB(blend(put(dir, 'a.blend')))
  const id = await roomB(dir)
  const r = await begin(id)
  const hook = async (command) => (await r.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command }, tool_use_id: 'x' })).hookSpecificOutput ?? {}
  assert.equal((await hook('Start-Process -Wait blender.exe')).permissionDecision, 'deny')
  const card = await hook('Start-Process -WorkingDirectory C:/x blender.exe')
  assert.deepEqual([card.permissionDecision, card.permissionDecisionReason], ['ask', 'Blender 명령'])
  await bl.block(id)
  assert.equal((await hook('Start-Process -WorkingDirectory C:/x blender.exe')).permissionDecision, 'deny')
})
await test('[3B 재검토 1] 앞의 안전한 명령이 뒤의 실행을 가리지 않음: 조각마다 보고 가장 엄한 것, 안전은 명령 전체가 그 하나일 때만', () => {
  for (const [p, use, ok] of [['blender', blenderUse, '--version'], ['unity', unityCore.unityUse, 'status']]) {
    const x = `${p}.exe`
    for (const c of [`${p} ${ok}`, `${x} --help`, `"C:/A B/${x}" ${ok}`, `${p} --version 2>&1`]) assert.equal(use(c), 'safe', c)
    // 숨은 실행은 옵션 값이 무엇이든
    for (const tail of [`Start-Process -WorkingDirectory . -Wait ${x}`, `Start-Process -ArgumentList do -Wait ${x}`, `Start-Process -WorkingDirectory ! ${x}`, `cmd /c "\\"C:\\X Y\\${x}\\" -b"`, `python -c "import subprocess; subprocess.run([r'C:\\X Y\\${x}'])"`])
      for (const c of [tail, `${x} ${ok}; ${tail}`, `${tail}; ${x} ${ok}`, `${x} --help && ${tail}`, `${x} ${ok}\n${tail}`]) assert.ok(['unsure', 'drives'].includes(use(c)), c)
    for (const c of [`cmd /c ${p} ${ok}`, `${p} ${ok}; ${p} ${ok}`, `cd x && ${p} ${ok}`, `echo "$(${p} x)"`, 'echo `' + p + ' x`']) assert.ok(['unsure', 'drives'].includes(use(c)), c)
    // 그 프로그램과 상관없는 조각은 그대로
    assert.equal(use('npm test; git status'), null)
  }
  assert.equal(blenderUse('blender --version; blender -b x'), 'drives')
  assert.equal(unityCore.unityUse('unity status; unity mcp'), 'drives')
})
await test('[3B 4차 검토] 끼워 넣기·넘기기가 있으면 폴더·읽기 예외를 주지 않음', async () => {
  const { useOf } = await import('../src/main/extTools/servers/unityCore.ts')
  for (const name of ['blender', 'unity']) {
    for (const c of [
      `Write-Host "C:\\$(${name}.exe -b demo.blend)"`,
      `echo $'it\\'s'; ${name}.exe -b demo.blend # '`,
      `"\${BIN:-${name}.exe}" -b demo.blend`,
      `bash -c $'${name}.exe\\t-b demo.blend'`,
      `printf '${name}\\t-b x' | bash`,
      `cat x/${name}/y | sh`
    ]) assert.ok(['unsure', 'drives'].includes(useOf(c, name, () => null)), c)
    for (const c of [`rg 'foo$' ${name}/src`, `ls "${name} Project"`, `cd ${name}/Assets`, 'git status', 'npm run build', 'echo $HOME']) assert.equal(useOf(c, name, () => null), null, c)
  }
})
await test('[3B 3차 검토] 이름이 나오면 최소 카드: 증명된 것만 뺌 (Blender·Unity)', () => {
  for (const [p, P, use, ok] of [['blender', 'Blender', blenderUse, '--version'], ['unity', 'Unity', unityCore.unityUse, 'status']]) {
    const x = `${p}.exe`
    const least = (c) => assert.ok(['unsure', 'drives'].includes(use(c)), `${use(c)}: ${c}`)
    // 세 번의 검토에 나온 재현
    for (const c of [`Start-Process -Wait ${x}`, `${x} --version; Start-Process -WorkingDirectory . -Wait ${x}`, `foo x ${'start x '.repeat(30)}${x}`, `# user's file\n${x} -b demo.blend`, `command ${x} -b demo.blend`]) least(c)
    // 앞에 무엇이 와도, 어디에 있어도
    for (const w of ['command', 'command -p', 'exec', 'exec -a x', 'builtin', 'builtin command', 'nice', 'nice -n 5', 'nohup', 'winpty', 'time', 'env', 'busybox', 'sudo -u me', 'setsid', 'coproc', 'conhost', 'explorer', 'rundll32 x,y', 'my-own-runner --flag v', 'find . -exec', 'npm start']) for (const n of [p, x, P, `C:/A/${x}`, `"C:\\A B\\${P}.exe"`]) least(`${w} ${n} -b a`)
    for (const c of [`<# it's #>\n${x} -b`, `ls # don't\n${x}`, `echo 'a\n${x} -b`, `@'\nit's\n'@\n${x} -b`, `echo “a\n${x} -b\n”`, `$x = '${p}'; & $x`, `& ('${p.slice(0, 2)}' + '${p.slice(2)}') -b`, `${p.slice(0, 2)}''${p.slice(2)} -b`, `x ${p.slice(0, 2)}\\${p.slice(2)} -b`, `x ${p.slice(0, 2)}\`${p.slice(2)} -b`, `x ${p.slice(0, 2)}^${p.slice(2)} -b`, `cat a.txt | grep ${p}`, `cd ${p} && npm test`, `command uvx ${p}-mcp`, `# it's\nuvx mcp-for-${p}`, `x\\"${x}\\" -b`]) least(c)
    // 안전 예외도 그 하나뿐일 때만
    for (const c of [`${p} ${ok} # it's\nStart-Process ${x}`, `${p} ${ok} "$(${p} x)"`, `${p} ${ok} \`${p} x\``, `${p} ${ok} > a.txt`, `${p} ${ok} | sh`]) least(c)
    for (const c of [`${p} ${ok}`, `& "C:\\A B\\${x}" ${ok}`]) assert.equal(use(c), 'safe', c)
    // 읽는 명령이라도 다른 것을 실행하게 하면
    for (const c of [`rg --pre ${p} x`, `rg --p're' ${p} x`, `git grep -O${p} x`, `git grep --open-files-in-pager=${p} x`, `git grep --op=${p} x`, `git -c core.pager=${p} log`, `git bisect run ${p}`, `git rebase --exec ${p}`, `find . -name a -exec ${p} {} +`, `ls ${p}; x`, `ls "$(${p})"`, `ls ${p} & x`, `ls ${p} > a`]) least(c)
    // 무해한 것: 카드 없음
    for (const c of ['git status', 'npm run build', `rg ${P} src`, `rg "${p}|x" src`, `rg '${p}\\.exe|x' src`, `ls "${P} Project"`, 'dotnet build Foo.sln', `git commit -m "${P} command 정리"`, `git log -- ${P}`, `cat docs/${p}`, `cd ${P}`, `command -v ${p}`, `Get-Command ${p}`, `where.exe ${p}`,
      `cd ${P}/Assets && npm test`, `cp a.txt C:\\Work\\${P}\\a.txt; ls`, 'cd C:/x/AIHub-UnityTest && npm test', 'python tool.py robot.blend', 'cp Main.unity b/ && ls', `node ${p}.config.js; ls`, `npm run ${p}-build`, `node my-${p}.js`, `mkdir ${p}s`, `pip show ${p}_kit; ls`]) assert.equal(use(c), null, c)
  }
})
await test('[3B 재검토 2] 아주 길거나 겹친 명령도 한 번만 훑음: 앱이 멈추지 않음', () => {
  const N = 99_000 // 이보다 길면(10만) 뜯어 보지 않음
  const fill = (s, n = N) => s.repeat(Math.ceil(n / s.length))
  const quick = (use, c, what) => {
    let best = Infinity
    let got
    for (let i = 0; i < 5 && best > 200; i++) {
      const t = performance.now()
      got = use(c)
      best = Math.min(best, performance.now() - t)
    }
    assert.ok(best < 200, `${what}: ${Math.round(best)} ms`)
    return got
  }
  for (const [p, use] of [['blender', blenderUse], ['unity', unityCore.unityUse]]) {
    for (const n of [30, 500, 10_000]) {
      const w = quick(use, `foo x ${fill('start x ', n * 8 - 200)}${p}.exe`, `${p} start x ${n}번`)
      assert.ok(['unsure', 'drives'].includes(w), String(n))
      assert.ok(quick(use, `${fill('cmd /c ', n * 7)}${p}.exe x`, `${p} cmd /c ${n}번`))
    }
    for (const s of ['a', 'a ', '"a" ', "'a'", '$', '$x', '+', '"+', '-O', '.', '\\a', '; ', ', ', '/', '\\', '\\ ', ']', '[', '"', "'", '" ', '`', '$(', '(', '=', 'a=', '= ', '-c ', '/c', '/c ', '-', 'exec', 'exec ', 'powershell ', 'powershell "a b" ', `${p} `, `${p}/`, `${p}.exe `, `${p}-mcp `, `x ${p} `, `"${p} x" `, `cmd "/c ${p}" `, '\n'])
      for (const c of [fill(s), `${fill(s)}x`, `start ${fill(s)} ${p}.exe`, `cmd /c "${fill(s.replaceAll('"', '') || 'b')}"`]) quick(use, c, `${p} ${JSON.stringify(s)}`)
    assert.deepEqual([quick(use, fill('a ', 3e6) + p, '아주 긴 것'), quick(use, fill('a ', 3e6), '아주 긴 것')], ['unsure', null])
    // 정해 둔 깊이보다 깊으면 확실치 않음
    assert.ok(use(`/c/c/c/c/c/c/c${p} x`))
  }
})
await test('[3B 검토 5] 대소문자를 구분하는 폴더: 형제 폴더 game 의 파일은 Game 방의 것이 아님', async () => {
  freshB()
  const [A, B2] = twins()
  const other = put(B2, 'sub/a.blend')
  setB(blend(other))
  const id = await roomB(A)
  const v = await bl.state(id)
  assert.deepEqual([v.files.picked, v.files.list[0].usable, v.files.list[0].place], ['', false, ''])
  await assert.rejects(pickFile(id, v.files.list[0].id), /폴더 밖/)
  // 두 폴더의 같은 이름 파일은 같은 파일이 아님
  setB(blend(other), blend(put(A, 'sub/a.blend'), { id: 'c2', pid: 2 }))
  const both = (await bl.state(id)).files
  assert.deepEqual(both.list.map((f) => f.usable).sort(), [false, true])
  assert.equal(both.picked, both.list.find((f) => f.usable).id)
})
await test('[3B 검토 6] 다른 이름으로 저장했다가 되돌아와도 전의 선택은 되살아나지 않음', async () => {
  for (const opens of [[0, 1, 2], [0, 0, 0]]) { // 번호가 안 올라도
    freshB()
    const dir = folder()
    const [a, b] = [put(dir, 'a.blend'), put(dir, 'b.blend')]
    setB(blend(a, { opens: opens[0] }))
    const id = await roomB(dir)
    const r = await begin(id)
    assert.equal((await r.tool('blender_status')).t, 'result')
    setB(blend(b, { opens: opens[1] }))
    setB(blend(a, { opens: opens[2] }))
    assert.equal((await r.tool('blender_status')).reason, 'project')
    const v = await bl.state(id)
    assert.equal(v.files.picked, '')
    await over(r)
    await pickFile(id, v.files.list[0].id)
    assert.ok((await bl.state(id)).files.picked)
  }
})
await test('[3B] 0030 까지의 자료에 0031: 전과 같고 파일 칸만 비어 있음', () => {
  const old = openMemory()
  migrate(old, '0000', '0031')
  old.exec("INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, effort, model_slug, allowed_tools, created_at, updated_at) VALUES ('r', 'claude', 'x', 'C:/g', 'default', 'ask', 'default', '', '[]', 1, 1)")
  old.exec("INSERT INTO ext_rooms (room_id, server_id, on_off, blocked, project, level) VALUES ('r', 'unity', 1, 0, 'C:/g', 'read')")
  old.exec("INSERT INTO ext_calls (at, room_id, run_id, ai, server_id, project, tool, kind, decision, outcome, reason, ms) VALUES (1, 'r', 'r', 'Claude', 'unity', 'C:/g', 'editor_status', 'read', 'auto', 'ok', '', 1)")
  const dump = () => ['ext_rooms', 'ext_calls'].map((t) => old.prepare(`SELECT * FROM ${t}`).all().map(({ file, ...x }) => (assert.ok(!file), { ...x })))
  const before = dump()
  migrate(old, '0031', '0032')
  assert.deepEqual(dump(), before)
  assert.equal(old.prepare('SELECT file FROM ext_rooms').get().file, '')
})

// ---------- 3C Blender 바꾸기 ----------
const open = (file, more = {}) => blend(file, { edit: 'open', ...more })
const MOVE = ['blender_set_transform', { name: 'Cube', location: [1, 2, 3.25] }]
const BC = ['blender_create_object', 'blender_set_transform', 'blender_set_color', 'blender_export_fbx']
/** 바꿀 수 있는 방 하나와 도는 실행 */
const changing = async (engine = 'claude', more = engine === 'codex' ? { permission: 'edit' } : {}) => {
  freshB()
  const dir = folder()
  const file = put(dir, 'robot.blend')
  setB(open(file))
  const id = await roomB(dir, engine, more)
  return { dir, file, id, r: await begin(id) }
}
const lastCall = (id) => ({ ...db.prepare('SELECT decision, outcome, reason FROM ext_calls WHERE room_id = ? ORDER BY id DESC').get(id) })

await test('[3C] 열린 연결이면 도구 아홉, 카드는 계획의 전 → 후, 승인하면 그 계획 그대로 한 번', async () => {
  for (const engine of ['claude', 'codex']) {
    const { file, id, r } = await changing(engine)
    const v = await bl.state(id)
    assert.deepEqual([v.access, v.max, v.files.list[0].edit], ['ask', 'ask', 'open'])
    assert.deepEqual(await r.list(), [...BT, ...BC])
    if (engine === 'claude') assert.ok(/승인 카드가 떠요/.test(r.options.systemPrompt) && !/지금은 보기만/.test(r.options.systemPrompt))
    B.plan = (op, args) => ({ ok: true, plan: { ...planOf(op, args), before: { location: [0, 0.5, 0] } } })
    const p = r.tool(...MOVE)
    const rid = await waitCard(r, BL)
    const { ext: card, kind } = r.run.pending.get(rid).request
    assert.deepEqual([kind, card.program, card.action, card.scene, card.why], ['external', 'Blender', 'Blender 물체 옮기기·돌리기·크기', '', undefined])
    assert.deepEqual(card.values, [{ label: '파일', value: '「robot.blend」' }, { label: '물체', value: '「Cube」' }, { label: '장면', value: '「Scene」' }, { label: '위치', value: '0, 0.5, 0 → 1, 2, 3.25' }])
    assert.equal(B.runs.length, 0)
    r.allow(rid)
    const got = await p
    assert.deepEqual([got.t, !!got.isError], ['result', false])
    assert.match(got.text, /승인한 대로 바꿨어요.*「Cube」/)
    assert.deepEqual(B.runs, [['c1', { ...planOf('set_transform', MOVE[1]), before: { location: [0, 0.5, 0] } }, { file, opens: 0 }]])
    for (const [, , , target] of B.plans) assert.deepEqual(target, { file, opens: 0 })
    assert.deepEqual(lastCall(id), { decision: 'allowed', outcome: 'ok', reason: '' })
    assert.equal(B.calls.length, 0) // 바꾸기는 보기 길로 가지 않음
    await over(r)
  }
})
await test('[3C] 카드 글: 만들기·색, 없던 것은 없음, 모르는 칸도 숨기지 않음, 숨은 글자는 드러냄', async () => {
  const card = bModules.blender.planCard
  const rows = (p) => card('a.blend', p).map((x) => `${x.label}=${x.value}`)
  assert.deepEqual(rows({ ...planOf('create_object', { kind: 'cube', name: '상자', location: [0, 0, 1] }) }), ['파일=「a.blend」', '물체=「상자」', '장면=「Scene」', '들어갈 모음=「Collection」', '종류=정육면체', '위치=0, 0, 1'])
  assert.deepEqual(rows({ op: 'set_color', before: { material: '나무', color: null }, after: { color: [1, 0, 0.5] }, names: { object: 'Cube', material: 'AIHub_Cube' }, mark: '' }), ['파일=「a.blend」', '물체=「Cube」', '재질=「나무」 → 「AIHub_Cube」', '색(빨강, 초록, 파랑 0~1)=없음 → 1, 0, 0.5', '원래 재질=지우지 않고 파일에 남겨요'])
  assert.deepEqual(rows({ op: 'set_transform', before: { x: 1 }, after: { x: 2, y: true }, names: { object: 'a\u202eb' }, mark: '' }).slice(1), ['물체=「a\\u{202e}b」', 'x=1 → 2', 'y=true'])
  assert.ok(rows({ op: 'set_transform', before: {}, after: {}, names: { object: '{after}$&' }, mark: '' })[1].includes('{after}$&'))
})
await test('[3C] 보기만이 된 이유에 Unity 가 아니라 Blender, 늦은 승인을 기다리라는 안내는 바꿀 수 있는 Codex 에만', async () => {
  const { id, r } = await changing()
  await bl.setRoom(id, 'read')
  const no = await r.tool(...MOVE)
  assert.ok(/Blender/.test(no.text) && !/Unity/.test(no.text), no.text)
  await over(r)
  for (const [engine, use, want] of [['codex', 'project', true], ['codex', 'read', false], ['claude', 'project', false]]) {
    const x = await changing(engine)
    await over(x.r)
    await bl.setRoom(x.id, use)
    const run = Object.assign(core.newRun(x.id, engine), { human: true })
    core.runs.set(x.id, run)
    ext.extBegin(run, rooms.getRoom(x.id))
    const plan = await ext.planExt(run, rooms.getRoom(x.id))
    assert.equal(/cell_id 로 wait/.test(plan.ext.lead), want, `${engine} ${use}`)
    core.runs.delete(x.id)
  }
})
await test('[3C] 이름이 같은 두 파일은 카드에서 폴더로 구별됨', async () => {
  freshB()
  const dir = folder()
  const [one, two] = ['원본', '연습'].map((d, i) => open(put(dir, join(d, 'robot.blend')), { id: `c${i + 1}`, pid: i + 1 }))
  setB(one, two)
  const id = await roomB(dir)
  const v = await bl.state(id)
  await pickFile(id, v.files.list.find((f) => f.place === '연습').id)
  const r = await begin(id)
  const p = r.tool(...MOVE)
  const rid = await waitCard(r, BL)
  assert.equal(r.run.pending.get(rid).request.ext.values[0].value, `「${join('연습', 'robot.blend')}」`)
  r.allow(rid)
  await p
  assert.equal(B.runs[0][2].file, two.file)
  await over(r)
})
await test('[3C] 프로그램이 잠깐 막힌 사이 낮췄다 올린 권한도 이번 실행에서는 돌아오지 않음', async () => {
  for (const [down, up] of [[(id) => bl.setAi(id, 'claude', 'read'), (id) => bl.setAi(id, 'claude', 'ask')], [(id) => bl.setRoom(id, 'read'), (id) => bl.setRoom(id, 'ask')]]) {
    const { file, id, r } = await changing()
    const p = r.tool(...MOVE)
    await waitCard(r, BL)
    B.list = [blend(file)] // 알림 없이 막힘 (경로·지문을 잠깐 못 읽는 것과 같음)
    await down(id)
    await up(id)
    B.list = [open(file)]
    assert.equal((await p).t, 'refused')
    assert.deepEqual([(await r.tool(...MOVE)).reason, B.runs.length], ['read-only', 0])
    await over(r)
  }
})
await test('[3C] 조건을 하나씩 어기면 보기만: 도구도 없고, 불러도 계획조차 안 물음, 이유가 보임', async () => {
  const link = (to) => {
    const at = join(TMP, `l${++nth}`)
    symlinkSync(to, at, 'junction')
    return at
  }
  const cases = {
    '확인 전': [{ edit: 'view' }, /바꾸기 준비/],
    '확인 중': [{ edit: 'checking' }, /끝나지 않았/],
    '한쪽만 누름': [{ edit: 'waiting' }, /끝나지 않았/],
    '추가 기능이 방 폴더 안': [(dir) => (mkdirSync(join(dir, 'x')), { addonDir: join(dir, 'x') }), /겹쳐서/],
    '추가 기능이 링크 너머 방 폴더': [(dir) => ({ addonDir: link(dir) }), /겹쳐서/],
    '방 폴더가 추가 기능 안': [(dir) => ({ addonDir: dirname(dir) }), /겹쳐서/],
    'Blender 설정 폴더와 겹침': [(dir) => ((process.env.BLENDER_USER_RESOURCES = join(dir, 'not-there-yet')), {}), /겹쳐서/],
    '추가 기능 위치를 모름': [{ addonDir: 'relative' }, /실제 위치를 확인하지 못해/]
  }
  for (const [name, [more, why]] of Object.entries(cases)) {
    freshB()
    const dir = folder()
    const file = put(dir, 'a.blend')
    setB(open(file, typeof more === 'function' ? more(dir) : more))
    const id = await roomB(dir)
    const v = await bl.state(id)
    assert.deepEqual([v.access, v.why, !!v.files.picked], ['read', 'program', true], name)
    assert.match(v.accessText, why, name)
    const r = await begin(id)
    assert.deepEqual(await r.list(), BT, name)
    assert.match(r.options.systemPrompt, why, name)
    const no = await r.tool(...MOVE)
    assert.deepEqual([no.reason, B.plans.length, B.runs.length], ['read-only', 0, 0], name)
    assert.match(no.text, why, name)
    assert.equal((await r.tool('blender_status')).t, 'result', name)
    await over(r)
  }
  // 앱 자료 폴더 안의 방
  freshB()
  const mine = join(USERDATA, `r${++nth}`)
  setB(open(put(mine, 'a.blend')))
  assert.match((await bl.state(await roomB(mine))).accessText, /겹쳐서/)
  // 저장 안 한 파일
  freshB()
  setB(open(''))
  const id = await roomB(folder())
  await pickFile(id, (await bl.state(id)).files.list[0].id)
  assert.match((await bl.state(id)).accessText, /저장하지 않은 파일/)
  assert.equal((await (await begin(id)).tool(...MOVE)).reason, 'read-only')
  // 다른 추가 기능: 보기도 안 됨
  freshB()
  const d2 = folder()
  setB(open(put(d2, 'a.blend'), { trusted: false }))
  const v = await bl.state(await roomB(d2))
  assert.deepEqual([v.files.picked, v.access], ['', 'read'])
})
await test('[3C] 방·AI 쪽에서 보기만인 것도 그대로, 이유는 둘 다', async () => {
  for (const [name, set] of Object.entries({
    '방 권한': async (id) => update(id, { permission: 'read' }),
    '이 방에서 보기만': async (id) => bl.setRoom(id, 'read'),
    'AI 권한': async (id) => bl.setAi(id, 'claude', 'read')
  })) {
    freshB()
    const dir = folder()
    const file = put(dir, 'a.blend')
    setB(open(file))
    const id = await roomB(dir)
    await set(id)
    const r = await begin(id)
    assert.deepEqual(await r.list(), BT, name)
    assert.equal((await r.tool(...MOVE)).reason, 'read-only', name)
    await over(r)
    setB(blend(file))
    assert.match((await bl.state(id)).accessText, /바꾸기 준비.* 그리고 /, name)
  }
  // 계획 승인 전
  const { r } = await changing()
  r.run.planMode = true
  assert.deepEqual([(await r.tool(...MOVE)).reason, B.plans.length], ['read-only', 0])
  // Antigravity 방은 켤 수도 없음
  const { id } = await newRoom(folder(), 'antigravity')
  assert.equal((await bl.state(id)).access, 'none')
})
await test('[3C] 카드가 뜬 사이 풀리면 카드를 거두고, 되돌려도 이 실행은 못 함', async () => {
  const cases = {
    '바꾸기가 풀림': [({ file }) => setB(blend(file)), 'lowered', ({ file }) => setB(open(file))],
    끊김: [() => setB(), 'project', ({ file }) => setB(open(file))],
    '파일을 다시 엶': [({ file }) => setB(open(file, { opens: 1 })), 'project', ({ file }) => setB(open(file))],
    '다른 추가 기능': [({ file }) => setB(open(file, { trusted: false })), 'project', ({ file }) => setB(open(file))],
    '추가 기능 폴더가 겹침': [({ file, dir }) => setB(open(file, { addonDir: dir })), 'lowered', ({ file }) => setB(open(file))],
    차단: [({ id }) => bl.block(id), 'lowered', ({ id }) => bl.block(id, false)],
    '모든 방 멈춤': [({ id }) => bl.pause(id), 'lowered', ({ id }) => bl.pause(id, false)],
    '이 방에서 보기만': [({ id }) => bl.setRoom(id, 'read'), 'lowered', ({ id }) => bl.setRoom(id, 'project')],
    'AI 권한': [({ id }) => bl.setAi(id, 'claude', 'read'), 'lowered', ({ id }) => bl.setAi(id, 'claude', 'ask')],
    '방 권한': [({ id }) => update(id, { permission: 'read' }), 'lowered', ({ id }) => update(id, { permission: 'ask' })]
  }
  for (const [name, [down, , up]] of Object.entries(cases)) {
    const x = await changing()
    const p = x.r.tool(...MOVE)
    await waitCard(x.r, BL)
    await down(x)
    assert.equal(cardOf(x.r, BL), undefined, name)
    assert.equal((await p).t, 'refused', name)
    await up(x)
    assert.equal((await x.r.tool(...MOVE)).t, 'refused', name)
    assert.equal(B.runs.length, 0, name)
    assert.ok(!cardOf(x.r, BL), name)
    await over(x.r)
  }
  // 다른 파일을 고름
  const x = await changing()
  setB(open(x.file), open(put(x.dir, 'b.blend'), { id: 'c2', pid: 2 }))
  const p = x.r.tool(...MOVE)
  await waitCard(x.r, BL)
  await pickFile(x.id, (await bl.state(x.id)).files.list.find((f) => f.name === 'b.blend').id)
  assert.deepEqual([cardOf(x.r, BL), (await p).t, B.runs.length], [undefined, 'refused', 0])
})
await test('[3C] 알림 없이 바뀐 것도 보내기 직전에 봄: 설정 폴더·파일의 실제 위치·바꾸기 상태', async () => {
  const cases = {
    '설정 폴더가 겹치게 됨': ({ dir }) => (process.env.BLENDER_USER_RESOURCES = dir),
    '파일이 없어짐': ({ file }) => rmSync(file),
    '파일의 폴더가 밖을 가리킴': ({ dir }) => {
      const out = folder()
      put(out, 'robot.blend')
      renameSync(join(dir, 'art'), join(dir, 'old'))
      symlinkSync(out, join(dir, 'art'), 'junction')
    },
    '바꾸기가 풀림': ({ file }) => (B.list = [blend(file)]),
    '연결이 없어짐': () => (B.list = [])
  }
  for (const [name, f] of Object.entries(cases)) {
    freshB()
    const dir = folder()
    const file = put(dir, 'art/robot.blend')
    setB(open(file))
    const id = await roomB(dir)
    const r = await begin(id)
    const p = r.tool(...MOVE)
    const rid = await waitCard(r, BL)
    f({ dir, file })
    r.allow(rid)
    const no = await p
    assert.deepEqual([no.t, B.runs.length, B.plans.length], ['refused', 0, 1], `${name} ${JSON.stringify(no)}`)
    await over(r)
  }
  // 계획을 다시 묻는 동안 풀림
  const x = await changing()
  let asked = 0
  B.plan = async (op, args) => (++asked === 2 && (B.list = [blend(x.file)]), { ok: true, plan: planOf(op, args) })
  const p = x.r.tool(...MOVE)
  x.r.allow(await waitCard(x.r, BL))
  assert.deepEqual([(await p).reason, B.runs.length], ['read-only', 0])
})
await test('[3C] 승인한 계획과 한 곳이라도 다르면 보내지 않음, 다시 물은 값을 보내지도 않음', async () => {
  const differ = {
    지문: (p) => ({ ...p, mark: 'b'.repeat(64) }),
    전: (p) => ({ ...p, before: { location: [9, 0, 0] } }),
    후: (p) => ({ ...p, after: { location: [1, 2, 3.26] } }),
    이름: (p) => ({ ...p, names: { object: 'Cube.001' } }),
    덧붙음: (p) => ({ ...p, more: 1 })
  }
  for (const [name, f] of Object.entries(differ)) {
    const { id, r } = await changing()
    let k = 0
    B.plan = (op, args) => ({ ok: true, plan: k++ ? f(planOf(op, args)) : planOf(op, args) })
    const p = r.tool(...MOVE)
    r.allow(await waitCard(r, BL))
    assert.deepEqual([(await p).reason, B.runs.length], ['changed-meanwhile', 0], name)
    assert.deepEqual(lastCall(id), { decision: 'refused', outcome: '', reason: 'changed-meanwhile' }, name)
    await over(r)
  }
  // 다시 물으니 거절
  const { r } = await changing()
  let k = 0
  B.plan = (op, args) => (k++ ? { ok: false, why: 'not-object-mode', text: '편집 모드예요' } : { ok: true, plan: planOf(op, args) })
  const p = r.tool(...MOVE)
  r.allow(await waitCard(r, BL))
  const no = await p
  assert.deepEqual([no.reason, /편집 모드예요/.test(no.text), B.runs.length], ['editor-busy', true, 0])
  // 카드가 뜬 뒤 그 계획을 누가 고쳐도 카드의 것이 감
  const y = await changing()
  let first
  B.plan = (op, args) => {
    const plan = planOf(op, args)
    first ??= plan
    return { ok: true, plan }
  }
  const q = y.r.tool(...MOVE)
  const rid = await waitCard(y.r, BL)
  first.after.location = [7, 7, 7]
  y.r.allow(rid)
  await q
  assert.deepEqual(B.runs[0][1].after, { location: [1, 2, 3.25] })
})
await test('[3C] 처음부터 계획이 안 되면 카드 없이 이유, 거절하면 안 보냄, 틀린 값은 묻지도 않음', async () => {
  const { r } = await changing()
  for (const [why, reason] of [['no-object', 'target'], ['locked', 'target'], ['rendering', 'editor-busy'], ['timeout', 'editor-busy'], ['gone', 'not-connected'], ['뭔지 모름', 'target']]) {
    B.plan = () => ({ ok: false, why, text: `이유 ${why}` })
    const no = await r.tool(...MOVE)
    assert.deepEqual([no.reason, no.text.includes(`이유 ${why}`), cardOf(r, BL)], [reason, true, undefined])
  }
  B.plan = () => ({ ok: true, plan: null })
  assert.equal((await r.tool(...MOVE)).reason, 'target')
  B.plan = null
  const n0 = B.plans.length
  for (const args of [{ name: 'Cube' }, { name: 'Cube', location: [1, 2] }, { name: 'Cube', location: [1, 2, 3], mark: 'x' }]) assert.equal((await r.tool('blender_set_transform', args)).reason, 'bad-args')
  assert.equal(B.plans.length, n0)
  const p = r.tool(...MOVE)
  runner.answerPermission(r.run.roomId, await waitCard(r, BL), 'deny', true)
  assert.deepEqual([(await p).reason, B.runs.length], ['denied', 0])
})
await test('[3C] 결과를 모르면 확인 필요, 다시 보내지 않음. 분명히 안 한 것만 거절', async () => {
  const unsure = {
    모름: () => ({ ok: false, why: 'unsure', text: 'x' }),
    '늦은 답': () => ({ ok: false, why: 'timeout', text: 'x' }),
    실패: () => ({ ok: false, why: 'failed', text: 'x' }),
    '모르는 이유': () => ({ ok: false, why: 'toString', text: 'x' }),
    오류: () => { throw new Error('x') },
    '다른 물체라고 함': () => ({ ok: true, data: { done: true, op: 'set_transform', object: 'Other' } }),
    '했다는 말이 없음': () => ({ ok: true, data: null })
  }
  for (const [name, f] of Object.entries(unsure)) {
    const { id, r } = await changing()
    B.run = f
    const p = r.tool(...MOVE)
    r.allow(await waitCard(r, BL))
    const got = await p
    assert.deepEqual([got.t, got.isError, B.runs.length], ['result', true, 1], name)
    assert.match(got.text, /다시 보내지 말고/, name)
    assert.deepEqual(lastCall(id), { decision: 'allowed', outcome: 'unsure', reason: '' }, name)
    assert.equal((await bl.calls(id))[0].result, 'unsure')
    // 그다음 요청은 지금 상태를 새로 물은 카드로
    B.run = null
    const q = r.tool(...MOVE)
    r.allow(await waitCard(r, BL))
    assert.deepEqual([(await q).isError ?? false, B.runs.length], [false, 2], name)
    await over(r)
  }
  for (const why of ['stale', 'moved', 'not-open', 'late', 'busy', 'locked']) {
    const { id, r } = await changing()
    B.run = () => ({ ok: false, why, text: `이유 ${why}` })
    const p = r.tool(...MOVE)
    r.allow(await waitCard(r, BL))
    const no = await p
    assert.deepEqual([no.t, no.text.includes(`이유 ${why}`), B.runs.length, lastCall(id).decision], ['refused', true, 1, 'refused'], why)
    await over(r)
  }
  // 보낸 뒤에 멈추거나 차단해도 결과는 끝까지 기다려 적음
  const { id, r } = await changing()
  let go
  B.run = (plan) => new Promise((ok) => (go = () => ok({ ok: true, data: { done: true, op: plan.op, ...plan.names } })))
  void r.tool(...MOVE)
  r.allow(await waitCard(r, BL))
  await until(() => go, '보냄')
  await bl.block(id)
  go()
  await until(() => lastCall(id).outcome === 'ok', '기록')
})
await test('[3C] 같은 파일은 한 방만 바꾸고, 다른 방 화면에 누가 바꾸는지 보임. 다른 파일은 상관없음', async () => {
  freshB()
  const dir = folder()
  const [a, b] = [put(dir, 'a.blend'), put(dir, 'b.blend')]
  setB(open(a), open(b, { id: 'c2', pid: 2 }))
  const ids = []
  for (const name of ['a.blend', 'a.blend', 'b.blend']) {
    const id = await roomB(dir)
    await pickFile(id, (await bl.state(id)).files.list.find((f) => f.name === name).id)
    ids.push(id)
  }
  await update(ids[0], { name: '첫 방' })
  const rs = []
  for (const id of ids) rs.push(await begin(id))
  const locked = async () => Promise.all(ids.map(async (id) => (await bl.state(id)).lockedBy))
  assert.deepEqual(await locked(), ['', '', ''])
  views.length = 0
  const p = rs[0].tool(...MOVE)
  const rid = await waitCard(rs[0], BL)
  assert.deepEqual(await locked(), ['', '첫 방', ''])
  await until(() => views.some((v) => v.roomId === ids[1] && v.view.lockedBy === '첫 방'), '다른 방에 알림')
  assert.ok(!views.some((v) => v.roomId === ids[2] && v.view.lockedBy))
  const no = await rs[1].tool(...MOVE)
  assert.deepEqual([no.reason, /첫 방/.test(no.text)], ['locked', true])
  assert.equal((await rs[1].tool('blender_status')).t, 'result') // 보기는 됨
  // 다른 파일의 방은 바로 됨
  const q = rs[2].tool(...MOVE)
  rs[2].allow(await waitCard(rs[2], BL))
  assert.equal((await q).t, 'result')
  rs[0].allow(rid)
  assert.equal((await p).t, 'result')
  assert.deepEqual(B.runs.map((x) => x[0]), ['c2', 'c1'])
  assert.equal((await rs[1].tool(...MOVE)).reason, 'locked') // 실행이 끝날 때까지
  views.length = 0
  await endOne(rs[0])
  await until(() => views.some((v) => v.roomId === ids[1] && v.view.lockedBy === ''), '풀렸다고 알림')
  assert.deepEqual(await locked(), ['', '', ''])
  const w = rs[1].tool(...MOVE)
  rs[1].allow(await waitCard(rs[1], BL))
  assert.equal((await w).t, 'result')
})
await test('[3C] 도중에 열리면 다음 메시지부터, 새 방은 보기만으로 굳지 않음', async () => {
  freshB()
  const dir = folder()
  const file = put(dir, 'a.blend')
  setB(blend(file))
  const id = await roomB(dir)
  const r = await begin(id)
  const copy = (await handoff(id, 'codex')).room
  setB(open(file))
  assert.equal((await r.tool(...MOVE)).reason, 'read-only')
  const v = await bl.state(id)
  assert.deepEqual([v.access, v.runAccess], ['ask', 'read'])
  await over(r)
  const q = await begin(id)
  assert.deepEqual(await q.list(), [...BT, ...BC])
  assert.ok(['project', 'ask'].includes(store.getRow(copy.id, 'blender').level))
})
await test('[3C] 확인 숫자는 시작의 답으로만: 목록·이벤트·표·방 글·콘솔에 없음, 잘못된 값은 거절', async () => {
  const { id, r } = await changing()
  setB(blend(B.list[0].file))
  sent.length = 0
  const logs = []
  const old = { log: console.log, error: console.error, warn: console.warn }
  for (const k of Object.keys(old)) console[k] = (...a) => logs.push(a)
  const rest = []
  try {
    const a = await call('cc:blenderEditStart', { id: 'c1' })
    assert.deepEqual([a.ok, a.digits, a.text], [true, '042917', '견줘 보세요'])
    rest.push({ ...a, digits: '' })
    for (const edit of ['checking', 'waiting', 'open']) {
      setB(blend(B.list[0].file, { edit }))
      const s = await call('cc:blenderSetup')
      assert.equal(s.connected[0].edit, edit)
      assert.ok(sent.some(([c]) => c === 'cc:blenderChanged'))
      rest.push(s, await bl.state(id), await call('cc:extList', { roomId: id }))
    }
    rest.push(await call('cc:blenderEditConfirm', { id: 'c1' }), await call('cc:blenderEditCancel', { id: 'c1' }))
    B.start = () => { throw new Error('bad 042917') }
    const bad = await call('cc:blenderEditStart', { id: 'c1' })
    assert.deepEqual([bad.ok, bad.digits], [false, ''])
    // 안 됐는데 숫자가 오거나, 숫자가 아니면 내보내지 않음
    for (const x of [{ ok: false, text: 'x', digits: '042917' }, { ok: true, text: 'x', digits: '42917' }, { ok: true, text: 'x' }]) {
      B.start = () => x
      assert.deepEqual(await call('cc:blenderEditStart', { id: 'c1' }).then((y) => [y.ok, y.digits]), [false, ''])
    }
    rest.push(bad)
    await r.list()
    await sleep(20)
  } finally {
    Object.assign(console, old)
  }
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => db.prepare(`SELECT * FROM "${t.name}"`).all())
  assert.ok(!JSON.stringify([rest, sent, logs, tables, lines(id), r.got]).includes('042917'))
  assert.deepEqual(B.edits.slice(0, 3), [['start', 'c1'], ['confirm', 'c1'], ['cancel', 'c1']])
  const n0 = B.edits.length
  for (const c of ['Start', 'Confirm', 'Cancel']) {
    for (const q of [undefined, {}, { id: 7 }, { id: '' }, { id: 'x'.repeat(101) }]) await assert.rejects(async () => call(`cc:blenderEdit${c}`, q), /잘못된 값/)
    assert.equal((await call(`cc:blenderEdit${c}`, { id: 'gone' })).ok, false)
  }
  assert.equal(B.edits.length, n0)
})

await test('[3C] 권한을 낮추면 떠 있던 카드가 사라짐 (Claude·Codex), 알림 없이 낮아져도 [허용]에서 거절', async () => {
  const downs = {
    'AI 보기만': [(id, e) => bl.setAi(id, e, 'read'), (id, dir, e) => store.setAi('blender', dir, e, 'read')],
    'AI 접근 불가': [(id, e) => bl.setAi(id, e, 'none'), (id, dir, e) => store.setAi('blender', dir, e, 'none')],
    '방 읽기만': [(id) => update(id, { permission: 'read' }), (id) => db.prepare("UPDATE cc_rooms SET permission = 'read' WHERE id = ?").run(id)]
  }
  for (const engine of ['claude', 'codex']) for (const [name, [seen, unseen]] of Object.entries(downs)) for (const quiet of [false, true]) {
    const why = `${engine} ${name} ${quiet}`
    const { id, dir, r } = await changing(engine, { permission: 'edit' })
    const p = r.tool(...MOVE)
    const rid = await waitCard(r, BL)
    await (quiet ? unseen(id, realpathSync.native(dir), engine) : seen(id, engine))
    assert.equal(cardOf(r, BL), quiet ? rid : undefined, why)
    r.allow(rid)
    assert.deepEqual([(await p).t, B.runs.length], ['refused', 0], why)
    await over(r)
  }
})

// ---------- 3C 진짜 blenderLink·blenderCore·blender·hub: 통로(blenderPipe)만 가짜 ----------
/** 진짜 연결 코드로 갈아 끼우고 f(통로 만들기) 를 돌림 */
const realLink = async (f) => {
  freshB()
  const fake = bModules['./blenderLink']
  const old = { ...fake }
  const pipes = []
  const linkReal = load('extTools/servers/blenderLink', {
    ...bModules,
    electron: { clipboard: { readText: () => '', clear: noop } },
    './blenderSetup': { trustedAddon: () => true, countConnected: noop },
    './blenderPipe': {
      normalizeCode: (x) => x,
      codeMark: (x) => x,
      editExchange: () => ({ a: Buffer.alloc(256), finish: () => ({ toBlender: Buffer.alloc(32), toApp: Buffer.alloc(32), digits: '314159' }) }),
      pairBlender: async () => ({ ok: true, session: pipes.at(-1) })
    }
  })
  /** 한 Blender: 받은 말(got)과, 바꾸기에 어떻게 답할지(answer) */
  const pipe = async (file) => {
    const p = {
      hello: { pid: pipes.length + 1, version: '5.3.1', file, opens: 0, dirty: false, mode: 'OBJECT', dir: win32Addon },
      bound: {},
      got: [],
      answer: (m) => ({ ok: true, data: { done: true, op: m.op, ...m.args.plan.names } }),
      rekey: () => true,
      close: noop,
      listen: (say) => (p.say = say),
      send: (m) => {
        p.got.push(m)
        const reply = m.edit === 'begin' ? { edit: 'commit', c: 'c'.repeat(64) } : m.edit === 'A' ? { edit: 'B', b: 'b'.repeat(512) } : m.op === 'plan' ? { id: m.id, ok: true, data: planOf(m.args.op, m.args.args) } : m.op ? p.answer(m) && { id: m.id, ...p.answer(m) } : null
        if (reply) setImmediate(() => p.say(reply))
      }
    }
    pipes.push(p)
    assert.equal((await call('cc:blenderConnect', { code: `n${pipes.length}` })).ok, true)
    return p
  }
  Object.assign(fake, linkReal)
  const off = linkReal.onBlenders((list) => B.on.forEach((g) => g(list)))
  try {
    await f(pipe, linkReal)
  } finally {
    linkReal.disposeBlender()
    off?.()
    Object.assign(fake, old)
    setB()
  }
}
const win32Addon = ADDON
/** 양쪽에서 눌러 바꾸기를 엶 */
const openEdit = async (p) => {
  const id = (await call('cc:blenderSetup')).connected[0].id
  const s = await call('cc:blenderEditStart', { id })
  assert.deepEqual([s.ok, s.digits], [true, '314159'])
  await call('cc:blenderEditConfirm', { id })
  assert.equal((await call('cc:blenderSetup')).connected[0].edit, 'waiting')
  p.say({ edit: 'confirm' })
  assert.equal((await call('cc:blenderSetup')).connected[0].edit, 'open')
}
const did = (p) => p.got.filter((m) => m.op === 'set_transform')

await test('[3C 진짜 연결] 확인 전에는 거절, 양쪽 확인 뒤 카드 → 허용 → 승인한 계획을 한 번 전송', async () => {
  await realLink(async (pipe, L) => {
    const dir = folder()
    const file = put(dir, 'a.blend')
    const p = await pipe(file)
    const id = await roomB(dir)
    const r = await begin(id)
    assert.equal((await r.tool(...MOVE)).reason, 'read-only')
    // 앱 판정을 지나쳐도 연결이 거절
    const [b] = L.blenders()
    assert.equal((await L.planBlender(b.id, 'set_transform', MOVE[1], b)).why, 'not-open')
    assert.equal((await L.runBlenderPlan(b.id, planOf('set_transform', MOVE[1]), b)).why, 'not-open')
    assert.ok(!p.got.some((m) => m.op))
    await over(r)
    await openEdit(p)
    const q = await begin(id)
    const t = q.tool(...MOVE)
    const rid = await waitCard(q, BL)
    assert.equal(did(p).length, 0)
    q.allow(rid)
    const got = await t
    assert.deepEqual([got.t, !!got.isError], ['result', false], JSON.stringify(got))
    assert.equal(did(p).length, 1)
    const { args, target, until: by } = did(p)[0]
    assert.deepEqual([args, target], [{ plan: planOf('set_transform', MOVE[1]) }, { file, opens: 0 }])
    assert.ok(by > Date.now() && by < Date.now() + 120_000)
    // 연결이 끝난 뒤에는 카드도 바꾸기도 없음
    const w = q.tool(...MOVE)
    await waitCard(q, BL)
    await call('cc:blenderDisconnect', { id: L.blenders()[0].id })
    assert.deepEqual([cardOf(q, BL), (await w).t, did(p).length], [undefined, 'refused', 1])
  })
})
await test('[3C 진짜 연결] 보낸 뒤의 답: moved·stale 은 안 한 것, undone 은 원래대로, failed·끊김은 확인 필요', async () => {
  for (const [name, answer, want] of [
    ['moved', () => ({ ok: false, error: 'moved' }), ['refused', 'refused', '']],
    ['stale', () => ({ ok: false, error: 'stale' }), ['refused', 'refused', '']],
    ['undone', () => ({ ok: false, error: 'undone' }), ['result', 'allowed', 'fail']],
    ['failed', () => ({ ok: false, error: 'failed' }), ['result', 'allowed', 'unsure']],
    ['모르는 말', () => ({ ok: false, error: 'whatever' }), ['result', 'allowed', 'unsure']],
    ['끊김', null, ['result', 'allowed', 'unsure']]
  ])
    await realLink(async (pipe, L) => {
      const dir = folder()
      const p = await pipe(put(dir, 'a.blend'))
      await openEdit(p)
      const id = await roomB(dir)
      const r = await begin(id)
      p.answer = answer ?? (() => (setImmediate(() => L.disconnectBlender(L.blenders()[0]?.id)), null))
      const t = r.tool(...MOVE)
      r.allow(await waitCard(r, BL))
      const got = await t
      const rec = lastCall(id)
      assert.deepEqual([got.t, rec.decision, rec.outcome, did(p).length], [...want, 1], `${name} ${JSON.stringify(got)}`)
      if (name === 'undone') {
        assert.ok(got.isError && /되돌렸어요/.test(got.text) && !/확인 필요/.test(got.text), got.text)
        assert.deepEqual((({ result, reason }) => [result, reason])((await bl.calls(id))[0]), ['fail', '바꾸지 못했고 원래대로 되돌림'])
      }
      await over(r)
    })
})
await test('[3C 진짜 연결] 카드가 뜬 사이 Blender 가 말한 경로의 링크가 폴더 밖을 가리키면 보내지 않음', async () => {
  await realLink(async (pipe) => {
    const dir = folder()
    const out = folder()
    put(dir, 'real/a.blend')
    put(out, 'a.blend')
    const ptr = join(dir, 'ptr')
    symlinkSync(join(dir, 'real'), ptr, 'junction')
    const p = await pipe(join(ptr, 'a.blend'))
    await openEdit(p)
    const id = await roomB(dir)
    const r = await begin(id)
    const t = r.tool(...MOVE)
    const rid = await waitCard(r, BL)
    rmSync(ptr, { recursive: true })
    symlinkSync(out, ptr, 'junction')
    r.allow(rid)
    assert.deepEqual([(await t).t, did(p).length], ['refused', 0])
  })
})

// ---------- 3D FBX 내보내기 ----------
const SAVE = (names = ['Cube'], path = 'robot.fbx') => ['blender_export_fbx', { names: JSON.stringify(names), path }]
const fbxs = (dir) => readdirSync(dir).filter((f) => /\.fbx$/i.test(f)).sort()

await test('[3D] 카드에 파일·물체 전부·면 수·만들 파일, 승인하면 방 폴더에 새 파일 하나', async () => {
  for (const engine of ['claude', 'codex']) {
    const { dir, id, r } = await changing(engine)
    if (engine === 'claude') assert.ok(/asset_import, model_place 를 차례로/.test(r.options.systemPrompt) && !/세 가지만/.test(r.options.systemPrompt))
    mkdirSync(join(dir, 'models'))
    const p = r.tool(...SAVE(['Cube', '팔'], 'models/robot.fbx'))
    const rid = await waitCard(r, BL)
    const { ext: card } = r.run.pending.get(rid).request
    assert.equal(card.action, 'Blender 물체를 FBX 파일로 내보내기')
    assert.deepEqual(card.values.slice(0, 5).map((v) => `${v.label}=${v.value}`), ['파일=「robot.blend」', '장면=「Scene」', '내보낼 물체 (2개)=「Cube」, 「팔」', '면 수=1,234', '만들 파일=「models/robot.fbx」'])
    assert.match(card.values[5].value, /적힌 물체만 들어가고 그림 파일은 들어가지 않아요/)
    assert.deepEqual([B.runs.length, fbxs(join(dir, 'models'))], [0, []])
    r.allow(rid)
    const got = await p
    assert.deepEqual([got.t, !!got.isError], ['result', false], JSON.stringify(got))
    assert.match(got.text, /「models\/robot\.fbx」.*asset_import.*270/)
    assert.ok(readFileSync(join(dir, 'models/robot.fbx')).equals(FBX))
    assert.ok(!JSON.stringify([B.plans, B.runs]).includes('robot.fbx'), 'Blender 쪽으로는 경로가 가지 않음')
    assert.deepEqual(lastCall(id), { decision: 'allowed', outcome: 'ok', reason: '' })
    // 있던 이름: 카드도 없이 거절하고 빈 이름을 알려 줌
    const no = await r.tool(...SAVE(['Cube'], 'models/ROBOT.fbx'))
    assert.deepEqual([no.reason, /models\/ROBOT_02\.fbx/.test(no.text), cardOf(r, BL), B.runs.length], ['target', true, undefined, 1])
    await over(r)
  }
})
await test('[3D] 받지 않는 값과 자리: 카드도 Blender 의 일도 없음', async () => {
  const { dir, r } = await changing()
  for (const d of ['Game/Assets', 'Game/ProjectSettings']) mkdirSync(join(dir, d), { recursive: true })
  const out = folder()
  symlinkSync(out, join(dir, 'away'), 'junction')
  for (const args of [{ names: '["Cube"]' }, { names: 'Cube', path: 'a.fbx' }, { names: ['Cube'], path: 'a.fbx' }, { names: '["Cube","Cube"]', path: 'a.fbx' }, { names: '["Cube"]', path: '../a.fbx' }, { names: '["Cube"]', path: join(out, 'a.fbx') }, { names: '["Cube"]', path: 'a.exe' }, { names: '["Cube"]', path: 'a.fbx', scale: 1 }]) assert.equal((await r.tool('blender_export_fbx', args)).reason, 'bad-args', JSON.stringify(args))
  for (const path of ['Game/Assets/a.fbx', 'away/a.fbx', 'none/a.fbx']) assert.equal((await r.tool(...SAVE(['Cube'], path))).reason, 'target', path)
  assert.deepEqual([B.plans.length, B.runs.length, readdirSync(out), cardOf(r, BL)], [0, 0, [], undefined])
  // Blender 가 안 된다고 함
  for (const [why, reason] of [['hidden', 'target'], ['export-busy', 'editor-busy'], ['timeout', 'editor-busy'], ['gone', 'not-connected']]) {
    B.plan = () => ({ ok: false, why, text: 'x' })
    assert.equal((await r.tool(...SAVE())).reason, reason, why)
  }
  await over(r)
  // 보기만인 방에서는 도구 자체가 없음
  const x = await changing()
  await bl.setRoom(x.id, 'read')
  assert.equal((await x.r.tool(...SAVE())).reason, 'read-only')
  await over(x.r)
})
await test('[3D] 카드가 뜬 사이: 거절, 같은 이름의 파일, 폴더가 링크로 바뀜 → 있던 것은 그대로', async () => {
  const cases = {
    거절: [(x, rid) => runner.answerPermission(x.id, rid, 'deny', true), 'denied'],
    '같은 이름의 파일': [(x, rid) => (writeFileSync(join(x.at, 'Robot.fbx'), 'mine'), x.r.allow(rid)), 'target'],
    '폴더가 밖을 가리킴': [(x, rid) => (rmSync(x.at, { recursive: true }), symlinkSync(x.out, x.at, 'junction'), x.r.allow(rid)), 'target'],
    '다른 폴더가 됨': [(x, rid) => (renameSync(x.at, `${x.at}2`), mkdirSync(x.at), x.r.allow(rid)), 'changed-meanwhile']
  }
  for (const [name, [act, reason]] of Object.entries(cases)) {
    const x = await changing()
    Object.assign(x, { at: join(x.dir, 'models'), out: folder() })
    mkdirSync(x.at)
    const p = x.r.tool(...SAVE(['Cube'], 'models/robot.fbx'))
    act(x, await waitCard(x.r, BL))
    assert.deepEqual([(await p).reason, B.runs.length, readdirSync(x.out)], [reason, 0, []], name)
    assert.deepEqual(fbxs(x.at), name === '같은 이름의 파일' ? ['Robot.fbx'] : [], name)
    if (name === '같은 이름의 파일') assert.equal(readFileSync(join(x.at, 'Robot.fbx'), 'utf8'), 'mine')
    await over(x.r)
  }
})
await test('[3D] 다 받은 뒤 쓰기 직전에 한 번 더: 낮춤·차단·멈춤·중지·끊김·그 사이 생긴 파일이면 만들지 않음', async () => {
  const cases = {
    '이 방에서 보기만': [({ id }) => bl.setRoom(id, 'read')],
    'AI 권한': [({ id }) => bl.setAi(id, 'claude', 'read')],
    '방 권한': [({ id }) => update(id, { permission: 'read' })],
    차단: [({ id }) => bl.block(id)],
    '모든 방 멈춤': [({ id }) => bl.pause(id)],
    '낮췄다가 올림': [async ({ id }) => (await bl.setRoom(id, 'read'), bl.setRoom(id, 'project'))],
    '연결 끊김': [() => setB()],
    '다른 파일을 엶': [({ file }) => setB(open(file, { opens: 1 }))],
    '바꾸기가 풀림': [({ file }) => (B.list = [blend(file)])],
    중지: [({ r }) => (r.run.stopping = true)],
    '같은 이름의 파일': [({ dir }) => writeFileSync(join(dir, 'robot.fbx'), 'mine')]
  }
  for (const [name, [act]] of Object.entries(cases)) {
    const x = await changing()
    B.run = async () => (await act(x), { ok: true, data: FBX })
    const p = x.r.tool(...SAVE())
    x.r.allow(await waitCard(x.r, BL))
    const got = await p
    assert.equal(B.runs.length, 1, name)
    assert.equal(got.t, 'refused', `${name} ${JSON.stringify(got)}`)
    assert.ok(!/확인 필요/.test(got.text), name)
    assert.deepEqual(fbxs(x.dir), name === '같은 이름의 파일' ? ['robot.fbx'] : [], name)
    assert.equal(lastCall(x.id).decision, 'refused', name)
    if (name === '같은 이름의 파일') assert.equal(readFileSync(join(x.dir, 'robot.fbx'), 'utf8'), 'mine')
    if (name === '모든 방 멈춤') await bl.pause(x.id, false)
    if (name === 'AI 권한') await bl.setAi(x.id, 'claude', 'ask')
    await over(x.r)
  }
})
await test('[3D] 두 방이 같은 파일에서 동시에: 뒤의 방은 고치는 중', async () => {
  freshB()
  const dir = folder()
  setB(open(put(dir, 'a.blend')))
  const ids = [await roomB(dir), await roomB(dir)]
  const [a, b] = [await begin(ids[0]), await begin(ids[1])]
  const p = a.tool(...SAVE(['Cube'], 'one.fbx'))
  const rid = await waitCard(a, BL)
  assert.equal((await b.tool(...SAVE(['Cube'], 'two.fbx'))).reason, 'locked')
  a.allow(rid)
  assert.equal((await p).t, 'result')
  assert.deepEqual(fbxs(dir), ['one.fbx'])
})

console.log(`\n${n} tests passed`)
process.exit(0)

// 외부 도구가 켜진 방의 실행기 흐름, 앱·AI·Unity 없이(가짜 SDK, 진짜 실행기·판정 코드): node scripts/ext-tools-run.test.mjs
// 직접 등록 서버가 있을 때 시작하지 않기, 차단, 승인 답, 오류 글 숨기기, 방 도우미와 함께 켜기
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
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
const real = async (p) => ({ ...(await import(`../src/main/${p}.ts`)) })
const ipc = { ...(await import('../src/shared/ipc/cc.ts')), ...(await import('../src/shared/ipc/ext.ts')) }
const [gateCore, hub, pipe, serverCore, toolCore, unityCore, collabCore, rules, summarize, board, unityCliCore, unityUpdateCore] = await Promise.all(
  ['extTools/gateCore', 'extTools/hub', 'extTools/pipe', 'extTools/serverCore', 'extTools/servers/toolCore', 'extTools/servers/unityCore', 'codex/collabCore', 'claudeCode/rules', 'claudeCode/summarize', 'claudeCode/board', 'claudeCode/unityCore', 'claudeCode/unityUpdateCore'].map(real)
)
hooks.deregister()

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const noop = () => {}
const SECRET = 'SECRET-7319-비밀'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

// ---------- 가짜 바깥 ----------
const room = { id: 'r', name: '시험 방', cwd: root, engine: 'claude', permission: 'ask', effort: 'default', sessionId: null, model: 'haiku', modelSlug: '', rules: [] }
const messages = []
const events = []
const row = { on: true, blocked: false, project: 'p' }
let direct = { off: [], sure: true, taken: false, oursOff: false }
const listeners = new Map()
const hubEvents = { on: (k, f) => listeners.set(k, [...(listeners.get(k) ?? []), f]), emit: (k, v) => (events.push([k, v]), (listeners.get(k) ?? []).forEach((f) => f(v))) }
let started = 0
let last = null
let script = null
let servers = async () => []
const handlers = new Map()

class Codex {
  constructor(opts) {
    last = opts
  }
  startThread() {
    return { runStreamed: async () => (started++, { events: script() }) }
  }
}
const query = ({ prompt, options }) => {
  started++
  last = options
  return Object.assign(script(options, prompt), { interrupt: async () => undefined, getContextUsage: async () => ({}), mcpServerStatus: () => servers() })
}
const shared = {
  ipc,
  events: { hubEvents },
  rooms: {
    getRoom: (id) => (id === room.id ? room : null),
    checkId: (id) => id,
    addMessage: (roomId, role, text, extra) => {
      const m = { roomId, role, text, id: messages.length + 1, ...(role === 'tool' ? { tool: extra } : {}) }
      messages.push(m)
      return m
    },
    updateToolMessage: (m, tool) => ((m.tool = tool), m),
    permsOf: () => ['read', 'ask', 'edit']
  },
  board,
  gateCore,
  hub,
  pipe,
  serverCore,
  toolCore,
  unityCore,
  collabCore,
  rules,
  summarize,
  handle: { handle: (c, f) => handlers.set(c, f) },
  models: { supportedEffort: (r) => ({ effort: r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { codexExePath: async () => 'codex.exe', codexPathDirs: () => [], exePath: async () => 'claude.exe' },
  winSandboxCore: { withLead: (t) => t },
  attachments: { promptText: (t) => t },
  'codex-sdk': { Codex },
  'claude-agent-sdk': { query }
}
shared['./runCore'] = shared.runCore = load('claudeCode/runCore', shared)
const core = shared.runCore
let helpers
let ready = async () => null
let linkDeps = null
const settled = []
const ext = load('extTools/index', {
  ...shared,
  './store': { getRow: () => row, guarded: () => row.on || row.blocked, setOn: (_r, _s, on, project) => Object.assign(row, { on, project }), setBlocked: (_r, _s, b) => (row.blocked = b), roomsOfProject: () => [] },
  './direct': { directServers: () => direct },
  './servers/unity': { unityProject: (cwd) => ({ folder: cwd, key: cwd === root ? 'p' : 'other' }), unityNotReady: () => ready(), unityLinkState: () => ({ state: 'off', problem: '' }), settleUnityLink: (k) => settled.push(k), unityLink: (_f, _k, _c, wanted) => ((linkDeps = wanted), { ensure: async () => ({ ok: false, why: 'not-connected', text: '시험' }) }), unityProgram: { name: 'Unity', tools: unityCore.UNITY_TOOLS } },
  '../claudeCode/subagents': { paths: () => ({ exe: process.execPath, script: join(root, 'resources', 'aihub-agents-mcp.cjs') }) }
})
const runnerModules = { ...shared, explainRules: { explainFor: () => [], diffFor: async () => null }, extTools: ext, roomHelpers: { prepareHelpers: async () => helpers, writeLive: noop } }
runnerModules['../codex/runner'] = load('codex/runner', runnerModules)
const runner = load('claudeCode/runner', runnerModules)
ext.registerExtToolsIpc()

const reset = (o = {}) => {
  messages.length = events.length = 0
  started = 0
  last = null
  helpers = undefined
  servers = async () => []
  direct = { off: [], sure: true, taken: false, oursOff: false }
  Object.assign(row, { on: true, blocked: false, project: 'p' })
  Object.assign(room, { engine: 'claude', permission: 'ask', rules: [] }, o)
}
const finish = async () => {
  for (let i = 0; i < 500 && core.runs.size; i++) await sleep(5)
  assert.equal(core.runs.size, 0, `아직 도는 실행의 카드: ${JSON.stringify([...(core.runs.get('r')?.pending.values() ?? [])].map((p) => p.request))}`)
}
/** 실행을 시작하고 f(options, run) 을 실행 중에 돌림 */
async function during(f) {
  let failed
  let ran = false
  script = async function* (options) {
    yield { type: 'system', subtype: 'init', session_id: 's', model: 'haiku', tools: [] }
    ran = true
    try {
      yield* (await f(options, core.runs.get('r'))) ?? []
    } catch (e) {
      failed = e
    }
    yield { type: 'result', subtype: 'success', result: '', session_id: 's' }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  if (failed) throw failed
  assert.ok(ran, `실행이 시작되지 않음: ${messages.at(-1)?.text}`)
}
const hook = async (options, tool, input, server, id = 't1') => {
  const r = await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, ...(server ? { mcp_server: server } : {}) })
  return r.hookSpecificOutput?.permissionDecision ?? null
}
const can = (options, tool, input, mcpServer, id = 't1') => options.canUseTool(tool, input, { signal: new AbortController().signal, toolUseID: id, ...(mcpServer ? { mcpServer } : {}) })
const OURS = { name: 'aihub-tools', source: 'dynamic' }
const CREATE = 'mcp__aihub-tools__gameobject_create'

let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log(`ok - ${name}`)
}

await test('[필수 6] 직접 등록 서버를 확실히 못 끄면 Claude 도 Codex 도 시작하지 않고 이유를 알림', async () => {
  for (const engine of ['claude', 'codex']) {
    for (const guard of [{ on: true, blocked: false }, { on: false, blocked: true }]) {
      reset({ engine })
      Object.assign(row, guard)
      direct = { off: [], sure: false, taken: false, oursOff: false }
      script = async function* () {}
      await runner.startRun('r', '안녕')
      await finish()
      assert.equal(started, 0, `${engine} ${JSON.stringify(guard)}`)
      assert.ok(messages.some((m) => m.role === 'error' && /직접 등록된 Unity 연결.*지우거나.*스위치/.test(m.text)))
    }
    // 끌 수 있으면 꺼진 채 시작
    reset({ engine })
    direct = { off: ['game'], sure: true, taken: false, oursOff: false }
    script = async function* () {
      yield engine === 'codex' ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '' }
    }
    await runner.startRun('r', '안녕')
    await finish()
    assert.equal(started, 1)
    if (engine === 'codex') assert.deepEqual(last.config.mcp_servers.game, { enabled: false })
    else assert.ok(last.disallowedTools.includes('mcp__game'))
    // 스위치도 차단도 없는 방은 설정이 어떻든 그대로
    reset({ engine })
    Object.assign(row, { on: false, blocked: false })
    direct = { off: ['game'], sure: false, taken: true, oursOff: false }
    await runner.startRun('r', '안녕')
    await finish()
    assert.equal(started, 1)
    if (engine === 'codex') assert.equal(last.config, undefined)
    else assert.ok(!last.disallowedTools.includes('mcp__game') && last.mcpServers === undefined)
  }
})
await test('[필수 7 구성] Codex: 표는 환경에만, 명령 실행 환경에서는 비움, 승인·샌드박스는 그대로', async () => {
  reset({ engine: 'codex' })
  script = async function* () {
    yield { type: 'turn.completed' }
  }
  await runner.startRun('r', '안녕')
  await finish()
  assert.match(last.env.AIHUB_EXT_TOKEN, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(last.config).includes(last.env.AIHUB_EXT_TOKEN) && !JSON.stringify(last.config).includes(last.env.AIHUB_EXT_PIPE))
  assert.deepEqual(last.config.shell_environment_policy, { set: { AIHUB_EXT_PIPE: '', AIHUB_EXT_TOKEN: '' } })
  assert.deepEqual(Object.keys(last.config).sort(), ['mcp_servers', 'shell_environment_policy'])
})
await test('실행 중 서버 조사: 플러그인이 가져온 직접 연결은 거절, 답이 없으면 등록된 서버 전부 거절', async () => {
  reset()
  servers = async () => [
    { name: 'plugin:game', status: 'connected', config: { type: 'stdio', command: 'unity', args: ['mcp'] } },
    { name: 'notes', status: 'connected', config: { type: 'stdio', command: 'node', args: [] } }
  ]
  await during(async (o) => {
    assert.equal(await hook(o, 'mcp__plugin_game__gameobject_delete', {}), 'deny')
    assert.equal(await hook(o, 'mcp__notes__read', {}), null)
    assert.equal(await hook(o, CREATE, { name: 'a' }, OURS), 'ask')
  })
  reset()
  servers = async () => { throw new Error('old cli') }
  await during(async (o) => {
    assert.equal(await hook(o, 'mcp__notes__read', {}), 'deny')
    assert.equal(await hook(o, CREATE, { name: 'a' }, OURS), 'ask')
  })
})
await test('실행 중 차단: 직접 연결을 가진 채 도는 실행은 중지, 없으면 계속', async () => {
  for (const [d, list, stops] of [
    [{ off: ['game'], sure: true }, [], true],
    [{ off: [], sure: true }, [{ name: 'plugin:game', config: { type: 'stdio', command: 'unity', args: ['mcp'] } }], true],
    [{ off: [], sure: true }, [], false]
  ]) {
    reset()
    row.on = false
    servers = async () => list
    direct = { taken: false, oursOff: false, ...d }
    await during(async (_o, run) => {
      await handlers.get('cc:extSetBlocked')({ roomId: 'r', serverId: 'unity', blocked: true })
      await sleep(30)
      assert.equal(run.stopping, stops)
    })
    assert.equal(messages.some((m) => m.role === 'system' && /중지했어요\. 다시 보내면/.test(m.text)), stops)
  }
})
await test('[필수 9] 외부 승인: allowAlways·잘못된 값·카드 밖의 답은 아무 일도 없음', async () => {
  reset()
  await during(async (_o, run) => {
    const got = []
    run.pending.set('q', { request: { requestId: 'q', toolName: CREATE }, kind: 'external', resolve: (r) => got.push(r.behavior) })
    for (const bad of ['allowAlways', 'yes', '', null, undefined, true, { toString: () => 'allow' }]) runner.answerPermission('r', 'q', bad, true)
    runner.answerPermission('r', 'q', 'allow') // 미니 창·알림
    runner.answerPermission('r', 'q', 'allow', 'true')
    core.resolvePending(run, 'q', 'allowAlways')
    assert.deepEqual([got, run.pending.size], [[], 1])
    runner.answerPermission('r', 'q', 'allow', true)
    assert.deepEqual([got, run.pending.size], [['allow'], 0])
  })
})
await test('[필수 10] 오류·결과·값 속의 비밀 글자가 진행 기록·저장된 도구 줄·이벤트에 없음 (Claude, Codex)', async () => {
  reset({ rules: [{ tool: 'mcp__aihub-tools__gameobject_set_transform', match: '', action: 'deny' }] })
  let logged
  await during(async (o, run) => {
    await hook(o, 'mcp__aihub-tools__gameobject_set_transform', { target: `/${SECRET}` }, OURS, 'd1') // 거절 규칙의 기록
    const use = (id, name, input) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }], usage: {} } })
    const result = (id, text, bad) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: bad, content: [{ type: 'text', text }] }] } })
    logged = run.log
    return [use('a', CREATE, { name: SECRET }), result('a', `Error: ${SECRET}`, true), use('b', 'mcp__aihub-tools__console_get', {}), result('b', `log ${SECRET}`, false), use('c', CREATE, { name: SECRET }), result('c', gateCore.refuseText('denied', SECRET), true)]
  })
  const tools = messages.filter((m) => m.role === 'tool')
  assert.deepEqual(tools.map((m) => [m.tool.summary, m.tool.result, m.tool.status]), [['', '오류가 났어요', 'error'], ['', '', 'ok'], ['', '실행하지 않음', 'error']])
  assert.ok(logged.some((e) => e.kind === 'permission' && /규칙으로 거절/.test(e.result)))
  assert.ok(!JSON.stringify([messages, events, logged]).includes(SECRET))

  reset({ engine: 'codex' })
  let log
  script = async function* () {
    log = core.runs.get('r').log
    const item = { id: 'm', type: 'mcp_tool_call', server: 'aihub-tools', tool: 'gameobject_create', arguments: { name: SECRET } }
    yield { type: 'item.started', item: { ...item, status: 'in_progress' } }
    yield { type: 'item.completed', item: { ...item, status: 'failed', error: { message: SECRET } } }
    yield { type: 'item.completed', item: { ...item, id: 'k', status: 'completed', result: { isError: true, content: [{ type: 'text', text: `${serverCore.UNSURE_MARK} ${SECRET}` }] } } }
    yield { type: 'turn.completed' }
  }
  await runner.startRun('r', '안녕')
  await finish()
  assert.deepEqual(log.filter((e) => e.tool === CREATE).map((e) => e.result), ['오류가 났어요', '됐는지 확인 필요'])
  assert.ok(!JSON.stringify([messages, events, log]).includes(SECRET))
})
await test('[필수 11] 방 도우미와 외부 도구를 함께: 각각 자기 것만, 일반 승인 카드와 거절 규칙은 그대로', async () => {
  reset({ permission: 'edit', rules: [{ tool: 'Bash', match: 'unity *', action: 'allow' }, { tool: 'Bash', match: 'npm test', action: 'allow' }] })
  const paths = { exe: process.execPath, script: join(root, 'resources', 'aihub-agents-mcp.cjs'), data: root }
  helpers = { paths, mode: 'review', maxCalls: 3, timeoutSec: 300, helpers: ['codex'], lead: '' }
  const ROOM = { name: 'aihub-room', source: 'dynamic' }
  await during(async (o, run) => {
    assert.deepEqual(Object.keys(o.mcpServers).sort(), ['aihub-room', 'aihub-tools'])
    assert.equal(o.permissionMode, 'acceptEdits')
    const helperTool = run.helperTools[0]
    // 카드 없이 통과: 이 실행의 도우미 도구, 이 실행의 외부 도구 (외부 도구의 카드는 창구가 띄움)
    assert.equal(await hook(o, helperTool, { prompt: 'x' }, ROOM), 'ask')
    assert.equal((await can(o, helperTool, { prompt: 'x' }, ROOM)).behavior, 'allow')
    assert.equal((await can(o, CREATE, { name: 'a' }, OURS)).behavior, 'allow')
    // 서로의 이름표로는 안 됨
    assert.equal((await can(o, helperTool, {}, OURS)).behavior, 'deny')
    assert.equal((await can(o, CREATE, {}, ROOM)).behavior, 'deny')
    assert.equal(await hook(o, 'mcp__aihub-tools__script_eval', {}, OURS), 'deny')
    assert.equal(run.pending.size, 0)
    // 일반 명령은 예전처럼 카드, 허용 규칙도 예전처럼
    assert.equal((await can(o, 'Bash', { command: 'npm test' })).behavior, 'allow')
    const ask = can(o, 'Bash', { command: 'npm run x' })
    await sleep(20)
    assert.equal(run.pending.size, 1)
    runner.answerPermission('r', [...run.pending.keys()][0], 'allow') // 일반 카드는 알림에서도 답할 수 있음
    assert.equal((await ask).behavior, 'allow')
    // 예전 "unity *" 허용 규칙: 조종은 거절, 모르는 것은 늘 카드
    assert.equal(await hook(o, 'Bash', { command: 'unity --project-path "C:/My Games/A" command x' }), 'deny')
    assert.equal(await hook(o, 'Bash', { command: 'unity open C:/x' }), 'ask')
    const open = can(o, 'Bash', { command: 'unity open C:/x' })
    await sleep(20)
    assert.equal(run.pending.size, 1)
    assert.equal([...run.pending.values()][0].request.suggest, undefined)
    runner.answerPermission('r', [...run.pending.keys()][0], 'deny')
    assert.equal((await open).behavior, 'deny')
    assert.equal((await can(o, 'Bash', { command: 'unity status' })).behavior, 'allow')
  })
})
await test('실행 끝 정리는 그 실행 것만: 옛 실행의 종료 신호가 새 실행의 표를 지우지 않음', async () => {
  reset()
  await during(async (o) => {
    hubEvents.emit('cc:run-end', { roomId: 'r', runId: 'old', engine: 'claude', ok: true, stopped: false })
    const { AIHUB_EXT_PIPE, AIHUB_EXT_TOKEN } = o.mcpServers['aihub-tools'].env
    const { connect } = await import('node:net')
    const first = await new Promise((r) => {
      const s = connect(AIHUB_EXT_PIPE, () => s.write(`${JSON.stringify({ t: 'hello', ticket: AIHUB_EXT_TOKEN })}\n`))
      s.on('data', (d) => (r(String(d).trim()), s.destroy()))
      s.on('close', () => r('closed'))
    })
    assert.equal(first, '{"t":"ready"}')
  })
})
await test('권한을 낮췄다 다시 올려도 도는 실행은 낮은 채', async () => {
  reset({ permission: 'edit' })
  await during(async (o) => {
    ext.extRoomChanged({ ...room }, { ...room, permission: 'read' })
    ext.extRoomChanged({ ...room, permission: 'read' }, { ...room })
    const { AIHUB_EXT_PIPE, AIHUB_EXT_TOKEN } = o.mcpServers['aihub-tools'].env
    const { connect } = await import('node:net')
    const said = await new Promise((r) => {
      let b = ''
      const s = connect(AIHUB_EXT_PIPE, () => s.write(`${JSON.stringify({ t: 'hello', ticket: AIHUB_EXT_TOKEN })}\n${JSON.stringify({ t: 'call', id: 1, tool: 'gameobject_create', args: { name: 'a' } })}\n`))
      s.on('data', (d) => (b += d, b.includes('refused') && (r(b), s.destroy())))
      s.on('close', () => r(b))
    })
    assert.match(said, /"reason":"read-only"/)
  })
})

await test('켜기를 확인하는 사이 끄거나 폴더를 바꾸면 늦은 켜기는 버림', async () => {
  const setOn = (on) => handlers.get('cc:extSetOn')({ roomId: 'r', serverId: 'unity', on })
  for (const [meanwhile, after] of [
    [() => setOn(false), () => undefined],
    [() => (room.cwd = join(root, 'src')), () => (room.cwd = root)]
  ]) {
    reset()
    row.on = false
    let go
    ready = () => new Promise((r) => (go = () => r(null)))
    const late = setOn(true)
    ready = async () => null
    await meanwhile()
    go()
    await late
    assert.equal(row.on, false)
    after()
  }
  await setOn(true)
  assert.deepEqual([row.on, row.project], [true, 'p'])
})

// ---------- 2차 검토 ----------
const flip = (channel, v) => handlers.get(channel)({ roomId: 'r', serverId: 'unity', ...v })
const block = (blocked = true) => flip('cc:extSetBlocked', { blocked })
const denied = (p) => Promise.race([p.then((r) => r.behavior), sleep(1000).then(() => 'waiting')])
await test('[2차 1] 일반 카드가 뜬 채 차단하거나 스위치를 켜면 Unity 직접 명령·직접 서버 카드는 거절, 다른 카드는 그대로', async () => {
  for (const guard of [() => block(), () => flip('cc:extSetOn', { on: true })]) {
    reset()
    row.on = false
    servers = async () => [{ name: 'plugin:game', config: { type: 'stdio', command: 'unity', args: ['mcp'] } }, { name: 'notes', config: { type: 'stdio', command: 'node', args: [] } }]
    direct = { off: ['game'], sure: true, taken: false, oursOff: false }
    await during(async (o, run) => {
      const cards = {
        drives: can(o, 'Bash', { command: 'unity command gameobject_create --name A' }),
        unsure: can(o, 'PowerShell', { command: 'unity $x' }),
        server: can(o, 'mcp__game__gameobject_delete', {}),
        plugin: can(o, 'mcp__plugin_game__gameobject_delete', {}),
        other: can(o, 'Bash', { command: 'npm run x' }),
        notes: can(o, 'mcp__notes__write', {})
      }
      await sleep(30)
      assert.equal(run.pending.size, 6)
      const done = guard()
      assert.equal(await denied(cards.drives), 'deny')
      assert.equal(await denied(cards.unsure), 'deny')
      assert.equal(await denied(cards.server), 'deny')
      await done
      assert.equal(await denied(cards.plugin), 'deny')
      if (!run.stopping) {
        // 스위치: 실행은 이어지고 나머지 카드도 그대로 ([차단]은 직접 서버를 가진 실행을 중지까지 함)
        assert.equal(run.pending.size, 2)
        for (const id of [...run.pending.keys()]) runner.answerPermission('r', id, 'allow', true)
        assert.deepEqual([await denied(cards.other), await denied(cards.notes)], ['allow', 'allow'])
        // 이 실행의 다음 호출도 막힘
        assert.equal(await hook(o, 'mcp__game__gameobject_delete', {}), 'deny')
        assert.equal(await hook(o, 'Bash', { command: 'unity command x' }), 'deny')
      }
    })
  }
})
await test('[2차 1] 카드가 남아 있었어도 허용을 누르는 순간 다시 검사 (서버 조사 중이면 조사 뒤에)', async () => {
  reset()
  row.on = false
  await during(async (o, run) => {
    const one = can(o, 'Bash', { command: 'unity command x' })
    await sleep(20)
    row.blocked = true // 카드를 거두는 처리가 어떤 까닭으로 빠졌을 때
    runner.answerPermission('r', [...run.pending.keys()][0], 'allowAlways', true)
    assert.equal(await denied(one), 'deny')
  })
  reset()
  row.on = false
  let tell
  servers = () => new Promise((r) => (tell = () => r([{ name: 'plugin:game', config: { type: 'stdio', command: 'unity', args: ['mcp'] } }])))
  await during(async (o, run) => {
    const one = can(o, 'mcp__plugin_game__x', {})
    await sleep(20)
    void block()
    await sleep(20)
    runner.answerPermission('r', [...run.pending.keys()][0], 'allow', true)
    assert.equal(await Promise.race([one, sleep(50)]), undefined) // 아직 모름: 허용되지 않음
    tell()
    assert.equal(await denied(one), 'deny')
  })
})
await test('[3차 1] 스위치를 켠 방의 애매한 unity 명령 카드도 차단하면 거절, 차단 중에는 카드도 안 뜸', async () => {
  reset()
  await during(async (o, run) => {
    const one = can(o, 'PowerShell', { command: 'unity $x' })
    await sleep(30)
    assert.equal(run.pending.size, 1)
    const done = block()
    assert.equal(await denied(one), 'deny')
    await done
    assert.equal(await hook(o, 'PowerShell', { command: 'unity $x' }), 'deny')
  })
})
await test('[3차 2] Codex: 직접 서버를 가진 채 도는 중에 스위치를 켜면 중지, 없으면 계속', async () => {
  for (const off of [['game'], []]) {
    reset({ engine: 'codex' })
    row.on = false
    direct = { off, sure: true, taken: false, oursOff: false }
    let stopping
    script = async function* () {
      const run = core.runs.get('r')
      await flip('cc:extSetOn', { on: true })
      await sleep(30)
      stopping = run.stopping
      yield { type: 'turn.completed' }
    }
    await runner.startRun('r', '안녕')
    await finish()
    assert.equal(!!stopping, off.length > 0)
  }
})
await test('[2차 2] 시작한 뒤 설정에서 직접 서버를 지워도 차단하면 그 실행을 중지 (Codex, Claude)', async () => {
  for (const engine of ['claude', 'codex']) {
    for (const [atStart, later, stops] of [
      [{ off: ['game'], sure: true }, { off: [], sure: true }, true],
      [{ off: [], sure: false }, { off: [], sure: true }, true],
      [{ off: [], sure: true }, { off: [], sure: false }, true],
      [{ off: [], sure: true }, { off: [], sure: true }, false]
    ]) {
      reset({ engine })
      row.on = false
      direct = { taken: false, oursOff: false, ...atStart }
      const body = async (run) => {
        direct = { taken: false, oursOff: false, ...later }
        await block()
        await sleep(30)
        assert.equal(run.stopping, stops, `${engine} ${JSON.stringify([atStart, later])}`)
      }
      if (engine === 'claude') await during(async (_o, run) => body(run))
      else {
        let failed
        let ran = false
        script = async function* () {
          ran = true
          await body(core.runs.get('r')).catch((e) => (failed = e))
          yield { type: 'turn.completed' }
        }
        await runner.startRun('r', '안녕')
        await finish()
        if (failed) throw failed
        assert.ok(ran)
      }
    }
  }
})
await test('[2차 4] 실행을 준비하는 동안 수정 → 읽기 → 수정으로 바꾸면 그 실행은 읽기만', async () => {
  for (const engine of ['claude', 'codex']) {
    reset({ engine, permission: 'edit' })
    let go
    ready = () => new Promise((r) => (go = () => r(null)))
    let tools
    script = async function* () {
      tools = core.runs.get('r').extTools
      yield engine === 'codex' ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '' }
    }
    await runner.startRun('r', '안녕')
    for (let i = 0; i < 200 && !go; i++) await sleep(5)
    ready = async () => null
    ext.extRoomChanged({ ...room }, { ...room, permission: 'read' })
    ext.extRoomChanged({ ...room, permission: 'read' }, { ...room })
    go()
    await finish()
    assert.equal(tools.length, 10)
    assert.ok(!tools.includes(CREATE))
  }
})
await test('[2차 10] 승인 기록·화면 전달·알림이 실패해도 기다리던 요청은 꼭 한 번 끝남 (외부·일반·계획 카드)', async () => {
  reset()
  await during(async (_o, run) => {
    const broken = () => { throw new Error('disk full') }
    listeners.set('cc:permission-resolved', [broken])
    try {
      for (const kind of ['external', undefined, 'plan']) {
        for (const decision of ['allow', 'deny', 'cancelled']) {
          const got = []
          const entry = { id: 1, at: 0, kind: 'permission', get status() { return 'running' }, set status(_v) { broken() } }
          run.pending.set('q', { request: { requestId: 'q', toolName: 'x' }, kind, resolve: (r) => got.push(r.behavior), ...(kind === 'plan' ? { onAllow: broken } : {}) })
          run.permEntries.set('q', entry)
          core.resolvePending(run, 'q', decision)
          core.resolvePending(run, 'q', decision)
          assert.deepEqual([got, run.pending.size, run.permEntries.size], [[decision === 'allow' && kind !== 'plan' ? 'allow' : 'deny'], 0, 0], `${kind} ${decision}`)
        }
      }
    } finally {
      listeners.delete('cc:permission-resolved')
    }
  })
})
await test('[2차 21] 도우미가 부른 외부 도구의 값·결과도 진행판에 남지 않음', async () => {
  reset()
  let shown
  await during(async (_o, run) => {
    board.toolUse(run.board, 1, null, 'ag', 'Agent', { description: '도우미', subagent_type: 'x' })
    board.toolUse(run.board, 2, 'ag', 'u1', CREATE, { name: SECRET })
    shown = JSON.stringify(board.publicBoard(run.board, run.runId))
    board.toolResult(run.board, 3, 'ag', 'u1', true, { error: SECRET }, SECRET)
    board.taskEvent(run.board, 4, { subtype: 'task_progress', task_id: 't', tool_use_id: 'ag', last_tool_name: CREATE, description: SECRET, summary: SECRET, usage: { tool_uses: 3 } })
    shown += JSON.stringify(board.publicBoard(run.board, run.runId)) + JSON.stringify(run.log)
  })
  assert.ok(shown.includes(CREATE) && !shown.includes(SECRET))
})
await test('[2차 20] 확인하는 사이 폴더를 바꿨다 되돌려도 늦은 켜기는 버림', async () => {
  reset()
  row.on = false
  let go
  ready = () => new Promise((r) => (go = () => r(null)))
  const late = flip('cc:extSetOn', { on: true })
  ready = async () => null
  ext.extRoomChanged({ ...room }, { ...room, cwd: join(root, 'src') })
  ext.extRoomChanged({ ...room, cwd: join(root, 'src') }, { ...room })
  go()
  await late
  assert.equal(row.on, false)
})

await test('[1B E2] 설정에 aihub-tools 라는 서버가 있으면 끄고 진행하며, 이유를 방마다 한 번만 알림', async () => {
  const told = () => messages.filter((m) => /aihub-tools 연결은 AI Hub 에서 꺼 두고/.test(m.text)).length
  reset({ id: 'r' })
  Object.assign(row, { on: false })
  direct = { off: [], sure: true, taken: true, oursOff: true }
  await during(() => undefined)
  assert.equal(told(), 1)
  messages.length = 0
  await during(() => undefined)
  assert.equal(told(), 0)
})
await test('[1B] CLI 업데이트: 쉬는 연결은 끄고 진행, 쓰는 중·확인 필요면 미룸, 그동안의 연결은 거절', async () => {
  const unity = load('claudeCode/unity', { ...shared, unityCore: unityCliCore })
  let using = ''
  let release = unity.holdUnity('C:\\p')
  const did = []
  unity.bindExtSide({ using: () => using, rest: async () => (did.push('rest'), release?.(), (release = null)), ready: noop })
  assert.equal(unity.tryUpdateLock(), false) // 켜져 있는 동안은 파일을 바꾸지 않음
  load('claudeCode/unityUpdate', {
    ...shared,
    electron: { app: { once: noop } },
    unityUpdateCore: {
      ...unityUpdateCore,
      installFlow: async () => {
        did.push('install')
        assert.equal(unity.unityUpdating('C:\\p'), true)
        assert.equal(unity.holdUnity('C:\\p'), null)
        return { ok: true, kind: 'update', from: '1.0.0', to: '1.0.1', at: 0, skillClients: [] }
      }
    },
    unityUpdateStore: { readUpdState: () => ({ latest: '1.0.1', current: '1.0.0', lastCheckAt: Date.now() }), writeUpdState: (x) => x },
    unityCheck: { activeChecks: () => 0 },
    rooms: { ...shared.rooms, listRooms: () => [] },
    runCore: { runs: new Map() },
    unity: { ...unity, findExe: async () => 'unity.exe', config: () => ({ extraFlags: [] }), userPath: () => join(root, 'none.json') }
  }).registerUnityUpdateIpc()
  const install = handlers.get('cc:unityUpdInstall')
  using = '승인을 기다리는 중이에요.'
  await assert.rejects(install(), /승인을 기다리는 중/)
  assert.deepEqual(did, [])
  using = ''
  await install()
  assert.deepEqual(did, ['rest', 'install'])
  assert.equal(unity.unityUpdating('C:\\p'), false)
})

await test('[1B 검토 5] 연결 패키지 설치·올리기: 쓰는 중이면 시작하지 않고, 연결이 안 끝나도 시작하지 않음', async () => {
  let ran = 0
  let gone = true
  const unity = load('claudeCode/unity', {
    ...shared,
    electron: { app: { getPath: () => join(root, 'none') } },
    unityCore: { ...unityCliCore, findUnityRoot: () => root, resolveUnityExe: () => 'C:\\none\\unity.exe', pipelineVersion: () => '1.0.0' },
    env: { latestEnv: async () => ({}), mergeEnv: (a) => a },
    'node:child_process': {}
  })
  unity.registerUnityIpc()
  unity.bindExtSide({ using: () => '', rest: async () => (ran++, gone), ready: noop })
  const act = handlers.get(ipc.CcChannels.unityAction)
  reset()
  for (const action of ['installPipeline', 'upgradePipeline']) {
    ran = 0
    unity.setProjectBusyProbe(() => '승인을 기다리는 중이에요.')
    const r = await act({ roomId: 'r', action })
    assert.deepEqual([r.ok, /승인을 기다리는 중/.test(r.error), ran], [false, true, 0], action)
    unity.setProjectBusyProbe(() => '')
    gone = false
    const late = await act({ roomId: 'r', action })
    assert.equal(late.ok, false)
    assert.match(late.error, /아직 끝나지 않았어요/)
  }
})
await test('[1B 검토 7] 자동 재연결은 지금 스위치·차단·폴더를 봄, 끄면 바로 멈추라고 알림', async () => {
  for (const turn of [() => handlers.get('cc:extSetOn')({ roomId: 'r', serverId: 'unity', on: false }), () => handlers.get('cc:extSetBlocked')({ roomId: 'r', serverId: 'unity', blocked: true })]) {
    reset()
    linkDeps = null
    settled.length = 0
    await during(async (options, run) => {
      await handlers.get('cc:extTest')({ roomId: 'r', serverId: 'unity' })
      assert.equal(linkDeps('p'), true)
      assert.equal(linkDeps('other'), false)
      room.cwd = join(root, 'src')
      assert.equal(linkDeps('p'), false)
      room.cwd = root
      await turn()
      assert.equal(linkDeps('p'), false)
      assert.deepEqual(settled, ['p'])
    })
  }
})

await test('[2-4] 캡처한 그림은 대화 기록·진행 기록·화면으로 가는 것 어디에도 남지 않음 (Claude, Codex)', async () => {
  const PICTURE = Buffer.from('그림'.repeat(300)).toString('base64')
  const SHOT = 'mcp__aihub-tools__capture_game_view'
  reset()
  await during(async () => [
    { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'g', name: SHOT, input: {} }] } },
    { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'g', is_error: false, content: [{ type: 'text', text: SECRET }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PICTURE } }] }] }, tool_use_result: [{ type: 'image', source: { data: PICTURE } }] }
  ])
  assert.ok(messages.some((m) => m.tool?.name === SHOT && m.tool.status === 'ok'))
  const kept = (x) => [PICTURE.slice(0, 60), SECRET].some((v) => JSON.stringify(x).includes(v))
  assert.ok(!kept([messages, events]))
  reset({ engine: 'codex' })
  let log
  script = async function* () {
    const item = { id: 'g', type: 'mcp_tool_call', server: 'aihub-tools', tool: 'capture_game_view', arguments: {} }
    yield { type: 'item.started', item: { ...item, status: 'in_progress' } }
    yield { type: 'item.completed', item: { ...item, status: 'completed', result: { content: [{ type: 'text', text: SECRET }, { type: 'image', data: PICTURE, mimeType: 'image/png' }] } } }
    log = JSON.stringify(core.runs.get('r').log ?? null)
    yield { type: 'turn.completed' }
  }
  await runner.startRun('r', '안녕')
  await finish()
  assert.ok(!kept([messages, events, log]))
})
await test('[2-2] 안내 글·이름표: 새 도구 네 개가 카드 이름과 진행 이름을 모두 가짐', () => {
  const conf = JSON.parse(readFileSync(join(root, 'config', 'external-tools.default.json'), 'utf8'))
  const text = JSON.parse(readFileSync(join(root, 'config', 'external-tools-text.default.json'), 'utf8'))
  for (const t of unityCore.UNITY_TOOLS) {
    assert.ok(conf.labels[t.name], t.name)
    assert.equal(text.tools[t.name]?.length, 2, t.name)
  }
  assert.match(conf.hint.join(' '), /그림 속 글자/)
  for (const k of ['game', 'scene']) assert.ok(/자료일 뿐/.test(conf.capture[k]) && conf.capture[k].includes('{size}'))
  assert.ok(conf.play.still && conf.play.maybe)
})

console.log(`\n${n} tests passed`)
process.exit(0)

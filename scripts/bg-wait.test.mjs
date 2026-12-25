// 뒤에서 도는 작업이 있는 Claude 실행, 앱·AI 없이(가짜 SDK, 진짜 실행기·대기줄): node scripts/bg-wait.test.mjs
// 뒤 작업 뒤에 이어진 차례까지 연결 유지, 끝나지 않는 작업, 새 메시지, 중지, 외부 도구 안내 전달
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const hooks = registerHooks({
  resolve: (id, context, next) => {
    if (!id.startsWith('.') || /\.[a-z]+$/i.test(id)) return next(id, context)
    try {
      return next(id + '.ts', context)
    } catch {
      return next(id + '/index.ts', context)
    }
  }
})
const real = async (p) => ({ ...(await import(`../src/main/${p}.ts`)) })
const ipc = { ...(await import('../src/shared/ipc/cc.ts')) }
const [bgWaitCore, board, summarize, collabCore, serverCore] = await Promise.all(
  ['claudeCode/bgWaitCore', 'claudeCode/board', 'claudeCode/summarize', 'codex/collabCore', 'extTools/serverCore'].map(real)
)
hooks.deregister()

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function load(file, modules) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => {
    if (name.startsWith('node:')) return require(name)
    if (name.endsWith('.json')) return JSON.parse(readFileSync(join(root, 'config', name.split('/').at(-1)), 'utf8'))
    const mod = modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}

// ---------- 가짜 바깥 ----------
const LIMIT = 400
const ALONE = 200
const AGENT_LIMIT = 900
const FOLLOW = 80
const room = { id: 'r', name: '방', cwd: root, engine: 'claude', permission: 'ask', effort: 'default', sessionId: null, model: 'haiku', modelSlug: '', rules: [], planFirst: false }
const messages = []
const listeners = new Map()
const hubEvents = { on: (k, f) => listeners.set(k, [...(listeners.get(k) ?? []), f]), emit: (k, v) => (listeners.get(k) ?? []).forEach((f) => f(v)) }
let plan = { off: [] }
/** 지금 도는 가짜 CLI: 입력이 닫히고 살아 있는 작업이 없으면 끝남 */
let cli
class Cli {
  constructor(prompt, options) {
    Object.assign(this, { options, got: [], closed: false, out: [], calls: [], tasks: [], wake: noop })
    void (async () => {
      for await (const m of prompt) this.got.push(m.message.content)
      this.closed = true
      this.wake()
    })()
  }
  say(...m) {
    this.out.push(...m)
    this.wake()
  }
  init = () => this.say({ type: 'system', subtype: 'init', session_id: 's', model: 'haiku' })
  result = (o = {}) => this.say({ type: 'result', subtype: 'success', result: '', session_id: 's', ...o })
  setTasks(...tasks) {
    this.tasks = tasks
    this.say({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.map(([task_id, task_type, ambient]) => ({ task_id, task_type, description: '', ...(ambient ? { ambient } : {}) })) })
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.out.length) yield this.out.shift()
      if (this.aborted) throw new Error('aborted by user')
      if ( (this.closed && !this.tasks.length)) return
      await new Promise((r) => (this.wake = r))
    }
  }
  getContextUsage = async () => ({})
  mcpServerStatus = async () => []
  interrupt = async () => {
    this.calls.push(this.closed ? 'interrupt-too-late' : 'interrupt')
    this.tasks = []
    return { still_queued: [] }
  }
  stopTask = async (id) => {
    this.calls.push(`stop ${id}`)
    if (stopFails === 'error') throw new Error('no')
    if (stopFails === 'late') return new Promise(noop)
    this.setTasks(...this.tasks.filter(([t]) => t !== id))
  }
}
let runsMade = 0
let stopFails = ''
const m = {
  ipc,
  events: { hubEvents },
  rooms: {
    getRoom: () => room,
    addMessage: (roomId, role, text, extra) => (messages.push({ roomId, role, text, id: messages.length + 1, ...(role === 'tool' ? { tool: extra } : {}) }), messages.at(-1)),
    permsOf: () => ['read', 'ask', 'edit'],
    setSessionId: noop
  },
  board, summarize, collabCore, serverCore,
  bgWaitCore: { ...bgWaitCore, BG_LIMITS: { shell: LIMIT, agent: AGENT_LIMIT, alone: ALONE }, BG_FOLLOW_MS: FOLLOW },
  models: { supportedEffort: (r) => ({ effort: r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { exePath: async () => 'claude.exe' },
  winSandboxCore: await import('../src/main/codex/winSandboxCore.ts'),
  attachments: { promptText: (t) => t },
  roomHelpers: { prepareHelpers: async () => undefined, writeLive: noop },
  runAuth: { noticeText: (k) => `[${k}]`, loginLost: () => false },
  extTools: { planExt: async () => plan, extGuarded: () => false },
  'claude-agent-sdk': { query: ({ prompt, options }) => {
    runsMade++
    const c = (cli = new Cli(prompt, options))
    options.abortController.signal.addEventListener('abort', () => (c.calls.push('abort'), (c.aborted = true), c.wake()))
    return c
  } }
}
m.runCore = load('claudeCode/runCore', m)
m.runner = load('claudeCode/runner', m)
const midrun = load('claudeCode/midrun', m)
const { runs } = m.runCore
const live = () => runs.get('r')
const send = (text, mode) => midrun.sendMessage('r', text, null, mode)
const until = async (f, what) => {
  for (let i = 0; i < 400 && !f(); i++) await sleep(5)
  assert.ok(f(), `${what}: ${messages.at(-1)?.text}`)
}
const ended = () => until(() => !runs.size, '실행이 끝나야 함')
async function begin(o = {}, opts) {
  messages.length = 0
  runsMade = 0
  cli = undefined
  plan = { off: [] }
  Object.assign(room, { permission: 'ask', planFirst: false, sessionId: null, model: 'haiku' }, o)
  assert.equal((opts ? await m.runner.startRun('r', '시작', null, opts) : await send('시작')).ok, true)
  await until(() => cli, 'CLI 가 시작돼야 함')
  cli.init()
}
const SHELL = ['sh', 'local_bash']
const AGENT = ['ag', 'local_agent']
let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

await test('순수 판단: 살아 있는 작업만 세고, 목록이 이상해도 멈추지 않음', () => {
  assert.deepEqual([...bgWaitCore.liveTasks([{ task_id: 'a', task_type: 'local_bash' }, { task_id: 'b', ambient: true }, null, {}, 3], new Map(), 5)], [['a', { type: 'local_bash', at: 5 }]])
  assert.equal(bgWaitCore.liveTasks([{ task_id: 'a' }], new Map([['a', { type: 'x', at: 1 }]]), 9).get('a').at, 1)
  assert.equal(bgWaitCore.liveTasks('x', new Map(), 0).size, 0)
  const L = { shell: 60, agent: 180, alone: 10 }
  const due = (type, at, person) => bgWaitCore.deadlineOf({ type, at }, 100, person, L)
  assert.deepEqual([due('local_bash', 0, true), due('local_agent', 0, true), due('local_agent', 0, false)], [160, 280, 110])
  assert.deepEqual([due('local_bash', 150, true), due('local_bash', 270, true), due('local_bash', 150, false)], [210, 280, 110]) // 늦게 띄운 것도 최종 상한 안
})
await test('뒤 작업 없는 대화: 답이 오면 바로 입력을 닫음', async () => {
  await begin()
  cli.result()
  await sleep(20)
  assert.ok(cli.closed)
  await ended()
})
await test('뒤 셸이 끝나고 이어진 차례가 마칠 때까지 열어 둠, 그 뒤 바로 닫음', async () => {
  await begin()
  cli.setTasks(SHELL)
  cli.result()
  await sleep(FOLLOW * 2)
  assert.equal(cli.closed, false)
  cli.setTasks()
  cli.init()
  await sleep(FOLLOW * 2) // 이어진 차례가 길어도
  assert.equal(cli.closed, false)
  const h = await cli.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {}, tool_use_id: 't' })
  assert.notEqual(h.hookSpecificOutput?.permissionDecision, 'deny')
  cli.result()
  await sleep(20)
  assert.ok(cli.closed)
  await ended()
})
await test('차례 중에 끝난 작업: 알림 차례가 곧 올 수 있어 잠깐 기다리고, 없으면 닫음', async () => {
  await begin()
  cli.setTasks(SHELL)
  cli.setTasks()
  cli.result()
  await sleep(20)
  assert.equal(cli.closed, false)
  cli.init()
  await sleep(FOLLOW * 2)
  assert.equal(cli.closed, false)
  cli.result()
  await ended()
  await begin()
  cli.setTasks(SHELL)
  cli.result()
  await sleep(20)
  cli.setTasks() // 이어진 차례 없음
  await ended()
})
await test('살림용(ambient) 작업은 기다리지 않음', async () => {
  await begin()
  cli.say({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'w', task_type: 'x', ambient: true }] })
  cli.result()
  await sleep(20)
  assert.ok(cli.closed)
  await ended()
})
await test('끝나지 않는 셸: 시간이 다 되면 그 작업만 멈추고 알린 뒤 끝남', async () => {
  await begin()
  cli.setTasks(SHELL)
  cli.result()
  await sleep(LIMIT / 2)
  assert.equal(cli.closed, false)
  await ended()
  assert.deepEqual(cli.calls, ['stop sh'])
  assert.deepEqual(messages.filter((x) => x.role === 'system').map((x) => x.text), ['[backgroundLimit]'])
})
await test('하위 Agent: 사람이 있는 방은 더 기다리고, 예약 실행은 시간이 되면 끝남', async () => {
  await begin()
  cli.setTasks(AGENT)
  cli.result()
  await sleep(LIMIT * 1.5)
  assert.deepEqual([cli.closed, cli.calls], [false, []])
  await ended() // 최종 상한
  assert.deepEqual(cli.calls, ['stop ag'])
  await begin({}, { scheduled: true })
  cli.setTasks(AGENT)
  cli.result()
  await ended()
  assert.deepEqual(cli.calls, ['stop ag'])
})
await test('사람이 없는 실행: 이어진 차례가 또 뒤 작업을 띄워도 기다리는 시간은 늘지 않음', async () => {
  await begin({}, { scheduled: true })
  const from = Date.now()
  cli.setTasks(SHELL)
  cli.result()
  await sleep(ALONE * 0.6)
  cli.setTasks(['sh2', 'local_bash'])
  cli.init()
  cli.result()
  await ended()
  assert.ok(Date.now() - from < LIMIT * 0.9)
})
await test('기다리는 동안 새 메시지: 바로 전달되고, 대기줄 메시지도 답이 끝나면 하나씩 전달', async () => {
  await begin()
  cli.setTasks(SHELL)
  assert.equal((await send('둘', 'queue')).how, 'queued')
  assert.equal((await send('셋', 'queue')).how, 'queued')
  assert.deepEqual(cli.got, ['시작'])
  cli.result()
  await until(() => cli.got.length === 2, '첫 대기 메시지')
  await sleep(20)
  assert.deepEqual([cli.got, midrun.queueSnapshot('r').queue.length], [['시작', '둘'], 1])
  cli.init()
  cli.result()
  await until(() => cli.got.length === 3, '둘째 대기 메시지')
  cli.init()
  cli.result()
  await sleep(20)
  assert.equal((await send('넷')).how, 'steered')
  cli.init()
  cli.result()
  await sleep(20)
  assert.equal((await send('다섯', 'queue')).ok, true)
  await until(() => cli.got.length === 5, '쉬는 동안 대기로 보낸 메시지')
  assert.deepEqual([cli.got.slice(3), runsMade, midrun.queueSnapshot('r').queue.length], [['넷', '다섯'], 1, 0])
  await m.runner.stopRun('r')
  await ended()
})
await test('기다리는 동안 권한을 낮추거나 계획 먼저 받기를 켜면: 옛 권한으로 돌지 않고 새 실행을 기다림', async () => {
  for (const change of [{ permission: 'read' }, { planFirst: true }, { model: 'opus' }]) {
    await begin()
    cli.setTasks(SHELL)
    cli.result()
    await sleep(20)
    Object.assign(room, change)
    assert.equal((await send('바꿔 줘')).how, 'queued')
    const first = cli
    assert.deepEqual(first.got, ['시작'])
    await until(() => cli !== first, '앞 실행이 끝나면 새 실행')
    await until(() => cli.got.length, '새 실행의 메시지')
    assert.deepEqual([cli.got, runsMade], [['바꿔 줘'], 2])
    if (change.permission) assert.ok(cli.options.disallowedTools.includes('Bash'))
    cli.init()
    cli.result()
    await ended()
  }
})
await test('[중지]: 입력이 열린 채 중단을 전하고 나서 닫음, 대기줄은 멈춤', async () => {
  await begin()
  cli.setTasks(SHELL)
  cli.result()
  await sleep(20)
  await m.runner.stopRun('r')
  await ended()
  assert.deepEqual([cli.calls, cli.closed], [['interrupt'], true])
})
await test('실패한 답 뒤에는 대기 메시지를 저절로 보내지 않음', async () => {
  await begin()
  cli.setTasks(SHELL)
  await send('둘', 'queue')
  cli.result({ subtype: 'error_during_execution', is_error: true, errors: ['x'] })
  await sleep(40)
  assert.deepEqual(cli.got, ['시작'])
  await m.runner.stopRun('r')
  await ended()
  await sleep(20)
  assert.equal(midrun.queueSnapshot('r').queueHold.reason, 'stopped')
  midrun.forgetRoom('r')
})
await test('외부 도구 안내: 새 대화는 시스템 안내로, 이어 가는 대화는 바뀌었을 때만 메시지와 함께', async () => {
  const turn = async (lead, sessionId = 's', text = '시작', answer = {}) => {
    messages.length = 0
    cli = undefined
    room.sessionId = sessionId
    plan = { off: [], ...(lead ? { ext: { lead, tools: [], paths: { exe: 'x', script: 'y' }, secret: { pipe: 'p', ticket: 't' } } } : {}) }
    await send(text)
    await until(() => cli?.got.length || messages.some((x) => x.role === 'error'), '시작')
    assert.ok(cli, messages.at(-1)?.text)
    const got = cli.got[0]
    assert.equal(messages.find((x) => x.role === 'user').text, text) // 방에 남는 글은 그대로
    cli.init()
    if (answer) cli.say({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '답' }] }, ...answer })
    cli.result(answer && !answer.error ? {} : { subtype: 'error_during_execution', is_error: true, errors: ['x'] })
    await ended()
    return got
  }
  // 이 시험은 안내의 전달만 봄 (서버 구성 검사는 ext-tools-run.test.mjs)
  const check = m.collabCore.claudeMcpProblem
  m.collabCore.claudeMcpProblem = () => null
  assert.equal(await turn('바꾸기 됨', null), '시작')
  assert.equal(await turn('바꾸기 됨'), '시작')
  assert.match(await turn('읽기만'), /^읽기만\n\n---\n\n시작$/)
  assert.equal(await turn('읽기만'), '시작')
  assert.match(await turn('바꾸기 됨'), /^바꾸기 됨/)
  assert.equal(await turn('읽기만', 's', '/init'), '/init')
  assert.match(await turn('읽기만'), /^읽기만/)
  await turn('바꾸기 됨')
  // [검토 6] 모델이 답하기 전에 실패했으면 다음에 다시 전달
  assert.match(await turn('읽기만', 's', '시작', null), /^읽기만/)
  assert.match(await turn('읽기만', 's', '시작', { error: 'server_error' }), /^읽기만/)
  assert.match(await turn('읽기만'), /^읽기만/)
  assert.equal(await turn('읽기만'), '시작')
  await turn(null)
  assert.match(await turn('읽기만'), /^읽기만/)
  m.collabCore.claudeMcpProblem = check
})
// ---------- Codex 검토 1~6 ----------
await test('[검토 1] 권한을 낮추면 기다리는 중·후속 차례 직전·후속 차례 중 어디서도 옛 실행에 안 들어감 (안 바꿨으면 들어감)', async () => {
  for (const change of [{ permission: 'read' }, { planFirst: true }, { model: 'opus' }, {}]) {
    for (const when of ['waiting', 'before', 'inside']) {
      await begin({ permission: 'edit' })
      const first = cli
      cli.setTasks(SHELL)
      cli.result()
      await sleep(10)
      if (when !== 'waiting') cli.setTasks()
      if (when === 'inside') cli.init()
      await sleep(10)
      Object.assign(room, change)
      const same = !Object.keys(change).length
      assert.equal((await send('다음')).how, same ? 'steered' : 'queued', `${when} ${JSON.stringify(change)}`)
      if (!same) {
        assert.deepEqual(first.got, ['시작'])
        if (when === 'waiting') cli.setTasks()
        if (when === 'inside') cli.result()
        await until(() => cli !== first && cli.got.length, '새 실행')
        assert.deepEqual(cli.got, ['다음'])
      }
      cli.init()
      cli.setTasks()
      cli.result()
      await ended()
    }
  }
})
await test('[검토 1] 뒤 작업으로 남은 적 없는 보통 실행의 끼워 넣기는 전과 같음', async () => {
  await begin({ permission: 'edit' })
  room.permission = 'read'
  assert.equal((await send('추가')).how, 'steered')
  cli.result()
  await ended()
})
await test('[검토 2] 작업 멈추기가 실패하거나 답이 없어도 강제 종료로 끝나고, 오류 카드는 없음', async () => {
  for (const [how, scheduled] of [['error', true], ['late', true], ['error', false]]) {
    stopFails = how
    await begin({}, scheduled ? { scheduled } : undefined)
    cli.setTasks(SHELL)
    cli.result()
    for (let i = 0; i < 800 && runs.size; i++) await sleep(10)
    assert.equal(runs.size, 0, how)
    assert.deepEqual(cli.calls, ['stop sh', 'abort'])
    assert.ok(!messages.some((x) => x.role === 'error'))
  }
  stopFails = ''
})
await test('[검토 3] Agent 가 살아 있어도 셸은 제 시간에 멈추고, Agent 는 계속, 저절로 시작된 차례는 시간을 늘리지 못함', async () => {
  await begin()
  const from = Date.now()
  cli.setTasks(SHELL, AGENT)
  cli.result()
  await sleep(LIMIT * 0.6)
  cli.init()
  cli.result()
  await until(() => cli.calls.length, '셸 멈춤')
  assert.ok(Date.now() - from < LIMIT * 1.4)
  assert.deepEqual([cli.calls, cli.tasks.map(([id]) => id), cli.closed], [['stop sh'], ['ag'], false])
  await ended()
  assert.deepEqual(cli.calls.slice(0, 2), ['stop sh', 'stop ag'])
  assert.ok(Date.now() - from < AGENT_LIMIT * 1.4)
})
await test('[검토 4] 중지·오류로 보류된 메시지는 다른 실행이 기다리기 시작해도 저절로 안 감', async () => {
  for (const end of ['stop', 'error']) {
    await begin()
    await send('보류', 'queue')
    if (end === 'stop') await m.runner.stopRun('r')
    else cli.result({ subtype: 'error_during_execution', is_error: true, errors: ['x'] })
    await ended()
    await until(() => midrun.queueSnapshot('r').queueHold, '보류')
    await begin()
    cli.setTasks(SHELL)
    cli.result()
    await sleep(30)
    assert.deepEqual([cli.got, midrun.queueSnapshot('r').queue.length], [['시작'], 1])
    midrun.forgetRoom('r')
    await m.runner.stopRun('r')
    await ended()
  }
})
await test('[검토 5] 앱이 만든 실행([반영해 줘])이 기다리는 동안에는 사람 메시지를 합치지 않음', async () => {
  await begin({}, { reviewFix: true })
  const first = cli
  cli.setTasks(SHELL)
  cli.result()
  await sleep(20)
  assert.equal((await send('다른 일')).how, 'queued')
  cli.setTasks()
  await until(() => cli !== first && cli.got.length, '새 실행')
  assert.deepEqual([first.got, cli.got], [['시작'], ['다른 일']])
  cli.init()
  cli.result()
  await ended()
})
console.log(`${n}개 통과`)
process.exit(0)

// 같은 실패를 되풀이하면 알려 주기 (앱·AI 없이): node scripts/repeat-fail.test.mjs
// 앞쪽 = 세는 법(repeatFailCore), 뒤쪽 = 진짜 실행기 두 개에 가짜 SDK 를 물려 거절·끼워 넣기·하위 AI·제외 대상을 확인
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
const [repeatFailCore, bgWaitCore, board, summarize, collabCore, serverCore, winSandboxCore, rules, ask] = await Promise.all(
  ['claudeCode/repeatFailCore', 'claudeCode/bgWaitCore', 'claudeCode/board', 'claudeCode/summarize', 'codex/collabCore', 'extTools/serverCore', 'codex/winSandboxCore', 'claudeCode/rules', 'claudeCode/ask'].map(real)
)
hooks.deregister()
const { cleanError, newRepeatFail } = repeatFailCore
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const config = JSON.parse(readFileSync(join(root, 'config/error-explain.default.json'), 'utf8'))

let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

// ---------- 세는 법 ----------
function counter(limit = 3) {
  const told = []
  const c = newRepeatFail(limit, (agent, times) => told.push([agent ? 'agent' : 'main', times]))
  let id = 0
  const run = (failed, text, o = {}) => {
    const i = o.id ?? `t${++id}`
    c.used(o.scope ?? '', i, o.tool ?? 'Bash', o.input ?? { command: 'build' })
    c.result(i, failed, text, o.code)
  }
  return { c, told, fail: (text = 'boom', o) => run(true, text, o), ok: (o) => run(false, 'ok', o) }
}

await test('3번째에 한 번, 4번째부터 조용', () => {
  const t = counter()
  t.fail()
  t.fail()
  assert.deepEqual(t.told, [])
  for (let i = 0; i < 5; i++) t.fail()
  assert.deepEqual(t.told, [['main', 3]])
})
await test('사이에 다른 작업(성공·실패)이 끼어도 이어서 셈', () => {
  const t = counter()
  for (let i = 0; i < 3; i++) {
    t.fail()
    t.ok({ tool: 'Edit', input: { file_path: 'a', new_string: String(i) } })
    t.fail(`다른 오류 ${i}`, { input: { command: 'other' } })
  }
  assert.deepEqual(t.told, [['main', 3]])
})
await test('같은 작업이 성공하거나 오류 글이 달라지면 그 작업만 처음부터', () => {
  const t = counter()
  const B = { input: { command: 'b' } }
  t.fail(); t.fail(); t.fail('x', B); t.fail('x', B)
  t.ok()
  t.fail(); t.fail()
  assert.deepEqual(t.told, [])
  t.fail('x', B) // b 는 그대로 3번째
  assert.equal(t.told.length, 1)
  const u = counter()
  u.fail('a'); u.fail('a'); u.fail('b'); u.fail('b')
  assert.equal(u.told.length, 0)
  u.fail('b')
  assert.equal(u.told.length, 1)
})
await test('오류 글이 비었거나 종료 코드만 있으면 세지도 끊지도 않음', () => {
  for (const [text, code] of [['', 1], [null, 1], ['  \n', 1], ['Exit code 1'], ['Exit code 1\nShell cwd was reset to C:\\x'], ['<tool_use_error></tool_use_error>'], [[{ type: 'image' }]], ['\x1b[0m', 2]]) {
    const t = counter()
    for (let i = 0; i < 5; i++) t.fail(text, { code })
    assert.equal(t.told.length, 0, `글: ${JSON.stringify(text)}`)
  }
  const t = counter()
  t.fail(); t.fail(''); t.fail(); t.fail('')
  assert.equal(t.told.length, 0)
  t.fail()
  assert.equal(t.told.length, 1)
})
await test('한꺼번에 보낸 똑같은 호출은 한 번으로 셈', () => {
  const t = counter()
  const batch = (k) => {
    for (const i of [1, 2, 3, 4]) t.c.used('', `${k}-${i}`, 'Bash', { command: 'build' })
    for (const i of [1, 2, 3, 4]) t.c.result(`${k}-${i}`, true, 'boom')
  }
  batch('a'); batch('b')
  assert.equal(t.told.length, 0)
  batch('c')
  assert.equal(t.told.length, 1)
})
await test('본 AI 와 하위 AI 마다 따로 세고, 알림은 방 전체에서 한 번', () => {
  const t = counter()
  for (const scope of ['', 'A', 'B']) for (let i = 0; i < 2; i++) t.fail('boom', { scope })
  assert.deepEqual(t.told, [])
  t.fail('boom', { scope: 'A' })
  t.fail('boom', { scope: 'B' })
  t.fail()
  assert.deepEqual(t.told, [['agent', 3]])
})
await test('사용자가 거절한 호출은 세지도 끊지도 않음 (거절이 호출보다 먼저 알려져도)', () => {
  const t = counter()
  t.fail(); t.fail()
  for (const id of ['r1', 'r2', 'r3', 'r4']) {
    t.c.refused(id)
    t.fail('거절했어요', { id })
  }
  assert.equal(t.told.length, 0)
  t.fail()
  assert.equal(t.told.length, 1)
})
await test('끼워 넣으면 횟수만 처음부터, 이미 알렸으면 다시 알리지 않음', () => {
  const t = counter()
  t.fail(); t.fail(); t.c.reset(); t.fail(); t.fail()
  assert.equal(t.told.length, 0)
  t.fail()
  t.c.reset()
  for (let i = 0; i < 4; i++) t.fail()
  assert.equal(t.told.length, 1)
})
await test('끼워 넣기 전에 시작한 호출은 결과가 나중에 와도 세지 않음', () => {
  const t = counter()
  for (const id of ['a', 'b', 'c']) t.c.used('', id, 'Bash', { command: 'build' })
  t.c.reset()
  for (const id of ['a', 'b', 'c']) t.c.result(id, true, 'boom')
  t.fail(); t.fail()
  assert.equal(t.told.length, 0)
  t.fail()
  assert.equal(t.told.length, 1)
})
await test('끼워 넣기 전에 시작한 호출이 늦게 성공해도 새 횟수를 지우지 않음', () => {
  const t = counter()
  t.c.used('', 'old', 'Bash', { command: 'build' })
  t.c.reset()
  t.fail(); t.fail()
  t.c.result('old', false, 'ok')
  t.fail()
  assert.equal(t.told.length, 1)
})
await test('시각·걸린 시간·색·로그 파일 이름만 다르면 같은 오류', () => {
  const same = (a, b) => assert.equal(cleanError(a), cleanError(b), `${a} / ${b}`)
  same('fail 12:01:02', 'fail 09:41:59')
  same('at 2026-12-29T01:02:03.123Z x', 'at 2026-12-30T11:12:13.9Z x')
  same('2026. 12. 29. 오전 1:02:03 실패', '2026. 12. 30. 오후 11:02:03 실패')
  same('[1:02 PM] no', '[11:45 AM] no')
  same('Done in 1.23s', 'Done in 45.6s')
  same('took 120ms', 'took 9 ms')
  same('took 1,234.5 ms', 'took 987 ms')
  same('a,5s', 'a,6s')
  same('built in 1m 2s', 'built in 13m 40.5s')
  same('경과: 3초', '경과: 12초')
  same('경과 시간: 00:00:01.23', '경과 시간: 00:00:09.99')
  same('\x1b[31merror\x1b[0m x', 'error x')
  same('e\n[전체 로그: C:/t/run-1.log]', 'e\n[전체 로그: C:/t/run-2.log]')
  same([{ type: 'text', text: 'boom' }], 'boom')
})
await test('뜻이 다른 숫자는 그대로: 종료 코드, 줄 번호, 오류 번호, 버전', () => {
  const differ = (a, b) => assert.notEqual(cleanError(a), cleanError(b), `${a} / ${b}`)
  differ('Exit code 1\nboom', 'Exit code 2\nboom')
  differ('a.ts:12:34 error', 'a.ts:12:35 error')
  differ('a.ts:12:34:56 error', 'a.ts:12:35:56 error')
  differ('CS0246', 'CS0103')
  differ('Unity 2022.3.10', 'Unity 2022.3.11')
  differ('3 errors', '4 errors')
  const t = counter()
  for (const code of [1, 2, 1, 2, 1, 2]) t.fail('boom', { code })
  assert.equal(t.told.length, 0)
})
await test('입력: 열쇠 순서와 셸 명령에 붙은 설명은 무시, 명령이 다르면 다른 작업', () => {
  const t = counter()
  t.fail('x', { input: { command: 'b', description: '빌드', timeout: 5 } })
  t.fail('x', { input: { timeout: 5, command: 'b', description: '다시 빌드' } })
  t.fail('x', { input: { command: 'b -v', timeout: 5 } })
  t.fail('x', { tool: 'PowerShell', input: { command: 'b', timeout: 5 } })
  assert.equal(t.told.length, 0)
  t.fail('x', { input: { command: 'b', timeout: 5 } })
  assert.equal(t.told.length, 1)
})
await test('이상한 값·예외·많은 작업에도 멈추지 않음, 횟수가 이상하면 3', () => {
  const loop = {}
  loop.me = loop
  const c = newRepeatFail(3, () => { throw new Error('boom') })
  c.used('', 'x', 'Bash', loop)
  c.result('x', true, 'e')
  c.result('모르는 id', true, 'e')
  c.refused(undefined)
  for (let i = 0; i < 3; i++) (c.used('', `y${i}`, 'T', null), c.result(`y${i}`, true, 'e'))
  for (const bad of [undefined, 0, 1, -2, 2.5, '5', 1e9, null]) {
    const t = counter(bad)
    t.fail(); t.fail()
    assert.equal(t.told.length, 0)
    t.fail()
    assert.equal(t.told.length, 1)
  }
  const t = counter()
  t.fail(); t.fail()
  for (let i = 0; i < 2000; i++) t.fail('e', { input: { command: `c${i}` } })
  t.fail() // 오래된 것은 버려져 다시 1번째
  assert.equal(t.told.length, 0)
})
await test('10만 글자짜리 나쁜 오류 글도 하나에 100ms 안', () => {
  const parts = [
    '1', '1,', '11,', '1.', '1.1,', '1:', '12:34:', '12:34:56 ', '1 ', '1,1 ', ' ', '\n', '\t', ',', '.', ':', '-', '가', '(', '<',
    '\x1b', '\x1b[', '\x1b[0;', '\x1b]', '\x1b]a', '1m', '1m ', '1m 1', '1s', '1초', '1초과', '2026-', '2026-1-', '2026-12-29 ',
    '2026-12-29T12:34', '2026. 1. ', '오전', '오전 1:', '오후 12:34:', 'no output', '(no output', '<tool_use_error>', '[전체 로그: ',
    '[전체 로그: \n', 'Shell cwd was reset to \n', 'Exit code '
  ]
  cleanError('준비 1s')
  for (const p of parts) for (const pre of ['', '1', '\x1b[', '\x1b]']) for (const end of ['', 'x']) {
    const s = (pre + p.repeat(Math.ceil(100_000 / p.length))).slice(0, 100_000 - end.length) + end
    // 다른 일로 PC 가 잠깐 바쁜 것과 구별: 셋 중 가장 빠른 것
    let best = Infinity
    for (let i = 0; i < 3 && best >= 100; i++) {
      const at = performance.now()
      cleanError(s)
      best = Math.min(best, performance.now() - at)
    }
    assert.ok(best < 100, `${JSON.stringify(pre + p)} … ${Math.round(best)}ms`)
  }
})
await test('설정: 문구와 횟수', () => {
  assert.equal(config.repeatFail.count, 3)
  for (const k of ['repeatFail', 'repeatFailAgent']) assert.ok(config.notices[k].includes('{n}번') && !/낭비/.test(config.notices[k]))
})

// ---------- 진짜 실행기 + 가짜 SDK ----------
const require = createRequire(import.meta.url)
const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const room = { id: 'r', name: '방', cwd: root, engine: 'claude', permission: 'ask', effort: 'default', sessionId: null, model: 'haiku', modelSlug: '', rules: [], planFirst: false }
const messages = []
const signals = []
const cards = []
const hubEvents = { on: noop, emit: (k, v) => (k === 'cc:run-repeat-fail' ? signals.push(v) : k === 'cc:permission' ? cards.push(v) : 0) }
let script
let codexScript
let options
let gateSays = null
const m = {
  ipc, repeatFailCore, bgWaitCore, board, summarize, collabCore, serverCore, winSandboxCore, rules, ask,
  events: { hubEvents },
  electron: { app: { isPackaged: false } },
  rooms: {
    getRoom: () => room,
    addMessage: (roomId, role, text, tool) => (messages.push({ roomId, role, text, id: messages.length + 1, tool }), messages.at(-1)),
    updateToolMessage: (x, tool) => ({ ...x, tool }),
    permsOf: () => ['read', 'ask', 'edit'],
    setSessionId: noop
  },
  models: { supportedEffort: (r) => ({ effort: r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { exePath: async () => 'claude.exe', codexExePath: async () => 'codex.exe', codexPathDirs: () => [] },
  attachments: { promptText: (t) => t },
  explainRules: { explainFor: () => [], toolNoteHint: () => '' },
  errorExplainRules: { repeatFailCount: () => config.repeatFail.count },
  roomHelpers: { prepareHelpers: async () => undefined },
  runAuth: { noticeText: (k) => config.notices[k], loginLost: () => false },
  genImages: { postLinkedImages: async () => 0 },
  extTools: { planExt: async () => ({ off: [] }), extCommand: () => gateSays, extDirectDeny: () => '외부 도구 규칙으로 막혔어요' },
  'claude-agent-sdk': {
    query: (q) => {
      options = q.options
      return Object.assign(script(), { getContextUsage: async () => ({}), mcpServerStatus: async () => [], interrupt: async () => ({}) })
    }
  },
  'codex-sdk': { Codex: class { startThread() { return { runStreamed: async () => ({ events: codexScript() }) } } } }
}
function load(file) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => {
    if (name.startsWith('node:')) return require(name)
    const mod = m[name] ?? m[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}
m.runCore = load('claudeCode/runCore')
m['../codex/runner'] = load('codex/runner')
m.devFake = load('claudeCode/devFake')
const runner = load('claudeCode/runner')
const { runs } = m.runCore
const lines = () => messages.filter((x) => x.role === 'system').map((x) => x.text)
const LINE = config.notices.repeatFail.replace('{n}', '3')
const AGENT_LINE = config.notices.repeatFailAgent.replace('{n}', '3')

let last
async function play(engine, fn, o = {}, text = '시작') {
  Object.assign(room, { engine, permission: 'ask', rules: [], teamId: undefined }, o)
  messages.length = signals.length = cards.length = 0
  gateSays = null
  let failed
  const wrap = async function* () {
    try {
      yield* fn()
    } catch (e) {
      failed = e
    }
    yield engine === 'codex' ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '', session_id: 's' }
  }
  script = codexScript = wrap
  const r = await runner.startRun('r', text)
  assert.equal(r.ok, true, r.error)
  last = runs.get('r')
  for (let i = 0; i < 4000 && runs.size; i++) await sleep(5)
  assert.equal(runs.size, 0)
  if (failed) throw failed
  await sleep(0)
  assert.equal(repeatFailCore.repeatOf(last), undefined) // 끝나면 버림
}
let ids = 0
const use = (id, name, input, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } })
const back = (id, text, parent = null, bad = true) => ({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: bad, content: text }] } })
function* fails(times, { name = 'Bash', input = { command: 'build' }, text = 'Exit code 1\nboom SECRET', parent = null } = {}) {
  for (let i = 0; i < times; i++) {
    const id = `u${++ids}`
    yield use(id, name, input, parent)
    yield back(id, text, parent)
  }
}
/** Claude 가 승인을 묻는 호출 하나: 카드가 뜬 뒤 act 가 답함 */
async function* asked(act, tool = 'Bash', input = { command: 'build' }) {
  const id = `u${++ids}`
  yield use(id, tool, input)
  const seen = cards.length
  const answer = options.canUseTool(tool, input, { toolUseID: id, signal: new AbortController().signal })
  for (let i = 0; i < 200 && cards.length === seen; i++) await sleep(1)
  assert.equal(cards.length, seen + 1, '카드가 떠야 함')
  act(cards.at(-1).requestId)
  const r = await answer
  assert.equal(r.behavior, 'deny')
  yield back(id, r.message)
}

await test('Claude: 줄 한 번 + 신호 한 번, 명령·오류 글은 없음, 실행은 계속', async () => {
  await play('claude', () => fails(5))
  assert.deepEqual(lines(), [LINE])
  assert.deepEqual(signals, [{ roomId: 'r', runId: last.runId }])
  assert.equal(last.ok, true)
})
await test('Claude 하위 AI: 하위 AI 문구, 방 전체에서 한 번', async () => {
  await play('claude', function* () {
    yield* fails(3, { parent: 'A' })
    yield* fails(3, { parent: 'B' })
    yield* fails(3)
  })
  assert.deepEqual(lines(), [AGENT_LINE])
  assert.equal(signals.length, 1)
})
await test('Claude: 카드에서 거절하면 세지도 끊지도 않음 (승인·질문 카드)', async () => {
  const no = (id) => runner.answerPermission('r', id, 'deny', true)
  const q = { questions: [{ question: '무엇?', header: 'h', multiSelect: false, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }] }] }
  await play('claude', async function* () {
    yield* fails(2)
    for (let i = 0; i < 4; i++) yield* asked(no)
    for (let i = 0; i < 4; i++) yield* asked(no, 'AskUserQuestion', q)
    assert.deepEqual([lines(), signals.length], [[], 0])
    yield* fails(1) // 거절이 끊지 않았으므로 3번째
  })
  assert.deepEqual([lines(), signals.length], [[LINE], 1])
})
await test('Claude: 카드가 뜬 뒤 외부 도구 문지기가 막은 것은 셈', async () => {
  await play('claude', async function* () {
    for (let i = 0; i < 3; i++) {
      gateSays = null
      yield* asked((id) => {
        gateSays = { deny: '막힘' }
        runner.answerPermission('r', id, 'allow', true)
      })
    }
  })
  assert.deepEqual([lines(), signals.length], [[LINE], 1])
})
await test('Claude: 읽기 전용으로 막힌 호출은 셈', async () => {
  await play('claude', async function* () {
    for (let i = 0; i < 3; i++) {
      const id = `u${++ids}`
      yield use(id, 'Bash', { command: 'x' })
      const r = await options.canUseTool('Bash', { command: 'x' }, { toolUseID: id, signal: new AbortController().signal })
      assert.equal(r.behavior, 'deny')
      yield back(id, r.message)
    }
  }, { permission: 'read' })
  assert.deepEqual([lines(), signals.length], [[LINE], 1])
})
await test('Claude: 끼워 넣으면 처음부터, 카드를 메시지로 거절한 것도 세지 않음', async () => {
  await play('claude', async function* () {
    yield* fails(2)
    assert.equal(runner.steerRun('r', '잠깐', null).ok, true)
    yield* fails(2)
    yield* asked(() => runner.steerRun('r', '그거 말고', null))
    yield* fails(2)
  })
  assert.deepEqual([lines(), signals.length], [[], 0])
})
await test('제외: 외부 도구(Unity·Blender), AI 회의, 멈추는 중', async () => {
  await play('claude', () => fails(5, { name: `${serverCore.EXT_TOOL_PREFIX}editor_status`, input: {} }))
  assert.equal(signals.length, 0)
  await play('claude', () => fails(5), { teamId: 't' })
  assert.equal(signals.length, 0)
  await play('claude', function* () {
    yield* fails(2)
    runs.get('r').stopping = true
    yield* fails(3)
  })
  assert.deepEqual([lines().includes(LINE), signals.length], [false, 0])
})
const command = (o) => {
  const item = { id: `c${++ids}`, type: 'command_execution', command: 'build', aggregated_output: 'boom', exit_code: 1, status: 'failed', ...o }
  return [{ type: 'item.started', item: { ...item, aggregated_output: '', exit_code: undefined, status: 'in_progress' } }, { type: 'item.updated', item }, { type: 'item.completed', item }]
}
await test('Codex 명령: 3번째에 한 번. 출력 없는 실패·종료 코드가 다른 실패는 아님, 성공하면 처음부터', async () => {
  const seq = (...list) => () => list.flatMap(command)
  await play('codex', seq({}, {}))
  assert.equal(signals.length, 0)
  await play('codex', seq({}, {}, {}, {}, {}))
  assert.deepEqual([lines(), signals], [[LINE], [{ roomId: 'r', runId: last.runId }]])
  assert.equal(last.ok, true)
  const none = { aggregated_output: '' }
  await play('codex', seq(none, none, none, none))
  assert.equal(signals.length, 0)
  await play('codex', seq({}, {}, { exit_code: 2 }, {}, {}))
  assert.equal(signals.length, 0)
  await play('codex', seq({}, {}, { exit_code: 0, status: 'completed' }, {}, {}))
  assert.equal(signals.length, 0)
})
await test('#되풀이: Claude·Codex 방에서 줄이 한 번만 (CLI 없이), 시험용이 아니면 꺼짐', async () => {
  assert.equal(m.devFake.devFakeKind('#되풀이'), null)
  process.env.AIHUB_CC_FAKE = '1'
  process.env.AIHUB_PROFILE = 'test'
  assert.equal(m.devFake.devFakeKind('#한도', true), null)
  const never = () => assert.fail('CLI 를 띄우면 안 됨')
  for (const engine of ['claude', 'codex']) {
    await play(engine, never, {}, '#되풀이')
    assert.deepEqual([lines(), signals.length, last.ok, !!last.cliRan], [[LINE], 1, true, false], engine)
    assert.equal(messages.filter((x) => x.role === 'assistant').length, 1)
  }
})

console.log(`\n${n} tests passed`)

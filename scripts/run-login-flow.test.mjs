// 실행기 안에서 "로그인이 풀렸어요" 판정이 끝까지 같은지 (앱·AI·네트워크 없이, 가짜 SDK):
// node scripts/run-login-flow.test.mjs (Node 22.18+). 코드 검토(2026-12-21) 재현 사례:
//  1. Codex: 일반 error 이벤트가 먼저 오고 종료 예외에만 token_revoked -> 방 카드와 설정이 같은 "로그인"
//  2. Claude: 로그인 오류(보류 글)를 받은 직후 중지 -> 그 오류 원문이 답변으로 저장되지 않음
//  4. 각 도구를 실제로 띄운 시각(cliStartedAt)이 방 시작 시각보다 늦게 기록됨
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import * as ipc from '../src/shared/ipc/cc.ts'
import { isLoginError, parseAuthWords } from '../src/main/cliSetup/authCore.ts'

const require = createRequire(import.meta.url)
const noop = () => {}
const words = parseAuthWords(JSON.parse(readFileSync(new URL('../config/cli-setup.default.json', import.meta.url), 'utf8')).authWords)
const LINE = JSON.parse(readFileSync(new URL('../config/error-explain.default.json', import.meta.url), 'utf8')).notices.loginLost

function load(file, modules) {
  const code = readFileSync(new URL('../src/main/' + file + '.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  const resolve = (name) => {
    if (['node:path', 'node:fs', 'node:crypto'].includes(name)) return require(name)
    const mod = modules[name] ?? modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (target, key) => target[key] ?? noop })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}

const authCore = load('claudeCode/runAuthCore', {})
const messages = []
const ended = []
const outcomes = []
const runs = new Map()
const room = { id: 'r', cwd: process.cwd(), engine: 'codex', permission: 'read', effort: 'default', sessionId: null, model: '', modelSlug: '' }
let codexScript = null
let claudeScript = null

class Codex {
  startThread() {
    return { runStreamed: async () => ({ events: codexScript() }) }
  }
  resumeThread() {
    return this.startThread()
  }
}
function query({ prompt }) {
  const gen = claudeScript(prompt)
  return Object.assign(gen, { interrupt: async () => undefined, getContextUsage: async () => ({}) })
}

const modules = {
  ipc,
  'codex-sdk': { Codex },
  'claude-agent-sdk': { query },
  rooms: { getRoom: (id) => (id === room.id ? room : null), touchRoom: noop, setSessionId: noop, permsOf: () => ['read', 'edit'] },
  runCore: {
    runs,
    newRun: (roomId, engine, permission) => ({
      roomId, engine, permission, abort: new AbortController(), log: [], toolEntries: new Map(), permEntries: new Map(),
      tools: new Map(), pending: new Map(), blocks: new Map(), live: '', deltaBuf: '', livePrefix: '', stderr: '', runId: 'run-1',
      startedAt: Date.now(), stopping: false, gotInit: false, sawResult: false, resultSinceInput: false, bgTasks: new Map(), bgGaveUp: new Set(), autoDenied: 0, board: {}
    }),
    persist(roomId, role, text) {
      const m = { roomId, role, text, id: messages.length + 1 }
      messages.push(m)
      return m
    },
    endRun: async (run) => {
      ended.push(run)
      runs.delete(run.roomId)
    }
  },
  runAuth: {
    loginLost: (tool, p) => authCore.loginOverLimit(p, (q) => isLoginError(tool, q, words)),
    loginLostText: () => LINE,
    noticeText: () => '',
    reportRun: (...a) => outcomes.push(a)
  },
  runAuthCore: authCore,
  events: { hubEvents: { on: noop, emit: noop } },
  models: { supportedEffort: (r) => ({ effort: r.effort }) },
  exe: { codexExePath: async () => 'codex.exe', codexPathDirs: () => [], exePath: async () => 'claude.exe' },
  winSandboxCore: { withLead: (t) => t },
  attachments: { promptText: (t) => t },
  roomHelpers: { prepareHelpers: async () => undefined },
  extTools: { planExt: async () => ({ off: [] }), extGuarded: () => false, extBlocked: () => false, extPlanDone: noop, bindExtRunner: noop }
}
modules['../codex/runner'] = load('codex/runner', modules)
const runner = load('claudeCode/runner', modules)

async function finish() {
  for (let n = 0; n < 50 && runs.size; n++) await new Promise((r) => setTimeout(r, 2))
  assert.equal(runs.size, 0)
}
let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log('ok -', name)
}

await test('1. Codex: error 이벤트 뒤 종료 예외에만 token_revoked -> 방 카드·설정 모두 로그인', async () => {
  messages.length = 0
  room.engine = 'codex'
  codexScript = async function* () {
    yield { type: 'thread.started', thread_id: 't1' }
    yield { type: 'error', message: 'stream disconnected before completion' }
    throw new Error('Codex Exec exited with code 1: unexpected status 401 Unauthorized: {"error":{"code":"token_revoked"}}')
  }
  const before = Date.now()
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  const run = ended.at(-1)
  assert.equal(run.loginLost, true)
  assert.equal(run.ok, false)
  assert.ok(messages.some((m) => m.role === 'error' && m.text.includes(LINE)))
  // 4. 실제로 띄운 시각이 기록됨 (방 시작 이후)
  assert.ok(run.cliRan && run.cliStartedAt >= run.startedAt && run.cliStartedAt >= before)
})

await test('1. Codex: 한도 오류와 로그인 낱말이 함께 있으면 한도 (로그인 아님)', async () => {
  messages.length = 0
  codexScript = async function* () {
    yield { type: 'turn.failed', error: { message: 'usage limit reached. token_revoked' } }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.equal(ended.at(-1).loginLost, undefined)
  assert.ok(!messages.some((m) => m.text.includes(LINE)))
})

await test('1. Codex: 답변에 token_revoked 가 있어도 성공한 실행은 로그인 아님', async () => {
  messages.length = 0
  codexScript = async function* () {
    yield { type: 'item.completed', item: { type: 'agent_message', id: 'a', text: 'Error: token_revoked 는 이렇게 처리해요' } }
    yield { type: 'turn.completed' }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.equal(ended.at(-1).ok, true)
  assert.ok(!ended.at(-1).loginLost)
})

const authFailed = (text) => ({
  type: 'assistant',
  error: 'authentication_failed',
  message: { content: [{ type: 'text', text }], usage: {} },
  parent_tool_use_id: null
})

await test('2. Claude: 로그인 오류(보류 글) 직후 중지 -> 원문이 답변으로 저장되지 않음', async () => {
  messages.length = 0
  room.engine = 'claude'
  room.permission = 'read'
  claudeScript = async function* () {
    yield authFailed('API Error: 401 {"type":"authentication_error"} · Please run /login PRIVATE')
    runs.get('r').stopping = true // 사람이 중지
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [] }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.ok(!messages.some((m) => m.text.includes('PRIVATE')), JSON.stringify(messages))
  assert.equal(ended.at(-1).loginLost, true)
})

await test('2. Claude: 로그인 오류 뒤 예외로 끝나도 원문 대신 한 문장', async () => {
  messages.length = 0
  claudeScript = async function* () {
    yield authFailed('Please run /login PRIVATE')
    throw new Error('Claude Code process exited with code 1')
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.ok(!messages.some((m) => m.text.includes('PRIVATE')), JSON.stringify(messages))
  assert.ok(messages.some((m) => m.role === 'error' && m.text.includes(LINE)))
  const run = ended.at(-1)
  assert.ok(run.cliRan && run.cliStartedAt >= run.startedAt)
})

await test('2. Claude: 로그인 오류 표시(error 값) 없이 결과 errors 에만 로그인 문구 -> 로그인', async () => {
  messages.length = 0
  claudeScript = async function* () {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['OAuth token has expired'] }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.equal(ended.at(-1).loginLost, true)
  assert.ok(messages.some((m) => m.role === 'error' && m.text === LINE))
})

await test('7. Claude: 한도 문구와 로그인 문구가 함께 -> 로그인 아님', async () => {
  messages.length = 0
  claudeScript = async function* () {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ["You've hit your usage limit · Please run /login"] }
  }
  assert.equal((await runner.startRun('r', '안녕')).ok, true)
  await finish()
  assert.ok(!ended.at(-1).loginLost)
})

console.log(`\n${n} tests passed`)

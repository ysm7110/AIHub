// node scripts/claude-once.test.mjs (Node 22.18+). No real CLI, credentials, Electron or model access.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { PassThrough } from 'node:stream'

const runs = new Map()
const key = 'ANTHROPIC_API_KEY'
for (const name of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|CLAUDE_CODE_USE_)/i.test(name)) delete process.env[name]
}
const calls = []
const subscribed = { loggedIn: true, apiProvider: 'firstParty', authMethod: 'claude.ai', subscriptionType: 'max' }
const reply = { subtype: 'success', is_error: false, result: '연결 확인 7319' }
let account = subscribed
let answer = reply
let afterRun
let onPrompt
function spawn(exe, args, opts) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    pid: 1, exitCode: null, kill: () => child.emit('close', null)
  })
  child.stdin.on('finish', () => {
    calls.push({ exe, args, opts, input: child.stdin.read()?.toString() ?? '' })
    const auth = args.includes('auth')
    if (!auth && onPrompt) return onPrompt()
    child.stdout.write(JSON.stringify(auth ? account : answer))
    child.emit('close', 0)
  })
  return child
}
// 로그인 판정: 실제 낱말(config/cli-setup.default.json authWords)과 같은 함수(authCore.ts)
const { isLoginError, parseAuthWords } = await import('../src/main/cliSetup/authCore.ts')
const { readFileSync } = await import('node:fs')
const words = parseAuthWords(JSON.parse(readFileSync(new URL('../config/cli-setup.default.json', import.meta.url), 'utf8')).authWords)
const outcomes = []
globalThis.mockReview = { runs, spawn, setAfterRun: fn => { afterRun = fn }, outcomes, loginLost: (tool, p) => isLoginError(tool, p, words) }
const mock = `
  export const { runs, spawn, setAfterRun } = globalThis.mockReview
  export const execFile = (...args) => args.at(-1)(new Error('simulated stop'))
  export const exePath = async () => 'fake.exe', app = {getPath: () => 'not-an-app-folder'}
  export const CC_REVIEW_FOCUS_MAX = 0, CC_REVIEW_MODES = [], CcChannels = {}, hubEvents = {on(){}}
  export const handle = () => {}, settings = null, codexExePath = null, codexPathDirs = null
  export const codexConfigTexts = null, codexHasServers = null
  export const codexWinHint = null, winSandboxArgsFor = null, emitRoom = null, persist = null, send = null
  export const mergeHelperText = () => ({})
  const M = globalThis.mockReview
  export const loginLost = (tool, p) => M.loginLost(tool, p)
  export const loginLostText = () => '로그인이 풀렸어요. 설정 > 서비스에서 [로그인 창 열기]를 눌러 주세요.'
  export const reportRun = (...a) => M.outcomes.push(a)
  export default {}
`
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (['./reviewCore', '../codex/winSandboxCore', './toolGate', './runAuthCore'].includes(id)) return next(id + '.ts', ctx)
    if (ctx.parentURL?.endsWith('/review.ts') && (!id.startsWith('node:') || id === 'node:child_process'))
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) }
    return next(id, ctx)
  }
})
const core = await import('../src/main/claudeCode/reviewCore.ts')
const review = await import('../src/main/claudeCode/review.ts')
hooks.deregister()
delete globalThis.mockReview
review.registerReviewIpc()

const auth = a => core.claudeOnceAuthError(JSON.stringify({ ...subscribed, ...a }))
assert.equal(auth({}), '')
for (const bad of [{ loggedIn: false }, { authMethod: 'apiKey' }, { apiKeySource: 'apiKeyHelper' },
  { apiProvider: 'other' }, { subscriptionType: null }]) assert.ok(auth(bad))
assert.ok(core.claudeOnceAuthError('broken'))
assert.ok(!core.claudeOnceArgs('--unexpected').includes('--model'))
assert.deepEqual(core.claudeOnceArgs('sonnet').slice(-2), ['--model', 'sonnet'])
const check = { test: p => isLoginError('claude', p, words), line: '로그인이 풀렸어요. 설정 > 서비스에서 [로그인 창 열기]를 눌러 주세요.' }
for (const [stderr, expected] of [['ECONNREFUSED', /연결/], ['API Error: 401 · Please run /login', /로그인이 풀렸어요/],
  ['rate_limit_error', /한도/], ['permission denied', /거절/], ['unknown option', /업데이트/], ['no detail', /완료하지/],
  // 넓은 낱말(401·unauthorized·not logged in)만으로는 로그인이라 하지 않음
  ['HTTP 401 unauthorized', /완료하지/]]) {
  const r = core.claudeOnceResult({ code: 1, stdout: '', stderr: stderr + ' PRIVATE', timedOut: false }, 3, check)
  assert.match(r.reason, expected)
  assert.doesNotMatch(r.reason, /PRIVATE/)
  assert.equal(!!r.login, /로그인이 풀렸어요/.test(r.reason))
}
// 한도 글이 로그인 낱말과 함께 있어도 한도가 먼저 (판정 순서 그대로)
assert.match(core.claudeOnceResult({ code: 1, stdout: '', stderr: 'usage limit reached. Please run /login', timedOut: false }, 3, check).reason, /한도/)
// 판정 함수가 없으면 로그인이라 하지 않음
assert.equal(core.claudeOnceResult({ code: 1, stdout: '', stderr: 'Please run /login', timedOut: false }, 3).login, undefined)
// 실패한 결과 JSON 의 result 글(도구가 낸 오류)로도 찾음
assert.equal(core.claudeOnceResult({ code: 1, stdout: JSON.stringify({ subtype: 'success', is_error: true, result: 'OAuth token has expired' }), stderr: '', timedOut: false }, 3, check).login, true)
assert.match(core.claudeOnceResult({ timedOut: true }, 3).reason, /3분/)

const run = { engine: 'codex', roomId: 'r', human: true, permission: 'read', abort: new AbortController(), claudeReviewOnce: true }
const once = () => review.reviewClaudeOnce(run.roomId, '요청한 문서 하나', run.abort.signal)
for (const override of [{ claudeReviewOnce: false }, { permission: 'edit' }, { scheduled: true }, { human: false }]) {
  runs.set(run.roomId, { ...run, ...override })
  assert.equal((await once()).ok, false)
}
assert.equal(calls.length, 0)
runs.set(run.roomId, run)
process.env[key] = 'fake'
assert.match((await once()).reason, /과금/)
assert.equal(calls.length, 0)
delete process.env[key]
const first = once()
assert.match((await once()).reason, /이미 검토/)
assert.deepEqual(await first, { ok: true, text: reply.result })
// 설정 화면 로그인 상태: 성공한 실행 한 번 = claude ok (오류 글 없음, 시작 시각)
assert.equal(outcomes.length, 1)
assert.deepEqual(outcomes[0].filter((_, i) => i !== 1), ['claude', true, false])
assert.equal(typeof outcomes[0][1], 'number')
afterRun(run) // No auto-review, including no lookup of changed files or messages.
assert.equal(calls.length, 2)
const [status, prompt] = calls
assert.equal(status.input, '')
assert.equal(prompt.input, '요청한 문서 하나')
assert.equal(prompt.opts.cwd, status.opts.cwd)
assert.equal(dirname(prompt.opts.cwd), tmpdir())
for (const { exe, args, opts } of calls) {
  assert.equal(exe, 'fake.exe')
  assert.equal(opts.shell, false)
  assert.equal(opts.windowsHide, true)
  assert.equal(opts.env.AIHUB_SUBAGENT_DEPTH, '1')
  for (const flag of ['--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--tools']) assert.ok(args.includes(flag))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
  assert.ok(!args.includes(prompt.input))
}
assert.ok(prompt.args.includes('--no-session-persistence'))
account = { ...subscribed, authMethod: 'apiKey' }
assert.match((await once()).reason, /과금/)
assert.equal(calls.length, 3) // auth only
account = subscribed
answer = { ...reply, stop_reason: 'refusal' }
assert.match((await once()).reason, /거절/)
assert.equal(calls.length, 5) // no retry
onPrompt = () => run.abort.abort()
assert.match((await once()).reason, /멈췄/)
// 멈춘 검토는 알리지 않음 (거절 = 실패지만 로그인과 상관없음)
assert.deepEqual(outcomes.slice(1).map(o => [o[0], o[2], o[3]]), [['claude', false, false]])
assert.equal(review.activeReviewCount(), 0)
assert.equal(calls.length, 7)
console.log('OK: Claude single review permissions, isolation, subscription, result, errors, cancellation, deduplication')

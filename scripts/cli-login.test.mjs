// "실행에서 로그인이 풀렸어요" 순수 시험 (앱 없이): node scripts/cli-login.test.mjs
// 판정 낱말·시각 규칙(가장 최근에 시작한 실행만)·상태 합치기·창 스크립트의 종료 코드. 기획: docs/plans/2026-12-21-login-status.md
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyLoginWindow,
  applyOutcome,
  isExpired,
  isLoginError,
  mergeExpired,
  parseAuthState,
  parseAuthWords,
  parseOutcome,
  serializeAuthState
} from '../src/main/cliSetup/authCore.ts'
import { LOGIN_OK_CODE, checkedStatus, foundStatus, launcherFailed, loginWindowOk, stateTextKey, windowScript, CLI_SPECS } from '../src/main/cliSetup/setupCore.ts'

const cfg = JSON.parse(readFileSync(new URL('../config/cli-setup.default.json', import.meta.url), 'utf8'))
const words = parseAuthWords(cfg.authWords)
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log('ok -', name)
}

test('낱말: 도구별 맞음', () => {
  assert.ok(isLoginError('claude', 'API Error: Please run /login', words))
  assert.ok(isLoginError('claude', 'OAuth token has expired. x', words))
  assert.ok(isLoginError('codex', '{"error":{"code":"token_revoked"}}', words))
  assert.ok(isLoginError('codex', 'Your refresh token was revoked', words))
  assert.ok(isLoginError('codex', 'Please log out and sign in again.', words))
  assert.ok(isLoginError('antigravity', 'Authentication required', words))
  assert.ok(isLoginError('antigravity', 'you are NOT SIGNED IN', words))
})

test('낱말: 아님(401 단독, could not be refreshed, sign in 단독 등)', () => {
  for (const t of ['claude', 'codex', 'antigravity']) {
    for (const bad of ['HTTP 401', 'token could not be refreshed', 'please sign in', 'unauthorized', 'authentication', 'network error', '', undefined, null, 5, {}]) {
      assert.equal(isLoginError(t, bad, words), false, `${t} ${String(bad)}`)
    }
  }
  // 다른 도구의 낱말은 이 도구에서 안 봄
  assert.equal(isLoginError('claude', 'token_revoked', words), false)
  assert.equal(isLoginError('codex', 'please run /login', words), false)
  // 낱말 없음 / 이상한 설정
  assert.equal(isLoginError('codex', 'token_revoked', parseAuthWords(null)), false)
  assert.deepEqual(parseAuthWords({ codex: ['  A ', 5, '', 'x'.repeat(200)] }).codex, ['a'])
})

test('낱말: 오류 뒤에 다른 줄이 많이 이어져도 찾음, 여러 조각', () => {
  const long = 'token_revoked\n' + 'line\n'.repeat(5000)
  assert.ok(isLoginError('codex', long, words))
  assert.ok(isLoginError('codex', ['fine', undefined, 'x\n'.repeat(100) + 'refresh token was revoked' + '\ny'.repeat(100)], words))
  assert.equal(isLoginError('codex', ['a', 'b'], words), false)
})

const T = 'codex'
const run = (startedAt, ok, login = false) => ({ tool: T, ok, login, startedAt })

test('시각 규칙 1: 새 성공 뒤 늦게 온 옛 실패는 무시', () => {
  let s = applyOutcome({}, run(200, true))
  assert.equal(isExpired(s, T), false)
  const s2 = applyOutcome(s, run(100, false, true))
  assert.equal(s2, s)
  assert.equal(isExpired(s2, T), false)
})

test('시각 규칙 2: 옛 성공이 새 실패 뒤에 와도 무시', () => {
  let s = applyOutcome({}, run(200, false, true))
  assert.equal(isExpired(s, T), true)
  s = applyOutcome(s, run(100, true))
  assert.equal(isExpired(s, T), true)
  assert.equal(s[T].basedOn, 200)
})

test('시각 규칙 3: 같은 시각은 무시', () => {
  const s = applyOutcome({}, run(200, false, true))
  assert.equal(applyOutcome(s, run(200, true)), s)
  const t = applyOutcome({}, run(300, true))
  assert.equal(applyOutcome(t, run(300, false, true)), t)
})

test('시각 규칙 4: 로그인 창 성공 뒤, 그 전에 시작한 실패는 무시', () => {
  let s = applyOutcome({}, run(100, false, true))
  s = applyLoginWindow(s, T, 500)
  assert.deepEqual(s[T], { expired: false, basedOn: 500 })
  assert.equal(applyOutcome(s, run(400, false, true)), s)
  assert.equal(isExpired(applyOutcome(s, run(600, false, true)), T), true) // 그 뒤에 시작한 실패는 반영
  // 창 성공이 더 옛 시각으로 오더라도 basedOn 은 뒤로 가지 않음
  assert.equal(applyLoginWindow({ [T]: { expired: true, basedOn: 900 } }, T, 800)[T].basedOn, 900)
})

test('실행 결과: 로그인과 상관없는 실패는 바꾸지 않음, 도구끼리 따로', () => {
  const s = applyOutcome({}, run(100, false, true))
  assert.equal(applyOutcome(s, run(200, false, false)), s)
  assert.equal(applyOutcome({}, run(200, false, false)) !== undefined, true)
  const both = applyOutcome(s, { tool: 'claude', ok: true, login: false, startedAt: 50 })
  assert.equal(isExpired(both, 'codex'), true)
  assert.equal(isExpired(both, 'claude'), false)
})

test('상태 합치기: expired + in -> 로그인 필요, expired + 없음·꺼짐·실패 -> 그대로', () => {
  const ok = checkedStatus({ tool: 'codex', enabled: true, termsAccepted: true, look: 'found', badPath: false, login: 'in' })
  assert.deepEqual(mergeExpired(ok, true), { status: 'loginNeeded', reason: 'expired' })
  assert.deepEqual(mergeExpired(ok, false), ok)
  for (const login of ['in', 'out', 'unknown']) assert.equal(mergeExpired({ status: foundStatus('codex', login) }, true).status, 'loginNeeded')
  const missing = checkedStatus({ tool: 'codex', enabled: true, termsAccepted: true, look: 'missing', badPath: false, login: null })
  assert.deepEqual(mergeExpired(missing, true), missing)
  const failed = checkedStatus({ tool: 'codex', enabled: true, termsAccepted: true, look: 'error', badPath: false, login: null })
  assert.deepEqual(mergeExpired(failed, true), failed)
  const off = checkedStatus({ tool: 'antigravity', enabled: false, termsAccepted: true, look: 'found', badPath: false, login: 'in' })
  assert.deepEqual(mergeExpired(off, true), off)
  for (const st of ['checking', 'open', 'missing', 'failed', 'off']) assert.equal(mergeExpired({ status: st }, true).status, st)
  assert.equal(stateTextKey('loginNeeded', null, 'expired'), 'state.loginExpired')
  assert.match(cfg.text['state.loginExpired'], /로그인이 풀렸어요/)
})

test('로그인 창: 종료 코드 성공일 때만 해제 대상, X 닫힘·실패는 아님', () => {
  assert.equal(loginWindowOk(LOGIN_OK_CODE), true)
  for (const c of [0, 1, -1073741510, null]) assert.equal(loginWindowOk(c), false, String(c))
  assert.equal(launcherFailed(LOGIN_OK_CODE), false)
  for (const tool of ['claude', 'codex', 'antigravity']) {
    const s = windowScript(tool, 'login')
    assert.ok(s.includes(`exit ${LOGIN_OK_CODE}`) && s.includes('if ($loginCode -eq 0) {'))
    assert.ok(s.indexOf('if ($loginCode -eq 0)') > s.lastIndexOf(`& $exe @pre ${CLI_SPECS[tool].loginArgs.join(' ')}`))
  }
})

test('창을 열어 둔 사이 새 실행의 로그인 실패는, 창 성공 신호가 나중에 와도 유지', () => {
  // 로그인 명령 성공(t=500) 직후 창이 끝나므로 신호 시각은 성공 시각. 그 뒤 t=600 에 시작한 실행이 실패하면 유지
  let s = applyOutcome({}, run(100, false, true))
  s = applyLoginWindow(s, T, 500)
  s = applyOutcome(s, run(600, false, true))
  assert.equal(isExpired(s, T), true)
  for (const tool of ['claude', 'codex', 'antigravity']) assert.ok(!windowScript(tool, 'login').includes('Read-Host'))
})

test('저장 파일·이벤트 모양: 이상한 값은 버림, 오류 글 필드 없음', () => {
  const s = { codex: { expired: true, basedOn: 5 }, claude: { expired: false, basedOn: 1 } }
  assert.deepEqual(parseAuthState(JSON.parse(serializeAuthState(s))), s)
  assert.equal(serializeAuthState({ codex: { expired: true, basedOn: 5, extra: 'x' } }), '{"codex":{"expired":true,"basedOn":5}}')
  assert.deepEqual(parseAuthState({ codex: { expired: 'yes', basedOn: 1 }, claude: { expired: true, basedOn: NaN }, evil: { expired: true, basedOn: 1 } }), {})
  for (const bad of [null, 5, 'x', [], {}, { tool: 'x', ok: true, login: false, startedAt: 1 }, { tool: 'codex', ok: 1, login: false, startedAt: 1 }, { tool: 'codex', ok: true, login: false, startedAt: 0 }, { tool: 'codex', ok: true, login: false, startedAt: NaN }])
    assert.equal(parseOutcome(bad), null)
  assert.deepEqual(parseOutcome({ tool: 'codex', ok: false, login: true, startedAt: 7, error: 'secret text' }), { tool: 'codex', ok: false, login: true, startedAt: 7 })
})

console.log(`\n${n} tests passed`)

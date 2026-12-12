// 모델 바뀜 알림 순수 로직 시험 (앱 없이): node scripts/model-switch.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { firstSwitchTo, modelSwitchOf, modelSwitchText, MODEL_SWITCH_TEXT_MAX } from '../src/main/claudeCode/modelSwitchCore.ts'

const defaults = JSON.parse(readFileSync(new URL('../config/error-explain.default.json', import.meta.url), 'utf8'))
const TPL = defaults.notices.modelSwitch
const NAMES = { 'claude-fable-5-2': 'Fable 5.2', 'claude-fable-5-1': 'Fable 5.1' }
const nameOf = (id) => NAMES[id] ?? id
const notice = (f = {}) => ({
  type: 'system',
  subtype: 'model_refusal_fallback',
  trigger: 'refusal',
  direction: 'retry',
  scope: 'session',
  original_model: 'claude-fable-5-2',
  fallback_model: 'claude-fable-5-1',
  request_id: null,
  ...f
})
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

test('session 알림: 원래 모델과 바뀐 모델을 읽음', () => {
  assert.deepEqual(modelSwitchOf(notice()), { from: 'claude-fable-5-2', to: 'claude-fable-5-1' })
})

test('scope 가 없으면(예전 CLI) session 으로 봄', () => {
  const m = notice()
  delete m.scope
  assert.deepEqual(modelSwitchOf(m), { from: 'claude-fable-5-2', to: 'claude-fable-5-1' })
})

test('local(하위 Agent·곁질문)·모르는 scope 는 무시', () => {
  assert.equal(modelSwitchOf(notice({ scope: 'local' })), null)
  assert.equal(modelSwitchOf(notice({ scope: 'something-new' })), null)
})

test('다른 알림·빈 값·바뀐 모델 이름 없음·같은 모델·revert 는 무시', () => {
  assert.equal(modelSwitchOf(null), null)
  assert.equal(modelSwitchOf('x'), null)
  assert.equal(modelSwitchOf({ type: 'system', subtype: 'init', fallback_model: 'a' }), null)
  assert.equal(modelSwitchOf(notice({ type: 'assistant' })), null)
  assert.equal(modelSwitchOf(notice({ fallback_model: '' })), null)
  assert.equal(modelSwitchOf(notice({ fallback_model: 5 })), null)
  assert.equal(modelSwitchOf(notice({ fallback_model: 'claude-fable-5-2' })), null)
  assert.equal(modelSwitchOf(notice({ direction: 'revert' })), null)
  assert.deepEqual(modelSwitchOf(notice({ direction: 'sticky' })), { from: 'claude-fable-5-2', to: 'claude-fable-5-1' })
  // 원래 모델 이름이 없어도 바뀐 모델은 알림
  assert.deepEqual(modelSwitchOf(notice({ original_model: undefined })), { from: '', to: 'claude-fable-5-1' })
})

test('같은 실행 안에서 같은 모델로는 한 번만, 다른 모델·새 실행은 다시', () => {
  const seen = new Set()
  assert.equal(firstSwitchTo(seen, 'claude-fable-5-1'), true)
  assert.equal(firstSwitchTo(seen, 'claude-fable-5-1'), false)
  assert.equal(firstSwitchTo(seen, 'claude-sonnet-5'), true)
  assert.equal(firstSwitchTo(new Set(), 'claude-fable-5-1'), true)
})

test('문구: 설정 파일의 글에 이름을 채움, 답이 성공했다고 말하지 않음', () => {
  const text = modelSwitchText(TPL, modelSwitchOf(notice()), nameOf)
  assert.ok(text.includes('Fable 5.1') && text.includes('Fable 5.2'))
  assert.ok(!/\{(to|from)\}/.test(text))
  assert.ok(!/답했어요|대신 했어요|성공/.test(text))
  assert.ok(text.length <= 160)
})

test('문구: 이름을 모르면 id 그대로, 빈 글이면 줄을 쓰지 않음, 길이 제한', () => {
  assert.equal(modelSwitchText('{from} -> {to}', { from: '', to: 'x-1' }, () => ''), '? -> x-1')
  assert.equal(modelSwitchText('{to}', { from: 'a', to: 'b' }, () => { throw new Error('boom') }), 'b')
  assert.equal(modelSwitchText('{to} $& {to}', { from: 'a', to: '$1' }, (id) => id), '$1 $& $1')
  assert.equal(modelSwitchText('', { from: 'a', to: 'b' }, nameOf), '')
  assert.equal(modelSwitchText(undefined, { from: 'a', to: 'b' }, nameOf), '')
  assert.equal(modelSwitchText('가'.repeat(999), { from: 'a', to: 'b' }, nameOf).length, MODEL_SWITCH_TEXT_MAX)
})

console.log(`\n${n} tests passed`)

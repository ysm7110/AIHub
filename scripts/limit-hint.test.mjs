// 한도 풀리는 시각 순수 로직 시험 (앱 없이): node scripts/limit-hint.test.mjs
import assert from 'node:assert/strict'
import { applyLimitHint, hintResetMs, HINT_MAX_AHEAD_MS, liveHolds, nextHoldEnd, withHolds } from '../src/main/usage/limitHintCore.ts'

const NOW = Date.UTC(2026, 11, 12, 3, 0, 0)
const MIN = 60_000
const DAY = 86_400_000
const LABELS = { five_hour: '5시간', seven_day: '주간', seven_day_opus: '주간 Opus', seven_day_sonnet: '주간 Sonnet' }
const rejected = (type, resetsAt) => ({ status: 'rejected', rateLimitType: type, resetsAt })
const win = (key, usedPct, resetsAt = null) => ({ key, label: LABELS[key] ?? key, usedPct, resetsAt })
// 한도 줄(LimitAdvisor limitPick)이 "다 쓴 창"을 고르는 규칙: 99.5% 이상, 아직 안 풀린 것 가운데 가장 늦게 풀리는 것
const pickFull = (windows, now) =>
  windows
    .filter((w) => (w.resetsAt === null || w.resetsAt > now) && w.usedPct >= 99.5)
    .reduce((a, b) => (!a || (b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a), null)
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

test('시각 단위: 초로 와도 밀리초로 와도 같은 시각', () => {
  const at = NOW + 90 * MIN
  assert.equal(hintResetMs(at / 1000, NOW), at)
  assert.equal(hintResetMs(at, NOW), at)
})

test('시각 없음·이상한 값·지난 시각·8일보다 먼 값은 쓰지 않음', () => {
  for (const v of [undefined, null, '1765508400', NaN, Infinity, 0, -5]) assert.equal(hintResetMs(v, NOW), null)
  assert.equal(hintResetMs((NOW - MIN) / 1000, NOW), null)
  assert.equal(hintResetMs(NOW, NOW), null)
  assert.equal(hintResetMs(NOW + HINT_MAX_AHEAD_MS + MIN, NOW), null)
  assert.equal(hintResetMs((NOW + 9 * DAY) / 1000, NOW), null)
  assert.equal(hintResetMs(NOW + 7 * DAY, NOW), NOW + 7 * DAY)
})

test('rejected + 시각: 그 한도를 잡아 두고, 창이 있으면 다 씀으로 덮어씀', () => {
  const at = NOW + 90 * MIN
  const r = applyLimitHint({}, rejected('five_hour', at / 1000), NOW)
  assert.equal(r.changed, true)
  assert.deepEqual(r.holds, { five_hour: at })
  // 공식 수치가 97% 로 다시 읽혀도 잡아 둔 표시는 그대로
  const out = withHolds([win('five_hour', 97, NOW + 80 * MIN), win('seven_day', 40, NOW + 3 * DAY)], r.holds, LABELS, NOW)
  assert.deepEqual(out, [win('five_hour', 100, at), win('seven_day', 40, NOW + 3 * DAY)])
})

test('창이 아직 없으면 하나 만듦(이름은 공식 이름표)', () => {
  const at = NOW + 2 * DAY
  const { holds } = applyLimitHint({}, rejected('seven_day_opus', at), NOW)
  assert.deepEqual(withHolds([], holds, LABELS, NOW), [win('seven_day_opus', 100, at)])
  assert.deepEqual(withHolds([win('five_hour', 10)], holds, LABELS, NOW), [win('five_hour', 10), win('seven_day_opus', 100, at)])
})

test('시각 없는 rejected 는 잡아 두지 않음(전에 잡아 둔 것은 그대로)', () => {
  const none = applyLimitHint({}, { status: 'rejected', rateLimitType: 'five_hour' }, NOW)
  assert.deepEqual(none, { holds: {}, changed: false })
  const far = applyLimitHint({}, rejected('seven_day', NOW + 9 * DAY), NOW)
  assert.deepEqual(far, { holds: {}, changed: false })
  const kept = applyLimitHint({ five_hour: NOW + 30 * MIN }, { status: 'rejected', rateLimitType: 'five_hour' }, NOW)
  assert.deepEqual(kept, { holds: { five_hour: NOW + 30 * MIN }, changed: false })
})

test('같은 한도에 allowed / allowed_warning 이 오면 풀림, 다른 한도의 allowed 로는 안 풀림', () => {
  const held = { five_hour: NOW + 30 * MIN }
  assert.deepEqual(applyLimitHint(held, { status: 'allowed', rateLimitType: 'five_hour' }, NOW), { holds: {}, changed: true })
  assert.deepEqual(applyLimitHint(held, { status: 'allowed_warning', rateLimitType: 'five_hour' }, NOW), { holds: {}, changed: true })
  assert.deepEqual(applyLimitHint(held, { status: 'allowed', rateLimitType: 'seven_day' }, NOW), { holds: held, changed: false })
  assert.deepEqual(applyLimitHint(held, { status: 'allowed' }, NOW), { holds: held, changed: false })
})

test('시각이 지나면 저절로 풀림', () => {
  const held = { five_hour: NOW + 30 * MIN, seven_day: NOW + 2 * DAY }
  const later = NOW + 31 * MIN
  assert.deepEqual(liveHolds(held, later), { seven_day: NOW + 2 * DAY })
  assert.deepEqual(withHolds([win('five_hour', 3, later + 299 * MIN)], held, LABELS, later), [
    win('five_hour', 3, later + 299 * MIN),
    win('seven_day', 100, NOW + 2 * DAY)
  ])
  // 아무 알림(값 없음)이 와도 지난 것은 정리되고 changed 로 알려 줌
  assert.deepEqual(applyLimitHint(held, undefined, later), { holds: { seven_day: NOW + 2 * DAY }, changed: true })
  assert.equal(nextHoldEnd(held, NOW), NOW + 30 * MIN)
  assert.equal(nextHoldEnd(held, later), NOW + 2 * DAY)
  assert.equal(nextHoldEnd({}, NOW), null)
})

test('모르는 한도 종류(overage 등)·모르는 상태·빈 값은 아무것도 바꾸지 않음', () => {
  for (const h of [
    rejected('overage', NOW + MIN),
    rejected('seven_day_overage_included', NOW + MIN),
    rejected(undefined, NOW + MIN),
    rejected('__proto__', NOW + MIN),
    { status: 'weird', rateLimitType: 'five_hour', resetsAt: NOW + MIN },
    null,
    undefined,
    {}
  ])
    assert.deepEqual(applyLimitHint({}, h, NOW), { holds: {}, changed: false })
})

test('같은 한도에 새 rejected 가 오면 시각을 바꿈, 같은 값이면 changed 아님', () => {
  const a = applyLimitHint({ five_hour: NOW + 30 * MIN }, rejected('five_hour', NOW + 45 * MIN), NOW)
  assert.deepEqual(a, { holds: { five_hour: NOW + 45 * MIN }, changed: true })
  assert.equal(applyLimitHint(a.holds, rejected('five_hour', (NOW + 45 * MIN) / 1000), NOW).changed, false)
})

test('여러 한도가 함께 걸림: 한도 줄은 가장 늦게 풀리는 것을 고르고, 그것이 풀리면 다음 것', () => {
  let holds = {}
  holds = applyLimitHint(holds, rejected('five_hour', (NOW + 90 * MIN) / 1000), NOW).holds
  holds = applyLimitHint(holds, rejected('seven_day', (NOW + 3 * DAY) / 1000), NOW).holds
  const official = [win('five_hour', 98, NOW + 85 * MIN), win('seven_day', 99, NOW + 3 * DAY)]
  let out = withHolds(official, holds, LABELS, NOW)
  assert.equal(out.filter((w) => w.usedPct === 100).length, 2)
  assert.equal(pickFull(out, NOW).key, 'seven_day')
  // 주간 한도만 allowed 로 풀림 -> 5시간 한도가 남음
  holds = applyLimitHint(holds, { status: 'allowed', rateLimitType: 'seven_day' }, NOW + MIN).holds
  out = withHolds(official, holds, LABELS, NOW + MIN)
  assert.equal(pickFull(out, NOW + MIN).key, 'five_hour')
  assert.equal(pickFull(out, NOW + MIN).resetsAt, NOW + 90 * MIN)
  // 5시간 한도 시각이 지남 -> 다 쓴 창 없음
  assert.equal(pickFull(withHolds(official, holds, LABELS, NOW + 91 * MIN), NOW + 91 * MIN), null)
})

test('넣은 값은 바꾸지 않음(새 객체를 돌려줌)', () => {
  const held = Object.freeze({ five_hour: NOW + 30 * MIN })
  const windows = Object.freeze([Object.freeze(win('five_hour', 50, NOW + 20 * MIN))])
  applyLimitHint(held, rejected('seven_day', NOW + DAY), NOW)
  withHolds(windows, held, LABELS, NOW)
  assert.equal(windows[0].usedPct, 50)
})

console.log(`\n${n} tests passed`)

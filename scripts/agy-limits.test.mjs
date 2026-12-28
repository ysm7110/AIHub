// Antigravity 사용량 한도 읽기 시험, 앱·AI 호출 없이: node scripts/agy-limits.test.mjs (Node 22.18+)
import assert from 'node:assert/strict'
const { agyHasUsage, parseAgyUsage } = await import('../src/main/usage/agyLimitsCore.ts')

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}
const out = (groups, more = {}) => JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } }, ...more })
// 2026-12-28 agy 1.6.4 의 실제 모양
const real = [
  {
    name: 'Gemini Models',
    buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2027-01-04T05:38:17Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.5, reset_time: '2026-12-28T10:38:17Z' }
    ]
  },
  {
    name: 'Claude and GPT models',
    buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 },
      { id: '3p-5h', window: '5h', remaining_fraction: 0 }
    ]
  }
]

test('실제 모양: 묶음별 5시간·주간, 쓴 %, 회복 시각', () => {
  assert.deepEqual(parseAgyUsage(out(real)), [
    { key: 'gemini:five_hour', label: '5시간', group: 'gemini', usedPct: 50, resetsAt: Date.parse('2026-12-28T10:38:17Z') },
    { key: 'gemini:seven_day', label: '주간', group: 'gemini', usedPct: 25, resetsAt: Date.parse('2027-01-04T05:38:17Z') },
    { key: 'other:five_hour', label: '5시간', group: 'other', usedPct: 100, resetsAt: null },
    { key: 'other:seven_day', label: '주간', group: 'other', usedPct: 0, resetsAt: null }
  ])
})

test('모르는 묶음·창·값은 건너뛰고, 범위를 넘는 값은 0~100', () => {
  const w = parseAgyUsage(
    out([
      { name: 'Gemini Models', buckets: [null, { id: 'gemini-x', window: 'constructor', remaining_fraction: 1 }, { id: 'gemini-5h', window: '5h', remaining_fraction: 1.2 }, { id: 'gemini-weekly', window: 'weekly', remaining_fraction: '1' }] },
      { name: 'New things', buckets: [{ id: 'new-5h', window: '5h', remaining_fraction: 0.5 }] }
    ])
  )
  assert.deepEqual(w.map((x) => [x.key, x.usedPct]), [['gemini:five_hour', 0]])
})

test('쓸 값이 없으면 오류 (0% 로 보이지 않게)', () => {
  for (const bad of ['', 'not json', 'null', '[]', out([]), out(real, { status: 'ERROR' })]) assert.throws(() => parseAgyUsage(bad))
})

test('usage 명령이 있는 버전만', () => {
  for (const v of ['1.5.22', '1.6.4', '2.0.0', '1.10.0']) assert.equal(agyHasUsage(v), true, v)
  for (const v of ['1.5.21', '1.2.15', '0.9.99', '', null, 'dev']) assert.equal(agyHasUsage(v), false, String(v))
})

console.log(`${n}개 통과`)

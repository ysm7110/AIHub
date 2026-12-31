// 폰 화면이 AI 답을 읽는 방법(제목·목록·표·굵게), 앱 없이: node scripts/phone-markdown.test.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const hooks = registerHooks({ resolve: (id, c, next) => next(id.startsWith('./') && !/\.[a-z]+$/i.test(id) ? id + '.ts' : id, c) })
const { parts, inline, cells } = await import('../src/renderer/phone/markdown.ts')
hooks.deregister()

let n = 0
const test = (name, fn) => {
  fn()
  console.log(`ok ${++n} - ${name}`)
}
const bold = (s) => inline(s, '그림').map((p) => (p.bold ? `<${p.text}>` : p.text)).join('')

test('굵게: 한글이 바로 붙어도, 코드와 링크가 안에 있어도', () => {
  assert.equal(bold('**폰에서**이렇게'), '<폰에서>이렇게')
  assert.equal(bold('가 **나** 다 **라**'), '가 <나> 다 <라>')
  assert.equal(bold('**`x` 켜기**'), '<x>< 켜기>')
  const link = inline('**https://a.com/b**', '그림')
  assert.deepEqual(link, [{ kind: 'link', text: 'https://a.com/b', bold: true }])
})
test('굵게: 짝이 없거나 코드 안이면 글자 그대로', () => {
  for (const s of ['**쓰는 중', '2 ** 3 ** 4', '***', 'a**', '****']) assert.equal(bold(s), s)
  assert.deepEqual(inline('`a**b**`', ''), [{ kind: 'code', text: 'a**b**' }])
})
test('링크 규칙은 그대로: 실제 주소가 보이고 https 만', () => {
  assert.deepEqual(inline('[은행](https://evil.example)', '').map((p) => p.text), ['은행 (', 'https://evil.example/', ')'])
  assert.ok(inline('[x](javascript:alert(1)) http://a.com https://bank.com@evil.com', '').every((p) => p.kind === 'text'))
})
test('제목, 가로줄, 인용, 문단', () => {
  assert.deepEqual(parts('# 하나\n글\n둘째 줄\n\n---\n> 말\n> 이어서\n### 셋'), [
    { kind: 'h', level: 1, text: '하나' },
    { kind: 'p', text: '글\n둘째 줄' },
    { kind: 'hr' },
    { kind: 'quote', text: '말\n이어서' },
    { kind: 'h', level: 3, text: '셋' }
  ])
  assert.deepEqual(parts('#태그 -아님'), [{ kind: 'p', text: '#태그 -아님' }])
})
test('목록: 번호는 쓴 그대로, 깊이, 이어지는 줄, 빈 줄', () => {
  const [l, p] = parts('1. 가\n   - 나\n     더\n   - 다\n\n2. 라\n\n끝')
  assert.deepEqual(l.items, [
    { depth: 0, mark: '1.', text: '가' },
    { depth: 1, mark: '', text: '나\n더' },
    { depth: 1, mark: '', text: '다' },
    { depth: 0, mark: '2.', text: '라' }
  ])
  assert.deepEqual(p, { kind: 'p', text: '끝' })
  assert.equal(parts('- **제목:** 글')[0].items[0].text, '**제목:** 글')
})
test('표: 칸 나누기, 모자란 칸은 채우고 남는 칸은 버리지 않음', () => {
  assert.deepEqual(cells('| a | `x|y` | c\\|d |'), ['a', '`x|y`', 'c|d'])
  const [t, p] = parts('| 가 | 나 |\n|---|:-:|\n| 1 |\n| 1 | 2 | 3 |\n글')
  assert.deepEqual(t, { kind: 'table', head: ['가', '나'], rows: [['1', ''], ['1', '2', '3']] })
  assert.equal(p.text, '글')
  assert.equal(parts('a | b\n그냥 글')[0].kind, 'p')
})
test('아주 큰 표는 글자 그대로', () => {
  const wide = `${'a|'.repeat(1000)}\n${'-|'.repeat(1000)}\n${'|a|\n'.repeat(250)}`
  assert.ok(parts(wide).every((p) => p.kind === 'p'))
  const many = parts(`a|b\n-|-\n${'1|2\n'.repeat(5000)}`)
  assert.equal(many[0].rows.length, 1499)
  assert.equal(many.length, 2)
  const row = parts(`a|b\n-|-\n${'x|'.repeat(4000)}`)
  assert.deepEqual([row[0].rows.length, row[1].kind], [0, 'p'])
})
test('코드 상자 안은 꾸미지 않고, 쓰는 중인 상자도 코드', () => {
  assert.deepEqual(parts('```sh\n# 주석\n- **x**\n```'), [{ kind: 'code', text: '# 주석\n- **x**' }])
  assert.deepEqual(parts('글\n```\n| a |'), [{ kind: 'p', text: '글' }, { kind: 'code', text: '| a |' }])
})
test('아주 긴 글도 금방 읽음', () => {
  const start = Date.now()
  for (const s of ['**'.repeat(50000), '| '.repeat(50000), ' '.repeat(100000) + 'x', '- '.repeat(50000), '> '.repeat(50000), '* a **b\n'.repeat(10000), '#'.repeat(100000)]) for (const p of parts(s)) if (p.text) inline(p.text, '')
  assert.ok(Date.now() - start < 3000, `${Date.now() - start}ms`)
})
console.log(`${n}개 통과`)

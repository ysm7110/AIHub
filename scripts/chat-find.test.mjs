// "이 방에서 찾기"(Ctrl+F) 순수 로직 시험 (앱 없이): node scripts/chat-find.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). chatFindCore.ts 는 실행 시 import 가 없어요.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  capInOrder,
  countLabel,
  findInRuns,
  findInText,
  foldText,
  isImeKey,
  locate,
  normQuery,
  pickInitial,
  placeholderFor,
  reselect,
  selectionQuery,
  stepIndex
} from '../src/renderer/ClaudeCode/chatFindCore.ts'

const cfg = JSON.parse(readFileSync(new URL('../src/renderer/ClaudeCode/find.config.json', import.meta.url), 'utf8'))
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}
/** the hit text, cut from the pieces of one run */
const cut = (pieces, h) => {
  if (h.startPiece === h.endPiece) return pieces[h.startPiece].slice(h.startOffset, h.endOffset)
  let s = pieces[h.startPiece].slice(h.startOffset)
  for (let i = h.startPiece + 1; i < h.endPiece; i++) s += pieces[i]
  return s + pieces[h.endPiece].slice(0, h.endOffset)
}

test('설정: 기획서의 숫자와 문구', () => {
  assert.equal(cfg.waitMs, 150)
  assert.equal(cfg.max, 999)
  assert.equal(cfg.text.none, '없어요')
  for (const k of ['placeholder', 'label', 'count', 'over', 'prev', 'next', 'close', 'menu']) assert.ok(cfg.text[k], k)
})

test('여러 글 조각에 걸친 찾기: "foo **bar**" → "foo " + "bar" 에서 "o b" 한 번', () => {
  const pieces = ['foo ', 'bar']
  const { hits, over } = findInRuns([pieces], 'o b', 999)
  assert.equal(hits.length, 1)
  assert.equal(over, false)
  assert.deepEqual(hits[0], { run: 0, startPiece: 0, startOffset: 2, endPiece: 1, endOffset: 1 })
  assert.equal(cut(pieces, hits[0]), 'o b')
  const whole = findInRuns([pieces], 'foo bar', 999).hits
  assert.equal(whole.length, 1)
  assert.equal(cut(pieces, whole[0]), 'foo bar')
})

test('문단(run)끼리는 이어 붙이지 않아요', () => {
  assert.equal(findInRuns([['foo'], ['bar']], 'foobar', 999).hits.length, 0)
  const r = findInRuns([['foo'], ['bar foo']], 'foo', 999).hits
  assert.deepEqual(r.map((h) => h.run), [0, 1])
})

test('대소문자 무시, 앞뒤 빈칸 무시', () => {
  assert.deepEqual(findInText('Hello WORLD hello', normQuery('  HeLLo ')), [
    [0, 5],
    [12, 17]
  ])
  assert.equal(normQuery('   '), '')
  assert.equal(findInRuns([['abc']], '  ', 999).hits.length, 0)
})

test('소문자로 바꿔 길이가 달라지는 글자("İ")에서도 위치가 안 어긋나요', () => {
  const f = foldText('İx')
  assert.equal(f.folded.length, 3) // "i̇" (2) + "x"
  const text = 'İstanbul ve İZMİR'
  const hits = findInText(text, normQuery('zmi'))
  assert.equal(hits.length, 1)
  assert.equal(text.slice(...hits[0]), 'ZMİ')
  const after = findInText('İİ abc', normQuery('ABC'))
  assert.equal('İİ abc'.slice(...after[0]), 'abc')
  // 조각 사이에서도
  const pieces = ['İİ ', 'Ab', 'C']
  const h = findInRuns([pieces], 'abc', 999).hits[0]
  assert.equal(cut(pieces, h), 'AbC')
})

test('한글·이모지', () => {
  assert.equal(findInText('확인했어요. 다시 확인', normQuery('확인')).length, 2)
  const t = '😀 a 😀 b'
  assert.equal(t.slice(...findInText(t, normQuery('😀 B'))[0]), '😀 b')
})

test('겹치는 찾기: "aaaa" 에서 "aa" = 2개', () => {
  assert.equal(findInText('aaaa', 'aa').length, 2)
  assert.equal(findInRuns([['aa', 'aa']], 'aa', 999).hits.length, 2)
})

test('조각 위치: 끝 위치는 끝나는 조각에 붙어요', () => {
  assert.deepEqual(locate([4, 3], 4, false), [1, 0])
  assert.deepEqual(locate([4, 3], 4, true), [0, 4])
  assert.deepEqual(locate([0, 3], 0, false), [1, 0])
})

test('다음/이전: 끝에서 처음으로 돌아요', () => {
  assert.equal(stepIndex(2, 3, 1), 0)
  assert.equal(stepIndex(0, 3, -1), 2)
  assert.equal(stepIndex(1, 3, 1), 2)
  assert.equal(stepIndex(-1, 3, 1), 0)
  assert.equal(stepIndex(-1, 3, -1), 2)
  assert.equal(stepIndex(0, 0, 1), -1)
})

test('화면 기준 처음 고르기: 보이는 것 중 가장 아래 → 없으면 위쪽 가장 가까운 것 → 없으면 첫 번째', () => {
  // 화면: 위 500 ~ 아래 900
  assert.equal(pickInitial([100, 600, 700, 1200], 900), 2) // 600, 700 이 보임 → 아래쪽 700
  assert.equal(pickInitial([100, 300, 1200], 900), 1) // 보이는 것 없음 → 위쪽 가장 가까운 300
  assert.equal(pickInitial([1000, 1200], 900), 0) // 모두 아래 → 첫 번째
  assert.equal(pickInitial([], 900), -1)
})

test('다시 셌을 때 고른 위치 유지', () => {
  assert.equal(reselect('12:1', 3, ['10:0', '12:0', '12:1', 'live:0']), 2) // 앞에 하나 줄어도 같은 것
  assert.equal(reselect('12:1', 1, ['9:0', '10:0', '12:0', '12:1']), 3) // 앞에 늘어도 같은 것
  assert.equal(reselect('gone:0', 5, ['a:0', 'b:0']), 1) // 사라지면 그 자리(끝으로 맞춤)
  assert.equal(reselect('x:0', 0, []), -1)
  assert.equal(reselect(null, -1, ['a:0']), -1)
})

test('999 넘음: 999개만 칠하고 "n/999+"', () => {
  const big = 'ab '.repeat(1500)
  const r = findInRuns([[big]], 'ab', cfg.max)
  assert.equal(r.hits.length, 999)
  assert.equal(r.over, true)
  assert.equal(countLabel(4, r.hits.length, r.over, cfg.max, 'ab', cfg.text), '5/999+')
  const exact = findInRuns([['ab '.repeat(999)]], 'ab', cfg.max)
  assert.equal(exact.hits.length, 999)
  assert.equal(exact.over, false)
  // 여러 문단에 걸쳐서도
  const runs = Array.from({ length: 600 }, () => ['ab ab'])
  const many = findInRuns(runs, 'ab', cfg.max)
  assert.equal(many.hits.length, 999)
  assert.equal(many.over, true)
})

test('개수 글자', () => {
  assert.equal(countLabel(2, 12, false, 999, 'x', cfg.text), '3/12')
  assert.equal(countLabel(-1, 0, false, 999, 'x', cfg.text), '없어요')
  assert.equal(countLabel(-1, 0, false, 999, '  ', cfg.text), '')
})

test('한글 조합 중 키는 무시', () => {
  assert.equal(isImeKey({ isComposing: true, keyCode: 13 }), true)
  assert.equal(isImeKey({ isComposing: false, keyCode: 229 }), true)
  assert.equal(isImeKey({ isComposing: false, keyCode: 13 }), false)
})

test('골라 둔 글자로 채우기: 한 줄일 때만', () => {
  assert.equal(selectionQuery('  src/main.ts ', 200), 'src/main.ts')
  assert.equal(selectionQuery('a\nb', 200), '')
  assert.equal(selectionQuery('', 200), '')
  assert.equal(selectionQuery('x'.repeat(300), 200).length, 200)
})

test('안내 글에 방 이름(짧게)', () => {
  assert.equal(placeholderFor("'{room}'에서 찾기", '짧은 방', 12), "'짧은 방'에서 찾기")
  assert.equal(placeholderFor('{room}', '아주아주아주아주 긴 방 이름입니다', 6), '아주아주아…')
})

test('결과 0개였다가 생기면 화면 기준으로 하나 고름 (0/1 이 아니게)', () => {
  assert.equal(reselect(null, -1, ['a:0', 'live:0'], () => 1), 1)
  assert.equal(reselect(null, -1, [], () => 1), -1) // 여전히 없음
  assert.equal(reselect('a:0', 0, ['a:0'], () => 9), 0) // 고른 것이 있으면 그대로
  assert.equal(countLabel(reselect(null, -1, ['a:0'], () => 0), 1, false, 999, 'x', cfg.text), '1/1')
})

test('한도: 정확히 999개면 999+ 아님, 쓰는 중인 답에 한 건 더 있으면 999+', () => {
  assert.deepEqual(capInOrder([500, 499], 999), { take: [500, 499], over: false })
  assert.deepEqual(capInOrder([999, 1], 999), { take: [999, 0], over: true })
  assert.deepEqual(capInOrder([1000], 999), { take: [999], over: true })
  assert.deepEqual(capInOrder([3, 0, 2], 999), { take: [3, 0, 2], over: false })
  // 블록마다 max + 1 까지 찾아 두면 정확히 999 와 그 이상을 가릴 수 있어요
  const block = findInRuns([['ab '.repeat(999)]], 'ab', 999 + 1)
  assert.equal(capInOrder([block.hits.length], 999).over, false)
  const block2 = findInRuns([['ab '.repeat(1000)]], 'ab', 999 + 1)
  assert.equal(capInOrder([block2.hits.length], 999).over, true)
})

test('순서: 화면 순서대로 블록을 이어 붙여요 (쓰는 중인 답이 아래 블록보다 앞이면 앞)', () => {
  // 블록 순서 = 화면 순서. capInOrder 는 순서를 바꾸지 않아요
  const { take } = capInOrder([1, 2, 1], 999)
  assert.deepEqual(take, [1, 2, 1])
  assert.equal(pickInitial([100, 400, 450, 800], 500), 2)
})

console.log(`\n${n}개 통과`)

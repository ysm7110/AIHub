// 답변 안 차트(```aihub-chart) 순수 시험 (앱 없이): node scripts/rich-charts.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). chartsCore.ts 는 실행 시 import 가 없어요.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  blockKey,
  buildChartOption,
  chartBlockIndex,
  cleanChartConfig,
  cleanName,
  findChartBlocks,
  cleanPalette,
  cleanText,
  fillText,
  parseChart,
  uniqueNames
} from '../src/renderer/ClaudeCode/rich/chartsCore.ts'

const root = new URL('../', import.meta.url)
const read = (p) => readFileSync(new URL(p, root), 'utf8')
const rich = JSON.parse(read('config/rich.default.json'))
const CFG = cleanChartConfig(rich.chart)
const LOOK = { text: '#eee', dim: '#999', border: '#333', bg: '#111', font: 'Segoe UI', palette: ['#7c6cf2', '#4fb3a5'] }
const LAYOUT = { width: 800, legendBottomBelowPx: CFG.legendBottomBelowPx, unitPrefix: '단위: ' }

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log('ok -', name)
}

const ok = (code) => {
  const r = parseChart(code, CFG)
  assert.equal(r.ok, true, JSON.stringify(r))
  return r.spec
}
const fail = (code, reason) => {
  const r = parseChart(code, CFG)
  assert.equal(r.ok, false, `should fail: ${code.slice(0, 80)}`)
  assert.equal(r.reason, reason)
  return r
}

// ---------- config ----------
test('설정: 기본 JSON 값이 기획대로', () => {
  assert.equal(CFG.height, 280)
  assert.equal(CFG.maxHeight, 480)
  assert.equal(CFG.maxAutoPerAnswer, 3)
  assert.equal(rich.palette.length, 8)
  assert.deepEqual(cleanPalette(rich.palette, []), rich.palette)
  for (const k of ['label', 'preparing', 'badJson', 'badShape', 'badKey', 'badType', 'tooBig', 'tooManySeries', 'tooLong', 'empty', 'unfinished', 'noData', 'pieMany', 'zeroSum', 'loadFail', 'drawFail', 'showRaw', 'expand', 'savePng', 'copy', 'zoom', 'close'])
    assert.ok(typeof rich.text[k] === 'string' && rich.text[k], `text.${k}`)
})
test('설정: 깨진 값은 기본값/범위 안으로', () => {
  const c = cleanChartConfig({ height: 'x', maxPoints: 1e9, maxSeries: -3 })
  assert.equal(c.height, 280)
  assert.equal(c.maxPoints, 20000)
  assert.equal(c.maxSeries, 1)
  assert.deepEqual(cleanPalette(['red', 'url(x)', '#abc'], ['#000']), ['#abc'])
  assert.deepEqual(cleanPalette('x', ['#000']), ['#000'])
})
test('안내 문구: aihub-chart 형식·기준·mindmap 이 들어 있음', () => {
  const hint = rich.hint.join('')
  assert.match(hint, /```aihub-chart/)
  assert.match(hint, /"type":"bar"/)
  assert.match(hint, /2~3개/)
  assert.match(hint, /mindmap/)
  assert.match(hint, /세로축 제목/)
  assert.match(hint, /```mermaid 다이어그램/) // 예전 문구 유지
  assert.ok(hint.length < 4000)
})

// ---------- parse ----------
test('정상: 막대', () => {
  const s = ok('{"type":"bar","title":"월별 비용","unit":"원","labels":["1월","2월"],"series":[{"name":"비용","data":[1200,1500]}]}')
  assert.deepEqual(s, { type: 'bar', title: '월별 비용', unit: '원', labels: ['1월', '2월'], series: [{ name: '비용', data: [1200, 1500] }] })
})
test('type 생략은 막대, 대소문자 무시', () => {
  assert.equal(ok('{"series":[{"data":[1]}]}').type, 'bar')
  assert.equal(ok('{"type":" LINE ","series":[{"data":[1]}]}').type, 'line')
})
test('틀린 JSON / 빈 값 / 모양', () => {
  fail('{"type":"bar" "series":[]}', 'badJson')
  fail('   ', 'empty')
  fail('[1,2]', 'badShape')
  fail('"x"', 'badShape')
  fail('{"type":"bar"}', 'badShape')
  fail('{"series":[]}', 'badShape')
  fail('{"series":[{"data":"1,2"}]}', 'badShape')
  fail('{"labels":"a","series":[{"data":[1]}]}', 'badShape')
  fail('{"series":[{"data":[]}]}', 'badShape')
  fail('{"series":[{"data":[null,null]},{"data":[null]}]}', 'noData')
})
test('허용 안 된 종류', () => {
  fail('{"type":"scatter","series":[{"data":[1]}]}', 'badType')
  fail('{"type":"heatmap","series":[{"data":[1]}]}', 'badType')
  fail('{"type":1,"series":[{"data":[1]}]}', 'badType')
})
test('위험한 이름(__proto__/constructor/prototype)은 어느 깊이든 거부', () => {
  fail('{"__proto__":{"x":1},"series":[{"data":[1]}]}', 'badKey')
  fail('{"series":[{"data":[1],"constructor":{}}]}', 'badKey')
  fail('{"series":[{"data":[1]}],"extra":[{"a":{"prototype":1}}]}', 'badKey')
  assert.equal({}.x, undefined) // 오염 없음
})
test('숫자: 유한한 수와 null 만', () => {
  fail('{"series":[{"data":[1e400]}]}', 'badShape') // JSON 에서 Infinity 가 됨
  fail('{"series":[{"data":["12"]}]}', 'badShape')
  fail('{"series":[{"data":[true]}]}', 'badShape')
  fail('{"series":[{"data":[[1,2]]}]}', 'badShape')
  assert.deepEqual(ok('{"series":[{"data":[1,null,-2.5]}]}').series[0].data, [1, null, -2.5])
})
test('모르는 키는 버림 (formatter·toolbox·graphic·HTML·URL 이 결과로 가지 않음)', () => {
  const s = ok(
    JSON.stringify({
      type: 'bar',
      title: 'T',
      formatter: '<img src=x onerror=alert(1)>',
      toolbox: { feature: { saveAsImage: {} } },
      graphic: [{ type: 'image', style: { image: 'http://evil/x.png' } }],
      tooltip: { renderMode: 'html' },
      series: [{ name: 'a', data: [1], itemStyle: { color: 'url(http://x)' }, label: { formatter: '{b}' } }]
    })
  )
  assert.deepEqual(Object.keys(s).sort(), ['labels', 'series', 'title', 'type', 'unit'])
  assert.deepEqual(Object.keys(s.series[0]).sort(), ['data', 'name'])
})
test('글자: 제어 문자 제거·한 줄·길이 상한', () => {
  assert.equal(cleanText('a\u0000b\nc\u202Ed', 100), 'a b c d')
  assert.equal(cleanText({ x: 1 }, 10), '')
  assert.equal(cleanText(2024, 10), '2024')
  const long = 'x'.repeat(500)
  const s = ok(JSON.stringify({ title: long, labels: [long], series: [{ name: long, data: [1] }] }))
  assert.equal(s.title.length, CFG.maxTitleChars)
  assert.equal(s.labels[0].length, CFG.maxTextChars)
  assert.equal(s.series[0].name.length, CFG.maxTextChars)
})
test('상한: 글자 수·묶음 수·점 수', () => {
  const r1 = fail(' '.repeat(5) + '{"series":[{"data":[' + '1,'.repeat(CFG.maxJsonChars) + '1]}]}', 'tooLong')
  assert.equal(r1.max, CFG.maxJsonChars)
  const many = { series: Array.from({ length: CFG.maxSeries + 1 }, () => ({ data: [1] })) }
  const r2 = fail(JSON.stringify(many), 'tooManySeries')
  assert.deepEqual([r2.n, r2.max], [CFG.maxSeries + 1, CFG.maxSeries])
  const big = { series: [{ data: Array.from({ length: CFG.maxPoints + 1 }, () => 1) }] }
  const r3 = fail(JSON.stringify(big), 'tooBig')
  assert.equal(fillText(rich.text.tooBig, r3), `차트가 너무 커서 그리지 않았어요(점 ${CFG.maxPoints + 1}개, 최대 ${CFG.maxPoints}개).`)
})
test('이름표: 모자라면 번호, 넘치면 버림, 짧은 묶음은 빈칸(null)으로 채움', () => {
  const s = ok('{"labels":["a"],"series":[{"name":"x","data":[1,2,3]},{"name":"y","data":[4]}]}')
  assert.deepEqual(s.labels, ['a', '2', '3'])
  assert.deepEqual(s.series[1].data, [4, null, null])
  assert.deepEqual(ok('{"labels":["a","b","c"],"series":[{"data":[1]}]}').labels, ['a'])
  assert.deepEqual(ok('{"series":[{"data":[1]},{"data":[2]}]}').series.map((x) => x.name), ['묶음 1', '묶음 2'])
})
test('원: 묶음 하나만, 음수·합계 0 은 거부', () => {
  const s = ok('{"type":"pie","labels":["A","B"],"series":[{"name":"p","data":[3,7]}]}')
  assert.equal(s.series.length, 1)
  fail('{"type":"pie","labels":["A","B"],"series":[{"name":"p","data":[3,7]},{"data":[1,1]}]}', 'pieMany')
  fail('{"type":"pie","series":[{"data":[3,-1]}]}', 'badShape')
  fail('{"type":"pie","series":[{"data":[0,0]}]}', 'zeroSum')
  fail('{"type":"pie","series":[{"data":[null,0]}]}', 'zeroSum')
})
test('점 상한: 짧은 묶음을 빈칸으로 채운 뒤의 실제 점 수(가장 긴 길이 × 묶음 수)로 검사', () => {
  const longest = CFG.maxPoints - CFG.maxSeries + 1
  const series = [{ data: Array.from({ length: longest }, () => 1) }, ...Array.from({ length: CFG.maxSeries - 1 }, () => ({ data: [1] }))]
  const r = fail(JSON.stringify({ series }), 'tooBig') // 입력 합계는 maxPoints 지만 그려지는 점은 훨씬 많음
  assert.equal(r.n, longest * CFG.maxSeries)
  fail(JSON.stringify({ labels: Array.from({ length: CFG.maxPoints + 1 }, () => 'a'), series: [{ data: [1] }] }), 'tooBig')
})
test('이름: Object.prototype 이름·{ } | 처리, 겹치는 이름 구분 (자르기 뒤 포함)', () => {
  for (const name of ['hasOwnProperty', 'toString', 'valueOf', '__proto__', 'constructor', 'isPrototypeOf']) {
    const c = cleanName(name, 60)
    assert.notEqual(c, name)
    assert.ok(!Object.getOwnPropertyNames(Object.prototype).includes(c), c)
  }
  assert.equal(cleanName('a{b|c}', 60), 'a(b/c)')
  const s = ok('{"labels":["hasOwnProperty","{x|y}","a","a"],"series":[{"name":"hasOwnProperty","data":[1,2,3,4]},{"name":"B","data":[2]},{"name":"B","data":[3]}]}')
  assert.deepEqual(s.series.map((x) => x.name), ['‘hasOwnProperty’', 'B', 'B (2)'])
  assert.deepEqual(s.labels, ['‘hasOwnProperty’', '(x/y)', 'a', 'a (2)'])
  const pie = ok('{"type":"pie","labels":["toString","toString"],"series":[{"data":[1,2]}]}')
  assert.deepEqual(pie.labels, ['‘toString’', '‘toString’ (2)'])
  assert.equal(ok('{"unit":"valueOf","series":[{"data":[1]}]}').series[0].name, '‘valueOf’')
  // 길이를 자른 뒤 같아지는 이름
  const long = 'x'.repeat(200)
  const cut = ok(JSON.stringify({ series: [{ name: long + 'a', data: [1] }, { name: long + 'b', data: [2] }] })).series.map((x) => x.name)
  assert.notEqual(cut[0], cut[1])
  assert.ok(cut.every((n) => n.length <= CFG.maxTextChars))
  assert.deepEqual(uniqueNames(['a', 'a', 'a'], 10), ['a', 'a (2)', 'a (3)'])
  // 원 차트 툴팁·범례가 쓰는 이름에 { } | 가 남지 않음
  const o = buildChartOption(ok('{"type":"pie","labels":["{a|b}"],"series":[{"name":"{c}","data":[1]}]}'), LOOK, LAYOUT)
  assert.doesNotMatch(JSON.stringify(o.series), /"name":"[^"]*[{}|]/)
})
test('블록 찾기: 닫힘 여부·순번 (같은 글이면 같은 결과)', () => {
  const md = [
    '앞 글',
    '```aihub-chart',
    '{"series":[{"data":[1]}]}',
    '```',
    '```markdown',
    '```aihub-chart',
    '{"x":1}',
    '```',
    '- 목록',
    '  ```aihub-chart',
    '  {"series":[{"data":[2]}]}',
    '  ```',
    '```aihub-chart',
    '{"series":[{"da'
  ].join('\n')
  const b = findChartBlocks(md)
  assert.deepEqual(b.map((x) => x.closed), [true, true, false]) // ```markdown 안의 예시는 차트가 아님
  assert.equal(chartBlockIndex(b, '{"series":[{"data":[1]}]}\n'), 0)
  assert.equal(chartBlockIndex(b, '{"series":[{"data":[2]}]}'), 1)
  assert.equal(chartBlockIndex(b, '{"series":[{"d'), 2) // 아직 쓰는 중인 마지막 블록
  assert.equal(chartBlockIndex(b, 'nothing'), -1)
  assert.deepEqual(findChartBlocks(md), b)
  assert.equal(blockKey('  a \r\n b\n'), 'a\nb')
  // 닫는 펜스 없이 끝난 답변
  assert.deepEqual(findChartBlocks('```aihub-chart\n{"series":[{"data":[1]}]}').map((x) => x.closed), [false])
  // 차트 10개: 순번 0~9 (앞의 maxAutoPerAnswer 개만 자동)
  const ten = Array.from({ length: 10 }, (_, i) => '```aihub-chart\n{"series":[{"data":[' + i + ']}]}\n```').join('\n\n')
  const tb = findChartBlocks(ten)
  assert.equal(tb.length, 10)
  const auto = tb.map((_, i) => chartBlockIndex(tb, '{"series":[{"data":[' + i + ']}]}')).filter((i) => i < CFG.maxAutoPerAnswer)
  assert.equal(auto.length, CFG.maxAutoPerAnswer)
  // 더 긴 펜스·물결 펜스
  assert.deepEqual(findChartBlocks('````aihub-chart\n```\n{}\n````\n~~~aihub-chart\n{}\n~~~').map((x) => [x.key, x.closed]), [['```\n{}', true], ['{}', true]])
})
test('fillText: {n}{max} 만 채움', () => {
  assert.equal(fillText('{n}/{max} {x}', { n: 1, max: 2 }), '1/2 {x}')
  assert.equal(fillText('{n}', {}), '{n}')
})

// ---------- option ----------
const walk = (v, fn, path = '') => {
  fn(v, path)
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, fn, `${path}.${k}`)
}
const assertSafeOption = (o) => {
  walk(o, (v, path) => {
    assert.notEqual(typeof v, 'function', `function at ${path}`)
    const key = path.split('.').pop()
    assert.ok(!['formatter', 'toolbox', 'graphic', 'link', 'sublink', 'image', 'rich', 'extraCssText', 'dataZoom'].includes(key), `key ${path}`)
    if (typeof v === 'string' && !path.includes('.data') && !/title\.(text|subtext)$|\.name$/.test(path))
      assert.ok(!/^(https?:|image:|data:|url\()/i.test(v), `url-ish string at ${path}: ${v}`)
  })
}
test('옵션: 툴팁 richText, 함수·HTML·URL·도구 상자 없음 (막대·선·원)', () => {
  for (const type of ['bar', 'line', 'pie']) {
    const series = [{ name: 'image://x', data: [1, 2] }, ...(type === 'pie' ? [] : [{ name: 'y', data: [3, 4] }])]
    const s = ok(JSON.stringify({ type, title: 'http://x', unit: '원', labels: ['a', 'b'], series }))
    const o = buildChartOption(s, LOOK, LAYOUT)
    assert.equal(o.tooltip.renderMode, 'richText')
    assert.equal(o.legend.type, 'scroll')
    assert.equal(o.toolbox, undefined)
    assert.equal(o.graphic, undefined)
    assert.deepEqual(o.color, LOOK.palette)
    assert.equal(o.textStyle.fontFamily, 'Segoe UI')
    assert.equal(o.title.subtext, '단위: 원')
    assertSafeOption(o)
    assert.doesNotThrow(() => JSON.stringify(o))
  }
})
test('옵션: 좁으면 범례가 아래로(숨기지 않음), 묶음 하나면 범례 없음', () => {
  const s = ok('{"labels":["a"],"series":[{"name":"x","data":[1]},{"name":"y","data":[2]}]}')
  const wide = buildChartOption(s, LOOK, LAYOUT)
  const narrow = buildChartOption(s, LOOK, { ...LAYOUT, width: CFG.legendBottomBelowPx - 1 })
  assert.equal(wide.legend.show, true)
  assert.equal(wide.legend.bottom, undefined)
  assert.equal(narrow.legend.show, true)
  assert.equal(narrow.legend.bottom, 0)
  const one = buildChartOption(ok('{"title":"T","series":[{"data":[1]}]}'), LOOK, LAYOUT)
  assert.equal(one.legend.show, false)
  assert.equal(one.yAxis.name, undefined) // 세로축 제목 없음
  assert.equal(buildChartOption(ok('{"unit":"원","series":[{"data":[1]}]}'), LOOK, LAYOUT).legend.show, false)
  // 제목·단위가 없으면 묶음 이름이 유일한 설명: 범례를 보임
  assert.equal(buildChartOption(ok('{"series":[{"name":"방문 수","data":[1]}]}'), LOOK, LAYOUT).legend.show, true)
})

// ---------- 정적 검사: 외부 요청·eval·innerHTML 없음, 연결 ----------
test('정적: 차트 파일에 외부 주소·eval·innerHTML 없음', () => {
  for (const f of ['src/renderer/ClaudeCode/rich/Charts.tsx', 'src/renderer/ClaudeCode/rich/chartsCore.ts', 'src/renderer/ClaudeCode/rich/echartsSetup.ts']) {
    const src = read(f)
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*)/.test(l))
      .join('\n')
    assert.doesNotMatch(src, /https?:\/\//, f)
    assert.doesNotMatch(src, /\beval\s*\(|new Function|innerHTML|dangerouslySetInnerHTML|fetch\(|XMLHttpRequest/, f)
  }
  assert.match(read('src/renderer/ClaudeCode/rich/Charts.tsx'), /import\('\.\/echartsSetup'\)/) // 동적 import
  assert.doesNotMatch(read('src/renderer/ClaudeCode/rich/RichMarkdown.tsx'), /from 'echarts/) // 첫 화면에 안 실림
  assert.match(read('src/renderer/ClaudeCode/rich/RichMarkdown.tsx'), /renderers: \[chartRenderer\]/)
  assert.match(read('src/renderer/ClaudeCode/ChatView.tsx'), /<MarkdownText text=\{chat\.live\} streaming=\{chat\.running\} \/>/)
  assert.doesNotMatch(read('src/renderer/ClaudeCode/rich/Charts.tsx'), /\.n\+\+/) // 렌더 중 순번 변이 없음
  assert.doesNotMatch(read('src/renderer/ClaudeCode/Daily.tsx'), /y-axis "실행"/)
  assert.match(read('src/renderer/index.html'), /script-src 'self';/) // CSP 그대로
})

console.log(`\n${n}개 통과`)

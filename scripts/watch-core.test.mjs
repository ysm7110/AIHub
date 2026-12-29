// 자동 실행 보기: 맡긴 일·지금 도구 뽑기 시험 (앱 없이): node scripts/watch-core.test.mjs
import assert from 'node:assert/strict'
import { handoffAsk, askLine, doingOf, hostOf, humanAsk, plainDescription, safeLine, stripAuto, tailInfo } from '../src/main/claudeCode/watchCore.ts'

import { withLead } from '../src/main/codex/winSandboxCore.ts'
import { quotaNote } from '../src/main/usage/quotaNoteCore.ts'

const J = (o) => JSON.stringify(o)
const user = (content, extra = {}) => J({ type: 'user', message: { role: 'user', content }, ...extra })
const tool = (name, input, extra = {}) => J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input }] }, ...extra })
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

test('AI Hub 잔여량 안내는 맡긴 일이 아니에요', () => {
  const now = Date.now()
  const src = { updatedAt: now, windows: [{ key: 'five_hour', label: '5시간', usedPct: 5, resetsAt: now + 3600000 }] }
  const note = quotaNote({ claude: src, codex: src }, 'claude', { tiers: [{ min: 0, text: '적극적인 개발' }], footer: '참고용이에요.' }, now)
  assert.equal(humanAsk(user(withLead('세 개 고쳐줘', note))), '세 개 고쳐줘')
  assert.equal(humanAsk(user(withLead('로그인 화면을 고쳐 주세요\n\n---\n\n둘째 부분', note))), '로그인 화면을 고쳐 주세요')
  assert.equal(humanAsk(user(note)), '')
  assert.equal(humanAsk(user('[AI Hub 잔여량 안내가 왜 뜨나요?]')), '[AI Hub 잔여량 안내가 왜 뜨나요?]')
})
test('사람 말: 문자열·글 블록', () => {
  assert.equal(humanAsk(user('주간 보고서를 만들어 주세요')), '주간 보고서를 만들어 주세요')
  assert.equal(humanAsk(user([{ type: 'text', text: '로그인 화면 글자가 잘려요, 고쳐 주세요' }])), '로그인 화면 글자가 잘려요, 고쳐 주세요')
})

test('사람 말 아님: 도구 결과·알림·앱이 넣은 글·부가 줄', () => {
  assert.equal(humanAsk(user([{ type: 'tool_result', tool_use_id: 'x', content: 'ok 파일 3개' }])), '')
  assert.equal(humanAsk(user('결과', { toolUseResult: { a: 1 } })), '')
  assert.equal(humanAsk(user('<system-reminder>비밀 규칙 많은 글</system-reminder>')), '')
  assert.equal(humanAsk(user('<local-command-stdout>출력 글자들 많음</local-command-stdout>')), '')
  assert.equal(humanAsk(user('<command-name>/model</command-name>')), '')
  assert.equal(humanAsk(user('안녕하세요 일 시작', { isMeta: true })), '')
  assert.equal(humanAsk(user('앞부분 요약입니다 길게', { isCompactSummary: true })), '')
  assert.equal(humanAsk(user('서브 에이전트 프롬프트 글', { isSidechain: true })), '')
  assert.equal(humanAsk(user('[Request interrupted by user]')), '')
  assert.equal(humanAsk(tool('Read', { file_path: 'a.md' })), '')
  assert.equal(humanAsk('{깨진 줄 "user"'), '')
})

test('알림 블록이 앞에 붙은 사람 말은 사람 글만', () => {
  assert.equal(humanAsk(user('<system-reminder>규칙 글</system-reminder>\nREADME 를 읽고 알려 줘')), 'README 를 읽고 알려 줘')
  assert.equal(humanAsk(user([{ type: 'text', text: '<system-reminder>x</system-reminder>' }, { type: 'text', text: '표로 바꿔 줘 부탁해요' }])), '표로 바꿔 줘 부탁해요')
})

test('첫 뜻 있는 줄: 코드 블록·표시만 있는 줄 건너뜀, 짧으면 이어 붙임, 100자', () => {
  assert.equal(askLine('```\nrm -rf x\n```\n\n## 요청\n로그인 버그를 고쳐 주세요.'), '요청 · 로그인 버그를 고쳐 주세요.')
  assert.equal(askLine('---\n\n  - 파일을 정리해 주세요 지금 바로'), '파일을 정리해 주세요 지금 바로')
  const long = askLine('가'.repeat(300))
  assert.equal([...long].length, 100)
  assert.ok(long.endsWith('…'))
})

test('줄바꿈·제어 문자 제거', () => {
  assert.equal(safeLine('a\u0000b\u202ec\r\nd\te', 50), 'a b c d e')
  assert.ok(!/[\u0000-\u001f]/.test(humanAsk(user('안녕\u0007하세요 오늘 일'))))
})

test('지금 도구: 쉬운 말', () => {
  assert.equal(doingOf(tool('Edit', { file_path: 'C:\\w\\proj\\report.md' })), '파일 고치기 중 · proj\\report.md')
  assert.equal(doingOf(tool('Read', { file_path: '/a/b/c.ts' })), '파일 읽기 중 · b\\c.ts')
  assert.equal(doingOf(tool('Grep', { pattern: 'foo' })), '글자 찾기 중 · foo')
})

test('명령: 한국어 설명만, 없으면 "명령 실행 중"만 (원문 안 실음)', () => {
  assert.equal(doingOf(tool('Bash', { command: 'curl -H "Authorization: Bearer sk-SECRET" x', description: '시험 돌리기' })), '명령 실행 중 · 시험 돌리기')
  const noKo = doingOf(tool('Bash', { command: 'curl -H "Authorization: Bearer sk-SECRET" x', description: 'Run tests' }))
  assert.equal(noKo, '명령 실행 중')
  assert.equal(doingOf(tool('PowerShell', { command: '$env:TOKEN="abc"' })), '명령 실행 중')
})

test('웹 주소는 호스트만, 연결·모르는 도구는 이름만(입력 안 읽음)', () => {
  assert.equal(doingOf(tool('WebFetch', { url: 'https://example.com/a?token=SECRET' })), '웹 페이지 읽기 중 · example.com')
  assert.equal(doingOf(tool('mcp__srv__do', { command: 'SECRET' })), '연결 도구 (srv) 중')
  assert.equal(doingOf(tool('Weird', { command: 'SECRET' })), 'Weird 중')
  assert.equal(doingOf(tool('Agent', { subagent_type: 'qa', description: '점검', prompt: 'SECRET' })), '보조 Agent 에게 맡기기 중 · qa · 점검')
  assert.equal(doingOf(tool('Edit', { file_path: 'a.ts' }, { isSidechain: true })), '')
})

test('tailInfo: 마지막 사람 말·마지막 도구·끝 상태를 한 번에', () => {
  const lines = [
    user('처음 요청입니다 아주 중요'),
    tool('Read', { file_path: 'a.md' }),
    user([{ type: 'tool_result', tool_use_id: 't1', content: '내용' }], { toolUseResult: {} }),
    user('표로 바꿔 줘 부탁해요'),
    tool('Edit', { file_path: 'b.md' })
  ]
  assert.deepEqual(tailInfo(lines), { tail: 'open', ask: '표로 바꿔 줘 부탁해요', doing: '파일 고치기 중 · b.md' })
  assert.deepEqual(tailInfo([tool('Read', { file_path: 'a.md' })], false), { tail: 'open', ask: '', doing: '' })
  assert.deepEqual(tailInfo([J({ type: 'queue-operation' })]), { tail: 'none', ask: '', doing: '' })
})

test('1. 명령 설명: 설명 칸만, 명령처럼 보이면 싣지 않음 (한글 섞인 명령 원문도)', () => {
  assert.equal(doingOf(tool('Bash', { command: 'echo 한글 SECRET', description: 'Run echo' })), '명령 실행 중')
  assert.equal(doingOf(tool('Bash', { command: 'echo 한글 SECRET' })), '명령 실행 중')
  assert.equal(plainDescription('서버에 curl 로 요청 보내기'), '')
  assert.equal(plainDescription('설정 보기 -H 헤더'), '')
  assert.equal(plainDescription('토큰=abc 넣기'), '')
  assert.equal(plainDescription('시험 abcdefghijklmnopqrstuvwxyz0123 돌리기'), '')
  assert.equal(plainDescription('시험 돌리기\n두 번째'), '시험 돌리기 두 번째')
  assert.equal(plainDescription('가'.repeat(81)), '')
})

test('2. 주소: 호스트만 (user@ 가 나오지 않음), 파싱 실패면 안 실음', () => {
  assert.equal(hostOf('https://SECRET@example.com/x'), 'example.com')
  assert.equal(hostOf('https://user:pw@example.com:8080/x?t=1'), 'example.com')
  assert.equal(hostOf('not a url'), '')
  assert.equal(hostOf('file:///C:/a'), '')
  assert.equal(doingOf(tool('WebFetch', { url: 'https://SECRET@example.com/' })), '웹 페이지 읽기 중 · example.com')
  assert.equal(doingOf(tool('WebFetch', { url: 'zzz SECRET' })), '웹 페이지 읽기 중')
})

test('3. doing: 마지막 사람 말 뒤의 도구만, 결과가 있는 도구는 비움', () => {
  const res = (id) => user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }], { toolUseResult: {} })
  const tid = (name, input, id) => J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  assert.equal(tailInfo([tool('Edit', { file_path: 'old.md' }), user('새 요청입니다 잘 부탁해요')]).doing, '')
  assert.equal(tailInfo([user('요청입니다 부탁합니다'), tid('Edit', { file_path: 'a.md' }, 'X'), res('X')]).doing, '')
  assert.equal(tailInfo([user('요청입니다 부탁합니다'), tid('Edit', { file_path: 'a.md' }, 'X'), res('X'), tid('Read', { file_path: 'b.md' }, 'Y')]).doing, '파일 읽기 중 · b.md')
  assert.equal(tailInfo([user('요청입니다 부탁합니다'), tid('Edit', { file_path: 'a.md' }, 'X')]).doing, '파일 고치기 중 · a.md')
})

test('5. 닫는 태그 없는 반복·긴 글: 빨리 끝나고 사람 글만', () => {
  const t0 = Date.now()
  const evil = '<system-reminder>'.repeat(20000)
  assert.equal(stripAuto(evil), '')
  assert.equal(humanAsk(user(evil)), '')
  assert.equal(stripAuto('앞 <system-reminder>가려질 글</system-reminder> 뒤'), '앞  뒤')
  assert.equal(stripAuto('1 < 2 이고 <b>굵게</b>'), '1 < 2 이고 <b>굵게</b>')
  assert.equal(stripAuto('x'.repeat(30000)).length, 20000)
  assert.ok(Date.now() - t0 < 1000)
})

test('병렬 도구: 결과가 아직 없는 가장 마지막 도구를 고름', () => {
  const res = (id) => user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }], { toolUseResult: {} })
  const one = (name, input, id) => J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  const two = J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'B1', name: 'Bash', input: { description: '첫째 시험' } }, { type: 'tool_use', id: 'B2', name: 'Bash', input: { description: '둘째 시험' } }] } })
  const ask = user('읽고 명령을 돌려 주세요 부탁')
  // 끝난 Read + 한 줄에 Bash 둘(결과 없음)
  assert.equal(tailInfo([ask, one('Read', { file_path: 'README.md' }, 'R'), res('R'), two]).doing, '명령 실행 중 · 둘째 시험')
  // 둘 중 뒤쪽만 끝남: 앞쪽이 아직 도는 중
  assert.equal(tailInfo([ask, one('Read', { file_path: 'README.md' }, 'R'), res('R'), two, res('B2')]).doing, '명령 실행 중 · 첫째 시험')
  // 둘 다 끝남: 비움 / 앞쪽만 끝남: 뒤쪽
  assert.equal(tailInfo([ask, two, res('B2'), res('B1')]).doing, '')
  assert.equal(tailInfo([ask, two, res('B1')]).doing, '명령 실행 중 · 둘째 시험')
  // 줄이 따로 올라온 병렬 호출
  assert.equal(tailInfo([ask, one('Bash', { description: '가' }, 'C1'), one('Bash', { description: '나' }, 'C2'), res('C2')]).doing, '명령 실행 중 · 가')
})

test('새 방 이어받기 글: "이어서 할 일" 아래 첫 줄, 없거나 비면 사람 요청 아님', () => {
  const body = '[이어받은 맥락] 대화가 길어져 새 방에서 이어가요.\n\n## 지금까지\n' + '내용 '.repeat(3000) + '\n\n## 이어서 할 일\n\n- 로그인 화면 글자 잘림을 고쳐 주세요\n- 둘째 일\n\n## 끝\n마지막'
  assert.equal(humanAsk(user(body)), '로그인 화면 글자 잘림을 고쳐 주세요')
  assert.equal(handoffAsk('[이어받은 맥락] 안내\n## 이어서 할 일\n\n## 다음\n내용 있는 줄입니다'), '')
  assert.equal(humanAsk(user('[이어받은 맥락] 대화가 길어져 새 방에서 이어가요. 앞 내용 많음')), '')
  // 후보가 여러 글 블록이면 다음 블록을 씀
  assert.equal(humanAsk(user([{ type: 'text', text: '[이어받은 맥락] 안내만 있어요' }, { type: 'text', text: '표로 바꿔 줘 부탁해요' }])), '표로 바꿔 줘 부탁해요')
})

console.log(`\n${n} tests passed`)

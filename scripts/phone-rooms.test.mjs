// 폰에서 방 쓰기의 방 쪽, 앱·AI 없이(가짜 SDK, 진짜 실행기·대기줄·판정): node scripts/phone-rooms.test.mjs
// 방 판정, 바쁠 때 거절과 그 틈, 카드 온전함 경계값, 오래된·겹친 답, 중지 번호, @·/ 글, 폰 실행의 설정 떼어 놓기
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const hooks = registerHooks({
  resolve: (id, context, next) => {
    if (!id.startsWith('.') || /\.[a-z]+$/i.test(id)) return next(id, context)
    try {
      return next(id + '.ts', context)
    } catch {
      return next(id + '/index.ts', context)
    }
  }
})
const real = async (p) => ({ ...(await import(`../src/main/${p}.ts`)) })
const ipc = { ...(await import('../src/shared/ipc/cc.ts')) }
const phoneApi = { ...(await import('../src/shared/phoneApi.ts')) }
const [core, ask, explain, summarize, rules, bgWaitCore, board, collabCore, serverCore, winSandboxCore, reviewCore, runAuthCore, flagsCore, phoneFilesCore] = await Promise.all(
  ['claudeCode/phoneRoomsCore', 'claudeCode/ask', 'claudeCode/explain', 'claudeCode/summarize', 'claudeCode/rules', 'claudeCode/bgWaitCore', 'claudeCode/board', 'codex/collabCore', 'extTools/serverCore', 'codex/winSandboxCore', 'claudeCode/reviewCore', 'claudeCode/runAuthCore', 'antigravity/flagsCore', 'claudeCode/phoneFilesCore'].map(real)
)
hooks.deregister()

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

// ---------- 순수 판정 ----------
const base = { engine: 'claude', permission: 'ask', rules: [], allowedTools: [] }
const safe = (o, servers = false) => core.asksFirst({ ...base, ...o }, () => servers)
const allowRule = { id: '1', tool: 'Bash', match: 'npm test*', action: 'allow' }

await test('방 판정 표: Claude', () => {
  assert.equal(safe({ permission: 'read' }), true)
  assert.equal(safe({}), true)
  assert.equal(safe({ rules: [{ ...allowRule, action: 'ask' }, { ...allowRule, action: 'deny' }] }), true)
  assert.equal(safe({ rules: [allowRule] }), false)
  assert.equal(safe({ allowedTools: ['Write'] }), false)
  assert.equal(safe({ permission: 'edit' }), false)
  assert.equal(safe({ helpers: ['codex'], delegate: 'edit' }), false)
  assert.equal(safe({ helpers: ['codex'] }), true)
  assert.equal(safe({ helpers: ['codex'] }, true), false) // 도우미 Codex 도 같은 외부 도구를 씀
  assert.equal(safe({ helpers: ['antigravity'] }, true), true)
})
await test('방 판정 표: Codex, Antigravity, 모르는 것', () => {
  assert.equal(safe({ engine: 'codex', permission: 'read' }), true)
  assert.equal(safe({ engine: 'codex', permission: 'read' }, true), false)
  assert.equal(safe({ engine: 'codex', permission: 'edit' }), false)
  assert.equal(safe({ engine: 'codex', permission: 'ask' }), false)
  assert.equal(safe({ engine: 'antigravity', permission: 'read' }), true)
  assert.equal(safe({ engine: 'antigravity', permission: 'edit' }), false)
  // Claude 도우미는 사용자의 Claude 설정(훅)을 읽음
  for (const engine of ['codex', 'antigravity']) assert.equal(safe({ engine, permission: 'read', helpers: ['claude'] }), false, engine)
  assert.equal(safe({ engine: 'codex', permission: 'read', helpers: ['antigravity'] }), true)
  assert.equal(safe({ engine: 'new', permission: 'read' }), false)
  assert.equal(safe({ permission: 'x' }), false)
  assert.equal(safe({ rules: undefined }), false)
  assert.equal(core.asksFirst({ ...base, engine: 'codex', permission: 'read' }, () => { throw new Error('x') }), false)
})
await test('Codex 외부 도구 찾기: 확실하지 않으면 있음', () => {
  const has = (t, u = false, off = true) => core.codexHasServers([].concat(t), u, off)
  assert.equal(has([]), false)
  assert.equal(has('model = "x"'), false)
  assert.equal(has('[mcp_servers.a]\ncommand = "a"'), true)
  assert.equal(has('[mcp_servers.a]\ncommand = "a"\nenabled = false'), false)
  // 방 실행과 도우미는 이 이름을 끄고 시작함. 자동 검토는 아니고, 프로필 안의 것은 확실하지 않음
  const own = '[mcp_servers.aihub-agents]\ncommand = "a"'
  assert.deepEqual([has(own), has(own, false, false), has(own.replace('[', '[profiles.p.'))], [false, true, true])
  assert.equal(has('[profiles.p.mcp_servers.a]\ncommand = "a"'), true)
  assert.equal(has('[plugins."x"]\nenabled = true'), true)
  assert.equal(has('[features]\napps = true'), true)
  assert.equal(has(['model = "x"', 'mcp_servers = 3']), true)
  assert.equal(has('broken = ['), true)
  assert.equal(has('', true), true)
})
await test('@ 와 / 글', () => {
  assert.equal(core.spaceAt('@../a.txt 와 (@"b c" 가@d'), '@ ../a.txt 와 (@ "b c" 가@ d')
  assert.equal(core.spaceAt('a@b.com @'), 'a@b.com @')
  assert.ok(core.textProblem('/clear') && core.textProblem('  /x') && core.textProblem('\u200b/x') && core.textProblem(' \n '))
  for (const t of ['／clear', '봐줘\n/clear', '봐줘\r／x', '봐줘\u2028 \u200b/x']) assert.ok(core.textProblem(t), JSON.stringify(t))
  assert.equal(core.spaceAt('＠a.txt ﹫b a＠b.com'), '＠ a.txt ﹫ b a＠b.com')
  assert.equal(core.textProblem('src/a 봐줘\n그리고 b/c 도'), '')
  assert.equal(core.textProblem('a'.repeat(8000)), '')
  assert.ok(core.textProblem('a'.repeat(8001)))
})
await test('폰 실행에서 늘 묻는 도구', () => {
  const must = (tool, input = {}, edits = false) => core.phoneMustAsk(tool, input, edits, (p) => !p.startsWith('밖'))
  for (const t of ['TodoWrite', 'TaskUpdate', 'Glob', 'Grep']) assert.equal(must(t, { pattern: 'src/**/*.ts' }), false, t)
  for (const t of ['Bash', 'PowerShell', 'Write', 'Edit', 'Agent', 'Task', 'WebFetch', 'WebSearch', 'Skill', 'mcp__x__y', '새것', 'toString']) assert.equal(must(t, { file_path: 'a' }), true, t)
  for (const p of ['밖/a', '~/a', ' C:/a', '', undefined, 3, 'a\0']) assert.equal(must('Read', { file_path: p }), true, String(p))
  assert.equal(must('Read', { file_path: '안/a' }), false)
  assert.equal(must('Grep', { pattern: '../x', path: '밖' }), true)
  assert.equal(must('Grep', { pattern: '../x' }), false) // 찾는 글일 뿐
  for (const p of ['../*', 'C:/x/*', '/x', '~/x', 'a/../../x', '{a,/x}', undefined]) assert.equal(must('Glob', { pattern: p }), true, String(p))
  assert.equal(must('Write', { file_path: 'a' }, true), false)
  assert.equal(must('Write', { file_path: '밖' }, true), true)
  assert.equal(must('NotebookEdit', { notebook_path: 'a' }, true), false)
  assert.equal(must('Bash', { command: 'a' }, true), true)
})

// ---------- 카드 온전함 ----------
/** current: 지금 파일의 글, null = 없음, '못 읽음' = 읽지 못함 */
const UNREAD = Symbol('못 읽음')
const card = (tool, input, current = null) => {
  const diff = explain.editDiff(tool, input, current === UNREAD ? undefined : current)
  return core.toolFacts(tool, input, { detail: summarize.summarizeToolInput(tool, input).detail, diff })
}
const whole = (...a) => card(...a).whole
/** 줄 번호 말고 다른 알림 */
const besides = (c) => ({ ...c, notes: c.notes.filter((x) => !/번째 줄부터/.test(x)) })
await test('카드: 긴 명령도 전부 보임, 20만 자까지', () => {
  assert.equal(whole('Bash', { command: 'a'.repeat(2000) }), true)
  assert.equal(card('Bash', { command: 'a'.repeat(200000) }).detail.length, 200000)
  assert.equal(whole('Bash', { command: 'a'.repeat(200000) }), true)
  assert.equal(whole('Bash', { command: 'a'.repeat(200001) }), false)
  assert.equal(whole('Bash', { command: '' }), false)
  assert.equal(whole('Bash', { command: 'ls', dangerouslyDisableSandbox: true }), false)
  assert.equal(whole('Bash', { command: 'ls', dangerouslyDisableSandbox: false, timeout: 5 }), true)
  assert.equal(card('Bash', { command: 'ls', run_in_background: true }).notes.length, 1)
  assert.equal(whole('Bash', { command: 'ls \u202egnp' }), false)
  assert.equal(whole('Bash', { command: 'ls\rrm x' }), false)
})
await test('카드: 새 파일과 덮어쓰기, PC 카드가 자른 것도 전부', () => {
  const w = (content, current) => whole('Write', { file_path: 'C:\\a.txt', content }, current)
  const long = (k) => 'a'.repeat(k)
  assert.equal(w(long(400)), true)
  assert.equal(w(long(401)), true)
  assert.equal(w(long(199998)), true)
  assert.equal(w(long(200000)), false) // 너무 김
  assert.deepEqual(card('Write', { file_path: 'a', content: `${'줄\n'.repeat(300)}끝` }).diff.hunks, [[...Array(300).fill('+줄'), '+끝']])
  assert.equal(card('Write', { file_path: 'a', content: '줄' }).diff, undefined) // PC 카드에 다 있으면 그대로
  assert.equal(w('줄\n'.repeat(80)), true)
  assert.equal(w(`${long(20)}\n`.repeat(80)), true)
  assert.equal(w(`${long(20)}\n`.repeat(81)), true)
  assert.equal(w('새 글', '옛 글'), true)
  assert.equal(w('새 글', UNREAD), false) // 지금 파일을 읽지 못함
  assert.equal(w('새 글', long(401)), true)
  assert.deepEqual(card('Write', { file_path: 'a', content: '새 글' }, long(401)).diff.hunks, [[`-${long(401)}`, '+새 글']])
  assert.equal(w(long(900), UNREAD), false)
  assert.equal(besides(card('Write', { file_path: 'a', content: 'b\nd\n' }, 'b\r\nc\r\n')).notes.length, 1)
  assert.equal(w('b\n', 'b\r\n'), false) // 줄바꿈만 바뀌어 보이는 것이 없음
})
await test('카드: 줄바꿈 방식이 바뀌면 알림, 섞인 글은 거절만', () => {
  const w = (before, after) => besides(card('Write', { file_path: 'a', content: after }, before))
  const told = (before, after) => { const c = w(before, after); return !c.whole || c.notes.length > 0 }
  assert.ok(told('a\r\nb\nc\r\n', 'a\r\nb\r\nC\r\n')) // 안 보이는 줄의 줄바꿈이 바뀜
  assert.ok(told('a\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n'))
  assert.ok(told('a\r\nb\nc\n', 'a\nb\r\nc\n')) // 줄바꿈만
  assert.ok(told('a\nb\n', 'a\nb\nc\r\n'))
  assert.ok(told('a\nb', 'A\nb\n'))
  assert.ok(told('a\nb\n', 'A\r\nb\r\n'))
  for (const [x, y] of [['a\r\nb\n', 'A\nB\r\n'], ['a\r\nb\nc\r\n', 'a\r\nb\nC\r\n'], ['a\nb\n', 'A\nb\r\n'], ['a\r\nb\n', 'A\n'], [null, 'a\r\nb\n'], [null, `${'a'.repeat(401)}\r\nb\n`]]) assert.equal(w(x, y).whole, false, JSON.stringify([x, y]))
  for (const [x, y] of [['a\nb\n', 'a\nb\nc\n'], ['a\r\nb\r\n', 'b\r\n'], ['a', 'a\nb']]) assert.deepEqual([w(x, y).whole, w(x, y).notes], [true, []], JSON.stringify([x, y]))
})
await test('카드: 수정, 여러 수정, 노트북', () => {
  const e = (o) => whole('Edit', { file_path: 'a', old_string: 'x', new_string: 'y', ...o })
  assert.equal(e({}), true)
  assert.equal(e({ new_string: 'y'.repeat(400) }), true)
  assert.equal(e({ new_string: 'y'.repeat(401) }), true)
  assert.equal(e({ new_string: `${'y'.repeat(401)}\u202e` }), false)
  assert.equal(e({ new_string: 'y'.repeat(401), 몰래: 1 }), false)
  assert.equal(e({ new_string: 'x' }), false)
  assert.equal(e({ 몰래: 1 }), false)
  assert.equal(card('Edit', { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true }).notes.length, 1)
  assert.equal(whole('Edit', { file_path: 'a' }), false)
  const m = (k, o = {}) => whole('MultiEdit', { file_path: 'a', edits: Array.from({ length: k }, () => ({ old_string: 'x', new_string: 'y', ...o })) })
  assert.equal(m(20), true)
  assert.equal(m(21), true)
  assert.equal(m(21, { new_string: 'x' }), false)
  assert.equal(m(21, { 몰래: 1 }), false)
  assert.equal(m(0), false)
  assert.equal(m(1, { 몰래: 1 }), false)
  assert.equal(whole('NotebookEdit', { notebook_path: 'a', new_source: 'x' }), false)
  assert.equal(whole('WebFetch', { url: 'https://a.b', prompt: 'x' }), true)
  assert.equal(whole('Agent', { prompt: 'x'.repeat(5000) }), true)
  assert.equal(whole('Agent', { prompt: 'x'.repeat(200000) }), false)
})
await test('PC 카드의 − / + 보기 모양은 그대로', () => {
  assert.deepEqual(explain.editDiff('Edit', { file_path: 'a', old_string: 'x', new_string: 'y' }), { path: 'a', hunks: [['-x', '+y']] })
  assert.deepEqual(explain.editDiff('Write', { file_path: 'a', content: 'x'.repeat(401) }, null), { path: 'a', created: true, hunks: [[`+${'x'.repeat(400)}…`]] })
})
await test('긴 카드: 앞부분만 자주 보내고 전체는 따로 한 번', () => {
  const both = (tool, input, current) => {
    const diff = explain.editDiff(tool, input, current ?? null)
    const request = { requestId: 'q', toolName: tool, summary: 's', detail: summarize.summarizeToolInput(tool, input).detail, diff }
    const facts = core.toolFacts(tool, input, request)
    return [false, true].map((all) => core.phoneCard(request, facts, { closed: false, mine: true }, all))
  }
  const content = Array.from({ length: 900 }, (_, i) => `줄 ${i} 입니다`).join('\n')
  const [short, all] = both('Write', { file_path: 'a', content })
  assert.deepEqual([short.long, short.whole, short.canAllow, all.long, all.canAllow], [true, true, true, undefined, true])
  assert.ok(JSON.stringify(short).length < 4000)
  assert.equal(all.diff.hunks[0].map((l) => l.slice(1)).join('\n'), content)
  const command = 'echo 가나다; '.repeat(900)
  const [c, whole] = both('Bash', { command })
  assert.deepEqual([c.long, c.detail, whole.long, whole.detail], [true, command.slice(0, 1500), undefined, command])
  const [one, same] = both('Bash', { command: 'ls' })
  assert.deepEqual(one, same)
  assert.equal(one.long, undefined)
})
await test('카드: 어디를 어떻게 바꾸는지 갈리면 카드도 다름', () => {
  const same = (tool, x, y, current) => assert.notDeepEqual(card(tool, { file_path: 'a', ...x }, current), card(tool, { file_path: 'a', ...y }, current))
  const big = 'y'.repeat(7000)
  for (const z of ['y', big]) same('Edit', { old_string: 'test\na\nb\nx', new_string: `test\na\nb\n${z}` }, { old_string: 'prod\na\nb\nx', new_string: `prod\na\nb\n${z}` })
  const e = (one, two) => ({ edits: [{ old_string: 'a', new_string: 'c', replace_all: one }, { old_string: 'b', new_string: 'd', replace_all: two }] })
  same('MultiEdit', e(true, false), e(false, true))
  same('Write', { content: 'a'.repeat(6010) }, { content: `${'a'.repeat(6010)}\n` })
  same('Write', { content: 'a\nb\n' }, { content: 'a\r\nb\r\n' })
  const ed = (old_string, new_string) => ({ old_string, new_string })
  same('Edit', ed('x', 'y\n'), ed('x\n', 'y'))
  same('Edit', ed('x', 'y'), ed('x\n', 'y\n'))
  same('MultiEdit', { edits: [ed('a', 'b\n'), ed('c', 'd')] }, { edits: [ed('a', 'b'), ed('c', 'd\n')] })
  same('Write', { content: 'a\nB' }, { content: 'a\r\nB\r\n' }, 'a\nb\n')
  assert.ok(card('Write', { file_path: 'a', content: 'a\r\nB\r\n' }, 'a\nb\n').notes.includes('2번째 줄부터 글이 바뀌어요.'))
  same('Edit', ed('a\nb', 'a\nB'), ed('a\r\nb', 'a\r\nB'))
  for (const c of ['\u200d[U+200D]', '[U+200D]\u200d']) assert.equal(whole('Write', { file_path: 'a', content: c }), false)
  const all = 'a\nb\nx\nc\nd\na\nb\nx\nc\nd\n'
  const win = (s) => ({ content: s.replace(/\n/g, '\r\n') })
  same('Write', win(all.replace('x', 'X')), win(all.replace(/x(?!.*x)/s, 'X')), all)
  same('Write', { content: 'a\u200db\n' }, { content: 'a[U+200D]b\n' })
  for (const c of ['\u200d', '\u3164', '\ufe0f', '\u00a0']) assert.equal(whole('Bash', { command: `echo a${c}b` }), false)
  assert.notDeepEqual(card('Bash', { command: 'a', timeout: 1000 }), card('Bash', { command: 'a', timeout: 120000 }))
  const titled = (toolName) => core.phoneCard({ requestId: 'q', toolName, summary: 'ls' }, null, { closed: false, mine: true }).title
  assert.notEqual(titled('Bash'), titled('PowerShell'))
  const file = 'x\na\nb\nc\nd\nx\na\nb\nc\nd\n'
  same('Write', { content: file.replace(/b/, 'B') }, { content: file.replace(/b(?!.*b)/s, 'B') }, file)
  for (const c of ['\u200c', '\u200d', '\u034f', '\u3164', '\u00a0', '\n']) assert.equal(whole('Write', { file_path: `a${c}.txt`, content: 'x\n' }), false, JSON.stringify(c))
  assert.equal(whole('Write', { file_path: 'C:\\내 폴더\\a b.txt', content: 'x\n' }), true)
  assert.equal(whole('Write', { file_path: 'a', content: '가\n' }, '\ufffd\ufffd\n'), false) // UTF-8 이 아닌 파일
})
await test('카드: 질문과 계획', () => {
  const q = (o = {}, opt = {}) => {
    const raw = [{ question: '무엇?', header: '짧게', options: [{ label: 'A', description: 'a', ...opt }, { label: 'B', description: 'b' }], ...o }]
    return core.questionFacts(raw, ask.cleanQuestions(raw)).whole
  }
  assert.equal(q(), true)
  assert.equal(q({ question: '가'.repeat(600) }), true)
  assert.equal(q({ question: '가'.repeat(601) }), false)
  assert.equal(q({ header: '가'.repeat(41) }), false)
  assert.equal(q({}, { label: '가'.repeat(121) }), false)
  assert.equal(q({}, { description: '가'.repeat(400) }), true)
  assert.equal(q({}, { description: '가'.repeat(401) }), false)
  assert.equal(q({}, { preview: '그림' }), false)
  const p = (plan, o) => core.planFacts({ plan, ...o })
  assert.equal(p('가'.repeat(20000)).whole, true)
  assert.equal(p('가'.repeat(20001)).whole, false)
  assert.equal(p(undefined).whole, false)
  assert.equal(p('계획', { allowedPrompts: [{ tool: 'Bash', prompt: 'x' }] }).notes.length, 1)
})
await test('허락할 수 있나: 이유 순서', () => {
  const can = (r, f, m) => core.phoneCard({ requestId: 'q', toolName: 'Bash', summary: 's', ...r }, f === undefined ? { whole: true, notes: [], detail: 'x' } : f, { closed: false, mine: true, ...m })
  assert.equal(can({}).canAllow, true)
  assert.equal(can({}, null).canAllow, false)
  assert.equal(can({}, undefined, { closed: true }).why, core.PHONE_SAYS.closed)
  assert.equal(can({}, undefined, { mine: false }).why, core.PHONE_SAYS.pcRun)
  assert.equal(can({ toolName: 'mcp__a__b' }).canAllow, false)
  assert.deepEqual([can({}, undefined, { outside: true }).canAllow, can({}, undefined, { outside: true }).why], [false, core.PHONE_SAYS.external])
  assert.equal(can({}, undefined, { changed: true }).why, core.PHONE_SAYS.changed)
  const ext = can({ kind: 'external' })
  assert.deepEqual([ext.canAllow, ext.whole], [false, false])
})
await test('대화는 글자와 개수만', () => {
  const msg = (o) => core.phoneMessage({ id: 1, roomId: 'r', role: 'assistant', text: '', createdAt: 5, ...o })
  assert.deepEqual(msg({ text: '앞\n```mermaid\na-->b\n```\n뒤 ![그림](C:/x.png)' }), { id: 1, kind: 'ai', text: '앞\n\n뒤', at: 5, hidden: 2 })
  assert.equal(msg({ text: '```js\n<b>x</b>\n```' }).text, '```js\n<b>x</b>\n```')
  assert.equal(msg({ text: '앞\n```mermaid\na-->' }).text, '앞')
  assert.deepEqual(msg({ role: 'user', text: '봐줘', attachments: [{ name: '캡처\u202e.png', kind: 'image', size: 3, preview: 'data:x' }] }), { id: 1, kind: 'me', text: '봐줘', at: 5, files: [{ name: '캡처.png', kind: 'image' }] })
  // 앱의 안내와 오류는 정해진 글만
  for (const role of ['error', 'system']) {
    const t = msg({ role, text: 'Claude Code 실행 오류: C:\\Users\\나\\일\nspawn 실패 비밀=1' })
    assert.equal(t.kind, 'note')
    assert.doesNotMatch(t.text, /Users|비밀|spawn/)
  }
  assert.equal(msg({ role: 'error', text: 'x' }).text, core.PHONE_SAYS.error)
  assert.equal(msg({ role: 'system', text: core.PHONE_NOT_SENT }).text, core.PHONE_NOT_SENT)
  assert.equal(msg({ role: 'system', text: '검토 결과 C:/x', review: {} }).text, core.PHONE_SAYS.pcCard)
  assert.equal(msg({ role: 'tool', text: 'x' }), null)
  assert.equal(msg({}), null)
})
await test('CLAUDE.md: 가까운 것이 뒤에, 크기 한도, @ 는 풀지 않음', () => {
  const paths = core.instructionPaths(join(tmpdir(), 'p', 'sub'), join(tmpdir(), 'u', '.claude')).map((f) => f.path)
  assert.equal(paths[1], join(tmpdir(), 'p', 'sub', 'CLAUDE.md'))
  assert.ok(paths.includes(join(tmpdir(), 'p', 'CLAUDE.md')) && paths.includes(join(parse(tmpdir()).root, 'CLAUDE.md')) && paths.includes(join(tmpdir(), 'u', '.claude', 'CLAUDE.md')))
  assert.equal(new Set(paths).size, paths.length)
  const lead = core.phoneLead([{ path: '가까움@b', text: '@docs/x.md' }, { path: '@멂', text: 'z'.repeat(99999) }])
  assert.ok(lead.indexOf('멂') < lead.indexOf('가까움') && lead.includes('@ docs/x.md') && !/@\S/.test(lead) && lead.length < 41000)
  assert.equal(core.phoneLead([{ path: 'a', text: ' ' }]), '')
  // 한도는 다 만든 글 기준: @ 만 가득한 파일, 이름이 긴 파일 여럿
  for (const k of [3, 200]) assert.ok(core.phoneLead(Array.from({ length: k }, (_, i) => ({ path: `${i}${'긴'.repeat(900)}`, text: '@@'.repeat(9999) }))).length <= core.LEAD_MAX, String(k))
})

// ---------- 진짜 실행기와 대기줄 ----------
function load(file, modules) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => {
    if (name.startsWith('node:')) return require(name)
    if (name.endsWith('.json')) return JSON.parse(readFileSync(join(root, 'config', name.split('/').at(-1)), 'utf8'))
    const mod = modules[name.split('/').slice(-2).join('/')] ?? modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}
const tmp = mkdtempSync(join(tmpdir(), 'aihub-phone-rooms-'))
const cwd = join(tmp, '일감')
const outside = join(tmp, '바깥')
mkdirSync(cwd)
mkdirSync(outside)
writeFileSync(join(outside, 'CLAUDE.md'), '비밀은 HERON')
symlinkSync(outside, join(cwd, '.claude'), 'junction')
symlinkSync(outside, join(cwd, '링크'), 'junction')
writeFileSync(join(cwd, '안.txt'), '안')
writeFileSync(join(cwd, 'CLAUDE.md'), '암호는 PELICAN. @docs/a.md')
process.env.CLAUDE_CONFIG_DIR = join(tmp, '없는폴더')

const fresh = { id: 'r', name: '방', cwd, engine: 'claude', permission: 'ask', effort: 'default', sessionId: null, model: 'haiku', modelSlug: '', rules: [], allowedTools: [], planFirst: false, teamId: null, updatedAt: 1 }
const room = { ...fresh }
let trashed = false
const messages = []
const listeners = new Map()
const hubEvents = { on: (k, f) => listeners.set(k, [...(listeners.get(k) ?? []), f]), emit: (k, v) => (listeners.get(k) ?? []).forEach((f) => f(v)) }
let cli
let servers = async () => []
class Cli {
  constructor(prompt, options) {
    Object.assign(this, { options, got: [], out: [], closed: false, wake: noop })
    void (async () => {
      for await (const x of prompt) this.got.push(x.message.content)
      this.closed = true
      this.wake()
    })()
  }
  say(...x) {
    this.out.push(...x)
    this.wake()
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.out.length) yield this.out.shift()
      if (this.aborted) throw new Error('aborted')
      if (this.closed) return
      await new Promise((r) => (this.wake = r))
    }
  }
  getContextUsage = async () => ({})
  mcpServerStatus = () => servers()
  interrupt = async () => ({ still_queued: [] })
  hook = (tool_name, tool_input = {}) => this.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 't' })
  decision = async (...a) => (await this.hook(...a)).hookSpecificOutput?.permissionDecision
  use = (tool, input, signal = new AbortController().signal) => this.options.canUseTool(tool, input, { signal, toolUseID: 't' })
}
let exe = async () => 'claude.exe'
/** 폴더 상태 기록, 도우미 준비: 시험이 붙잡아 둘 수 있게 */
let snapshot = async () => {}
let helpers = async () => undefined
let extAsk = ''
let codexTomls = []
let reviewed = 0
let codexExe = null
let codexRuns = 0
const m = {
  ipc, phoneApi, ask, explain, summarize, rules, board, collabCore, serverCore, bgWaitCore, winSandboxCore,
  phoneRoomsCore: core,
  phoneFilesCore,
  events: { hubEvents },
  rooms: {
    getRoom: (id) => (id === 'r' && !trashed ? room : null),
    listRooms: () => (trashed ? [] : [room]),
    recentChat: (_, k) => messages.filter((x) => ['user', 'assistant', 'system', 'error'].includes(x.role)).slice(-k),
    addMessage: (roomId, role, text) => (messages.push({ roomId, role, text, id: messages.length + 1, createdAt: 1 }), messages.at(-1)),
    permsOf: () => ['read', 'ask', 'edit'],
    setSessionId: (_, id) => (room.sessionId = id)
  },
  models: { supportedEffort: (r) => ({ effort: r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { exePath: () => exe(), agyAllowed: () => true, codexPathDirs: () => [], codexExePath: async () => (reviewed++, codexExe), agySpawn: async () => ({ command: join(tmp, '없는.exe'), prefix: [] }) },
  'codex-sdk': { Codex: class { startThread = () => ({ runStreamed: async () => (codexRuns++, { events: (async function* () {})() }) }) } },
  explainRules: { explainFor: () => [], diffFor: async (t, i) => explain.editDiff(t, i, null), reasonFor: (x) => x },
  attachments: { sentThumb: () => 'data:작은그림', promptText: (t, p) => (p ? [t || '첨부한 파일을 확인해 주세요.', p.imageNote, p.textBlock].filter(Boolean).join('\n\n') : t), pathPrompt: (t) => t },
  changes: { beginChanges: () => snapshot(), runExtras: () => ({ ignoredWrites: ['x'], pulled: 0 }) },
  roomHelpers: { prepareHelpers: () => helpers(), writeLive: noop },
  runAuthCore, reviewCore, flagsCore,
  electron: { app: { getPath: () => tmp }, nativeImage: { createFromBuffer: (b) => ({ isEmpty: () => b.at(-1) === 7 }) } },
  settings: { settings: () => ({ get: () => ({}) }) },
  trimOutput: { compilePatterns: () => ['npm'], matchesTrim: (c) => c.startsWith('npm'), logPathFor: () => 'C:/log', wrapCommand: (c) => `wrap ${c}` },
  tokenSaver: { tokenSaverConfig: () => ({ trimPatterns: ['npm'], conciseHint: '' }) },
  runAuth: { noticeText: (k) => `[${k}]`, loginLost: () => false },
  extTools: { planExt: async () => ({ off: [] }), extGuarded: () => false, claudeServerPart: (x) => x, extDirectDeny: () => '막음', extDirectServer: () => false, extCommand: (_, c) => (extAsk && c ? { ask: extAsk } : null) },
  winSandbox: { codexConfigTexts: () => ({ tomls: codexTomls, unreadable: false }) },
  'claude-agent-sdk': { query: ({ prompt, options }) => {
    const c = (cli = new Cli(prompt, options))
    options.abortController.signal.addEventListener('abort', () => ((c.aborted = true), c.wake()))
    return c
  } }
}
m.runCore = load('claudeCode/runCore', m)
for (const k of ['codex', 'antigravity']) m[`${k}/runner`] = load(`${k}/runner`, m)
m.runner = load('claudeCode/runner', m)
m.midrun = load('claudeCode/midrun', m)
m.phoneFiles = load('claudeCode/phoneFiles', m)
const { phoneRooms } = load('claudeCode/phoneRooms', m)
const { runs } = m.runCore
const until = async (f, what) => {
  for (let i = 0; i < 400 && !f(); i++) await sleep(5)
  assert.ok(f(), what)
}
let once = 0
const yes = () => true
const send = (text, unasked = false, alive = yes) => phoneRooms.send({ onceId: `${++once}`, roomId: 'r', text }, unasked, alive)
const pcSend = (text, mode) => m.midrun.sendMessage('r', text, null, mode)
const start = async (how, o = {}) => {
  await end()
  messages.length = 0
  cli = undefined
  servers = async () => []
  if (!o.keep) Object.assign(room, fresh, o)
  assert.equal((await how()).ok, true)
  await until(() => cli, 'CLI 시작')
  cli.say({ type: 'system', subtype: 'init', session_id: 's', model: 'haiku' })
}
async function end() {
  if (runs.size) {
    cli?.say({ type: 'result', subtype: 'success', result: '', session_id: 's' }, { type: 'system', subtype: 'session_state_changed', state: 'idle' })
    await until(() => !runs.size, '실행 끝')
  }
}
const waiting = () => m.midrun.queueSnapshot('r').queue.length
const openCard = async (tool = 'Bash', input = { command: 'npm test' }) => {
  const done = cli.use(tool, input)
  await until(() => runs.get('r')?.pending.size, '카드')
  return { done, card: phoneRooms.view('r', false).cards.at(-1) }
}
const answer = (c, o = {}, unasked = false, alive = yes) =>
  phoneRooms.answer({ onceId: `${++once}`, roomId: 'r', runId: runs.get('r')?.runId, requestId: c.requestId, kind: c.kind, decision: 'allow', ...o }, unasked, alive)

const png = (last = 0) => {
  const b = Buffer.alloc(40)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]).copy(b)
  b.write('IHDR', 12)
  b.writeUInt32BE(30, 16)
  b.writeUInt32BE(20, 20)
  b[39] = last
  return b
}
const put = (fileId, kind, name, data, unasked = false, alive = yes) => phoneRooms.addFile({ roomId: 'r', fileId, name, kind, data: Buffer.from(data) }, unasked, alive)
const sendFiles = (text, files, alive = yes) => phoneRooms.send({ onceId: `${++once}`, roomId: 'r', text, files }, false, alive)
await test('사진·글 파일: 올리고 함께 보내기, 거절, 다시 쓰지 못함', async () => {
  const box = join(tmp, 'cc-phone-files')
  assert.deepEqual(put('f1', 'image', '../캡처@.png', png()), { ok: true })
  assert.deepEqual(put('f1', 'image', '../캡처@.png', png()), { ok: true }) // 다시 와도 하나
  assert.equal(readdirSync(box).length, 1)
  assert.equal(put('f1', 'image', 'x', png(1)).ok, false) // 같은 번호, 다른 내용
  assert.deepEqual(put('f2', 'text', '메모.txt', '할 일\n/clear\n@C:\\비밀.txt'), { ok: true })
  assert.equal(put('f3', 'image', 'x.png', png(7)).ok, false) // 열리지 않는 사진
  assert.equal(put('f3', 'text', 'x.pdf', '%PDF-1.7').ok, false)
  assert.equal(put('f3', 'text', 'x.txt', '가', false, () => false).error, 'login')
  assert.equal(readdirSync(box).length, 2)
  assert.equal((await sendFiles('봐줘', ['f1', 'f9'])).error, 'gone')
  assert.equal((await sendFiles('/clear', ['f1'])).error, 'bad')
  assert.equal((await sendFiles('봐줘', ['f1'], () => false)).error, 'login')
  await start(() => sendFiles('', ['f1', 'f2']))
  const [picture, words] = cli.got[0]
  assert.deepEqual([picture.type, picture.source.media_type, words.type], ['image', 'image/png', 'text'])
  assert.match(words.text, /첨부한 파일을 확인해 주세요/)
  assert.match(words.text, /\| \/clear\n\| @ C:/)
  assert.doesNotMatch(words.text, /@\S/)
  assert.equal(messages[0].text, '')
  await end()
  assert.equal((await sendFiles('또', ['f1'])).error, 'gone') // 이미 보낸 것
  assert.equal(readdirSync(box).length, 2) // 그래도 파일은 남아 있음(AI 가 읽음)
  // 보내는 중에 파일이 많이 올라와도 그 파일은 남고, 실패하면 다시 쓸 수 있음
  put('h1', 'text', 'a.txt', 'a')
  let go
  snapshot = () => new Promise((r) => (go = r))
  let ok = true
  const on = sendFiles('봐줘', ['h1'], () => ok)
  await until(() => go, '준비')
  for (let i = 0; i < 25; i++) put(`x${i}`, 'text', 'a.txt', `${i}`)
  assert.equal(put('h1', 'text', 'a.txt', 'a').ok, false) // 보내는 중인 번호는 다시 받지 않음
  ok = false
  go()
  snapshot = async () => {}
  assert.equal((await on).ok, false)
  await until(() => !runs.size, '끝')
  await start(() => sendFiles('봐줘', ['h1']))
  assert.match(cli.got[0], /\| a/)
  await end()
  // PC 에서 파일만 사라졌으면 같은 번호로 다시 올릴 수 있음
  put('h2', 'text', 'a.txt', 'a')
  rmSync(box, { recursive: true })
  assert.equal((await sendFiles('봐줘', ['h2'])).error, 'gone')
  assert.equal(put('h2', 'text', 'a.txt', 'a').ok, true)
  assert.equal(readdirSync(box).length, 1)
  put('f4', 'text', 'a.txt', 'a')
  m.phoneFiles.forgetPhoneFiles('r')
  assert.equal(readdirSync(box).length, 0)
  // 허락 없이 바꾸는 방
  Object.assign(room, fresh, { permission: 'edit', engine: 'codex' })
  if (!phoneRooms.view('r', false).room.open) assert.equal(put('f5', 'text', 'a.txt', 'a').error, 'blocked')
  Object.assign(room, fresh)
  // 글 파일 합계
  for (const i of [1, 2, 3]) assert.equal(put(`g${i}`, 'text', 'a.txt', 'a'.repeat(60000)).ok, true)
  assert.equal((await sendFiles('봐줘', ['g1', 'g2', 'g3'])).error, 'bad')
  assert.equal(runs.size, 0)
  m.phoneFiles.clearPhoneFiles()
})

await test('폰 실행: 사용자 설정·MCP 없이, 늘 묻고, 지침은 메시지 앞에, @ 는 풀지 않음', async () => {
  await start(() => send('@../비밀.txt 봐줘'))
  assert.deepEqual([cli.options.settingSources, cli.options.strictMcpConfig, cli.options.permissionMode], [[], true, 'default'])
  assert.equal(await cli.decision('Bash', { command: 'echo a' }), 'ask')
  assert.equal(await cli.decision('Read', { file_path: 'a' }), undefined)
  assert.match(cli.got[0], /PELICAN/)
  assert.doesNotMatch(cli.got[0], /HERON/) // 링크를 따라가야 나오는 .claude/CLAUDE.md
  assert.ok(cli.got[0].endsWith('@ ../비밀.txt 봐줘'))
  assert.doesNotMatch(cli.got[0], /@\S/)
  assert.equal(messages[0].text, '@../비밀.txt 봐줘') // 보이는 글은 그대로
  assert.match(messages[1].text, /폰에서 보낸/)
  // 훅 안에서 잘못되면 묻기
  assert.equal((await cli.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', get tool_name() { throw new Error('x') } })).hookSpecificOutput.permissionDecision, 'ask')
  // 거절 규칙이 먼저
  room.rules = [{ id: '1', tool: 'Bash', action: 'deny' }]
  assert.equal(await cli.decision('Bash', { command: 'echo a' }), 'deny')
  room.rules = []
  cli.say({ type: 'assistant', message: { content: [{ type: 'text', text: '네' }] } })
  await end()
  await start(() => send('이어서'), { keep: true })
  assert.equal(cli.got[0], '이어서') // 같은 대화에는 한 번만
  cli.say({ type: 'system', subtype: 'compact_boundary', compact_metadata: {} })
  await end()
  await start(() => send('또'), { keep: true })
  assert.match(cli.got[0], /PELICAN/) // 정리한 뒤에는 다시
})
await test('PC 실행은 전과 같음', async () => {
  await start(() => pcSend('@a 시작'))
  assert.deepEqual(cli.options.settingSources, ['user', 'project', 'local'])
  assert.ok(!('strictMcpConfig' in cli.options))
  assert.equal(cli.got[0], '@a 시작')
  assert.deepEqual(await cli.hook('Bash', { command: 'echo a' }), {})
  assert.deepEqual(await cli.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', get tool_name() { throw new Error('x') } }), {})
  assert.equal(messages.filter((x) => x.role === 'system').length, 0)
})
await test('수정 허용 방: 스위치가 켜졌을 때만, 파일 수정 자동 허용은 그대로', async () => {
  await end()
  Object.assign(room, fresh, { permission: 'edit' })
  assert.equal((await send('시작')).error, 'blocked')
  const v = phoneRooms.view('r', false)
  assert.deepEqual([v.room.open, v.room.unasked, v.canSend, v.whyNot], [false, true, false, core.PHONE_SAYS.closed])
  assert.equal(phoneRooms.list(true)[0].open, true)
  await start(() => send('시작', true), { permission: 'edit' })
  assert.deepEqual([cli.options.permissionMode, cli.options.settingSources], ['acceptEdits', []])
  assert.equal(await cli.decision('Edit', { file_path: 'a' }), undefined)
  assert.equal(await cli.decision('Bash', { command: 'ls' }), 'ask')
})
await test('바쁠 때 거절: 실행 중, 기다리는 글, 다시 시작하는 중. 대기 글은 늘지 않음', async () => {
  await start(() => pcSend('일'))
  assert.equal((await send('폰')).error, 'busy')
  assert.equal(waiting(), 0)
  await pcSend('다음', 'queue')
  runs.get('r').stopping = true
  assert.equal((await send('폰')).error, 'busy')
  runs.get('r').stopping = false
  await m.runner.stopRun('r')
  cli.aborted = true
  cli.wake()
  await until(() => !runs.size, '중지')
  await sleep(10)
  assert.equal(waiting(), 1) // 멈춰서 기다리는 글
  assert.equal((await send('폰')).error, 'busy')
  assert.equal(phoneRooms.view('r', false).canSend, false)
  m.midrun.forgetRoom('r')
  await start(() => pcSend('일'))
  const again = pcSend('바꿔서', 'interrupt')
  assert.equal((await send('폰')).error, 'busy')
  await again
  assert.ok(cli.got.every((x) => !String(x).includes('폰')))
  cli = undefined
  await until(() => cli, '다시 시작')
  assert.equal(messages.filter((x) => x.role === 'user' && x.text === '폰').length, 0)
})
await test('틈: 같은 순간의 두 글은 하나만, 준비 중에도 거절, 못 시작하면 남기지 않음', async () => {
  await end()
  Object.assign(room, fresh)
  let go
  exe = () => new Promise((r) => (go = r))
  const first = send('하나')
  assert.ok(runs.has('r')) // 부르자마자 자리를 잡음
  assert.equal((await send('둘')).error, 'busy')
  assert.equal((await send('셋')).error, 'busy')
  go(null)
  const r = await first
  assert.equal(r.error, 'failed')
  assert.deepEqual([waiting(), runs.size, messages.filter((x) => x.text === '하나').length], [0, 0, 0])
  // PC 글이 막 시작하는 중
  const pc = pcSend('PC')
  assert.equal((await send('폰')).error, 'busy')
  go('claude.exe')
  assert.equal((await pc).ok, true)
  exe = async () => 'claude.exe'
  await until(() => cli, 'CLI')
})
await test('폴더 전체 경로는 오류에도 나가지 않음', async () => {
  await end()
  Object.assign(room, fresh, { cwd: join(tmp, '없는 폴더') })
  const r = await send('일')
  assert.equal(r.error, 'failed')
  assert.ok(r.message.includes('없는 폴더') && !r.message.includes(tmp))
  room.cwd = cwd
  assert.equal(phoneRooms.list(false)[0].folder, basename(cwd))
})
await test('/ 글, 회의 방, 휴지통 방, 이상한 값', async () => {
  await end()
  Object.assign(room, fresh)
  assert.equal((await send('/clear')).error, 'bad')
  assert.equal((await send(3)).error, 'bad')
  for (const set of [() => (room.teamId = 't'), () => ((room.teamId = null), (trashed = true))]) {
    set()
    assert.deepEqual([phoneRooms.list(true), phoneRooms.view('r', true)], [[], null])
    assert.equal((await send('일', true)).error, 'blocked')
    assert.equal((await answer({ requestId: 'x', kind: 'tool' }, { decision: 'deny' }, true)).error, 'blocked')
    assert.equal((await phoneRooms.stop({ roomId: 'r', runId: 'x' })).error, 'blocked')
  }
  trashed = false
  assert.equal(phoneRooms.view({}, true), null)
})
await test('답하기: 번호·종류가 맞아야 하고 첫 답만', async () => {
  await start(() => send('일'))
  const { done, card } = await openCard()
  assert.deepEqual([card.canAllow, card.whole, card.detail], [true, true, 'npm test'])
  assert.equal(phoneRooms.view('r', false).room.state, 'waiting')
  assert.equal((await answer(card, { runId: 'old' })).error, 'gone')
  assert.equal((await answer(card, { requestId: 'old' })).error, 'gone')
  assert.equal((await answer(card, { kind: 'plan' })).error, 'gone')
  assert.equal((await answer(card, { decision: 'allowAlways' })).error, 'bad')
  const two = await Promise.all([answer(card), answer(card, { decision: 'deny' })])
  assert.deepEqual(two.map((r) => r.error), [undefined, 'gone'])
  assert.equal((await done).behavior, 'allow')
  assert.deepEqual(room.rules, []) // 계속 허용은 없음
  // PC 가 먼저
  const b = await openCard()
  m.runner.answerPermission('r', b.card.requestId, 'deny', true)
  assert.equal((await answer(b.card)).error, 'gone')
  assert.equal((await b.done).behavior, 'deny')
})
await test('긴 카드: 전체를 받아 간 화면만 허락할 수 있음', async () => {
  await start(() => send('일'))
  const command = 'echo 가나다; '.repeat(900)
  const a = await openCard('Bash', { command })
  assert.deepEqual([a.card.long, a.card.canAllow, a.card.seal], [true, true, undefined])
  for (const seal of [undefined, 'x'.repeat(36)]) {
    const no = await answer(a.card, { seal })
    assert.deepEqual([no.error, no.message], ['blocked', core.PHONE_SAYS.rest])
  }
  assert.equal(runs.get('r').pending.size, 1)
  const { runId } = runs.get('r')
  assert.equal(phoneRooms.card('r', 'x', a.card.requestId, false), null)
  assert.equal(phoneRooms.card('r', runId, 'x', false), null)
  assert.equal(phoneRooms.card('없음', runId, a.card.requestId, false), null)
  const all = phoneRooms.card('r', runId, a.card.requestId, false)
  assert.equal(all.detail, command)
  assert.equal((await answer(a.card, { seal: all.seal })).ok, true)
  assert.equal((await a.done).behavior, 'allow')
  assert.equal(phoneRooms.card('r', runId, a.card.requestId, false), null)
  const b = await openCard('Bash', { command })
  assert.equal((await answer(b.card, { seal: all.seal })).error, 'blocked') // 다른 카드의 확인값
  assert.equal((await answer(b.card, { decision: 'deny' })).ok, true)
  const c = await openCard()
  assert.equal((await answer(c.card)).ok, true)
})
await test('잘린 카드와 PC 에서 시작한 실행: 거절만, 스위치가 켜지면 PC 실행도(잘린 것은 그대로)', async () => {
  const long = { command: 'a'.repeat(200001) }
  await start(() => send('일'))
  const a = await openCard('Bash', long)
  assert.equal(a.card.canAllow, false)
  assert.equal((await answer(a.card)).error, 'blocked')
  assert.equal(runs.get('r').pending.size, 1)
  assert.equal((await answer(a.card, { decision: 'deny' })).ok, true)
  assert.equal((await a.done).behavior, 'deny')
  await start(() => pcSend('일'))
  const b = await openCard()
  assert.deepEqual([b.card.canAllow, b.card.why], [false, core.PHONE_SAYS.pcRun])
  assert.equal((await answer(b.card)).error, 'blocked')
  assert.equal((await answer(b.card, {}, true)).ok, true)
  const c = await openCard('Bash', long)
  assert.equal((await answer(c.card, {}, true)).error, 'blocked')
  assert.equal((await answer(c.card, { decision: 'deny' })).ok, true)
})
await test('기다리는 동안의 둘째 답, 그 사이 달라진 방', async () => {
  await start(() => pcSend('일'))
  const run = runs.get('r')
  const slow = async () => {
    let go
    servers = () => new Promise((r) => (go = r))
    run.extOff = new Set(['x'])
    run.extScan = undefined
    run.extScanned = false
    // 등록한 서버의 도구 카드: 폰은 허락 못 함. 기다림은 PC 답으로 만든다
    const c = await openCard('mcp__other__go', {})
    return { ...c, go: () => go([]) }
  }
  const a = await slow()
  assert.equal(a.card.canAllow, false)
  m.runner.answerPermission('r', a.card.requestId, 'allow', true)
  assert.equal(run.pending.size, 1)
  assert.equal((await answer(a.card, { decision: 'deny' }, true)).error, 'gone') // PC 답이 먼저 자리를 잡음
  await sleep(1)
  a.go()
  assert.equal((await a.done).behavior, 'allow')
  // 실행기만: 기다리는 폰 답 뒤의 둘째 답, 끝나기 전에 다시 확인
  const b = await slow()
  let why = ''
  const req = { roomId: 'r', runId: run.runId, requestId: b.card.requestId, kind: 'tool', decision: 'allow' }
  let alive = true
  let first = m.runner.answerFromPhone(req, () => why, () => alive)
  assert.equal((await m.runner.answerFromPhone({ ...req, decision: 'deny' }, () => '', yes)).why, 'gone')
  // 폰이 먼저 잡은 카드: PC 의 늦은 답과 끼어든 글이 뒤집지 못함
  m.runner.answerPermission('r', b.card.requestId, 'deny', true)
  assert.equal(m.runner.steerRun('r', '잠깐', null).how, 'steered')
  assert.equal(run.pending.size, 1)
  alive = false
  b.go()
  assert.deepEqual(await first, { ok: false, why: 'login' })
  assert.equal(run.pending.size, 1)
  alive = true
  let go
  servers = () => new Promise((r) => (go = r))
  Object.assign(run, { extScan: undefined, extScanned: false })
  first = m.runner.answerFromPhone(req, () => why, () => alive)
  b.go = () => go([])
  why = '이제 안 돼요'
  b.go()
  assert.deepEqual(await first, { ok: false, why: 'blocked', text: why })
  assert.equal(run.pending.size, 1)
  assert.equal((await m.runner.answerFromPhone({ ...req, decision: 'deny' }, () => '', () => false)).why, 'login')
  assert.equal(run.pending.size, 1)
  assert.equal((await m.runner.answerFromPhone({ ...req, decision: 'deny' }, () => '', yes)).ok, true)
  run.extOff = undefined
})
await test('질문과 계획', async () => {
  await start(() => send('일'))
  const questions = [{ question: '무엇?', header: 'h', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }]
  const q = await openCard('AskUserQuestion', { questions })
  assert.deepEqual([q.card.kind, q.card.canAllow], ['question', true])
  assert.equal((await answer(q.card)).error, 'bad')
  assert.equal((await answer(q.card, { answers: { '무엇?': 'A' } })).ok, true)
  assert.deepEqual((await q.done).updatedInput.answers, { '무엇?': 'A' })
  const p = await openCard('ExitPlanMode', { plan: '계획' })
  assert.equal((await answer(p.card)).ok, true)
  assert.deepEqual((await p.done).updatedPermissions, [{ type: 'setMode', mode: 'default', destination: 'session' }])
  const none = await openCard('ExitPlanMode', {})
  assert.equal(none.card.canAllow, false)
  assert.equal((await answer(none.card, { decision: 'deny' })).ok, true)
})
await test('중지: 보고 있던 실행 번호와 같을 때만', async () => {
  await start(() => pcSend('일'))
  const run = runs.get('r')
  assert.equal((await phoneRooms.stop({ onceId: '1', roomId: 'r', runId: 'old' })).error, 'gone')
  assert.equal(run.stopping, false)
  assert.equal((await phoneRooms.stop({ onceId: '2', roomId: 'r', runId: run.runId })).ok, true)
  assert.equal(phoneRooms.view('r', false).room.state, 'stopping')
  cli.aborted = true
  cli.wake()
  await until(() => !runs.size, '중지')
  assert.equal((await phoneRooms.stop({ onceId: '3', roomId: 'r', runId: run.runId })).error, 'gone')
})
await test('보내기: 로그인이 그 사이 끝나면 어디서든 시작하지 않고, 방은 비고, 보내지 않았다고 적음', async () => {
  await end()
  Object.assign(room, fresh)
  for (const where of ['실행 파일', '폴더 기록', '도우미 준비']) {
    messages.length = 0
    cli = undefined
    let alive = true
    const out = async () => void (alive = false)
    if (where === '실행 파일') exe = async () => (await out(), 'claude.exe')
    else if (where === '폴더 기록') snapshot = out
    else helpers = out
    const r = await send('일', false, () => alive)
    ;[exe, snapshot, helpers] = [async () => 'claude.exe', async () => {}, async () => undefined]
    assert.equal(r.error, 'login', where)
    assert.deepEqual([cli, runs.size, m.midrun.roomBusy('r')], [undefined, 0, false], where)
    const texts = messages.map((x) => x.text)
    if (where === '실행 파일') assert.deepEqual(texts, [])
    else assert.ok(texts.includes('일') && texts.includes(core.PHONE_NOT_SENT), where)
  }
  assert.equal((await send('일', false, () => { throw new Error('x') })).error, 'login')
  // 답은 AI 가 정말 시작된 뒤에
  let go
  snapshot = () => new Promise((r) => (go = r))
  let told = false
  const sending = send('일').then((r) => ((told = true), r))
  await until(() => go, '폴더 기록')
  await sleep(10)
  assert.equal(told, false)
  go()
  assert.equal((await sending).ok, true)
  assert.ok(cli)
  snapshot = async () => {}
})
await test('답하기: 로그인이 끝났으면 허락도 거절도 하지 않고 카드는 남음', async () => {
  await start(() => send('일'))
  const { done, card } = await openCard()
  for (const decision of ['allow', 'deny']) assert.equal((await answer(card, { decision }, false, () => false)).error, 'login')
  assert.equal(runs.get('r').pending.size, 1)
  assert.equal((await answer(card)).ok, true)
  assert.equal((await done).behavior, 'allow')
})
await test('질문 거절: 폰은 "정하지 말고 기다려라", PC 는 전과 같음', async () => {
  const questions = [{ question: '무엇?', header: 'h', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }]
  await start(() => send('일'))
  const a = await openCard('AskUserQuestion', { questions })
  assert.equal((await answer(a.card, { decision: 'deny' })).ok, true)
  assert.match((await a.done).message, /짐작해서 정하거나 그대로 진행하지 말고/)
  assert.doesNotMatch((await a.done).message, /무난한 쪽/)
  const b = await openCard('AskUserQuestion', { questions })
  m.runner.answerPermission('r', b.card.requestId, 'deny', true)
  assert.match((await b.done).message, /가장 무난한 쪽으로 정해서 진행/)
})
await test('시작한 뒤 폴더나 도우미 설정을 바꾸면 폰에서는 거절만, 되돌리거나 상관없는 것이면 됨', async () => {
  for (const change of [{ cwd: outside }, { helpers: ['antigravity'] }, { delegate: 'edit' }, { planFirst: true }]) {
    await start(() => send('일'))
    const c = await openCard()
    const before = Object.fromEntries(Object.keys(change).map((k) => [k, room[k]]))
    Object.assign(room, change)
    for (const unasked of [false, true]) assert.equal((await answer(c.card, {}, unasked)).error, 'blocked', JSON.stringify(change))
    assert.equal(phoneRooms.view('r', true).cards[0].why, core.PHONE_SAYS.changed)
    Object.assign(room, before, { effort: 'high', name: '새 이름' })
    assert.equal((await answer(c.card)).ok, true)
    await c.done
  }
})
await test('시작한 뒤 권한을 바꾸면 폰에서는 거절만', async () => {
  await start(() => send('일', true), { permission: 'edit' })
  room.permission = 'ask' // PC 에서 낮추고, 스위치도 끔
  const p = await openCard('ExitPlanMode', { plan: '계획' })
  assert.equal(p.card.canAllow, false)
  assert.equal((await answer(p.card)).error, 'blocked')
  assert.equal((await answer(p.card, {}, true)).error, 'blocked') // 스위치가 켜져 있어도
  assert.equal(await cli.decision('Write', { file_path: 'a' }), 'ask') // 낮춘 뒤의 파일 수정은 묻기
  assert.equal((await answer(p.card, { decision: 'deny' })).ok, true)
  await p.done
})
await test('폰 실행의 늘 묻기: 허용 규칙도 읽기만 방도 건너뛰지 못함. 폴더 안 읽기만 그냥', async () => {
  const free = async (tool, input) => {
    const r = await Promise.race([cli.use(tool, input), until(() => runs.get('r').pending.size, '카드').then(() => null)])
    const ok = !!r
    for (const id of [...runs.get('r').pending.keys()]) m.runner.answerPermission('r', id, 'deny', true)
    return ok
  }
  await start(() => send('일'), { permission: 'read' })
  assert.equal(await free('Read', { file_path: join(cwd, '안.txt') }), true)
  assert.equal(await free('Read', { file_path: '없는폴더/새.txt' }), true)
  assert.equal(await free('Glob', { pattern: '**/*.md' }), true)
  assert.equal(await free('TodoWrite', { todos: [] }), true)
  for (const [t, i] of [['WebFetch', { url: 'https://a.b', prompt: 'x' }], ['WebSearch', { query: 'x' }], ['Read', { file_path: join(outside, 'CLAUDE.md') }], ['Read', { file_path: '../바깥/CLAUDE.md' }],
    ['Read', { file_path: '링크/CLAUDE.md' }], ['Read', { file_path: '링크/없음.md' }], ['Grep', { pattern: 'x', path: '링크' }], ['Glob', { pattern: '../**' }], ['LS', { path: tmp }]]) {
    assert.equal(await cli.decision(t, i), 'ask', t)
    assert.equal(await free(t, i), false, `${t} ${JSON.stringify(i)}`)
  }
  assert.equal((await cli.use('Bash', { command: 'ls' })).behavior, 'deny')
  await start(() => send('일'))
  room.rules = [{ id: '1', tool: '*', action: 'allow' }] // 도중에 더해진 허용 규칙
  assert.equal(await free('Bash', { command: 'npm test' }), false)
  assert.equal(await free('Read', { file_path: '안.txt' }), true)
  // PC 실행은 전과 같음
  await start(() => pcSend('일'), { rules: [{ id: '1', tool: '*', action: 'allow' }] })
  assert.equal(await free('Bash', { command: 'npm test' }), true)
  await start(() => pcSend('일'), { permission: 'read' })
  assert.equal(await free('WebFetch', { url: 'https://a.b' }), true)
  assert.equal(await free('Read', { file_path: join(outside, 'CLAUDE.md') }), true)
  assert.deepEqual(await cli.hook('Read', { file_path: outside }), {})
})
await test('지침 파일: 폴더째 링크인 일감은 되고, 큰 파일은 빼기', async () => {
  const alias = join(tmp, '다른이름')
  symlinkSync(cwd, alias, 'junction')
  await start(() => send('일'), { cwd: alias })
  assert.match(cli.got[0], /PELICAN/)
  assert.doesNotMatch(cli.got[0], /HERON/)
  const big = join(tmp, '큰')
  mkdirSync(big)
  writeFileSync(join(big, 'CLAUDE.md'), 'z'.repeat(256 * 1024 + 1))
  await start(() => send('일'), { cwd: big })
  assert.doesNotMatch(cli.got[0], /zzz/) // (위쪽 폴더의 것은 이 PC 에 따라 붙을 수 있음)
})
await test('폰 실행 중의 PC 글: 준비 중이든 도는 중이든 기다렸다가 자기 실행으로', async () => {
  await end()
  Object.assign(room, fresh)
  messages.length = 0
  let go
  exe = () => new Promise((r) => (go = r))
  let sending = send('폰')
  assert.equal((await pcSend('PC 글')).how, 'queued')
  go(null)
  exe = async () => 'claude.exe'
  assert.equal((await sending).ok, false)
  await sleep(10)
  assert.equal(waiting(), 1) // 사라지지 않음
  m.midrun.forgetRoom('r')
  await start(() => send('폰'))
  const c = await openCard()
  const first = cli
  assert.equal((await pcSend('PC 글', 'steer')).how, 'queued')
  assert.match((await c.done).message, /새 메시지/) // 열린 카드는 거절: 글이 자기 답을 기다리지 않게
  assert.equal(first.got.length, 1)
  await end().catch(noop)
  await until(() => cli !== first && runs.size, '다음 실행')
  assert.deepEqual([cli.got[0], cli.options.settingSources.length, waiting()], ['PC 글', 3, 0])
  // PC 실행에는 전처럼 끼어듦
  assert.equal((await pcSend('더', 'steer')).how, 'steered')
})
await test('따로 묻는 외부 프로그램 명령: 폰은 거절만, PC 카드는 그대로', async () => {
  await start(() => send('일'))
  extAsk = 'Unity'
  const c = await openCard('Bash', { command: 'unity x' })
  extAsk = ''
  assert.deepEqual([c.card.canAllow, c.card.why], [false, core.PHONE_SAYS.external])
  assert.equal((await answer(c.card, {}, true)).error, 'blocked')
  assert.ok(!('outside' in [...runs.get('r').pending.values()][0].request))
  assert.equal((await answer(c.card, { decision: 'deny' })).ok, true)
})
await test('출력 줄이기: 폰 실행은 감싸지 않고, PC 실행의 감싼 명령은 폰에서 거절만', async () => {
  await start(() => send('일'), { trimOutput: true })
  assert.equal((await cli.hook('Bash', { command: 'npm test' })).hookSpecificOutput.updatedInput, undefined)
  await start(() => pcSend('일'), { trimOutput: true })
  const { updatedInput } = (await cli.hook('Bash', { command: 'npm test' })).hookSpecificOutput
  assert.equal(updatedInput.command, 'wrap npm test')
  const c = await openCard('Bash', updatedInput)
  assert.deepEqual([c.card.detail, c.card.whole], ['npm test', false])
  assert.equal((await answer(c.card, {}, true)).error, 'blocked')
  assert.equal((await answer(c.card, { decision: 'deny' }, true)).ok, true)
})
await test('자동 검토: 폰 실행에서는 확실히 읽기만일 때만', async () => {
  load('claudeCode/review', m).registerReviewIpc()
  const plan = async (how) => {
    reviewed = 0
    await start(how)
    const c = await openCard('ExitPlanMode', { plan: '계획' })
    await sleep(5)
    m.runner.answerPermission('r', c.card.requestId, 'deny', true)
    await c.done
    return reviewed
  }
  assert.equal(await plan(() => send('일')), 1)
  codexTomls = ['[plugins."x"]\nenabled = true']
  assert.equal(await plan(() => send('일')), 0)
  assert.equal(messages.filter((x) => x.text.includes('자동 검토를 건너뛰었어요')).length, 1)
  assert.equal(await plan(() => pcSend('일')), 1)
  codexTomls = ['[mcp_servers.aihub-agents]\ncommand = "a"']
  assert.equal(await plan(() => send('일')), 0)
  codexTomls = []
})
await test('Codex, Antigravity 방도 시작 바로 앞에서 로그인을 다시 봄', async () => {
  await end()
  codexExe = 'codex.exe'
  for (const engine of ['codex', 'antigravity']) {
    for (const holds of [false, true]) {
      Object.assign(room, fresh, { engine, permission: 'read' })
      messages.length = 0
      codexRuns = 0
      let alive = true
      snapshot = async () => void (alive = holds)
      const r = await send('일', false, () => alive)
      snapshot = async () => {}
      await until(() => !runs.size, '실행 끝')
      const started = engine === 'codex' ? codexRuns === 1 : messages.some((x) => x.text.includes('Antigravity 실행 오류'))
      assert.deepEqual([r.error, started, messages.some((x) => x.text === core.PHONE_NOT_SENT)], holds ? [undefined, true, false] : ['login', false, true], `${engine} ${holds}`)
    }
  }
  codexExe = null
})
await end()
rmSync(tmp, { recursive: true, force: true })
console.log(`${n}개 통과`)

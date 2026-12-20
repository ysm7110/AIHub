// 작업실 순수 로직 시험 (앱 없이): node scripts/workroom-core.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). 두 파일 모두 실행 시 import 가 없어요.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { askText, buildRoom, buildWorkroom, helperOf, helperTask, mergeConfig, outsideRows, pickAgents, progressOf, todoNow } from '../src/main/claudeCode/workroomCore.ts'
import { agoText, allCalm, doneText, fill, firstLine, foldOf, gridFit, groupMark, josa, lastAnswerLine, lineMax, listMark, listMarks, markAlert, markTodo, pickHead, progressView, restKind, roomOpen, roomResting, shownRooms, taskView, todoFilterOn, treeWide } from '../src/shared/workroomView.ts'

const defaults = JSON.parse(readFileSync(new URL('../config/workroom.default.json', import.meta.url), 'utf8'))
const cfg = mergeConfig(defaults, null)
const t = (key, vars) => fill(cfg.text[key] ?? '', vars)
const PLAIN = { Read: '파일 읽기', Edit: '파일 고치기', Bash: '명령 실행', Grep: '글자 찾기' }
const opts = (extra = {}) => ({ cfg, now: 1_000_000, plain: (x) => PLAIN[x] ?? '', ...extra })
const T0 = 900_000
const log = (id, kind, f = {}) => ({ id, at: id * 1000, kind, status: 'running', ...f })
const run = (f = {}) => ({ startedAt: T0, pending: [], log: [], todos: [], agents: [], ...f })
const room = (id, f = {}) => ({ id, name: `${id} 방`, engine: 'claude', updatedAt: 1, ...f })
const C = (f = {}) => ({ work: 0, wait: 0, error: 0, ready: 0, done: 0, ...f })
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

test('설정: 사용자 값은 적은 키만 바뀌고 범위를 벗어나면 잘라요', () => {
  assert.deepEqual(cfg.view, { wideAt: 560, colMinWidth: 340, maxCols: 3 })
  assert.equal(cfg.panel, undefined) // 옆 칸 폭 설정은 없어졌어요
  assert.equal(cfg.foldAt, 3)
  assert.equal(cfg.text['state.work'], '일하는 중')
  assert.equal(cfg.agentIcons['qa-packager'], 'search')
  assert.equal(cfg.agentIcons.explore, 'search') // 이름은 대소문자 구분 없이
  const c = mergeConfig(defaults, {
    view: { maxCols: 99, colMinWidth: 10 },
    panel: { wideAt: 700 }, // 예전 옆 칸 설정 파일의 wideAt 은 그대로 인정
    pollSeconds: 0,
    foldAt: 99,
    maxIdleRooms: 2,
    outside: { enabled: false },
    agentIcons: { 'my-agent': 'bot', 'qa-packager': '', bad: '<svg>' },
    text: { 'state.ready': '쉬는 중', bad: 5 }
  })
  assert.deepEqual(c.view, { wideAt: 700, colMinWidth: 260, maxCols: 6 })
  assert.equal(mergeConfig(defaults, { view: { wideAt: 800 }, panel: { wideAt: 700 } }).view.wideAt, 800)
  assert.equal(c.pollSeconds, 2)
  assert.equal(c.foldAt, 40)
  assert.equal(c.maxIdleRooms, 2)
  assert.equal(c.outside.enabled, false)
  assert.equal(c.agentIcons['my-agent'], 'bot')
  assert.equal(c.agentIcons['qa-packager'], undefined)
  assert.equal(c.agentIcons.bad, undefined)
  assert.equal(c.text['state.ready'], '쉬는 중')
  assert.equal(c.text['state.work'], '일하는 중')
  assert.equal(c.text.bad, undefined)
  // 깨진 사용자 파일
  assert.deepEqual(mergeConfig(defaults, 'x').view, cfg.view)
})

test('문구 채우기·조사', () => {
  assert.equal(fill('할 일 {done}/{total}개 완료', { done: 2, total: 5 }), '할 일 2/5개 완료')
  assert.equal(fill('{a} {b}', { a: 1 }), '1 {b}')
  assert.deepEqual(['총괄', '화면 담당', 'Claude', 'Codex 도우미', 'Plan', 'usage-tracker-dev', 'Agent 3'].map(josa), ['이', '이', '가', '가', '이', '가', '이'])
  assert.equal(t('by', { name: 'Claude', josa: josa('Claude') }), 'Claude가 맡김')
  assert.deepEqual(['Claude · 다른 프로그램(자동 실행)', 'Claude · 터미널', 'Codex (도우미)', 'Claude · VS Code', '바다(담당).', '바다(보조(담당))'].map(josa), ['이', '이', '가', '가', '가', '가'])
})

test('도우미 호출 알아보기', () => {
  assert.equal(helperOf('mcp__aihub-agents__ask_codex'), 'codex')
  assert.equal(helperOf('mcp', 'aihub-agents.ask_claude'), 'claude')
  assert.equal(helperOf('mcp', 'serena.find_symbol'), null)
  assert.equal(helperOf('mcp__serena__ask_codex'), null)
  assert.equal(helperOf('Read', 'aihub-agents.ask_claude'), null)
  // 방 도우미 (per-run server "aihub-room"): Claude · Codex · Antigravity 기록 모양
  assert.equal(helperOf('mcp__aihub-room__ask_antigravity'), 'antigravity')
  assert.equal(helperOf('mcp', 'aihub-room.ask_claude'), 'claude')
  assert.equal(helperOf('call_mcp_tool', 'aihub-room.ask_codex'), 'codex')
  assert.equal(helperOf('call_mcp_tool', 'aihubtmpecho.echo_ping'), null)
  assert.equal(helperOf('mcp__aihub-roomx__ask_codex'), null)
  assert.equal(helperTask('{ "prompt": "이 코드 \\"검토\\"해 줘\\n부탁", "x": 1 }'), '이 코드 "검토"해 줘 부탁')
  assert.equal(helperTask('그냥 글'), '')
})

test('쉬는 방: 안 부른 방은 대기 중, 대화가 있는 방은 완료, 진행 막대 없음', () => {
  const r = buildRoom(room('a'), opts())
  assert.equal(r.state, 'ready')
  assert.deepEqual(r.counts, C({ ready: 1 }))
  assert.equal(r.root.name, 'Claude')
  assert.equal(r.root.engine, 'claude')
  assert.equal(r.root.text, '아직 시킨 일이 없어요')
  assert.equal(r.root.progress, undefined)
  assert.equal(r.root.children.length, 0)
  assert.equal(roomResting(r), true)
  const d = buildRoom(room('a', { hasSession: true }), opts())
  assert.equal(d.state, 'done')
  assert.equal(d.root.text, '지난 대화가 있어요 · 쉬는 중')
  assert.equal(agoText(d.root, 1_000_000, t).text, '')
})

test('일하는 방: 가장 최근의 진행 중 단계를 쉬운 말로, 그 단계가 시작된 때부터 셈', () => {
  const r = buildRoom(
    room('a', { run: run({ log: [log(0, 'start', { status: 'ok' }), log(1, 'think', { status: 'ok' }), log(2, 'tool', { tool: 'Read', target: 'src\\renderer\\ChatView.tsx' })] }) }),
    opts()
  )
  assert.equal(r.root.state, 'work')
  assert.equal(r.root.text, '파일 읽기 중 · ChatView.tsx')
  assert.equal(r.root.startedAt, T0)
  assert.equal(r.root.since, T0 + 2000)
  assert.equal(roomResting(r), false)
  const b = buildRoom(room('a', { run: run({ log: [log(0, 'tool', { tool: 'Bash', target: '빌드 확인' })] }) }), opts())
  assert.equal(b.root.text, '명령 실행 중 · 빌드 확인')
  // Codex 항목 이름, 연결 도구, 모르는 도구, 아무 단계도 없을 때
  const one = (e) => buildRoom(room('a', { engine: 'codex', run: run({ log: e }) }), opts()).root
  assert.equal(one([log(0, 'tool', { tool: 'file_change', target: 'a.ts, b.ts' })]).text, '파일 고치기 중 · a.ts, b.ts')
  assert.equal(one([log(0, 'tool', { tool: 'mcp', target: 'serena.find_symbol' })]).text, '연결 도구(serena) 쓰는 중')
  assert.equal(one([log(0, 'tool', { tool: 'Mystery' })]).text, '일하는 중')
  assert.equal(one([]).text, '일하는 중')
  assert.equal(one([log(0, 'write')]).text, '답을 쓰는 중')
  assert.equal(one([]).name, 'Codex')
  // 단계 사이: 마지막으로 한 일부터 셈
  assert.equal(one([log(3, 'tool', { tool: 'Read', status: 'ok' })]).since, T0 + 3000)
})

test('진행 막대: 할 일 목록이 있을 때만, 답을 기다려도 비율 유지, 다 끝나면 "모두 완료 ✓"', () => {
  assert.equal(progressOf([]), undefined)
  const todos = ['done', 'done', 'active', 'pending', 'pending'].map((status, i) => ({ id: String(i), text: 'x', status }))
  assert.deepEqual(buildRoom(room('a', { run: run({ todos }) }), opts()).root.progress, { done: 2, total: 5, now: 'x' })
  assert.equal(buildRoom(room('a', { run: run() }), opts()).root.progress, undefined)
  const waiting = buildRoom(room('a', { run: run({ todos, pending: [{ requestId: 'p', summary: 'x' }] }) }), opts()).root
  assert.equal(waiting.state, 'wait')
  assert.deepEqual(progressView(waiting.progress, t), { all: false, pct: 40, text: '할 일 2/5 · 지금: x' })
  assert.deepEqual(progressView({ done: 5, total: 5 }, t), { all: true, pct: 100, text: '모두 완료 ✓' })
  // 끝난 실행도 목록이 있었으면 그대로
  const ended = buildRoom(room('a', { last: { run: run({ todos: todos.map((x) => ({ ...x, status: 'done' })) }), endedAt: 1 } }), opts()).root
  assert.equal(ended.state, 'done')
  assert.equal(progressView(ended.progress, t).all, true)
})

test('허락·질문·계획을 기다리면 "내 답을 기다림" + 내 답 필요 목록', () => {
  const r = room('a', {
    run: run({
      pending: [
        { requestId: 'p1', summary: 'styles.css', at: 4000 },
        { requestId: 'p2', kind: 'question', summary: '' }
      ],
      log: [log(0, 'permission', { tool: 'Edit' })]
    })
  })
  const b = buildRoom(r, opts())
  assert.equal(b.state, 'wait')
  assert.equal(b.root.text, '허락을 기다려요: styles.css (외 1개)')
  assert.equal(b.root.since, T0 + 4000)
  assert.equal(b.root.startedAt, undefined)
  const w = buildWorkroom([r], opts())
  assert.deepEqual(w.waits.map((m) => m.text), ['허락을 기다려요: styles.css', '질문에 답해 주기를 기다려요'])
  assert.equal(w.waits[0].roomName, 'a 방')
  assert.equal(w.waits[0].who, 'Claude')
  assert.equal(w.problems.length, 0)
  assert.equal(w.working, 0)
  assert.equal(pickHead(null, null, w.rooms, 'a'), null)
  const plan = buildRoom(room('a', { run: run({ pending: [{ requestId: 'p', kind: 'plan', summary: '' }] }) }), opts())
  assert.equal(plan.root.text, '세운 계획을 확인해 주기를 기다려요')
})

test('보조 Agent 가지: 맡긴 AI 아래에, 끝나면 완료, 실패하면 문제 생김(실행이 끝나면 완료로)', () => {
  const agents = [
    { id: 't1', name: '화면 고치기', type: 'customization-dev', status: 'running', startedAt: 2000, steps: 3, tool: 'Edit', target: 'styles.css' },
    { id: 't2', name: '코드 검토', status: 'running', startedAt: 3000, steps: 1, tool: 'mcp__aihub-agents__ask_codex', parentId: 't1' },
    { id: 't3', name: '점검', type: 'qa', status: 'error', startedAt: 1000, endedAt: 1500, steps: 2 },
    { id: 't4', name: '생각', status: 'running', startedAt: 4000, steps: 2, tool: 'Grep', target: 'x', idle: true },
    { id: 't5', name: '조사', type: 'Explore', status: 'ok', startedAt: 500, endedAt: 900, steps: 2 }
  ]
  const r = room('a', { run: run({ agents, log: [log(5, 'tool', { tool: 'Agent', target: '화면 고치기' })] }) })
  const b = buildRoom(r, opts())
  assert.equal(b.root.text, '보조 Agent 의 결과를 기다리는 중')
  assert.deepEqual(b.root.children.map((c) => c.id), ['t1', 't3', 't4', 't5'])
  const [t1, t3, t4, t5] = b.root.children
  assert.equal(t1.name, 'customization-dev')
  assert.equal(t1.icon, 'palette')
  assert.equal(t1.engine, 'claude')
  assert.equal(t1.task, '화면 고치기')
  assert.equal(t1.text, '파일 고치기 중 · styles.css')
  assert.equal(t1.startedAt, T0 + 2000)
  assert.equal(t1.children[0].id, 't2')
  assert.equal(t1.children[0].name, '보조 Agent')
  assert.equal(t1.children[0].icon, undefined)
  assert.equal(t1.children[0].text, 'Codex 도우미의 답을 기다리는 중')
  assert.equal(t1.children[0].children[0].name, 'Codex 도우미')
  assert.equal(t1.children[0].children[0].engine, 'codex')
  assert.equal(t1.children[0].children[0].state, 'work')
  assert.equal(t3.state, 'error')
  assert.equal(t3.text, '맡은 일을 끝내지 못했어요')
  assert.equal(t4.text, '생각하는 중 · 방금 한 일: 글자 찾기 · x') // 쉬는 동안에도 마지막 도구는 남아 있어요
  assert.equal(t5.state, 'done')
  assert.equal(t5.icon, 'search')
  assert.deepEqual(b.counts, C({ work: 5, error: 1, done: 1 }))
  assert.equal(b.state, 'error')
  const w = buildWorkroom([r], opts())
  assert.equal(w.working, 5)
  assert.deepEqual(w.problems.map((p) => [p.who, p.text]), [['qa', '맡은 일을 끝내지 못했어요']])
  // 실행이 끝난 뒤: 문제 목록에서 빠져요. 일을 마친 것만 완료, 멈췄거나 실패한 것은 대기 중
  const e = buildWorkroom([room('a', { last: { run: run({ agents }), endedAt: 1 } })], opts({ allIdle: true }))
  assert.deepEqual(e.rooms[0].counts, C({ done: 2, ready: 4 }))
  assert.equal(e.rooms[0].root.text, '맡은 일을 끝냈어요')
  assert.equal(e.rooms[0].root.children[0].text, '멈췄어요')
  assert.equal(e.rooms[0].root.children[0].children.length, 1)
  assert.equal(e.problems.length, 0)
  const stopped = buildRoom(room('a', { last: { run: run(), endedAt: 1, stopped: true } }), opts()).root
  assert.equal(stopped.text, '멈춰 달라고 해서 멈췄어요')
  assert.equal(stopped.state, 'ready')
  // 실패한 실행을 보러 간 뒤(fail 이 지워짐): "완료"가 아니라 대기 중 + 끝내지 못했다는 말
  const seen = buildRoom(room('a', { last: { run: run(), endedAt: 1, failed: true } }), opts()).root
  assert.equal(seen.state, 'ready')
  assert.equal(seen.text, '지난 일은 오류로 끝내지 못했어요')
  // 영어 이름의 기본 Agent 종류는 한국어로
  const gp = buildRoom(room('a', { run: run({ agents: [{ id: 'g', type: 'general-purpose', name: '조사', status: 'running', startedAt: 0 }] }) }), opts()).root.children[0]
  assert.equal(gp.name, '보조 Agent')
})

test('보조 Agent 가 많으면 일하는 것부터 정해진 수만, 나머지는 수만 세요', () => {
  const agents = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `일 ${i}`, status: i < 3 ? 'running' : 'ok', startedAt: i * 100, endedAt: i < 3 ? undefined : i * 100 + 50, steps: 1 }))
  const picked = pickAgents(agents, 5)
  assert.deepEqual(picked.map((a) => a.id), ['t0', 't1', 't2', 't10', 't11'])
  const b = buildRoom(room('a', { run: run({ agents, moreAgents: 2 }) }), opts())
  assert.equal(b.root.children.length, 8)
  assert.equal(b.moreAgents, 6)
  // 부모가 목록에서 빠진 가지는 방의 주 AI 아래로
  const orphan = buildRoom(room('a', { run: run({ agents: [{ id: 'c', name: 'x', status: 'running', startedAt: 1, steps: 0, parentId: 'gone' }] }) }), opts())
  assert.equal(orphan.root.children[0].id, 'c')
})

test('방의 주 AI 가 부른 도우미: 진행 중인 호출마다, 없으면 마지막 호출 하나', () => {
  const r = room('a', {
    run: run({
      log: [
        log(0, 'tool', { tool: 'mcp__aihub-agents__ask_codex', target: '{ "prompt": "첫 부탁" }', status: 'ok' }),
        log(1, 'tool', { tool: 'mcp__aihub-agents__ask_codex', target: '{ "prompt": "둘째 부탁" }', status: 'error' }),
        log(2, 'tool', { tool: 'mcp__aihub-agents__ask_antigravity', target: '{ "prompt": "그림 봐 줘" }' })
      ]
    })
  })
  const b = buildRoom(r, opts())
  assert.equal(b.root.text, 'Antigravity 도우미의 답을 기다리는 중')
  assert.deepEqual(b.root.children.map((c) => [c.name, c.engine, c.state, c.text, c.task]), [
    ['Codex 도우미', 'codex', 'error', '답을 못 받았어요', '둘째 부탁'],
    ['Antigravity 도우미', 'antigravity', 'work', '부탁받은 일을 하는 중', '그림 봐 줘']
  ])
  assert.equal(b.root.children[1].startedAt, T0 + 2000)
  // Codex 방이 Claude 를 부를 때
  const c = buildRoom(room('b', { engine: 'codex', run: run({ log: [log(0, 'tool', { tool: 'mcp', target: 'aihub-agents.ask_claude', status: 'ok' })] }) }), opts())
  assert.deepEqual([c.root.children[0].name, c.root.children[0].state, c.root.children[0].text, c.root.children[0].task], ['Claude 도우미', 'done', '답을 보냈어요', undefined])
})

test('문제 생김: 지난 실행 실패 / 앱이 꺼져 끊김, 실행 중이면 그쪽이 먼저', () => {
  const f = buildWorkroom([room('a', { fail: { at: 5, reason: '모델을 쓸 수 없어요\n둘째 줄' } })], opts())
  assert.equal(f.rooms[0].state, 'error')
  assert.equal(f.problems[0].text, '지난 일이 오류로 멈췄어요: 모델을 쓸 수 없어요 둘째 줄')
  assert.equal(f.problems[0].who, 'Claude')
  assert.equal(f.waits.length, 0)
  assert.equal(buildRoom(room('a', { fail: { at: 5, reason: '' } }), opts()).root.text, '지난 일이 오류로 멈췄어요 (눌러서 방에서 확인)')
  assert.equal(buildRoom(room('a', { interrupted: true }), opts()).root.text, '앱이 꺼지면서 하던 일이 끊겼어요')
  assert.equal(buildRoom(room('a', { interrupted: true, fail: { at: 1, reason: 'x' }, run: run() }), opts()).state, 'work')
})

test('전체: 일 있는 방 먼저(새로 시작한 순), 쉬는 방은 정해진 수 + 보는 방', () => {
  const rooms = [
    room('idle1', { updatedAt: 10 }),
    room('idle2', { updatedAt: 30 }),
    room('idle3', { updatedAt: 20, hasSession: true }),
    room('work1', { run: run({ startedAt: T0, log: [log(0, 'think')] }) }),
    room('work2', { engine: 'codex', run: run({ startedAt: T0 + 500, log: [log(0, 'tool', { tool: 'command', target: 'npm test' })] }) }),
    room('wait1', { run: run({ startedAt: T0 + 200, pending: [{ requestId: 'p', summary: 'rm' }] }) }),
    room('err1', { fail: { at: 1, reason: '' } })
  ]
  const small = mergeConfig(defaults, { maxIdleRooms: 2 })
  const w = buildWorkroom(rooms, opts({ cfg: small }))
  // 그림에는 모든 방이 들어 있고(목록 표시용), 작업실 화면이 숨길 쉬는 방은 idleHidden 으로 알려 줘요
  assert.deepEqual(w.rooms.map((r) => r.roomId), ['work2', 'wait1', 'work1', 'err1', 'idle2', 'idle3', 'idle1'])
  assert.deepEqual(w.idleHidden, ['idle1'])
  const shown = shownRooms(w, false, null)
  assert.deepEqual(shown.rooms.map((r) => r.roomId), ['work2', 'wait1', 'work1', 'err1', 'idle2', 'idle3'])
  assert.equal(shown.hiddenIdle, 1)
  assert.equal(w.working, 2)
  assert.equal(w.waits.length, 1)
  assert.equal(w.problems.length, 1)
  assert.equal(w.ui.text.title, '작업실')
  assert.equal(w.ui.foldAt, 3)
  const kept = shownRooms(w, false, 'idle1')
  assert.deepEqual(kept.rooms.map((r) => r.roomId).slice(-3), ['idle2', 'idle3', 'idle1'])
  assert.equal(kept.hiddenIdle, 0)
  const all = shownRooms(w, true, null)
  assert.deepEqual([all.rooms.length, all.hiddenIdle], [7, 0])
  // 방이 없을 때
  const none = buildWorkroom([], opts())
  assert.deepEqual([none.rooms.length, none.waits.length, none.problems.length, none.working], [0, 0, 0, 0])
})

test('머리 줄: 보는 방의 일 → 없으면 모든 방 중 가장 최근, 끝나거나 방을 바꿀 때만 다시 고름', () => {
  const agent = (id, startedAt, status = 'running') => ({ id, name: id, status, startedAt, steps: 1, tool: 'Read' })
  const make = (aAgents, bRun = true) =>
    buildWorkroom(
      [
        room('a', { run: run({ startedAt: T0, agents: aAgents, log: [log(0, 'think')] }) }),
        ...(bRun ? [room('b', { run: run({ startedAt: T0 + 9000, log: [log(0, 'write')] }) })] : [room('b')]),
        room('c')
      ],
      opts()
    ).rooms
  let rooms = make([agent('x', 1000), agent('y', 2000)])
  // 보는 방(a)에서 가장 최근에 시작한 일
  let h = pickHead(null, null, rooms, 'a')
  assert.equal(h.key, 'a/y')
  assert.equal(h.roomName, 'a 방')
  // 다른 일이 더 늦게 시작해도 표시 중인 일이 진행 중이면 그대로 (글자는 그 AI 의 지금 일을 따라감)
  rooms = make([agent('x', 1000), agent('y', 2000), agent('z', 3000)])
  assert.equal(pickHead(h.key, 'a', rooms, 'a').key, 'a/y')
  // 표시 중인 일이 끝나면 다시 고름
  rooms = make([agent('x', 1000), agent('y', 2000, 'ok'), agent('z', 3000)])
  h = pickHead(h.key, 'a', rooms, 'a')
  assert.equal(h.key, 'a/z')
  // 방 선택이 바뀌면 다시 고름: 일 없는 방(c)을 보면 모든 방 중 가장 최근(b)
  h = pickHead(h.key, 'a', rooms, 'c')
  assert.equal(h.key, 'b/b')
  assert.equal(h.engine, 'claude')
  // 그대로 두면 유지
  assert.equal(pickHead(h.key, 'c', rooms, 'c').key, 'b/b')
  // 보는 방(c 대신 a 를 보는 중)에 일이 있는데 머리가 다른 방 일이면 보는 방으로
  assert.equal(pickHead('b/b', 'a', rooms, 'a').key, 'a/z')
  // 보는 방에 일이 없으면 다른 방 일을 계속 보여 줌, 일하는 AI 가 없으면 없음
  rooms = make([], true)
  assert.equal(pickHead('b/b', 'c', rooms, 'c').key, 'b/b')
  const quiet = buildWorkroom([room('a'), room('b', { hasSession: true })], opts()).rooms
  assert.equal(pickHead('b/b', 'c', quiet, 'a'), null)
})

test('방 상자: 처음엔 일이 있는 방(일하는 중·내 답 필요·문제)만 펼침, 쉬는 방은 보는 방이어도 접힘, 직접 접거나 편 것은 유지', () => {
  const w = buildWorkroom(
    [room('see'), room('wait', { run: run({ pending: [{ requestId: 'p', summary: 'x' }] }) }), room('work', { run: run() }), room('err', { fail: { at: 1, reason: '' } }), room('rest')],
    opts()
  ).rooms
  const by = Object.fromEntries(w.map((r) => [r.roomId, r]))
  // 보는 방(see)도 쉬는 방이면 접힌 한 줄로 시작
  assert.equal(roomResting(by.see), true)
  assert.equal(roomOpen(by.see, undefined), false)
  // 승인·질문·오류가 남은 방과 일하는 방은 접지 않음
  assert.equal(roomOpen(by.wait, undefined), true)
  assert.equal(roomOpen(by.work, undefined), true)
  assert.equal(roomOpen(by.err, undefined), true)
  assert.equal(roomOpen(by.rest, undefined), false)
  assert.equal(roomOpen(by.wait, false), false)
  assert.equal(roomOpen(by.see, true), true)
  assert.equal(roomOpen(by.rest, true), true)
})

test('머리 한 줄 "모두 쉬고 있어요": 일하는 AI 도(앱 밖 포함) 확인할 일도 없을 때만', () => {
  const snap = (rooms) => buildWorkroom(rooms, opts())
  assert.equal(allCalm(snap([room('a'), room('b', { hasSession: true })]), 0), true)
  assert.equal(allCalm(snap([]), 0), true)
  // 앱 밖에서만 일하는 중: 그 문구를 그대로 보여야 하므로 한 줄로 줄이지 않음
  assert.equal(allCalm(snap([room('a')]), 1), false)
  assert.equal(allCalm(snap([room('a'), room('w', { run: run() })]), 0), false)
  assert.equal(allCalm(snap([room('a'), room('p', { run: run({ pending: [{ requestId: 'p', summary: 'x' }] }) })]), 0), false)
  assert.equal(allCalm(snap([room('a'), room('e', { fail: { at: 1, reason: '' } })]), 0), false)
  assert.equal(t('allCalm'), '모두 쉬고 있어요')
})

test('끝난 AI 접기: 맡긴 AI 가 3명 이상이고 하위까지 모두 완료일 때만', () => {
  const ok = (id, f = {}) => ({ id, name: id, status: 'ok', startedAt: 1, endedAt: 2, steps: 1, ...f })
  const tree = (agents, live = true) =>
    buildRoom(room('a', live ? { run: run({ agents }) } : { last: { run: run({ agents }), endedAt: 1 } }), opts()).root
  // 3명 모두 끝남 (하위 1명 포함 4명)
  assert.deepEqual(foldOf(tree([ok('1'), ok('2'), ok('3'), ok('4', { parentId: '1' })]), 3), { can: true, count: 4 })
  // 2명뿐
  assert.equal(foldOf(tree([ok('1'), ok('2')]), 3).can, false)
  // 한 명이 일하는 중 / 하위가 일하는 중 / 실패
  assert.equal(foldOf(tree([ok('1'), ok('2'), ok('3', { status: 'running', endedAt: undefined })]), 3).can, false)
  assert.equal(foldOf(tree([ok('1'), ok('2'), ok('3'), ok('4', { parentId: '1', status: 'running' })]), 3).can, false)
  assert.equal(foldOf(tree([ok('1'), ok('2'), ok('3', { status: 'error' })]), 3).can, false)
  // 실행이 끝난 뒤: 일을 마친 것만 접어요. 멈춘 것이 있으면 (대기 중으로) 보이게 둬요
  assert.deepEqual(foldOf(tree([ok('1'), ok('2'), ok('3')], false), 3), { can: true, count: 3 })
  assert.equal(foldOf(tree([ok('1'), ok('2'), ok('3', { status: 'running' })], false), 3).can, false)
  // 기준 수는 설정으로
  assert.equal(foldOf(tree([ok('1'), ok('2')]), 2).can, true)
})

test('경과 시간: 방금 / N분째 / N시간째, 오래 멈춤 기준에 걸리면 "N분째 소식 없음"', () => {
  const node = (f) => ({ id: 'n', kind: 'main', engine: 'claude', name: 'x', state: 'work', text: '', children: [], ...f })
  const now = 10_000_000
  assert.deepEqual(agoText(node({ since: now - 20_000 }), now, t), { text: '방금', quiet: false })
  assert.deepEqual(agoText(node({ since: now - 3 * 60_000 - 5 }), now, t), { text: '3분째', quiet: false })
  assert.deepEqual(agoText(node({ since: now - 125 * 60_000 }), now, t), { text: '2시간째', quiet: false })
  assert.deepEqual(agoText(node({ since: now - 60_000, quietSince: now - 8 * 60_000 }), now, t), { text: '8분째 소식 없음', quiet: true })
  assert.deepEqual(agoText(node({ state: 'wait', since: now - 2 * 60_000, quietSince: 1 }), now, t), { text: '2분째', quiet: false })
  assert.deepEqual(agoText(node({ state: 'error', since: now - 60_000 }), now, t), { text: '1분째', quiet: false })
  assert.equal(agoText(node({ state: 'done', since: 1 }), now, t).text, '')
  assert.equal(agoText(node({ state: 'ready' }), now, t).text, '')
  assert.equal(agoText(node({}), now, t).text, '')
  // main 이 넘긴 값이 그대로 가지에 실림
  const r = buildRoom(room('a', { run: run({ quietSince: 5, log: [log(0, 'think')] }) }), opts())
  assert.equal(r.root.quietSince, 5)
})

test('방 상자 격자: 폭에 맞춰 1~3열, 상자 수보다 많이 나누지 않고, 상자 안쪽 폭으로 가지 방향을 정해요', () => {
  const v = cfg.view // 상자 최소 340, 최대 3열
  assert.deepEqual(gridFit(0, 5, v), { cols: 1, inner: 0 }) // 아직 폭을 못 잼
  assert.equal(gridFit(339, 5, v).cols, 1)
  assert.equal(gridFit(687, 5, v).cols, 1)
  assert.equal(gridFit(688, 5, v).cols, 2) // 340 + 8 + 340
  assert.equal(gridFit(1044, 5, v).cols, 3) // 1280 화면 - 방 목록 220 - 여백
  assert.equal(gridFit(3000, 9, v).cols, 3)
  assert.equal(gridFit(1044, 2, v).cols, 2)
  assert.equal(gridFit(1044, 1, v).cols, 1)
  assert.equal(gridFit(1044, 0, v).cols, 1)
  assert.equal(gridFit(1044, 1, v).inner, 1022)
  assert.equal(gridFit(1044, 3, v).inner, 320)
  assert.equal(gridFit(1044, 9, { ...v, maxCols: 1 }).cols, 1)
})

test('앱 밖 실행: 진행 중·오래 소식 없음만, 앱의 방이 돌린 것은 빼요', () => {
  const folders = [
    { key: 'a', name: 'ProjA', state: 'running', hubRoom: false, folder: 'C:\\w\\ProjA', via: 'cli' },
    { key: 'b', name: 'ProjB', state: 'done', hubRoom: false },
    { key: 'c', name: 'ProjC', state: 'running', hubRoom: true },
    { key: 'd', name: 'ProjD', state: 'stalled', hubRoom: false, via: 'sdk-ts' }
  ]
  assert.deepEqual(
    outsideRows(folders, cfg).map(({ tree, ...o }) => o),
    [
      { key: 'a', name: 'ProjA', place: '터미널', folder: 'C:\\w\\ProjA', quiet: false, text: '일하는 중' },
      { key: 'd', name: 'ProjD', place: '다른 프로그램(자동 실행)', folder: '', quiet: true, text: '오래 소식이 없어요' }
    ]
  )
  const a = outsideRows(folders, cfg)[0].tree.root
  assert.equal(a.name, 'Claude · 터미널')
  assert.equal(a.text, 'ProjA 폴더 · 일하는 중')
  assert.equal(a.children.length, 0)
  assert.deepEqual(outsideRows(folders, mergeConfig(defaults, { outside: { enabled: false } })), [])
})

test('앱 밖 실행의 보조 Agent: 일하는 것은 늘, 끝난 것은 정해진 시간만 가지로. 주 AI 가 끝나도 Agent 가 일하면 남아요', () => {
  const now = 10_000_000
  const agents = [
    { id: 'x1', type: 'claude-code-dev', desc: 'Claude Code 탭 고치기', state: 'running', lastAt: now - 5_000 },
    { id: 'x2', type: 'Explore', desc: '코드 찾기', state: 'done', lastAt: now - 60_000 },
    { id: 'x3', type: 'general-purpose', desc: '옛날 일', state: 'done', lastAt: now - 3 * 3_600_000 }
  ]
  const rows = outsideRows([{ key: 'k', name: 'AIHub', state: 'done', hubRoom: false, via: 'sdk-ts', agents }], cfg, now)
  assert.equal(rows.length, 1)
  const root = rows[0].tree.root
  assert.equal(root.state, 'ready')
  assert.equal(root.text, 'AIHub 폴더 · 보조 Agent 가 일을 마치길 기다려요')
  assert.deepEqual(
    root.children.map((c) => [c.id, c.state, c.task]),
    [
      ['x1', 'work', 'Claude Code 탭 고치기'],
      ['x2', 'done', '코드 찾기']
    ]
  )
  assert.equal(root.children[1].name, '살펴보는 Agent')
  assert.equal(rows[0].tree.counts.work, 1)
  // everything ended: stays while an agent ended within outsideDoneAgentMinutes (30), shown as 완료
  const idle = agents.map((a) => ({ ...a, state: 'done' }))
  const ended = outsideRows([{ key: 'k', name: 'AIHub', state: 'done', hubRoom: false, agents: idle }], cfg, now)
  assert.equal(ended.length, 1)
  assert.equal(ended[0].tree.root.state, 'done')
  assert.equal(ended[0].tree.root.text, 'AIHub 폴더 · 일을 마쳤어요')
  assert.deepEqual(ended[0].tree.root.children.map((c) => c.id), ['x1', 'x2'])
  // ...and leaves after that
  assert.equal(outsideRows([{ key: 'k', name: 'AIHub', state: 'done', hubRoom: false, agents: idle }], cfg, now + 40 * 60_000).length, 0)
  // a quiet agent (maybe killed without its end mark) does not keep a finished run waiting
  const quiet = [{ id: 'q', type: '', desc: '', state: 'stalled', lastAt: now - 3 * 3_600_000 }]
  assert.equal(outsideRows([{ key: 'k', name: 'AIHub', state: 'done', hubRoom: false, agents: quiet }], cfg, now).length, 0)
  // a new session of the app's room in the same folder does not hide an earlier outside session's working agent
  const hub = outsideRows([{ key: 'k', name: 'AIHub', state: 'running', hubRoom: true, agents: [agents[0]] }], cfg, now)
  assert.equal(hub.length, 1)
  assert.equal(hub[0].tree.root.state, 'ready')
})


test('영어 요약 대신 쉬운 말: 허락 대기 문구, 보조 Agent 가 허락을 기다릴 때는 그 Agent 가 "내 답을 기다림"', () => {
  const o = { ...opts(), plain: (tool) => ({ Bash: '명령 실행', Write: '파일 쓰기' })[tool] ?? '' }
  const one = (p) => buildRoom(room('a', { run: run({ pending: [{ requestId: 'r', ...p }] }) }), o).root.text
  assert.equal(one({ tool: 'Bash', summary: 'Create hello.txt and read it back' }), '허락을 기다려요: 명령 실행')
  assert.equal(one({ tool: 'Write', summary: 'C:/work/hello.txt' }), '허락을 기다려요: 파일 쓰기 · hello.txt')
  assert.equal(one({ tool: 'Bash', summary: '파일 수 세기' }), '허락을 기다려요: 파일 수 세기')
  assert.equal(one({ tool: 'Mystery', summary: 'do something' }), '허락을 기다려요: do something')
  // 보조 Agent 의 명령이 허락을 기다림: 주 AI 는 일하는 중, 그 Agent 가 내 답을 기다림
  const agents = [
    { id: 't1', name: '파일 세기', type: 'general-purpose', status: 'running', startedAt: 1000, steps: 1, tool: 'Bash', target: 'Count all files recursively including hi…' },
    { id: 't2', name: '다른 일', status: 'running', startedAt: 1000, steps: 1, tool: 'Read', target: 'a.txt' }
  ]
  const r = room('a', { run: run({ agents, pending: [{ requestId: 'r', tool: 'Bash', summary: 'Count all files recursively including hidden', at: 3000 }] }) })
  const w = buildWorkroom([r], o)
  const root = w.rooms[0].root
  assert.equal(root.state, 'work')
  assert.equal(root.children[0].state, 'wait')
  assert.equal(root.children[0].text, '허락을 기다려요: 명령 실행')
  assert.equal(root.children[0].since, T0 + 3000)
  assert.equal(root.children[1].state, 'work')
  assert.equal(w.rooms[0].state, 'wait')
  assert.deepEqual(w.waits.map((x) => [x.who, x.text]), [['보조 Agent', '허락을 기다려요: 명령 실행']])
  assert.equal(w.working, 2)
})

test('앱을 다시 켠 뒤: 오류로 끝난 대화의 방은 "완료"가 아니라 대기 중', () => {
  const past = buildRoom(room('a', { hasSession: true, pastFailed: true }), opts()).root
  assert.equal(past.state, 'ready')
  assert.equal(past.text, '지난 일은 오류로 끝내지 못했어요')
})

test('넓은 가지: 방 상자가 기준보다 넓고 가지가 옆으로 다 들어갈 때만', () => {
  const kid = (id) => ({ id, name: id, status: 'running', startedAt: 1, steps: 1 })
  const tree = (n) => buildRoom(room('a', { run: run({ agents: Array.from({ length: n }, (_, i) => kid('k' + i)) }) }), opts()).root
  assert.equal(treeWide(tree(2), 612, 560, 3), true)
  assert.equal(treeWide(tree(3), 612, 560, 3), false)
  assert.equal(treeWide(tree(3), 900, 560, 3), true)
  assert.equal(treeWide(tree(1), 500, 560, 3), false)
})

test('쉬는 방은 기본으로 숨김: 일 있는 방 + 방금 끝난 방(안 본 것, 정해진 시간) + 보는 방만', () => {
  const now = T0 + 60 * 60_000
  const ended = (min, f = {}) => ({ last: { run: run(), endedAt: now - min * 60_000, ...f } })
  const rooms = [
    room('old', { updatedAt: 50, hasSession: true }),
    room('just', { updatedAt: 10, ...ended(2) }),
    room('seen', { updatedAt: 20, ...ended(2, { seen: true }) }),
    room('late', { updatedAt: 30, ...ended(11) }),
    room('work', { run: run({ log: [log(0, 'think')] }) })
  ]
  const o = opts({ now })
  assert.equal(o.cfg.maxIdleRooms, 0)
  const w = buildWorkroom(rooms, o)
  assert.equal(w.rooms.length, 5)
  assert.deepEqual(w.recentDone, ['just'])
  assert.deepEqual([...w.idleHidden].sort(), ['late', 'old', 'seen'])
  const shown = shownRooms(w, false, null)
  assert.deepEqual(shown.rooms.map((r) => r.roomId), ['work', 'just'])
  assert.equal(shown.hiddenIdle, 3)
  assert.deepEqual(shownRooms(w, false, 'old').rooms.map((r) => r.roomId), ['work', 'just', 'old'])
  assert.equal(shownRooms(w, true, null).rooms.length, 5)
})

test('방 목록 표시: 작업실과 같은 그림에서, 답 필요·문제만 글자, 방금 끝난 방만 완료 표시', () => {
  const now = T0 + 60 * 60_000
  const kid = (id, f = {}) => ({ id, name: id, status: 'running', startedAt: 1, steps: 1, ...f })
  const rooms = [
    room('work', { run: run({ log: [log(0, 'think')] }) }),
    room('wait', { run: run({ pending: [{ requestId: 'p', kind: 'question', summary: '비밀' }] }) }),
    // 보조 Agent 하나가 실패했어도 내 답을 기다리는 방은 "답 필요"
    room('both', { run: run({ pending: [{ requestId: 'q', summary: 'rm' }], agents: [kid('k', { status: 'error', endedAt: 5 })] }) }),
    room('err', { fail: { at: 1, reason: '' } }),
    room('cut', { interrupted: true }),
    room('just', { last: { run: run(), endedAt: now - 60_000 } }),
    room('old', { hasSession: true }),
    room('new')
  ]
  const w = buildWorkroom(rooms, opts({ now }))
  const m = listMarks(w)
  assert.equal(Object.keys(m).length, 8) // 작업실이 숨기는 쉬는 방도 표시는 있어요
  assert.deepEqual(m.work, { state: 'work', mark: 'work' })
  assert.deepEqual(m.wait, { state: 'wait', mark: 'wait' })
  assert.deepEqual(m.both, { state: 'wait', mark: 'wait' })
  assert.deepEqual(m.err, { state: 'error', mark: 'error' })
  assert.deepEqual(m.cut, { state: 'error', mark: 'error' })
  assert.deepEqual(m.just, { state: 'done', mark: 'done' })
  assert.deepEqual(m.old, { state: 'done', mark: null })
  assert.deepEqual(m.new, { state: 'ready', mark: null })
  assert.deepEqual(listMark(w.rooms.find((r) => r.roomId === 'old'), true), { state: 'done', mark: 'done' })
  // [할 일 있는 방만]: 답 필요·문제에 더해 방금 끝나 아직 안 본 방도 (예전에 끝난 방·새 방은 아님)
  const todo = Object.keys(m).filter((id) => markTodo(m[id])).sort()
  assert.deepEqual(todo, ['both', 'cut', 'err', 'just', 'wait'])
  // 칩의 숫자("내 답 필요 · 문제")는 그대로: 방금 끝난 방은 세지 않아요. 같은 그림에서 나와요
  const alert = Object.keys(m).filter((id) => markAlert(m[id])).sort()
  assert.deepEqual(alert, ['both', 'cut', 'err', 'wait'])
  assert.deepEqual([...new Set([...w.waits, ...w.problems].map((x) => x.roomId))].sort(), alert)
  // 방을 보고 나면(seen) 표시도, 거르기에서도 빠져요
  const seen = listMarks(buildWorkroom([room('just', { last: { run: run(), endedAt: now - 60_000, seen: true } })], opts({ now })))
  assert.deepEqual(seen.just, { state: 'done', mark: null })
  assert.equal(markTodo(seen.just), false)
  // 멈춘 방·오류로 끝난(이미 본) 방은 "끝남"이 아니에요
  const notDone = listMarks(
    buildWorkroom(
      [room('stop', { last: { run: run(), endedAt: now - 60_000, stopped: true } }), room('bad', { last: { run: run(), endedAt: now - 60_000, failed: true } })],
      opts({ now })
    )
  )
  assert.equal(markTodo(notDone.stop), false)
  assert.equal(markTodo(notDone.bad), false)
  assert.equal(w.waits.length, 2)
  assert.equal(w.problems.length, 3) // err, cut, both 의 실패한 보조 Agent
  // 질문 카드 내용은 방 밖으로 나가지 않아요
  assert.equal(JSON.stringify(w).includes('비밀'), false)
  assert.equal(markTodo(undefined), false)
  // 섹션 머리: 답 필요 > 문제 > 일하는 중, 방금 끝남은 접혀 있을 때만
  assert.equal(groupMark([m.work, m.err, m.wait], false), 'wait')
  assert.equal(groupMark([m.work, m.err, undefined], false), 'error')
  assert.equal(groupMark([m.work, m.just], false), 'work')
  assert.equal(groupMark([m.just, m.old], false), null)
  assert.equal(groupMark([m.just, m.old], true), 'done')
  assert.equal(groupMark([], true), null)
})

test('[할 일 있는 방만]: 해당 방이 없으면 저절로 꺼짐', () => {
  assert.equal(todoFilterOn(true, 2), true)
  assert.equal(todoFilterOn(true, 0), false)
  assert.equal(todoFilterOn(false, 2), false)
})

test('접힌 줄: 지난 일이 (이미 본) 오류로 끝난 방은 "모두 쉼"이 아니라 사실대로, 문제 수·저절로 펴기·머리 한 줄은 그대로', () => {
  const now = T0 + 60 * 60_000
  const w = buildWorkroom(
    [
      room('bad', { last: { run: run(), endedAt: now - 60_000, failed: true, seen: true } }),
      room('past', { hasSession: true, pastFailed: true }),
      room('ok', { last: { run: run(), endedAt: now - 60_000 } }),
      room('stop', { last: { run: run(), endedAt: now - 60_000, stopped: true } }),
      room('new')
    ],
    opts({ now })
  )
  const by = Object.fromEntries(w.rooms.map((r) => [r.roomId, r]))
  assert.equal(by.bad.root.text, '지난 일은 오류로 끝내지 못했어요')
  assert.deepEqual(['bad', 'past', 'ok', 'stop', 'new'].map((id) => restKind(by[id], cfg.text)), ['failed', 'failed', 'idle', 'idle', 'idle'])
  assert.equal(t('allIdleFailed'), '지난 일은 오류로 끝남')
  // 이미 본 오류는 조르지 않아요: 문제로 세지 않고, 쉬는 방이라 접힌 채 시작하고, 머리는 "모두 쉬고 있어요"
  assert.equal(w.problems.length, 0)
  assert.equal(roomResting(by.bad), true)
  assert.equal(roomOpen(by.bad, undefined), false)
  assert.equal(allCalm(w, 0), true)
  // 아직 안 본 오류는 문제 (쉬는 방이 아님)
  const fresh = buildWorkroom([room('e', { fail: { at: 1, reason: '' } })], opts({ now })).rooms[0]
  assert.equal(roomResting(fresh), false)
  // 문구가 비어 있으면 가려내지 않아요
  assert.equal(restKind(by.bad, {}), 'idle')
})

test('끝난 방 한 줄: 마지막 답의 첫 줄 (코드 블록·빈 줄·줄 긋기는 건너뛰고, 머리표는 떼고, 길면 말줄임)', () => {
  assert.equal(firstLine('수정을 마쳤습니다.\n\n- a.ts 고침'), '수정을 마쳤습니다.')
  assert.equal(firstLine('\n\n```ts\nconst a = 1\n```\n\n## 결과\n본문'), '결과 · 본문')
  assert.equal(firstLine('~~~\n```\n코드 안\n~~~\n- [x] **빌드** 통과 (`npm run build`)'), '빌드 통과 (npm run build)')
  assert.equal(firstLine('---\n> 1. [문서](https://example.com) 를 고쳤어요'), '문서 를 고쳤어요')
  assert.equal(firstLine('값은 2 * 3 이고 2*3 도 같아요'), '값은 2 * 3 이고 2*3 도 같아요')
  assert.equal(firstLine('A | B 중 *하나*를 골라요 <https://example.com>'), 'A | B 중 하나를 골라요 https://example.com')
  assert.equal(firstLine('| 이름 | 값 |'), '이름 값')
  assert.equal(firstLine('## 요약\n\n저장 기능을 고치고 시험을 돌렸습니다.\n다음 줄'), '요약 · 저장 기능을 고치고 시험을 돌렸습니다.')
  assert.equal(firstLine('1\n2\n3\n4'), '1 · 2 · 3')
  assert.equal(firstLine('끝'), '끝')
  assert.equal(firstLine('| 파일 | 줄 |\n|---|---|\n| a.ts | 3 |'), '파일 줄 · a.ts 3')
  assert.equal(firstLine('![그림](a.png)\n<b>굵게</b> my_file_name.ts 와 _기울임_'), '굵게 my_file_name.ts 와 기울임')
  // 닫히지 않은 코드 블록뿐 / 글자가 없음
  assert.equal(firstLine('```\ncode'), '')
  assert.equal(firstLine('\n  \n***\n'), '')
  assert.equal(firstLine(''), '')
  // 길면 자르고 말줄임 (글자 수 기준, 끝 공백 없이)
  assert.equal(firstLine('가나다라마바사아자차카타파하', 10), '가나다라마바사아자…')
  assert.equal(firstLine('가나다 라마바 사아자차', 8), '가나다 라마바…')
  assert.equal(firstLine('가나다라마', 5), '가나다라마')
  // 자를 길이는 설정 문구에서 (범위를 벗어나면 맞춤, 못 읽으면 기본)
  assert.equal(lineMax(cfg.text), 60)
  assert.equal(lineMax({ 'done.lineMax': '5' }), 10)
  assert.equal(lineMax({ 'done.lineMax': '999' }), 120)
  assert.equal(lineMax({ 'done.lineMax': 'x' }), 60)
  assert.equal(lineMax({}), 60)
})

test('끝난 방 한 줄: 내 마지막 말 뒤에 쓴 마지막 답만, 판정 글자("맡은 일을 끝냈어요") 뒤에 덧붙임', () => {
  const msg = (role, text = '') => ({ role, text })
  const chat = [msg('user', '고쳐 줘'), msg('assistant', '먼저 살펴볼게요.'), msg('tool'), msg('assistant', '## 끝\n고쳤어요.'), msg('log')]
  assert.equal(lastAnswerLine(chat), '끝 · 고쳤어요.')
  assert.equal(lastAnswerLine(chat), '끝 · 고쳤어요.') // 같은 목록은 기억해 둔 값
  assert.equal(lastAnswerLine(chat, 10), '끝 · 고쳤어요.')
  // 마지막 실행이 답을 쓰지 않았으면 예전 답을 끌어오지 않아요
  assert.equal(lastAnswerLine([msg('assistant', '예전 답'), msg('user', '다시'), msg('log')]), '')
  assert.equal(lastAnswerLine([]), '')
  // 카드 문구
  const done = buildRoom(room('a', { last: { run: run(), endedAt: 1 } }), opts()).root
  assert.equal(done.text, '맡은 일을 끝냈어요')
  assert.equal(doneText(done, '고쳤어요.', cfg.text), '맡은 일을 끝냈어요 · 「고쳤어요.」')
  assert.equal(doneText(done, '', cfg.text), '맡은 일을 끝냈어요') // 마지막 답이 없으면 지금 그대로
  // 끝냈다는 판정이 아닌 카드에는 붙이지 않아요: 멈춤, 오류, 지난 대화, 일하는 중, 보조 Agent
  for (const r of [
    room('s', { last: { run: run(), endedAt: 1, stopped: true } }),
    room('f', { last: { run: run(), endedAt: 1, failed: true } }),
    room('p', { hasSession: true }),
    room('w', { run: run() }),
    room('n')
  ]) {
    const root = buildRoom(r, opts()).root
    assert.equal(doneText(root, '고쳤어요.', cfg.text), root.text)
  }
  const agent = { kind: 'agent', state: 'done', text: t('agent.ok') }
  assert.equal(doneText(agent, '고쳤어요.', cfg.text), '맡은 일을 끝냈어요')
})

// ---------- 맡긴 일 · 지금 하는 일 (main 쪽: workroomCore.ts) ----------

test('맡긴 일(main): 실행을 시작한 말의 첫 줄, 끼워 넣은 말은 taskMore 로만, 끝난 카드에도 남고 목록에는 안 실려요', () => {
  const ask = { line: '로그인 화면 글자가 잘려요, 고쳐 주세요' }
  const live = buildRoom(room('a', { run: run({ ask, more: { line: '표로 바꿔 줘' }, log: [log(0, 'think')] }) }), opts()).root
  assert.equal(live.task, '로그인 화면 글자가 잘려요, 고쳐 주세요')
  assert.equal(live.taskMore, '표로 바꿔 줘')
  // 끼워 넣은 말이 없으면 taskMore 없음, 맡긴 일이 없으면(앱이 스스로 보낸 말 + 직전 요청 없음) 둘 다 없음
  assert.equal(buildRoom(room('a', { run: run({ ask }) }), opts()).root.taskMore, undefined)
  const none = buildRoom(room('a', { run: run({ more: { line: '표로' } }) }), opts()).root
  assert.deepEqual([none.task, none.taskMore], [undefined, undefined])
  assert.equal(buildRoom(room('a'), opts()).root.task, undefined)
  // 끝난 카드(완료·멈춤·오류)에도 남아요
  for (const f of [{}, { stopped: true }, { failed: true }]) {
    assert.equal(buildRoom(room('a', { last: { run: run({ ask }), endedAt: 1, ...f } }), opts()).root.task, ask.line)
  }
  assert.equal(buildRoom(room('a', { fail: { at: 1, reason: '' }, last: { run: run({ ask }), endedAt: 1, failed: true } }), opts()).root.task, ask.line)
  // 허락을 기다리는 동안에도 카드에는 있고, "내 답 필요"·"문제" 목록에는 싣지 않아요
  const secret = { line: '비밀 요청 XYZ' }
  const w = buildWorkroom(
    [
      room('w', { run: run({ ask: secret, more: secret, pending: [{ requestId: 'p', summary: 'rm' }] }) }),
      room('e', { fail: { at: 1, reason: '' }, last: { run: run({ ask: secret }), endedAt: 1, failed: true } })
    ],
    opts()
  )
  assert.equal(w.rooms.every((r) => r.root.task === secret.line), true)
  assert.deepEqual([w.waits.length, w.problems.length], [1, 1])
  assert.equal(JSON.stringify([w.waits, w.problems]).includes('XYZ'), false)
})

test('맡긴 일(main): 줄바꿈·제어 문자 제거, 100자, 글 없이 첨부만이면 "사진 2장 첨부"', () => {
  assert.equal(askText(cfg, { line: `첫째\r\n둘째\u0007${String.fromCharCode(0x202e)}셋째${String.fromCharCode(0x2028)}넷째${String.fromCharCode(0x200b)}` }), '첫째 둘째 셋째 넷째')
  const long = askText(cfg, { line: '가'.repeat(300) })
  assert.equal(long.length, 100)
  assert.equal(long.endsWith('…'), true)
  assert.equal(askText(cfg, { line: '', images: 2 }), '사진 2장 첨부')
  assert.equal(askText(cfg, { line: ' \n ', files: 1 }), '파일 1개 첨부')
  assert.equal(askText(cfg, { line: '', images: 1, files: 3 }), '사진 1장 · 파일 3개 첨부')
  assert.equal(askText(cfg, { line: '이 사진 봐 줘', images: 2 }), '이 사진 봐 줘') // 글이 있으면 글
  assert.equal(askText(cfg, { line: '' }), '')
  assert.equal(askText(cfg, { line: 5, images: 'x' }), '') // 잘못된 값
  assert.equal(askText(cfg, undefined), '')
  assert.equal(buildRoom(room('a', { run: run({ ask: { line: '', images: 2 } }) }), opts()).root.task, '사진 2장 첨부')
})

test('지금 하는 일(main): "일하는 중"·"생각하는 중"뿐이면 방금 끝난 마지막 도구를 붙여요', () => {
  const text = (e, o = opts()) => buildRoom(room('a', { run: run({ log: e }) }), o).root.text
  const edit = log(1, 'tool', { tool: 'Edit', target: 'src\\a.ts', status: 'ok' })
  // 단계 사이("일하는 중" 자리): 방금 한 일만
  assert.equal(text([edit]), '방금 한 일: 파일 고치기 · a.ts')
  // 생각하는 중: 뒤에 붙임
  assert.equal(text([log(0, 'tool', { tool: 'Bash', target: '시험 돌리기', status: 'ok' }), log(2, 'think')]), '생각하는 중 · 방금 한 일: 명령 실행 · 시험 돌리기')
  // 대상이 없는 도구, 연결 도구, 보조 Agent, 도우미
  assert.equal(text([log(1, 'tool', { tool: 'Grep', status: 'ok' })]), '방금 한 일: 글자 찾기')
  assert.equal(text([log(1, 'tool', { tool: 'mcp__serena__find_symbol', status: 'ok' })]), '방금 한 일: 연결 도구(serena) 쓰기')
  assert.equal(text([log(1, 'tool', { tool: 'Agent', target: '조사', status: 'ok' })]), '방금 한 일: 보조 Agent 의 결과 받기')
  assert.equal(text([log(1, 'tool', { tool: 'mcp__aihub-agents__ask_codex', status: 'ok' })]), '방금 한 일: Codex 도우미의 답 받기')
  // 지금 도구를 쓰는 중·답을 쓰는 중이면 그 글 그대로
  assert.equal(text([edit, log(2, 'tool', { tool: 'Read', target: 'b.ts' })]), '파일 읽기 중 · b.ts')
  assert.equal(text([edit, log(2, 'write')]), '답을 쓰는 중')
  // 모르는 도구를 쓰는 중("일하는 중")이면 방금 한 일로
  assert.equal(text([edit, log(2, 'tool', { tool: 'Mystery' })]), '방금 한 일: 파일 고치기 · a.ts')
  // 가장 최근 도구가 실패했거나, 쉬운 말이 없는 도구이거나, 도구를 쓴 적이 없으면 지금 그대로
  assert.equal(text([edit, log(2, 'tool', { tool: 'Bash', target: 'x', status: 'error' })]), '일하는 중')
  assert.equal(text([log(1, 'tool', { tool: 'Mystery', status: 'ok' })]), '일하는 중')
  assert.equal(text([log(0, 'think')]), '생각하는 중')
  assert.equal(text([log(0, 'start', { status: 'ok' })]), '일하는 중')
  // 문구 doing.last 를 비우면 붙이지 않아요
  const off = opts({ cfg: mergeConfig(defaults, { text: { 'doing.last': '' } }) })
  assert.equal(text([edit], off), '일하는 중')
  assert.equal(text([edit, log(2, 'think')], off), '생각하는 중')
  // 보조 Agent 도 같은 규칙: 생각하는 동안 마지막 도구, 도구를 쓴 적 없으면 그대로, 끝나면 붙이지 않음
  const agent = (f) => buildRoom(room('a', { run: run({ agents: [{ id: 'k', name: '일', status: 'running', startedAt: 0, steps: 1, ...f }] }) }), opts()).root.children[0].text
  assert.equal(agent({ idle: true, tool: 'Bash', target: '시험 돌리기' }), '생각하는 중 · 방금 한 일: 명령 실행 · 시험 돌리기')
  assert.equal(agent({ idle: true }), '생각하는 중')
  assert.equal(agent({ idle: true, tool: 'Mystery' }), '생각하는 중')
  assert.equal(agent({ tool: 'Bash', target: '시험 돌리기' }), '명령 실행 중 · 시험 돌리기')
  assert.equal(agent({ status: 'ok', endedAt: 5, idle: true, tool: 'Bash' }), '맡은 일을 끝냈어요')
})

test('할 일의 지금 항목(main): 실행 중에만, "~하는 중" 글 우선, 한 줄로', () => {
  const todos = [
    { id: '1', text: '조사', status: 'done' },
    { id: '2', text: '저장 버튼 고치기', activeText: '저장 버튼\n고치는 중\u0007', status: 'active' },
    { id: '3', text: '시험', status: 'pending' }
  ]
  assert.equal(todoNow(todos), '저장 버튼 고치는 중')
  assert.equal(todoNow([{ id: '2', text: '저장 버튼 고치기', status: 'active' }]), '저장 버튼 고치기')
  assert.equal(todoNow([{ id: '1', text: '조사', status: 'done' }]), '')
  assert.equal(todoNow([{ id: '1', text: '가'.repeat(300), status: 'active' }]).length, 100)
  assert.deepEqual(buildRoom(room('a', { run: run({ todos }) }), opts()).root.progress, { done: 1, total: 3, now: '저장 버튼 고치는 중' })
  // 지금 항목이 없으면 칸도 없음, 끝난 실행에는 싣지 않음
  assert.deepEqual(buildRoom(room('a', { run: run({ todos: todos.filter((x) => x.status !== 'active') }) }), opts()).root.progress, { done: 1, total: 2 })
  assert.deepEqual(buildRoom(room('a', { last: { run: run({ todos }), endedAt: 1 } }), opts()).root.progress, { done: 1, total: 3 })
})

test('앱 밖 실행(main): 자동 실행 보기가 실어 준 맡긴 일·지금 도구를 쓰고, 없으면 지금 그대로', () => {
  const now = 10_000_000
  const f = (x) => ({ key: 'k', name: 'ClaudeApp', state: 'running', hubRoom: false, via: 'cli', ...x })
  const [row] = outsideRows([f({ ask: '주간 보고서\n만들기\u0007', doing: '파일 고치기 중 · report.md' })], cfg, now)
  assert.equal(row.text, '파일 고치기 중 · report.md')
  assert.equal(row.tree.root.task, '주간 보고서 만들기')
  assert.equal(row.tree.root.text, 'ClaudeApp 폴더 · 파일 고치기 중 · report.md')
  // 값이 없거나 글이 아니면 지금 글, 맡긴 일 줄 없음
  const plain = outsideRows([f({})], cfg, now)[0]
  assert.deepEqual([plain.text, plain.tree.root.text, plain.tree.root.task], ['일하는 중', 'ClaudeApp 폴더 · 일하는 중', undefined])
  const bad = outsideRows([f({ ask: 5, doing: { a: 1 } })], cfg, now)[0]
  assert.deepEqual([bad.text, bad.tree.root.task], ['일하는 중', undefined])
  // 오래 소식이 없으면 그 말이 먼저(맡긴 일은 남음), 길면 자름
  const quiet = outsideRows([f({ state: 'stalled', ask: '보고서', doing: '파일 고치기 중' })], cfg, now)[0]
  assert.deepEqual([quiet.text, quiet.tree.root.task], ['오래 소식이 없어요', '보고서'])
  const long = outsideRows([f({ ask: '가'.repeat(500), doing: '나'.repeat(500) })], cfg, now)[0]
  assert.deepEqual([long.tree.root.task.length, long.text.length], [100, 120])
  // 주 AI 는 끝나고 보조 Agent 만 일하는 중: 맡긴 일은 남고 글은 "기다려요"
  const agents = [{ id: 'x', type: '', desc: '일', state: 'running', lastAt: now - 1000 }]
  const wait = outsideRows([f({ state: 'done', ask: '보고서', doing: '파일 고치기 중', agents })], cfg, now)[0]
  assert.deepEqual([wait.text, wait.tree.root.task], ['보조 Agent 가 일을 마치길 기다려요', '보고서'])
  // 그 폴더의 최신 실행이 앱의 방이면 그 방의 말을 앱 밖 카드에 쓰지 않아요
  const hub = outsideRows([f({ hubRoom: true, ask: '방에서 한 말', doing: '파일 고치기 중', agents })], cfg, now)[0]
  assert.deepEqual([hub.text, hub.tree.root.task], ['보조 Agent 가 일을 마치길 기다려요', undefined])
})

test('카드(화면): 할 일 줄에 지금 하는 항목, 맡긴 일 줄과 풍선의 "추가로 보낸 말"', () => {
  // 지금 항목이 있으면 "개 완료" 대신 "· 지금: …", 없으면 지금 그대로
  assert.deepEqual(progressView({ done: 2, total: 5, now: '저장 버튼 고치는 중' }, t), { all: false, pct: 40, text: '할 일 2/5 · 지금: 저장 버튼 고치는 중' })
  assert.equal(progressView({ done: 2, total: 5 }, t).text, '할 일 2/5개 완료')
  assert.equal(progressView({ done: 2, total: 5, now: '  \n ' }, t).text, '할 일 2/5개 완료')
  // 줄바꿈·제어 문자는 한 칸으로 (한 줄로 그리는 글)
  assert.equal(progressView({ done: 0, total: 3, now: '첫째\n둘째\u0007' }, t).text, '할 일 0/3 · 지금: 첫째 둘째')
  // 다 끝났으면 지금 항목이 와도 "모두 완료 ✓"
  assert.equal(progressView({ done: 5, total: 5, now: 'x' }, t).text, '모두 완료 ✓')
  // 사용자가 progressNow 문구를 비우면 예전 줄
  const noNow = (key, vars) => (key === 'progressNow' ? '' : t(key, vars))
  assert.equal(progressView({ done: 2, total: 5, now: '저장' }, noNow).text, '할 일 2/5개 완료')

  // 맡긴 일: 카드에는 한 줄, 추가로 보낸 말은 풍선에만
  assert.deepEqual(taskView({ task: '로그인 화면 글자가 잘려요' }, t), { line: '맡긴 일: 로그인 화면 글자가 잘려요', tip: '맡긴 일: 로그인 화면 글자가 잘려요' })
  assert.deepEqual(taskView({ task: '보고서 만들기', taskMore: '표로 바꿔 줘\n부탁' }, t), {
    line: '맡긴 일: 보고서 만들기',
    tip: '맡긴 일: 보고서 만들기\n추가로 보낸 말: 표로 바꿔 줘 부탁'
  })
  // 맡긴 일이 없으면 줄도 풍선도 없음 (추가로 보낸 말만으로는 안 그려요)
  assert.deepEqual(taskView({}, t), { line: '', tip: '' })
  assert.deepEqual(taskView({ task: ' ', taskMore: '표로' }, t), { line: '', tip: '' })
  // 사용자가 task 문구를 비우면 빈 줄을 그리지 않아요
  const noTask = (key, vars) => (key === 'task' ? '' : t(key, vars))
  assert.deepEqual(taskView({ task: '보고서', taskMore: '표로' }, noTask), { line: '', tip: '' })
})

console.log(`\n${n}개 시험 통과`)

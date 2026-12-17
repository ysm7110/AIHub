// Codex 하위 작업(collab_tool_call) → 작업실 보조 Agent 시험, 앱·AI 호출 없이: node scripts/codex-agents.test.mjs
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

// main 쪽 코드는 확장자 없이 import 하므로 .ts (폴더면 /index.ts) 를 붙여 줌
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('.') && !/\.\w+$/.test(id) && context.parentURL) {
      const base = new URL(id, context.parentURL)
      for (const s of ['.ts', '/index.ts']) if (existsSync(fileURLToPath(base) + s)) return next(id + s, context)
    }
    return next(id, context)
  }
})
const { newBoard, codexAgentCall, codexAgentActivity, boardSummary, finishBoard } = await import('../src/main/claudeCode/board.ts')
hooks.deregister()

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}
const call = (tool, receivers, states = {}, prompt = null) => ({
  id: 'i', type: 'collab_tool_call', tool, sender_thread_id: 'main', receiver_thread_ids: receivers, prompt,
  agents_states: Object.fromEntries(Object.entries(states).map(([k, s]) => [k, { status: s, message: '비밀 답' }])),
  status: 'completed'
})
const agents = (b) => boardSummary(b).agents.map((a) => [a.id, a.name, a.status])

test('spawn_agent 가 보조 Agent 를 만들고, 상태를 따라감', () => {
  const b = newBoard()
  assert.equal(codexAgentCall(b, 0, call('spawn_agent', [], {}, '검토해 줘')), false) // 아직 스레드 없음
  assert.ok(codexAgentCall(b, 10, call('spawn_agent', ['t1'], { t1: 'pending_init' }, '검토해 줘')))
  assert.deepEqual(agents(b), [['codex:t1', '검토해 줘', 'running']])
  assert.equal(codexAgentCall(b, 20, call('spawn_agent', ['t1'], { t1: 'running' }, '검토해 줘')), false) // 같은 것 두 번
  assert.ok(codexAgentCall(b, 30, call('wait', ['t1'], { t1: 'completed' })))
  assert.deepEqual(agents(b), [['codex:t1', '검토해 줘', 'ok']])
  assert.equal(boardSummary(b).agents[0].endedAt, 30)
})

test('끝난 Agent 에 추가 지시하면 다시 일함, 오류·중단 구분', () => {
  const b = newBoard()
  codexAgentCall(b, 0, call('spawn_agent', ['a', 'c'], { a: 'running', c: 'running' }, 'x'))
  codexAgentCall(b, 5, call('wait', ['a', 'c'], { a: 'completed', c: 'errored' }))
  assert.ok(codexAgentCall(b, 9, call('send_input', ['a'])))
  assert.deepEqual(agents(b), [['codex:a', 'x', 'running'], ['codex:c', 'x', 'error']])
  codexAgentCall(b, 12, call('interrupt_agent', ['a'], { a: 'interrupted' }))
  assert.equal(agents(b)[0][2], 'stopped')
})

test('모르는 스레드·이상한 값은 무시, 답 글은 저장하지 않음, 실행 끝나면 멈춤', () => {
  const b = newBoard()
  assert.equal(codexAgentCall(b, 0, call('wait', ['zz'], { zz: 'completed' })), false)
  assert.equal(codexAgentCall(b, 0, null), false)
  assert.equal(codexAgentCall(b, 0, { tool: 'spawn_agent', receiver_thread_ids: 'x' }), false)
  codexAgentCall(b, 0, call('spawn_agent', ['q'], { q: 'running' }, '이름'))
  assert.ok(!JSON.stringify(boardSummary(b)).includes('비밀 답'))
  finishBoard(b, 50)
  assert.equal(agents(b)[0][2], 'stopped')
})

test('실제 0.178.0 모양: 지시·상태 없음, 끝남 소식만', () => {
  const b = newBoard()
  const spawn = (t) => ({ id: 'i', type: 'collab_tool_call', tool: 'spawn_agent', sender_thread_id: 'm', receiver_thread_ids: [t], prompt: null, agents_states: {}, status: 'completed' })
  codexAgentCall(b, 1, spawn('t1'))
  codexAgentCall(b, 2, spawn('t2'))
  assert.equal(codexAgentCall(b, 3, { ...spawn('x'), tool: 'wait', receiver_thread_ids: [] }), false)
  assert.deepEqual(agents(b), [['codex:t1', '하위 작업 1', 'running'], ['codex:t2', '하위 작업 2', 'running']])
  assert.equal(codexAgentActivity(b, 4, 'interacted'), false)
  // 둘이 일하는 중 하나가 끝남: 누구인지 모르니 아무도 끝냄 처리하지 않음
  assert.equal(codexAgentActivity(b, 5, 'completed'), false)
  assert.deepEqual(agents(b).map((a) => a[2]), ['running', 'running'])
  // 둘 다 끝남(모두 완료) = 둘 다 완료
  assert.ok(codexAgentActivity(b, 6, 'completed'))
  assert.deepEqual(agents(b).map((a) => a[2]), ['ok', 'ok'])
})

test('완료·중단이 섞이면 누가 완료인지 모르니 둘 다 멈춤, 하나만 일하면 그 하나', () => {
  const b = newBoard()
  const spawn = (t) => ({ tool: 'spawn_agent', receiver_thread_ids: [t], prompt: null, agents_states: {}, status: 'completed' })
  codexAgentCall(b, 1, spawn('a'))
  codexAgentCall(b, 1, spawn('c'))
  codexAgentActivity(b, 2, 'interrupted')
  codexAgentActivity(b, 3, 'completed')
  assert.deepEqual(agents(b).map((a) => a[2]), ['stopped', 'stopped'])
  const one = newBoard()
  codexAgentCall(one, 1, spawn('z'))
  assert.ok(codexAgentActivity(one, 2, 'completed'))
  assert.equal(agents(one)[0][2], 'ok')
})

test('실행이 끝날 때 남은 끝남 수로 정리', () => {
  const b = newBoard()
  const spawn = (t) => ({ tool: 'spawn_agent', receiver_thread_ids: [t], prompt: null, agents_states: {}, status: 'completed' })
  codexAgentCall(b, 1, spawn('a'))
  codexAgentCall(b, 1, spawn('c'))
  codexAgentActivity(b, 2, 'completed')
  finishBoard(b, 9)
  assert.deepEqual(agents(b).map((a) => a[2]), ['stopped', 'stopped'])
})

test('실패한 호출은 Agent 를 만들거나 다시 열지 않음, 상태 목록에만 있는 Agent 도 갱신', () => {
  const b = newBoard()
  assert.equal(codexAgentCall(b, 0, { ...call('spawn_agent', ['f'], { f: 'running' }, 'x'), status: 'failed' }), false)
  assert.equal(agents(b).length, 0)
  codexAgentCall(b, 0, call('spawn_agent', ['a'], { a: 'running' }, 'x'))
  codexAgentCall(b, 1, call('wait', ['a'], { a: 'completed' }))
  assert.equal(codexAgentCall(b, 2, { ...call('send_input', ['a']), status: 'failed' }), false)
  assert.equal(agents(b)[0][2], 'ok')
  codexAgentCall(b, 3, call('send_input', ['a']))
  assert.ok(codexAgentCall(b, 4, call('wait', [], { a: 'errored' })))
  assert.equal(agents(b)[0][2], 'error')
  assert.equal(codexAgentCall(b, 5, call('spawn_agent', [], { n: 'running' }, 'y')), false) // 상태 목록만으로는 만들지 않음
})

console.log(`\n${n}개 통과`)

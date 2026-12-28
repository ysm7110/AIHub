// node scripts/claude-review-flow.test.mjs. Exercise the real cc:send handler, attachments and both
// runners. In-memory room state and simulated clients only. No Electron, network, keys or user DB.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import * as ipc from '../src/shared/ipc/cc.ts'

const require = createRequire(import.meta.url)
const noop = () => {}
const runs = new Map(), handlers = new Map(), calls = [], turns = [], messages = []
const room = { id: 'r', cwd: process.cwd(), engine: 'codex', permission: 'edit', effort: 'default', sessionId: null }
const rooms = {
  checkId: id => id, isTeamRoom: () => !!room.teamId, touchRoom: noop,
  getRoom: id => id === room.id ? room : null,
  getMessage: (id, n) => messages.find(m => m.roomId === id && m.id === n),
  setSessionId: (_, id) => { room.sessionId = id }
}
const core = {
  runs, newRun: (roomId, engine, permission) => ({
    roomId, engine, permission, abort: new AbortController(), log: [], toolEntries: new Map(), live: ''
  }),
  persist(roomId, role, text) {
    const m = { roomId, role, text, id: messages.length + 1 }
    messages.push(m)
    return m
  },
  endRun: run => runs.delete(run.roomId)
}
let response = { ok: true, text: '연결 확인 7319' }
const review = {
  reviewClaudeOnce: async (id, text) => {
    calls.push({ id, text, permission: runs.get(id).permission })
    return response
  }
}
class Codex {
  startThread(opts) { return this.resumeThread(null, opts) }
  resumeThread(thread, opts) {
    return { runStreamed(input) {
      turns.push({ thread, opts, input })
      return { events: [
        { type: 'thread.started', thread_id: 'thread-1' },
        { type: 'item.completed', item: { type: 'agent_message', id: 'answer', text: '정리한 내용' } },
        { type: 'turn.completed' }
      ] }
    } }
  }
}
const modules = {
  ipc, runCore: core, rooms, review, 'codex-sdk': { Codex },
  handle: { handle: (channel, fn) => handlers.set(channel, fn) },
  events: { hubEvents: { on: noop, emit: noop } },
  models: { supportedEffort: r => ({ effort: r.effort }) },
  exe: { codexExePath: () => 'test.exe', codexPathDirs: () => [] },
  winSandboxCore: { withLead: text => text },
  // 방 도우미: no helpers in these rooms (rules: scripts/codex-collab.test.mjs)
  roomHelpers: { prepareHelpers: async () => undefined, writeLive: noop, registerRoomHelpers: noop },
  // 외부 도구: off in these rooms (rules: scripts/ext-tools-gate.test.mjs)
  extTools: { planExt: async () => ({ off: [] }), extGuarded: () => false, extBlocked: () => false, extPlanDone: noop, bindExtRunner: noop }
}
// Stub unrelated registrations and UI notifications, never load the installed CLI packages.
function load(file) {
  const code = readFileSync(new URL('../src/main/' + file + '.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  const resolve = name => {
    if (['node:path', 'node:fs', 'node:crypto'].includes(name)) return require(name)
    const mod = modules[name] ?? modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (target, key) => target[key] ?? noop })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}
modules.attachments = load('claudeCode/attachments')
modules['../codex/runner'] = load('codex/runner')
modules.runner = load('claudeCode/runner')
modules.midrun = load('claudeCode/midrun')
load('claudeCode/index').registerClaudeCodeIpc()
const send = data => handlers.get('cc:send')({ roomId: 'r', text: '연결 확인 7319 한 줄만', claudeReviewOnce: true, ...data })
async function finish() {
  for (let n = 0; n < 20 && runs.size; n++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(runs.size, 0)
}
for (const patch of [{ engine: 'claude' }, { compareGroupId: 'compare' }, { teamId: 'team' }]) {
  const prev = { ...room }
  Object.assign(room, patch)
  assert.equal((await send()).ok, false)
  Object.assign(room, { teamId: null, compareGroupId: null }, prev)
}
for (const bad of [{ mode: 'queue' }, { reviewMessageId: 42 }, { claudeReviewOnce: 'yes' }, { text: '' }])
  assert.equal((await send(bad)).ok, false)
assert.equal(calls.length, 0)
const first = send()
assert.equal((await send()).ok, false)
assert.equal((await first).ok, true)
await finish()
assert.equal((await send()).ok, true)
await finish()
assert.deepEqual(turns.map(t => t.thread), [null, 'thread-1'])
assert.equal(messages.filter(m => m.role === 'system' && m.text.includes('연결 확인 7319')).length, 2)
assert.equal(calls.length, 2)
const chosen = core.persist('r', 'assistant', '선택한 기획')
const other = core.persist('other', 'assistant', '다른 방의 자료')
for (const id of [other.id, 1, -1, '3']) assert.equal((await send({ reviewMessageId: id })).ok, false)
assert.equal((await send({ reviewMessageId: chosen.id })).ok, true)
await finish()
assert.match(calls.at(-1).text, /선택한 기획/)
assert.doesNotMatch(calls.at(-1).text, /다른 방|정리한 내용/)
const dir = mkdtempSync(join(tmpdir(), 'aihub-doc-test-'))
try {
  const file = join(dir, '계획.md')
  writeFileSync(file, '기존 문서 본문')
  const stage = async id => (await modules.attachments.attachPaths(id, [], [file])).added[0].id
  assert.equal((await send({ attachments: [await stage('other')] })).ok, false)
  const attachments = [await stage('r')]
  assert.equal((await send({ attachments, reviewMessageId: chosen.id })).ok, false)
  response = { ok: true, text: '문서 요약' }
  assert.equal((await send({ attachments, text: '요약해 주세요' })).ok, true)
  await finish()
  assert.match(calls.at(-1).text, /기존 문서 본문/)
  assert.ok(!calls.at(-1).text.includes(dir))
  assert.equal(turns.at(-1).input.split('기존 문서 본문').length, 2)
  assert.match(turns.at(-1).input, /문서 요약/)
  assert.equal((await send({ attachments })).ok, false)
  for (const data of ['a'.repeat(60001), Buffer.from([0xff, 0xfe])]) {
    writeFileSync(file, data)
    assert.equal((await send({ attachments: [await stage('r')] })).ok, false)
  }
} finally {
  rmSync(dir, { recursive: true })
}
response = { ok: false, reason: '한도 초과' }
await send()
await finish()
assert.match(messages.at(-1).text, /한도 초과/)
assert.equal(calls.length, 5)
assert.equal(turns.length, 4)
assert.ok(calls.every(c => c.permission === 'read'))
assert.ok(turns.every(t => t.opts.sandboxMode === 'read-only' && t.opts.approvalPolicy === 'never'))
assert.equal(room.permission, 'edit')
await send({ claudeReviewOnce: undefined, text: '일반 대화' })
await finish()
assert.equal(turns.at(-1).opts.sandboxMode, 'workspace-write')
assert.equal(turns.at(-1).opts.approvalPolicy, 'never')
assert.equal(calls.length, 5)
console.log('OK: new and resumed Codex rooms, one review, text isolation, errors, normal permissions')

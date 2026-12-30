// 방 도우미(Claude·Codex 방이 스스로 다른 AI 를 부름) 시험, 앱·AI 호출 없이: node scripts/codex-collab.test.mjs (Node 22.18+)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// main 쪽 코드는 확장자 없이 import 하므로 .ts(폴더면 /index.ts)를 붙여 줌
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('.') && !/\.[a-z]+$/i.test(id)) {
      try {
        return next(id + '.ts', context)
      } catch {
        return next(id + '/index.ts', context)
      }
    }
    return next(id, context)
  }
})
const core = await import('../src/main/codex/collabCore.ts')
const rulesMod = await import('../src/main/claudeCode/rules.ts')
const tplCore = await import('../src/main/claudeCode/templatesCore.ts')
const moveCore = await import('../src/main/claudeCode/helperMoveCore.ts')
const agyFlags = await import('../src/main/antigravity/flagsCore.ts')
const agyReg = await import('../src/main/antigravity/roomServerCore.ts')
const mcpCore = await import('../src/main/claudeCode/mcpCore.ts')
hooks.deregister()
const helper = createRequire(import.meta.url)('../resources/aihub-agents-mcp.cjs')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(root, 'resources', 'aihub-agents-mcp.cjs')

let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log(`ok - ${name}`)
}

const tmp = mkdtempSync(join(tmpdir(), 'aihub-collab-test-'))
const roomDir = join(tmp, 'room')
const subDir = join(roomDir, 'src')
const otherDir = join(tmp, 'other')
const sibling = join(tmp, 'room2') // 이름이 방 폴더로 시작하지만 다른 폴더
const dataDir = join(tmp, 'data')
for (const d of [subDir, otherDir, sibling, dataDir]) mkdirSync(d, { recursive: true })

const paths = { exe: process.execPath, script: SCRIPT, data: dataDir }
const ROOM = 'room-1'
const RUN = 'run-1'
const make = (mode = 'review', cwd = roomDir, max = 3, sec = 660, helpers = ['claude']) =>
  core.collabConfig(paths, mode, cwd, max, sec, helpers, ROOM, RUN)
const clone = (o) => JSON.parse(JSON.stringify(o))
const server = (c) => c.mcp_servers['aihub-room']

try {
  // ---------- 같은 폴더에서 일하는 다른 방 ----------

  await test('같은 폴더를 고칠 수 있는 다른 방 찾기', () => {
    const r = (roomId, cwd, permission = 'edit') => ({ roomId, name: roomId, cwd, permission })
    const hit = (...list) => core.writerInFolder('me', roomDir, list)?.roomId ?? null
    assert.equal(hit(), null)
    assert.equal(hit(r('me', roomDir)), null) // 자기 방
    assert.equal(hit(r('a', roomDir)), 'a')
    assert.equal(hit(r('a', roomDir, 'ask')), 'a') // 승인하면 고칠 수 있음
    assert.equal(hit(r('a', roomDir, 'read')), null)
    assert.equal(hit(r('a', subDir)), 'a') // 하위 폴더
    assert.equal(hit(r('a', tmp)), 'a') // 상위 폴더
    assert.equal(hit(r('a', sibling), r('b', otherDir)), null) // 이름만 비슷한 폴더
    assert.equal(hit(r('a', join(roomDir, '..x'))), 'a') // 점으로 시작하는 하위 폴더
    assert.equal(hit(r('a', otherDir), r('b', roomDir)), 'b')
    if (process.platform === 'win32') {
      assert.equal(hit(r('a', roomDir.toUpperCase())), 'a')
      assert.equal(core.foldersOverlap('C:\\work', 'D:\\work'), false)
    }
    assert.match(core.collabBusyLine('방1'), /'방1'.*의견만/)
  })

  // ---------- 방 설정 값 ----------

  await test('도우미 목록·맡기는 정도·옛 설정 옮기기', () => {
    assert.deepEqual(core.cleanHelpers('claude', 'antigravity,codex'), ['codex', 'antigravity'])
    assert.deepEqual(core.cleanHelpers('claude', ['codex', 'claude', 'x', 'codex']), ['codex']) // 자기 자신·모르는 이름 뺌
    assert.deepEqual(core.cleanHelpers('codex', 'claude'), ['claude'])
    assert.deepEqual(core.cleanHelpers('antigravity', 'codex,claude,antigravity'), ['claude', 'codex']) // 자기 자신은 없음
    for (const v of [null, undefined, '', 42, {}]) assert.deepEqual(core.cleanHelpers('claude', v), [])
    assert.equal(core.helpersText(['antigravity', 'codex']), 'codex,antigravity')
    assert.equal(core.roomDelegate('edit', 'edit', ['codex']), 'edit')
    assert.equal(core.roomDelegate('ask', 'edit', ['codex']), undefined) // 수정 허용 방만
    assert.equal(core.roomDelegate('read', 'edit', ['codex']), undefined)
    assert.equal(core.roomDelegate('edit', 'edit', ['antigravity']), undefined) // Antigravity 는 늘 읽기만
    assert.equal(core.roomDelegate('edit', 'advice', ['codex']), undefined)
    // 옛 값: 권한이 넓어지는 방향 없음 (Claude 의 on 은 잔여량 안내만)
    assert.deepEqual(core.fromLegacyCollab('codex', 'review'), { helpers: ['claude'], delegate: 'advice' })
    assert.deepEqual(core.fromLegacyCollab('codex', 'dev'), { helpers: ['claude'], delegate: 'edit' })
    assert.deepEqual(core.fromLegacyCollab('codex', 'off'), { helpers: [], delegate: 'advice' })
    assert.deepEqual(core.fromLegacyCollab('claude', 'on'), { helpers: [], delegate: 'advice', quotaNote: true })
    assert.deepEqual(core.fromLegacyCollab('claude', 'off'), { helpers: [], delegate: 'advice', quotaNote: false })
    for (const [e, v] of [['claude', 'dev'], ['codex', 'on'], ['antigravity', 'review'], ['codex', 'DEV']]) assert.equal(core.fromLegacyCollab(e, v), null)
    assert.equal(core.legacyCollab('codex', ['claude'], 'edit', false), 'dev')
    assert.equal(core.legacyCollab('codex', ['claude', 'antigravity'], undefined, false), 'review')
    assert.equal(core.legacyCollab('codex', ['antigravity'], undefined, false), undefined)
    assert.equal(core.legacyCollab('claude', ['codex'], 'edit', true), 'on')
    assert.equal(core.legacyCollab('claude', ['codex'], 'edit', false), undefined)
    assert.equal(core.clampCollabMax(1), 1)
    assert.equal(core.clampCollabMax(10), 10)
    for (const v of [0, 11, 2.5, '3', null, undefined]) assert.equal(core.clampCollabMax(v), 8)
  })

  // ---------- 대상 판정 ----------

  await test('도우미를 붙이는 실행', () => {
    const base = {
      engine: 'codex', helpers: ['claude'], delegate: undefined, permission: 'read', human: true, scheduled: false,
      claudeReviewOnce: false, compacting: false, teamRoom: false, compareRoom: false, agyOn: true
    }
    const of = (patch) => core.collabPlanFor({ ...base, ...patch })
    assert.deepEqual(of({}), { mode: 'review', helpers: ['claude'] })
    assert.deepEqual(of({ permission: 'edit' }), { mode: 'review', helpers: ['claude'] })
    assert.deepEqual(of({ delegate: 'edit', permission: 'edit' }), { mode: 'dev', helpers: ['claude'] })
    assert.equal(of({ delegate: 'edit', permission: 'read' }).mode, 'review') // 읽기 방은 의견만
    assert.equal(of({ delegate: 'edit', permission: 'ask' }).mode, 'review')
    assert.equal(of({ delegate: 'edit', permission: 'edit', helpers: ['antigravity'] }).mode, 'review') // Antigravity 는 읽기만
    assert.deepEqual(of({ helpers: ['claude', 'antigravity'] }).helpers, ['claude', 'antigravity'])
    assert.deepEqual(of({ helpers: ['claude', 'antigravity'], agyOn: false }).helpers, ['claude']) // 설정에서 꺼짐
    assert.equal(of({ helpers: ['antigravity'], agyOn: false }), null)
    assert.equal(of({ helpers: ['codex'] }), null) // 자기 자신
    assert.equal(of({ helpers: [] }), null)
    assert.equal(of({ helpers: undefined }), null)
    assert.equal(of({ scheduled: true }), null) // 예약
    assert.equal(of({ human: false }), null) // 비교 보내기 · 회의 참가자
    assert.equal(of({ claudeReviewOnce: true }), null)
    assert.equal(of({ compacting: true }), null)
    assert.equal(of({ teamRoom: true }), null)
    assert.equal(of({ compareRoom: true }), null)
    assert.equal(of({ keepAlive: true }), null)
    assert.equal(of({ appMade: true }), null) // [반영해 줘] 처럼 앱이 쓴 요청
    assert.deepEqual(of({ engine: 'claude', helpers: ['codex', 'antigravity'] }), { mode: 'review', helpers: ['codex', 'antigravity'] })
    assert.equal(of({ engine: 'claude', helpers: ['claude'] }), null)
    // Antigravity 방: Claude·Codex (자기 자신 없음), 같은 규칙
    assert.deepEqual(of({ engine: 'antigravity', helpers: ['claude'] }), { mode: 'review', helpers: ['claude'] })
    assert.deepEqual(of({ engine: 'antigravity', helpers: ['codex', 'claude', 'antigravity'], delegate: 'edit', permission: 'edit' }), { mode: 'dev', helpers: ['claude', 'codex'] })
    assert.equal(of({ engine: 'antigravity', helpers: ['antigravity'] }), null)
    assert.equal(of({ engine: 'antigravity', helpers: ['codex'], delegate: 'edit', permission: 'read' }).mode, 'review')
    for (const p of [{ scheduled: true }, { human: false }, { teamRoom: true }, { compareRoom: true }, { appMade: true }])
      assert.equal(of({ engine: 'antigravity', helpers: ['codex'], ...p }), null, JSON.stringify(p))
  })

  // ---------- Codex 설정 객체 ----------

  await test('Codex 도우미 설정 객체의 모양', () => {
    assert.deepEqual(make('dev', roomDir, 5, 660), {
      mcp_servers: {
        'aihub-room': {
          command: process.execPath,
          args: [SCRIPT, '--for', 'codex', '--data', dataDir],
          enabled: true,
          tool_timeout_sec: 660,
          env: {
            ELECTRON_RUN_AS_NODE: '1', AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '5',
            AIHUB_COLLAB_HELPERS: 'claude', AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN
          },
          tools: { ask_claude: { approval_mode: 'approve' } }
        }
      }
    })
    const both = make('review', roomDir, 3, 660, ['antigravity', 'claude', 'codex'])
    assert.deepEqual(Object.keys(server(both).tools), ['ask_claude', 'ask_antigravity']) // codex(자기 자신)는 빠짐
    assert.equal(server(both).env.AIHUB_COLLAB_HELPERS, 'claude,antigravity')
    assert.equal(core.isCollabConfig(make()), true)
    assert.equal(core.isCollabConfig(make('dev')), true)
    assert.equal(core.isCollabConfig(both), true)
    assert.equal(core.isCollabConfig(make('review', roomDir, 3, 660, ['antigravity'])), true)
    assert.equal(core.isCollabConfig(make('dev', roomDir, 3, 660, ['antigravity'])), false) // dev 인데 고칠 수 있는 도우미 없음
    assert.equal(core.isCollabConfig(core.USER_SERVER_OFF), true)
    assert.equal(core.isCollabConfig({ mcp_servers: { 'aihub-room': { enabled: false } } }), true) // 사용자의 같은 이름 서버 끄기
    assert.equal(core.isCollabConfig({ mcp_servers: { 'aihub-room': { enabled: false, command: 'x' } } }), false)
    assert.equal(core.isCollabConfig({ mcp_servers: { 'aihub-room': { enabled: true } } }), false)
    // 한도는 1~10 으로, 기다리는 시간은 2분~61분으로 맞춰짐
    assert.equal(server(make('review', roomDir, 99)).env.AIHUB_COLLAB_MAX, '8')
    assert.equal(server(make('review', roomDir, 0)).env.AIHUB_COLLAB_MAX, '8')
    assert.equal(server(make('review', roomDir, 10)).env.AIHUB_COLLAB_MAX, '10')
    assert.equal(server(make('review', roomDir, 3, 5)).tool_timeout_sec, 120)
    assert.equal(server(make('review', roomDir, 3, 999999)).tool_timeout_sec, 3660)
  })

  await test('한 글자라도 다른 키·값은 거부', () => {
    const bad = (change, base = make()) => {
      const c = clone(base)
      change(c, server(c))
      assert.equal(core.isCollabConfig(c), false, change.toString())
    }
    bad((c) => { c.approval_policy = 'never' })
    bad((c) => { c.mcp_servers.other = { command: 'x' } })
    bad((c) => { c.mcp_servers['aihub_room'] = c.mcp_servers['aihub-room']; delete c.mcp_servers['aihub-room'] })
    bad((c) => { c.mcp_servers['aihub-agents'] = c.mcp_servers['aihub-room']; delete c.mcp_servers['aihub-room'] }) // 사용자 이름으로는 안 됨
    bad((c) => { c.mcp_servers['aihub-agents'] = { enabled: true } })
    bad((c) => { c.mcp_servers['aihub-agents'] = { enabled: false, tools: { ask_codex: { approval_mode: 'approve' } } } })
    bad((_, s) => { s.default_tools_approval_mode = 'approve' })
    bad((_, s) => { s.tools.ask_claude.approval_mode = 'auto' })
    bad((_, s) => { s.tools.ask_claude.approval_mod = 'approve'; delete s.tools.ask_claude.approval_mode })
    bad((_, s) => { s.tools.ask_claude.extra = 1 })
    bad((_, s) => { s.tools.ask_antigravity = { approval_mode: 'approve' } }) // 고르지 않은 도구
    bad((_, s) => { s.tools = { ask_codex: { approval_mode: 'approve' } } })
    bad((_, s) => { s.tools = { 'ask_claude ': { approval_mode: 'approve' } } })
    bad((_, s) => { s.command = 'node' }) // 절대 경로가 아님
    bad((_, s) => { s.command = 42 })
    bad((_, s) => { s.args[0] = join(tmp, 'evil.cjs') })
    bad((_, s) => { s.args[2] = 'claude' })
    bad((_, s) => { s.args.push('--extra') })
    bad((_, s) => { s.args = `${SCRIPT} --for codex` })
    bad((_, s) => { s.args[4] = 'relative-data' })
    bad((_, s) => { s.enabled = false })
    bad((_, s) => { s.tool_timeout_sec = '660' })
    bad((_, s) => { s.tool_timeout_sec = 100000 })
    bad((_, s) => { s.env.AIHUB_COLLAB_MODE = 'full' })
    bad((_, s) => { s.env.AIHUB_COLLAB_MODE = 'Dev' })
    bad((_, s) => { s.env.AIHUB_COLLAB_CWD = 'room' })
    bad((_, s) => { s.env.AIHUB_COLLAB_MAX = '11' })
    bad((_, s) => { s.env.AIHUB_COLLAB_MAX = 3 })
    bad((_, s) => { s.env.AIHUB_COLLAB_HELPERS = 'codex' }) // Codex 쪽에서 자기 자신
    bad((_, s) => { s.env.AIHUB_COLLAB_HELPERS = 'antigravity,claude' }) // 순서까지 정해진 모양만
    bad((_, s) => { s.env.AIHUB_COLLAB_HELPERS = 'claude,claude' })
    bad((_, s) => { s.env.AIHUB_COLLAB_HELPERS = '' })
    bad((_, s) => { s.env.AIHUB_COLLAB_ROOM = '../x' })
    bad((_, s) => { delete s.env.AIHUB_COLLAB_ROOM })
    bad((_, s) => { delete s.env.AIHUB_COLLAB_RUN })
    bad((_, s) => { s.env.AIHUB_COLLAB_RUN = 'a b' })
    bad((_, s) => { s.env.ELECTRON_RUN_AS_NODE = '0' })
    bad((_, s) => { s.env.ANTHROPIC_API_KEY = 'x' })
    bad((_, s) => { delete s.env.AIHUB_COLLAB_MAX })
    bad((_, s) => { s.startup_timeout_sec = 5 })
    for (const v of [null, undefined, [], 'x', {}, { mcp_servers: [] }, { mcp_servers: {} }, [make()]]) assert.equal(core.isCollabConfig(v), false)
  })

  await test('실행에 넘길 수 있는 config: 없음 / Windows 값 / 도우미 / 사용자 서버 끄기 / 함께', () => {
    const win = { windows: { sandbox: 'unelevated' } }
    const ok = (c, sandbox = 'read-only', cwd = roomDir) => assert.equal(core.codexConfigProblem(c, sandbox, cwd), null)
    const no = (c, sandbox = 'read-only', cwd = roomDir) => assert.ok(core.codexConfigProblem(c, sandbox, cwd))
    assert.equal(core.mergeCodexConfig(undefined, undefined), undefined)
    assert.deepEqual(core.mergeCodexConfig(win, undefined), win)
    const seen = (agents, room, ok = true) => ({ ok, agents, room })
    assert.deepEqual(core.mergeCodexConfig(undefined, undefined, seen(true, false)), core.USER_SERVER_OFF)
    assert.deepEqual(core.mergeCodexConfig(undefined, undefined, seen(false, false)), undefined)
    assert.deepEqual(core.mergeCodexConfig(undefined, undefined, seen(true, true, false)), undefined) // 확실하지 않으면 끄지도 않음
    // 도우미가 없는 방에서도 사용자의 aihub-room / aihub-agents 는 끔
    assert.deepEqual(core.mergeCodexConfig(undefined, undefined, seen(true, true)), {
      mcp_servers: { 'aihub-agents': { enabled: false }, 'aihub-room': { enabled: false } }
    })
    const all = core.mergeCodexConfig(win, make(), seen(true, false))
    assert.deepEqual(Object.keys(all.mcp_servers).sort(), ['aihub-agents', 'aihub-room'])
    ok(core.mergeCodexConfig(undefined, undefined, seen(true, true)))
    ok(undefined)
    ok(win)
    ok(make())
    ok(all)
    ok(core.mergeCodexConfig(undefined, undefined, seen(true, false)))
    ok(core.mergeCodexConfig(win, make('dev')), 'workspace-write')
    ok(make('review'), 'workspace-write') // 수정 허용 방에서 의견만
    no(make('dev')) // 읽기 전용 실행에 dev 는 안 됨
    no(make('review', otherDir)) // 다른 폴더
    assert.ok(core.codexConfigProblem(make(), 'read-only', undefined)) // 실행 폴더를 모름
    no({})
    no(null)
    no('x')
    no({ ...win, sandbox_mode: 'danger-full-access' })
    no({ ...make(), approval_policy: 'on-request' })
    no({ windows: { sandbox: 'elevated' }, ...make() })
    no({ windows: { sandbox: 'unelevated', x: 1 } })
    const extra = clone(make())
    server(extra).default_tools_approval_mode = 'approve'
    no(extra)
    no({ ...win, mcp_servers: {} })
    // 폴더 이름에 위험해 보이는 낱말이 있어도 정확한 모양이면 통과(낱말 검사가 아니라 모양 검사)
    const odd = join(tmp, 'bypass-danger')
    ok(make('review', odd), 'read-only', odd)
  })

  await test('Codex config.toml 의 예약 이름(aihub-agents / aihub-room): TOML 표기 모두, 해석 실패는 불확실', () => {
    const r = (tomls, unreadable = false) => core.codexReserved(tomls, unreadable)
    const both = (tomls, want, unreadable = false) => {
      assert.deepEqual(r(tomls, unreadable), want, JSON.stringify(tomls))
      assert.deepEqual(helper.codexReserved(tomls, unreadable), want, 'script: ' + JSON.stringify(tomls)) // 스크립트도 같은 답
    }
    const yes = (agents, room) => ({ ok: true, agents, room })
    both([], yes(false, false))
    both(['[mcp_servers.aihub-agents]\ncommand = "x"'], yes(true, false))
    both(['[mcp_servers."aihub-agents"]\ncommand = "x"'], yes(true, false))
    both(["[mcp_servers.'aihub-room']\ncommand = 'x'"], yes(false, true)) // 작은따옴표
    both(['[ mcp_servers . "aihub-room" ]\ncommand = "x"'], yes(false, true)) // 띄어쓰기
    both(['mcp_servers.aihub-room.command = "x"'], yes(false, true)) // 점 표기
    both(['mcp_servers = { "aihub-agents" = { command = "x" }, aihub-room = { command = "y" } }'], yes(true, true)) // 인라인
    both(['[mcp_servers]\naihub-room = { command = "x" }'], yes(false, true))
    both(['[mcp_servers]\n"aihub\\u002droom" = { command = "x" }'], yes(false, true)) // 이스케이프
    both(['[mcp_servers.aihub-agents.env]\nA = "1"'], yes(true, false)) // 하위 표만 있어도 그 서버는 있음
    both(['[profiles.work.mcp_servers.aihub-room]\ncommand = "x"'], yes(false, true))
    both(['[mcp_servers.other]\ncommand = "x"\n# [mcp_servers.aihub-room]\nnote = "[mcp_servers.aihub-agents]"'], yes(false, false)) // 주석·글자 속은 아님
    both(['\uFEFF[mcp_servers.aihub-agents]\ncommand = "x"'], yes(true, false))
    both(['[mcp_servers.aihub-room]\ncommand = "x"', '[mcp_servers.aihub-agents]\ncommand = "y"'], yes(true, true)) // 여러 파일
    // 해석 실패 / 읽기 실패 = 확실하지 않음(ok false)
    assert.equal(r(['[mcp_servers.aihub-room\ncommand = "x"']).ok, false)
    assert.equal(r(['a = 1\na = 2']).ok, false) // 같은 키 두 번
    assert.equal(r(['[mcp_servers.x]\ncommand = "x"'], true).ok, false)
    assert.equal(helper.codexReserved(['[mcp_servers.x]'], false, null).ok, false) // 스크립트에서 파서를 못 불러옴
    assert.equal(helper.codexReserved(['a = '], false).ok, false)
    // 도우미 Codex 인자: 있는 이름만 끔
    const o = helper.mergeOptions({})
    const args = (seen) => helper.codexArgs(o, roomDir, 'last.txt', seen, [], null)
    assert.ok(!args(yes(false, false)).some((a) => a.startsWith('mcp_servers.')))
    assert.deepEqual(args(yes(true, true)).filter((a) => a.startsWith('mcp_servers.')), ['mcp_servers.aihub-agents.enabled=false', 'mcp_servers.aihub-room.enabled=false'])
  })

  // ---------- Claude 방 (Agent SDK mcpServers) ----------

  await test('Claude 방에 넘기는 서버와 그 검사', () => {
    const one = (mode = 'review', helpers = ['codex'], cwd = roomDir) => core.roomMcpServers(paths, mode, cwd, 3, 660, helpers, ROOM, RUN)
    assert.deepEqual(one(), {
      'aihub-room': {
        type: 'stdio',
        command: process.execPath,
        args: [SCRIPT, '--for', 'claude', '--data', dataDir],
        env: {
          ELECTRON_RUN_AS_NODE: '1', AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '3',
          AIHUB_COLLAB_HELPERS: 'codex', AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN
        },
        timeout: 660000
      }
    })
    assert.equal(one('review', ['claude', 'codex', 'antigravity'])['aihub-room'].env.AIHUB_COLLAB_HELPERS, 'codex,antigravity')
    const p = core.claudeMcpProblem
    assert.equal(p(undefined, roomDir, 'read'), null)
    assert.equal(p(one(), roomDir, 'read'), null)
    assert.equal(p(one('dev'), roomDir, 'edit'), null)
    assert.ok(p(one('dev'), roomDir, 'ask')) // dev 는 수정 허용 실행만
    assert.ok(p(one(), otherDir, 'read')) // 다른 폴더
    assert.ok(p(one('dev', ['antigravity']), roomDir, 'edit'))
    const badS = (change) => {
      const c = clone(one())
      change(c['aihub-room'], c)
      assert.ok(p(c, roomDir, 'edit'), change.toString())
    }
    badS((_, c) => { c['aihub-agents'] = c['aihub-room'] })
    badS((_, c) => { c.other = { type: 'stdio', command: 'x' } })
    badS((s) => { s.type = 'http' })
    badS((s) => { s.args[2] = 'codex' })
    badS((s) => { s.env.AIHUB_COLLAB_HELPERS = 'claude' })
    badS((s) => { s.env.EXTRA = '1' })
    badS((s) => { s.timeout = 1 })
    badS((s) => { s.alwaysLoad = true })
    assert.deepEqual(core.roomToolNames(['codex', 'antigravity']), ['mcp__aihub-room__ask_codex', 'mcp__aihub-room__ask_antigravity'])
  })

  await test('Claude 도구 호출 판정: 사용자 서버는 늘 막고, 방 도구는 늘 카드', () => {
    const tools = core.roomToolNames(['codex'])
    const d = core.helperToolDecision
    assert.equal(d('mcp__aihub-agents__ask_codex', tools), 'deny-user')
    assert.equal(d('mcp__aihub-agents__ask_codex', null), 'deny-user')
    assert.equal(d('mcp__aihub-agents', null), 'deny-user')
    const ours = { name: 'aihub-room', source: 'dynamic' }
    assert.equal(d('mcp__aihub-room__ask_codex', tools, ours), 'ask') // 앱이 넘긴 서버(--mcp-config = dynamic)만
    assert.equal(core.ROOM_SERVER_SOURCE, 'dynamic')
    // 출처 없음 · 모르는 값 · 설정 파일 · sdk(앱은 프로세스 안 서버가 없음) · 이름이 다름 = 거절
    assert.equal(d('mcp__aihub-room__ask_codex', tools), 'deny-room')
    assert.equal(d('mcp__aihub-room__ask_codex', tools, 'dynamic'), 'deny-room') // 글자만(모양이 아님)
    for (const src of ['sdk', 'user', 'project', 'local', 'plugin', 'managed', 'enterprise', 'claudeai', 'agent', 'future', '', undefined, 1]) {
      assert.equal(d('mcp__aihub-room__ask_codex', tools, { name: 'aihub-room', source: src }), 'deny-room', String(src))
    }
    assert.equal(d('mcp__aihub-room__ask_codex', tools, { name: 'aihub-agents', source: 'dynamic' }), 'deny-room')
    assert.equal(d('mcp__aihub-room__ask_antigravity', tools, ours), 'deny-room') // 고르지 않은 도구
    assert.equal(d('mcp__aihub-room__ask_codex', null, ours), 'deny-room') // 도우미 없는 실행
    assert.equal(d('mcp__aihub-roomx__ask_codex', null), null)
    assert.equal(d('Read', tools), null)
    assert.equal(d('mcp__github__get', tools), null)
  })

  await test('같은 이름 서버(aihub-room)가 Claude 설정에 있는지', () => {
    const has = core.claudeHasRoomServer
    assert.equal(has(null, null, roomDir), false)
    assert.equal(has({ mcpServers: { 'aihub-agents': {} } }, null, roomDir), false)
    assert.equal(has({ mcpServers: { 'aihub-room': {} } }, null, roomDir), true)
    assert.equal(has(null, { mcpServers: { 'aihub-room': {} } }, roomDir), true)
    assert.equal(has({ projects: { [roomDir]: { mcpServers: { 'aihub-room': {} } } } }, null, roomDir), true)
    assert.equal(has({ projects: { [roomDir.replace(/\\/g, '/') + '/']: { mcpServers: { 'aihub-room': {} } } } }, null, roomDir), true)
    assert.equal(has({ projects: { [otherDir]: { mcpServers: { 'aihub-room': {} } } } }, null, roomDir), false)
  })

  await test('처음 켤 때 옮기기: 이 앱을 정확히 가리키는 등록만', () => {
    const win = process.platform === 'win32'
    const reg = { type: 'stdio', command: paths.exe, args: [SCRIPT, '--for', 'claude', '--data', dataDir], env: { ELECTRON_RUN_AS_NODE: '1' } }
    const m = (e) => core.registrationMatches(e, paths, win)
    assert.equal(m(reg), true)
    const { type: _t, ...noType } = reg
    assert.equal(m(noType), true)
    if (win) assert.equal(m({ ...reg, command: paths.exe.toUpperCase() }), true)
    for (const change of [
      { type: 'http' },
      { command: join(tmp, 'other.exe') },
      { args: [SCRIPT, '--for', 'codex', '--data', dataDir] },
      { args: [SCRIPT, '--for', 'claude', '--data', otherDir] }, // 다른 데이터 폴더(시험 프로필 등)
      { args: [join(tmp, 'aihub-agents-mcp.cjs'), '--for', 'claude', '--data', dataDir] },
      { args: [SCRIPT, '--for', 'claude', '--data', dataDir, '--x'] },
      { env: undefined },
      { env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require x' } },
      { env: { ELECTRON_RUN_AS_NODE: '0' } },
      { cwd: tmp }, // 최상위에 다른 칸이 하나라도 있으면 아님
      { url: 'http://x' },
      { timeout: 5 },
      { alwaysAllow: ['ask_codex'] }
    ]) assert.equal(m({ ...reg, ...change }), false, JSON.stringify(change))
    for (const v of [null, undefined, 'x', []]) assert.equal(m(v), false)
    assert.deepEqual(core.movedHelpers(false, false, 'edit'), { helpers: ['codex'], delegate: 'advice' })
    assert.deepEqual(core.movedHelpers(true, true, 'edit'), { helpers: ['codex', 'antigravity'], delegate: 'edit' })
    assert.deepEqual(core.movedHelpers(false, true, 'ask'), { helpers: ['codex'], delegate: 'advice' }) // 수정은 수정 허용 방만
  })

  await test('Codex 에게 주는 안내 글', () => {
    const review = core.collabLead('review', 3)
    const dev = core.collabLead('dev', 5, ['claude', 'antigravity'])
    assert.match(review, /ask_claude\(Claude\)/)
    assert.doesNotMatch(review, /ask_antigravity/)
    assert.match(review, /의견만/)
    assert.match(review, /최대 3번/)
    assert.match(review, /그대로 실행하지 말고/)
    assert.doesNotMatch(review, /같은 파일을 고치지/)
    assert.match(dev, /ask_antigravity\(Antigravity, 늘 읽기만\)/)
    assert.match(dev, /수정 맡기기/)
    assert.match(dev, /최대 5번/)
    assert.match(dev, /같은 파일을 고치지/)
  })

  // ---------- 결과 · 실패 분류 ----------

  await test('도구 결과 글과 실패 분류', () => {
    assert.equal(core.collabResultText({ content: [{ type: 'text', text: ' 가 ' }, { type: 'image', data: 'x' }, { type: 'text', text: '나' }] }), '가 \n나')
    assert.equal(core.collabResultText(undefined), '')
    assert.equal(core.collabResultText({ content: 'x' }), '')
    assert.equal(core.collabCallFailed('completed', undefined, '좋아요'), false)
    assert.equal(core.collabCallFailed('failed', undefined, ''), true)
    assert.equal(core.collabCallFailed('completed', 'boom', ''), true)
    assert.equal(core.collabCallFailed('completed', undefined, `${core.COLLAB_FAIL_MARK} x`), true)
    assert.equal(core.collabCallFailed('completed', undefined, '[ask_antigravity 실패] x', 'ask_antigravity'), true)
    assert.equal(core.collabCallFailed('completed', undefined, '[ask_claude 실패] x', 'ask_antigravity'), false)
    assert.equal(core.COLLAB_FAIL_MARK, helper.COLLAB_FAIL_MARK)
    for (const t of ['ask_claude', 'ask_codex', 'ask_antigravity']) assert.equal(core.failMark(t), helper.failMark(t))
    assert.deepEqual(core.HELPER_TOOL, helper.HELPER_TOOL)
    assert.equal(core.helperOfTool('ask_antigravity'), 'antigravity')
    assert.equal(core.helperOfTool('ask_x'), null)
    const kind = core.collabFailKind
    assert.equal(kind('tool call requires approval but the approval policy is never'), 'off')
    assert.equal(kind(helper.COLLAB_TEXT.limit(3)), 'limit')
    assert.equal(kind(helper.COLLAB_TEXT.notAllowed), 'notAllowed')
    assert.equal(kind(helper.COLLAB_TEXT.outside), 'notAllowed')
    assert.equal(kind(helper.COLLAB_TEXT.busy), 'busy')
    assert.equal(kind(helper.COLLAB_TEXT.unity), 'unity')
    for (const k of ['path', 'offline', 'lost']) assert.equal(kind(helper.COLLAB_TEXT[k]), 'guard')
    assert.equal(kind(helper.COLLAB_TEXT.cancelled), 'cancelled')
    // 로그인은 글이 아니라 스크립트가 따로 붙인 _meta 로만 (collabOutcome)
    assert.notEqual(kind(helper.COLLAB_TEXT.login), 'login')
    assert.equal(core.collabOutcome('completed', undefined, `${core.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.login}`, 'ask_claude', { ok: false, login: true }).kind, 'login')
    assert.equal(kind(helper.COLLAB_TEXT.usage), 'usage')
    assert.equal(kind('prompt is required.'), 'input')
    assert.equal(kind('Claude Code 가 10분 안에 끝나지 않아 멈췄어요. (timed out; split the task into smaller parts)'), 'timeout')
    assert.equal(kind('timed out awaiting tools/call after 660s'), 'timeout')
    assert.equal(kind('Claude Code 실행을 취소했어요. (cancelled)'), 'cancelled')
    assert.equal(kind('Claude Code(claude.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (claude.exe not found)'), 'connect')
    assert.equal(kind('MCP startup failed'), 'connect')
    assert.equal(kind(''), 'connect')
    for (const k of ['off', 'limit', 'notAllowed', 'busy', 'unity', 'guard', 'input', 'login', 'usage', 'timeout', 'cancelled', 'connect']) {
      for (const h of ['claude', 'antigravity']) {
        assert.ok(core.collabFailLine(k, h).length > 5)
        assert.doesNotMatch(core.collabFailLine(k, h), /\n/)
      }
    }
    assert.match(core.collabFailLine('usage', 'antigravity'), /Antigravity/)
    assert.match(core.COLLAB_OFF_LINE, /\/claude-review/)
    assert.doesNotMatch(core.collabOffLine('antigravity'), /claude-review/)
  })

  // ---------- MCP 스크립트 (순수 함수) ----------

  const env0 = (more = {}) => ({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_HELPERS: 'claude', ...more })

  await test('스크립트: 방 환경값 읽기', () => {
    const of = (env, side = 'codex') => helper.collabOf(env, side)
    assert.equal(of({}), null)
    assert.equal(of({ AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '3' }), null) // 모드가 없으면 방 모드 아님
    assert.deepEqual(of(env0()), { mode: 'review', cwd: roomDir, max: 8, room: ROOM, run: RUN, helpers: ['claude'], tools: ['ask_claude'] })
    assert.deepEqual(of(env0({ AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_MAX: '10', AIHUB_COLLAB_HELPERS: 'claude,antigravity' })),
      { mode: 'dev', cwd: roomDir, max: 10, room: ROOM, run: RUN, helpers: ['claude', 'antigravity'], tools: ['ask_claude', 'ask_antigravity'] })
    assert.deepEqual(of(env0({ AIHUB_COLLAB_HELPERS: 'codex,antigravity' }), 'claude').tools, ['ask_codex', 'ask_antigravity'])
    for (const max of ['0', '11', 'abc', '3.5', '-1', '']) assert.equal(of(env0({ AIHUB_COLLAB_MAX: max })).max, 8)
    const refused = { error: true }
    for (const bad of [
      { AIHUB_COLLAB_MODE: '' }, { AIHUB_COLLAB_MODE: 'full' }, { AIHUB_COLLAB_CWD: undefined }, { AIHUB_COLLAB_CWD: 'room' },
      { AIHUB_COLLAB_CWD: join(tmp, 'missing') }, { AIHUB_COLLAB_CWD: SCRIPT }, { AIHUB_COLLAB_ROOM: undefined },
      { AIHUB_COLLAB_ROOM: 'a/b' }, { AIHUB_COLLAB_RUN: undefined }, { AIHUB_COLLAB_RUN: '' }, { AIHUB_COLLAB_RUN: 'a/b' },
      { AIHUB_COLLAB_HELPERS: '' }, { AIHUB_COLLAB_HELPERS: 'codex' },
      { AIHUB_COLLAB_HELPERS: 'claude,claude' }, { AIHUB_COLLAB_HELPERS: 'claude,x' },
      { AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_HELPERS: 'antigravity' }
    ]) assert.deepEqual(of(env0(bad)), refused, JSON.stringify(bad))
    assert.deepEqual(of(env0(), 'claude'), refused) // Claude 쪽에서 자기 자신
    assert.deepEqual(of(env0(), 'other'), refused)
  })

  await test('스크립트: 도구 목록은 방이 고른 것만', () => {
    assert.deepEqual(helper.toolNames('codex', 0, true, ['ask_claude']), ['ask_claude'])
    assert.deepEqual(helper.toolNames('codex', 0, false, ['ask_antigravity', 'ask_claude']), ['ask_claude', 'ask_antigravity'])
    assert.deepEqual(helper.toolNames('codex', 0, true, ['ask_codex']), []) // 자기 자신은 없음
    assert.deepEqual(helper.toolNames('claude', 0, true, ['ask_codex']), ['ask_codex'])
    assert.deepEqual(helper.toolNames('claude', 0, true, []), [])
    assert.deepEqual(helper.toolNames('codex', 1, false, ['ask_claude']), []) // 도우미 안에서는 없음
    // 방 모드가 아닐 때는 그대로
    assert.deepEqual(helper.toolNames('codex', 0, true), ['ask_claude', 'ask_antigravity'])
    assert.deepEqual(helper.toolNames('codex', 0, false), ['ask_claude'])
    assert.deepEqual(helper.toolNames('claude', 0, false), ['ask_codex'])
  })

  await test('스크립트: 부를 때마다 방 상태 다시 보기 (새 파일 · 이 실행 · 권한)', () => {
    const NOW = 1_800_000_000_000
    const collab = { mode: 'dev', room: ROOM, run: RUN }
    const me = (more = {}) => ({ id: ROOM, cwd: roomDir, permission: 'edit', helpers: ['claude'], delegate: 'edit', ...more })
    const mine = (more = {}) => ({ id: ROOM, run: RUN, cwd: roomDir, permission: 'edit', ...more })
    const live = (room = me(), running = [mine()], more = {}) => ({ version: helper.LIVE_VERSION, at: NOW - 1000, rooms: [room], running, ...more })
    const c = (l, h = 'claude', col = collab) => helper.liveCheck(l, col, h, roomDir, NOW)
    assert.equal(helper.LIVE_VERSION, core.LIVE_VERSION)
    assert.equal(helper.LIVE_MAX_AGE_MS, core.LIVE_MAX_AGE_MS)
    assert.ok(core.LIVE_BEAT_MS * 3 <= core.LIVE_MAX_AGE_MS) // 살아 있는 실행은 몇 번 놓쳐도 새 파일
    assert.deepEqual(c(live()), { ok: true, edit: true, why: '' })
    assert.deepEqual(c(null), { ok: false }) // 파일 없음
    assert.deepEqual(c({ version: 0 }), { ok: false }) // 무효 표시된 파일
    assert.deepEqual(c(live(me(), [mine()], { version: 1 })), { ok: false }) // 옛 모양
    assert.deepEqual([core.LIVE_VERSION, c(live(me(), [mine()], { version: 2 }))], [3, { ok: false }]) // 통로가 없던 때
    assert.deepEqual(c(live(me(), [mine()], { at: NOW - core.LIVE_MAX_AGE_MS - 1 })), { ok: false }) // 오래됨
    assert.deepEqual(c(live(me(), [mine()], { at: NOW + 5 * 60_000 })), { ok: false }) // 앞날
    assert.deepEqual(c(live(me(), [mine()], { at: '1' })), { ok: false })
    assert.deepEqual(c(live(me(), [])), { ok: false }) // 실행이 끝남(수정 허용 방이어도)
    assert.deepEqual(c(live(me(), [mine({ run: 'run-0' })])), { ok: false }) // 다른(지난) 실행
    assert.deepEqual(c(live(me(), [mine({ id: 'other' })])), { ok: false })
    assert.deepEqual(c(live(me(), undefined, { running: undefined })), { ok: false })
    assert.deepEqual(c(live(me(), [mine()], { rooms: [] })), { ok: false }) // 방이 없어짐
    assert.deepEqual(c(live(me({ helpers: [] }))), { ok: false }) // 도우미를 끔
    assert.deepEqual(c(live(me({ helpers: ['antigravity'] }))), { ok: false })
    assert.deepEqual(c(live(me({ cwd: otherDir }))), { ok: false }) // 폴더가 바뀜
    assert.deepEqual(c(live(me({ id: 'other' }))), { ok: false })
    assert.deepEqual(c(live(me({ permission: 'ask' }))), { ok: true, edit: false, why: 'permission' }) // 권한을 낮춤
    assert.deepEqual(c(live(me({ delegate: 'advice' }))), { ok: true, edit: false, why: 'permission' })
    assert.deepEqual(c(live(me(), [mine({ permission: 'ask' })])), { ok: true, edit: false, why: 'permission' }) // 이 실행의 권한
    const busy = (r) => c(live(me(), [mine(), r]))
    assert.deepEqual(busy({ id: 'b', run: 'r', cwd: roomDir, permission: 'edit' }), { ok: true, edit: false, why: 'busy' }) // 다른 방이 같은 폴더
    assert.deepEqual(busy({ id: 'b', run: 'r', cwd: subDir, permission: 'ask' }), { ok: true, edit: false, why: 'busy' })
    assert.deepEqual(busy({ id: 'b', run: 'r', cwd: roomDir, permission: 'read' }), { ok: true, edit: true, why: '' })
    assert.deepEqual(busy({ id: 'b', run: 'r', cwd: otherDir, permission: 'edit' }), { ok: true, edit: true, why: '' })
    assert.deepEqual(c(live(me({ helpers: ['claude', 'antigravity'] })), 'antigravity'), { ok: true, edit: false, why: '' }) // 늘 읽기만
    assert.deepEqual(c(live(), 'claude', { mode: 'review', room: ROOM, run: RUN }), { ok: true, edit: false, why: '' })
    if (process.platform === 'win32') assert.deepEqual(c(live(me({ cwd: roomDir.toUpperCase() }))), { ok: true, edit: true, why: '' })
    assert.ok(helper.COLLAB_TEXT.readOnly.busy.length > 10 && helper.COLLAB_TEXT.readOnly.permission.length > 10)
  })

  await test('rooms.live.json 쓰기: 실행 중인 방만, 실패하면 지우거나 무효로', () => {
    const room = (id, helpers = ['codex']) => ({ id, cwd: roomDir, permission: 'edit', helpers, delegate: 'edit' })
    const run = (id) => ({ id, run: `${id}-run`, cwd: roomDir, permission: 'edit' })
    const j = JSON.parse(core.liveText([room('a'), room('b'), room('c', [])], [run('a'), run('c')], 5))
    assert.deepEqual(j, { version: core.LIVE_VERSION, at: 5, guard: '', rooms: [room('a')], running: [run('a'), run('c')] }) // 쉬는 방 b, 도우미 없는 c 는 빠짐
    const many = Array.from({ length: 3000 }, (_, i) => run(`r${i}`))
    assert.equal(core.liveText([], many, 1), null) // 너무 크면 쓰지 않음(무효로)
    // 가짜 파일 함수: 어느 단계에서 실패하는지 고름
    const fake = (fail = {}) => {
      const files = new Map([['live', 'OLD-EDIT']])
      const step = (k, fn) => (...a) => {
        if (fail[k]) throw new Error(k)
        return fn(...a)
      }
      return {
        files,
        fs: {
          writeNew: step('writeNew', (p, t) => {
            if (files.has(p)) throw new Error('exists')
            files.set(p, t)
          }),
          rename: step('rename', (a, b) => {
            files.set(b, files.get(a))
            files.delete(a)
          }),
          remove: step('remove', (p) => files.delete(p)),
          writeOver: step('writeOver', (p, t) => files.set(p, t))
        }
      }
    }
    let f = fake()
    assert.equal(core.saveLive('live', 'NEW', f.fs, 't'), 'ok')
    assert.deepEqual([...f.files], [['live', 'NEW']])
    f = fake({ rename: true }) // 바꿔 넣기 실패: 옛 파일을 지움, 임시 파일도 치움
    assert.equal(core.saveLive('live', 'NEW', f.fs, 't'), 'removed')
    assert.deepEqual([...f.files], [])
    f = fake({ writeNew: true, remove: true }) // 지우기도 실패: 무효 표시로 덮어씀
    assert.equal(core.saveLive('live', 'NEW', f.fs, 't'), 'invalid')
    assert.equal(f.files.get('live'), core.LIVE_INVALID)
    assert.deepEqual(helper.liveCheck(JSON.parse(core.LIVE_INVALID), { mode: 'dev', room: ROOM, run: RUN }, 'claude', roomDir), { ok: false })
    f = fake({ writeNew: true, remove: true, writeOver: true })
    assert.equal(core.saveLive('live', 'NEW', f.fs, 't'), 'failed')
    f = fake()
    assert.equal(core.saveLive('live', null, f.fs, 't'), 'removed') // 너무 큼 = 옛 파일 지움
    f = fake()
    f.files.set('live.t.tmp', 'someone else') // 임시 파일 이름이 이미 있음: 덮어쓰지 않음(배타적 생성)
    assert.equal(core.saveLive('live', 'NEW', f.fs, 't'), 'removed')
  })

  await test('스크립트: cwd 는 방 폴더이거나 그 안 (검사한 실제 경로로 실행)', () => {
    const real = (p) => realpathSync.native(p)
    assert.equal(helper.collabCwd(roomDir, roomDir), real(roomDir))
    assert.equal(helper.collabCwd(roomDir, subDir), real(subDir))
    assert.equal(helper.collabCwd(roomDir, join(roomDir, 'src', '..')), real(roomDir))
    assert.equal(helper.collabCwd(roomDir, otherDir), null)
    assert.equal(helper.collabCwd(roomDir, sibling), null)
    assert.equal(helper.collabCwd(roomDir, tmp), null) // 윗 폴더
    assert.equal(helper.collabCwd(roomDir, join(subDir, '..', '..', 'other')), null)
    assert.equal(helper.collabCwd(roomDir, join(roomDir, 'missing')), null)
    if (process.platform === 'win32') {
      assert.equal(helper.collabCwd(roomDir, subDir.toUpperCase()), real(subDir)) // 대소문자만 다름
      assert.equal(helper.collabCwd(roomDir.toUpperCase(), roomDir.toLowerCase()), real(roomDir))
    }
  })

  await test('스크립트: claude 인자 (검토는 allowEdits 무시, dev 는 명령 실행 금지)', () => {
    const readOnly = [
      '-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config',
      '--permission-mode', 'default',
      '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'
    ]
    const on = helper.mergeOptions({ allowEdits: true })
    const off = helper.mergeOptions({})
    assert.deepEqual(helper.claudeArgs(on, null, 'review'), readOnly)
    assert.deepEqual(helper.claudeArgs(off, null, 'review'), readOnly)
    const dev = [
      '-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config',
      '--permission-mode', 'acceptEdits', '--disallowedTools', 'Bash', 'PowerShell'
    ]
    assert.deepEqual(helper.claudeArgs(off, null, 'dev'), dev)
    assert.deepEqual(helper.claudeArgs(on, null, 'dev'), dev)
    for (const a of [readOnly, dev]) helper.assertSafe(a, -1)
    // 방 모드가 아닐 때는 그대로
    assert.deepEqual(helper.claudeArgs(off, null), readOnly)
    assert.deepEqual(helper.claudeArgs(on, null), [
      '-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--permission-mode', 'acceptEdits'
    ])
    assert.deepEqual(helper.claudeArgs(helper.mergeOptions({ claudeModel: 'sonnet' }), null, 'dev').slice(-2), ['--model', 'sonnet'])
    assert.equal(helper.mergeOptions({ antigravityRole: ' 문서 \u0001 읽기 ' }).antigravityRole, '문서   읽기')
  })

  await test('스크립트: 방 모드일 때만 API 키·다른 서비스 환경값 제거', () => {
    const env = {
      Path: 'x', ANTHROPIC_API_KEY: 'k', Anthropic_Auth_Token: 't', ANTHROPIC_BASE_URL: 'u',
      CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1',
      OPENAI_API_KEY: 'o', codex_api_key: 'c', OPENAI_BASE_URL: 'b', GEMINI_API_KEY: 'g', GOOGLE_API_KEY: 'g2', AZURE_OPENAI_API_KEY: 'a',
      AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '3', AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_HELPERS: 'claude',
      CLAUDECODE: '1', ELECTRON_RUN_AS_NODE: '1', OTHER: 'keep', AIHUB_EXT_PIPE: 'p', Aihub_Ext_Token: 't'
    }
    assert.deepEqual(helper.childEnv(env, 0, true), { Path: 'x', OTHER: 'keep', AIHUB_SUBAGENT_DEPTH: '1', NO_COLOR: '1' })
    const plain = { ...env, AIHUB_SUBAGENT_DEPTH: '1', NO_COLOR: '1' }
    delete plain.CLAUDECODE
    delete plain.ELECTRON_RUN_AS_NODE
    delete plain.AIHUB_EXT_PIPE // 외부 도구의 표는 어느 때도 물려주지 않음
    delete plain.Aihub_Ext_Token
    assert.deepEqual(helper.childEnv(env, 0), plain) // 방 모드가 아니면 지금과 같음
    assert.deepEqual(helper.childEnv(env, 0, false), plain)
    assert.equal(Object.keys(env).length, 23) // 원본은 건드리지 않음
  })

  await test('스크립트: Claude 실패 글 분류 (로그인은 앱과 같은 낱말: config/cli-setup.default.json authWords)', () => {
    const words = helper.authWordsOf(JSON.parse(readFileSync(join(root, 'config', 'cli-setup.default.json'), 'utf8')).authWords)
    assert.equal(helper.claudeFailKind('Invalid API key · Please run /login', words), 'login')
    assert.equal(helper.claudeFailKind('OAuth token has expired', words), 'login')
    // 넓은 낱말만으로는 로그인이라 하지 않음
    assert.equal(helper.claudeFailKind('Not logged in', words), '')
    assert.equal(helper.claudeFailKind('Please run /login', undefined), '') // 낱말이 없으면(옛 runtime 파일) 판정 안 함
    assert.equal(helper.claudeFailKind('Claude AI usage limit reached|1700000000', words), 'usage')
    assert.equal(helper.claudeFailKind("You've hit your limit", words), 'usage')
    assert.equal(helper.claudeFailKind('API Error: 429 too many requests', words), 'usage')
    assert.equal(helper.claudeFailKind('something else', words), '')
    assert.equal(helper.claudeFailKind('', words), '')
  })

  // ---------- MCP 스크립트 (실제 프로세스, 가짜 claude) ----------
  // claude.exe 자리에 node.exe 를 넣음: 넘겨받은 인자를 모르는 옵션이라며 바로 끝나므로 "실패한 실행"이 됨(AI 호출 없음)

  // Windows 가 아닌 곳(GitHub 검사)에서는 .exe 가 없어 "찾지 못함" 실패가 됨: 어느 쪽이든 실패한 호출로 셈
  const failHead = process.platform === 'win32' ? 'Claude Code 실행이 실패했어요.' : 'Claude Code(claude.exe)를 찾지 못했어요.'
  writeFileSync(join(dataDir, 'subagents.runtime.json'), JSON.stringify({ version: 1, claudeExe: process.execPath, codexExe: null, agy: null, defaults: {} }))
  const liveFile = join(dataDir, 'rooms.live.json')
  const writeLive = (helpers = ['claude'], more = {}, top = {}) =>
    writeFileSync(liveFile, JSON.stringify({
      version: core.LIVE_VERSION, at: Date.now(),
      rooms: [{ id: ROOM, cwd: roomDir, permission: 'edit', helpers, delegate: 'advice', ...more }],
      running: [{ id: ROOM, run: RUN, cwd: roomDir, permission: 'edit' }],
      ...top
    }))
  writeLive()

  function startServer(extraEnv, side = 'codex', args = null) {
    const env = { ...process.env, ...extraEnv }
    for (const k of Object.keys(env)) {
      if (/^AIHUB_(COLLAB_|SUBAGENT_)/.test(k) && !(k in extraEnv)) delete env[k]
    }
    const child = spawn(process.execPath, args ?? [SCRIPT, '--for', side, '--data', dataDir], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    const waiting = new Map()
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s) => {
      buf += s
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i))
        buf = buf.slice(i + 1)
        waiting.get(msg.id)?.(msg)
        waiting.delete(msg.id)
      }
    })
    let id = 0
    const request = (method, params) =>
      new Promise((resolve, reject) => {
        const my = ++id
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 30000)
        waiting.set(my, (m) => {
          clearTimeout(timer)
          resolve(m.result)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: my, method, params })}\n`)
      })
    const ask = async (args, name = 'ask_claude') => {
      const r = await request('tools/call', { name, arguments: args })
      return { isError: r.isError, text: r.content[0].text }
    }
    const close = () =>
      new Promise((resolve) => {
        child.on('exit', resolve)
        child.stdin.end()
      })
    return { request, ask, close }
  }

  await test('실행: 방 모드는 고른 도구만, 폴더 밖 cwd 거절, 답하지 못한 호출은 한도에 안 세되 이어서 3번이면 그 도우미는 그만', async () => {
    const s = startServer(env0({ AIHUB_COLLAB_MAX: '2' }))
    try {
      const list = await s.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude'])
      assert.match(list.tools[0].description, /Read-only/)
      assert.match(list.tools[0].description, /at most 2 answers/)
      const mark = helper.COLLAB_FAIL_MARK
      // 거절된 요청은 한도에 들지 않음
      const outside = await s.ask({ prompt: 'x', cwd: otherDir })
      assert.equal(outside.isError, true)
      assert.equal(outside.text, `${mark} ${helper.COLLAB_TEXT.outside}`)
      const empty = await s.ask({ prompt: '' })
      assert.equal(empty.text, `${mark} prompt is required.`)
      const agy = await s.ask({ prompt: 'x' }, 'ask_antigravity')
      assert.equal(agy.isError, true)
      assert.equal(agy.text, `[ask_antigravity 실패] ${helper.COLLAB_TEXT.notAllowed}`)
      // 실행된(여기서는 실패한) 두 번
      const first = await s.ask({ prompt: 'x' })
      assert.equal(first.isError, true)
      assert.ok(first.text.startsWith(`${mark} ${failHead}`), first.text.slice(0, 80))
      for (let i = 0; i < 2; i++) assert.ok((await s.ask({ prompt: 'x', cwd: subDir })).text.startsWith(`${mark} ${failHead}`))
      for (let i = 0; i < 2; i++) {
        const more = await s.ask({ prompt: 'x' })
        assert.equal(more.isError, true)
        assert.equal(more.text, `${mark} ${helper.COLLAB_TEXT.failing(3)}`)
        assert.equal(core.collabFailKind(more.text), 'failing')
      }
    } finally {
      await s.close()
    }
  })

  await test('횟수: 답만 세고, 실패는 도우미마다 이어서 3번, 모두 합쳐 한도의 두 배까지. 남은 수를 알려 줌', () => {
    const run = (c, name, ok, max = 8) => (assert.equal(c.no(name, max), '', name), c.begin(), c.end(name, ok))
    const { limit, failing, left } = helper.COLLAB_TEXT
    const a = helper.collabCount()
    for (const ok of [true, false, false, true, false, false, true]) run(a, 'ask_codex', ok)
    assert.equal(a.left(8), 5)
    run(a, 'ask_codex', false), run(a, 'ask_codex', false), run(a, 'ask_codex', false)
    assert.equal(a.no('ask_codex', 8), failing(3))
    assert.equal(a.no('ask_antigravity', 8), '') // 다른 도우미는 됨
    for (let i = 0; i < 5; i++) run(a, 'ask_antigravity', true)
    assert.deepEqual([a.left(8), a.no('ask_antigravity', 8)], [0, limit(8)])
    // 실패와 성공을 번갈아 끝없이 부르지는 못함
    const b = helper.collabCount()
    for (const ok of [false, false, true, false]) run(b, 'ask_codex', ok, 2)
    assert.deepEqual([b.left(2), b.no('ask_codex', 2)], [0, limit(2)])
    assert.match(left(4), /4번 더/)
    assert.match(left(1), /마지막 확인/)
    assert.match(left(0), /검토받지 못했다고/)
    assert.equal(core.collabFailKind(limit(8)), 'limit')
    assert.equal(core.collabFailKind(helper.COLLAB_TEXT.empty(true)), 'empty')
    for (const k of [0, 1, 4]) assert.equal(core.withoutCallsLeft(core.collabResultText({ content: [{ type: 'text', text: '답\n둘째 줄' }, { type: 'text', text: left(k) }] })), '답\n둘째 줄')
    assert.equal(core.withoutCallsLeft('답\n[AI Hub 안내] 다른 글'), '답\n[AI Hub 안내] 다른 글')
  })

  await test('실행: 방 설정이 바뀌면 다음 호출부터 거절 (한도에 안 셈)', async () => {
    const s = startServer(env0())
    try {
      writeLive([]) // 실행 중에 도우미를 끔
      const off = await s.ask({ prompt: 'x' })
      assert.equal(off.text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      rmSync(liveFile)
      const none = await s.ask({ prompt: 'x' }) // 파일이 없으면 거절
      assert.equal(none.text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      writeLive(['claude'], { cwd: otherDir }) // 다른 폴더
      assert.equal((await s.ask({ prompt: 'x' })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      writeLive(['claude'], {}, { running: [] }) // 실행이 끝난 뒤의 파일
      assert.equal((await s.ask({ prompt: 'x' })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      writeLive(['claude'], {}, { running: [{ id: ROOM, run: 'run-0', cwd: roomDir, permission: 'edit' }] }) // 다른 실행
      assert.equal((await s.ask({ prompt: 'x' })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      writeLive(['claude'], {}, { at: Date.now() - core.LIVE_MAX_AGE_MS - 60_000 }) // 오래된 파일
      assert.equal((await s.ask({ prompt: 'x' })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      writeLive()
      const again = await s.ask({ prompt: 'x' })
      assert.ok(again.text.startsWith(`${helper.COLLAB_FAIL_MARK} ${failHead}`), again.text.slice(0, 80))
    } finally {
      writeLive()
      await s.close()
    }
  })

  await test('실행: Claude 방 쪽(ask_codex), Antigravity 는 설정에서 꺼져 있으면 빠짐', async () => {
    const s = startServer(env0({ AIHUB_COLLAB_HELPERS: 'codex,antigravity' }), 'claude')
    try {
      writeLive(['codex', 'antigravity'])
      const list = await s.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_codex']) // settings.json 이 없음 = Antigravity 꺼짐
      const agy = await s.ask({ prompt: 'x' }, 'ask_antigravity')
      assert.equal(agy.isError, true)
      assert.ok(agy.text.startsWith('[ask_antigravity 실패] Antigravity 도우미가 꺼져'), agy.text.slice(0, 80))
      const claude = await s.ask({ prompt: 'x' }, 'ask_claude')
      assert.equal(claude.text, `[ask_claude 실패] ${helper.COLLAB_TEXT.notAllowed}`)
      const codex = await s.ask({ prompt: 'x' }, 'ask_codex') // codex.exe 를 모름: 실패(한 번 셈)
      assert.equal(codex.isError, true)
      assert.ok(codex.text.startsWith('[ask_codex 실패] Codex(codex.exe)를 찾지 못했어요.'), codex.text.slice(0, 80))
    } finally {
      writeLive()
      await s.close()
    }
  })

  await test('실행: dev 모드 설명, 이상한 환경값이면 모두 거절', async () => {
    const dev = startServer(env0({ AIHUB_COLLAB_MODE: 'dev' }))
    try {
      const list = await dev.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude'])
      assert.match(list.tools[0].description, /may edit files/)
    } finally {
      await dev.close()
    }
    for (const env of [
      env0({ AIHUB_COLLAB_MODE: 'full' }),
      env0({ AIHUB_COLLAB_CWD: 'relative' }),
      env0({ AIHUB_COLLAB_CWD: join(tmp, 'missing') }),
      env0({ AIHUB_COLLAB_ROOM: '' }),
      env0({ AIHUB_COLLAB_RUN: '' }),
      env0({ AIHUB_COLLAB_HELPERS: 'codex' })
    ]) {
      const s = startServer(env)
      try {
        assert.deepEqual((await s.request('tools/list')).tools, [])
        const r = await s.ask({ prompt: 'x' })
        assert.equal(r.isError, true)
        assert.equal(r.text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      } finally {
        await s.close()
      }
    }
    // 도우미 안(깊이 1)에서는 방 모드여도 도구 없음
    const nested = startServer(env0({ AIHUB_SUBAGENT_DEPTH: '1' }))
    try {
      assert.deepEqual((await nested.request('tools/list')).tools, [])
    } finally {
      await nested.close()
    }
  })

  await test('실행: 방 환경값이 없으면 지금과 같음(표시 없는 실패 글, 한도 없음)', async () => {
    const s = startServer({})
    try {
      const list = await s.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude'])
      for (let i = 0; i < 4; i++) {
        const r = await s.ask({ prompt: 'x', cwd: otherDir }) // 폴더 제한 없음
        assert.equal(r.isError, true)
        assert.ok(r.text.startsWith(failHead), r.text.slice(0, 80))
      }
      const empty = await s.ask({ prompt: '' })
      assert.equal(empty.text, 'prompt is required.')
    } finally {
      await s.close()
    }
  })

  // ---------- 마이그레이션 ----------

  await test('마이그레이션 0024: 옛 협업 값을 넓히지 않고 옮김', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const dir = join(root, 'src', 'main', 'storage', 'migrations')
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort()
    assert.ok(files.includes('0024_cc_helpers.sql') && files.includes('0025_cc_helper_move.sql'))
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = OFF') // AI 회의 방(team_id)을 회의 표 없이 넣기
    const insert = (id, engine, permission, collab, team = null) => {
      db.prepare("INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, created_at, updated_at, team_id) VALUES (?, ?, 'n', 'c', 'default', ?, 1, 1, ?)")
        .run(id, engine, permission, team)
      db.prepare('UPDATE cc_rooms SET collab = ? WHERE id = ?').run(collab, id)
    }
    for (const f of files) {
      if (f === '0024_cc_helpers.sql') {
        insert('cx-review', 'codex', 'read', 'review')
        insert('cx-dev', 'codex', 'edit', 'dev')
        insert('cx-dev-read', 'codex', 'read', 'dev') // 쉬던 개발 맡기기: 살리지 않음
        insert('cx-off', 'codex', 'edit', 'off')
        insert('cl-on', 'claude', 'edit', 'on') // 잔여량 안내만: 도우미 권한은 생기지 않음
        insert('cl-off', 'claude', 'edit', 'off')
        insert('team', 'codex', 'edit', 'dev', 'team-1')
      }
      if (f === '0025_cc_helper_move.sql') {
        insert('cl-read', 'claude', 'read', 'off')
        insert('cl-team', 'claude', 'edit', 'off', 'team-2')
        insert('cl-has', 'claude', 'ask', 'off')
        db.prepare("UPDATE cc_rooms SET helpers = 'codex' WHERE id = 'cl-has'").run()
      }
      db.exec(readFileSync(join(dir, f), 'utf8'))
    }
    // 0025: 그때 있던, 옮길 수 있는 Claude 방만 표시
    const marks = Object.fromEntries(db.prepare("SELECT id, helper_move FROM cc_rooms WHERE engine = 'claude'").all().map((r) => [r.id, r.helper_move]))
    assert.deepEqual(marks, { 'cl-on': 1, 'cl-off': 1, 'cl-read': 0, 'cl-team': 0, 'cl-has': 0 })
    assert.deepEqual(db.prepare('SELECT * FROM cc_helper_move').all(), [])
    assert.throws(() => db.prepare('INSERT INTO cc_helper_move VALUES (2, 1, 0, 0, 0)').run()) // 한 줄만
    // 옮기기: 표시된 방만, 한 번만. 사람이 그 사이 도우미를 바꾼(표시가 지워진) 방은 건너뜀
    db.prepare("UPDATE cc_rooms SET helper_move = 0 WHERE id = 'cl-off'").run() // 사람이 방 설정을 저장함
    const moved = (permission) => core.movedHelpers(false, true, permission)
    const tx = (fn) => {
      db.exec('BEGIN')
      try {
        const r = fn()
        db.exec('COMMIT')
        return r
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    }
    assert.equal(tx(() => moveCore.moveHelpersIn(db, moved, { matched: true, templates: 2 }, 7)), 1)
    const helperOf = (id) => db.prepare('SELECT helpers, delegate, helper_move FROM cc_rooms WHERE id = ?').get(id)
    assert.deepEqual({ ...helperOf('cl-on') }, { helpers: 'codex', delegate: 'edit', helper_move: 0 })
    assert.deepEqual({ ...helperOf('cl-off') }, { helpers: '', delegate: 'advice', helper_move: 0 })
    assert.deepEqual({ ...helperOf('cl-read') }, { helpers: '', delegate: 'advice', helper_move: 0 })
    assert.deepEqual({ ...helperOf('cl-team') }, { helpers: '', delegate: 'advice', helper_move: 0 })
    // 사람이 옮겨진 도우미를 끈 뒤 다시 시작: 다시 켜지지 않음(완료 줄이 있음)
    db.prepare("UPDATE cc_rooms SET helpers = '' WHERE id = 'cl-on'").run()
    assert.equal(tx(() => moveCore.moveHelpersIn(db, moved, { matched: true, templates: 0 }, 8)), null)
    assert.equal(helperOf('cl-on').helpers, '')
    assert.deepEqual({ ...db.prepare('SELECT * FROM cc_helper_move').get() }, { id: 1, done_at: 7, matched: 1, rooms: 1, templates: 2 })
    // 완료 줄을 쓰다 실패하면 방 변경도 함께 되돌아감(한 트랜잭션)
    db.exec('DELETE FROM cc_helper_move')
    db.prepare("UPDATE cc_rooms SET helper_move = 1 WHERE id = 'cl-off'").run()
    const broken = { prepare: (sql) => (sql.startsWith('INSERT INTO cc_helper_move') ? { run: () => { throw new Error('disk') } } : db.prepare(sql)) }
    assert.throws(() => tx(() => moveCore.moveHelpersIn(broken, moved, { matched: true, templates: 0 }, 9)))
    assert.deepEqual({ ...helperOf('cl-off') }, { helpers: '', delegate: 'advice', helper_move: 1 })
    // 등록이 일치하지 않음(moved = null): 아무 방도 바꾸지 않고 끝 표시만
    assert.equal(tx(() => moveCore.moveHelpersIn(db, null, { matched: false, templates: 0 }, 10)), 0)
    assert.deepEqual({ ...helperOf('cl-off') }, { helpers: '', delegate: 'advice', helper_move: 0 })
    for (const id of ['cl-read', 'cl-team', 'cl-has']) db.prepare('DELETE FROM cc_rooms WHERE id = ?').run(id)
    db.prepare("UPDATE cc_rooms SET helpers = '', delegate = 'advice' WHERE engine = 'claude'").run()
    const rows = Object.fromEntries(db.prepare('SELECT id, helpers, delegate, quota_note FROM cc_rooms').all().map((r) => [r.id, [r.helpers, r.delegate, r.quota_note]]))
    assert.deepEqual(rows, {
      'cx-review': ['claude', 'advice', 0],
      'cx-dev': ['claude', 'edit', 0],
      'cx-dev-read': ['claude', 'advice', 0],
      'cx-off': ['', 'advice', 0],
      'cl-on': ['', 'advice', 1],
      'cl-off': ['', 'advice', 0],
      team: ['', 'advice', 0]
    })
    db.close()
  })

  await test('승인 카드 상세: 보내는 내용 전문(20,000자까지)과 수정 맡기기 여부', () => {
    const long = 'ㄱ'.repeat(25_000)
    const d = core.helperCardDetail({ prompt: long, cwd: subDir }, true, { cardEditYes: 'YES', cardEditNo: 'NO', cardPrompt: 'P', cardFolder: 'F' })
    assert.ok(d.startsWith('YES\n'))
    assert.ok(d.includes(`F: ${subDir}`))
    assert.ok(d.includes('P (25000자)'))
    assert.ok(d.includes('ㄱ'.repeat(core.HELPER_CARD_PROMPT_MAX)))
    assert.ok(!d.includes('ㄱ'.repeat(core.HELPER_CARD_PROMPT_MAX + 1)))
    assert.ok(d.includes('5000자 더 있음'))
    const short = core.helperCardDetail({ prompt: '검토해 줘' }, false)
    assert.match(short, /^수정 맡기기: 아니요/)
    assert.ok(short.endsWith('검토해 줘'))
    assert.equal(core.HELPER_CARD_PROMPT_MAX, 20_000)
  })

  await test('옛 서버(aihub-agents) 거절 규칙은 새 이름(aihub-room)에도, 허용·묻기는 옮기지 않음', () => {
    const rule = (action, tool) => ({ id: `r-${action}-${tool}`, tool, action })
    const ev = (rules, tool = 'mcp__aihub-room__ask_codex') => rulesMod.evaluateRules(rules, tool, { prompt: 'x' }, roomDir)
    assert.equal(rulesMod.legacyHelperTool('mcp__aihub-room__ask_codex'), 'mcp__aihub-agents__ask_codex')
    assert.equal(rulesMod.legacyHelperTool('mcp__aihub-roomx__ask_codex'), null)
    assert.equal(rulesMod.legacyHelperTool('Bash'), null)
    assert.equal(ev([rule('deny', 'mcp__aihub-agents__ask_codex')])?.action, 'deny')
    assert.equal(ev([rule('deny', 'mcp__aihub-agents__ask_codex')], 'mcp__aihub-room__ask_antigravity'), null) // 다른 도구
    assert.equal(ev([rule('allow', 'mcp__aihub-agents__ask_codex')]), null) // 허용은 안 옮김
    assert.equal(ev([rule('ask', 'mcp__aihub-agents__ask_codex')]), null)
    assert.equal(ev([rule('allow', 'mcp__aihub-room__ask_codex'), rule('deny', 'mcp__aihub-agents__ask_codex')])?.action, 'deny') // 거절이 먼저
    assert.equal(ev([rule('deny', 'mcp__aihub-room__ask_codex')])?.action, 'deny')
  })

  await test('템플릿: 폴더가 사라지면 도우미도 끔, 배열이 아닌 목록은 빈 목록, 옮기기는 helpers 칸 없는 옛 항목만', () => {
    const deps = { isDir: (p) => existsSync(p), model: () => ({ model: 'default', modelSlug: '', effort: 'default' }) }
    const tpl = (more) => tplCore.cleanTemplate({ name: 't', engine: 'claude', permission: 'edit', cwd: roomDir, helpers: ['codex'], delegate: 'edit', ...more }, 'id', deps)
    assert.deepEqual([tpl({}).t.helpers, tpl({}).t.delegate], [['codex'], 'edit'])
    const gone = tpl({ cwd: join(tmp, 'gone') })
    assert.deepEqual([gone.t.cwd, gone.t.helpers, gone.t.delegate], ['', [], 'advice'])
    assert.ok(gone.notes.some((x) => /도우미도 껐어요/.test(x)))
    const badPath = tpl({ cwd: 'relative\\x' })
    assert.deepEqual([badPath.t.helpers, badPath.t.delegate], [[], 'advice'])
    const text = tpl({ helpers: 'codex,antigravity' }) // 문자열 목록
    assert.deepEqual([text.t.helpers, text.t.delegate], [[], 'advice'])
    assert.ok(text.notes.some((x) => /형식이 맞지 않아/.test(x)))
    assert.deepEqual(tpl({ cwd: '' }).t.helpers, ['codex']) // 폴더 없는 템플릿은 그대로
    const moved = (permission) => core.movedHelpers(false, false, permission)
    const list = [
      { name: 'old', engine: 'claude', permission: 'ask' }, // helpers 칸 없음 = 옮김
      { name: 'off', engine: 'claude', permission: 'ask', helpers: [] }, // 사람이 고른 빈 목록 = 그대로
      { name: 'odd', engine: 'claude', permission: 'ask', helpers: 'codex' },
      { name: 'read', engine: 'claude', permission: 'read' },
      { name: 'cx', engine: 'codex', permission: 'edit' }
    ]
    const r = tplCore.withMovedHelpers(list, moved)
    assert.equal(r.n, 1)
    assert.deepEqual(r.list[0], { ...list[0], helpers: ['codex'], delegate: 'advice' })
    assert.deepEqual(r.list.slice(1), list.slice(1))
    assert.equal(tplCore.withMovedHelpers(r.list, moved).n, 0) // 다시 해도 바뀌지 않음
  })

  // ---------- Antigravity 방 도우미 ----------

  await test('Antigravity 방: --settings 문자열은 정해진 것과 글자 그대로 같을 때만', () => {
    const { agyRoomSettings, assertSafeAgyFlags, AGY_READ_ONLY_SETTINGS, AGY_READ_SETTINGS, AGY_EDIT_SETTINGS } = agyFlags
    // 도구 이름은 collabCore 와 같음
    for (const h of ['claude', 'codex']) assert.ok(agyRoomSettings('edit', [h]).includes(`mcp(${core.ROOM_SERVER}/${core.HELPER_TOOL[h]})`))
    assert.equal(agyRoomSettings('read', []), AGY_READ_ONLY_SETTINGS)
    assert.equal(agyRoomSettings('read', ['codex', 'claude', 'antigravity', 'x']),
      '{"agentMode":"","permissions":{"allow":["mcp(aihub-room/ask_claude)","mcp(aihub-room/ask_codex)"],"deny":["write_file(*)","command(*)"]}}')
    assert.equal(agyRoomSettings('edit', ['codex']), '{"permissions":{"allow":["mcp(aihub-room/ask_codex)"]}}')
    assert.equal(agyRoomSettings('edit', []), null)
    assert.equal(agyRoomSettings('edit', ['antigravity']), null) // 자기 자신은 없음
    assert.equal(AGY_READ_SETTINGS.length, 4)
    assert.equal(AGY_EDIT_SETTINGS.length, 3)
    for (const v of [...AGY_READ_SETTINGS, ...AGY_EDIT_SETTINGS]) assert.ok(!/\*\)"\]|aihub-room\/\*/.test(v.replace('write_file(*)', '').replace('command(*)', '')), v)
    // 통과
    for (const v of AGY_READ_SETTINGS) assertSafeAgyFlags(['--output-format', 'stream-json', '--settings', v])
    assertSafeAgyFlags(['--output-format', 'stream-json', '--mode', 'accept-edits'])
    for (const v of AGY_EDIT_SETTINGS) assertSafeAgyFlags(['--mode', 'accept-edits', '--settings', v, '--add-dir', roomDir])
    // 거절
    const both = AGY_READ_SETTINGS[3]
    for (const flags of [
      ['--mode', 'accept-edits', '--settings', both], // 읽기용 설정을 수정 허용과 섞음
      ['--settings', AGY_EDIT_SETTINGS[0]], // 수정 허용 설정만 (모드 없음 = agy 기본 auto)
      ['--settings', both.replace(',"deny"', ', "deny"')], // 공백 하나
      ['--settings', '{"agentMode":"","permissions":{"allow":["mcp(aihub-room/*)"],"deny":["write_file(*)","command(*)"]}}'],
      ['--mode', 'accept-edits', '--settings', '{"permissions":{"allow":["mcp(aihub-room/*)"]}}'],
      ['--mode', 'accept-edits', '--settings', '{"permissions":{"allow":["command(*)"]}}'],
      ['--mode', 'accept-edits', '--settings', '{"permissions":{"allow":["mcp(aihub-room/ask_codex)","mcp(aihub-room/ask_claude)"]}}'], // 순서 다름
      ['--settings', AGY_READ_ONLY_SETTINGS, '--settings', AGY_READ_ONLY_SETTINGS],
      ['--mode', 'accept-edits', '--mode', 'accept-edits'],
      ['--mode', 'auto'],
      ['--mode=accept-edits'],
      [`--settings=${AGY_READ_ONLY_SETTINGS}`],
      ['--output-format', 'json'],
      ['--settings', AGY_READ_ONLY_SETTINGS, '--dangerously-skip-permissions']
    ]) assert.throws(() => assertSafeAgyFlags(flags), JSON.stringify(flags))
  })

  const agyWant = agyReg.agyRoomEntry({ exe: 'C:\\Program Files\\AI Hub\\AI Hub.exe', script: 'C:\\Program Files\\AI Hub\\resources\\app.asar.unpacked\\resources\\aihub-agents-mcp.cjs' })
  // agy mcp add 가 실제로 쓰는 모양 (agy 1.6.1: args, command, disabled false, env)
  const agyFile = (entry, name = 'aihub-room', more = {}) => JSON.stringify({ mcpServers: { ...more, [name]: entry } }, null, 2)
  const agyAsWritten = (e = agyWant) => ({ args: [...e.args], command: e.command, disabled: false, env: { ...e.env } })

  await test('Antigravity 방: 등록 내용이 앱 것과 정확히 같을 때만 씀 (다르거나 못 읽으면 도우미 없음)', () => {
    const st = (text, record = null, win = true) => agyReg.agyRoomState(text, agyWant, record, win)
    assert.deepEqual(agyWant, { command: 'C:\\Program Files\\AI Hub\\AI Hub.exe', args: [agyWant.args[0], '--for', 'antigravity'], env: { ELECTRON_RUN_AS_NODE: '1' } })
    assert.equal(st(''), 'missing') // 파일 없음
    assert.equal(st('{\n  "mcpServers": {}\n}'), 'missing')
    assert.equal(st('{}'), 'missing')
    assert.equal(st(agyFile(agyAsWritten(), 'other')), 'missing')
    assert.equal(st(agyFile(agyAsWritten())), 'ours')
    const { disabled, ...noDisabled } = agyAsWritten()
    assert.equal(disabled, false)
    assert.equal(st(agyFile(noDisabled)), 'ours')
    assert.equal(st(agyFile({ ...agyAsWritten(), type: 'stdio' })), 'ours')
    // Windows: 대소문자·빗금은 같은 경로, 다른 OS 에서는 다름
    const lower = { ...agyAsWritten(), command: agyWant.command.toLowerCase().replace(/\\/g, '/') }
    assert.equal(st(agyFile(lower)), 'ours')
    assert.equal(st(agyFile(lower), null, false), 'foreign')
    assert.equal(st(agyFile({ ...agyAsWritten(), disabled: true })), 'disabled')
    // 읽기 실패·손상
    for (const bad of [null, '{', '[]', '"x"', '{"mcpServers":[]}', '{"mcpServers":"x"}']) assert.equal(st(bad), 'unsure', String(bad))
    // 다른 내용 = 손대지 않음
    for (const e of [
      { ...agyAsWritten(), cwd: 'C:\\x' },
      { ...agyAsWritten(), env: { ELECTRON_RUN_AS_NODE: '1', AIHUB_COLLAB_RUN: 'r' } },
      { ...agyAsWritten(), env: {} },
      { ...agyAsWritten(), args: [...agyWant.args, '--data', 'C:\\d'] },
      { ...agyAsWritten(), args: [agyWant.args[0], '--for', 'claude'] },
      { ...agyAsWritten(), command: 'C:\\other\\node.exe' },
      { ...agyAsWritten(), type: 'http' },
      { ...agyAsWritten(), disabled: 'no' },
      { serverUrl: 'https://example.com/mcp' },
      'x'
    ]) assert.equal(st(agyFile(e)), 'foreign', JSON.stringify(e))
    assert.equal(st(agyFile(agyAsWritten(), 'AIHUB-ROOM')), 'foreign') // 대소문자만 다른 이름
    assert.equal(st(agyFile(agyAsWritten(), 'aihub-room', { 'Aihub-Room': agyAsWritten() })), 'foreign') // 둘
    // 앱이 예전에 등록한 것(기록과 같음)이지만 앱 위치가 바뀜 = 안내만, 바꾸지 않음
    const old = agyReg.agyRoomEntry({ exe: 'D:\\Old\\AI Hub.exe', script: 'D:\\Old\\aihub-agents-mcp.cjs' })
    assert.equal(st(agyFile(agyAsWritten(old)), old), 'stale')
    assert.equal(st(agyFile({ ...agyAsWritten(old), disabled: true }), old), 'stale')
    assert.equal(st(agyFile(agyAsWritten(old))), 'foreign') // 기록 없으면 남의 것
    // 기록 파일
    const rec = agyReg.parseAgyRoomRecord(agyReg.agyRoomRecordText(agyWant))
    assert.deepEqual(rec, agyWant)
    for (const t of [null, '', '{', '{"version":2,"name":"aihub-room","entry":{}}', '{"version":1,"name":"x","entry":{"command":"a","args":[],"env":{}}}',
      '{"version":1,"name":"aihub-room","entry":{"command":"a","args":[1],"env":{}}}']) assert.equal(agyReg.parseAgyRoomRecord(t), null, String(t))
    // 작업 폴더의 .agents/mcp_config.json
    assert.equal(agyReg.agyWorkspaceTaken(''), false)
    assert.equal(agyReg.agyWorkspaceTaken('{"mcpServers":{"other":{}}}'), false)
    assert.equal(agyReg.agyWorkspaceTaken('{"mcpServers":{"AIHub-Room":{}}}'), true)
    for (const bad of [null, '{', '[]', '{"mcpServers":1}']) assert.equal(agyReg.agyWorkspaceTaken(bad), true, String(bad))
  })

  await test('Antigravity 방: agy mcp add 인자, 도우미 없는 실행의 환경 변수', () => {
    const c = mcpCore.buildAgyAdd(agyReg.agyRoomAddSpec(agyWant))
    assert.deepEqual(c.args, ['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', 'aihub-room', '--', agyWant.command, agyWant.args[0], '--for', 'antigravity'])
    // 도우미 없음 = 협업 값이 하나도 없음 (밖에서 들어온 값도 지움, 대소문자 무관)
    const base = { PATH: 'p', aihub_collab_run: 'x', AIHUB_COLLAB_ROOM: 'y', AIHUB_COLLAB_DATA: 'z', CLAUDECODE: '1', claude_code_entrypoint: 'e', ELSE: 'k' }
    assert.deepEqual(agyReg.agyChildEnv(base, null), { PATH: 'p', ELSE: 'k', NO_COLOR: '1' })
    assert.deepEqual(agyReg.agyChildEnv(base, { room: 'r1', run: 'u1', data: dataDir }),
      { PATH: 'p', ELSE: 'k', NO_COLOR: '1', AIHUB_COLLAB_ROOM: 'r1', AIHUB_COLLAB_RUN: 'u1', AIHUB_COLLAB_DATA: dataDir })
    assert.deepEqual(Object.values(agyReg.AGY_COLLAB_ENV), ['AIHUB_COLLAB_ROOM', 'AIHUB_COLLAB_RUN', 'AIHUB_COLLAB_DATA'])
    // 기본 설정 파일의 안내 문구
    const d = JSON.parse(readFileSync(join(root, 'config', 'subagents.default.json'), 'utf8'))
    for (const k of ['agyRoomNote', 'agyRegistered', 'agyRegFailed', 'agyRegForeign', 'agyRegStale', 'agyRegDisabled', 'agyRegUnsure', 'agyRegWorkspace']) {
      assert.equal(typeof d.text[k], 'string', k)
    }
    assert.match(d.text.agyRegistered, /도구 → 양쪽 비교/)
  })

  await test('Antigravity 쪽 스크립트: 방 설정은 rooms.live.json 에서 (순수)', () => {
    const base = helper.agyCollabBase({ AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: dataDir })
    assert.deepEqual(base, { room: ROOM, run: RUN, data: dataDir })
    assert.equal(helper.agyCollabBase({}), null)
    for (const bad of [
      { AIHUB_COLLAB_ROOM: ROOM }, { AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: dataDir }, { AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN },
      { AIHUB_COLLAB_ROOM: 'a b', AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: dataDir },
      { AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: 'relative' },
      { AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: join(tmp, 'missing') }
    ]) assert.deepEqual(helper.agyCollabBase(bad), { error: true }, JSON.stringify(bad))
    const now = Date.now()
    const live = (run = {}, room = {}, top = {}) => ({
      version: core.LIVE_VERSION, at: now,
      rooms: [{ id: ROOM, cwd: roomDir, permission: 'read', helpers: ['claude', 'codex'], delegate: 'advice', ...room }],
      running: [{ id: ROOM, run: RUN, cwd: roomDir, permission: 'read', mode: 'review', max: 2, helpers: ['claude', 'codex'], ...run }],
      ...top
    })
    assert.deepEqual(helper.agyCollabFrom(base, live(), now),
      { mode: 'review', cwd: roomDir, max: 2, room: ROOM, run: RUN, helpers: ['claude', 'codex'], tools: ['ask_claude', 'ask_codex'] })
    // 실행이 받은 도우미 ∩ 방이 지금 고른 도우미 (Antigravity 는 늘 빠짐)
    assert.deepEqual(helper.agyCollabFrom(base, live({ helpers: ['codex', 'antigravity'] }), now).tools, ['ask_codex'])
    assert.deepEqual(helper.agyCollabFrom(base, live({}, { helpers: ['claude', 'antigravity'] }), now).tools, ['ask_claude'])
    for (const [why, l] of [
      ['파일 없음', null],
      ['옛 버전', live({}, {}, { version: 1 })],
      ['오래됨', live({}, {}, { at: now - core.LIVE_MAX_AGE_MS - 1000 })],
      ['실행 끝남', live({}, {}, { running: [] })],
      ['다른 실행', live({ run: 'run-0' })],
      ['도우미 없이 시작한 실행', live({ mode: undefined, max: undefined, helpers: undefined })],
      ['한도 이상', live({ max: 11 })],
      ['모드 이상', live({ mode: 'full' })],
      ['방이 도우미를 끔', live({}, { helpers: [] })],
      ['방 없음', live({}, {}, { rooms: [] })],
      ['폴더 없음', live({}, { cwd: join(tmp, 'missing') })],
      ['실행이 다른 폴더에서 시작', live({ cwd: tmp })],
      ['실행 폴더 없음', live({ cwd: undefined })]
    ]) assert.equal(helper.agyCollabFrom(base, l, now), null, why)
    assert.equal(helper.agyCollabFrom({ error: true }, live(), now), null)
    assert.equal(helper.agyCollabFrom(null, live(), now), null)
    assert.deepEqual(helper.toolNames('antigravity', 0, true, null), []) // 앱 밖: 도구 없음
    assert.deepEqual(helper.toolNames('antigravity', 1, false, ['ask_claude']), []) // 도우미 안
  })

  {
    const agyArgs = [SCRIPT, '--for', 'antigravity']
    const agyEnv = (more = {}) => ({ AIHUB_COLLAB_ROOM: ROOM, AIHUB_COLLAB_RUN: RUN, AIHUB_COLLAB_DATA: dataDir, ...more })
    const writeAgyLive = (run = {}, room = {}, top = {}) =>
      writeFileSync(liveFile, JSON.stringify({
        version: core.LIVE_VERSION, at: Date.now(),
        rooms: [{ id: ROOM, cwd: roomDir, permission: 'edit', helpers: ['claude', 'codex'], delegate: 'advice', ...room }],
        running: [{ id: ROOM, run: RUN, cwd: roomDir, permission: 'edit', mode: 'review', max: 2, helpers: ['claude', 'codex'], ...run }],
        ...top
      }))
    const refused = (t) => `[${t} 실패] ${helper.COLLAB_TEXT.notAllowed}`

    await test('실행: Antigravity 쪽은 앱이 준 실행 값이 없으면 도구 0개 (터미널 agy)', async () => {
      writeAgyLive()
      for (const env of [{}, { AIHUB_COLLAB_ROOM: ROOM }, agyEnv({ AIHUB_COLLAB_RUN: undefined }), agyEnv({ AIHUB_COLLAB_DATA: 'x' }), agyEnv({ AIHUB_SUBAGENT_DEPTH: '1' })]) {
        for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k]
        const s = startServer(env, 'antigravity', agyArgs)
        try {
          assert.deepEqual((await s.request('tools/list')).tools, [], JSON.stringify(env))
          const r = await s.ask({ prompt: 'x' }, 'ask_claude')
          assert.equal(r.isError, true)
        } finally {
          await s.close()
        }
      }
      // --data 를 붙여도 Antigravity 쪽은 환경 값만 씀
      const s = startServer({}, 'antigravity', [...agyArgs, '--data', dataDir])
      try {
        assert.deepEqual((await s.request('tools/list')).tools, [])
      } finally {
        await s.close()
      }
    })

    await test('실행: Antigravity 쪽 도구는 rooms.live.json 의 이 실행 기준, 실행이 끝나면 거절', async () => {
      writeAgyLive()
      const s = startServer(agyEnv(), 'antigravity', agyArgs)
      try {
        const list = await s.request('tools/list')
        assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude', 'ask_codex'])
        assert.match(list.tools[0].description, /Read-only/)
        assert.match(list.tools[0].description, /at most 2 answers/)
        assert.equal((await s.ask({ prompt: 'x' }, 'ask_antigravity')).text, refused('ask_antigravity')) // 자기 자신 없음
        assert.equal((await s.ask({ prompt: 'x', cwd: otherDir })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.outside}`)
        const first = await s.ask({ prompt: 'x' }) // 가짜 claude: 실패한 실행 (한 번 셈)
        assert.ok(first.text.startsWith(`${helper.COLLAB_FAIL_MARK} ${failHead}`), first.text.slice(0, 80))
        writeAgyLive({}, {}, { running: [] }) // 실행이 끝남
        assert.equal((await s.ask({ prompt: 'x' })).text, refused('ask_claude'))
        writeAgyLive({ run: 'run-0' }) // 다른 실행 (취소 뒤 새 실행)
        assert.equal((await s.ask({ prompt: 'x' })).text, refused('ask_claude'))
        writeAgyLive({}, { helpers: ['codex'] }) // 방에서 Claude 를 끔
        assert.equal((await s.ask({ prompt: 'x' })).text, refused('ask_claude'))
        rmSync(liveFile)
        assert.equal((await s.ask({ prompt: 'x' })).text, refused('ask_claude'))
        assert.deepEqual((await s.request('tools/list')).tools, [])
        writeAgyLive()
        const second = await s.ask({ prompt: 'x', cwd: subDir })
        assert.ok(second.text.startsWith(`${helper.COLLAB_FAIL_MARK} ${failHead}`), second.text.slice(0, 80))
        await s.ask({ prompt: 'x' })
        assert.equal((await s.ask({ prompt: 'x' })).text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.failing(3)}`)
      } finally {
        writeAgyLive()
        await s.close()
      }
    })

    await test('실행: Antigravity 쪽 수정 맡기기는 방·실행이 수정 허용일 때만, 두 방·두 프로필은 각자', async () => {
      writeAgyLive({ mode: 'dev' }, { delegate: 'edit' })
      const dev = startServer(agyEnv(), 'antigravity', agyArgs)
      try {
        assert.match((await dev.request('tools/list')).tools[0].description, /may edit files/)
      } finally {
        await dev.close()
      }
      // 두 방이 동시에: 각 서버는 자기 실행만 봄
      writeFileSync(liveFile, JSON.stringify({
        version: core.LIVE_VERSION, at: Date.now(),
        rooms: [
          { id: ROOM, cwd: roomDir, permission: 'read', helpers: ['claude'], delegate: 'advice' },
          { id: 'room-2', cwd: otherDir, permission: 'read', helpers: ['codex'], delegate: 'advice' }
        ],
        running: [
          { id: ROOM, run: RUN, cwd: roomDir, permission: 'read', mode: 'review', max: 3, helpers: ['claude'] },
          { id: 'room-2', run: 'run-2', cwd: otherDir, permission: 'read', mode: 'review', max: 3, helpers: ['codex'] }
        ]
      }))
      const a = startServer(agyEnv(), 'antigravity', agyArgs)
      const b = startServer(agyEnv({ AIHUB_COLLAB_ROOM: 'room-2', AIHUB_COLLAB_RUN: 'run-2' }), 'antigravity', agyArgs)
      const mixed = startServer(agyEnv({ AIHUB_COLLAB_RUN: 'run-2' }), 'antigravity', agyArgs) // 다른 방의 실행 id
      // 다른 프로필(다른 데이터 폴더): 그쪽 rooms.live.json 에는 이 실행이 없음
      const otherData = join(tmp, 'data-test-profile')
      mkdirSync(otherData, { recursive: true })
      const other = startServer(agyEnv({ AIHUB_COLLAB_DATA: otherData }), 'antigravity', agyArgs)
      try {
        assert.deepEqual((await a.request('tools/list')).tools.map((t) => t.name), ['ask_claude'])
        assert.deepEqual((await b.request('tools/list')).tools.map((t) => t.name), ['ask_codex'])
        assert.deepEqual((await mixed.request('tools/list')).tools, [])
        assert.deepEqual((await other.request('tools/list')).tools, [])
      } finally {
        await Promise.all([a.close(), b.close(), mixed.close(), other.close()])
        writeLive()
      }
    })
  }

  await test('기본 설정 파일의 한도와 화면 문구', () => {
    const d = JSON.parse(readFileSync(join(root, 'config', 'subagents.default.json'), 'utf8'))
    assert.deepEqual([d.collabMaxCalls, core.COLLAB_MAX_DEFAULT, helper.COLLAB_MAX_DEFAULT], [8, 8, 8])
    for (const k of ['helpersTitle', 'agyReadOnly', 'agyOff', 'delegateTitle', 'delegateAdvice', 'delegateEdit', 'delegateEditOff', 'sendNote', 'quotaNote', 'cardReason', 'cardEditYes', 'cardEditNo', 'cardPrompt', 'cardFolder']) {
      assert.equal(typeof d.text[k], 'string', k)
    }
    const r = JSON.parse(readFileSync(join(root, 'config', 'review.default.json'), 'utf8'))
    for (const k of ['separate', 'ownModel', 'followHelper']) assert.equal(typeof r.text[k], 'string', k)
    assert.match(r.text.separate, /건너뛰어요/) // 도우미에게 이미 물어본 턴은 검토 생략(실제 동작)
  })
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${n}개 통과`)

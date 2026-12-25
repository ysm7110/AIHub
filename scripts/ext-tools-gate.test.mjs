// 외부 도구 연동(1단계 가) 시험, 앱·Unity·AI 호출 없이: node scripts/ext-tools-gate.test.mjs (Node 22.18+)
// 판정·표·값 검사·잠금·실행 직전 재검사·규칙 순서, 그리고 창구 + 파이프 + 전달 프로그램을 이은 흐름(가짜 Unity)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const gate = await import('../src/main/extTools/gateCore.ts')
const tool = await import('../src/main/extTools/servers/toolCore.ts')
const unity = await import('../src/main/extTools/servers/unityCore.ts')
const srv = await import('../src/main/extTools/serverCore.ts')
const wire = await import('../src/main/extTools/wire.ts')
const { ExtHub, MAX_AT_ONCE, SEND_BY_MS, CHANGE_MS } = await import('../src/main/extTools/hub.ts')
const { ExtPipe } = await import('../src/main/extTools/pipe.ts')
const { UnityLink } = await import('../src/main/extTools/servers/unityLink.ts')
const { StdioClient } = await import('../src/main/extTools/servers/stdioClient.ts')
const collab = await import('../src/main/codex/collabCore.ts')
const wr = await import('../src/main/claudeCode/workroomCore.ts')
hooks.deregister()

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(root, 'resources', 'aihub-tools-mcp.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log(`ok - ${name}`)
}
const def = (name) => unity.UNITY_TOOLS.find((t) => t.name === name)

// ---------- 어떤 실행이 받나 / 권한 ----------
await test('사람이 보낸 일반 Claude·Codex 방 실행만', () => {
  const ok = { engine: 'claude', human: true, appMade: false, scheduled: false, claudeReviewOnce: false, compacting: false, keepAlive: false, teamRoom: false, compareRoom: false }
  assert.equal(gate.extRunOk(ok), true)
  assert.equal(gate.extRunOk({ ...ok, engine: 'codex' }), true)
  assert.equal(gate.extRunOk({ ...ok, engine: 'antigravity' }), false)
  assert.equal(gate.extRunOk({ ...ok, human: false }), false)
  for (const k of ['appMade', 'scheduled', 'claudeReviewOnce', 'compacting', 'keepAlive', 'teamRoom', 'compareRoom']) assert.equal(gate.extRunOk({ ...ok, [k]: true }), false, k)
})

const NOW = { on: true, blocked: false, permission: 'ask', planMode: false }
const live = (over = {}, now = {}) => ({ live: true, ceiling: 'ask', sameProject: true, ...over, now: { ...NOW, ...now } })
await test('권한: 읽기 방·계획 모드는 보기만, 자동 수정 방도 매번 묻기', () => {
  assert.equal(gate.accessOf(NOW), 'ask')
  assert.equal(gate.accessOf({ ...NOW, permission: 'edit' }), 'ask')
  assert.equal(gate.accessOf({ ...NOW, permission: 'read' }), 'read')
  assert.equal(gate.accessOf({ ...NOW, planMode: true }), 'read')
  assert.equal(gate.accessOf({ ...NOW, on: false }), 'none')
  assert.equal(gate.accessOf({ ...NOW, blocked: true }), 'none')
})
await test('거절 사유: 그 순간의 상태로', () => {
  assert.equal(gate.refusal(live(), 'change'), null)
  assert.equal(gate.refusal(live({}, { permission: 'read' }), 'change'), 'read-only')
  assert.equal(gate.refusal(live({}, { permission: 'read' }), 'read'), null)
  assert.equal(gate.refusal(live({ ceiling: 'read' }), 'change'), 'read-only') // 실행 중에 권한을 올려도 다음 메시지부터
  assert.equal(gate.refusal(live({ live: false }), 'read'), 'ended')
  assert.equal(gate.refusal(live({ sameProject: false }), 'read'), 'project')
  assert.equal(gate.refusal(live({}, { on: false }), 'read'), 'off')
  assert.equal(gate.refusal(live({}, { on: false, blocked: true }), 'read'), 'blocked')
})

// ---------- 값 검사 ----------
await test('도구 8개: 보기 6, 바꾸기 2, C# 실행·지우기·저장은 없음', () => {
  assert.deepEqual(unity.UNITY_TOOLS.filter((t) => t.kind === 'change').map((t) => t.name), ['gameobject_create', 'gameobject_set_transform'])
  assert.equal(unity.UNITY_TOOLS.length, 8)
  assert.ok(!unity.UNITY_TOOLS.some((t) => /execute|delete|remove|save|package|job|script/i.test(t.name)))
})
const check = (name, args) => tool.checkArgs(def(name), args)
await test('값: 모르는 키·모양·길이·숫자', () => {
  assert.equal(check('gameobject_create', { name: '상자', primitive: 'cube' }).ok, true)
  assert.equal(check('gameobject_create', {}).ok, false)
  assert.equal(check('gameobject_create', { name: 'a', extra: 1 }).ok, false)
  assert.equal(check('gameobject_create', JSON.parse('{"name":"a","__proto__":{"x":1}}')).ok, false)
  assert.equal(check('gameobject_create', { name: 'a', primitive: 'torus' }).ok, false)
  assert.equal(check('gameobject_create', { name: 'a'.repeat(101) }).ok, false)
  assert.equal(check('gameobject_create', { name: 'a\u202eb' }).ok, false)
  assert.equal(check('gameobject_create', { name: 'a\nb' }).ok, false)
  assert.equal(check('gameobject_create', { name: 'a/b' }).ok, false)
  assert.equal(check('gameobject_create', { name: 5 }).ok, false)
  assert.equal(check('gameobject_create', [1]).ok, false)
  const p = (position) => check('gameobject_set_transform', { target: '/A', position }).ok
  assert.equal(p([0, 1.5, -2]), true)
  for (const bad of [[0, 1], [0, 1, 2, 3], [0, 1, NaN], [0, 1, Infinity], [0, 1, '2'], [0, 1, 1e9], '1,2,3', null]) assert.equal(p(bad), false, JSON.stringify(bad))
  assert.equal(check('gameobject_set_transform', { target: '/A' }).ok, false)
})
await test('값: 에셋·파일은 가리킬 수 없음', () => {
  const t = (target) => check('gameobject_set_transform', { target, scale: [1, 1, 1] }).ok
  assert.equal(t('/Root/Child'), true)
  assert.equal(t(`GlobalObjectId_V1-2-${'0'.repeat(32)}-12-0`), true)
  for (const bad of [`GlobalObjectId_V1-1-${'0'.repeat(32)}-12-0`, `GlobalObjectId_V1-3-${'0'.repeat(32)}-12-0`, 'Assets/A.prefab', '/Assets/A.prefab', '/packages/x', '//A', '/A/../B', '-1234', 'C:\\x']) {
    assert.equal(t(bad), false, bad)
  }
  assert.equal(check('component_get_properties', { target: '-1234', type: 'Transform' }).ok, true)
})
await test('검사한 값은 고정된 사본', () => {
  const pos = [1, 2, 3]
  const r = check('gameobject_set_transform', { target: '/A', position: pos })
  pos[0] = 99
  assert.deepEqual([...r.args.position], [1, 2, 3])
  assert.throws(() => (r.args.target = '/B'))
  assert.throws(() => r.args.position.push(4))
})
await test('카드 값: 한국어 이름표와 고정한 값', () => {
  const r = check('gameobject_create', { primitive: 'cube', name: '상자' })
  assert.deepEqual(tool.cardValues(def('gameobject_create'), r.args, unity.unityWord), [
    { label: '이름', value: '상자' },
    { label: '모양', value: '정육면체 (cube)' }
  ])
})
/** 서버가 주는 도구 모양(우리가 아는 그대로) */
const serverTool = (d, annotations = { readOnlyHint: d.kind === 'read', destructiveHint: false }) => {
  const s = tool.inputSchema(d)
  return { name: d.name, inputSchema: { type: 'object', properties: s.properties, ...(d.serverRequired.length ? { required: [...d.serverRequired] } : {}) }, annotations }
}
await test('서버 표시: 더 엄한 쪽, 모양이 다르면 뺌', () => {
  for (const d of unity.UNITY_TOOLS) assert.equal(tool.serverVerdict(d, serverTool(d)), d.kind, d.name)
  assert.equal(tool.serverVerdict(def('console_get'), serverTool(def('console_get'), {})), 'change')
  assert.equal(tool.serverVerdict(def('gameobject_create'), serverTool(def('gameobject_create'), { readOnlyHint: true })), 'change')
  assert.equal(tool.serverVerdict(def('gameobject_create'), serverTool(def('gameobject_create'), { destructiveHint: true })), null)
  const more = serverTool(def('gameobject_create'))
  more.inputSchema.properties = { ...more.inputSchema.properties, code: { type: 'string' } }
  assert.equal(tool.serverVerdict(def('gameobject_create'), more), null)
  assert.equal(tool.serverVerdict(def('gameobject_create'), undefined), null)
})

// ---------- 표 · 잠금 ----------
await test('표: 한 번만, 2분, 실행이 끝나면 버림', () => {
  const t = new gate.Tickets()
  const a = t.issue({ runId: 'r1' }, 0)
  assert.match(a, gate.TICKET_RE)
  assert.equal(t.redeem('x', 1), null)
  assert.equal(t.redeem(a, 1).runId, 'r1')
  assert.equal(t.redeem(a, 2), null)
  assert.equal(t.redeem(t.issue({ runId: 'r1' }, 0), gate.TICKET_MS), null)
  const c = t.issue({ runId: 'r2' }, 0)
  t.revoke('r2')
  assert.equal(t.redeem(c, 1), null)
  assert.equal(t.size, 0)
})
await test('잠금: 먼저 요청한 실행만, 카드까지 못 간 요청은 돌려줌', () => {
  const l = new gate.Locks()
  const a = { runId: 'a', roomId: 'A', roomName: '가' }
  const b = { runId: 'b', roomId: 'B', roomName: '나' }
  assert.equal(l.claim('p', a).ok, true)
  assert.equal(l.claim('p', b).by.roomName, '가')
  l.leave('p', 'a')
  assert.equal(l.holder('p'), null)
  assert.equal(l.claim('p', b).ok, true) // 풀렸음
  l.cardShown('p', 'b')
  l.leave('p', 'b')
  assert.equal(l.claim('p', a).ok, false) // 카드가 나온 실행은 끝날 때까지
  l.runEnded('b')
  assert.equal(l.claim('p', a).ok, true)
})
await test('잠금: 보낸 변경의 결과가 정해질 때까지 유지, 모르면 새로 읽은 뒤에만, 영원히 남지 않음', () => {
  const l = new gate.Locks()
  const who = (x) => ({ runId: x, roomId: x, roomName: x })
  l.claim('p', who('a'))
  assert.equal(l.sending('p', 'a'), true)
  l.runEnded('a')
  l.leave('p', 'a')
  assert.equal(l.claim('p', who('b')).ok, false)
  assert.equal(l.holder('p').runId, 'a')
  const early = l.mark()
  l.settled('p', 'a', false)
  assert.equal(l.holder('p'), null) // 아무도 막지 않음 …
  assert.equal(l.claim('p', who('b')).ok, true)
  assert.equal(l.sending('p', 'b'), false) // … 하지만 상태를 읽기 전에는 못 보냄
  l.stateRead('p', 'b', early) // 그 전에 시작한 읽기는 증거가 아님
  assert.equal(l.sending('p', 'b'), false)
  l.leave('p', 'b') // 읽지 못하고 끝남: '모름'은 다음 실행으로 넘어감
  assert.equal(l.claim('p', who('c')).ok, true)
  assert.equal(l.sending('p', 'c'), false)
  l.stateRead('p', 'c', l.mark())
  assert.equal(l.sending('p', 'c'), true)
  l.settled('p', 'c', true)
  l.leave('p', 'c')
  l.runEnded('c')
  assert.equal(l.holder('p'), null)
})
await test('프로젝트 이름: 구분자·끝 빗금·대소문자 무시', () => {
  assert.equal(gate.projectKey('C:\\Work\\Game\\'), gate.projectKey('c:/work/game'))
  assert.notEqual(gate.projectKey('C:/Work/Game'), gate.projectKey('C:/Work/Game2'))
})

// ---------- Unity 답 ----------
const STATE = { status: 'ready', projectPath: root, compiling: false, domainReloadInProgress: false, playMode: 'stopped', codeLoadCount: 3, sceneDirty: false }
await test('에디터 상태: 재생·컴파일 중이면 바꾸지 않음, 못 읽으면 없음', () => {
  const s = (o) => unity.parseState(JSON.stringify({ ...STATE, ...o }))
  assert.equal(unity.busyText(s({})), '')
  for (const o of [{ playMode: 'playing' }, { playMode: 'paused' }, { compiling: true }, { domainReloadInProgress: true }, { status: 'busy' }, { codeLoadCount: undefined }, { codeLoadCount: '3' }, { sceneDirty: undefined }, { sceneDirty: 'no' }]) assert.notEqual(unity.busyText(s(o)), '')
  assert.equal(s({ projectPath: '' }), null)
  assert.equal(s({ compiling: 'no' }), null)
  assert.equal(unity.parseState('oops'), null)
  assert.equal(unity.parseScenes('[]'), null)
  assert.equal(unity.parseScenes(JSON.stringify([{ name: 'A', path: 'Assets/A.unity', isActive: true }])).label, 'Assets/A.unity')
})

// ---------- 창구를 돌아가는 길 ----------
await test('unity command / mcp 는 막고 status · --version 은 둠', () => {
  for (const c of [
    'unity command gameobject_create --name A',
    'unity.exe mcp',
    '& "C:\\Program Files\\Unity\\unity.exe" command x',
    'cd a && unity --project-path "C:/x" command x',
    'unity `\n command x',
    "un'ity' command x",
    'unity cmd x',
    'echo a; unity shell',
    'unity --project-path "C:\\My Games\\Big Game" command x',
    "unity --project-path 'C:/My Games/Big Game' --port 7801 mcp",
    'cmd /c "unity mcp"',
    'powershell -Command "unity command x"',
    'Start-Process unity -ArgumentList "command x"'
  ]) assert.equal(unity.drivesUnity(c), true, c)
  for (const c of ['unity status', 'unity --version', 'unity status --project-path C:/x', 'npm run unity-build', 'cd unity && command -v git', 'ls Assets', 'git commit -m "unity command 정리"']) assert.equal(unity.drivesUnity(c), false, c)
  assert.equal(unity.unityUse('unity status --project-path "C:/My Games/A"'), 'safe')
  for (const c of ['unity open C:/x', 'unity', 'unity --project-path "C:/My Games/A" something']) assert.equal(unity.unityUse(c), 'unsure', c) // 예전 허용 규칙으로는 안 지나감
  for (const c of ['cd unity', 'ls ./unity', 'npm test']) assert.equal(unity.unityUse(c), null, c)
})
await test('직접 등록한 unity mcp: 이름이 달라도 명령·인자로 찾음', () => {
  assert.equal(unity.isUnityMcp('unity', ['mcp']), true)
  assert.equal(unity.isUnityMcp('C:\\Program Files\\U\\unity.exe', ['--project-path', 'x', 'mcp']), true)
  assert.equal(unity.isUnityMcp('cmd', ['/c', 'unity mcp']), true)
  assert.equal(unity.isUnityMcp('node', ['unity-helper.js', 'mcp']), false)
  assert.equal(unity.isUnityMcp('unity', ['status']), false)
  assert.equal(unity.isUnityMcp(undefined, undefined), false)
})
await test('Claude 설정: 이 폴더에 닿는 등록만 끔', () => {
  const direct = { command: 'unity', args: ['mcp'] }
  const main = { mcpServers: { game: direct, other: { command: 'node', args: [] } }, projects: { '/w/a': { mcpServers: { here: direct } }, '/w/b': { mcpServers: { there: direct } } } }
  const d = gate.claudeDirect(main, [{ mcpServers: { file: direct } }], '/w/a/sub', false, unity.isUnityMcp, srv.EXT_SERVER)
  assert.deepEqual(d, { off: ['game', 'file', 'here'], sure: true, taken: false, oursOff: false })
  assert.equal(gate.claudeDirect({}, [], '/w/a', true, unity.isUnityMcp, srv.EXT_SERVER).sure, false)
  assert.equal(gate.claudeDirect({ mcpServers: { 'aihub-tools': {} } }, [], '/w', false, unity.isUnityMcp, srv.EXT_SERVER).taken, true)
  assert.equal(gate.claudeServerPart('my unity.x'), 'my_unity_x')
})
await test('Codex 설정: 확실히 못 끄면 sure=false', () => {
  const c = (user, project = []) => gate.codexDirect(user, project, false, unity.isUnityMcp, srv.EXT_SERVER)
  const reg = (name) => `[mcp_servers.${name}]\ncommand = "unity"\nargs = ["mcp"]\n`
  assert.deepEqual(c(reg('game')), { off: ['game'], sure: true, taken: false, oursOff: false })
  assert.equal(c(`${reg('game')}enabled = false\n`).off.length, 0)
  assert.equal(c(reg('"내 유니티"')).sure, false)
  assert.equal(c('', [reg('game')]).sure, false)
  assert.equal(c(reg('game'), [reg('game')]).sure, true)
  assert.equal(c('[[[').sure, false)
  assert.equal(c('[mcp_servers.aihub-tools]\ncommand = "x"\n').oursOff, true)
  assert.deepEqual(c('[mcp_servers.x]\ncommand = "node"\nenv_vars = ["AIHUB_EXT_TOKEN"]\n').off, ['x']) // 우리 표를 달라는 서버
  assert.equal(c('', ['[mcp_servers.x]\ncommand = "node"\nenv_vars = [{ name = "AIHUB_EXT_PIPE" }]\n']).sure, false)
  const p = c('', ['[mcp_servers.aihub-tools]\ncommand = "x"\n'])
  assert.deepEqual([p.taken, p.oursOff], [true, false])
})

// ---------- Claude / Codex 에 넘기는 모양 ----------
const PATHS = { exe: process.execPath, script: SCRIPT }
const SECRET = { pipe: 'pipe-x', ticket: 'a'.repeat(64) }
const names = unity.UNITY_TOOLS.map((t) => t.name)
await test('Claude 도구 판정: 이 실행의 도구 + 앱이 넘긴 서버만', () => {
  const mine = srv.extToolNames(names)
  const ours = { name: 'aihub-tools', source: 'dynamic' }
  assert.equal(srv.extToolDecision(mine[0], mine, ours), 'ask')
  assert.equal(srv.extToolDecision(mine[0], mine, { ...ours, source: 'user' }), 'deny')
  assert.equal(srv.extToolDecision(mine[0], mine, undefined), 'deny')
  assert.equal(srv.extToolDecision(mine[0], null, ours), 'deny')
  assert.equal(srv.extToolDecision('mcp__aihub-tools__execute_csharp', mine, ours), 'deny')
  assert.equal(srv.extToolDecision('mcp__aihub-tools-x__a', mine, ours), null)
  assert.equal(srv.extToolDecision('Bash', mine, undefined), null)
})
await test('Claude 서버 검사: 정확히 그 모양만, 방 도우미와 따로', () => {
  const s = srv.claudeExtServer(PATHS, SECRET)
  const ok = (servers, want = { paths: PATHS, tools: names }) => collab.claudeMcpProblem(servers, root, 'read', want)
  assert.ok(ok({ 'aihub-tools': s }, null)) // 이번 실행에 주기로 한 적이 없음
  assert.ok(ok({ 'aihub-tools': s }, { paths: { ...PATHS, exe: join(root, 'other.exe') }, tools: names }))
  assert.equal(ok({ 'aihub-tools': s }), null)
  assert.equal(ok(undefined), null)
  for (const bad of [{ ...s, command: 'node' }, { ...s, args: [SCRIPT, 'x'] }, { ...s, env: { ...s.env, X: '1' } }, { ...s, timeout: 1 }, { ...s, alwaysLoad: true }]) assert.ok(ok({ 'aihub-tools': bad }))
  assert.ok(ok({ 'aihub-tools': s, extra: s }))
  assert.ok(ok({}))
})
await test('Codex 서버 검사: 도구마다 approve 만, 표는 설정(명령줄)에 없음', () => {
  const s = srv.codexExtServer(PATHS, names)
  assert.ok(!JSON.stringify(s).includes(SECRET.ticket) && !JSON.stringify(s).includes(SECRET.pipe))
  const cfg = collab.mergeCodexConfig(undefined, undefined, undefined, { server: s, off: ['game'] })
  assert.deepEqual(cfg, { shell_environment_policy: { set: { AIHUB_EXT_PIPE: '', AIHUB_EXT_TOKEN: '' } }, mcp_servers: { game: { enabled: false }, 'aihub-tools': s } })
  const bad = (config, off = [], want = { paths: PATHS, tools: names }) => collab.codexConfigProblem(config, 'read-only', root, off, want)
  assert.ok(bad(cfg, ['game'], null))
  assert.ok(bad(cfg, ['game'], { paths: PATHS, tools: names.slice(1) })) // 이번 실행의 도구와 정확히 같아야 함
  assert.ok(bad({ mcp_servers: cfg.mcp_servers }, ['game'])) // 명령 실행 환경에서 표를 지우지 않음
  assert.ok(bad({ shell_environment_policy: cfg.shell_environment_policy }))
  assert.ok(bad({ ...cfg, shell_environment_policy: { ...cfg.shell_environment_policy, inherit: 'all' } }, ['game']))
  assert.equal(bad(cfg, ['game']), null)
  // [2차 3] 특수 속성 이름의 서버도 정확히 꺼지고, 빠지면 시작하지 않음
  const odd = ['__proto__', 'constructor', 'toString', 'game']
  const off = collab.mergeCodexConfig(undefined, undefined, undefined, { server: s, off: odd })
  assert.deepEqual(Object.entries(off.mcp_servers).filter(([, v]) => v.enabled === false).map(([k]) => k), odd)
  assert.equal(bad(off, odd), null)
  assert.ok(bad(cfg, ['game', '__proto__']))
  assert.ok(bad(undefined, ['game']))
  assert.ok(bad({ mcp_servers: { game: { enabled: true } } }, ['game']))
  assert.ok(bad(cfg)) // 끄겠다고 말하지 않은 이름
  const one = (x) => ({ shell_environment_policy: cfg.shell_environment_policy, mcp_servers: { 'aihub-tools': x } })
  assert.equal(bad(one(s)), null)
  assert.equal(bad({ mcp_servers: { 'aihub-tools': { enabled: false } } }), null)
  assert.ok(bad(one({ ...s, default_tools_approval_mode: 'approve' })))
  assert.ok(bad(one({ ...s, tools: { a: { approval_mode: 'auto' } } })))
  assert.ok(bad(one({ ...s, tools: {} })))
  assert.ok(bad(one({ ...s, env: { ...s.env, AIHUB_EXT_TOKEN: 'x' } })))
  assert.ok(bad({ mcp_servers: { game: { enabled: false, command: 'x' } } }, ['game']))
  assert.ok(bad({ ...one(s), approval_policy: 'never' }))
  assert.ok(bad({ ...one(s), sandbox_mode: 'danger-full-access' }))
})
await test('작업실 문구: 외부 도구 승인 기다림', () => {
  assert.match(wr.waitText(() => '', (x) => x, { requestId: 'p', kind: 'external', summary: 'Unity · 물체 만들기' }), /^외부 도구 승인/)
})

// ---------- 창구 흐름(가짜 프로그램) ----------
const SESSION = { runId: 'run1', roomId: 'room1', serverId: 'unity', ai: 'Claude', project: gate.projectKey(root), target: root, ceiling: 'ask' }
const signal = () => new AbortController().signal
const program = { name: 'Unity', tools: unity.UNITY_TOOLS, busy: unity.busyText, passing: unity.statePasses, word: unity.unityWord, result: unity.parseChange }
/** Unity 가 실제로 주는 성공 답 (2026-12-26, AIHub-UnityTest 에서 본 모양) */
const doneText = (id, path = '/x') => JSON.stringify({ globalId: 'GlobalObjectId_V1-0-0-0-0', assetPath: null, guid: null, fileId: null, instanceId: id, hierarchyPath: path, type: 'GameObject' })
const DONE = doneText('5')
function world(over = {}) {
  const w = {
    state: live(),
    look: { state: unity.parseState(JSON.stringify(STATE)), editor: 'E', scene: { label: 'S', key: 'S', place: 'S', saved: true, roots: ['1'], count: 1 }, targets: [] },
    calls: [],
    cards: [],
    records: [],
    answer: async () => ({ ok: true }),
    reply: async () => ({ text: DONE, isError: false }),
    ...over
  }
  w.link = {
    gen: 1,
    ensure: async () => ({ ok: true, gen: w.link.gen }),
    verdict: (t) => def(t)?.kind ?? null,
    look: async () => (w.looks = (w.looks ?? 0) + 1, w.look),
    where: async () => w.where ?? w.look.scene.place,
    call: async (_g, t, a) => (w.calls.push([t, a]), w.reply(t, a)),
    hold: (_g, lost) => ((w.lost = lost), { release: () => undefined })
  }
  w.hub = new ExtHub({
    now: () => ({ state: w.state, roomName: '방' }),
    link: () => w.link,
    program: () => program,
    label: (t) => `이름:${t}`,
    ask: async (_s, _t, card, sig) => (w.cards.push(card), w.answer(card, sig)),
    record: (r) => w.records.push(r),
    lockChanged: () => undefined
  })
  return w
}
const CREATE = ['gameobject_create', { name: '상자', primitive: 'cube' }]
await test('보기는 바로, 바꾸기는 카드 뒤에 고정한 값으로', async () => {
  const w = world()
  assert.equal((await w.hub.call(SESSION, 'editor_status', {}, signal())).ok, true)
  assert.equal(w.cards.length, 0)
  assert.equal((await w.hub.call(SESSION, ...CREATE, signal())).ok, true)
  assert.equal(w.cards.length, 1)
  assert.deepEqual(w.cards[0].values.map((v) => v.value), ['상자', '정육면체 (cube)'])
  assert.deepEqual(w.calls.map((c) => c[0]), ['editor_status', 'gameobject_create'])
  assert.deepEqual(w.records.map((r) => [r.decision, r.outcome]), [['auto', 'ok'], ['allowed', 'ok']])
  assert.ok(!JSON.stringify(w.records).includes('상자'))
})
await test('거절·답 없음·취소면 실행하지 않음', async () => {
  for (const why of ['denied', 'no-answer', 'cancelled']) {
    const w = world({ answer: async () => ({ ok: false, why }) })
    const r = await w.hub.call(SESSION, ...CREATE, signal())
    assert.deepEqual([r.ok, r.reason, w.calls.length], [false, why, 0])
  }
})
await test('승인을 기다리는 동안 바뀐 것은 모두 실행 직전에 걸림', async () => {
  const cases = {
    '장면이 바뀜': [(w) => (w.look = { ...w.look, scene: { ...w.look.scene, key: 'T' } }), 'changed-meanwhile'],
    '최상위 물체가 하나 늘어남': [(w) => (w.look = { ...w.look, scene: { ...w.look.scene, roots: ['1', '2'] } }), 'changed-meanwhile'],
    '저장 안 된 변경이 생김': [(w) => (w.look = { ...w.look, state: { ...w.look.state, dirty: true } }), 'changed-meanwhile'],
    '이름이 같은 다른 장면': [(w) => (w.look = { ...w.look, scene: { ...w.look.scene, roots: ['9'] } }), 'changed-meanwhile'],
    '에디터를 다시 켬': [(w) => (w.look = { ...w.look, editor: 'F' }), 'changed-meanwhile'],
    '바꿀 물체가 달라짐': [(w) => (w.look = { ...w.look, targets: [{ id: '2', path: '/A', key: 'k' }] }), 'changed-meanwhile'],
    '물체가 없어짐': [(w) => (w.look = { ok: false, why: 'target', text: '' }), 'changed-meanwhile'],
    '연결이 끊김': [(w) => w.lost(), 'not-connected'],
    '차단했다 풂': [(w) => w.hub.withdraw('room1'), 'withdrawn'],
    '스크립트를 다시 읽음': [(w) => (w.look = { ...w.look, state: { ...w.look.state, loads: 4 } }), 'changed-meanwhile'],
    '재생을 누름': [(w) => (w.look = { ...w.look, state: { ...w.look.state, playMode: 'playing' } }), 'editor-busy'],
    '읽기만으로 바꿈': [(w) => (w.state = live({}, { permission: 'read' })), 'read-only'],
    '끔': [(w) => (w.state = live({}, { on: false })), 'off'],
    '차단함': [(w) => (w.state = live({}, { blocked: true })), 'blocked'],
    '폴더를 바꿈': [(w) => (w.state = live({ sameProject: false })), 'project'],
    '중지함': [(w) => (w.state = live({ live: false })), 'ended']
  }
  for (const [name, [change, why]] of Object.entries(cases)) {
    const w = world()
    w.answer = async () => (change(w), { ok: true })
    const r = await w.hub.call(SESSION, ...CREATE, signal())
    assert.deepEqual([r.ok, r.reason, w.calls.length], [false, why, 0], name)
  }
})
await test('읽기만 방: 목록에 없고 불러도 거절, 카드도 없음', async () => {
  const w = world({ state: live({}, { permission: 'read' }) })
  assert.ok(!w.hub.list(SESSION).some((t) => t.name.startsWith('gameobject_create') || t.name === 'gameobject_set_transform'))
  assert.equal(w.hub.list(SESSION).length, 6)
  const r = await w.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.reason, w.cards.length, w.calls.length], ['read-only', 0, 0])
  assert.equal(world().hub.list(SESSION).length, 8)
  assert.equal(world({ state: live({}, { on: false }) }).hub.list(SESSION).length, 0)
})
await test('모르는 도구·틀린 값·모양이 다른 도구는 프로그램에 닿지 않음', async () => {
  const w = world()
  assert.equal((await w.hub.call(SESSION, 'execute_csharp', {}, signal())).reason, 'unknown-tool')
  assert.equal((await w.hub.call(SESSION, 'gameobject_create', { name: 'a', x: 1 }, signal())).reason, 'bad-args')
  w.link.verdict = () => null
  assert.equal((await w.hub.call(SESSION, 'editor_status', {}, signal())).reason, 'tool-changed')
  assert.equal(w.calls.length, 0)
  assert.equal(w.records[0].tool, '?')
})
await test('다른 방이 고치는 중이면 카드 없이 거절, 보기는 됨', async () => {
  const w = world()
  await w.hub.call(SESSION, ...CREATE, signal())
  const other = { ...SESSION, runId: 'run2', roomId: 'room2' }
  assert.equal((await w.hub.call(other, ...CREATE, signal())).reason, 'locked')
  assert.equal(w.cards.length, 1)
  assert.equal((await w.hub.call(other, 'editor_status', {}, signal())).ok, true)
  w.hub.runEnded('run1')
  assert.equal((await w.hub.call(other, ...CREATE, signal())).ok, true)
})
await test('실행 중 끊기면 "확인 필요", 다시 보내지 않음', async () => {
  const w = world({ reply: async () => { throw new Error('lost') } })
  const r = await w.hub.call(SESSION, ...CREATE, signal())
  assert.equal(r.isError, true)
  assert.match(r.text, /확인 필요/)
  assert.equal(w.calls.length, 1)
  assert.equal(w.records[0].outcome, 'unsure')
})
await test('긴 결과는 4만 자에서 자름', async () => {
  const w = world({ reply: async () => ({ text: 'x'.repeat(100_000), isError: false }) })
  const r = await w.hub.call(SESSION, 'console_get', {}, signal())
  assert.ok(r.text.length < gate.RESULT_MAX + 200)
})

// ---------- 줄 규칙 ----------
await test('파이프 줄: 아는 모양만, 너무 길면 끊음', () => {
  assert.deepEqual(wire.parseRelay('{"t":"list"}'), { t: 'list' })
  for (const bad of ['', '[]', '{"t":"x"}', '{"t":"list","room":"a"}', '{"t":"call","id":0,"tool":"a","args":{}}', '{"t":"call","id":1,"tool":"a","args":{},"room":"b"}', '{"t":"hello","ticket":5}']) assert.equal(wire.parseRelay(bad), null, bad)
  const l = new wire.Lines(10)
  assert.deepEqual(l.push(Buffer.from('ab\ncd')), ['ab'])
  assert.deepEqual(l.push(Buffer.from('e\n')), ['cde'])
  assert.equal(l.push(Buffer.from('x'.repeat(11))), null)
  assert.equal(new wire.Lines(10).push(Buffer.from(`${'x'.repeat(11)}\n`)), null) // 완성된 줄도
  assert.equal(new wire.Lines(10).push(Buffer.from('가나다라')), null) // 글자 수가 아니라 바이트
  const cutUp = new wire.Lines()
  const ko = Buffer.from('한글\n')
  assert.deepEqual([...ko].flatMap((b) => cutUp.push(Buffer.from([b]))), ['한글'])
})

// ---------- 창구 + 파이프 + 진짜 전달 프로그램 ----------
function relay(env) {
  const c = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
  const wait = new Map()
  const notes = []
  let buf = ''
  let id = 0
  let other = null
  c.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      if (m.id === undefined) notes.push(m.method)
      else if (m.error && other) other(m)
      else wait.get(m.id)?.(m.result ?? m.error)
    }
  })
  const write = (m) => c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  return {
    notes,
    write,
    raw: (s) => c.stdin.write(s),
    other: (f) => (other = f),
    lastId: () => id,
    rpc: (method, params = {}) => new Promise((r) => (wait.set(++id, r), write({ id, method, params }))),
    end: () => new Promise((r) => (c.once('exit', r), c.stdin.end()))
  }
}
const pipeFor = (w, tickets) => new ExtPipe({ redeem: (t) => tickets.redeem(t, Date.now()), list: (s) => w.hub.list(s), call: (s, t, a, sig) => w.hub.call(s, t, a, sig) })
const envOf = (pipe, ticket) => srv.extEnv({ pipe: pipe.path, ticket })

await test('전달 프로그램: 목록·보기·바꾸기, 취소하면 카드도 거둠, 표는 한 번만', async () => {
  const w = world({ reply: async (t) => ({ text: t === CREATE[0] ? DONE : '한글 답', isError: false }) })
  const tickets = new gate.Tickets()
  const pipe = pipeFor(w, tickets)
  await pipe.start()
  const ticket = tickets.issue(SESSION, Date.now())
  const a = relay(envOf(pipe, ticket))
  assert.equal((await a.rpc('initialize', {})).serverInfo.name, 'aihub-tools')
  assert.equal((await a.rpc('tools/list')).tools.length, 8)
  assert.equal((await a.rpc('tools/call', { name: 'editor_status', arguments: {} })).content[0].text, '한글 답')
  assert.equal((await a.rpc('tools/call', { name: CREATE[0], arguments: CREATE[1] })).isError, false)
  const b = relay(envOf(pipe, ticket)) // 써 버린 표
  assert.deepEqual((await b.rpc('tools/list')).tools, [])
  assert.equal((await b.rpc('tools/call', { name: 'editor_status', arguments: {} })).isError, true)
  await b.end()
  // 계획 승인 → 목록이 바뀌었다고 알림
  pipe.toolsChanged('run1')
  // 카드가 떠 있을 때 AI 쪽이 취소
  let took = false
  w.answer = (_c, sig) => new Promise((r) => sig.addEventListener('abort', () => ((took = true), r({ ok: false, why: 'cancelled' }))))
  const before = w.calls.length
  void a.rpc('tools/call', { name: CREATE[0], arguments: CREATE[1] })
  while (w.cards.length < 2) await sleep(10)
  a.write({ method: 'notifications/cancelled', params: { requestId: a.lastId() } })
  while (!took) await sleep(10)
  assert.deepEqual(a.notes, ['notifications/tools/list_changed'])
  // 실행이 끝나면 도구 없음
  pipe.closeRun('run1')
  await sleep(100)
  assert.deepEqual((await a.rpc('tools/list')).tools, [])
  assert.equal(w.calls.length, before)
  await a.end()
  pipe.dispose()
})
await test('[필수 8] 호출과 취소가 한 묶음으로 오면 카드도 실행도 0건, 같은 번호 두 번은 거절', async () => {
  const w = world()
  const tickets = new gate.Tickets()
  const pipe = pipeFor(w, tickets)
  await pipe.start()
  for (const ready of [false, true]) {
    const a = relay(envOf(pipe, tickets.issue(SESSION, Date.now())))
    if (ready) await a.rpc('tools/list')
    const line = (m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`
    a.raw(line({ id: 77, method: 'tools/call', params: { name: CREATE[0], arguments: CREATE[1] } }) + line({ method: 'notifications/cancelled', params: { requestId: 77 } }))
    await a.rpc('tools/list')
    await sleep(100)
    assert.deepEqual([w.cards.length, w.calls.length, w.records.length], [0, 0, 0], `ready=${ready}`)
    await a.end()
  }
  let open
  w.reply = () => new Promise((r) => (open = () => r({ text: 'ok', isError: false })))
  const b = relay(envOf(pipe, tickets.issue(SESSION, Date.now())))
  const first = b.rpc('tools/call', { name: 'editor_status', arguments: {} })
  while (!open) await sleep(10)
  const second = new Promise((r) => b.other(r))
  b.write({ id: b.lastId(), method: 'tools/call', params: { name: 'editor_status', arguments: {} } })
  assert.equal((await second).error.code, -32600)
  assert.equal(w.calls.length, 1)
  open()
  await b.end()
  assert.equal((await Promise.race([first, sleep(50)]))?.isError ?? false, false)
  pipe.dispose()
})
await test('파이프: 표 없이 온 줄은 바로 끊고, 같은 번호는 두 번 실행하지 않음', async () => {
  const w = world()
  const tickets = new gate.Tickets()
  const pipe = pipeFor(w, tickets)
  await pipe.start()
  const closed = (line) => new Promise((r) => { const s = connect(pipe.path, () => s.write(`${line}\n`)); s.on('error', () => undefined); s.on('close', () => r(true)) })
  assert.equal(await closed('{"t":"list"}'), true)
  assert.equal(await closed(JSON.stringify({ t: 'hello', ticket: 'f'.repeat(64) })), true)
  const got = []
  const s = connect(pipe.path)
  s.on('data', (d) => got.push(...String(d).trim().split('\n').map((x) => JSON.parse(x))))
  s.write(`${JSON.stringify({ t: 'hello', ticket: tickets.issue(SESSION, Date.now()) })}\n`)
  const call = `${JSON.stringify({ t: 'call', id: 1, tool: 'editor_status', args: {} })}\n`
  s.write(call + call)
  while (got.length < 3) await sleep(10)
  assert.equal(w.calls.length, 1)
  assert.equal(got.find((m) => m.t === 'refused').reason, 'bad-call')
  // 한꺼번에 너무 많이
  w.reply = () => new Promise(() => undefined)
  for (let i = 2; i < 2 + MAX_AT_ONCE + 1; i++) s.write(`${JSON.stringify({ t: 'call', id: i, tool: 'editor_status', args: {} })}\n`)
  while (!got.some((m) => m.reason === 'too-many')) await sleep(10)
  s.destroy()
  pipe.dispose()
})

const gidText = `GlobalObjectId_V1-2-${'ab'.repeat(16)}-`
// ---------- UnityLink + 가짜 unity mcp (프로젝트 폴더의 world.json 이 에디터의 지금 상태) ----------
const FAKE = `
const fs = require('fs')
// 시험이 파일을 쓰는 도중에 읽으면 다시 읽음
const world = () => { for (let i = 0; ; i++) try { return JSON.parse(fs.readFileSync('world.json', 'utf8')) } catch (e) { if (i > 1000) throw e } }
const TOOLS = ${JSON.stringify(unity.UNITY_TOOLS.map((d) => serverTool(d)))}
let buf = ''
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id !== undefined) void answer(m) } })
async function answer(m) {
  const say = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  if (m.method === 'initialize') return say({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } })
  if (m.method === 'tools/list') { fs.appendFileSync('lists.txt', 'x'); if (world().slowList) await new Promise((r) => setTimeout(r, world().slowList)) }
  if (m.method === 'tools/list') return say({ tools: world().outage ? [{ name: 'open_editor', inputSchema: { type: 'object' } }] : TOOLS.flatMap((t) => world().noMark === t.name ? { ...t, annotations: {} } : world().twice === t.name ? [t, t] : t) })
  const { name, arguments: a } = m.params
  fs.appendFileSync('calls.txt', name + ' ' + JSON.stringify(a) + '\\n')
  let w = world()
  const slow = w.slow?.[name]
  if (slow) await new Promise((r) => setTimeout(r, slow))
  w = world()
  const save = (c) => fs.writeFileSync('world.json', JSON.stringify({ ...world(), ...c }))
  const text = (x, isError = false) => say({ content: [{ type: 'text', text: typeof x === 'string' ? x : JSON.stringify(x) }], isError })
  if (w.notice) { save({ notice: false }); process.stdout.write('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\\n') }
  if (w.outage) return text(w.outage, true)
  if (w.bad === name) return say({ nothing: true })
  if (w.die === name) process.exit(3)
  const scene = (n) => w.scenes[n]
  const node = (o) => ({ name: o.path.split('/').pop(), instanceId: o.id, hierarchyPath: o.path, children: [] })
  const tree = (n, roots) => ({ sceneName: scene(n).name, scenePath: scene(n).path, isActive: n === w.active, roots: roots.map(node) })
  if (name === 'editor_status') return text(w.status)
  if (name === 'scene_list_open') return text(w.scenes.map((s, n) => ({ ...s, isActive: n === w.active })))
  if (name === 'gameobject_find') { const f = w.objects.filter((o) => o.path === a['hierarchy-path']); return text(f.length ? f.map((o) => ({ globalId: o.global, instanceId: o.id, hierarchyPath: o.path })) : 'null') }
  if (name === 'scene_get_hierarchy') {
    if (!a.root) return text(tree(w.active, w.objects.filter((o) => o.scene === w.active && o.path.lastIndexOf('/') === 0)))
    const o = w.objects.find((o) => o.id === a.root || o.global === a.root)
    return o ? text(tree(o.scene, [o])) : text('Not Found', true)
  }
  if (name.startsWith('gameobject_') && (w.error || w.raw)) return w.raw ? say(w.raw) : text(w.error, true)
  if (name.startsWith('gameobject_')) {
    const up = w.objects.find((o) => o.id === a.parent)
    const o = name === 'gameobject_create' ? { id: String(-1000 - w.objects.length), path: (up?.path ?? '') + '/' + a.name, scene: w.active, global: '${gidText}' + (1000 + w.objects.length) + '-0' } : w.objects.find((x) => x.id === a.target)
    if (!o) return text('Error: Pipeline server returned 400 Bad Request: Not Found.', true)
    save({ status: { ...w.status, sceneDirty: true }, ...(name === 'gameobject_create' ? { objects: [...w.objects, o] } : {}) })
    return text({ globalId: o.global, assetPath: null, guid: null, fileId: null, instanceId: o.id, hierarchyPath: o.path, type: 'GameObject' })
  }
  return text('data')
}`
const ZERO = `GlobalObjectId_V1-0-${'0'.repeat(32)}-0-0`
const gid = (n) => `GlobalObjectId_V1-2-${'ab'.repeat(16)}-${n}-0`
const obj = (id, path, scene = 0, global = gid(Math.abs(+id))) => ({ id, path, scene, global })
const projects = []
const editors = []
const PROBLEMS = JSON.parse(readFileSync(join(root, 'config', 'external-tools.default.json'), 'utf8')).problems
const SAY = (t) => PROBLEMS[t].join('\n')
/** 스크립트를 다시 읽는 동안 / 에디터가 꺼진 뒤 unity mcp 가 실제로 하는 답 (2026-12-26, CLI 1.4.0) */
const RELOADING = "Error: Failed to execute command 'editor status': Response error: the Editor closed the request without answering"
const GONE = 'Error: Cannot connect to Unity Editor Pipeline server at 127.0.0.1:7801. Make sure Unity Editor is running with the Pipeline package installed.'
/** 가짜 에디터 하나: "unity mcp …" 대신 "node mcp …" 가 프로젝트 폴더의 mcp 파일을 실행 */
function editor(over = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ext-tools-')))
  projects.push(dir)
  writeFileSync(join(dir, 'mcp'), FAKE)
  const e = {
    dir,
    world: { status: { ...STATE, projectPath: dir }, scenes: [{ name: 'S', path: 'Assets/S.unity' }], active: 0, objects: [obj('10', '/Root'), obj('11', '/Root/Player')], ...over },
    mark: 'E1',
    held: 0,
    /** unity status 가 말하는 것, 실행이 쓰는 중인지, 켠 때들, 화면에 보인 상태들 */
    why: 'closed',
    wanted: false,
    asked: 0,
    starts: [],
    seen: [],
    set(change) {
      // 창구가 바꾼 것(가짜 에디터가 적은 것) 위에 사용자의 변경을 얹음
      const file = join(dir, 'world.json')
      if (existsSync(file)) e.world = JSON.parse(readFileSync(file, 'utf8'))
      Object.assign(e.world, change)
      writeFileSync(file, JSON.stringify(e.world))
    },
    calls: (name = '') => (existsSync(join(dir, 'calls.txt')) ? readFileSync(join(dir, 'calls.txt'), 'utf8').trim().split('\n').filter((l) => l.startsWith(name)) : [])
  }
  e.set({})
  editors.push(e)
  e.link = new UnityLink({
    project: dir,
    real: (p) => p,
    mark: () => e.mark,
    program: async () => (e.starts.push(Date.now()), e.trouble ? { trouble: e.trouble } : (e.held++, { exe: process.execPath, env: { ...process.env }, release: () => e.held-- })),
    why: async () => (e.asked++, e.why),
    say: SAY,
    wanted: () => e.wanted,
    retryMs: over.retryMs ?? [40, 80, 160],
    waitMs: over.waitMs ?? 3000,
    stableMs: over.stableMs,
    beatMs: over.beatMs,
    changed: () => e.seen.push([e.link.state, e.link.problem]),
    idleMs: over.idleMs
  })
  return e
}
/** 창구 + 진짜 UnityLink + 가짜 에디터 */
function desk(e, over = {}) {
  const k = world(over)
  k.hub = new ExtHub({
    now: (s) => ({ state: k.states?.[s.runId] ?? k.state, roomName: `방-${s.roomId}` }),
    link: () => e.link,
    program: () => program,
    label: (t) => t,
    clock: over.clock,
    busyWaitMs: over.busyWaitMs ?? 1000,
    busyStepMs: 30,
    ask: async (_s, _t, card, sig) => (k.cards.push(card), k.answer(card, sig)),
    record: (r) => k.records.push(r),
    lockChanged: () => undefined
  })
  return k
}
const MOVE = (target) => ['gameobject_set_transform', { target, position: [1, 2, 3] }]
const waitFor = async (f, what) => {
  for (let i = 0; i < 1000; i++) {
    if (f()) return
    await sleep(10)
  }
  assert.fail(`기다리다 끝남: ${what}`)
}
/** 신호가 오면 취소되는 카드 */
const untilAbort = (_c, sig) => new Promise((r) => sig.addEventListener('abort', () => r({ ok: false, why: 'cancelled' }), { once: true }))

await test('[필수 1] 프로젝트 확인이 끝나기 전에는 동시에 온 조회도 0건', async () => {
  const wrong = editor({ slow: { editor_status: 300 } })
  wrong.set({ status: { ...STATE, projectPath: join(root, 'other') } })
  const right = editor({ slow: { editor_status: 300 } })
  const all = [wrong, wrong, right, right].map((e) => ({ e, r: desk(e).hub.call(SESSION, 'console_get', {}, signal()) }))
  await sleep(200)
  assert.equal(wrong.calls('console_get').length + right.calls('console_get').length, 0)
  const got = await Promise.all(all.map((x) => x.r))
  assert.deepEqual(got.map((r) => r.reason ?? r.ok), ['wrong-project', 'wrong-project', true, true])
  assert.equal(wrong.calls('console_get').length, 0)
  const lines = right.calls()
  assert.ok(lines.findIndex((l) => l.startsWith('editor_status')) < lines.findIndex((l) => l.startsWith('console_get')))
  // 다시 연결할 때도: 옛 판정은 남지 않음
  right.link.dispose()
  assert.equal(right.link.verdict('console_get'), undefined)
})
await test('내부 확인도 읽기 표시가 있는 도구로만', async () => {
  const e = editor({ noMark: 'editor_status' })
  e.why = 'lost' // 에디터는 준비됨
  assert.equal((await e.link.ensure()).why, 'tool-changed')
  assert.equal(e.calls().length, 0)
  const f = editor({ noMark: 'scene_list_open' })
  const r = await desk(f).hub.call(SESSION, ...CREATE, signal())
  assert.equal(r.reason, 'tool-changed')
  assert.equal(f.calls('scene_list_open').length, 0)
})
await test('[필수 2] 승인을 기다리는 동안 지우고 같은 경로에 다시 만들면 폐기 (대상·부모)', async () => {
  for (const args of [MOVE('/Root/Player'), MOVE(gid(11)), ['gameobject_create', { name: 'x', parent: '/Root/Player' }]]) {
    const e = editor()
    const k = desk(e, { answer: async () => (e.set({ objects: [obj('10', '/Root'), obj('99', '/Root/Player')] }), { ok: true }) })
    const r = await k.hub.call(SESSION, ...args, signal())
    assert.deepEqual([r.reason, k.cards.length, e.calls(args[0]).length], ['changed-meanwhile', 1, 0])
    e.link.dispose()
  }
  // 그대로면 고정한 번호로 실행하고, 카드에는 경로
  const e = editor()
  const k = desk(e)
  assert.equal((await k.hub.call(SESSION, ...MOVE(gid(11)), signal())).ok, true)
  assert.equal(k.cards[0].values[0].value, '/Root/Player')
  assert.equal(k.cards[0].roomName, '방-room1')
  assert.match(e.calls('gameobject_set_transform')[0], /"target":"11"/)
  e.link.dispose()
})
await test('대상: 없거나 둘 이상·다른 장면·프리팹 화면이면 카드 없이 거절, 저장 안 한 장면은 번호로 구별', async () => {
  const two = [{ name: 'S', path: 'Assets/S.unity' }, { name: 'B', path: 'Assets/B.unity' }]
  const cases = [
    [{}, '/Nope'],
    [{ objects: [obj('1', '/A'), obj('2', '/A')] }, '/A'],
    [{ scenes: two, objects: [obj('1', '/A'), obj('2', '/B', 1)] }, gid(2)],
    [{ scenes: two, objects: [obj('1', '/A'), obj('2', '/B', 1)] }, '/B'],
    [{ scenes: two, objects: [obj('1', '/A'), obj('2', '/A', 1)] }, '/A']
  ]
  for (const [over, target] of cases) {
    const e = editor(over)
    const k = desk(e)
    const r = await k.hub.call(SESSION, ...MOVE(target), signal())
    assert.deepEqual([r.reason, k.cards.length], ['target', 0], JSON.stringify([over, target]))
    assert.equal(k.hub.locks.holder(SESSION.project), null) // 잠금도 남지 않음
    e.link.dispose()
  }
  const unsaved = editor({ scenes: [{ name: '', path: '' }], objects: [obj('-5', '/A', 0, ZERO), obj('-6', '/B', 0, ZERO)] })
  const k = desk(unsaved)
  assert.equal((await k.hub.call(SESSION, ...MOVE('/B'), signal())).ok, true)
  assert.match(unsaved.calls('gameobject_set_transform')[0], /"target":"-6"/)
  assert.equal(k.cards[0].scene, '저장하지 않은 장면')
  unsaved.set({ objects: [] }) // 저장 안 한 빈 장면은 구별할 길이 없음
  assert.equal((await k.hub.call(SESSION, ...CREATE, signal())).reason, 'editor-busy')
  unsaved.link.dispose()
})
await test('[필수 3] 장면 조회가 늦는 동안 재생을 누르면 변경 0건', async () => {
  const e = editor()
  const k = desk(e, {
    answer: async () => {
      e.set({ slow: { scene_list_open: 300 } })
      setTimeout(() => e.set({ status: { ...e.world.status, playMode: 'playing' } }), 100)
      return { ok: true }
    }
  })
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.reason, e.calls('gameobject_create').length], ['editor-busy', 0])
  assert.match(e.calls().at(-1), /^editor_status/) // 상태를 맨 마지막에 봄
  e.link.dispose()
})
await test('[필수 4] 두 건을 허용한 뒤 차단 → 해제하면 기다리던 변경은 전송 0건', async () => {
  const e = editor({ slow: { gameobject_create: 400 } })
  const k = desk(e)
  const one = k.hub.call(SESSION, ...CREATE, signal())
  const two = k.hub.call(SESSION, 'gameobject_create', { name: '둘째' }, signal())
  await waitFor(() => k.cards.length === 2 && e.calls('gameobject_create').length === 1, '첫 변경 전송')
  k.hub.withdraw('room1') // 차단하고 바로 풂: 지금 상태(k.state)는 다시 허용
  const [a, b] = await Promise.all([one, two])
  assert.equal(a.ok, true) // 이미 보낸 것은 결과까지 봄
  assert.equal(b.reason, 'withdrawn')
  assert.equal(e.calls('gameobject_create').length, 1)
  assert.equal((await k.hub.call(SESSION, ...CREATE, signal())).ok, true) // 그 뒤의 새 요청은 됨
  e.link.dispose()
})
await test('[필수 5] 전송 직후 중지·방 삭제·연결 종료: 결과를 확인하기 전에는 잠금을 넘기지 않음', async () => {
  const other = { ...SESSION, runId: 'run2', roomId: 'room2' }
  const e = editor({ slow: { gameobject_create: 400 } })
  const k = desk(e, { states: { run1: live(), run2: live() } })
  const ctl = new AbortController()
  const one = k.hub.call(SESSION, ...CREATE, ctl.signal)
  await waitFor(() => e.calls('gameobject_create').length === 1, '전송')
  k.states.run1 = live({ live: false })
  ctl.abort()
  k.hub.runEnded('run1') // 중지 / 방 삭제
  assert.equal((await k.hub.call(other, ...CREATE, signal())).reason, 'locked')
  await one
  assert.equal((await k.hub.call(other, ...CREATE, signal())).ok, true)
  k.hub.runEnded('run2')
  e.link.dispose()
  // 답 없이 끊김: '모름' → 다음 방은 새 상태를 읽은 뒤에야
  const f = editor({ die: 'gameobject_create' })
  const m = desk(f)
  assert.match((await m.hub.call(SESSION, ...CREATE, signal())).text, /확인 필요/)
  m.hub.runEnded('run1')
  f.set({ die: '' })
  const before = f.calls().length
  assert.equal((await m.hub.call(other, ...CREATE, signal())).ok, true)
  const after = f.calls().slice(before).map((l) => l.split(' ')[0])
  assert.ok(after.indexOf('scene_list_open') < after.indexOf('gameobject_create'))
  assert.equal(f.calls('gameobject_create').length, 2)
  f.link.dispose()
})
await test('형식이 틀린 답은 성공이 아니라 "확인 필요"', async () => {
  const e = editor({ bad: 'gameobject_create' })
  const k = desk(e)
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.isError, k.records[0].outcome], [true, 'unsure'])
  e.link.dispose()
})
await test('취소한 요청은 잠금을 남기지 않고, 먼저 요청한 방이 가짐', async () => {
  const e = editor({ slow: { scene_list_open: 200 } })
  const k = desk(e)
  const other = { ...SESSION, runId: 'run2', roomId: 'room2' }
  const ctl = new AbortController()
  const one = k.hub.call(SESSION, ...CREATE, ctl.signal)
  assert.equal((await k.hub.call(other, ...CREATE, signal())).reason, 'locked')
  ctl.abort()
  assert.equal((await one).reason, 'cancelled')
  assert.equal(k.cards.length, 0)
  assert.equal((await k.hub.call(other, ...CREATE, signal())).ok, true)
  e.link.dispose()
})
await test('승인 뒤 기다리던 변경을 중지하면 Unity 에 상태 조회도 보내지 않음', async () => {
  const e = editor({ slow: { gameobject_create: 400 } })
  const k = desk(e)
  const ctl = new AbortController()
  const one = k.hub.call(SESSION, ...CREATE, signal())
  const two = k.hub.call(SESSION, ...CREATE, ctl.signal)
  await waitFor(() => k.cards.length === 2 && e.calls('gameobject_create').length === 1, '첫 변경 전송')
  const before = e.calls().length
  ctl.abort()
  assert.deepEqual([(await one).ok, (await two).reason, e.calls().length], [true, 'cancelled', before + 1]) // +1 = 첫 변경이 어느 장면에 됐는지 확인
  e.link.dispose()
})
await test('카드가 뜬 채 Unity 연결이 끊기면 카드를 바로 거둠, 쉬는 시간으로는 끊지 않음', async () => {
  const e = editor({ idleMs: 100 })
  const k = desk(e, { answer: untilAbort })
  const one = k.hub.call(SESSION, ...CREATE, signal())
  await waitFor(() => k.cards.length === 1, '카드')
  await sleep(400)
  assert.equal(e.link.state, 'connected')
  e.set({ die: 'console_get' })
  await k.hub.call({ ...SESSION, runId: 'run2', roomId: 'room2' }, 'console_get', {}, signal())
  assert.equal((await one).reason, 'not-connected')
  e.link.dispose()
})
await test('조회 답이 온 순간 차단돼 있으면 내용을 넘기지 않음', async () => {
  const e = editor({ slow: { console_get: 200 } })
  const k = desk(e)
  const one = k.hub.call(SESSION, 'console_get', {}, signal())
  await waitFor(() => e.calls('console_get').length === 1, '조회 전송')
  k.state = live({}, { blocked: true })
  const r = await one
  assert.deepEqual([r.reason, /data/.test(r.text)], ['blocked', false])
  e.link.dispose()
})
await test('연결: 쉬면 끄고 다음에 다시 켬, 옛 연결 번호로는 보내지 않음', async () => {
  const e = editor({ idleMs: 200 })
  assert.deepEqual(await e.link.ensure(), { ok: true, gen: 1 })
  assert.equal(e.held, 1)
  assert.equal(e.link.verdict('gameobject_create'), 'change')
  await waitFor(() => e.link.state === 'off' && !e.held, '쉬면 꺼짐')
  assert.equal(e.link.verdict('gameobject_create'), undefined)
  assert.deepEqual(await e.link.ensure(), { ok: true, gen: 2 })
  await assert.rejects(e.link.call(1, 'console_get', {}, 1000))
  assert.equal(e.calls('console_get').length, 0)
  e.link.dispose()
  await waitFor(() => !e.held, '정리')
})

await test('[2차 5] 마지막 상태 조회 중 활성 장면 교체: 이전 승인으로 만들기 0건', async () => {
  const both = [{ name: 'S', path: 'Assets/S.unity' }]
  const e = editor({ scenes: both })
  const k = desk(e, {
    answer: async () => {
      e.set({ slow: { editor_status: 2300 } })
      setTimeout(() => e.set({ scenes: [{ name: 'B', path: 'Assets/B.unity' }], slow: {} }), 700)
      return { ok: true }
    }
  })
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.reason, e.calls('gameobject_create').length], ['changed-meanwhile', 0])
  e.link.dispose()
  // 계속 느리면 두 번째에서 거절
  const s = editor()
  const m = desk(s, { answer: async () => (s.set({ slow: { editor_status: 2200 } }), { ok: true }) })
  const slow = await m.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([slow.reason, s.calls('gameobject_create').length], ['editor-busy', 0])
  assert.match(slow.text, /답이 느려/)
  s.link.dispose()
})
await test('[2차 A1] 부모 없는 만들기는 열린 장면이 하나일 때만, 다른 장면에 만들어졌으면 확인 필요', async () => {
  const two = [{ name: 'S', path: 'Assets/S.unity' }, { name: 'B', path: 'Assets/B.unity' }]
  const e = editor({ scenes: two })
  const k = desk(e)
  assert.deepEqual([(await k.hub.call(SESSION, ...CREATE, signal())).reason, k.cards.length], ['target', 0])
  assert.equal((await k.hub.call(SESSION, 'gameobject_create', { name: 'x', parent: '/Root' }, signal())).isError, false)
  e.link.dispose()
  const w = world({ where: 'B' })
  const r = await w.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.isError, w.records[0].outcome], [true, 'unsure'])
  assert.match(r.text, /확인 필요/)
})
await test('[2차 6] 저장된 빈 장면·물체가 있는 장면에서 승인 대기 중 장면을 고치면 폐기', async () => {
  for (const change of [
    (e) => e.set({ objects: [obj('70', '/New')] }),
    (e) => e.set({ status: { ...e.world.status, sceneDirty: true } }),
    (e) => e.set({ scenes: [{ name: 'S', path: 'Assets/S.unity', isDirty: true }] })
  ]) {
    for (const objects of [[], [obj('10', '/Root')]]) {
      const e = editor({ objects })
      const k = desk(e, { answer: async () => (change(e), { ok: true }) })
      const r = await k.hub.call(SESSION, ...CREATE, signal())
      assert.deepEqual([r.reason, e.calls('gameobject_create').length], ['changed-meanwhile', 0])
      e.link.dispose()
    }
  }
})
await test('[2차 A2] 한 실행에서 만들기 → 그 물체 옮기기 → 또 만들기: 우리 변경 때문에 버려지지 않음', async () => {
  const e = editor()
  const k = desk(e)
  assert.equal((await k.hub.call(SESSION, ...CREATE, signal())).isError, false)
  assert.equal((await k.hub.call(SESSION, ...MOVE('/상자'), signal())).isError, false)
  assert.equal((await k.hub.call(SESSION, 'gameobject_create', { name: '안', parent: '/상자' }, signal())).isError, false)
  assert.equal((await k.hub.call(SESSION, ...MOVE('/상자/안'), signal())).isError, false)
  assert.deepEqual([k.cards.length, k.records.map((r) => r.outcome)], [4, ['ok', 'ok', 'ok', 'ok']])
  // 동시에 떠 있던 두 카드: 먼저 실행된 것이 장면을 바꿨으므로 둘째는 버림
  const [a, b] = await Promise.all([k.hub.call(SESSION, ...CREATE, signal()), k.hub.call(SESSION, 'gameobject_create', { name: '둘' }, signal())])
  assert.deepEqual([a.isError, b.reason], [false, 'changed-meanwhile'])
  e.link.dispose()
})
await test('[2차 7] 같은 경로의 물체 둘을 각각 globalId 로 가리켜도 거절 (대상·부모)', async () => {
  const e = editor({ objects: [obj('1', '/A'), obj('2', '/A')] })
  const k = desk(e)
  for (const g of [gid(1), gid(2)]) {
    assert.equal((await k.hub.call(SESSION, ...MOVE(g), signal())).reason, 'target')
    assert.equal((await k.hub.call(SESSION, 'gameobject_create', { name: 'x', parent: g }, signal())).reason, 'target')
  }
  assert.equal(k.cards.length, 0)
  e.link.dispose()
})
await test('[2차 8] 바꾸기 답이 Unity 의 성공·실패 모양이 아니면 확인 필요', async () => {
  const text = (t, isError) => ({ content: [{ type: 'text', text: t }], ...(isError === undefined ? {} : { isError }) })
  const cases = [
    [{ content: [null] }, 'unsure'],
    [{ content: [] }, 'unsure'],
    [{ content: [{ type: 'text' }] }, 'unsure'],
    [{ content: [{ type: 'image', data: '' }] }, 'unsure'],
    [text('done'), 'unsure'],
    [text('null'), 'unsure'],
    [text('{}'), 'unsure'],
    [text(doneText('x')), 'unsure'],
    [text(doneText('10'), 'false'), 'unsure'],
    [text('Error: fetch failed', true), 'unsure'], // 전송 뒤 끊긴 것일 수 있음
    [text('Error: Pipeline server returned 500 Internal Server Error', true), 'unsure'],
    [text('Error: Pipeline server returned 408 Request Timeout', true), 'unsure'],
    [text('Error: Pipeline server returned 400 Bad Request: Not Found.', true), 'fail'],
    [text(doneText('10', '/Root')), 'ok']
  ]
  for (const [raw, outcome] of cases) {
    const e = editor({ raw })
    const k = desk(e)
    const r = await k.hub.call(SESSION, ...CREATE, signal())
    assert.deepEqual([k.records[0].outcome, r.isError, /확인 필요/.test(r.text)], [outcome, outcome !== 'ok', outcome === 'unsure'], JSON.stringify(raw))
    e.link.dispose()
  }
})
await test('[2차 9] 바꾸기를 넘긴 뒤 파이프가 끊기면 "확인 필요", 넘기기 전이면 "실행하지 않음"', async () => {
  const w = world({ reply: () => new Promise(() => undefined) })
  const tickets = new gate.Tickets()
  const pipe = pipeFor(w, tickets)
  await pipe.start()
  const a = relay(envOf(pipe, tickets.issue(SESSION, Date.now())))
  const one = a.rpc('tools/call', { name: CREATE[0], arguments: CREATE[1] })
  await waitFor(() => w.calls.length === 1, '전송')
  pipe.closeRun('run1')
  const said = (await one).content[0].text
  assert.deepEqual([said.includes(srv.NOT_RUN_MARK), srv.extOutcome(said, true)], [false, '됐는지 확인 필요'])
  const late = (await a.rpc('tools/call', { name: CREATE[0], arguments: CREATE[1] })).content[0].text
  assert.equal(srv.extOutcome(late, true), '실행하지 않음')
  await a.end()
  pipe.dispose()
})
await test('[2차 11] 변경 8개 동시 요청 + 느린 앞 순서: 기한이 지난 승인은 뒤늦게 실행하지 않음', async () => {
  let now = 0
  const e = editor()
  const k = desk(e, { clock: () => now })
  let open
  const gateOpen = new Promise((r) => (open = r))
  k.answer = () => gateOpen.then(() => ({ ok: true }))
  const all = Array.from({ length: 8 }, (_, i) => k.hub.call(SESSION, 'gameobject_create', { name: `n${i}` }, signal()))
  await waitFor(() => k.cards.length === 8, '카드 8개')
  e.set({ slow: { gameobject_create: 300 } })
  open()
  await waitFor(() => e.calls('gameobject_create').length === 1, '첫 전송')
  now = SEND_BY_MS + 1
  const got = await Promise.all(all)
  assert.deepEqual(got.map((r) => r.reason ?? 'ok').sort(), [...Array(7).fill('expired'), 'ok'])
  assert.equal(e.calls('gameobject_create').length, 1)
  assert.equal(k.hub.locks.holder(SESSION.project).runId, 'run1')
  // AI 쪽 제한은 본체가 쓸 수 있는 가장 긴 시간보다 김
  assert.ok(srv.EXT_TIMEOUT_SEC * 1000 > SEND_BY_MS + CHANGE_MS + 60_000)
  e.link.dispose()
})
await test('화면 전달(잠금 알림)이 실패해도 요청은 제대로 끝남', async () => {
  const w = world()
  w.hub.d.lockChanged = () => { throw new Error('window gone') }
  assert.equal((await w.hub.call(SESSION, ...CREATE, signal())).isError, false)
  w.hub.runEnded('run1')
})
await test('[2차 F1] 장면 경로는 .unity 만', () => {
  const ok = (path) => tool.checkArgs(def('scene_get_hierarchy'), { path }).ok
  assert.deepEqual(['Assets/S.unity', 'Assets/P.prefab', 'ProjectSettings/x.asset', '../S.unity'].map(ok), [true, false, false, false])
})

// ---------- 1B Codex 검토 (2026-12-26) ----------
const CHANGED = 'notifications/tools/list_changed'
await test('[1B 검토 1] 재확인: 상태 도구가 바꾸는 도구가 됐으면 부르지 않고, 재확인 오류도 연결을 버림', async () => {
  const e = editor()
  await e.link.ensure()
  const before = e.calls().length
  e.set({ noMark: 'editor_status' })
  e.link.client.onNotice(CHANGED)
  await waitFor(() => e.link.state !== 'connected', '버림')
  assert.equal(e.calls().length, before)
  e.set({ noMark: undefined })
  await e.link.ensure()
  e.link.client.tools = async () => { throw new Error('JSON-RPC 오류') }
  e.link.client.onNotice(CHANGED)
  await waitFor(() => e.link.state !== 'connected', '오류')
  // 확인하는 동안 온 알림도 놓치지 않음
  await e.link.ensure()
  const c = e.link.client
  const real = c.tools.bind(c)
  let n = 0
  c.tools = async (ms) => (++n === 1 && c.onNotice(CHANGED), real(ms))
  c.onNotice(CHANGED)
  await e.link.ensure()
  assert.deepEqual([n, e.link.state], [2, 'connected'])
  e.link.dispose()
})
await test('[1B 검토 2] 재확인 중에는 조회도 승인된 변경도 보내지 않음: 같으면 이어지고, 다르면 카드째 버림', async () => {
  for (const same of [true, false]) {
    const e = editor()
    const k = desk(e, {
      answer: async () => {
        e.set({ slowList: 300, ...(same ? {} : { noMark: 'console_get' }) })
        e.link.client.onNotice(CHANGED)
        return { ok: true }
      }
    })
    const one = k.hub.call(SESSION, ...CREATE, signal())
    await waitFor(() => k.cards.length === 1, '카드')
    const read = e.link.call(e.link.gen, 'console_get', {}, 2000).then(() => 'ok', () => 'no')
    const before = e.calls().length
    await sleep(150)
    assert.equal(e.calls().length, before, '재확인 중 0건')
    const r = await one
    assert.deepEqual([r.ok, e.calls('gameobject_create').length, await read], same ? [true, 1, 'ok'] : [false, 0, 'no'])
    e.link.dispose()
  }
  // 마지막 상태 답과 알림이 함께 와도 재확인 뒤 다시 물음, 변경은 재확인 중이면 아예 보내지 않음
  const e = editor()
  await e.link.ensure()
  e.set({ slowList: 200 })
  e.link.client.onNotice(CHANGED)
  await assert.rejects(e.link.call(e.link.gen, 'gameobject_create', { name: 'a' }, 1000))
  assert.equal(e.calls('gameobject_create').length, 0)
  e.link.dispose()
})
await test('[1B 검토 3] 확인 필요: 그 뒤에 시작한 상태 확인이 통과하면 업데이트는 풀리고, 수정 자리 규칙은 그대로', async () => {
  const l = new gate.Locks()
  const who = (runId) => ({ runId, roomId: runId, roomName: runId })
  l.claim('p', who('a'))
  l.sending('p', 'a')
  const old = l.mark()
  l.settled('p', 'a', false)
  l.runEnded('a')
  l.looked('p', old) // 변경 전에 시작한 확인
  assert.equal(l.open('p'), 'unsure')
  l.looked('p', l.mark())
  assert.equal(l.open('p'), null)
  assert.equal(l.claim('p', who('b')).ok, true)
  assert.equal(l.sending('p', 'b'), false) // 새 방은 여전히 스스로 새로 봐야 함
  l.stateRead('p', 'b', l.mark())
  assert.equal(l.sending('p', 'b'), true)
  const e = editor()
  const k = desk(e)
  const lose = async (runId) => {
    e.set({ error: RELOADING })
    assert.match((await k.hub.call({ ...SESSION, runId }, ...CREATE, signal())).text, /확인 필요/)
    e.set({ error: undefined })
    k.hub.runEnded(runId)
    assert.equal(k.hub.using(), 'unsure')
  }
  await lose('one')
  assert.equal((await k.hub.call({ ...SESSION, runId: 'two' }, 'console_get', {}, signal())).ok, true)
  assert.equal(k.hub.using(), null)
  await lose('three')
  e.set({ status: { ...STATE, projectPath: join(root, 'other') } }) // 검사를 통과하지 못하면 그대로
  await k.hub.call({ ...SESSION, runId: 'four' }, 'console_get', {}, signal())
  assert.equal(k.hub.using(), 'unsure')
  e.set({ status: { ...STATE, projectPath: e.dir } })
  const up = await e.link.ensure() // 연결 테스트가 하는 일
  await k.hub.lookAfter(SESSION.project, e.link, up.gen, () => true)
  assert.equal(k.hub.using(), null)
  e.link.dispose()
})
await test('[1B 검토 4] 입력이 깨져도 프로세스가 진짜 끝나야 끝난 것이고, 살아 있으면 꺼 버림, 기다림은 상한까지', async () => {
  const c = new StdioClient(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: root, env: { ...process.env } })
  let over = false
  void c.ended.then(() => (over = true))
  await sleep(200)
  c.child.stdin.destroy(new Error('EPIPE'))
  await waitFor(() => over, '강제 종료')
  assert.equal(c.child.exitCode !== null || c.child.signalCode !== null, true)
  const e = editor()
  await e.link.ensure()
  const real = e.link.client
  e.link.procs.add({ ended: new Promise(() => undefined) }) // 끝내 안 끝나는 것
  const from = Date.now()
  assert.equal(await e.link.rest(), false)
  assert.ok(Date.now() - from < 8000)
  assert.equal(real.alive, false)
  e.link.dispose()
})
await test('[1B 검토 6] 붙자마자 죽기를 되풀이하면 세 번에서 멈추고, 오래 버틴 뒤에는 처음부터 셈', async () => {
  const e = editor()
  e.wanted = true
  await e.link.ensure()
  for (let i = 0; i < 3; i++) {
    e.link.client.kill()
    await waitFor(() => e.link.state === 'connected', '다시 붙음')
  }
  e.link.client.kill()
  assert.deepEqual([e.link.state, e.link.problem], ['failed', SAY('lost')])
  await sleep(400)
  assert.equal(e.starts.length, 4)
  assert.equal((await e.link.ensure()).ok, true) // 다음 요청은 됨
  e.link.upAt -= 31_000
  e.link.client.kill()
  assert.equal(e.link.state, 'reconnecting')
  e.link.dispose()
})
await test('[1B 검토 7] 스위치를 끄면 재시도도 기다리던 요청도 바로 멈춤, 다시 켠 뒤 요청은 됨', async () => {
  const e = editor()
  e.wanted = true
  e.why = 'busy'
  const k = desk(e)
  await e.link.ensure()
  e.set({ outage: RELOADING })
  const one = k.hub.call(SESSION, 'console_get', {}, signal())
  await waitFor(() => e.starts.length >= 3, '재시도')
  const from = Date.now()
  e.wanted = false
  k.state = live({}, { on: false })
  k.hub.withdraw(SESSION.roomId)
  e.link.settle()
  assert.equal((await one).reason, 'off')
  assert.ok(Date.now() - from < 200)
  await waitFor(() => e.link.state === 'off', '꺼짐')
  const n = e.starts.length
  await sleep(500)
  assert.deepEqual([e.starts.length, e.link.state], [n, 'off'])
  await waitFor(() => !e.held, '프로세스 정리')
  // 그만두는 중에 온 새 요청은 새로 연결
  e.set({ outage: undefined, slowList: 200 })
  const ctl = new AbortController()
  const gone = e.link.ensure(ctl.signal)
  await sleep(80)
  ctl.abort()
  assert.equal((await gone).why, 'cancelled')
  assert.equal((await e.link.ensure()).ok, true)
  e.link.dispose()
})
await test('[1B 검토 8] 연결됐지만 컴파일 중이면 카드 전에 잠깐 기다림, 재생 중이면 바로 안내', async () => {
  const e = editor()
  const st = (o) => ({ status: { ...STATE, projectPath: e.dir, ...o } })
  const k = desk(e)
  e.set(st({ compiling: true }))
  setTimeout(() => e.set(st({})), 250)
  assert.equal((await k.hub.call(SESSION, ...CREATE, signal())).ok, true)
  assert.equal(k.cards.length, 1)
  e.set(st({ compiling: true }))
  const from = Date.now()
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.reason, k.cards.length], ['editor-busy', 1])
  assert.ok(Date.now() - from >= 900)
  e.set(st({ playMode: 'playing' }))
  const t = Date.now()
  assert.match((await k.hub.call(SESSION, ...CREATE, signal())).text, /재생/)
  assert.ok(Date.now() - t < 700)
  e.link.dispose()
})
await test('[1B] 카드가 뜬 채 에디터가 알림 없이 꺼져도 카드를 거둠, 답이 늦을 뿐이면 카드는 그대로', async () => {
  const e = editor({ beatMs: 50 })
  const k = desk(e, { answer: untilAbort })
  const one = k.hub.call(SESSION, ...CREATE, signal())
  await waitFor(() => k.cards.length === 1, '카드')
  await sleep(300)
  assert.equal(e.link.state, 'connected')
  e.set({ slow: { editor_status: 400 } })
  await sleep(600)
  assert.equal(k.cards.length === 1 && e.link.state === 'connected', true)
  e.set({ slow: undefined, outage: GONE })
  assert.equal((await one).reason, 'not-connected')
  await sleep(150)
  assert.equal(e.link.beat, undefined)
  assert.equal(e.calls('gameobject_create').length, 0)
  e.link.dispose()
})

for (const e of editors) e.link.dispose()
await waitFor(() => editors.every((e) => !e.held), '모두 꺼짐')
// ---------- 1B: 끊김 복구 · 원인 글 · 업데이트와 함께 쓰기 ----------
await test('[1B] 원인마다 한국어 원인 한 줄 + 할 일 한 줄', () => {
  for (const t of [...unity.TROUBLES, 'again']) {
    assert.equal(PROBLEMS[t]?.length, 2, t)
    for (const l of PROBLEMS[t]) assert.match(l, /[가-힣].*\.$/, t)
  }
  assert.deepEqual(['ready', 'closed', 'busy', 'dialog', 'safeMode', 'pipelinePending', 'error', 'unknown'].map(unity.troubleOf), ['lost', 'closed', 'busy', 'dialog', 'safeMode', 'pending', 'unknown', 'unknown'])
})
await test('[1B] 에디터가 답하지 못한 글만 끊김으로 봄 (에디터의 거절은 아님)', () => {
  for (const text of [RELOADING, GONE, 'Error: No Pipeline instance found for project: C:\\x.', "Error: Failed to execute command 'editor status': Connection reset by server"]) assert.equal(unity.isOutage({ text, isError: true }), true, text)
  assert.equal(unity.isOutage({ text: GONE, isError: false }), false) // 콘솔에 적힌 같은 글
  assert.equal(unity.isOutage({ text: 'Error: Pipeline server returned 400 Bad Request: Not Found.', isError: true }), false)
})
await test('[1B] unity mcp 가 죽으면 1·5·15초 간격으로 다시 연결, 새 연결도 프로젝트 확인을 모두 거침', async () => {
  const e = editor()
  e.wanted = true
  await e.link.ensure()
  const before = e.calls('editor_status').length
  e.link.client.kill()
  assert.equal(e.link.state, 'reconnecting')
  assert.equal(e.link.verdict('console_get'), undefined)
  await waitFor(() => e.link.state === 'connected', '복구')
  assert.deepEqual([e.link.gen, e.starts.length, e.calls('editor_status').length], [2, 2, before + 1])
  assert.ok(e.starts[1] - e.starts[0] >= 35)
  // 다시 붙은 것이 다른 프로젝트면 쓰지 않음
  e.set({ status: { ...STATE, projectPath: join(root, 'other') } })
  e.link.client.kill()
  await waitFor(() => e.link.state === 'failed', '다른 프로젝트')
  assert.equal(e.link.problem, SAY('wrongProject'))
  const r = await desk(e).hub.call(SESSION, 'console_get', {}, signal())
  assert.deepEqual([r.reason, e.calls('console_get').length], ['wrong-project', 0])
  e.link.dispose()
})
await test('[1B] 세 번 해도 안 되면 failed + 원인, 그 뒤 저절로는 그만, 다음 요청 때 다시', async () => {
  const e = editor()
  e.wanted = true
  await e.link.ensure()
  e.set({ outage: GONE })
  e.link.client.kill()
  await waitFor(() => e.link.state === 'failed', '포기')
  assert.deepEqual([e.starts.length, e.link.problem], [4, SAY('closed')])
  assert.ok(e.seen.every(([s]) => s !== 'failed' || e.starts.length === 4))
  await sleep(400)
  assert.equal(e.starts.length, 4)
  const k = desk(e)
  const no = await k.hub.call(SESSION, 'console_get', {}, signal())
  assert.equal(no.text, gate.refuseText('not-connected', SAY('closed'))) // AI 의 글 = 화면의 글
  assert.equal(e.link.problem, SAY('closed'))
  // Unity 창이 켜진 에디터를 보면 옛 "꺼져 있어요" 는 지움
  e.link.seenReady()
  assert.deepEqual([e.link.state, e.link.problem], ['off', ''])
  e.set({ outage: undefined })
  assert.equal((await k.hub.call(SESSION, 'console_get', {}, signal())).ok, true)
  e.link.dispose()
})
await test('[1B] 쓰는 실행이 없으면 저절로 다시 연결하지 않고, 실행이 끝나면 그만둠', async () => {
  const e = editor()
  await e.link.ensure()
  e.link.client.kill()
  assert.equal(e.link.state, 'off')
  await sleep(300)
  assert.equal(e.starts.length, 1)
  e.wanted = true
  await e.link.ensure()
  e.link.client.kill()
  e.wanted = false
  e.link.settle()
  assert.equal(e.link.state, 'off')
  await sleep(300)
  assert.equal(e.starts.length, 2)
  e.link.dispose()
})
await test('[1B] 컴파일로 잠깐 답이 없으면 고장으로 보이지 않고, 조회는 기다렸다가 이어짐', async () => {
  const e = editor()
  e.wanted = true
  e.why = 'busy'
  const k = desk(e)
  assert.equal((await k.hub.call(SESSION, 'console_get', {}, signal())).ok, true)
  e.set({ outage: RELOADING })
  const one = k.hub.call(SESSION, 'console_get', {}, signal())
  await sleep(900) // 정해 둔 세 번보다 오래
  assert.deepEqual([e.link.state, e.link.problem], ['reconnecting', SAY('again')])
  e.set({ outage: undefined })
  assert.equal((await one).ok, true)
  assert.ok(e.seen.every(([s]) => s !== 'failed'))
  assert.equal(k.records.at(-1).outcome, 'ok')
  e.link.dispose()
})
await test('[1B] 기다려도 컴파일이 안 끝나면 "컴파일 중" 으로 거절, 테스트(실행 없음)도 기다림', async () => {
  const e = editor({ waitMs: 300 })
  e.why = 'busy'
  e.set({ outage: RELOADING })
  const r = await desk(e).hub.call(SESSION, 'console_get', {}, signal())
  assert.deepEqual([r.reason, r.text], ['editor-busy', gate.refuseText('editor-busy', SAY('busy'))])
  assert.ok(e.starts.length > 1)
  assert.deepEqual([e.link.state, e.link.problem], ['failed', SAY('busy')])
  assert.equal(e.seen.filter(([s]) => s === 'failed').length, 1)
  e.link.dispose()
})
await test('[1B] 카드 전에 끊기면 새 연결로 한 번 더 보고, 카드는 한 번', async () => {
  const e = editor()
  e.wanted = true
  e.why = 'busy'
  const k = desk(e)
  await e.link.ensure()
  e.set({ outage: RELOADING })
  setTimeout(() => e.set({ outage: undefined }), 200)
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.deepEqual([r.ok, k.cards.length, e.calls('gameobject_create').length], [true, 1, 1])
  e.link.dispose()
})
await test('[1B] 카드가 뜬 채 에디터가 꺼지면 카드를 거두고, 다시 붙어도 보내지 않음', async () => {
  const e = editor()
  e.wanted = true
  const k = desk(e, { answer: untilAbort })
  const one = k.hub.call(SESSION, ...CREATE, signal())
  await waitFor(() => k.cards.length === 1, '카드')
  // unity mcp 는 살아 있고, 도구 목록이 바뀌었다는 알림만 옴
  e.set({ outage: GONE })
  e.link.client.onNotice('notifications/tools/list_changed')
  const r = await one
  assert.equal(r.reason, 'not-connected')
  assert.match(r.text, /승인을 기다리는 동안/)
  e.set({ outage: undefined })
  await waitFor(() => e.link.state === 'connected', '복구')
  await sleep(200)
  assert.deepEqual([e.calls('gameobject_create').length, k.cards.length], [0, 1])
  e.link.dispose()
})
await test('[1B] 도구 모양이 다르다는 말은 에디터가 준비됐는데도 다를 때만', async () => {
  const e = editor({ noMark: 'editor_status' })
  e.why = 'lost'
  assert.equal((await e.link.ensure()).text, SAY('toolMismatch'))
  e.why = 'dialog'
  assert.equal((await e.link.ensure()).text, SAY('dialog'))
  e.link.dispose()
})
await test('[1B] 보내는 중 끊긴 변경: 확인 필요, 다시 붙어도 다시 보내지 않고 조회한 뒤에만 다음 변경', async () => {
  const e = editor()
  e.wanted = true
  const k = desk(e)
  e.set({ die: 'gameobject_create' })
  const r = await k.hub.call(SESSION, ...CREATE, signal())
  assert.match(r.text, /확인 필요/)
  assert.equal(k.hub.using(), 'unsure')
  e.set({ die: undefined })
  await waitFor(() => e.link.state === 'connected', '복구')
  await sleep(200)
  assert.equal(e.calls('gameobject_create').length, 1)
  assert.equal((await k.hub.call(SESSION, ...CREATE, signal())).ok, true)
  assert.equal(k.hub.using(), null)
  // unity mcp 는 살아 있고 에디터만 답하지 못해도 같음
  e.set({ error: RELOADING })
  assert.match((await k.hub.call(SESSION, ...CREATE, signal())).text, /확인 필요/)
  e.link.dispose()
})
await test('[1B] 에디터를 껐다 켰거나 도구가 바뀌었다고 하면 다음 요청 전에 새 연결로 다시 확인', async () => {
  const e = editor()
  await e.link.ensure()
  e.mark = 'E2'
  assert.deepEqual(await e.link.ensure(), { ok: true, gen: 2 })
  e.link.client.onNotice('notifications/tools/list_changed')
  assert.deepEqual(await e.link.ensure(), { ok: true, gen: 2 }) // 확인해 보니 그대로 (켠 지 5초쯤 늘 한 번 옴)
  e.set({ noMark: 'console_get' })
  e.link.client.onNotice('notifications/tools/list_changed')
  assert.deepEqual(await e.link.ensure(), { ok: true, gen: 3 })
  assert.equal(e.link.verdict('console_get'), 'change')
  e.link.dispose()
})
await test('[1B] 답이 너무 늦으면 원인 글로 거절하고 같은 조회를 되풀이하지 않음', async () => {
  const e = editor()
  const k = desk(e)
  await e.link.ensure()
  const real = e.link.call.bind(e.link)
  e.link.call = (g, t, a) => real(g, t, a, 100)
  e.set({ slow: { console_get: 1000 } })
  const r = await k.hub.call(SESSION, 'console_get', {}, signal())
  assert.deepEqual([r.reason, r.text, e.calls('console_get').length], ['editor-busy', gate.refuseText('editor-busy', SAY('slow')), 1])
  e.link.dispose()
})
await test('[1B] 업데이트: 쉬는 연결은 끄고(프로세스가 끝난 뒤) 진행, 쓰는 중이면 끄지 않음, 들어온 요청은 안내', async () => {
  const e = editor()
  await e.link.ensure()
  assert.deepEqual([e.held, e.link.inUse], [1, false])
  await e.link.rest()
  assert.deepEqual([e.held, e.link.state], [0, 'off'])
  const k = desk(e, { answer: untilAbort })
  const ctl = new AbortController()
  const one = k.hub.call(SESSION, ...CREATE, ctl.signal)
  await waitFor(() => k.cards.length === 1, '카드')
  assert.deepEqual([e.link.inUse, k.hub.using(), k.hub.using('다른 프로젝트')], [true, 'request', null])
  await e.link.rest()
  assert.equal(e.link.state, 'connected')
  ctl.abort()
  await one
  await e.link.rest()
  e.trouble = 'updating'
  const r = await k.hub.call(SESSION, 'console_get', {}, signal())
  assert.equal(r.text, gate.refuseText('not-connected', SAY('updating')))
  assert.deepEqual([e.link.state, e.link.problem], ['off', '']) // 끝나면 사라질 말이라 화면에 남기지 않음
  e.link.dispose()
})
await test('[1B F2] 도구 모양: 좁은 범위·글자 목록·모르는 규칙·잘못된 required·같은 이름 둘', async () => {
  const v = (name, f) => {
    const t = structuredClone(serverTool(def(name)))
    f(t.inputSchema, t.inputSchema.properties)
    return tool.serverVerdict(def(name), t)
  }
  assert.equal(v('console_get', () => undefined), 'read')
  // 서버가 제한을 말하지 않는 것은 실제 모양 (CLI 1.4.0)
  assert.equal(v('console_get', (_s, p) => (p.tail = { type: 'integer', description: 'x', default: 100 })), 'read')
  assert.equal(v('gameobject_create', (_s, p) => (p.primitive = { type: 'string' })), 'change')
  assert.equal(v('gameobject_create', (_s, p) => p.primitive.enum.push('torus')), 'change')
  const bad = {
    '글자 목록이 줄어듦': ['gameobject_create', (_s, p) => p.primitive.enum.pop()],
    '없던 글자 목록': ['gameobject_create', (_s, p) => (p.name.enum = ['a'])],
    '숫자 범위가 좁음': ['console_get', (_s, p) => (p.tail.maximum = 10)],
    '범위가 숫자가 아님': ['console_get', (_s, p) => (p.tail.minimum = '1')],
    '모르는 규칙': ['console_get', (_s, p) => (p.level.pattern = '^x$')],
    '전체 규칙': ['console_get', (s) => (s.anyOf = [{ required: ['tail'] }])],
    'required 가 배열이 아님': ['console_get', (s) => (s.required = 'tail')],
    'required 가 다름': ['gameobject_set_transform', (s) => (s.required = ['position'])],
    '칸 수가 다름': ['gameobject_set_transform', (_s, p) => (p.position.maxItems = 2)]
  }
  for (const [name, [t, f]] of Object.entries(bad)) assert.equal(v(t, f), null, name)
  const e = editor({ twice: 'console_get' })
  assert.equal((await e.link.ensure()).ok, true)
  assert.deepEqual([e.link.verdict('console_get'), e.link.verdict('scene_list_open')], [null, 'read'])
  e.link.dispose()
})
await test('[1B F3] 전달 프로그램: 기다리는 호출 32개·목록 8개까지, 창구: 1분에 목록 60번 넘으면 끊음', async () => {
  // 표를 받기만 하고 준비됐다고 하지 않는 창구
  const quiet = new ExtPipe({ redeem: () => ({ runId: 'q' }), list: () => [], call: () => new Promise(() => undefined) })
  await quiet.start()
  const c = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AIHUB_EXT_PIPE: quiet.path, AIHUB_EXT_TOKEN: 'x' }, stdio: ['pipe', 'pipe', 'inherit'] })
  let out = ''
  c.stdout.on('data', (d) => (out += d))
  const msgs = () => out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  // 한 묶음으로 보내야 준비되기 전에 모두 기다림
  const list = (id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} })
  const callLine = (id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'editor_status', arguments: {} } })
  c.stdin.write([...Array(10)].map((_, i) => list(100 + i)).concat([...Array(35)].map((_, i) => callLine(i + 1))).join('\n') + '\n')
  await waitFor(() => msgs().filter((m) => m.error).length === 2 && msgs().filter((m) => /너무 많이/.test(m.result?.content?.[0]?.text ?? '')).length >= 3, '상한')
  c.stdin.end()
  quiet.dispose()
  const p = new ExtPipe({ redeem: () => ({ runId: 'p' }), list: () => [], call: async () => ({ ok: true, text: '', isError: false }) })
  await p.start()
  const s = connect(p.path)
  let ended = false
  s.on('error', () => undefined)
  s.on('data', () => undefined)
  s.on('close', () => (ended = true))
  s.write('{"t":"hello","ticket":"x"}\n' + '{"t":"list"}\n'.repeat(30))
  await sleep(200)
  assert.equal(ended, false)
  s.write('{"t":"list"}\n'.repeat(200))
  await waitFor(() => ended, '끊음')
  p.dispose()
})

for (const d of projects) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
console.log(`\n${n} tests passed`)
process.exit(0)

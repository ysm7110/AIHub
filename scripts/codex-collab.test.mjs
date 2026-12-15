// Claude 협업(Codex 방이 스스로 Claude 를 부름) 시험, 앱·AI 호출 없이: node scripts/codex-collab.test.mjs (Node 22.18+)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// main 쪽 코드는 확장자 없이 import 하므로 .ts 를 붙여 줌
const hooks = registerHooks({
  resolve(id, context, next) {
    return next(id === './winSandboxCore' ? id + '.ts' : id, context)
  }
})
const core = await import('../src/main/codex/collabCore.ts')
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
const make = (mode = 'review', cwd = roomDir, max = 3, sec = 660) => core.collabConfig(paths, mode, cwd, max, sec)
const clone = (o) => JSON.parse(JSON.stringify(o))
const server = (c) => c.mcp_servers['aihub-agents']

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
    assert.match(core.collabBusyLine('방1'), /'방1'.*검토만/)
  })

  // ---------- 설정 객체 ----------

  await test('협업 설정 객체의 모양', () => {
    assert.deepEqual(make('dev', roomDir, 5, 660), {
      mcp_servers: {
        'aihub-agents': {
          command: process.execPath,
          args: [SCRIPT, '--for', 'codex', '--data', dataDir],
          enabled: true,
          tool_timeout_sec: 660,
          env: { ELECTRON_RUN_AS_NODE: '1', AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '5' },
          tools: { ask_claude: { approval_mode: 'approve' } }
        }
      }
    })
    assert.equal(core.isCollabConfig(make()), true)
    assert.equal(core.isCollabConfig(make('dev')), true)
    // 한도는 1~10 으로, 기다리는 시간은 2분~61분으로 맞춰짐
    assert.equal(server(make('review', roomDir, 99)).env.AIHUB_COLLAB_MAX, '3')
    assert.equal(server(make('review', roomDir, 0)).env.AIHUB_COLLAB_MAX, '3')
    assert.equal(server(make('review', roomDir, 10)).env.AIHUB_COLLAB_MAX, '10')
    assert.equal(server(make('review', roomDir, 3, 5)).tool_timeout_sec, 120)
    assert.equal(server(make('review', roomDir, 3, 999999)).tool_timeout_sec, 3660)
  })

  await test('한 글자라도 다른 키·값은 거부', () => {
    const bad = (change) => {
      const c = clone(make())
      change(c, server(c))
      assert.equal(core.isCollabConfig(c), false, change.toString())
    }
    bad((c) => { c.approval_policy = 'never' })
    bad((c) => { c.mcp_servers.other = { command: 'x' } })
    bad((c) => { c.mcp_servers['aihub_agents'] = c.mcp_servers['aihub-agents']; delete c.mcp_servers['aihub-agents'] })
    bad((_, s) => { s.default_tools_approval_mode = 'approve' })
    bad((_, s) => { s.tools.ask_claude.approval_mode = 'auto' })
    bad((_, s) => { s.tools.ask_claude.approval_mod = 'approve'; delete s.tools.ask_claude.approval_mode })
    bad((_, s) => { s.tools.ask_claude.extra = 1 })
    bad((_, s) => { s.tools.ask_antigravity = { approval_mode: 'approve' } })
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
    bad((_, s) => { s.env.ELECTRON_RUN_AS_NODE = '0' })
    bad((_, s) => { s.env.ANTHROPIC_API_KEY = 'x' })
    bad((_, s) => { delete s.env.AIHUB_COLLAB_MAX })
    bad((_, s) => { s.startup_timeout_sec = 5 })
    for (const v of [null, undefined, [], 'x', {}, { mcp_servers: [] }, [make()]]) assert.equal(core.isCollabConfig(v), false)
  })

  await test('실행에 넘길 수 있는 config: 없음 / Windows 값 / 협업 / 둘 다', () => {
    const win = { windows: { sandbox: 'unelevated' } }
    const ok = (c, sandbox = 'read-only', cwd = roomDir) => assert.equal(core.codexConfigProblem(c, sandbox, cwd), null)
    const no = (c, sandbox = 'read-only', cwd = roomDir) => assert.ok(core.codexConfigProblem(c, sandbox, cwd))
    assert.equal(core.mergeCodexConfig(undefined, undefined), undefined)
    assert.deepEqual(core.mergeCodexConfig(win, undefined), win)
    ok(undefined)
    ok(win)
    ok(make())
    ok(core.mergeCodexConfig(win, make()))
    ok(core.mergeCodexConfig(win, make('dev')), 'workspace-write')
    ok(make('review'), 'workspace-write') // 수정 허용 방에서 검토만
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

  // ---------- 대상 판정 ----------

  await test('협업을 적용하는 실행', () => {
    const base = {
      engine: 'codex', collab: 'review', permission: 'read', human: true, scheduled: false,
      claudeReviewOnce: false, compacting: false, teamRoom: false, compareRoom: false
    }
    const of = (patch) => core.collabModeFor({ ...base, ...patch })
    assert.equal(of({}), 'review')
    assert.equal(of({ permission: 'edit' }), 'review')
    assert.equal(of({ collab: 'dev', permission: 'edit' }), 'dev')
    assert.equal(of({ collab: 'dev', permission: 'read' }), 'review') // 읽기 방의 dev 는 검토로 낮춤
    assert.equal(of({ collab: undefined }), null) // 끔
    assert.equal(of({ collab: 'off' }), null)
    assert.equal(of({ scheduled: true }), null) // 예약
    assert.equal(of({ human: false }), null) // 비교 보내기 · 회의 참가자
    assert.equal(of({ claudeReviewOnce: true }), null)
    assert.equal(of({ compacting: true }), null)
    assert.equal(of({ teamRoom: true }), null)
    assert.equal(of({ compareRoom: true }), null)
    assert.equal(of({ engine: 'claude' }), null)
    assert.equal(of({ engine: 'antigravity' }), null)
  })

  await test('방 설정 읽기와 한도 값', () => {
    assert.equal(core.roomCollab('codex', 'review'), 'review')
    assert.equal(core.roomCollab('codex', 'dev'), 'dev')
    assert.equal(core.roomCollab('codex', 'off'), undefined)
    assert.equal(core.roomCollab('codex', null), undefined)
    assert.equal(core.roomCollab('codex', 'DEV'), undefined)
    assert.equal(core.roomCollab('claude', 'dev'), undefined)
    assert.equal(core.clampCollabMax(1), 1)
    assert.equal(core.clampCollabMax(10), 10)
    for (const v of [0, 11, 2.5, '3', null, undefined]) assert.equal(core.clampCollabMax(v), 3)
  })

  await test('Codex 에게 주는 안내 글', () => {
    const review = core.collabLead('review', 3)
    const dev = core.collabLead('dev', 5)
    assert.match(review, /ask_claude/)
    assert.match(review, /읽기 전용 검토/)
    assert.match(review, /최대 3번/)
    assert.match(review, /그대로 실행하지 말고/)
    assert.doesNotMatch(review, /같은 파일을 고치지/)
    assert.match(dev, /개발 맡기기/)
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
    assert.equal(core.COLLAB_FAIL_MARK, helper.COLLAB_FAIL_MARK)
    const kind = core.collabFailKind
    assert.equal(kind('tool call requires approval but the approval policy is never'), 'off')
    assert.equal(kind(helper.COLLAB_TEXT.limit(3)), 'limit')
    assert.equal(kind(helper.COLLAB_TEXT.notAllowed), 'notAllowed')
    assert.equal(kind(helper.COLLAB_TEXT.outside), 'notAllowed')
    assert.equal(kind(helper.COLLAB_TEXT.busy), 'busy')
    assert.equal(kind(helper.COLLAB_TEXT.login), 'login')
    assert.equal(kind(helper.COLLAB_TEXT.usage), 'usage')
    assert.equal(kind('prompt is required.'), 'input')
    assert.equal(kind('Claude Code 가 10분 안에 끝나지 않아 멈췄어요. (timed out; split the task into smaller parts)'), 'timeout')
    assert.equal(kind('timed out awaiting tools/call after 660s'), 'timeout')
    assert.equal(kind('Claude Code 실행을 취소했어요. (cancelled)'), 'cancelled')
    assert.equal(kind('Claude Code(claude.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (claude.exe not found)'), 'connect')
    assert.equal(kind('MCP startup failed'), 'connect')
    assert.equal(kind(''), 'connect')
    for (const k of ['off', 'limit', 'notAllowed', 'busy', 'input', 'login', 'usage', 'timeout', 'cancelled', 'connect']) {
      assert.ok(core.collabFailLine(k).length > 5)
      assert.doesNotMatch(core.collabFailLine(k), /\n/)
    }
    assert.match(core.COLLAB_OFF_LINE, /\/claude-review/)
  })

  // ---------- MCP 스크립트 (순수 함수) ----------

  await test('스크립트: collab 환경값 읽기', () => {
    const of = (env, side = 'codex') => helper.collabOf(env, side)
    assert.equal(of({}), null)
    assert.equal(of({ AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '3' }), null) // 모드가 없으면 협업 아님
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir }), { mode: 'review', cwd: roomDir, max: 3 })
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '10' }), { mode: 'dev', cwd: roomDir, max: 10 })
    for (const max of ['0', '11', 'abc', '3.5', '-1', '']) {
      assert.equal(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: max }).max, 3)
    }
    const refused = { error: true }
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: '', AIHUB_COLLAB_CWD: roomDir }), refused)
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'full', AIHUB_COLLAB_CWD: roomDir }), refused)
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review' }), refused)
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: 'room' }), refused)
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: join(tmp, 'missing') }), refused)
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: SCRIPT }), refused) // 폴더가 아니라 파일
    assert.deepEqual(of({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir }, 'claude'), refused)
  })

  await test('스크립트: 도구 목록은 ask_claude 하나', () => {
    assert.deepEqual(helper.toolNames('codex', 0, true, true), ['ask_claude'])
    assert.deepEqual(helper.toolNames('codex', 0, false, true), ['ask_claude'])
    assert.deepEqual(helper.toolNames('claude', 0, true, true), [])
    assert.deepEqual(helper.toolNames('codex', 1, false, true), []) // 도우미 안에서는 없음
    // 협업이 아닐 때는 그대로
    assert.deepEqual(helper.toolNames('codex', 0, true), ['ask_claude', 'ask_antigravity'])
    assert.deepEqual(helper.toolNames('codex', 0, false), ['ask_claude'])
    assert.deepEqual(helper.toolNames('claude', 0, false), ['ask_codex'])
  })

  await test('스크립트: cwd 는 방 폴더이거나 그 안', () => {
    assert.equal(helper.collabCwd(roomDir, roomDir), roomDir)
    assert.equal(helper.collabCwd(roomDir, subDir), subDir)
    assert.equal(helper.collabCwd(roomDir, join(roomDir, 'src', '..')), roomDir)
    assert.equal(helper.collabCwd(roomDir, otherDir), null)
    assert.equal(helper.collabCwd(roomDir, sibling), null)
    assert.equal(helper.collabCwd(roomDir, tmp), null) // 윗 폴더
    assert.equal(helper.collabCwd(roomDir, join(subDir, '..', '..', 'other')), null)
    assert.equal(helper.collabCwd(roomDir, join(roomDir, 'missing')), null)
    if (process.platform === 'win32') {
      assert.equal(helper.collabCwd(roomDir, subDir.toUpperCase()), subDir.toUpperCase()) // 대소문자만 다름
      assert.equal(helper.collabCwd(roomDir.toUpperCase(), roomDir.toLowerCase()), roomDir.toUpperCase())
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
    // 협업이 아닐 때는 그대로
    assert.deepEqual(helper.claudeArgs(off, null), readOnly)
    assert.deepEqual(helper.claudeArgs(on, null), [
      '-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--permission-mode', 'acceptEdits'
    ])
    assert.deepEqual(helper.claudeArgs(helper.mergeOptions({ claudeModel: 'sonnet' }), null, 'dev').slice(-2), ['--model', 'sonnet'])
  })

  await test('스크립트: 협업일 때만 API 키·다른 서비스 환경값 제거', () => {
    const env = {
      Path: 'x', ANTHROPIC_API_KEY: 'k', Anthropic_Auth_Token: 't', ANTHROPIC_BASE_URL: 'u',
      CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1',
      AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '3',
      CLAUDECODE: '1', ELECTRON_RUN_AS_NODE: '1', OTHER: 'keep'
    }
    assert.deepEqual(helper.childEnv(env, 0, true), { Path: 'x', OTHER: 'keep', AIHUB_SUBAGENT_DEPTH: '1', NO_COLOR: '1' })
    const plain = { ...env, AIHUB_SUBAGENT_DEPTH: '1', NO_COLOR: '1' }
    delete plain.CLAUDECODE
    delete plain.ELECTRON_RUN_AS_NODE
    assert.deepEqual(helper.childEnv(env, 0), plain) // 협업이 아니면 지금과 같음
    assert.deepEqual(helper.childEnv(env, 0, false), plain)
    assert.equal(Object.keys(env).length, 13) // 원본은 건드리지 않음
  })

  await test('스크립트: Claude 실패 글 분류', () => {
    assert.equal(helper.claudeFailKind('Invalid API key · Please run /login'), 'login')
    assert.equal(helper.claudeFailKind('Not logged in'), 'login')
    assert.equal(helper.claudeFailKind('Claude AI usage limit reached|1700000000'), 'usage')
    assert.equal(helper.claudeFailKind("You've hit your limit"), 'usage')
    assert.equal(helper.claudeFailKind('API Error: 429 too many requests'), 'usage')
    assert.equal(helper.claudeFailKind('something else'), '')
    assert.equal(helper.claudeFailKind(''), '')
  })

  // ---------- MCP 스크립트 (실제 프로세스, 가짜 claude) ----------
  // claude.exe 자리에 node.exe 를 넣음: 넘겨받은 인자를 모르는 옵션이라며 바로 끝나므로 "실패한 실행"이 됨(AI 호출 없음)

  // Windows 가 아닌 곳(GitHub 검사)에서는 .exe 가 없어 "찾지 못함" 실패가 됨: 어느 쪽이든 실패한 호출로 셈
  const failHead = process.platform === 'win32' ? 'Claude Code 실행이 실패했어요.' : 'Claude Code(claude.exe)를 찾지 못했어요.'
  writeFileSync(join(dataDir, 'subagents.runtime.json'), JSON.stringify({ version: 1, claudeExe: process.execPath, codexExe: null, agy: null, defaults: {} }))

  function startServer(extraEnv, side = 'codex') {
    const env = { ...process.env, ...extraEnv }
    for (const k of Object.keys(env)) {
      if (/^AIHUB_(COLLAB_|SUBAGENT_)/.test(k) && !(k in extraEnv)) delete env[k]
    }
    const child = spawn(process.execPath, [SCRIPT, '--for', side, '--data', dataDir], { env, stdio: ['pipe', 'pipe', 'ignore'] })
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
    const ask = async (args) => {
      const r = await request('tools/call', { name: 'ask_claude', arguments: args })
      return { isError: r.isError, text: r.content[0].text }
    }
    const close = () =>
      new Promise((resolve) => {
        child.on('exit', resolve)
        child.stdin.end()
      })
    return { request, ask, close }
  }

  await test('실행: 협업 모드는 ask_claude 만, 폴더 밖 cwd 거절, 한도는 실패도 셈', async () => {
    const s = startServer({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir, AIHUB_COLLAB_MAX: '2' })
    try {
      const list = await s.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude'])
      assert.match(list.tools[0].description, /Read-only/)
      const mark = helper.COLLAB_FAIL_MARK
      // 거절된 요청은 한도에 들지 않음
      const outside = await s.ask({ prompt: 'x', cwd: otherDir })
      assert.equal(outside.isError, true)
      assert.equal(outside.text, `${mark} ${helper.COLLAB_TEXT.outside}`)
      const empty = await s.ask({ prompt: '' })
      assert.equal(empty.text, `${mark} prompt is required.`)
      const agy = await s.request('tools/call', { name: 'ask_antigravity', arguments: { prompt: 'x' } })
      assert.equal(agy.isError, true)
      // 실행된(여기서는 실패한) 두 번
      const first = await s.ask({ prompt: 'x' })
      assert.equal(first.isError, true)
      assert.ok(first.text.startsWith(`${mark} ${failHead}`), first.text.slice(0, 80))
      const second = await s.ask({ prompt: 'x', cwd: subDir })
      assert.ok(second.text.startsWith(`${mark} ${failHead}`))
      // 세 번째부터는 한도
      for (let i = 0; i < 2; i++) {
        const third = await s.ask({ prompt: 'x' })
        assert.equal(third.isError, true)
        assert.equal(third.text, `${mark} ${helper.COLLAB_TEXT.limit(2)}`)
      }
    } finally {
      await s.close()
    }
  })

  await test('실행: dev 모드 설명, 이상한 환경값이면 모두 거절', async () => {
    const dev = startServer({ AIHUB_COLLAB_MODE: 'dev', AIHUB_COLLAB_CWD: roomDir })
    try {
      const list = await dev.request('tools/list')
      assert.deepEqual(list.tools.map((t) => t.name), ['ask_claude'])
      assert.match(list.tools[0].description, /may edit files/)
    } finally {
      await dev.close()
    }
    for (const env of [
      { AIHUB_COLLAB_MODE: 'full', AIHUB_COLLAB_CWD: roomDir },
      { AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: 'relative' },
      { AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: join(tmp, 'missing') }
    ]) {
      const s = startServer(env)
      try {
        const r = await s.ask({ prompt: 'x' })
        assert.equal(r.isError, true)
        assert.equal(r.text, `${helper.COLLAB_FAIL_MARK} ${helper.COLLAB_TEXT.notAllowed}`)
      } finally {
        await s.close()
      }
    }
    // 도우미 안(깊이 1)에서는 협업이어도 도구 없음
    const nested = startServer({ AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: roomDir, AIHUB_SUBAGENT_DEPTH: '1' })
    try {
      assert.deepEqual((await nested.request('tools/list')).tools, [])
    } finally {
      await nested.close()
    }
  })

  await test('실행: 협업 환경값이 없으면 지금과 같음(표시 없는 실패 글, 한도 없음)', async () => {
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

  await test('마이그레이션 0023: 기존 방·새 방 모두 기본값 off', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const dir = join(root, 'src', 'main', 'storage', 'migrations')
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort()
    assert.equal(files.at(-1), '0023_cc_collab.sql') // 가장 큰 번호 다음
    const db = new DatabaseSync(':memory:')
    const insert = (id) =>
      db.prepare("INSERT INTO cc_rooms (id, name, cwd, model, permission, created_at, updated_at) VALUES (?, 'n', 'c', 'default', 'read', 1, 1)").run(id)
    for (const f of files) {
      if (f === '0023_cc_collab.sql') insert('old') // 0023 전에 있던 방
      db.exec(readFileSync(join(dir, f), 'utf8'))
    }
    insert('new')
    const rows = db.prepare('SELECT id, collab FROM cc_rooms ORDER BY id').all()
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: 'new', collab: 'off' }, { id: 'old', collab: 'off' }])
    for (const r of rows) assert.equal(core.roomCollab('codex', r.collab), undefined)
    db.prepare("UPDATE cc_rooms SET collab = 'dev' WHERE id = 'old'").run()
    assert.equal(core.roomCollab('codex', db.prepare("SELECT collab FROM cc_rooms WHERE id = 'old'").get().collab), 'dev')
    db.close()
  })

  await test('기본 설정 파일의 한도', () => {
    const d = JSON.parse(readFileSync(join(root, 'config', 'subagents.default.json'), 'utf8'))
    assert.equal(d.collabMaxCalls, 3)
    assert.equal(core.COLLAB_MAX_DEFAULT, 3)
  })
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${n}개 통과`)

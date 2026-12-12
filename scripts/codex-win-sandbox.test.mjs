// Codex Windows 실행 제한 장치 순수 로직 시험 (앱 없이): node scripts/codex-win-sandbox.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  WIN_HINT_KEY,
  isWinSandboxConfig,
  userSetsWinSandbox,
  winReadOnlyHint,
  winSandboxCliArgs,
  winSandboxConfig,
  winSandboxFor,
  withLead
} from '../src/main/codex/winSandboxCore.ts'

// 도우미 스크립트(앱 밖에서 혼자 돎)는 같은 규칙을 옮겨 적어 둠: 두 구현이 같은 답을 내야 함
const helper = createRequire(import.meta.url)('../resources/aihub-agents-mcp.cjs')
const subagentDefaults = JSON.parse(readFileSync(new URL('../config/subagents.default.json', import.meta.url), 'utf8'))

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

test('앱이 넘기는 설정은 windows.sandbox = unelevated 하나뿐', () => {
  assert.deepEqual(winSandboxConfig(), { windows: { sandbox: 'unelevated' } })
  assert.equal(isWinSandboxConfig(winSandboxConfig()), true)
})

test('다른 값·다른 키가 섞이면 허용하지 않음', () => {
  assert.equal(isWinSandboxConfig({ windows: { sandbox: 'elevated' } }), false)
  assert.equal(isWinSandboxConfig({ windows: { sandbox: 'unelevated', extra: 1 } }), false)
  assert.equal(isWinSandboxConfig({ windows: { sandbox: 'unelevated' }, sandbox_mode: 'danger-full-access' }), false)
  assert.equal(isWinSandboxConfig({ approval_policy: 'never' }), false)
  assert.equal(isWinSandboxConfig({ windows: 'unelevated' }), false)
  assert.equal(isWinSandboxConfig({}), false)
  assert.equal(isWinSandboxConfig(null), false)
  assert.equal(isWinSandboxConfig([{ windows: { sandbox: 'unelevated' } }]), false)
})

test('config.toml 이 Windows 샌드박스를 이미 정했는지 넓게 알아봄', () => {
  assert.equal(userSetsWinSandbox('[windows]\nsandbox = "elevated"\n'), true)
  assert.equal(userSetsWinSandbox('[tui]\nx = 1\n\n[ windows ]\r\n  sandbox="unelevated"\r\n'), true)
  assert.equal(userSetsWinSandbox('windows.sandbox = "elevated"\n[tui]\nx = 1'), true)
  assert.equal(userSetsWinSandbox('windows = { sandbox = "elevated" }'), true)
  assert.equal(userSetsWinSandbox('windows . sandbox = "elevated"'), true)
  assert.equal(userSetsWinSandbox('["windows"]\nsandbox = "elevated"'), true)
  assert.equal(userSetsWinSandbox("['windows']\nsandbox = 'elevated'"), true)
  assert.equal(userSetsWinSandbox('[features]\nelevated_windows_sandbox = true'), true)
  assert.equal(userSetsWinSandbox('[windows]\nother = 1'), true)
  assert.equal(userSetsWinSandbox('[profiles.work.windows]\nsandbox = "elevated"'), true)
  assert.equal(userSetsWinSandbox('[profiles.work."windows"]\nx = 1'), true) // 표가 있으면 정한 것으로 봄(건드리지 않는 쪽)
})

test('정하지 않은 경우', () => {
  assert.equal(userSetsWinSandbox(''), false)
  assert.equal(userSetsWinSandbox('[tui]\nsandbox = "x"\n'), false)
  assert.equal(userSetsWinSandbox('# [windows]\n# sandbox = "elevated"\n'), false)
  assert.equal(userSetsWinSandbox('[mcp_servers.windows]\nsandbox = "x"\n'), false)
  assert.equal(userSetsWinSandbox("[mcp_servers.a]\ncommand = 'C:\\Windows\\System32\\cmd.exe'\n"), false)
})

test('Windows 에서만, 아무도 안 정했고 다 읽혔을 때만 넘김', () => {
  assert.deepEqual(winSandboxFor('win32', [], false), { windows: { sandbox: 'unelevated' } })
  assert.deepEqual(winSandboxFor('win32', ['[tui]\nx = 1'], false), { windows: { sandbox: 'unelevated' } })
  assert.equal(winSandboxFor('win32', ['[tui]\nx = 1', '[windows]\nsandbox = "elevated"'], false), undefined)
  assert.equal(winSandboxFor('win32', [], true), undefined) // 못 읽은 파일이 있으면 넘기지 않음
  assert.equal(winSandboxFor('darwin', [], false), undefined)
  assert.equal(winSandboxFor('linux', [''], false), undefined)
})

const WIN_ARG = ['-c', 'windows.sandbox="unelevated"']
const TOMLS = [
  '',
  '[tui]\nx = 1\n',
  '[tui]\nsandbox = "x"\n',
  '# [windows]\n# sandbox = "elevated"\n',
  '[mcp_servers.windows]\nsandbox = "x"\n',
  "[mcp_servers.a]\ncommand = 'C:\\Windows\\System32\\cmd.exe'\n",
  '[windows]\nsandbox = "elevated"\n',
  '[tui]\nx = 1\n\n[ windows ]\r\n  sandbox="unelevated"\r\n',
  'windows.sandbox = "elevated"\n[tui]\nx = 1',
  'windows = { sandbox = "elevated" }',
  'windows . sandbox = "elevated"',
  '["windows"]\nsandbox = "elevated"',
  "['windows']\nsandbox = 'elevated'",
  '[features]\nelevated_windows_sandbox = true',
  '[windows]\nother = 1',
  '  [WINDOWS]  # 설명\n',
  'model = "x"\nWindows.Sandbox="elevated"'
]

test('명령줄 인자(자동 검토·도우미): 고정된 두 인자이거나 없음', () => {
  assert.deepEqual(winSandboxCliArgs('win32', [], false), WIN_ARG)
  assert.deepEqual(winSandboxCliArgs('win32', ['[windows]\nsandbox = "elevated"'], false), [])
  assert.deepEqual(winSandboxCliArgs('win32', [], true), [])
  assert.deepEqual(winSandboxCliArgs('linux', [], false), [])
})

test('도우미 스크립트의 판정이 winSandboxCore.ts 와 같은 답을 냄', () => {
  for (const t of TOMLS) assert.equal(helper.userSetsWinSandbox(t), userSetsWinSandbox(t), JSON.stringify(t))
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const unreadable of [false, true]) {
      assert.deepEqual(helper.winSandboxArgs(platform, [], unreadable), winSandboxCliArgs(platform, [], unreadable))
      for (const t of TOMLS) {
        const tomls = ['[tui]\nx = 1', t]
        assert.deepEqual(helper.winSandboxArgs(platform, tomls, unreadable), winSandboxCliArgs(platform, tomls, unreadable), JSON.stringify(t))
      }
    }
  }
})

test('도우미 Codex 인자: 샌드박스 값은 고정된 한 쌍만, 나머지는 그대로', () => {
  const ro = { allowEdits: false, codexModel: '' }
  const base = helper.codexArgs(ro, 'C:\\w', 'C:\\t\\o.txt', false)
  assert.equal(base.includes('windows.sandbox="unelevated"'), false)
  const on = helper.codexArgs(ro, 'C:\\w', 'C:\\t\\o.txt', false, WIN_ARG)
  assert.deepEqual(on.filter((x) => !base.includes(x)), ['windows.sandbox="unelevated"'])
  assert.equal(on.length, base.length + 2)
  assert.deepEqual(on.slice(0, 5), ['exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"'])
  assert.deepEqual(on.slice(-5), ['-C', 'C:\\w', '-o', 'C:\\t\\o.txt', '-'])
  helper.assertSafe(on, -1)
  // 다른 글은 받지 않음
  for (const bad of [['-c', 'sandbox_mode="danger-full-access"'], ['-c', 'windows.sandbox="elevated"'], ['--yolo'], 'x', [...WIN_ARG, '-c', 'a=1']]) {
    assert.deepEqual(helper.codexArgs(ro, 'C:\\w', 'C:\\t\\o.txt', false, bad), base)
  }
  const edit = helper.codexArgs({ allowEdits: true, codexModel: '' }, 'C:\\w', 'C:\\t\\o.txt', true, WIN_ARG)
  assert.deepEqual(edit.slice(0, 3), ['exec', '--sandbox', 'workspace-write'])
  assert.equal(edit.filter((x) => x === 'windows.sandbox="unelevated"').length, 1)
})

test('한글 깨짐 안내: Windows + 읽기 전용일 때만', () => {
  const d = subagentDefaults
  const text = d[WIN_HINT_KEY]
  assert.equal(typeof text, 'string')
  assert.ok(text.includes('cmd /c type') && text.includes('rg --files'))
  assert.equal(winReadOnlyHint('win32', 'read-only', d), text)
  assert.equal(winReadOnlyHint('win32', 'workspace-write', d), '')
  assert.equal(winReadOnlyHint('win32', undefined, d), '')
  assert.equal(winReadOnlyHint('darwin', 'read-only', d), '')
  assert.equal(winReadOnlyHint('linux', 'read-only', d), '')
})

test('한글 깨짐 안내: 사용자 파일이 덮어씀, 빈 글이면 안 붙임, 이상한 값은 무시', () => {
  const d = subagentDefaults
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: '내 안내' }), '내 안내')
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: '' }), '')
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: '   ' }), '')
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: 5 }), d[WIN_HINT_KEY])
  assert.equal(winReadOnlyHint('win32', 'read-only', d, null), d[WIN_HINT_KEY])
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { other: 1 }), d[WIN_HINT_KEY])
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: 'a\u0000b\nc' }), 'a b\nc')
  assert.equal(winReadOnlyHint('win32', 'read-only', d, { [WIN_HINT_KEY]: 'x'.repeat(5000) }).length, 1000)
  assert.equal(winReadOnlyHint('win32', 'read-only'), '') // 설정이 하나도 없으면 안 붙임
})

test('도우미 스크립트의 안내: 기본 문구가 설정 파일과 같고, 같은 규칙으로 정해짐', () => {
  const d = subagentDefaults
  assert.equal(helper.WIN_HINT_DEFAULT, d[WIN_HINT_KEY])
  assert.equal(helper.winReadOnlyHint('win32', 'read-only'), d[WIN_HINT_KEY]) // 앱이 적어 둔 기본값이 아직 없을 때
  const layerSets = [[d], [d, null], [d, { [WIN_HINT_KEY]: '내 안내' }], [d, { [WIN_HINT_KEY]: '' }], [d, { [WIN_HINT_KEY]: 5 }], [d, { [WIN_HINT_KEY]: 'a\u0000b' }]]
  for (const platform of ['win32', 'darwin']) {
    for (const mode of ['read-only', 'workspace-write']) {
      for (const layers of layerSets) {
        assert.equal(helper.winReadOnlyHint(platform, mode, ...layers), winReadOnlyHint(platform, mode, ...layers))
      }
    }
  }
})

test('안내는 보내는 글 앞에 붙고, 없으면 글 그대로', () => {
  assert.equal(withLead('질문', ''), '질문')
  assert.equal(withLead('질문', '안내'), '안내\n\n---\n\n질문')
  for (const [t, l] of [['질문', ''], ['질문', '안내'], ['$& {x}', '$1']]) assert.equal(helper.withLead(t, l), withLead(t, l))
})

console.log(`\n${n} tests passed`)

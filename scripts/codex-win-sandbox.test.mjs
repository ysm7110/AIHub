// Codex Windows 실행 제한 장치 순수 로직 시험 (앱 없이): node scripts/codex-win-sandbox.test.mjs
import assert from 'node:assert/strict'
import { isWinSandboxConfig, userSetsWinSandbox, winSandboxConfig, winSandboxFor } from '../src/main/codex/winSandboxCore.ts'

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
  assert.equal(userSetsWinSandbox('[windows]\nother = 1'), true) // 표가 있으면 정한 것으로 봄(건드리지 않는 쪽)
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

console.log(`\n${n} tests passed`)

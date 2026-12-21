// Claude Code·Codex·Antigravity 설치·로그인 순수 시험 (앱 없이, 창을 띄우지 않음): node scripts/cli-setup.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). setupCore.ts 는 실행 시 import 가 없어요.
// (옛 scripts/agy-install.test.mjs 를 넓혀 대체)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CLI_ARG_ENV,
  CLI_EXE_ENV,
  CLI_SPECS,
  CLI_TOOLS,
  DOWNLOAD_FAILED_CODE,
  DROPPED_ENV,
  DROPPED_ENV_PREFIXES,
  LAUNCH_FAILED_CODE,
  LOGIN_OK_CODE,
  LOCKED_TEXT_KEYS,
  MAX_PATH_DIRS,
  PATH_READ_SCRIPT,
  STATUS_TIMEOUT_MS,
  WAIT_FAILED_CODE,
  afterExit,
  agyGate,
  checkedStatus,
  cleanEnv,
  agyLogin,
  codexLogin,
  downloadScript,
  downloadVerdict,
  droppedEnvName,
  encodePs,
  fill,
  foundStatus,
  fromAppTopFrame,
  fsErrorKind,
  judgeFresh,
  launcherArgs,
  launcherFailed,
  loginWindowOk,
  lookOutcome,
  mergeAgyConfig,
  mergeCliText,
  otherInstallTargets,
  parseClaudeAuth,
  parseInfoReq,
  parsePathJson,
  parseSetupReq,
  pathDirs,
  pathStamp,
  planStart,
  startGate,
  stateTextKey,
  termsOk,
  windowLock,
  whereVerdict,
  windowScript,
  wingetMatch
} from '../src/main/cliSetup/setupCore.ts'

const agyDefaults = JSON.parse(readFileSync(new URL('../config/antigravity.default.json', import.meta.url), 'utf8'))
const cliDefaults = JSON.parse(readFileSync(new URL('../config/cli-setup.default.json', import.meta.url), 'utf8'))
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}
const decode = (b64) => Buffer.from(b64, 'base64').toString('utf16le')
const innerOf = (args) => {
  const m = args[4].match(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/)
  assert.ok(m, 'EncodedCommand 값이 있어요')
  return decode(m[1])
}
const childOf = (win) => {
  const m = win.match(/& \$ps -NoLogo -NoProfile -EncodedCommand '([A-Za-z0-9+/=]+)'/)
  assert.ok(m, '설치 자식 PowerShell')
  return decode(m[1])
}
const ascii = /^[\x20-\x7e\r\n]*$/

test('주소·명령은 코드에 고정(세 프로그램)', () => {
  assert.deepEqual([...CLI_TOOLS], ['claude', 'codex', 'antigravity'])
  assert.equal(CLI_SPECS.claude.startUrl, 'https://claude.ai/install.ps1')
  assert.equal(CLI_SPECS.claude.finalUrl, 'https://downloads.claude.ai/claude-code-releases/bootstrap.ps1')
  assert.equal(CLI_SPECS.codex.startUrl, 'https://chatgpt.com/codex/install.ps1')
  assert.equal(CLI_SPECS.codex.finalUrl, 'https://releases.openai.com/codex/install.ps1')
  assert.equal(CLI_SPECS.antigravity.startUrl, 'https://antigravity.google/cli/install.ps1')
  assert.equal(CLI_SPECS.antigravity.finalUrl, null) // 넘겨주기 0번
  assert.deepEqual([...CLI_SPECS.claude.loginArgs], ['auth', 'login'])
  assert.deepEqual([...CLI_SPECS.codex.loginArgs], ['login'])
  assert.deepEqual([...CLI_SPECS.antigravity.loginArgs], ['login'])
  assert.deepEqual([...CLI_SPECS.claude.statusArgs], ['auth', 'status'])
  assert.deepEqual([...CLI_SPECS.codex.statusArgs], ['login', 'status'])
  assert.deepEqual([...CLI_SPECS.antigravity.statusArgs], ['login', '--status']) // 공식 확인 명령만
  for (const t of CLI_TOOLS) {
    const s = CLI_SPECS[t]
    for (const u of [s.startUrl, s.finalUrl].filter(Boolean)) assert.match(u, /^https:\/\/[a-z.]+\/[A-Za-z0-9/_.-]+\.ps1$/)
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.loginArgs))
    assert.throws(() => {
      'use strict'
      s.startUrl = 'https://example.com/x.ps1'
    })
  }
  assert.ok(Object.isFrozen(CLI_SPECS))
  assert.equal(STATUS_TIMEOUT_MS, 5000)
})

test('띄우개 인자: 고정 틀, 큰따옴표·렌더러 값 없음', () => {
  for (const tool of CLI_TOOLS) {
    for (const mode of ['install', 'login']) {
      const a = launcherArgs(tool, mode)
      assert.deepEqual(a.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
      assert.equal(a.length, 5)
      assert.deepEqual(launcherArgs(tool, mode), a)
      assert.ok(!a[4].includes('"'), '명령 줄에 큰따옴표가 없어요')
      assert.ok(a[4].length < 30000, `명령 줄 길이 ${a[4].length}`)
      assert.match(a[4], /Join-Path \$env:SystemRoot 'System32\\WindowsPowerShell\\v1\.0\\powershell\.exe'/)
      assert.match(a[4], /-ArgumentList '-NoLogo','-NoProfile','-NoExit','-EncodedCommand','/)
      assert.match(a[4], new RegExp(`catch \\{ exit ${LAUNCH_FAILED_CODE} \\}`))
      assert.ok(a[4].includes(`try { $null = $p.Handle; $p.WaitForExit() } catch { exit ${WAIT_FAILED_CODE} }`))
      assert.ok(a[4].includes(`if (-not $p) { exit ${LAUNCH_FAILED_CODE} }`))
      assert.ok(!/-Wait\b/.test(a[4]))
      assert.equal(innerOf(a), windowScript(tool, mode))
    }
  }
  for (const bad of ['https://example.com/x.ps1', '', 'install; calc', undefined, { mode: 'install' }]) {
    assert.throws(() => windowScript('codex', bad))
    assert.throws(() => launcherArgs('codex', bad))
    assert.throws(() => windowScript(bad, 'install'))
    assert.throws(() => launcherArgs(bad, 'login'))
    assert.throws(() => downloadScript(bad))
  }
})

const FORBIDDEN = [/bypass/i, /-ExecutionPolicy/i, /dangerous/i, /skip-permissions/i, /yolo/i, /hidden/i, /\.credentials/i, /auth\.json/i, /\.gemini/i, /AIHUB_AGY/]

test('설치 창: 자식 PowerShell 이 받고 실행 → 실패면 멈춤 → 정해진 위치 → --version → 로그인', () => {
  for (const tool of CLI_TOOLS) {
    const s = windowScript(tool, 'install')
    const spec = CLI_SPECS[tool]
    assert.ok(ascii.test(s), `${tool}: 창 안 글은 ASCII 만`)
    for (const bad of FORBIDDEN) assert.ok(!bad.test(s), `${tool} ${bad}`)
    assert.ok(!s.includes('http'), '주소는 자식 스크립트에만')
    const iChild = s.indexOf('& $ps -NoLogo -NoProfile -EncodedCommand')
    const iExitCheck = s.indexOf('if ($LASTEXITCODE -ne 0) {')
    const iExitReturn = s.indexOf('return', iExitCheck)
    const iExe = s.indexOf(`$exe = Join-Path $env:${spec.installBase} '${spec.installRel}'`)
    const iCheck = s.indexOf('Test-Path -LiteralPath $exe')
    const iVer = s.indexOf('try { & $exe @pre --version } catch {')
    const iVerExit = s.indexOf('if ($LASTEXITCODE -ne 0) {', iVer)
    const iLogin = s.indexOf(`& $exe @pre ${spec.loginArgs.join(' ')}`)
    assert.ok(iChild > 0 && iExitCheck > iChild && iExitReturn < iExe && iExe > 0 && iCheck > iExe && iVer > iCheck && iVerExit > iVer && iLogin > iVerExit, `${tool} 순서`)
    assert.ok(s.indexOf('$global:LASTEXITCODE = 0') < iChild)
    assert.equal(childOf(s), downloadScript(tool))
  }
  assert.ok(windowScript('claude', 'install').includes(String.raw`$exe = Join-Path $env:USERPROFILE '.local\bin\claude.exe'`))
  assert.ok(windowScript('codex', 'install').includes(String.raw`$exe = Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin\codex.exe'`))
  assert.ok(windowScript('antigravity', 'install').includes(String.raw`$exe = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'`))
  assert.ok(windowScript('claude', 'install').includes('& $exe @pre auth login'))
})

test('받기 스크립트: 넘겨주기 판정(Claude·Codex 정해진 최종 주소 1번만, Antigravity 0번)', () => {
  for (const tool of CLI_TOOLS) {
    const d = downloadScript(tool)
    const spec = CLI_SPECS[tool]
    assert.ok(ascii.test(d))
    for (const bad of FORBIDDEN) assert.ok(!bad.test(d), `${tool} ${bad}`)
    assert.ok(d.includes('$q.AllowAutoRedirect = $false'), '자동 넘겨주기 끔')
    assert.ok(!/Invoke-RestMethod|Invoke-WebRequest|irm |iwr /i.test(d), '자동으로 따라가는 명령 없음')
    assert.equal(d.split(`Get-Once '${spec.startUrl}'`).length, 2, '첫 주소 한 번')
    // 받기 실패면 실행 없이 멈춤
    const iCatch = d.indexOf('} catch {\r\n  Write-Host (\'Download failed')
    const iExit = d.indexOf(`exit ${DOWNLOAD_FAILED_CODE}`)
    const iIex = d.indexOf('Invoke-Expression $src')
    assert.ok(iCatch > 0 && iExit > iCatch && iIex > iExit, `${tool}: 실패면 실행 전에 멈춤`)
    assert.equal(d.split('Invoke-Expression').length, 2)
    assert.ok(d.includes(`if ($a.code -ne 200) { throw ('HTTP ' + $a.code) }`))
    const urls = d.match(/https:\/\/[^']+/g)
    if (spec.finalUrl) {
      assert.deepEqual(urls, [spec.startUrl, spec.finalUrl, spec.finalUrl])
      // 첫 응답은 정확히 302 + Location 이 정확히 같을 때(-cne: 대소문자까지)만, 200 등 다른 코드는 거부
      assert.ok(d.includes(`if (($a.code -ne 302) -or ($a.loc -cne '${spec.finalUrl}')) { throw`))
      assert.ok(!/\b30[1378]\b/.test(d) && !d.includes('-notcontains'), '다른 넘겨주기 코드 없음')
      assert.ok(!d.includes('if ($a.code -ne 200) {\r\n'), '첫 응답 200 을 그대로 받는 갈래 없음')
      const iCheck = d.indexOf('-ne 302')
      const iSecond = d.indexOf(`$a = Get-Once '${spec.finalUrl}'`)
      const i200 = d.indexOf(`if ($a.code -ne 200)`)
      assert.ok(d.indexOf(`Get-Once '${spec.startUrl}'`) < iCheck && iCheck < iSecond && iSecond < i200, '302 확인 → 두 번째 받기 → 200 확인')
      assert.equal(d.split('Get-Once \'').length - 1, 2, '최대 두 번 받기(넘겨주기 1번)')
    } else {
      assert.deepEqual(urls, [spec.startUrl])
      assert.ok(!d.includes('$a.loc -cne'))
      assert.equal(d.split('Get-Once \'').length - 1, 1, 'Antigravity: 200 만')
    }
  }
})

test('받기 규칙(downloadVerdict): Claude·Codex 는 [302+정확한 주소, 200] 만, Antigravity 는 [200] 만', () => {
  for (const tool of ['claude', 'codex']) {
    const fin = CLI_SPECS[tool].finalUrl
    assert.equal(downloadVerdict(tool, [{ code: 302, loc: fin }, { code: 200 }]), 'run')
    // 첫 응답 200·301·303·307·308 거부
    for (const c of [200, 301, 303, 307, 308]) {
      assert.equal(downloadVerdict(tool, [{ code: c, loc: fin }, { code: 200 }]), 'stop', `${tool} 첫 ${c}`)
      assert.equal(downloadVerdict(tool, [{ code: c, loc: fin }]), 'stop', `${tool} 첫 ${c} 하나만`)
    }
    // 잘못된 Location (대소문자·끝 / ·다른 주소·없음)
    for (const loc of [fin.toUpperCase(), fin + '/', 'https://example.com/x.ps1', '', undefined])
      assert.equal(downloadVerdict(tool, [{ code: 302, loc }, { code: 200 }]), 'stop', String(loc))
    // 두 번째가 200 이 아님 / 넘겨주기 두 번
    for (const c of [302, 301, 404, 500]) assert.equal(downloadVerdict(tool, [{ code: 302, loc: fin }, { code: c, loc: fin }]), 'stop')
    assert.equal(downloadVerdict(tool, [{ code: 302, loc: fin }, { code: 302, loc: fin }, { code: 200 }]), 'stop')
    assert.equal(downloadVerdict(tool, []), 'stop')
  }
  assert.equal(downloadVerdict('antigravity', [{ code: 200 }]), 'run')
  for (const c of [301, 302, 303, 307, 308, 404]) assert.equal(downloadVerdict('antigravity', [{ code: c, loc: 'https://antigravity.google/x.ps1' }, { code: 200 }]), 'stop')
  assert.equal(downloadVerdict('antigravity', [{ code: 302 }]), 'stop')
})

test('TLS: 구형 프로토콜 없이 Tls12(가능하면 Tls13)로 지정, 실패하면 받기 전에 멈춤', () => {
  for (const tool of CLI_TOOLS) {
    const d = downloadScript(tool)
    assert.ok(!/-bor \[Net\.ServicePointManager\]::SecurityProtocol|SecurityProtocol -bor/.test(d), '기존 값에 더하지 않음')
    assert.ok(d.includes('[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12\r\n'), 'Tls12 지정')
    assert.ok(d.includes('[Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13 } catch {}'), 'Tls13 은 되면')
    assert.ok(d.includes('(($sp -band 1008) -ne 0) -or (($sp -band 3072) -eq 0)'), 'Ssl3·Tls·Tls11 켜져 있거나 Tls12 꺼져 있으면 멈춤')
    assert.ok(!/Ssl3|Tls11|::Tls\b/.test(d))
    // 확인은 main try 안(실패 = Download failed, exit 2), 첫 받기보다 먼저
    const iTry = d.indexOf('try {\r\n  [Net.ServicePointManager]')
    assert.ok(iTry > 0 && d.indexOf('$sp -band') < d.indexOf(`$a = Get-Once '`) && d.indexOf('$sp -band') < d.indexOf(`exit ${DOWNLOAD_FAILED_CODE}`))
    assert.ok(!d.includes('SecurityProtocol') || d.indexOf('SecurityProtocol') > iTry)
  }
})

test('로그인 창: 설치·인터넷 없이, main 이 찾은 실행 파일을 환경 변수 값으로만', () => {
  for (const tool of CLI_TOOLS) {
    const s = windowScript(tool, 'login')
    assert.ok(ascii.test(s))
    assert.ok(!s.includes('Invoke-Expression') && !s.includes('http') && !s.includes('Get-Once') && !s.includes('-EncodedCommand'))
    assert.match(s, /\$exe = \[Environment\]::GetEnvironmentVariable\('AIHUB_CLI_EXE'\)/)
    assert.ok(s.indexOf('Test-Path') < s.indexOf('--version') && s.indexOf('--version') < s.lastIndexOf(CLI_SPECS[tool].loginArgs.join(' ')))
    for (const bad of FORBIDDEN) assert.ok(!bad.test(s), `${tool} ${bad}`)
  }
})

test('로그인 창: 로그인 명령 종료 코드 0 일 때만 바로 성공 코드(Enter 대기 없음), 띄우개가 그 코드를 전함', () => {
  assert.ok(LOGIN_OK_CODE > WAIT_FAILED_CODE && ![0, 1, LAUNCH_FAILED_CODE, WAIT_FAILED_CODE, DOWNLOAD_FAILED_CODE].includes(LOGIN_OK_CODE))
  for (const tool of CLI_TOOLS) {
    for (const mode of ['install', 'login']) {
      const s = windowScript(tool, mode)
      const iLogin = s.lastIndexOf(`& $exe @pre ${CLI_SPECS[tool].loginArgs.join(' ')}`)
      const iCode = s.indexOf('$loginCode = $LASTEXITCODE', iLogin)
      const iIf = s.indexOf('if ($loginCode -eq 0) {', iCode)
      assert.ok(!s.includes('Read-Host'), 'Enter 를 기다리지 않아요(성공 시각 = 창 끝난 시각)')
      const iEnter = iIf
      const iExit = s.indexOf(`exit ${LOGIN_OK_CODE}`, iEnter)
      assert.ok(iLogin > 0 && iCode > iLogin && iIf > iCode && iEnter >= iIf && iExit > iEnter, `${tool} ${mode}`)
      assert.equal(s.split(`exit ${LOGIN_OK_CODE}`).length, 2, '성공 코드로 끝나는 곳은 한 곳')
      assert.ok(s.indexOf('catch { $loginCode = 1 }') > iLogin)
    }
    const a = launcherArgs(tool, 'login')[4]
    assert.ok(a.includes(`if ($c -eq ${LOGIN_OK_CODE}) { exit ${LOGIN_OK_CODE} }`))
    assert.ok(a.trimEnd().endsWith('exit 0'))
  }
})

test('로그인 창: 옛 agy(login 없음)는 먼저 공식 update, claude·codex 는 안 함', () => {
  assert.equal(CLI_SPECS.claude.updateIfNoLogin, null)
  assert.equal(CLI_SPECS.codex.updateIfNoLogin, null)
  assert.deepEqual([...CLI_SPECS.antigravity.updateIfNoLogin], ['update'])
  for (const tool of ['claude', 'codex']) assert.ok(!windowScript(tool, 'login').includes('--help'))
  const s = windowScript('antigravity', 'login')
  const iHelp = s.indexOf('& $exe @pre --help')
  const iUpd = s.indexOf('& $exe @pre update')
  const iLogin = s.lastIndexOf('& $exe @pre login')
  assert.ok(s.indexOf('--version') < iHelp && iHelp < iUpd && iUpd < iLogin)
  assert.ok(s.includes(String.raw`if ($help -notmatch '(?m)^\s+login\s') {`))
  // a failed update (exit code, or still no login) stops before the old agy is asked to sign in
  const iFail = s.indexOf('Update failed (exit code')
  assert.ok(iUpd < iFail && iFail < iLogin && s.indexOf('return', iFail) < iLogin)
  // the pattern finds `login` in the real 1.6.1 help and not in the 1.5.25 help
  const re = /^\s+login\s/m
  assert.ok(re.test('Available subcommands:\n  install   Configure\n  login           Sign in to your account\n'))
  assert.ok(!re.test('Available subcommands:\n  install   Configure\n  update          Update CLI\n'))
})

test('EncodedCommand 는 UTF-16LE base64', () => {
  assert.equal(encodePs('A'), 'QQA=')
  assert.equal(decode(encodePs('irm x | iex')), 'irm x | iex')
})

const hostile = () => {
  const withGetter = {}
  Object.defineProperty(withGetter, 'tool', { get: () => 'codex', enumerable: true })
  const hidden = { tool: 'codex', mode: 'install' }
  Object.defineProperty(hidden, 'url', { value: 'https://example.com', enumerable: false })
  class Req {
    constructor() {
      this.tool = 'codex'
      this.mode = 'login'
    }
  }
  return [withGetter, hidden, new Req(), new Date(), new Map(), /x/, [], 'codex', 1, true]
}

test('요청 검사: { tool, mode } 만(명령·주소·경로·다른 칸 거부)', () => {
  for (const tool of CLI_TOOLS) for (const mode of ['install', 'login']) assert.deepEqual(parseSetupReq({ tool, mode }), { tool, mode })
  assert.deepEqual(parseSetupReq(Object.assign(Object.create(null), { tool: 'claude', mode: 'login' })), { tool: 'claude', mode: 'login' })
  for (const bad of [
    undefined,
    null,
    {},
    { tool: 'claude' },
    { mode: 'install' },
    { tool: 'gemini', mode: 'install' },
    { tool: 'Claude', mode: 'install' },
    { tool: 'claude', mode: 'uninstall' },
    { tool: ['claude'], mode: 'install' },
    { tool: 'claude', mode: 'install', url: 'https://example.com/x.ps1' },
    { tool: 'claude', mode: 'install', path: 'C:\\a.exe' },
    { tool: 'claude', mode: 'install', command: 'calc' },
    { tool: 'claude', mode: 'install', [Symbol('x')]: 1 },
    ...hostile()
  ]) {
    assert.throws(() => parseSetupReq(bad), /잘못된 값/, String(bad?.constructor?.name ?? JSON.stringify(bad)))
  }
  assert.deepEqual(parseInfoReq(undefined), { refresh: false, tool: null })
  assert.deepEqual(parseInfoReq({}), { refresh: false, tool: null })
  assert.deepEqual(parseInfoReq({ refresh: true }), { refresh: true, tool: null })
  // 한 프로그램만 다시 찾기(그 프로그램 로그인만 확인)
  for (const t of CLI_TOOLS) assert.deepEqual(parseInfoReq({ refresh: true, tool: t }), { refresh: true, tool: t })
  assert.deepEqual(parseInfoReq({ tool: 'codex' }), { refresh: false, tool: 'codex' })
  for (const bad of [
    { refresh: 'yes' },
    { refresh: true, tool: 'gemini' },
    { refresh: true, tool: 'Codex' },
    { refresh: true, tool: ['codex'] },
    { refresh: true, tool: null },
    { refresh: true, tool: 'codex', mode: 'install' },
    'x',
    ...hostile()
  ])
    assert.throws(() => parseInfoReq(bad), /잘못된 값/, JSON.stringify(bad))
})

test('IPC 보낸 곳: 앱 본창의 최상위 프레임만', () => {
  const top = { processId: 4, routingId: 1, parent: null }
  const wc = { mainFrame: top }
  const win = { isDestroyed: () => false, webContents: wc }
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: top }, win), true)
  // 같은 프레임의 다른 포장(같은 process·routing id, 부모 없음)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: { processId: 4, routingId: 1, parent: null } }, win), true)
  // 하위 프레임 / 프레임 없음 / 다른 창 / 닫힌 창 / 창 없음
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: { processId: 4, routingId: 7, parent: top } }, win), false)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: { processId: 4, routingId: 1, parent: top } }, win), false)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: null }, win), false)
  assert.equal(fromAppTopFrame({ sender: wc }, win), false)
  assert.equal(fromAppTopFrame({ sender: { mainFrame: top }, senderFrame: top }, win), false)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: top }, { ...win, isDestroyed: () => true }), false)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: top }, null), false)
  assert.equal(fromAppTopFrame({ sender: wc, senderFrame: { processId: 5, routingId: 1, parent: null } }, win), false)
})

test('환경 변수: 정해진 이름을 대소문자 상관없이 지우고 실행 파일 값만 넣어요', () => {
  const src = { PATH: 'p', aihub_cli_arg: 'evil', Aihub_Cli_Exe: 'evil', AIHUB_AGY_EXE: 'evil', claudecode: '1', CLAUDECODE: '1', codex_install_dir: 'D:\\x', SystemRoot: 'C:\\Windows' }
  assert.deepEqual(cleanEnv(src), { PATH: 'p', SystemRoot: 'C:\\Windows' })
  const e2 = cleanEnv(src, { [CLI_EXE_ENV]: 'C:\\x\\codex.exe', OTHER: 'x', PATH: 'evil' })
  assert.deepEqual(e2, { PATH: 'p', SystemRoot: 'C:\\Windows', [CLI_EXE_ENV]: 'C:\\x\\codex.exe' })
  assert.equal(Object.keys(e2).filter((k) => k.toUpperCase() === CLI_ARG_ENV).length, 0)
  assert.equal(src.aihub_cli_arg, 'evil')
  assert.ok(DROPPED_ENV.includes('CLAUDECODE'))
  // Codex 설치 스크립트가 읽는 동작 변경 변수(CODEX_INSTALL_*, CODEX_INSTALLER_*, CODEX_NON_INTERACTIVE ...) 대소문자 무시
  const codexEnv = {
    PATH: 'p',
    CODEX_INSTALL_DIR: 'D:\\x',
    codex_install_daemon_only: '1',
    Codex_Install_Defer_Selection: '1',
    CODEX_INSTALL_IF_CURRENT: '1',
    CODEX_INSTALL_IF_LATEST: '1',
    CODEX_INSTALL_ANYTHING_NEW: '1',
    CODEX_INSTALLER_USE_RELEASES_OPENAI_COM: '1',
    codex_non_interactive: '1',
    CODEX_RELEASE: '0.1',
    codex_update_from_release: '0.1',
    CODEX_HOME: 'C:\\Users\\u\\.codex', // 설치 동작이 아니라 Codex 설정 위치: 그대로
    CODEX_INSTALLX: 'keep' // 접두어가 정확히 CODEX_INSTALL_ 이 아님
  }
  assert.deepEqual(cleanEnv(codexEnv), { PATH: 'p', CODEX_HOME: 'C:\\Users\\u\\.codex', CODEX_INSTALLX: 'keep' })
  assert.deepEqual([...DROPPED_ENV_PREFIXES], ['CODEX_INSTALL_', 'CODEX_INSTALLER_'])
  for (const k of ['CODEX_NON_INTERACTIVE', 'codex_install_dir', 'CODEX_INSTALLER_X', 'aihub_agy_exe']) assert.equal(droppedEnvName(k), true, k)
  for (const k of ['PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_INSTALL']) assert.equal(droppedEnvName(k), false, k)
})

test('띄우개 종료 코드: 0 만 정상 종료', () => {
  assert.equal(launcherFailed(0), false)
  assert.equal(launcherFailed(LOGIN_OK_CODE), false)
  assert.equal(loginWindowOk(LOGIN_OK_CODE), true)
  for (const c of [0, 1, 3, 4, -1, null]) assert.equal(loginWindowOk(c), false, String(c))
  for (const c of [1, LAUNCH_FAILED_CODE, WAIT_FAILED_CODE, -1, null]) assert.equal(launcherFailed(c), true, String(c))
})

test('Antigravity: 꺼짐·약관 미동의면 요청 거부, 창은 세 프로그램 통틀어 하나', () => {
  const on = { enabled: true, termsAccepted: true, busy: false }
  assert.equal(startGate('antigravity', { ...on, enabled: false }), 'refuse.off')
  assert.equal(startGate('antigravity', { ...on, termsAccepted: false }), 'refuse.terms')
  assert.equal(startGate('antigravity', on), null)
  // Claude·Codex 는 Antigravity 스위치와 무관
  assert.equal(startGate('claude', { enabled: false, termsAccepted: false, busy: false }), null)
  for (const t of CLI_TOOLS) assert.equal(startGate(t, { ...on, busy: true }), 'refuse.busy')
  assert.equal(agyGate('codex', { enabled: false, termsAccepted: false }), null)
  assert.equal(termsOk(new Date(0).toISOString()), true)
  for (const bad of [undefined, '', 'yes', true, 1, 'x'.repeat(50)]) assert.equal(termsOk(bad), false, String(bad))
})

test('동시 요청: 창 잠금은 동기, 두 번째(다른 프로그램도)는 거부', () => {
  const lock = windowLock()
  assert.equal(lock.holder(), null)
  assert.equal(lock.take('codex'), true)
  assert.equal(lock.take('codex'), false)
  assert.equal(lock.take('claude'), false)
  lock.release('claude') // 남의 잠금은 못 풂
  assert.equal(lock.holder(), 'codex')
  lock.release('codex')
  assert.equal(lock.take('claude'), true)
  // 같은 순간 두 클릭(동기 실행 순서 그대로)
  const l2 = windowLock()
  const results = ['antigravity', 'codex'].map((t) => l2.take(t))
  assert.deepEqual(results, [true, false])
})

test('시작 판단: 이미 있음·경로 문제·다른 방식 설치·찾기 실패 → 창 안 엶', () => {
  const p = (e) => planStart({ badPath: false, ...e })
  assert.deepEqual(p({ mode: 'install', look: 'found' }), { kind: 'skip' }) // 이미 있음
  assert.deepEqual(p({ mode: 'install', look: 'found', badPath: true }), { kind: 'skip' })
  assert.deepEqual(p({ mode: 'login', look: 'found' }), { kind: 'open', mode: 'login' })
  assert.deepEqual(p({ mode: 'install', look: 'missing', badPath: true }), { kind: 'fail', reason: 'badPath' })
  assert.deepEqual(p({ mode: 'install', look: 'missing', badPath: true, other: 'none' }), { kind: 'fail', reason: 'badPath' })
  assert.deepEqual(p({ mode: 'install', look: 'missing' }), { kind: 'checkOther' })
  assert.deepEqual(p({ mode: 'install', look: 'missing', other: 'found' }), { kind: 'fail', reason: 'otherInstall' })
  assert.deepEqual(p({ mode: 'install', look: 'missing', other: 'error' }), { kind: 'fail', reason: 'otherUnknown' })
  assert.deepEqual(p({ mode: 'install', look: 'missing', other: 'none' }), { kind: 'open', mode: 'install' })
  assert.deepEqual(p({ mode: 'login', look: 'missing' }), { kind: 'fail', reason: 'needInstall' })
  assert.deepEqual(p({ mode: 'login', look: 'missing', badPath: true }), { kind: 'fail', reason: 'badPath' })
  assert.deepEqual(p({ mode: 'install', look: 'error', other: 'none' }), { kind: 'fail', reason: 'lookup' })
  assert.deepEqual(p({ mode: 'login', look: 'error' }), { kind: 'fail', reason: 'lookup' })
  // 인터넷 설치는 install + 정말 없음 + 경로 정상 + 다른 설치 없음(확인 성공)일 때만
  for (const mode of ['install', 'login'])
    for (const look of ['found', 'missing', 'error'])
      for (const badPath of [false, true])
        for (const other of [undefined, 'none', 'found', 'error']) {
          const r = planStart({ mode, look, badPath, other })
          if (r.kind === 'open' && r.mode === 'install') assert.ok(mode === 'install' && look === 'missing' && !badPath && other === 'none', JSON.stringify({ mode, look, badPath, other }))
        }
})

test('창이 닫힌 뒤: 닫힘만으로 성공 아님, 다시 찾아서 판단', () => {
  const base = { mode: 'install', allowed: true, look: 'missing', launchFailed: false, badPath: false }
  assert.deepEqual(afterExit({ ...base, look: 'found' }), { kind: 'found' })
  assert.deepEqual(afterExit({ ...base, look: 'found', launchFailed: true }), { kind: 'fail', reason: 'spawn' })
  assert.deepEqual(afterExit({ ...base, allowed: false, look: 'found' }), { kind: 'off' })
  assert.deepEqual(afterExit({ ...base, look: 'error' }), { kind: 'fail', reason: 'lookup' })
  // 유효한 경로 저장 뒤 파일이 사라짐
  assert.deepEqual(afterExit({ ...base, badPath: true }), { kind: 'fail', reason: 'badPath' })
  assert.deepEqual(afterExit(base), { kind: 'fail', reason: 'notFound' })
  assert.deepEqual(afterExit({ ...base, mode: 'login' }), { kind: 'fail', reason: 'needInstall' })
  // 설치 뒤 로그인 취소 → 로그인 필요 (창 닫힘 ≠ 로그인)
  assert.equal(foundStatus('codex', 'out'), 'loginNeeded')
  assert.equal(foundStatus('claude', 'in'), 'ready')
  assert.equal(foundStatus('claude', 'unknown'), 'loginUnknown')
  assert.equal(foundStatus('claude', null), 'loginUnknown')
  assert.equal(foundStatus('antigravity', 'in'), 'ready')
  assert.equal(foundStatus('antigravity', 'out'), 'loginNeeded')
  assert.equal(foundStatus('antigravity', null), 'loginUnknown')
  // agy login --status: 0 = 로그인됨, 1 + "not signed in" = 필요, 그 밖 = 확인 못 함
  assert.equal(agyLogin({ exitCode: 0, timedOut: false, startError: false }), 'in')
  assert.equal(agyLogin({ exitCode: 1, timedOut: false, startError: false, stderr: "Error: not signed in; run 'agy.exe login' to sign in" }), 'out')
  assert.equal(agyLogin({ exitCode: 1, timedOut: false, startError: false, stderr: 'network error' }), 'unknown')
  assert.equal(agyLogin({ exitCode: null, timedOut: true, startError: false }), 'unknown')
})

test('그냥 확인(설정 화면 열 때): 상태 낱말', () => {
  const b = { enabled: true, termsAccepted: true, look: 'found', badPath: false, login: 'in' }
  assert.deepEqual(checkedStatus({ ...b, tool: 'claude' }), { status: 'ready' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'codex', login: 'out' }), { status: 'loginNeeded' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'codex', login: 'unknown' }), { status: 'loginUnknown' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'codex', look: 'missing', login: null }), { status: 'missing' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'codex', look: 'missing', badPath: true, login: null }), { status: 'failed', reason: 'badPath' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'claude', look: 'error' }), { status: 'failed', reason: 'lookup' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'antigravity', enabled: false }), { status: 'off', reason: 'off' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'antigravity', termsAccepted: false }), { status: 'off', reason: 'terms' })
  assert.deepEqual(checkedStatus({ ...b, tool: 'claude', enabled: false, termsAccepted: false }), { status: 'ready' })
})

test('로그인 상태 출력 해석: Claude 는 loggedIn 만, Codex 는 0 = 로그인, 1 + "Not logged in" = 필요, 그 밖 = 확인 못 함', () => {
  assert.equal(parseClaudeAuth('{"loggedIn":true,"email":"a@b.c","orgName":"x"}'), 'in')
  assert.equal(parseClaudeAuth('{"loggedIn":false}\n'), 'out')
  assert.equal(parseClaudeAuth('note\n{"loggedIn": true}\n'), 'in')
  for (const bad of ['', 'Logged in as a@b.c', '{"loggedIn":"true"}', '{"loggedIn":1}', '{broken', '[]', '{}', null, undefined])
    assert.equal(parseClaudeAuth(bad), 'unknown', String(bad))
  assert.equal(parseClaudeAuth('{"loggedIn":true}', true), 'unknown') // 시간 초과
  assert.equal(codexLogin({ exitCode: 0, timedOut: false, startError: false }), 'in')
  assert.equal(codexLogin({ exitCode: 0, timedOut: false, startError: false, stdout: 'Logged in using ChatGPT' }), 'in')
  // 종료 코드 1 = 미로그인 또는 확인 오류(codex-rs/cli/src/login.rs): "Not logged in" 이 있을 때만 로그인 필요
  assert.equal(codexLogin({ exitCode: 1, timedOut: false, startError: false, stderr: 'Not logged in\n' }), 'out')
  assert.equal(codexLogin({ exitCode: 1, timedOut: false, startError: false, stdout: 'Not logged in' }), 'out')
  assert.equal(codexLogin({ exitCode: 1, timedOut: false, startError: false }), 'unknown')
  assert.equal(codexLogin({ exitCode: 1, timedOut: false, startError: false, stderr: 'Error checking login status: permission denied' }), 'unknown')
  assert.equal(codexLogin({ exitCode: 1, timedOut: false, startError: false, stderr: 'not logged in' }), 'unknown') // 정확한 글만
  assert.equal(codexLogin({ exitCode: 2, timedOut: false, startError: false, stderr: 'Not logged in' }), 'unknown')
  assert.equal(codexLogin({ exitCode: 1, timedOut: true, startError: false, stderr: 'Not logged in' }), 'unknown')
  assert.equal(codexLogin({ exitCode: null, timedOut: true, startError: false }), 'unknown')
  assert.equal(codexLogin({ exitCode: 0, timedOut: true, startError: false }), 'unknown')
  assert.equal(codexLogin({ exitCode: null, timedOut: false, startError: true }), 'unknown')
  assert.equal(codexLogin({ exitCode: null, timedOut: false, startError: false }), 'unknown')
})

test('다른 방식 설치 흔적: npm·bun·Scoop·winget·PATH 의 .cmd/.ps1/.exe, 로그인 파일은 안 봄', () => {
  const env = {
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\u',
    Path: 'C:\\Windows\\System32'
  }
  const user = '%USERPROFILE%\\.local\\bin;"C:\\Tools\\bin";relative\\dir;;C:\\Windows\\System32\\;%NOPE%\\x'
  const t = otherInstallTargets('codex', env, [env.Path, user, 'D:\\machine'])
  const has = (f) => t.files.includes(f)
  assert.ok(has('C:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd'))
  assert.ok(has('C:\\Users\\u\\AppData\\Roaming\\npm\\codex.ps1'))
  assert.ok(has('C:\\Users\\u\\AppData\\Roaming\\npm\\codex'))
  assert.ok(has('C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\package.json'))
  assert.ok(has('C:\\Users\\u\\.bun\\bin\\codex.exe'))
  assert.ok(has('C:\\Users\\u\\.bun\\install\\global\\node_modules\\@openai\\codex\\package.json'))
  assert.ok(has('C:\\Users\\u\\scoop\\shims\\codex.cmd'))
  assert.ok(has('C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\codex.exe'))
  assert.ok(has('C:\\Users\\u\\.local\\bin\\codex.exe')) // 사용자 PATH 의 %USERPROFILE% 풀어 읽음
  assert.ok(has('C:\\Tools\\bin\\codex.ps1'))
  assert.ok(has('D:\\machine\\codex.bat'))
  assert.ok(has('C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe'))
  assert.ok(has('C:\\Users\\u\\.codex\\packages\\standalone\\current\\bin\\codex.exe'))
  assert.ok(!t.files.some((f) => /relative|%|auth\.json|credentials|\.gemini/i.test(f)), '상대 경로·못 푼 변수·로그인 파일 없음')
  assert.ok(t.files.every((f) => /^[A-Z]:\\/.test(f)))
  // 같은 폴더(System32 뒤 \ 차이)는 한 번만
  assert.equal(t.files.filter((f) => f.toLowerCase() === 'c:\\windows\\system32\\codex.exe').length, 1)
  assert.equal(t.wingetDir, 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages')
  assert.ok(wingetMatch('OpenAI.Codex_Microsoft.Winget.Source_8wekyb3d8bbwe', t.wingetPrefix))
  assert.ok(!wingetMatch('OpenAI.CodexFoo_x', t.wingetPrefix))
  const c = otherInstallTargets('claude', { ...env, SCOOP: 'D:\\scoop' }, [])
  assert.ok(c.files.includes('C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd'))
  assert.ok(c.files.includes('C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json'))
  assert.ok(c.files.includes('D:\\scoop\\shims\\claude.ps1'))
  assert.ok(c.files.includes('C:\\Users\\u\\.local\\bin\\claude.exe'))
  assert.ok(!c.files.some((f) => /\.claude\\|\.codex\\/i.test(f)))
  const a = otherInstallTargets('antigravity', env, [])
  assert.ok(a.files.includes('C:\\Users\\u\\AppData\\Roaming\\npm\\agy.cmd'))
  assert.ok(a.files.includes('C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe'))
  // 값이 상대 경로면 무시
  assert.deepEqual(otherInstallTargets('codex', { APPDATA: 'rel' }, []).files, [])
  assert.deepEqual(pathDirs('a;C:\\b;\\\\srv\\share\\c;%X%', { X: 'C:\\x' }), ['C:\\b', '\\\\srv\\share\\c', 'C:\\x'])
  assert.equal(t.tooMany, false)
})

test('PATH 폴더 한도: 넘으면 tooMany(= 확인 실패, 설치 안 함), npm·bun·Scoop·WinGet 폴더는 한도와 상관없이 검사', () => {
  const env = { APPDATA: 'C:\\A', LOCALAPPDATA: 'C:\\L', USERPROFILE: 'C:\\U' }
  const dirs = (k) => Array.from({ length: k }, (_, i) => `C:\\p${i}`).join(';')
  const at = otherInstallTargets('codex', env, [dirs(MAX_PATH_DIRS)])
  assert.equal(MAX_PATH_DIRS, 300)
  assert.equal(at.tooMany, false)
  assert.ok(at.files.includes(`C:\\p${MAX_PATH_DIRS - 1}\\codex.exe`), '300번째 폴더도 검사')
  // 같은 폴더가 겹쳐도 한도에 세지 않음
  assert.equal(otherInstallTargets('codex', env, [dirs(MAX_PATH_DIRS), dirs(MAX_PATH_DIRS)]).tooMany, false)
  const over = otherInstallTargets('codex', env, [dirs(MAX_PATH_DIRS + 1)])
  assert.equal(over.tooMany, true, '301개 = 실패')
  for (const f of ['C:\\A\\npm\\codex.cmd', 'C:\\U\\.bun\\bin\\codex.exe', 'C:\\U\\scoop\\shims\\codex.cmd', 'C:\\L\\Microsoft\\WinGet\\Links\\codex.exe'])
    assert.ok(over.files.includes(f), f)
  assert.equal(planStart({ mode: 'install', look: 'missing', badPath: false, other: 'error' }).kind, 'fail') // tooMany → other 'error'
})

test('찾기 결과 found / none / error: where.exe 실패·시간 초과·파일 확인 실패는 error = 설치 창 안 엶', () => {
  const ok = { exe: true, started: true, timedOut: false }
  assert.equal(whereVerdict({ ...ok, exitCode: 0, lines: ['C:\\a\\codex.exe'] }), 'found')
  assert.equal(whereVerdict({ ...ok, exitCode: 0, lines: [] }), 'none') // 앱 폴더의 것만 있었음
  assert.equal(whereVerdict({ ...ok, exitCode: 1, lines: [] }), 'none')
  assert.equal(whereVerdict({ ...ok, exe: false, exitCode: null, lines: [] }), 'error') // where.exe 없음
  assert.equal(whereVerdict({ ...ok, started: false, exitCode: null, lines: [] }), 'error') // 실행 실패
  assert.equal(whereVerdict({ ...ok, timedOut: true, exitCode: null, lines: [] }), 'error') // 시간 초과
  assert.equal(whereVerdict({ ...ok, timedOut: true, exitCode: 0, lines: ['C:\\a.exe'] }), 'error')
  assert.equal(whereVerdict({ ...ok, exitCode: 2, lines: [] }), 'error')
  assert.equal(whereVerdict({ ...ok, exitCode: null, lines: [] }), 'error')
  for (const c of ['ENOENT', 'ENOTDIR']) assert.equal(fsErrorKind(c), 'none', c)
  for (const c of ['EINVAL', 'ENAMETOOLONG', 'EACCES', 'EPERM', 'EBUSY', 'ELOOP', undefined, 42]) assert.equal(fsErrorKind(c), 'error', String(c))

  const base = { checkFailed: false, found: false, lookupError: false, configured: false, configuredKind: null }
  const o = (e) => lookOutcome({ ...base, ...e })
  assert.deepEqual(o({ found: true }), { look: 'found', badPath: false })
  assert.deepEqual(o({ found: true, lookupError: true }), { look: 'found', badPath: false }) // 찾았으면 찾은 것
  assert.deepEqual(o({}), { look: 'missing', badPath: false })
  assert.deepEqual(o({ checkFailed: true }), { look: 'error', badPath: false }) // 상태 확인 시간 초과
  assert.deepEqual(o({ lookupError: true }), { look: 'error', badPath: false }) // where.exe 시간 초과·실패
  assert.deepEqual(o({ configured: true, configuredKind: 'none' }), { look: 'missing', badPath: true })
  assert.deepEqual(o({ configured: true, configuredKind: 'file' }), { look: 'missing', badPath: true }) // 파일은 있지만 실행 불가
  assert.deepEqual(o({ configured: true, configuredKind: 'error' }), { look: 'error', badPath: false }) // 경로 해석 실패(EINVAL 등)
  assert.deepEqual(o({ configured: true, configuredKind: 'file', lookupError: true }), { look: 'error', badPath: false }) // 해석 못 한 agy.cmd
  // 어떤 error 도 설치 창으로 가지 않음
  for (const e of [{ checkFailed: true }, { lookupError: true }, { configured: true, configuredKind: 'error' }, { configured: true, configuredKind: 'file', lookupError: true }]) {
    const r = o(e)
    for (const mode of ['install', 'login'])
      for (const other of [undefined, 'none']) {
        const p = planStart({ mode, look: r.look, badPath: r.badPath, other })
        assert.deepEqual(p, { kind: 'fail', reason: 'lookup' }, JSON.stringify({ e, mode, other }))
      }
  }
})

test('사용자 PATH 읽기: 정해진 스크립트, 출력 해석(이상하면 실패 = 설치 막음)', () => {
  assert.ok(ascii.test(PATH_READ_SCRIPT))
  assert.ok(PATH_READ_SCRIPT.includes("GetEnvironmentVariable('Path', 'User')"))
  assert.ok(!/Set|Remove|bypass/i.test(PATH_READ_SCRIPT.replace(/OutputEncoding/, '')))
  assert.deepEqual(parsePathJson('{"user":"C:\\\\a","machine":"C:\\\\b"}'), { user: 'C:\\a', machine: 'C:\\b' })
  assert.deepEqual(parsePathJson('{"user":null,"machine":"x"}\r\n'), { user: '', machine: 'x' })
  for (const bad of ['', 'oops', '[]', '{"user":1,"machine":""}', 'null']) assert.equal(parsePathJson(bad), null, bad)
})

test('상태 문구 키는 모두 설정 파일에 있어요', () => {
  const text = mergeCliText(cliDefaults, null)
  const keys = []
  const reasons = ['skipped', 'notFound', 'badPath', 'otherInstall', 'otherUnknown', 'spawn', 'needInstall', 'lookup', 'off', 'terms', 'expired']
  for (const status of ['checking', 'missing', 'loginNeeded', 'loginUnknown', 'open', 'ready', 'failed', 'off']) {
    keys.push(`status.${status}`)
    for (const mode of [null, 'install', 'login']) {
      keys.push(stateTextKey(status, mode))
      for (const r of reasons) if (status === 'failed' ? !['skipped', 'off', 'terms', 'expired'].includes(r) : true) keys.push(stateTextKey(status, mode, r))
    }
  }
  for (const t of CLI_TOOLS) keys.push(`name.${t}`)
  keys.push('refuse.pathChanged', 'err.noPowershell', 'err.timeout', 'err.pathRead', 'err.pathTooMany', 'err.lookup', 'err.exitCode')
  keys.push('refuse.off', 'refuse.terms', 'refuse.busy', 'button.install', 'button.installOn', 'button.login', 'button.reopen', 'button.recheck', 'button.fixPath', 'button.off', 'button.savePath', 'notFound.pathPlaceholder', 'notFound.stillMissing', 'notFound.checkFailed')
  for (const k of keys) assert.ok(text[k], k)
  for (const s of ['checking', 'missing', 'loginNeeded', 'loginUnknown', 'open', 'ready', 'failed', 'off'])
    assert.ok([...text[`status.${s}`].replace(/\s/g, '')].length <= 6, `status.${s} 6글자 이내`)
  assert.equal(fill(text['fail.spawn'], { error: 'E' }), 'PowerShell 창을 열지 못했어요. E')
  assert.equal(fill('{name}/{x}/{toString}', { name: 'Codex' }), 'Codex//')
  assert.equal(fill(text['err.exitCode'], { code: '3' }), '(종료 코드 3)')
  assert.match(fill(text['err.pathTooMany'], { max: '300' }), /300/)
  // setup.ts 에 사용자 표시 한글 문구가 남지 않음(오류 원문 · 주석 제외, 입력 검사 '잘못된 값'·'알 수 없는 엔진' 은 예외)
  const src = readFileSync(new URL('../src/main/cliSetup/setup.ts', import.meta.url), 'utf8')
  const code = src.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, ''))
  const korean = code.filter((l) => /[가-힣]/.test(l) && !/'잘못된 값'|'알 수 없는 엔진'/.test(l))
  assert.deepEqual(korean, [], '문구는 config/cli-setup.default.json 에')
  assert.match(text['fail.badPath'], /\[경로 고치기\]/)
  assert.match(text['fail.otherInstall'], /설치 창을 열지 않았어요/)
})

test('설정: 사용자 파일은 문구만, 약관·확인 창 문구는 못 바꿔요', () => {
  const cfg = mergeAgyConfig(agyDefaults, { terms: '바뀐 약관', text: { 'confirm.yes': '취소', 'confirm.no': '설치하고 켜기', 'confirm.title': 'x' } })
  assert.equal(cfg.terms, agyDefaults.terms)
  assert.match(cfg.terms, /antigravity\.google\/terms/)
  assert.deepEqual([...LOCKED_TEXT_KEYS], ['confirm.title', 'confirm.yes', 'confirm.no'])
  for (const k of LOCKED_TEXT_KEYS) assert.equal(cfg.text[k], agyDefaults.text[k], k)
  assert.deepEqual(mergeAgyConfig(agyDefaults, 'broken'), mergeAgyConfig(agyDefaults, null))
  const t = mergeCliText(cliDefaults, {
    installUrl: 'https://example.com/x.ps1',
    text: { 'button.install': '깔기', unknown: 'x', 'button.recheck': 5, 'state.open': '', 'refuse.busy': 'y'.repeat(501), toString: 'x' }
  })
  assert.equal(t['button.install'], '깔기')
  assert.equal(t.unknown, undefined)
  assert.equal(t['button.recheck'], cliDefaults.text['button.recheck'])
  assert.equal(t['state.open'], cliDefaults.text['state.open'])
  assert.equal(t['refuse.busy'], cliDefaults.text['refuse.busy'])
  assert.equal(Object.prototype.hasOwnProperty.call(t, 'toString'), false)
  assert.ok(!JSON.stringify(cliDefaults).includes('https://'), '문구 파일에 주소 없음')
  assert.deepEqual(mergeCliText(cliDefaults, { text: ['a'] }), mergeCliText(cliDefaults, null))
})

const testAsync = async (name, fn) => {
  await fn()
  n++
  console.log(`ok - ${name}`)
}

await testAsync('검사 도중 경로가 바뀌면 이전 판단을 버리고 다시 판단', async () => {
  let changes = 0
  let path = ''
  const stamp = () => pathStamp(changes, path)
  // 1) 바뀌지 않음: 한 번 판단
  let calls = 0
  let r = await judgeFresh(stamp, async () => ++calls)
  assert.deepEqual(r, { fresh: true, value: 1, stamp: pathStamp(0, '') })
  // 2) 첫 판단 도중 유효한 경로 저장(설치 창 판단) → 버리고 새 경로로 다시 판단(찾음)
  calls = 0
  r = await judgeFresh(stamp, async () => {
    calls++
    const plan = planStart({ mode: 'install', look: path ? 'found' : 'missing', badPath: false, other: 'none' })
    if (calls === 1) {
      changes++ // cc:setExePath 시작
      path = 'C:\\x\\claude.exe'
      changes++ // 끝
    }
    return plan
  })
  assert.equal(calls, 2)
  assert.equal(r.fresh, true)
  assert.deepEqual(r.value, { kind: 'skip' }, '이전의 설치 창 판단은 버려짐')
  assert.equal(r.stamp, pathStamp(2, 'C:\\x\\claude.exe'))
  // 3) 같은 값으로 다시 저장해도(횟수만 바뀜) 다시 판단
  calls = 0
  r = await judgeFresh(stamp, async () => {
    if (++calls === 1) changes++
    return calls
  })
  assert.deepEqual([calls, r.fresh], [2, true])
  // 4) 계속 바뀜 → 판단 없음(거절)
  calls = 0
  r = await judgeFresh(stamp, async () => {
    calls++
    changes++
    return { kind: 'open', mode: 'install' }
  })
  assert.deepEqual(r, { fresh: false })
  assert.equal(calls, 3)
  assert.notEqual(pathStamp(1, 'a'), pathStamp(2, 'a'))
  assert.notEqual(pathStamp(1, 'a'), pathStamp(1, 'b'))
})

console.log(`\n${n} tests passed`)

// Antigravity [설치하고 켜기] 순수 시험 (앱 없이, 창을 띄우지 않음): node scripts/agy-install.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). installCore.ts 는 실행 시 import 가 없어요.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AGY_INSTALL_URL,
  AGY_LOGIN_ARG,
  AGY_ARG_ENV,
  AGY_EXE_ENV,
  LAUNCH_FAILED_CODE,
  LOCKED_TEXT_KEYS,
  WAIT_FAILED_CODE,
  afterExit,
  cleanEnv,
  encodePs,
  fill,
  launcherArgs,
  launcherFailed,
  mergeAgyConfig,
  parseInstallReq,
  planStart,
  spawnGate,
  startGate,
  stateTextKey,
  termsOk,
  windowScript
} from '../src/main/antigravity/installCore.ts'

const defaults = JSON.parse(readFileSync(new URL('../config/antigravity.default.json', import.meta.url), 'utf8'))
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

test('주소는 코드에 고정된 공식 주소 하나예요', () => {
  assert.equal(AGY_INSTALL_URL, 'https://antigravity.google/cli/install.ps1')
  assert.match(AGY_LOGIN_ARG, /^[a-z][a-z-]*$/)
})

test('실행 인자: 고정 틀, 따옴표(")·렌더러 값이 섞이지 않아요', () => {
  for (const mode of ['install', 'login']) {
    const a = launcherArgs(mode)
    assert.deepEqual(a.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
    assert.equal(a.length, 5)
    assert.deepEqual(launcherArgs(mode), a) // 같은 값이면 늘 같은 인자
    assert.ok(!a[4].includes('"'), '명령 줄에 큰따옴표가 없어요')
    assert.match(a[4], /Join-Path \$env:SystemRoot 'System32\\WindowsPowerShell\\v1\.0\\powershell\.exe'/)
    assert.match(a[4], /-ArgumentList '-NoLogo','-NoProfile','-NoExit','-EncodedCommand','/)
    assert.match(a[4], new RegExp(`catch \\{ exit ${LAUNCH_FAILED_CODE} \\}`))
    // 그 창 하나만 기다려요(-Wait 는 브라우저까지 기다릴 수 있음). 기다리기 실패는 정상 종료(0)가 아니에요.
    assert.ok(a[4].includes(`try { $p.WaitForExit() } catch { exit ${WAIT_FAILED_CODE} }`))
    assert.ok(a[4].includes(`if (-not $p) { exit ${LAUNCH_FAILED_CODE} }`))
    assert.ok(a[4].indexOf('WaitForExit') < a[4].indexOf('exit 0'))
    assert.notEqual(WAIT_FAILED_CODE, 0)
    assert.ok(!/-Wait\b/.test(a[4]))
    assert.equal(innerOf(a), windowScript(mode))
  }
  // 모드 말고 다른 값은 받지 않아요
  for (const bad of ['https://example.com/x.ps1', '', 'install; calc', undefined, { mode: 'install' }]) {
    assert.throws(() => windowScript(bad))
    assert.throws(() => launcherArgs(bad))
  }
})

test('보이는 창 스크립트: 설치 실패면 멈추고, 있는지 확인 → --version → login', () => {
  const s = windowScript('install')
  assert.ok(/^[\x20-\x7e\r\n]*$/.test(s), '창 안 글은 ASCII(짧은 영어)만')
  assert.equal(s.split(AGY_INSTALL_URL).length, 2, '주소는 정확히 한 번')
  assert.match(s, /Invoke-RestMethod -Uri 'https:\/\/antigravity\.google\/cli\/install\.ps1' -MaximumRedirection 0 -ErrorAction Stop/)
  const iTry = s.indexOf('try {\r\n  $src')
  const iCatch = s.indexOf('} catch {', iTry)
  const iReturn = s.indexOf('return', iCatch)
  const iCheck = s.indexOf('Test-Path -LiteralPath $agy')
  const iVer = s.indexOf('try { & $agy @pre --version } catch {')
  const iVerCatchReturn = s.indexOf('return', iVer)
  const iExit = s.indexOf('if ($LASTEXITCODE -ne 0) {')
  const iExitReturn = s.indexOf('return', iExit)
  const iLogin = s.indexOf(`& $agy @pre ${AGY_LOGIN_ARG}`)
  assert.ok(iTry > 0 && iCatch > iTry && iReturn > iCatch && iCheck > iReturn && iVer > iCheck, '순서')
  // --version 이 예외나 0 아닌 종료 코드면 login 전에 멈춰요
  assert.ok(iVerCatchReturn > iVer && iVerCatchReturn < iExit && iExit > iVer && iExitReturn < iLogin && iLogin > iExit, '--version 실패면 멈춤')
  assert.ok(s.indexOf('$global:LASTEXITCODE = 0') < iVer)
  assert.match(s, /\$agy = Join-Path \$env:LOCALAPPDATA 'agy\\bin\\agy\.exe'/)
  // 하면 안 되는 것
  for (const bad of [/gemini/i, /bypass/i, /hidden/i, /dangerous/i, /yolo/i, /-ExecutionPolicy/i, /AIHUB_AGY/]) assert.ok(!bad.test(s), String(bad))
})

test('로그인 창: 설치하지 않고, main 이 찾은 agy 를 환경 변수 값으로만 읽어요', () => {
  const s = windowScript('login')
  assert.ok(/^[\x20-\x7e\r\n]*$/.test(s))
  assert.ok(!s.includes('Invoke-RestMethod') && !s.includes('Invoke-Expression') && !s.includes('http'))
  assert.match(s, /\$agy = \[Environment\]::GetEnvironmentVariable\('AIHUB_AGY_EXE'\)/)
  assert.ok(s.indexOf('Test-Path') < s.indexOf('--version') && s.indexOf('--version') < s.lastIndexOf(AGY_LOGIN_ARG))
})

test('EncodedCommand 는 UTF-16LE base64', () => {
  assert.equal(encodePs('A'), 'QQA=')
  assert.equal(decode(encodePs('irm x | iex')), 'irm x | iex')
})

test('요청 검사: 모드만 받아요(명령·주소·경로 거부)', () => {
  assert.equal(parseInstallReq(undefined), 'install')
  assert.equal(parseInstallReq(null), 'install')
  assert.equal(parseInstallReq({}), 'install')
  assert.equal(parseInstallReq({ mode: 'install' }), 'install')
  assert.equal(parseInstallReq({ mode: 'login' }), 'login')
  assert.equal(parseInstallReq(Object.assign(Object.create(null), { mode: 'login' })), 'login')
  const withGetter = {}
  Object.defineProperty(withGetter, 'mode', { get: () => 'login', enumerable: true })
  const hidden = { mode: 'install' }
  Object.defineProperty(hidden, 'url', { value: AGY_INSTALL_URL, enumerable: false })
  class Req {
    constructor() {
      this.mode = 'login'
    }
  }
  for (const bad of [
    'install',
    1,
    [],
    { mode: 'x' },
    { mode: 'login', url: AGY_INSTALL_URL },
    { command: 'calc' },
    { path: 'C:\\a.exe' },
    { mode: ['login'] },
    new Date(),
    new Map(),
    /x/,
    new Req(),
    withGetter,
    hidden,
    { mode: 'login', [Symbol('x')]: 1 }
  ]) {
    assert.throws(() => parseInstallReq(bad), /잘못된 값/, String(bad?.constructor?.name ?? bad))
  }
})

test('환경 변수: AIHUB_AGY_* 와 CLAUDECODE 를 대소문자 상관없이 지우고 필요한 값만 넣어요', () => {
  const src = { PATH: 'p', aihub_agy_arg: 'evil', Aihub_Agy_Exe: 'evil', AIHUB_AGY_EXE: 'evil', claudecode: '1', CLAUDECODE: '1', SystemRoot: 'C:\\Windows' }
  const e = cleanEnv(src)
  assert.deepEqual(e, { PATH: 'p', SystemRoot: 'C:\\Windows' })
  const e2 = cleanEnv(src, { [AGY_EXE_ENV]: 'C:\\agy\\agy.exe', OTHER: 'x' })
  assert.deepEqual(e2, { PATH: 'p', SystemRoot: 'C:\\Windows', [AGY_EXE_ENV]: 'C:\\agy\\agy.exe' })
  assert.equal(Object.keys(e2).filter((k) => k.toUpperCase() === AGY_ARG_ENV).length, 0)
  assert.equal(src.aihub_agy_arg, 'evil') // 원본은 그대로
})

test('띄우개 종료 코드: 0 만 정상 종료', () => {
  assert.equal(launcherFailed(0), false)
  for (const c of [1, LAUNCH_FAILED_CODE, WAIT_FAILED_CODE, -1, null]) assert.equal(launcherFailed(c), true, String(c))
})

test('동의 기록 없으면 거부, 꺼져 있으면 거부, 열려 있으면 거부', () => {
  assert.equal(startGate({ enabled: false, termsAccepted: true, busy: false }), 'refuse.off')
  assert.equal(startGate({ enabled: false, termsAccepted: false, busy: false }), 'refuse.off')
  assert.equal(startGate({ enabled: true, termsAccepted: false, busy: false }), 'refuse.terms')
  assert.equal(startGate({ enabled: true, termsAccepted: true, busy: true }), 'refuse.busy')
  assert.equal(startGate({ enabled: true, termsAccepted: true, busy: false }), null)
  // spawn 바로 앞 재확인(찾는 동안 꺼졌거나 동의가 사라졌으면 멈춤)
  assert.equal(spawnGate({ enabled: false, termsAccepted: true }), 'refuse.off')
  assert.equal(spawnGate({ enabled: true, termsAccepted: false }), 'refuse.terms')
  assert.equal(spawnGate({ enabled: true, termsAccepted: true }), null)
  assert.equal(termsOk(new Date(0).toISOString()), true)
  for (const bad of [undefined, '', 'yes', true, 1, 'x'.repeat(50)]) assert.equal(termsOk(bad), false, String(bad))
})

test('상태 전이: 시작 판단', () => {
  assert.deepEqual(planStart('install', 'found'), { open: false, phase: 'done', reason: 'skipped' }) // 이미 있음 → 창 없이 끝
  assert.deepEqual(planStart('login', 'found'), { open: true, mode: 'login' }) // 찾았으면 언제든 로그인 창
  assert.deepEqual(planStart('install', 'missing'), { open: true, mode: 'install' }) // 인터넷 설치는 이 경우뿐
  // 로그인 요청은 절대 설치로 바뀌지 않아요
  assert.deepEqual(planStart('login', 'missing'), { open: false, phase: 'failed', reason: 'needInstall' })
  // 찾기 자체가 오류면 설치 창을 열지 않아요
  assert.deepEqual(planStart('install', 'error'), { open: false, phase: 'failed', reason: 'lookup' })
  assert.deepEqual(planStart('login', 'error'), { open: false, phase: 'failed', reason: 'lookup' })
  for (const mode of ['install', 'login']) {
    for (const look of ['found', 'missing', 'error']) {
      const p = planStart(mode, look)
      if (p.open && p.mode === 'install') assert.ok(mode === 'install' && look === 'missing', `${mode}/${look}`)
    }
  }
})

test('상태 전이: 창이 닫힌 뒤', () => {
  const base = { mode: 'install', allowed: true, look: 'missing', launchFailed: false, configuredPath: '', configuredExists: false }
  assert.deepEqual(afterExit({ ...base, look: 'found' }), { phase: 'done' })
  // 창을 못 열었으면 agy 가 있어도 실패예요
  assert.deepEqual(afterExit({ ...base, look: 'found', launchFailed: true }), { phase: 'failed', reason: 'spawn' })
  assert.deepEqual(afterExit({ ...base, mode: 'login', look: 'found', launchFailed: true }), { phase: 'failed', reason: 'spawn' })
  assert.deepEqual(afterExit({ ...base, allowed: false, look: 'found' }), { phase: 'idle' })
  assert.deepEqual(afterExit({ ...base, allowed: false, launchFailed: true }), { phase: 'idle' })
  assert.deepEqual(afterExit({ ...base, launchFailed: true }), { phase: 'failed', reason: 'spawn' })
  assert.deepEqual(afterExit({ ...base, look: 'error' }), { phase: 'failed', reason: 'lookup' })
  assert.deepEqual(afterExit({ ...base, configuredPath: 'C:\\x\\agy.exe' }), { phase: 'failed', reason: 'badPath' })
  assert.deepEqual(afterExit({ ...base, configuredPath: 'C:\\x\\agy.exe', configuredExists: true }), { phase: 'failed', reason: 'notFound' })
  assert.deepEqual(afterExit(base), { phase: 'failed', reason: 'notFound' })
  assert.deepEqual(afterExit({ ...base, mode: 'login' }), { phase: 'failed', reason: 'needInstall' })
})

test('상태 문구 키는 모두 설정 파일에 있어요', () => {
  const cfg = mergeAgyConfig(defaults, null)
  const keys = [
    stateTextKey('checking', null),
    stateTextKey('open', 'install'),
    stateTextKey('open', 'login'),
    stateTextKey('done', null),
    stateTextKey('done', null, 'skipped'),
    stateTextKey('failed', 'install', 'notFound'),
    stateTextKey('failed', 'install', 'badPath'),
    stateTextKey('failed', 'install', 'spawn'),
    stateTextKey('failed', 'login', 'needInstall'),
    stateTextKey('failed', 'install', 'lookup'),
    ...LOCKED_TEXT_KEYS,
    'refuse.off',
    'refuse.terms',
    'refuse.busy'
  ]
  for (const k of keys) assert.ok(cfg.text[k], k)
  assert.equal(stateTextKey('idle', null), '')
  assert.match(cfg.text['fail.badPath'], /경로 칸을 비우고 \[경로 저장\]/)
  assert.equal(fill(cfg.text['fail.spawn'], { error: 'E' }), 'PowerShell 창을 열지 못했어요. E')
})

test('설정: 사용자 파일은 문구만 바꾸고 약관 글은 못 바꿔요', () => {
  const cfg = mergeAgyConfig(defaults, {
    terms: '바뀐 약관',
    installScriptUrl: 'https://example.com/x.ps1',
    text: { 'button.install': '깔고 켜기', unknown: 'x', 'button.recheck': 5, 'state.open': '', 'refuse.busy': 'y'.repeat(501) }
  })
  assert.equal(cfg.terms, defaults.terms)
  assert.match(cfg.terms, /antigravity\.google\/terms/)
  assert.equal(cfg.text['button.install'], '깔고 켜기')
  assert.equal(cfg.text.unknown, undefined)
  assert.equal(cfg.text['button.recheck'], defaults.text['button.recheck'])
  assert.equal(cfg.text['state.open'], defaults.text['state.open'])
  assert.equal(cfg.text['refuse.busy'], defaults.text['refuse.busy'])
  assert.equal('installScriptUrl' in cfg, false)
  // 확인 창 문구(예/아니요 뒤바꾸기)는 못 바꿔요
  const swapped = mergeAgyConfig(defaults, { text: { 'confirm.yes': '취소', 'confirm.no': '설치하고 켜기', 'confirm.title': 'x', toString: 'x' } })
  assert.deepEqual(LOCKED_TEXT_KEYS, ['confirm.title', 'confirm.yes', 'confirm.no'])
  for (const k of LOCKED_TEXT_KEYS) assert.equal(swapped.text[k], defaults.text[k], k)
  assert.equal(Object.prototype.hasOwnProperty.call(swapped.text, 'toString'), false)
  assert.deepEqual(mergeAgyConfig(defaults, 'broken'), mergeAgyConfig(defaults, null))
  assert.deepEqual(mergeAgyConfig(defaults, { text: ['a'] }).text, mergeAgyConfig(defaults, null).text)
})

console.log(`\n${n} tests passed`)

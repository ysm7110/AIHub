// 배포 검사의 순수 부분 시험: node scripts/release-check.test.mjs
import assert from 'node:assert/strict'
import { asarFiles, buildNeedles, checkBuildInfo, isAppVersion, isPhonePage, looksReal, readAsarFile, scanBytes, scanChunked, scanPersonal, scanSecrets } from './releaseCheckCore.mjs'

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}

// 가짜 값(이 시험 안에서만 쓰는 이름)
const needles = buildNeedles({ userName: 'tester9', repoDirs: ['C:\\Work\\Proj\\AIHub'], emails: ['me@example.test'] })

test('개인 정보: 경로는 \\ / \\\\ 어느 모양이든, 대소문자 무시', () => {
  assert.deepEqual(scanPersonal('x C:\\Users\\tester9\\AppData y', needles), ['사용자 이름이 든 경로'])
  assert.deepEqual(scanPersonal('"C:\\\\Users\\\\Tester9\\\\x"', needles), ['사용자 이름이 든 경로'])
  assert.deepEqual(scanPersonal('c:/users/tester9/x', needles), ['사용자 이름이 든 경로'])
  assert.deepEqual(scanPersonal('D:/a/c:/work/proj/aihub/src', needles), ['저장소 폴더 경로'])
  assert.deepEqual(scanPersonal('{"p":"C:\\\\Work\\\\Proj\\\\AIHub\\\\out"}', needles), ['저장소 폴더 경로'])
  assert.deepEqual(scanPersonal('mail ME@example.test', needles), ['git 이메일'])
})
test('개인 정보: 이름만 있는 낱말·다른 사용자는 오탐하지 않는다', () => {
  assert.deepEqual(scanPersonal('tester9 is a word; C:\\Users\\tester90\\x; C:\\Users\\other\\x', needles), [])
  assert.deepEqual(scanPersonal('C:\\Work\\Proj\\Other', needles), [])
})

test('토큰: 진짜 모양만 잡고, 정규식 소스·자리 표시 글자는 잡지 않는다', () => {
  const real = 'sk-ant-admin01-' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bD4fG6hJ8kL0nP2rS4tU6wX8zA1cE3gI5kM7oQ9sU1wY3aC5eG7iK9mO1qS3uW5y' + 'AA'
  assert.equal(scanSecrets(`x ${real} y`).length, 1)
  // 소스에 들어 있는 정규식 글자
  assert.equal(scanSecrets('const re = /sk-ant-admin01-[a-zA-Z0-9_\\-]{93}AA/').length, 0)
  assert.equal(scanSecrets("const re = /sk-ant-api03-[A-Za-z0-9_-]{93}AA/; ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx").length, 0)
  assert.equal(scanSecrets('ghp_' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bD4fG6hJ8').length, 1)
  assert.equal(scanSecrets('AKIA' + 'IOSFODNN7EXAMPLQ').length, 1)
  assert.equal(scanSecrets('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----').length, 1)
  const hit = scanSecrets(`x ${real}`)[0]
  assert.ok(!hit.preview.includes('aB3dE5gH7'), '값 전체를 보여 주지 않는다')
})
test('개인 열쇠: 진짜 내용이 이어질 때만 잡고, 열쇠를 읽는 코드는 잡지 않는다', () => {
  const B = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'
  const key = (type, body, nl = '\n') => ['-----BEGIN ' + type + 'PRIVATE KEY-----', body, '-----END ' + type + 'PRIVATE KEY-----'].join(nl)
  for (const type of ['', 'RSA ', 'EC ', 'OPENSSH ', 'DSA ', 'ENCRYPTED ']) assert.equal(scanSecrets(key(type, B)).length, 1, type)
  assert.equal(scanSecrets(key('', B, '\r\n')).length, 1, 'CRLF')
  assert.equal(scanSecrets(JSON.stringify({ k: key('', B) })).length, 1, 'JSON 속 \\n')
  assert.equal(scanSecrets(JSON.stringify(JSON.stringify({ k: key('', B) }))).length, 1, '두 번 감싼 JSON')
  assert.equal(scanSecrets("'-----BEGIN PRIVATE KEY-----\\n' +\n  '" + B + "\\n'").length, 1, '줄마다 이어 붙인 소스')
  assert.equal(scanSecrets(key('RSA ', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B2C3D\n\n' + B)).length, 1, '암호 걸린 열쇠')
  assert.equal(scanSecrets('-----BEGIN PRIVATE KEY-----\n' + B).length, 1, '끝이 잘린 열쇠')
  // Claude SDK 0.3.354 bridge.mjs: 열쇠를 읽는 정규식 + 한참 뒤의 다른 -----END
  const reader = 'var a=/^-----BEGIN PRIVATE KEY-----([\\s\\S]*?)-----END PRIVATE KEY-----/m;function closesAfterServerError(){};x="-----END "'
  assert.equal(scanSecrets(reader).length, 0)
  assert.equal(scanSecrets(reader + key('', B)).length, 1, '읽는 코드 뒤에 진짜 열쇠가 있으면 잡는다')
  // 이상한 글자가 길게 이어져도 금방 끝난다
  const H = '-----BEGIN PRIVATE KEY-----'
  const t0 = Date.now()
  for (const junk of ['a: ', '\\', '\\n', ' ', '+', '"\n', H]) scanSecrets(H + junk.repeat(50000) + '(')
  scanSecrets((H + '\n'.repeat(600)).repeat(2000)) // 머리글마다 줄바꿈이 길게 이어지는 파일
  assert.ok(Date.now() - t0 < 5000, '느려지지 않는다')
})
test('looksReal: 명백한 자리 표시만 가짜(느슨)', () => {
  assert.equal(looksReal('ghp_' + 'a'.repeat(36)), false)
  assert.equal(looksReal('ghp_' + 'ab'.repeat(18)), false)
  assert.equal(looksReal('sk-ant-api03-' + 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnop'), true) // 소문자만이어도 진짜일 수 있다
  assert.equal(looksReal('ghp_' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bD4fG6hJ8'), true)
})

test('폰 화면 파일을 알아본다', () => {
  for (const p of ['out/renderer/phone.html', 'out/renderer/phone-assets/a.js']) assert.ok(isPhonePage(p))
  for (const p of ['out/renderer/index.html', 'out/renderer/assets/phone.js', 'out/main/index.js']) assert.ok(!isPhonePage(p))
})

/** 작은 asar 를 직접 만든다 */
function makeAsar(files) {
  const entries = {}
  let off = 0
  const parts = []
  for (const [name, text] of Object.entries(files)) {
    const b = Buffer.from(text)
    entries[name] = { size: b.length, offset: String(off) }
    parts.push(b)
    off += b.length
  }
  const header = Buffer.from(JSON.stringify({ files: { out: { files: { main: { files: entries } } } } }))
  const pickle = (len) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(len)
    return b
  }
  const aligned = header.length + ((4 - (header.length % 4)) % 4)
  const hdr = Buffer.alloc(16 + aligned)
  hdr.writeUInt32LE(4, 0)
  hdr.writeUInt32LE(8 + aligned, 4)
  hdr.writeUInt32LE(4 + aligned, 8)
  hdr.writeUInt32LE(header.length, 12)
  header.copy(hdr, 16)
  void pickle
  return Buffer.concat([hdr, ...parts])
}
test('app.asar 읽기: 안의 파일을 경로로 찾는다', () => {
  const buf = makeAsar({ 'build-info.json': '{"mode":"team"}', 'index.js': 'console.log(1)' })
  assert.equal(readAsarFile(buf, 'out/main/build-info.json').toString(), '{"mode":"team"}')
  assert.equal(readAsarFile(buf, 'out/main/nope.js'), null)
  assert.deepEqual([...asarFiles(buf)].map(([p]) => p), ['out/main/build-info.json', 'out/main/index.js'])
})

const HEAD = 'a'.repeat(40)
const good = { mode: 'team', commit: HEAD, commitDate: '', dirty: false, sourceDir: '', releaseRepo: 'ysm7110/AIHub-releases', releaseTest: false }
const ctx = { defaultRepo: 'ysm7110/AIHub-releases', head: HEAD, version: '0.9.6', asarVersion: '0.9.6' }
test('빌드 정보 대조: 모두 맞으면 통과', () => {
  assert.deepEqual(checkBuildInfo(good, ctx), [])
})
test('빌드 정보 대조: 방식·저장소·시험용·dirty·HEAD·소스 폴더·버전이 다르면 각각 실패', () => {
  assert.equal(checkBuildInfo({ ...good, mode: 'source' }, ctx).length, 1)
  assert.equal(checkBuildInfo({ ...good, releaseRepo: 'electron/electron', releaseTest: true }, ctx).length, 2)
  assert.equal(checkBuildInfo({ ...good, dirty: true }, ctx).length, 1)
  assert.equal(checkBuildInfo({ ...good, commit: 'b'.repeat(40) }, ctx).length, 1)
  assert.equal(checkBuildInfo({ ...good, sourceDir: 'C:\\x' }, ctx).length, 1)
  assert.equal(checkBuildInfo(good, { ...ctx, asarVersion: '0.9.5' }).length, 1)
  assert.equal(checkBuildInfo(good, { ...ctx, head: '' }).length, 1)
  assert.equal(checkBuildInfo(null, ctx).length, 1)
})

// ---------- 바이트 검사: 한글·UTF-16LE·조각 경계 ----------
const kNeedles = buildNeedles({ userName: '홍길동', repoDirs: ['C:\\작업\\에이아이허브'], emails: [] })
const REALKEY = 'sk-ant-admin01-' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bD4fG6hJ8kL0nP2rS4tU6wX8zA1cE3gI5kM7oQ9sU1wY3aC5eG7iK9mO1qS3uW5y' + 'AA'
test('한글 사용자 이름·한글 폴더(UTF-8)를 찾는다', () => {
  assert.deepEqual(scanBytes(Buffer.from('xx C:\\Users\\홍길동\\AppData yy', 'utf8'), kNeedles).personal, ['사용자 이름이 든 경로'])
  assert.deepEqual(scanBytes(Buffer.from('C:/작업/에이아이허브/out', 'utf8'), kNeedles).personal, ['저장소 폴더 경로'])
  assert.deepEqual(scanBytes(Buffer.from('아무 상관 없는 글', 'utf8'), kNeedles).personal, [])
})
test('UTF-16LE 는 짝수·홀수 위치 모두 찾는다 (개인 정보와 토큰)', () => {
  const t = 'C:\\Users\\홍길동\\x ' + REALKEY
  const even = Buffer.from(t, 'utf16le')
  const odd = Buffer.concat([Buffer.from([0x41]), even])
  for (const b of [even, odd]) {
    const r = scanBytes(b, kNeedles)
    assert.deepEqual(r.personal, ['사용자 이름이 든 경로'])
    assert.equal(r.secrets.length, 1)
  }
  const ascii = buildNeedles({ userName: 'tester9', repoDirs: [], emails: ['me@example.test'] })
  assert.deepEqual(scanBytes(Buffer.from('Users\\tester9', 'utf16le'), ascii).personal, ['사용자 이름이 든 경로'])
  assert.deepEqual(scanBytes(Buffer.concat([Buffer.from([0]), Buffer.from('me@example.test', 'utf16le')]), ascii).personal, ['git 이메일'])
})
test('조각 경계에 걸려도 찾는다 (겹침)', () => {
  const name = Buffer.from('C:\\Users\\홍길동\\x', 'utf8')
  const ut16 = Buffer.from('C:\\Users\\홍길동\\x', 'utf16le')
  for (const piece of [name, ut16]) {
    for (const offset of [0, 1, 30, 31, 32, 33, 62, 63, 64, 100]) {
      const big = Buffer.concat([Buffer.alloc(offset, 0x20), piece, Buffer.alloc(200, 0x20)])
      const r = scanChunked((pos, len) => big.subarray(pos, pos + len), big.length, kNeedles, 64, 32)
      assert.deepEqual(r.personal, ['사용자 이름이 든 경로'], `offset ${offset}`)
    }
  }
  // 겹침이 없으면 놓칠 수 있는 자리(경계 바로 걸침)에서 겹침 덕에 잡힘을 보인다
  const big = Buffer.concat([Buffer.alloc(50, 0x20), name, Buffer.alloc(100, 0x20)])
  assert.deepEqual(scanChunked((pos, len) => big.subarray(pos, pos + len), big.length, kNeedles, 64, 32).personal, ['사용자 이름이 든 경로'])
})
test('버전 모양: 숫자.숫자.숫자 만', () => {
  assert.equal(isAppVersion('0.9.5'), true)
  for (const v of ['0.9', '0.9.5-beta', 'v0.9.5', '0.9.5.1', '', undefined]) assert.equal(isAppVersion(v), false)
  assert.equal(checkBuildInfo(good, { ...ctx, version: '0.9.5-beta', asarVersion: '0.9.5-beta' }).length, 1)
})

console.log(`\n${n} tests passed`)

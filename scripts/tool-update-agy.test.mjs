// Antigravity 최신 버전 확인(manifest) 풀이 시험 (앱 없이): node scripts/tool-update-agy.test.mjs
import assert from 'node:assert/strict'
import { agyManifestUrl, isNewer, parseAgyManifest } from '../src/main/claudeCode/toolUpdateCore.ts'

assert.equal(parseAgyManifest('{"version":"1.6.1","url":"https://x/y.exe","sha512":"abc"}'), '1.6.1')
assert.equal(parseAgyManifest('{"version":" 1.6.1 "}'), '1.6.1')
for (const bad of ['', 'not json', '[]', 'null', '{}', '{"version":1}', '{"version":"1.6"}', '{"version":"v1.6.1"}', '{"version":"1.6.1; rm -rf"}', '{"version":"1.6.1-beta"}'])
  assert.equal(parseAgyManifest(bad), '', bad)

assert.match(agyManifestUrl('x64'), /^https:\/\/.+\/manifests\/windows_amd64\.json$/)
assert.match(agyManifestUrl('arm64'), /^https:\/\/.+\/manifests\/windows_arm64\.json$/)
assert.equal(agyManifestUrl('ia32'), '')

// 업데이트 있음 판정: 1.5.25 < 1.6.1, 같거나 읽지 못하면 없음
assert.equal(isNewer(parseAgyManifest('{"version":"1.6.1"}'), '1.5.25'), true)
assert.equal(isNewer('1.6.1', '1.6.1'), false)
assert.equal(isNewer('', '1.5.25'), false)
console.log('tool-update-agy ok')

// agy changelog 자르기
import { agyChangelogSection, manualBusyText } from '../src/main/claudeCode/toolUpdateCore.ts'
const log = '1.6.1:\n· 새 기능 A\n· 고침 B\n\n1.6.0:\n· C\n\n1.5.25:\n· D\n\n1.5.24:\n· E\n'
let r = agyChangelogSection(log, '1.5.25', '1.6.1', 10000)
assert.deepEqual(r.versions, ['1.6.1', '1.6.0'])
assert.ok(r.text.includes('새 기능 A') && r.text.includes('· C') && !r.text.includes('· D'))
r = agyChangelogSection(log, '1.6.0', '1.6.1', 10000)
assert.deepEqual(r.versions, ['1.6.1'])
r = agyChangelogSection(log, '1.6.1', '1.6.1', 10000)
assert.equal(r.text, '')
r = agyChangelogSection(log, '', '1.6.0', 10000)
assert.deepEqual(r.versions, ['1.6.0'])
r = agyChangelogSection(log, '1.5.0', '9.9.9', 10000)
assert.equal(r.versions[0], '1.6.1')
assert.equal(agyChangelogSection('아무 글', '1.5.25', '1.6.1', 100).text, '')
assert.ok(agyChangelogSection(log, '1.0.0', '1.6.1', 20).text.length <= 40)
assert.match(manualBusyText('AI 가 방에서 일하는 중이에요.', 3, true), /방 3개.*자동 업데이트/)
assert.doesNotMatch(manualBusyText('AI 가 방에서 일하는 중이에요.', 3, false), /자동/)
assert.match(manualBusyText('앱이 짧은 질문(요약 등)을 하는 중이에요.', 0, true), /끝난 뒤 다시/)
console.log('agy changelog ok')

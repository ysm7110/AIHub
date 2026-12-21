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

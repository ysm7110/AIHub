// 예전 설치 파일 정리 시험 (임시 폴더에서만): node scripts/clean-installers.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clean, keepCount, oldInstallers } from './clean-installers.mjs'

const f = (name, t = 1) => ({ name, mtimeMs: t })
const set = (v, t) => [f(`AI-Hub-Setup-${v}.exe`, t), f(`AI-Hub-Setup-${v}.exe.blockmap`, t)]

// 버전은 숫자로 비교 (0.9.10 > 0.9.9), blockmap·zip 도 함께
assert.deepEqual(oldInstallers([...set('0.9.9', 1), f('AI-Hub-Setup-0.9.9.zip'), ...set('0.9.10', 2), ...set('0.9.22', 4), ...set('0.9.21', 3)], 3), [
  'AI-Hub-Setup-0.9.9.exe',
  'AI-Hub-Setup-0.9.9.exe.blockmap',
  'AI-Hub-Setup-0.9.9.zip'
])
assert.deepEqual(oldInstallers([...set('0.9.1', 1), ...set('0.9.2', 2), ...set('0.9.3', 3)], 3), [])
// 옛 버전을 방금 다시 만들었으면 그것도 남김
assert.deepEqual(oldInstallers([...set('0.9.1', 9), ...set('0.9.2', 2), ...set('0.9.3', 3)], 1), ['AI-Hub-Setup-0.9.2.exe', 'AI-Hub-Setup-0.9.2.exe.blockmap'])
// 시각이 뒤섞여도 방금 만든 버전(package.json)은 남김
const mixed = oldInstallers([...set('0.9.1', 2), ...set('0.9.2', 3), ...set('0.9.3', 9)], 1, '0.9.1')
assert.deepEqual(mixed, ['AI-Hub-Setup-0.9.2.exe', 'AI-Hub-Setup-0.9.2.exe.blockmap'])
// exe 없이 zip 만 있어도 더 새 버전이면 남김
assert.deepEqual(oldInstallers([...set('1.0.0', 1), f('AI-Hub-Setup-2.0.0.zip')], 1), [])
// 다른 이름은 절대 안 고름
const other = ['latest.yml', 'changes-0.9.1.txt', 'AI-Hub-Setup-0.9.1.exe.bak', 'AI-Hub-Setup-.exe', 'my-AI-Hub-Setup-0.9.1.exe', 'AI-Hub-Setup-0.9.1-beta.exe', 'win-unpacked']
assert.deepEqual(oldInstallers([...other.map((n) => f(n)), ...set('0.9.5', 5)], 1), [])
// 설치 파일이 하나도 없으면(조각만 있으면) 아무것도 안 지움
assert.deepEqual(oldInstallers([f('AI-Hub-Setup-0.9.1.zip'), f('AI-Hub-Setup-0.9.2.exe.blockmap')], 1), [])
// 이상한 설정이면 안 지움
for (const bad of [0, -1, 2.5, '3', null, undefined, NaN, 51]) {
  assert.equal(keepCount(bad), null)
  assert.deepEqual(oldInstallers([...set('0.9.1', 1), ...set('0.9.2', 2)], bad), [])
}

const root = mkdtempSync(join(tmpdir(), 'aihub-clean-'))
try {
  mkdirSync(join(root, 'release', 'team', 'win-unpacked'), { recursive: true })
  mkdirSync(join(root, 'release', 'AI-Hub-Setup-0.0.1.exe')) // 이름만 같은 폴더
  const put = (p, t) => {
    writeFileSync(join(root, p), 'x')
    utimesSync(join(root, p), t, t)
  }
  for (const [i, v] of ['0.1.0', '0.2.0', '0.3.0', '0.4.0'].entries()) {
    put(`release/AI-Hub-Setup-${v}.exe`, i + 1)
    put(`release/team/AI-Hub-Setup-${v}.exe`, i + 1)
  }
  put('release/latest.yml', 1)
  assert.equal(clean(root, 'release', 3, { dry: true }).done.length, 1)
  assert.equal(readdirSync(join(root, 'release')).length, 7) // --dry 는 그대로
  assert.deepEqual(clean(root, 'release', 3).done, ['AI-Hub-Setup-0.1.0.exe'])
  assert.deepEqual(readdirSync(join(root, 'release')).sort(), ['AI-Hub-Setup-0.0.1.exe', 'AI-Hub-Setup-0.2.0.exe', 'AI-Hub-Setup-0.3.0.exe', 'AI-Hub-Setup-0.4.0.exe', 'latest.yml', 'team'])
  assert.equal(readdirSync(join(root, 'release', 'team')).length, 5) // 다른 폴더는 안 건드림
  for (const bad of ['', '.', '..', 'src', 'release/..', 'release/team/win-unpacked']) assert.throws(() => clean(root, bad, 3))
  // release 가 다른 곳으로 이어진 링크면 안 함
  const linked = join(root, 'linked')
  mkdirSync(linked)
  symlinkSync(join(root, 'release'), join(linked, 'release'), 'junction')
  assert.throws(() => clean(linked, 'release', 1))
  assert.equal(readdirSync(join(root, 'release')).length, 6)
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log('ok - clean installers')

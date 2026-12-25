// Unity 프로젝트 폴더 찾기 시험 (앱 없이): node scripts/unity-root.test.mjs
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { findUnityRoot } from '../src/main/claudeCode/unityCore.ts'

const at = (...p) => resolve('/w', ...p)
/** projects = Unity 프로젝트 폴더들, dirs = 폴더마다 바로 아래 폴더 이름 */
const find = (cwd, projects, dirs = {}) => {
  const files = new Set(projects.map((p) => join(p, 'ProjectSettings', 'ProjectVersion.txt')))
  return findUnityRoot(cwd, { isFile: (p) => files.has(p), isDir: () => true }, (d) => dirs[d] ?? [])
}

assert.equal(find(at('a'), [at('a')]), at('a'))
assert.equal(find(at('a', 'Assets', 'Scripts'), [at('a')]), at('a')) // 위로 두 단계
assert.equal(find(at('방'), [at('방', 'SkyVillage')], { [at('방')]: ['docs', 'SkyVillage'] }), at('방', 'SkyVillage')) // 바로 아래
assert.equal(find(at('a'), [at('a'), at('a', 'b')], { [at('a')]: ['b'] }), at('a')) // 자기 폴더가 먼저
assert.equal(find(at('a'), [at('a', 'b'), at('a', 'c')], { [at('a')]: ['b', 'c'] }), null) // 여러 개면 고르지 않음
assert.equal(find(at('a'), [at('a', 'b', 'c')], { [at('a')]: ['b'], [at('a', 'b')]: ['c'] }), null) // 두 단계 아래는 안 봄
assert.equal(find(resolve('/'), [resolve('/x')], { [resolve('/')]: ['x'] }), null) // 드라이브 전체는 안 훑음
assert.equal(find('a', [at('a')]), null)
console.log('ok - Unity 프로젝트 폴더 찾기')

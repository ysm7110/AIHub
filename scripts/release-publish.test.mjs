// 릴리스 자동 올리기의 순수 부분 시험: node scripts/release-publish.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assetMatches, buildNotes, checkChanges, checkUsage, cmpVer, confirmCode, highestPublished, parseVer, releaseMatches, tagOf } from './releasePublishCore.mjs'

let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log(`ok - ${name}`)
}
const SHA = 'a'.repeat(64)
const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'release-notes-template.md'), 'utf8')

test('버전: 모양과 비교', () => {
  assert.deepEqual(parseVer('v0.9.10'), [0, 9, 10])
  assert.equal(parseVer('v.0.9.7'), null)
  assert.equal(tagOf('0.9.8'), 'v0.9.8')
  assert.equal(cmpVer('0.9.10', 'v0.9.9'), 1)
  assert.equal(cmpVer('v1.0.0', '1.0.0'), 0)
  assert.throws(() => cmpVer('x', '1.0.0'))
})

test('공개된 최신: 초안·시험판·모양이 다른 태그는 뺀다', () => {
  const rs = [
    { tag_name: 'v0.9.6' },
    { tag_name: 'v0.9.10' },
    { tag_name: 'v0.9.99', draft: true },
    { tag_name: 'v1.0.0', prerelease: true },
    { tag_name: 'v.0.9.50' }
  ]
  assert.equal(highestPublished(rs), 'v0.9.10')
  assert.equal(highestPublished([...rs, { tag_name: '0.9.11' }]), '0.9.11', 'v 없는 태그도 앱처럼 버전으로 본다')
  assert.equal(highestPublished([]), null)
})

test('바뀐 점: 정상', () => {
  const r = checkChanges('﻿- 설정 창이 빨라졌어요\r\n\r\n- 알림 소리를 고를 수 있어요\n')
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.lines, ['설정 창이 빨라졌어요', '알림 소리를 고를 수 있어요'])
})

test('바뀐 점: 빈칸·꾸밈·주소·길이·개수·빈 파일', () => {
  assert.ok(checkChanges('- <무엇이 달라졌는지 한 줄>').problems.length)
  assert.ok(checkChanges('- **굵게**').problems.length)
  assert.ok(checkChanges('- 자세히는 https://x.y').problems.length)
  assert.ok(checkChanges('- ' + '가'.repeat(121)).problems.length)
  assert.ok(checkChanges('그냥 줄').problems.length)
  assert.ok(checkChanges(Array.from({ length: 6 }, (_, i) => `- 줄 ${i}`).join('\n')).problems.length)
  assert.ok(checkChanges('  \n').problems.length)
  assert.ok(checkChanges('- 보이지\u202e않는').problems.length)
  assert.ok(checkChanges('- 줄\r바꿈').problems.length)
  const leak = checkChanges('그냥 ghp_SECRETVALUE1234567890')
  assert.ok(leak.problems.every((x) => !x.includes('ghp_')), '안내에 줄 내용을 넣지 않는다')
})

test('설명: 틀의 자리를 모두 채운다', () => {
  const body = buildNotes(template, { changes: ['하나', '둘'], sha256: SHA, version: '0.9.8', prevVersion: '0.9.7' })
  assert.ok(body.startsWith('## 바뀐 점\n- 하나\n- 둘\n'))
  assert.ok(body.includes('AI-Hub-Setup-0.9.8.exe'))
  assert.ok(body.includes(`SHA256: \`${SHA}\``))
  assert.ok(body.includes('(v0.9.7)'))
  assert.ok(!body.includes('올리는 사람 체크'), '올리는 사람 체크는 빠져야 한다')
  assert.ok(!/<[^<>\n]{1,40}>/.test(body.replace(/<받은 파일>/g, '')))
})

test('설명: 사용법은 바뀐 점 바로 아래에, 없으면 칸도 없다', () => {
  const body = buildNotes(template, { changes: ['하나'], usage: ['방 설정 창에서 켜요', '$1 그대로'], sha256: SHA, version: '0.9.8', prevVersion: '0.9.7' })
  assert.ok(body.startsWith('## 바뀐 점\n- 하나\n\n## 사용법\n- 방 설정 창에서 켜요\n- $1 그대로\n\n## 설치하는 순서'))
  const none = buildNotes(template, { changes: ['하나'], sha256: SHA, version: '0.9.8', prevVersion: '0.9.7' })
  assert.ok(!none.includes('## 사용법'))
})

test('사용법 파일 검사: 6줄까지, 같은 규칙', () => {
  assert.deepEqual(checkUsage('- 하나\n- 둘').lines, ['하나', '둘'])
  assert.ok(checkUsage(Array.from({ length: 6 }, (_, i) => `- 줄 ${i}`).join('\n')).problems.length === 0)
  assert.ok(checkUsage(Array.from({ length: 7 }, (_, i) => `- 줄 ${i}`).join('\n')).problems.some((p) => p.includes('사용법은 6줄')))
  assert.ok(checkUsage('- [버튼]').problems.length)
})

test('설명: $ 글자가 치환 문법으로 읽히지 않는다', () => {
  const body = buildNotes(template, { changes: ['값 $1 과 $$ 와 $& 그대로'], sha256: SHA, version: '0.9.8', prevVersion: '0.9.7' })
  assert.ok(body.includes('- 값 $1 과 $$ 와 $& 그대로'))
})

test('설명: 직전 버전이 없을 때', () => {
  const body = buildNotes(template, { changes: ['처음'], sha256: SHA, version: '1.0.0', prevVersion: null })
  assert.ok(body.includes('**직전 정상 버전**'))
  assert.ok(!body.includes('<직전 버전>'))
})

test('설명: 잘못된 값은 거절', () => {
  assert.throws(() => buildNotes(template, { changes: ['x'], sha256: 'zz', version: '1.0.0' }))
  assert.throws(() => buildNotes(template, { changes: ['x'], sha256: SHA, version: 'v1.0.0' }))
  assert.throws(() => buildNotes('틀 없음', { changes: ['x'], sha256: SHA, version: '1.0.0' }))
})

test('올라간 파일 대조', () => {
  const want = { name: 'a.exe', size: 10, sha256: SHA }
  assert.deepEqual(assetMatches({ name: 'a.exe', size: 10, state: 'uploaded', digest: `sha256:${SHA}` }, want), [])
  const up = { name: 'a.exe', state: 'uploaded' }
  assert.equal(assetMatches({ ...up, size: 10, digest: `sha256:${'b'.repeat(64)}` }, want).length, 1)
  assert.equal(assetMatches({ ...up, size: 9, digest: `sha256:${SHA}` }, want).length, 1)
  assert.equal(assetMatches({ ...up, size: 10 }, want).length, 1)
  assert.equal(assetMatches({ name: 'a.exe', size: 10, digest: `sha256:${SHA}` }, want).length, 1, '상태가 없으면 실패')
  assert.equal(assetMatches({ name: 'a.exe', size: 10, state: 'starter', digest: `sha256:${SHA}` }, want).length, 1)
  assert.equal(assetMatches(null, want).length, 1)
})

test('릴리스 대조: 태그·초안 여부·설명·파일 1개', () => {
  const want = { tag: 'v1.0.0', notes: '## 바뀐 점\n- 하나\n', name: 'a.exe', size: 10, sha256: SHA }
  const asset = { name: 'a.exe', size: 10, state: 'uploaded', digest: `sha256:${SHA}` }
  const r = { tag_name: 'v1.0.0', draft: true, body: '## 바뀐 점\r\n- 하나', assets: [asset] }
  assert.deepEqual(releaseMatches(r, want, { draft: true }), [])
  assert.equal(releaseMatches(r, want, { draft: false }).length, 1)
  assert.equal(releaseMatches({ ...r, body: '다른 설명' }, want, { draft: true }).length, 1)
  assert.equal(releaseMatches({ ...r, assets: [asset, asset] }, want, { draft: true }).length, 1)
  assert.equal(releaseMatches({ ...r, prerelease: true }, want, { draft: true }).length, 1)
  assert.equal(releaseMatches(null, want, { draft: true }).length, 1)
})

test('확인값: 무엇이든 바뀌면 달라진다', () => {
  const base = { repo: 'o/r', tag: 'v1.0.0', sha256: SHA, notes: 'n' }
  const c = confirmCode(base)
  assert.match(c, /^[0-9a-f]{12}$/)
  assert.equal(confirmCode({ ...base }), c)
  for (const k of Object.keys(base)) assert.notEqual(confirmCode({ ...base, [k]: base[k] + 'x' }), c)
})

console.log(`\n${n}개 통과`)

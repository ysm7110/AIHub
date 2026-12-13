// `/` 목록의 폴더 명령 시험 (앱 없이): node scripts/folder-commands.test.mjs
// Node 22.18+ / 23.6+ 는 .ts 파일을 바로 읽어요(타입만 지움). 두 파일 모두 실행 시 node 내장 모듈만 불러와요.
// 파일 읽기 시험은 임시 폴더에서 하고, 사용자 폴더(~)도 빈 임시 폴더로 줘요(이 PC 의 실제 스킬과 섞이지 않게).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_LIMITS, cleanDesc, cleanName, mergeCommands, parseHead, readLimits, toFound } from '../src/main/claudeCode/folderCommandsCore.ts'
import { isInside, projectDirs, scanFolderCommands } from '../src/main/claudeCode/folderCommands.ts'

const defaults = JSON.parse(readFileSync(new URL('../config/commands.default.json', import.meta.url), 'utf8'))
const L = { ...readLimits(defaults.limits), cacheMs: 0 } // 시험에서는 기억하지 않아요
const APP = defaults.commands.filter((c) => !c.engines || c.engines.includes('claude'))
const raw = (fallbackName, head = '', f = {}) => ({ kind: 'skill', source: 'folder', depth: 0, fallbackName, head, ...f })
const names = (list) => list.map((c) => c.name)
let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log(`ok - ${name}`)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'aihub-fc-')))
const put = (file, text = '') => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}
const skill = (base, dir, head) => put(join(base, '.claude', 'skills', dir, 'SKILL.md'), head)
const command = (base, file, head = '본문') => put(join(base, '.claude', 'commands', file), head)
const link = (target, path) => {
  mkdirSync(dirname(path), { recursive: true })
  try {
    symlinkSync(target, path, 'junction') // Windows: 관리자 권한 없이 되는 연결 폴더
    return true
  } catch {
    return false
  }
}

try {
  // ---------- 머리말 ----------
  await test('머리말: 이름·설명, 따옴표, 주석', () => {
    assert.deepEqual(parseHead('---\nname: work-open\ndescription: 작업 시작\n---\n본문'), { state: 'ok', userInvocable: true, name: 'work-open', description: '작업 시작' })
    assert.equal(parseHead('---\ndescription: "따옴표 \\"안\\" 글: 그대로"\n---').description, '따옴표 "안" 글: 그대로')
    assert.equal(parseHead("---\ndescription: 'it''s # 그대로'\n---").description, "it's # 그대로")
    assert.equal(parseHead('---\ndescription: 설명 # 주석\n---').description, '설명')
    assert.equal(parseHead('﻿---\r\nname: a\r\n---\r\n').name, 'a') // BOM + CRLF
  })

  await test('머리말: 따옴표 값 뒤의 주석', () => {
    const h = parseHead('---\nname: "deploy" # 배포\ndescription: \'한 줄 # 안쪽\'   # 바깥\nuser-invocable: "false" # 숨김\n---')
    assert.deepEqual(h, { state: 'ok', userInvocable: false, name: 'deploy', description: '한 줄 # 안쪽' })
    assert.equal(parseHead("---\nuser-invocable: 'false'\t# 숨김\n---").userInvocable, false)
    assert.equal(toFound(raw('x', '---\nuser-invocable: "false" # 숨김\n---')), null)
    assert.equal(toFound(raw('dir', '---\nname: "deploy" # 배포\n---')).name, 'deploy')
    assert.equal(parseHead('---\ndescription: "a\\"b" # c\n---').description, 'a"b')
  })

  await test('머리말: | 여러 줄은 첫 줄, > 는 빈 줄 전까지, 들여쓴 이어 쓰기', () => {
    const h = parseHead('---\nname: x\ndescription: |\n  첫 줄 요약.\n  사용 시점: 이럴 때.\nallowed-tools: Read\n---')
    assert.equal(h.description, '첫 줄 요약.')
    assert.equal(parseHead('---\ndescription: >-\n  접힌\n  한 문장\n\n  다음 문단\n---').description, '접힌 한 문장')
    assert.equal(parseHead('---\ndescription: 앞\n  뒤\nname: y\n---').description, '앞 뒤')
    // 다른 키 아래 들여쓴 name 은 이 파일의 이름이 아니에요
    assert.equal(parseHead('---\nmetadata:\n  name: 속\n---').name, undefined)
  })

  await test('머리말: 없음 / 안 끝남 / 깨진 글 / user-invocable', () => {
    assert.deepEqual(parseHead('# 그냥 글\n---\nname: x\n---'), { state: 'none' })
    assert.deepEqual(parseHead(''), { state: 'none' })
    assert.deepEqual(parseHead('---\nname: x\ndescription: 끝이 없음\n'), { state: 'broken' })
    assert.deepEqual(parseHead('---\n\u0000\u0001{{[[:::\n: :\n---'), { state: 'ok', userInvocable: true })
    assert.equal(parseHead('---\nuser-invocable: false\n---').userInvocable, false)
    assert.equal(parseHead('---\nuser-invocable: "False"\n---').userInvocable, false)
    assert.equal(parseHead('---\nuser-invocable: true\n---').userInvocable, true)
  })

  // ---------- 이름·설명 ----------
  await test('이름 규칙: 64자, 한글·_.:- 까지', () => {
    assert.equal(cleanName(' /work-open '), 'work-open')
    assert.equal(cleanName('팀:작업_1.0'), '팀:작업_1.0')
    assert.equal(cleanName('a'.repeat(64)), 'a'.repeat(64))
    for (const bad of ['', 'a'.repeat(65), 'a b', 'a/b', '../x', '<b>', 'a\nb', 5, null]) assert.equal(cleanName(bad), null)
  })

  await test('설명: 줄바꿈·제어 문자 제거, 200자, HTML 은 글자 그대로', () => {
    assert.equal(cleanDesc(' 첫 줄\r\n둘째\t줄\u0007‮끝 '), '첫 줄 둘째 줄 끝')
    assert.equal(cleanDesc('<b>굵게</b>'), '<b>굵게</b>')
    assert.equal(Array.from(cleanDesc('가'.repeat(500))).length, 200)
    assert.equal(Array.from(cleanDesc('😀'.repeat(300))).length, 200) // 글자 중간에서 자르지 않아요
    assert.equal(cleanDesc(undefined), '')
  })

  await test('항목 만들기: 머리말 없음=이름만, 안 끝남·user-invocable false·이름 어긋남=제외', () => {
    assert.deepEqual(toFound(raw('hello', '그냥 글')), { name: 'hello', description: '', kind: 'skill', source: 'folder', depth: 0 })
    assert.equal(toFound(raw('x', '---\nname: x\n')), null)
    assert.equal(toFound(raw('x', '---\nuser-invocable: false\n---')), null)
    assert.equal(toFound(raw('나쁜 이름', '')), null)
    // 스킬: 머리말 이름을 쓰고, 그 이름이 규칙에 어긋나면 폴더 이름
    assert.equal(toFound(raw('dir', '---\nname: real-name\n---')).name, 'real-name')
    assert.equal(toFound(raw('dir', '---\nname: 나쁜 이름!\n---')).name, 'dir')
    // 명령 파일: 언제나 파일 이름
    assert.equal(toFound(raw('file', '---\nname: other\ndescription: 설명\n---', { kind: 'command' })).name, 'file')
  })

  // ---------- 합치기·겹침 ----------
  await test('합치기: 순서는 앱 → folder → user, 모양은 /이름 {{input}}', () => {
    const out = mergeCommands(APP, [], [raw('zeta', '', { source: 'user' }), raw('work-open', '---\ndescription: 작업 시작\n---'), raw('alpha', '', { source: 'user' })], L)
    assert.deepEqual(names(out), [...names(APP), 'work-open', 'alpha', 'zeta'])
    assert.deepEqual(out.find((c) => c.name === 'work-open'), { name: 'work-open', description: '작업 시작', template: '/work-open {{input}}', engines: ['claude'], source: 'folder' })
    assert.equal(out.find((c) => c.name === 'alpha').source, 'user')
    assert.ok(APP.every((c) => out.find((o) => o.name === c.name).source === undefined))
    // 찾은 것이 없으면 앱 명령 그대로
    assert.deepEqual(mergeCommands(APP, [], [], L), APP)
  })

  await test('겹침: 앱 기본 명령은 폴더 것에 밀리고, commands.user.json 명령은 남아요', () => {
    const found = [raw('review', '---\ndescription: 폴더 리뷰\n---'), raw('Fix', '')]
    const a = mergeCommands(APP, [], found, L)
    assert.equal(a.filter((c) => c.name === 'review').length, 1)
    assert.equal(a.find((c) => c.name === 'review').source, 'folder')
    assert.deepEqual(a.filter((c) => c.name.toLowerCase() === 'fix').map((c) => c.name), ['Fix']) // 대소문자만 다른 것도 한 줄
    const b = mergeCommands(APP, ['review'], found, L)
    assert.equal(b.filter((c) => c.name === 'review').length, 1)
    assert.equal(b.find((c) => c.name === 'review').source, undefined)
    assert.equal(b.find((c) => c.name === 'review').description, '코드 리뷰')
    // 사용자 파일의 이름이 Claude 방 목록에 없으면(다른 엔진 전용) 폴더 것이 보여요
    assert.equal(mergeCommands(APP, ['only-codex'], [raw('only-codex')], L).find((c) => c.name === 'only-codex').source, 'folder')
  })

  await test('겹침: compare 는 빼고, 스킬 > 명령 파일, 사용자 폴더 > 프로젝트, 가까운 폴더 > 먼 폴더', () => {
    assert.deepEqual(mergeCommands([], [], [raw('compare'), raw('Compare', '', { source: 'user' })], L), [])
    const d = (text) => `---\ndescription: ${text}\n---`
    const one = (list) => {
      const out = mergeCommands([], [], list, L)
      assert.equal(out.length, 1)
      return out[0]
    }
    assert.equal(one([raw('a', d('명령'), { kind: 'command', source: 'user' }), raw('a', d('스킬'), { depth: 3 })]).description, '스킬')
    assert.deepEqual(
      (({ description, source }) => ({ description, source }))(one([raw('a', d('프로젝트')), raw('a', d('사용자'), { source: 'user' })])),
      { description: '사용자', source: 'user' }
    )
    assert.equal(one([raw('a', d('먼'), { depth: 2 }), raw('a', d('가까운'), { depth: 0 }), raw('a', d('중간'), { depth: 1 })]).description, '가까운')
    // 제외되는 파일(user-invocable: false)은 겹침에서도 자리를 차지하지 않아요
    assert.equal(one([raw('a', '---\nuser-invocable: false\n---', { source: 'user' }), raw('a', d('남는 것'), { kind: 'command' })]).description, '남는 것')
  })

  await test('상한: 결과 300개, 설정 값은 범위 안으로', () => {
    assert.deepEqual(readLimits(defaults.limits), DEFAULT_LIMITS)
    assert.deepEqual(readLimits(null), DEFAULT_LIMITS)
    assert.deepEqual(readLimits({ headBytes: 1, maxEntries: 1e9, maxResults: 'x', maxDesc: 9999 }), { ...DEFAULT_LIMITS, headBytes: 1024, maxEntries: 2000 })
    const many = Array.from({ length: 450 }, (_, i) => raw(`s${String(i).padStart(3, '0')}`))
    const out = mergeCommands(APP, [], many, L)
    assert.equal(out.length, APP.length + 300)
    assert.equal(out.at(-1).name, 's299')
    // 겹침 판정은 자르기 전에: 잘려 나간 폴더 명령(zz-, review)과 같은 이름의 앱 기본 명령이 되살아나지 않아요
    const cut = mergeCommands(APP, [], [...Array.from({ length: 300 }, (_, i) => raw(`a${String(i).padStart(3, '0')}`)), raw('review')], L)
    assert.equal(cut.length, APP.length - 1 + 300)
    assert.ok(!names(cut).includes('review'))
  })

  // ---------- 파일 읽기 (임시 폴더) ----------
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  const list = async (cwd, h = home, limits = L) => mergeCommands(APP, [], await scanFolderCommands(cwd, h, limits), limits)
  const folderNames = (out) => out.filter((c) => c.source === 'folder').map((c) => c.name)
  const userNames = (out) => out.filter((c) => c.source === 'user').map((c) => c.name)

  await test('경로 판정: path.relative 로 안/밖', () => {
    assert.equal(isInside(join(root, 'a'), join(root, 'a', 'b', 'c')), true)
    assert.equal(isInside(join(root, 'a'), join(root, 'a')), false)
    assert.equal(isInside(join(root, 'a'), join(root, 'ab', 'c')), false) // 앞 글자만 같은 이웃 폴더
    assert.equal(isInside(join(root, 'a'), join(root, 'a', '..b')), true)
    assert.equal(isInside(join(root, 'a'), root), false)
  })

  await test('기획서 예: 스킬·명령 파일을 읽고 앱의 review 는 한 줄만', async () => {
    const p = join(root, 'p1')
    skill(p, 'work-open', '---\nname: work-open\ndescription: |\n  작업을 시작해요.\n  사용 시점: 처음.\n---\n본문')
    skill(p, 'review', '---\ndescription: <b>굵게</b> 리뷰\n---')
    command(p, 'hello.md')
    command(p, 'sub/deep.md') // 하위 폴더 명령은 이번에 넣지 않아요
    command(p, 'note.txt')
    command(p, 'short.lnk')
    put(join(p, '.claude', 'skills', 'empty', 'README.md'), 'SKILL.md 가 없는 폴더')
    put(join(p, '.claude', 'skills', 'loose.md'), '폴더가 아닌 파일')
    const out = await list(p)
    assert.deepEqual(folderNames(out), ['hello', 'review', 'work-open'])
    assert.deepEqual(userNames(out), [])
    assert.equal(out.filter((c) => c.name === 'review').length, 1)
    assert.equal(out.find((c) => c.name === 'review').description, '<b>굵게</b> 리뷰')
    assert.equal(out.find((c) => c.name === 'work-open').description, '작업을 시작해요.')
    assert.equal(out.find((c) => c.name === 'hello').description, '')
    assert.deepEqual(names(out).slice(0, APP.length - 1), names(APP).filter((x) => x !== 'review'))
  })

  await test('.claude 가 없는 폴더·없는 폴더: 작업 폴더 항목은 없고 사용자 공통은 떠요', async () => {
    const h = join(root, 'home2')
    skill(h, 'mine', '---\ndescription: 공통\n---')
    command(h, 'everywhere.md')
    put(join(h, '.claude', 'skills', 'synced', 'x', 'SKILL.md'), '---\nname: deep\n---') // 바로 아래에 SKILL.md 가 없음
    put(join(h, '.claude', 'skills', '.trash', 'old', 'SKILL.md'), '')
    const empty = join(root, 'empty')
    mkdirSync(empty)
    for (const cwd of [empty, join(root, 'no-such-folder')]) {
      const out = await list(cwd, h)
      assert.deepEqual(folderNames(out), [])
      assert.deepEqual(userNames(out), ['everywhere', 'mine'])
      assert.deepEqual(names(out).slice(0, APP.length), names(APP)) // 앱 명령은 그대로(review 포함)
    }
    assert.deepEqual(await list(empty), APP) // 사용자 폴더도 비었으면 지금과 똑같은 목록
    // 방이 사용자 폴더에서 일하면 그 .claude 는 사용자 것으로 한 번만
    const atHome = await list(h, h)
    assert.deepEqual(folderNames(atHome), [])
    assert.deepEqual(userNames(atHome), ['everywhere', 'mine'])
  })

  await test('위쪽 폴더: .git 이 있는 폴더까지만, 없으면 작업 폴더만, 사용자 폴더에서 멈춤', async () => {
    const repo = join(root, 'outer', 'repo')
    const cwd = join(repo, 'pkg', 'app')
    mkdirSync(join(repo, '.git'), { recursive: true })
    skill(cwd, 'near', '---\ndescription: 가까운\n---')
    skill(join(repo, 'pkg'), 'near', '---\ndescription: 중간\n---')
    skill(join(repo, 'pkg'), 'mid', '')
    command(repo, 'top.md')
    skill(join(root, 'outer'), 'beyond-git', '')
    assert.deepEqual(await projectDirs(cwd, home, 8), [cwd, join(repo, 'pkg'), repo])
    const out = await list(cwd)
    assert.deepEqual(folderNames(out), ['mid', 'near', 'top'])
    assert.equal(out.find((c) => c.name === 'near').description, '가까운')
    // 단계 상한보다 .git 이 멀면 작업 폴더만
    assert.deepEqual(await projectDirs(cwd, home, 1), [cwd])
    // .git 이 없는 곳
    const lone = join(root, 'nogit', 'a', 'b')
    skill(lone, 'here', '')
    skill(join(root, 'nogit', 'a'), 'above', '')
    assert.deepEqual(await projectDirs(lone, home, 8), [lone])
    assert.deepEqual(folderNames(await list(lone)), ['here'])
    // 사용자 폴더에 .git 이 있어도 거기까지 올라가지 않아요
    const h = join(root, 'home3')
    mkdirSync(join(h, '.git'), { recursive: true })
    const under = join(h, 'work', 'x')
    skill(under, 'in-home', '')
    assert.deepEqual(await projectDirs(under, h, 8), [under])
  })

  await test('안전: 연결된 .claude 는 통째로, 밖을 가리키는 항목은 하나씩 건너뛰어요', async () => {
    const outside = join(root, 'outside')
    skill(outside, 'secret', '---\ndescription: 밖\n---')
    put(join(outside, 'cmds', 'leak.md'), '')
    // 1) .claude 자체가 연결 폴더
    const p1 = join(root, 'linked-root')
    const ok = link(join(outside, '.claude'), join(p1, '.claude'))
    if (ok) assert.deepEqual(folderNames(await list(p1)), [])
    // 2) 안쪽 항목이 밖을 가리킴 / 안을 가리킴
    const p2 = join(root, 'linked-inside')
    skill(p2, 'real', '')
    const okOut = link(join(outside, '.claude', 'skills', 'secret'), join(p2, '.claude', 'skills', 'secret'))
    const okIn = link(join(p2, '.claude', 'skills', 'real'), join(p2, '.claude', 'skills', 'alias'))
    const okCmd = link(join(outside, 'cmds'), join(p2, '.claude', 'commands'))
    const got = folderNames(await list(p2))
    assert.ok(got.includes('real'))
    if (okOut) assert.ok(!got.includes('secret'))
    if (okIn) assert.ok(!got.includes('alias')) // 안을 가리켜도 연결은 따라가지 않아요(realpath 전에 막음)
    if (okCmd) assert.ok(!got.includes('leak'))
    // 3) SKILL.md · 명령 파일 자체가 연결 / skills 폴더가 연결
    const p3 = join(root, 'linked-files')
    skill(p3, 'plain', '')
    command(p3, 'plain-cmd.md')
    let okFile = true
    try {
      mkdirSync(join(p3, '.claude', 'skills', 'ln'), { recursive: true })
      symlinkSync(join(p3, '.claude', 'skills', 'plain', 'SKILL.md'), join(p3, '.claude', 'skills', 'ln', 'SKILL.md'), 'file')
      symlinkSync(join(p3, '.claude', 'commands', 'plain-cmd.md'), join(p3, '.claude', 'commands', 'ln-cmd.md'), 'file')
    } catch {
      okFile = false // Windows: 파일 연결은 개발자 모드·관리자 권한이 있어야 만들 수 있어요
    }
    const got3 = folderNames(await list(p3))
    assert.deepEqual(got3, ['plain', 'plain-cmd'])
    const p4 = join(root, 'linked-skills-dir')
    mkdirSync(join(p4, '.claude', 'real-skills', 'moved'), { recursive: true })
    put(join(p4, '.claude', 'real-skills', 'moved', 'SKILL.md'), '')
    const okDir = link(join(p4, '.claude', 'real-skills'), join(p4, '.claude', 'skills'))
    if (okDir) assert.deepEqual(folderNames(await list(p4)), [])
    if (!(ok && okOut && okIn && okCmd && okFile && okDir)) console.log('  (연결 폴더를 만들 수 없는 환경이라 일부는 건너뜀)')
  })

  await test('머리말 16KB: 그 안에서 안 끝나면 제외, 한 파일이 이상해도 나머지는 살아요', async () => {
    const p = join(root, 'big')
    skill(p, 'long-head', `---\ndescription: ${'가'.repeat(9000)}\nuser-invocable: false\n---\n`) // 27KB 머리말
    skill(p, 'long-body', `---\ndescription: 짧은 머리말\n---\n${'x'.repeat(100_000)}`)
    skill(p, 'no-head', 'x'.repeat(100_000))
    put(join(p, '.claude', 'skills', 'binary', 'SKILL.md'), Buffer.from([0xff, 0xfe, 0x00, 0x2d, 0x2d, 0x2d, 0x0a, 0x00]))
    mkdirSync(join(p, '.claude', 'skills', 'dir-as-file', 'SKILL.md'), { recursive: true }) // 파일이 아닌 SKILL.md
    assert.deepEqual(folderNames(await list(p)), ['binary', 'long-body', 'no-head'])
  })

  await test('머리말이 상한에서 잘린 파일: 잘린 마지막 줄은 끝 표시로 보지 않아요', async () => {
    const p = join(root, 'cut')
    const pre = '---\ndescription: '
    const fill = (len) => `${pre}${'a'.repeat(len - pre.length - 1)}\n`
    // 16384 바이트째에서 "---extra" 가 "---" 로 잘림 → 머리말이 안 끝난 것(뒤에 user-invocable: false 가 있음)
    skill(p, 'cut-marker', `${fill(L.headBytes - 3)}---extra: 1\nuser-invocable: false\n---\n본문`)
    // 꼭 16384 바이트이고 "---" 로 끝나는 파일은 잘린 게 아니에요
    skill(p, 'exact', `${fill(L.headBytes - 3)}---`)
    // 상한 바로 앞에서 머리말이 끝나고 본문이 긴 파일
    skill(p, 'ends-before', `${fill(L.headBytes - 4)}---\n${'본문 '.repeat(5000)}`)
    assert.deepEqual(folderNames(await list(p)), ['ends-before', 'exact'])
    const raws = await scanFolderCommands(p, home, L)
    assert.ok(raws.every((r) => Buffer.byteLength(r.head) <= L.headBytes))
    assert.ok(raws.find((r) => r.fallbackName === 'cut-marker').head.endsWith('\n')) // 온전한 줄까지만
  })

  await test('훑는 순서: 스킬 먼저(사용자 → 가까운 → 먼), 그 다음 명령 파일. 예산이 모자라도 사용자 스킬은 남아요', async () => {
    const h = join(root, 'home-order')
    skill(h, 'u-skill', '')
    command(h, 'u-cmd.md')
    const repo = join(root, 'order')
    const cwd = join(repo, 'sub')
    mkdirSync(join(repo, '.git'), { recursive: true })
    skill(cwd, 'near-skill', '')
    skill(repo, 'far-skill', '')
    for (let i = 0; i < 20; i++) command(cwd, `c${String(i).padStart(2, '0')}.md`)
    command(repo, 'far-cmd.md')
    const order = (await scanFolderCommands(cwd, h, L)).map((r) => `${r.kind}:${r.source}:${r.depth}`)
    assert.deepEqual([...new Set(order)], ['skill:user:0', 'skill:folder:0', 'skill:folder:1', 'command:user:0', 'command:folder:0', 'command:folder:1'])
    // 예산 4: 스킬 3개 + 사용자 명령 1개까지. 프로젝트 명령 20개가 사용자 스킬을 밀어내지 않아요
    const tight = await list(cwd, h, { ...L, maxEntries: 4 })
    assert.deepEqual(userNames(tight), ['u-cmd', 'u-skill'])
    assert.deepEqual(folderNames(tight), ['far-skill', 'near-skill'])
  })

  await test('상한: 한 번에 살펴보는 항목 수, 2초 기억', async () => {
    const p = join(root, 'many')
    for (let i = 0; i < 12; i++) skill(p, `s${String(i).padStart(2, '0')}`, '')
    command(p, 'late.md')
    // 폴더를 전부 읽지 않고 남은 예산만큼만 봐요(어느 5개인지는 파일 시스템 순서라 정하지 않음). 결과는 이름순
    const five = folderNames(await list(p, home, { ...L, maxEntries: 5 }))
    assert.equal(five.length, 5)
    assert.ok(five.every((x) => /^s\d\d$/.test(x)))
    assert.deepEqual(five, [...five].sort())
    assert.deepEqual(await scanFolderCommands(p, home, { ...L, maxEntries: 1 }).then((r) => r.length), 1)
    assert.equal(folderNames(await list(p)).length, 13)
    // 기억: 같은 폴더를 바로 다시 물으면 파일을 다시 읽지 않아요
    const mem = { ...L, cacheMs: 60_000 }
    const first = scanFolderCommands(p, home, mem)
    await first
    skill(p, 'added-later', '')
    assert.equal(scanFolderCommands(p, home, mem), first)
    assert.ok(!folderNames(await list(p, home, mem)).includes('added-later'))
    assert.ok(folderNames(await list(p)).includes('added-later')) // 기억을 끄면 바로 보여요
  })

  await test('이 저장소: 스킬들이 나오고 앱 명령이 앞에 있어요', async () => {
    const repo = fileURLToPath(new URL('..', import.meta.url))
    const out = await list(repo)
    const f = folderNames(out)
    for (const s of ['ui-principles', 'git-sync', 'app-live-check', 'codex-consult']) assert.ok(f.includes(s), s)
    assert.ok(out.find((c) => c.name === 'ui-principles').description.length > 0)
    assert.ok(out.every((c) => !/[\r\n]/.test(c.description) && Array.from(c.description).length <= 200))
    assert.equal(names(out)[0], names(APP)[0])
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${n} tests passed`)

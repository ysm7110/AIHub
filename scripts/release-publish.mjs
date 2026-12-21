// 팀원용 릴리스 자동 올리기
//   npm.cmd run release:publish                         → 미리보기만(검사 + 릴리스 설명 + 확인값). 아무것도 올리지 않는다.
//   npm.cmd run release:publish -- --confirm=<확인값>    → 실제로 올린다. 사용자가 미리보기를 보고 "올려"라고 한 뒤에만 쓴다.
//     확인값은 저장소·태그·파일 지문·설명으로 만든다. 미리보기 뒤에 무엇이든 바뀌면 값이 달라져 멈춘다.
// 순서: gh 로그인 확인 → 설치 파일을 임시 폴더에 복사 → release:check 통과(검사한 파일 = 복사본인지 지문 대조)
//      → 바뀐 점 검사 → 같은 태그 없음·버전이 더 높음 → 초안(draft)으로 올림 → 초안의 설명·파일 1개·크기·지문 대조
//      → 공개 직전 다시 최신 버전 확인 → 공개 + 최신 지정 → 팀원 앱처럼 로그인 없이 다시 확인.
// 바뀐 점: release\team\changes-<버전>.txt ("- " 로 시작하는 줄 1~5개). 앱의 [앱 업데이트] 창에 그대로 보인다.
// 로그인 정보는 gh 가 Windows 자격 증명에 보관한다. 이 스크립트는 토큰을 읽거나 찍지 않는다.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, createReadStream, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildNeedles, isAppVersion, scanText } from './releaseCheckCore.mjs'
import { buildNotes, checkChanges, checkUsage, cmpVer, confirmCode, highestPublished, releaseMatches, tagOf } from './releasePublishCore.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const teamDir = join(root, 'release', 'team')
const lockFile = join(teamDir, '.publish.lock')
const confirmArg = process.argv.find((a) => a.startsWith('--confirm='))?.slice('--confirm='.length) ?? null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Stop extends Error {}
const stop = (msg) => {
  throw new Stop(msg)
}
const firstLine = (s) => String(s ?? '').split('\n')[0].slice(0, 200)

// ---- gh: 설치 경로를 먼저 찾는다(작업 폴더의 다른 gh 가 잡히지 않게) ----
function findGh() {
  const c = [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe'), join(process.env.LOCALAPPDATA ?? '', 'Programs', 'GitHub CLI', 'gh.exe')]
  for (const p of c) if (p && existsSync(p)) return p
  return null // 이름만으로 찾지 않는다(작업 폴더의 다른 gh.exe 가 잡힐 수 있다)
}
// 배포 저장소는 이것 하나뿐이다(이름을 바꾸거나 지우지 않는다). release-repo.json 과 다르면 멈춘다.
const EXPECTED_REPO = 'ysm7110/AIHub-releases'
// gh 가 다른 서버·저장소를 보거나 디버그 내용을 찍지 않게 한다
const ghEnv = { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' }
for (const k of ['GH_HOST', 'GH_REPO', 'GH_DEBUG', 'DEBUG', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete ghEnv[k]
let GH = null
/** gh 실행. 인자는 배열로 넘긴다(셸을 거치지 않는다). */
function gh(args) {
  // api 는 늘 github.com 으로(작업 폴더의 git 설정이 다른 서버를 가리켜도)
  if (args[0] === 'api') args = ['api', '--hostname', 'github.com', ...args.slice(1)]
  const r = spawnSync(GH, args, { cwd: root, encoding: 'utf8', windowsHide: true, env: ghEnv, maxBuffer: 64 * 1024 * 1024 })
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || String(r.error ?? '') }
}
function ghJson(path) {
  const r = gh(['api', '-H', 'Accept: application/vnd.github+json', path])
  if (!r.ok) return { ok: false, err: r.err, notFound: /HTTP 404/.test(r.err) }
  try {
    return { ok: true, data: JSON.parse(r.out) }
  } catch {
    return { ok: false, err: 'GitHub 응답을 읽지 못했어요' }
  }
}
/** 여러 쪽에 걸친 목록을 모두 받는다(--slurp 는 쪽마다 배열을 바깥 배열로 감싼다). */
function ghList(path) {
  const r = gh(['api', '--paginate', '--slurp', '-H', 'Accept: application/vnd.github+json', path])
  if (!r.ok) return { ok: false, err: r.err }
  try {
    return { ok: true, data: JSON.parse(r.out).flat() }
  } catch {
    return { ok: false, err: 'GitHub 응답을 읽지 못했어요' }
  }
}

const sha256File = (file) =>
  new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej)
  })
const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

async function main(tmp) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const repo = JSON.parse(readFileSync(join(root, 'scripts', 'release-repo.json'), 'utf8')).repo
  const version = pkg.version
  const tag = tagOf(version)
  const exeName = `AI-Hub-Setup-${version}.exe`
  const exe = join(teamDir, exeName)
  const changesFile = join(teamDir, `changes-${version}.txt`)
  const usageFile = join(teamDir, `usage-${version}.txt`)
  console.log(`AI Hub 릴리스 올리기 · ${tag} → ${repo} · ${confirmArg ? '실제로 올려요' : '미리보기만(올리지 않아요)'}\n`)
  if (!isAppVersion(version)) stop(`package.json 버전 모양이 아니에요: ${version}`)
  if (repo !== EXPECTED_REPO) stop(`scripts/release-repo.json 의 배포 저장소(${repo})가 ${EXPECTED_REPO} 가 아니에요.`)
  if (!existsSync(exe)) stop(`${exe} 가 없어요. npm.cmd run dist:team 을 먼저 실행해 주세요.`)

  // ---- 1) gh 와 로그인 ----
  console.log('1. GitHub 로그인')
  GH = findGh()
  if (!GH) stop('GitHub 명령 도구(gh)를 찾지 못했어요. winget install --id GitHub.cli 로 설치해 주세요.')
  const me = gh(['api', 'user', '--jq', '.login'])
  if (!me.ok || !me.out) stop('GitHub 에 로그인되어 있지 않아요. 터미널에서 gh auth login 을 한 번 해 주세요.')
  const owner = repo.split('/')[0]
  if (me.out.toLowerCase() !== owner.toLowerCase()) stop(`로그인한 계정(${me.out})이 배포 저장소 주인(${owner})과 달라요.`)
  console.log(`  통과  ${me.out} 로 로그인되어 있어요`)

  // ---- 2) 설치 파일 복사 + 배포 검사 ----
  // 검사한 파일 = 올리는 파일: 임시 폴더의 복사본을 검사기에 직접 넘기고, 그 복사본을 올린다.
  const upload = join(tmp, exeName)
  copyFileSync(exe, upload)
  const size = statSync(upload).size
  const sha = await sha256File(upload)
  console.log('\n2. 배포 검사(release:check, 올릴 복사본으로)\n')
  const chk = spawnSync(process.execPath, [join(root, 'scripts', 'release-check.mjs'), `--exe=${upload}`], { cwd: root, stdio: 'inherit', windowsHide: true })
  if (chk.status !== 0) stop('배포 검사를 통과하지 못했어요. 위 실패 항목을 고친 뒤 다시 해 주세요.')
  if ((await sha256File(upload)) !== sha || statSync(upload).size !== size) stop('검사하는 동안 올릴 파일이 바뀌었어요. 다시 해 주세요.')

  // ---- 3) 바뀐 점 ----
  console.log('\n3. 바뀐 점')
  if (!existsSync(changesFile)) stop(`${changesFile} 이 없어요. "- " 로 시작하는 줄 1~5개로 바뀐 점을 적어 주세요.`)
  const { lines: changes, problems: changeProblems } = checkChanges(readFileSync(changesFile, 'utf8'))
  if (changeProblems.length) {
    changeProblems.forEach((p) => console.log(`  실패  ${p}`))
    stop('바뀐 점 파일을 고쳐 주세요.')
  }
  console.log(`  통과  ${changes.length}줄`)
  // 사용법(선택): release\team\usage-<버전>.txt, 같은 규칙으로 6줄까지
  let usage = []
  if (existsSync(usageFile)) {
    const { lines, problems } = checkUsage(readFileSync(usageFile, 'utf8'))
    if (problems.length) {
      problems.forEach((p) => console.log(`  실패  ${p}`))
      stop('사용법 파일을 고쳐 주세요.')
    }
    usage = lines
    console.log(`  통과  사용법 ${usage.length}줄`)
  } else console.log(`  (사용법 파일 없음: ${usageFile} 이 있으면 "## 사용법" 칸으로 붙여요)`)

  // ---- 4) 저장소 상태 ----
  console.log('\n4. 배포 저장소 상태')
  const list = ghList(`repos/${repo}/releases?per_page=100`)
  if (!list.ok) stop(`릴리스 목록을 읽지 못했어요: ${firstLine(list.err)}`)
  const same = list.data.filter((r) => r.tag_name === tag)
  if (same.length)
    stop(
      same.some((r) => r.draft)
        ? `${tag} 초안이 이미 있어요(지난번에 중간에 멈춘 것일 수 있어요). GitHub 의 ${repo} 릴리스 화면에서 그 초안을 지운 뒤 다시 해 주세요. 초안은 팀원 앱에 보이지 않아요.`
        : `${tag} 은 이미 공개되어 있어요. 같은 번호로 다시 올리지 않아요. 버전을 올려서 다시 만들어 주세요.`
    )
  const tagRef = ghJson(`repos/${repo}/git/ref/tags/${tag}`)
  if (tagRef.ok) stop(`${tag} 태그가 이미 있어요(릴리스 없이 남은 태그). GitHub 에서 확인한 뒤 다시 해 주세요.`)
  if (!tagRef.notFound) stop(`태그 확인을 하지 못했어요: ${firstLine(tagRef.err)}`)
  const prev = highestPublished(list.data)
  if (prev && cmpVer(version, prev) <= 0) stop(`지금 공개된 최신(${prev})보다 높은 버전이어야 해요(지금 ${tag}).`)
  console.log(`  통과  ${tag} 은 아직 없어요 · 지금 공개된 최신 ${prev ?? '없음'}`)

  // ---- 5) 릴리스 설명 ----
  let notes
  try {
    notes = buildNotes(readFileSync(join(root, 'docs', 'release-notes-template.md'), 'utf8'), {
      changes,
      usage,
      sha256: sha,
      version,
      prevVersion: prev ? prev.replace(/^v/, '') : null
    })
  } catch (e) {
    stop(e.message)
  }
  // 설명에 개인 정보·토큰이 섞이지 않았는지(값은 찍지 않고 종류만)
  const names = [...new Set([userInfo().username, process.env.USERNAME].filter(Boolean))]
  const emails = [...new Set([git(['config', 'user.email']), git(['log', '-1', '--format=%ae'])].filter(Boolean))]
  const needles = names.flatMap((userName) => buildNeedles({ userName, repoDirs: [], emails: [] })).concat(buildNeedles({ userName: '', repoDirs: [root], emails }))
  const leak = scanText(notes, needles)
  if (leak.personal.length || leak.secrets.length) stop(`설명에 개인 정보나 토큰 모양이 있어요(${[...leak.personal, ...leak.secrets.map((h) => h.kind)].join(', ')}). 바뀐 점 파일을 고쳐 주세요.`)
  const code = confirmCode({ repo, tag, sha256: sha, notes })
  console.log('\n5. 릴리스 설명 (GitHub 에 이대로 올라가요)\n')
  console.log(notes.replace(/^/gm, '  | '))
  console.log(`  파일: ${exeName} · ${size.toLocaleString()} 바이트 · SHA256 ${sha}`)
  console.log(`  확인값: ${code}`)

  if (!confirmArg) {
    console.log(`\n미리보기만 했어요. 사용자 확인을 받은 뒤 npm.cmd run release:publish -- --confirm=${code} 로 올려요.`)
    return
  }
  if (confirmArg !== code) stop('미리보기 뒤에 설치 파일·설명·버전·저장소 중 무엇인가 바뀌었어요(확인값이 달라요). 미리보기를 다시 보고 확인받아 주세요.')

  // ---- 6) 초안으로 올리기 ----
  const want = { tag, notes, name: exeName, size, sha256: sha }
  const notesFile = join(tmp, 'notes.md')
  writeFileSync(notesFile, notes, 'utf8')
  console.log('\n6. 초안(draft)으로 올리는 중… (130MB 쯤이라 몇 분 걸릴 수 있어요)')
  const cr = gh(['release', 'create', tag, upload, '--repo', `github.com/${repo}`, '--draft', '--title', tag, '--notes-file', notesFile])
  if (!cr.ok) stop(`초안을 만들지 못했어요: ${firstLine(cr.err)}\n  GitHub 의 ${repo} 릴리스 화면에 반쯤 만든 초안이 있으면 지워 주세요(초안은 팀원 앱에 보이지 않아요).`)

  // ---- 7) 초안 대조 ----
  console.log('\n7. 올라간 초안 대조')
  // 초안은 자동으로 지우지 않는다(맞지 않으면 공개하지 않고 멈출 뿐. 초안은 팀원 앱에 보이지 않는다).
  // 파일 정보·지문이 늦게 반영될 수 있어 "번호로 다시 읽어 대조"까지 몇 번 되풀이한다.
  const LEFT = `공개하지 않고 멈췄어요. 초안은 팀원 앱에 보이지 않아요. GitHub 의 ${repo} 릴리스 화면에서 ${tag} 초안을 확인해 지운 뒤 다시 해 주세요.`
  let draftId = null
  let why = ''
  for (let i = 0; i < 8; i++) {
    if (i) await sleep(4000)
    if (draftId === null) {
      const l = ghList(`repos/${repo}/releases?per_page=100`)
      if (!l.ok) {
        why = firstLine(l.err)
        continue
      }
      const ds = l.data.filter((r) => r.tag_name === tag)
      if (ds.length > 1) stop(`${tag} 릴리스가 ${ds.length}개 생겼어요. ${LEFT}`)
      if (ds.length === 1 && ds[0].draft === true) draftId = ds[0].id
      else {
        why = '방금 만든 초안이 아직 안 보여요'
        continue
      }
    }
    const one = ghJson(`repos/${repo}/releases/${draftId}`)
    if (!one.ok) {
      why = firstLine(one.err)
      continue
    }
    const mism = releaseMatches(one.data, want, { draft: true })
    if (!mism.length) {
      why = ''
      break
    }
    why = mism.join(' / ')
  }
  if (draftId === null || why) stop(`초안이 올린 것과 같은지 확인하지 못했어요(${why}). ${LEFT}`)
  console.log('  통과  태그·설명·파일 1개·크기·지문이 같아요')

  // ---- 8) 공개 + 최신 지정 ----
  console.log('\n8. 공개하고 최신으로 지정')
  // 공개 직전에 다시: 더 높은 버전이 먼저 나가지 않았는지, 같은 태그는 이 초안 하나뿐인지, 초안 내용이 그대로인지
  const now = ghList(`repos/${repo}/releases?per_page=100`)
  if (!now.ok) stop(`공개 직전 확인을 하지 못했어요: ${firstLine(now.err)}. ${LEFT}`)
  const top = highestPublished(now.data)
  if (top && cmpVer(version, top) <= 0) stop(`그사이 ${top} 이 먼저 공개됐어요. ${LEFT}`)
  const sameNow = now.data.filter((r) => r.tag_name === tag)
  if (sameNow.length !== 1 || sameNow[0].id !== draftId) stop(`${tag} 릴리스가 이 초안 하나가 아니에요. ${LEFT}`)
  const final = ghJson(`repos/${repo}/releases/${draftId}`)
  const finalMism = final.ok ? releaseMatches(final.data, want, { draft: true }) : [firstLine(final.err)]
  if (finalMism.length) stop(`공개 직전 초안이 달라졌어요(${finalMism.join(' / ')}). ${LEFT}`)
  const draft = { id: draftId }
  const pub = gh(['api', '-X', 'PATCH', `repos/${repo}/releases/${draft.id}`, '-F', 'draft=false', '-F', 'prerelease=false', '-f', `tag_name=${tag}`, '-f', 'make_latest=true'])
  if (!pub.ok) {
    // 응답만 끊겼을 수 있다: 번호로 다시 본다
    const st = ghJson(`repos/${repo}/releases/${draft.id}`)
    if (!st.ok) stop(`공개 요청이 실패했는데 지금 상태도 확인하지 못했어요(${firstLine(pub.err)}). GitHub 화면에서 공개됐는지 확인해 주세요.`)
    if (st.data.draft) stop(`공개하지 못했어요(${firstLine(pub.err)}). 초안은 그대로 남아 있어요.`)
    console.log('  (공개 요청의 응답은 실패했지만 다시 보니 공개되어 있어요)')
  } else console.log('  통과  공개했어요')

  // ---- 9) 팀원 앱처럼 로그인 없이 확인 ----
  console.log('\n9. 팀원 앱처럼 로그인 없이 다시 확인')
  const url = `https://api.github.com/repos/${repo}/releases/latest`
  let last = ''
  for (let i = 0; i < 6; i++) {
    if (i) await sleep(10000)
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AIHub-release-publish' },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      })
      if (!res.ok) {
        last = `HTTP ${res.status}`
        continue
      }
      if (res.url !== url) {
        last = '다른 주소로 응답했어요'
        continue
      }
      // 앱과 같이 읽는 도중 200,000바이트를 넘으면 거절한다
      const reader = res.body.getReader()
      const chunks = []
      let bytes = 0
      let tooBig = false
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.length
        if (bytes > 200000) {
          tooBig = true
          await reader.cancel()
          break
        }
        chunks.push(value)
      }
      if (tooBig) {
        last = '응답이 너무 커요(앱은 200,000바이트까지 읽어요)'
        continue
      }
      const text = Buffer.concat(chunks).toString('utf8')
      const p = releaseMatches(JSON.parse(text), want, { draft: false })
      if (p.length) {
        last = p.join(' / ')
        continue
      }
      if (!ghJson(`repos/${repo}/git/ref/tags/${tag}`).ok) {
        last = '태그가 아직 안 보여요'
        continue
      }
      console.log(`  통과  최신 = ${tag} · 설명·파일 지문 같음 · 태그 있음`)
      console.log(`\n올렸어요: https://github.com/${repo}/releases/tag/${tag}`)
      console.log('팀원 앱은 켤 때와 6시간마다 확인해서 "새 버전"을 띄워요.')
      return
    } catch (e) {
      last = firstLine(e.message ?? e)
    }
  }
  stop(`공개는 했지만 로그인 없이 확인하지 못했어요(${last}). 잠시 뒤 https://github.com/${repo}/releases 에서 확인해 주세요.`)
}

// ---- 한 번에 하나만 돌게(같은 PC) + 끝나면 임시 폴더·잠금 정리 ----
let lockFd = null
const tmp = mkdtempSync(join(tmpdir(), 'aihub-release-publish-'))
try {
  if (!existsSync(teamDir)) stop(`${teamDir} 가 없어요. npm.cmd run dist:team 을 먼저 실행해 주세요.`)
  try {
    lockFd = openSync(lockFile, 'wx')
  } catch {
    stop(`다른 올리기가 돌고 있어요(${basename(lockFile)}). 돌고 있는 것이 없으면 그 파일을 지운 뒤 다시 해 주세요: ${lockFile}`)
  }
  await main(tmp)
} catch (e) {
  console.log(`\n멈춤: ${e instanceof Stop ? e.message : `예상하지 못한 오류 — ${firstLine(e?.message ?? e)}`}`)
  process.exitCode = 1
} finally {
  if (lockFd !== null) {
    try {
      closeSync(lockFd)
      rmSync(lockFile, { force: true })
    } catch {
      /* 잠금 파일 */
    }
  }
  try {
    rmSync(tmp, { recursive: true, force: true })
  } catch {
    /* 임시 폴더 */
  }
}

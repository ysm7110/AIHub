// 배포 검사: npm.cmd run release:check
// release\team 의 팀원용 설치 파일을 올리기 전에 확인한다. 문제가 있으면 종료 코드 1. 올리기 자체는 하지 않는다(사람이 한다).
// "올릴 exe" 자체를 검사한다: exe 안의 앱 내용(app-64.7z)을 새 임시 폴더에 풀어서 그것을 본다(풀기만 한다. 설치 파일은 실행하지 않는다).
//  1) 설치 파일 이름·버전이 package.json 과 같은가(버전은 숫자.숫자.숫자)
//  2) 빌드 정보: 설치 파일 방식 / 기본 저장소 / 시험용 아님 / 저장 안 한 변경 없음 / 지금 HEAD, 그리고 지금 작업 폴더도 깨끗한가
//  3) 개인 정보(사용자 이름이 든 경로, 저장소 폴더 경로, git 이메일)와 진짜 토큰이 남았는가(UTF-8 · UTF-16LE)
//  4) 올릴 파일과 SHA256
// 개인 값은 이 파일에 적지 않고 실행할 때 알아낸다. 찾은 값은 화면에 찍지 않는다(어느 파일에 어떤 종류가 있는지만).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { asarFiles, buildNeedles, checkBuildInfo, isAppVersion, isPhonePage, readAsarFile, scanBytes, scanChunked } from './releaseCheckCore.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const teamDir = join(root, 'release', 'team')
const problems = []
const warns = []
const ok = (m) => console.log(`  통과  ${m}`)
const bad = (m) => {
  problems.push(m)
  console.log(`  실패  ${m}`)
}
const warn = (m) => {
  warns.push(m)
  console.log(`  주의  ${m}`)
}
/** git 이 실패하면 null (빈 글자와 구분한다). */
const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const defaultRepo = JSON.parse(readFileSync(join(root, 'scripts', 'release-repo.json'), 'utf8')).repo
console.log(`AI Hub 배포 검사 · package.json 버전 ${pkg.version} · 기본 배포 저장소 ${defaultRepo}\n`)

// ---- 1) 설치 파일 ----
console.log('1. 설치 파일')
if (!isAppVersion(pkg.version)) bad(`package.json 버전이 숫자.숫자.숫자 모양이 아니에요: ${pkg.version}`)
const exeName = `AI-Hub-Setup-${pkg.version}.exe`
// release:publish 는 올릴 복사본을 --exe= 로 넘긴다(검사한 파일 = 올리는 파일)
const exeArg = process.argv.find((a) => a.startsWith('--exe='))?.slice('--exe='.length)
const exe = exeArg ? resolve(exeArg) : join(teamDir, exeName)
if (exeArg && basename(exe) !== exeName) bad(`검사할 파일 이름이 ${exeName} 이 아니에요`)
if (!existsSync(exe)) bad(`${exe} 가 없어요. npm.cmd run dist:team 을 먼저 실행해 주세요.`)
else ok(`${exeName} (${(statSync(exe).size / 1048576).toFixed(1)} MB)`)
if (existsSync(teamDir)) {
  for (const f of readdirSync(teamDir)) {
    if (/^AI-Hub-Setup-.*\.exe$/.test(f) && f !== exeName) warn(`다른 버전의 설치 파일이 같은 폴더에 있어요: ${f} (올리지 마세요)`)
  }
}

// ---- 설치 파일 풀기 (임시 폴더) ----
/** 이미 node_modules 에 있는 7-Zip 만 쓴다(부품을 더하지 않는다). */
function find7z() {
  const home = process.env.LOCALAPPDATA
  const c = [
    join(root, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'),
    join(root, 'node_modules', 'electron-winstaller', 'vendor', '7z-x64.exe'),
    home ? join(home, 'electron-builder', 'Cache', '7zip@1.0.0') : ''
  ]
  for (const p of c) {
    if (p && existsSync(p) && statSync(p).isFile()) return p
  }
  // electron-builder 가 받아 둔 7za (폴더 이름에 무작위 글자가 들어 있다)
  const base = c[2]
  if (base && existsSync(base)) {
    for (const d of readdirSync(base)) {
      const q = join(base, d, 'bin', '7za.exe')
      if (existsSync(q)) return q
    }
  }
  return null
}
const SEVENZ = find7z()
function extract(archive, outDir) {
  mkdirSync(outDir, { recursive: true })
  // 인자는 배열로 넘긴다(셸을 거치지 않는다). 풀기만 하고 아무것도 실행하지 않는다.
  execFileSync(SEVENZ, ['x', '-y', '-bd', `-o${outDir}`, archive], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
}
const SIG = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])

const tmp = mkdtempSync(join(tmpdir(), 'aihub-release-check-'))
let appDir = null // 설치될 앱 내용
let stubDir = null // 설치 프로그램 껍데기
try {
  if (existsSync(exe)) {
    console.log('\n   설치 파일 풀기(임시 폴더, 끝나면 지워요)')
    if (!SEVENZ) bad('7-Zip 을 node_modules 에서 찾지 못해 설치 파일을 풀 수 없어요.')
    else {
      stubDir = join(tmp, 'exe')
      let appArchive = null
      try {
        extract(exe, stubDir)
        const p = join(stubDir, '$PLUGINSDIR', 'app-64.7z')
        if (existsSync(p)) appArchive = p
      } catch (e) {
        console.log(`   (7-Zip 이 NSIS 를 바로 열지 못했어요: ${String(e.message).split('\n')[0]} → 7z 시작 표시로 잘라 내기)`)
      }
      if (!appArchive) {
        // 대체 방법: exe 안의 7z 시작 표시를 찾아 그 뒤를 잘라 낸다
        const whole = readFileSync(exe)
        let at = -1
        let n = 0
        while ((at = whole.indexOf(SIG, at + 1)) >= 0 && n < 20) {
          n++
          const cut = join(tmp, `cut-${n}.7z`)
          writeFileSync(cut, whole.subarray(at))
          try {
            extract(cut, join(tmp, `cut-${n}`))
            if (existsSync(join(tmp, `cut-${n}`, 'resources', 'app.asar'))) {
              appDir = join(tmp, `cut-${n}`)
              break
            }
          } catch {
            /* 다음 표시를 시도 */
          }
        }
      } else {
        try {
          extract(appArchive, join(tmp, 'app'))
          appDir = join(tmp, 'app')
        } catch (e) {
          bad(`app-64.7z 를 풀지 못했어요: ${String(e.message).split('\n')[0]}`)
        }
      }
      if (!appDir || !existsSync(join(appDir, 'resources', 'app.asar'))) {
        appDir = null
        bad('설치 파일 안에서 앱 내용(resources\\app.asar)을 찾지 못했어요. 검사할 수 없으니 실패로 처리해요.')
      } else ok('설치 파일 안의 앱 내용을 풀었어요(resources\\app.asar 있음)')
    }
  }

  // ---- 2) 빌드 정보 ----
  console.log('\n2. 빌드 정보 (설치 파일 안 app.asar 의 build-info.json)')
  const head = git(['rev-parse', 'HEAD'])
  const status = git(['status', '--porcelain'])
  if (head === null || !/^[0-9a-f]{40}$/.test(head)) bad('git 으로 현재 커밋(HEAD)을 읽지 못했어요.')
  if (status === null) bad('git status 를 읽지 못했어요. 작업 폴더가 깨끗한지 알 수 없어요.')
  else if (status !== '') bad(`지금 작업 폴더에 저장 안 한 변경이 ${status.split('\n').length}개 있어요. 커밋한 뒤 다시 만들어 주세요.`)
  else ok('지금 작업 폴더가 깨끗해요')

  let asarBuf = null
  if (appDir) {
    asarBuf = readFileSync(join(appDir, 'resources', 'app.asar'))
    let info = null
    let asarVersion = ''
    try {
      const b = readAsarFile(asarBuf, 'out/main/build-info.json')
      info = b ? JSON.parse(b.toString('utf8')) : null
      const p = readAsarFile(asarBuf, 'package.json')
      asarVersion = p ? JSON.parse(p.toString('utf8')).version : ''
    } catch (e) {
      bad(`app.asar 를 읽지 못했어요: ${e.message}`)
    }
    const issues = checkBuildInfo(info, { defaultRepo, head: head ?? '', version: pkg.version, asarVersion })
    if (issues.length) issues.forEach(bad)
    else ok(`설치 파일 방식 · ${info.releaseRepo} · 시험용 아님 · 커밋 ${String(info.commit).slice(0, 7)} = HEAD · 빌드 때 변경 없음`)
    // 참고: 같은 빌드의 win-unpacked 와 같은 app.asar 인가
    const wu = join(teamDir, 'win-unpacked', 'resources', 'app.asar')
    if (existsSync(wu)) {
      const a = createHash('sha256').update(asarBuf).digest('hex')
      const b = createHash('sha256').update(readFileSync(wu)).digest('hex')
      if (a !== b) warn('win-unpacked 의 app.asar 와 설치 파일 안의 app.asar 가 달라요(옛 빌드 찌꺼기일 수 있어요). 검사는 설치 파일 안의 것으로 했어요.')
    }
    if ([...asarFiles(asarBuf)].some(([p]) => isPhonePage(p))) bad('폰 화면(out/renderer/phone)이 들어 있어요. 팀 배포판에는 넣지 않는 기능이에요.')
    else ok('폰 화면 없음')
    if (existsSync(join(appDir, 'resources', 'app-update.yml'))) bad('app-update.yml 이 들어 있어요(1차에는 필요 없고 소스 저장소 이름이 담길 수 있어요).')
    else ok('app-update.yml 없음')
  }

  // ---- 3) 개인 정보·토큰 ----
  console.log('\n3. 개인 정보·토큰이 남았는지 (UTF-8 · UTF-16LE)')
  const emailList = [git(['config', 'user.email']), git(['log', '-1', '--format=%ae']), git(['log', '-1', '--format=%ce'])].filter(Boolean)
  const emails = [...new Set(emailList)]
  if (!emails.length) warn('git 이메일을 알아내지 못해 이메일은 검사하지 못했어요.')
  const dirs = new Set([root])
  try {
    dirs.add(realpathSync.native(root))
  } catch {
    /* ignore */
  }
  const names = new Set([userInfo().username, process.env.USERNAME].filter(Boolean))
  const needles = [...names].flatMap((userName) => buildNeedles({ userName, repoDirs: [], emails: [] })).concat(buildNeedles({ userName: '', repoDirs: [...dirs], emails }))
  console.log(`  (찾는 것: 사용자 이름 ${names.size}개, 저장소 폴더 ${dirs.size}개, git 이메일 ${emails.length}개. 값은 화면에 찍지 않아요)`)

  const found = []
  const addFound = (where, kind, extra = '') => found.push(`${where} · ${kind}${extra ? ` ${extra}` : ''}`)
  const report = (where, r) => {
    for (const k of r.personal) addFound(where, k)
    for (const h of r.secrets) addFound(where, h.kind, h.preview)
  }

  if (asarBuf) {
    let n = 0
    for (const [path, data] of asarFiles(asarBuf)) {
      n++
      report(`app.asar/${path}`, scanBytes(data, needles))
    }
    console.log(`  app.asar 안 파일 ${n}개 검사`)
  }

  /** 큰 파일은 조각으로 읽는다(조각 사이 겹침은 scanChunked). */
  function scanFile(file, where) {
    const size = statSync(file).size
    const fd = openSync(file, 'r')
    try {
      report(
        where,
        scanChunked(
          (pos, len) => {
            const b = Buffer.alloc(len)
            const got = readSync(fd, b, 0, len, pos)
            return b.subarray(0, got)
          },
          size,
          needles
        )
      )
    } finally {
      closeSync(fd)
    }
  }

  function* walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) yield* walk(p)
      else if (e.isFile()) yield p
    }
  }

  if (appDir) {
    let n = 0
    for (const f of walk(appDir)) {
      const rel = relative(appDir, f).replace(/\\/g, '/')
      if (rel === 'resources/app.asar') continue // 위에서 파일별로 검사함
      n++
      scanFile(f, `설치 내용/${rel}`)
    }
    console.log(`  설치될 앱의 다른 파일 ${n}개 검사 (resources 밖의 파일도 토큰 검사)`)
  }
  if (stubDir && existsSync(stubDir)) {
    let n = 0
    for (const f of walk(stubDir)) {
      const rel = relative(stubDir, f).replace(/\\/g, '/')
      if (rel.endsWith('app-64.7z')) continue // 풀어서 위에서 검사함
      n++
      scanFile(f, `설치 프로그램/${rel}`)
    }
    console.log(`  설치 프로그램 껍데기 파일 ${n}개 검사`)
  }
  if (found.length) {
    const shown = found.slice(0, 40)
    shown.forEach((f) => bad(f))
    if (found.length > shown.length) bad(`… 외 ${found.length - shown.length}건`)
  } else if (appDir) ok('개인 정보·토큰 모양 없음')
} finally {
  // 내가 만든 임시 폴더만 지운다
  try {
    rmSync(tmp, { recursive: true, force: true })
  } catch (e) {
    console.log(`  (임시 폴더를 지우지 못했어요: ${tmp} — ${e.message})`)
  }
}

// ---- 4) 올릴 파일 ----
console.log('\n4. 올릴 파일')
if (existsSync(exe)) {
  const sha = await new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(exe)
      .on('data', (d) => h.update(d))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej)
  })
  console.log(`  ${exe}`)
  console.log(`  SHA256 ${sha}`)
  console.log(`  릴리스 태그(제목): v${pkg.version}  ·  저장소: https://github.com/${defaultRepo}`)
  console.log('  올릴 파일은 이 설치 파일 하나예요(.blockmap 등은 1차에 필요 없어요). 올릴 때 위 SHA256 도 릴리스 설명에 적어 두세요.')
}

console.log('')
if (warns.length) console.log(`주의 ${warns.length}건`)
if (problems.length) {
  console.log(`검사 실패: 문제 ${problems.length}건. 고치기 전에는 올리지 마세요.`)
  process.exit(1)
}
console.log('검사 통과. 올려도 돼요.')

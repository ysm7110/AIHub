// 배포 검사의 순수 부분: app.asar 읽기, 개인 정보·진짜 토큰 찾기, 빌드 정보 대조. (시험: node scripts/release-check.test.mjs)
// 개인 값(사용자 이름·폴더·이메일)은 여기에 적지 않는다. 실행할 때 알아내서 넘겨 받는다.

/** Electron 의 app.asar: [4바이트 4][머리 피클 크기][머리 안 피클 크기][JSON 길이][JSON]...[파일 내용] */
export function readAsarHeader(buf) {
  if (buf.length < 16) throw new Error('app.asar 가 너무 작아요')
  const pickleSize = buf.readUInt32LE(4)
  const jsonLen = buf.readUInt32LE(12)
  const json = buf.subarray(16, 16 + jsonLen).toString('utf8')
  return { header: JSON.parse(json), dataStart: 8 + pickleSize }
}

/** 압축 풀지 않은 파일(unpacked 표시 없음)을 [경로, 내용] 으로 하나씩 준다. */
export function* asarFiles(buf) {
  const { header, dataStart } = readAsarHeader(buf)
  function* walk(node, path) {
    if (node.files) {
      for (const [name, child] of Object.entries(node.files)) yield* walk(child, path ? `${path}/${name}` : name)
    } else if (!node.unpacked && node.offset !== undefined) {
      const start = dataStart + Number(node.offset)
      yield [path, buf.subarray(start, start + node.size)]
    }
  }
  yield* walk(header, '')
}

export function readAsarFile(buf, wanted) {
  for (const [p, data] of asarFiles(buf)) if (p === wanted) return data
  return null
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 찾을 개인 정보 모양들. 값은 실행할 때 알아낸 것을 받는다.
 *  - userName: Windows 사용자 이름 -> "Users\이름" 경로 모양만 찾는다(이름만으로는 흔한 낱말과 겹침)
 *  - repoDirs: 저장소 폴더 경로(들)
 *  - emails:   git user.email
 * 경로는 \ / \\ (JSON 안의 \\) 어느 모양이든 같은 곳으로 본다.
 */
export function buildNeedles({ userName, repoDirs = [], emails = [] }) {
  const needles = []
  const pathRe = (p) => {
    const parts = p.split(/[\\/]+/).filter(Boolean).map(escapeRe)
    return parts.length ? new RegExp(parts.join('(?:\\\\\\\\|\\\\|/)+'), 'i') : null
  }
  if (userName && userName.length >= 2) {
    needles.push({ kind: '사용자 이름이 든 경로', re: new RegExp(`users(?:\\\\\\\\|\\\\|/)+${escapeRe(userName)}(?![A-Za-z0-9_])`, 'i') })
  }
  for (const d of repoDirs) {
    const re = d ? pathRe(d) : null
    if (re) needles.push({ kind: '저장소 폴더 경로', re })
  }
  for (const e of emails) {
    if (e && e.includes('@')) needles.push({ kind: 'git 이메일', re: new RegExp(escapeRe(e), 'i') })
  }
  return needles
}

/** 글자 하나에서 개인 정보를 찾는다. 찾은 종류만 돌려주고 값은 돌려주지 않는다(화면에 퍼지지 않게). */
export function scanPersonal(text, needles) {
  const hits = []
  for (const n of needles) if (n.re.test(text)) hits.push(n.kind)
  return hits
}

// ---------- 진짜 토큰 모양 ----------
// 정규식 "자체"(sk-ant-admin01-[a-zA-Z0-9_\-]{93}AA 같은 소스 글자)는 걸리지 않는다: 토큰 글자 뒤에 [ 가 오기 때문.
const TOKEN_RES = [
  { kind: 'Anthropic 키', re: /(?<![A-Za-z0-9])sk-ant-(?:api|admin|oat|sid)\d{0,2}-[A-Za-z0-9_-]{40,}/g },
  { kind: 'OpenAI 키', re: /(?<![A-Za-z0-9])sk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/g },
  { kind: 'GitHub 토큰', re: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,}/g },
  { kind: 'GitHub 토큰', re: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{50,}/g },
  { kind: 'Slack 토큰', re: /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{20,}/g },
  { kind: 'AWS 키', re: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g },
  { kind: 'Google 키', re: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g },
  { kind: '개인 열쇠 파일', re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/g } // 머리글만 찾고, 진짜인지는 keyFollows 가 본다
]

/** 명백한 자리 표시(xxxxxxxx, 0000, ****, 같은 글자 반복)만 가짜로 본다. 진짜 키를 놓치지 않게 느슨하게 둔다. */
export function looksReal(token) {
  const body = token.replace(/^[A-Za-z_-]*?[-_]/, '').replace(/[-_]/g, '')
  return new Set(body).size >= 5
}

/**
 * 머리글 바로 뒤에 열쇠 글자(base64 16글자 이상)가 이어지나. 열쇠를 '읽는 코드'(머리글 뒤가 정규식 글자)는 아니다.
 * 사이에 와도 되는 것: 줄바꿈·빈칸, 소스 속 \n·\r 글자, 따옴표·+·쉼표(이어 붙인 소스), 암호 걸린 열쇠의 'Proc-Type: …' 줄.
 * 끝(END)이 잘려도 잡는다. 뒤 600글자만 봐서 이상한 파일에서도 느려지지 않는다.
 */
function keyFollows(text, at) {
  const body = text
    .slice(at, at + 600)
    .replace(/\\+[nr]/g, '\n')
    .replace(/^[\s"'`+,]*[A-Za-z-]+: [^\n]*/gm, '')
  return /^[\s"'`+,\\]*[A-Za-z0-9+/]{16}/.test(body)
}

/** 진짜 같은 토큰을 찾는다. 값은 앞 6글자와 길이만 돌려준다. */
export function scanSecrets(text) {
  const hits = []
  for (const { kind, re } of TOKEN_RES) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(text))) {
      if (kind === '개인 열쇠 파일' ? keyFollows(text, re.lastIndex) : looksReal(m[0])) hits.push({ kind, preview: `${m[0].slice(0, 6)}… (${m[0].length}글자)` })
      if (hits.length > 50) return hits
    }
  }
  return hits
}

/** 글자 하나(이미 풀린 문자열)에서 개인 정보와 토큰을 함께 찾는다. */
export function scanText(text, needles) {
  return { personal: scanPersonal(text, needles), secrets: scanSecrets(text) }
}

/**
 * 파일 조각(Buffer)을 UTF-8, UTF-16LE(짝수 위치), UTF-16LE(홀수 위치)로 풀어 모두 검사한다.
 * 한글 사용자 이름·한글 폴더도 UTF-8 로 찾고, Windows 실행 파일 속 UTF-16 글자도 찾는다.
 * 돌려주는 것은 종류와 앞 6글자 미리보기뿐이다.
 */
export function scanBytes(buf, needles) {
  const personal = new Set()
  const secrets = new Map()
  const views = [buf.toString('utf8'), buf.toString('utf16le'), buf.subarray(1).toString('utf16le')]
  for (const text of views) {
    for (const k of scanPersonal(text, needles)) personal.add(k)
    for (const h of scanSecrets(text)) secrets.set(`${h.kind} ${h.preview}`, h)
  }
  return { personal: [...personal], secrets: [...secrets.values()] }
}

/**
 * 큰 파일을 조각으로 읽어 검사한다. 조각 사이에 overlap 만큼 겹쳐 읽어서 경계에 걸린 글자도 찾는다.
 * readAt(pos, len) 은 그 위치의 Buffer 를 돌려준다. chunk·overlap 은 짝수여야 UTF-16 글자가 어긋나지 않는다.
 */
export function scanChunked(readAt, size, needles, chunk = 8 * 1024 * 1024, overlap = 1024) {
  const personal = new Set()
  const secrets = new Map()
  for (let pos = 0; pos < size; pos += chunk) {
    const buf = readAt(pos, Math.min(chunk + overlap, size - pos))
    if (!buf || !buf.length) break
    const r = scanBytes(buf, needles)
    r.personal.forEach((k) => personal.add(k))
    r.secrets.forEach((h) => secrets.set(`${h.kind} ${h.preview}`, h))
  }
  return { personal: [...personal], secrets: [...secrets.values()] }
}

/** 폰 화면 파일인가(팀 배포판에는 없어야 한다) */
export const isPhonePage = (path) => /^out\/renderer\/phone(\.html$|-assets\/|\/)/.test(path)

/** 앱이 읽는 버전 모양(숫자.숫자.숫자)인가 */
export const isAppVersion = (v) => typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)

/** 빌드 정보 대조. 문제 목록을 돌려준다(비어 있으면 통과). */
export function checkBuildInfo(info, { defaultRepo, head, version, asarVersion }) {
  const bad = []
  if (!info) return ['빌드 정보(build-info.json)를 app.asar 에서 찾지 못했어요. dist:team 으로 만든 것이 맞나요?']
  if (info.mode !== 'team') bad.push(`빌드 방식이 설치 파일 방식(team)이 아니에요: ${info.mode}`)
  if (info.releaseRepo !== defaultRepo) bad.push(`배포 저장소가 기본값(${defaultRepo})이 아니에요: ${info.releaseRepo}`)
  if (info.releaseTest) bad.push('시험용 저장소로 만든 빌드예요(releaseTest). 배포용이 아니에요.')
  if (info.dirty !== false) bad.push('저장 안 한 변경이 있는 상태에서 만들었어요(dirty). 커밋한 뒤 다시 만들어 주세요.')
  if (info.sourceDir) bad.push('소스 폴더 경로가 빌드에 들어 있어요.')
  if (!head) bad.push('현재 커밋(git HEAD)을 알 수 없어요.')
  else if (info.commit !== head) bad.push(`빌드한 커밋(${String(info.commit).slice(0, 7)})이 지금 HEAD(${head.slice(0, 7)})와 달라요.`)
  if (!isAppVersion(version)) bad.push(`package.json 버전이 숫자.숫자.숫자 모양이 아니에요: ${version}`)
  if (asarVersion !== version) bad.push(`앱 안의 버전(${asarVersion})이 package.json(${version})과 달라요.`)
  return bad
}

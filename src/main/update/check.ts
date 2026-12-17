// [update] "지금 확인": git fetch origin in the source folder and compare with GitHub / with this build.
import { getBuildInfo, isTeamBuild } from './buildInfo'
import { git } from './proc'
import { checkSourceDir, effectiveSourceDir, realDir } from './source'
import { getStatus, patchStatus } from './state'

let checking: Promise<void> | null = null

/** "origin/main"-style ref we compare with. Upstream of the current branch, else origin/main. Always safe for an argument list. */
export async function upstreamRef(dir: string): Promise<string> {
  const r = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  const ref = r.out.trim()
  return r.code === 0 && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) ? ref : 'origin/main'
}

/** git failure text -> easy Korean reason. */
export function explainGitFailure(out: string, spawnError?: string, timedOut?: boolean): string {
  if (spawnError) return /ENOENT/.test(spawnError) ? 'git 을 찾을 수 없어요. git 이 설치되어 있는지 확인해 주세요.' : `git 을 실행하지 못했어요: ${spawnError}`
  if (timedOut) return 'GitHub 에서 응답이 너무 오래 걸려요. 인터넷 연결을 확인해 주세요.'
  const t = out.trim()
  if (/Could not resolve host|unable to access|Failed to connect|timed out|Network is unreachable/i.test(t)) return '인터넷에 연결되어 있지 않거나 GitHub 에 닿지 않아요.'
  if (/Authentication failed|could not read Username|terminal prompts disabled|Permission denied|403|404|not found/i.test(t))
    return 'GitHub 로그인이 필요하거나 권한이 없어요. 터미널에서 소스 폴더로 가서 git fetch 를 한 번 직접 실행해 로그인해 주세요.'
  return t.split(/\r?\n/).slice(-3).join(' ') || 'git 명령이 실패했어요.'
}

/** Used by the update runner itself (its own run is 'running', so checkNow() would skip). */
export const checkForRun = (): Promise<void> => (isTeamBuild() ? Promise.resolve() : doCheck())

export function checkNow(): Promise<void> {
  if (isTeamBuild()) return Promise.resolve() // installer method: never touches git or a folder
  if (getStatus().run.phase === 'running') return Promise.resolve() // an update is running: do not touch the repository
  checking ??= doCheck().finally(() => {
    checking = null
  })
  return checking
}

async function doCheck(): Promise<void> {
  const src = effectiveSourceDir()
  const base = { sourceDir: src.dir, sourceDirCustom: src.custom, build: getBuildInfo() }
  const unavailable = (reason: string, headShort = ''): void => {
    patchStatus({ ...base, kind: 'unavailable', reason, headShort, commits: [], behind: 0, ahead: 0, checkedAt: Date.now() })
  }
  patchStatus({ ...base, kind: 'checking', reason: '' })

  const bad = checkSourceDir(src.dir)
  if (bad) return unavailable(bad)
  const dir = realDir(src.dir)

  const head = await git(dir, ['rev-parse', 'HEAD'])
  if (head.code !== 0) return unavailable(explainGitFailure(head.out, head.spawnError, head.timedOut))
  const headHash = head.out.trim()

  const ref = await upstreamRef(dir)
  const remote = ref.split('/')[0]
  const fetch = await git(dir, ['fetch', remote], { timeoutMs: 60_000 })
  if (fetch.code !== 0) return unavailable(explainGitFailure(fetch.out, fetch.spawnError, fetch.timedOut), headHash.slice(0, 7))

  const counts = await git(dir, ['rev-list', '--left-right', '--count', `HEAD...${ref}`])
  const m = /^(\d+)\s+(\d+)/.exec(counts.out.trim())
  if (counts.code !== 0 || !m) return unavailable(`GitHub(${ref})와 비교하지 못했어요. ${counts.out.trim().slice(0, 200)}`, headHash.slice(0, 7))
  const ahead = Number(m[1])
  const behind = Number(m[2])

  let commits: { hash: string; subject: string }[] = []
  if (behind > 0) {
    const lg = await git(dir, ['log', '-n', '20', '--format=%h%x09%s', `HEAD..${ref}`])
    commits = lg.out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        const [hash, ...rest] = l.split('\t')
        return { hash, subject: rest.join('\t') }
      })
  }

  const build = getBuildInfo()
  let kind: 'latest' | 'new-commits' | 'rebuild-needed' = 'latest'
  if (behind > 0) kind = 'new-commits'
  else if (build.packaged && build.commit !== headHash) kind = 'rebuild-needed'

  patchStatus({ ...base, kind, reason: '', headShort: headHash.slice(0, 7), commits, behind, ahead, checkedAt: Date.now() })
}

// ---------- schedule: once at start, then at most every 6 hours ----------
const SIX_HOURS = 6 * 60 * 60 * 1000
let startTimer: NodeJS.Timeout | null = null
let loop: NodeJS.Timeout | null = null

export function startChecks(): void {
  if (isTeamBuild()) return
  startTimer = setTimeout(() => void checkNow(), 8000) // do not slow down the start-up
  loop = setInterval(() => {
    if (getStatus().run.phase !== 'running') void checkNow()
  }, SIX_HOURS)
}

export function stopChecks(): void {
  if (startTimer) clearTimeout(startTimer)
  if (loop) clearInterval(loop)
}

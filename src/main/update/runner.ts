// [update] Runs the update: git pull --ff-only -> npm install (only if package-lock.json changed) -> npm run dist.
// Every command is fixed (argument arrays). The renderer only says "start"; it never sends a path or a command.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { UpdateInstallResult, UpdateStartResult, UpdateStepId, UpdateStepInfo } from '../../shared/ipc'
import { allTargets } from '../activity/state'
import { skipQuitConfirm } from '../windows/quitGuard'
import { isTeamBuild } from './buildInfo'
import { checkForRun, checkNow, explainGitFailure, upstreamRef } from './check'
import { git, killTree, npm, type ProcResult } from './proc'
import { checkSourceDir, effectiveSourceDir, realDir } from './source'
import { clearLog, flushLog, getStatus, patchRun, pushLog } from './state'

let child: ChildProcess | null = null
let cancelled = false
let installerPath = ''

const LABELS: Record<UpdateStepId, string> = {
  check: '새 소식 확인',
  pull: '새 코드 받기 (git pull)',
  install: '필요한 부품 설치 (npm install)',
  dist: '설치 파일 만들기 (npm run dist)'
}

let steps: UpdateStepInfo[] = []
function setStep(id: UpdateStepId, state: UpdateStepInfo['state']): void {
  steps = steps.map((s) => (s.id === id ? { ...s, state } : s))
  patchRun({ steps })
}

class Stop extends Error {
  constructor(
    public kind: 'blocked' | 'failed' | 'cancelled',
    message: string,
    public step?: UpdateStepId
  ) {
    super(message)
  }
}

const onChild = (c: ChildProcess): void => {
  child = c
}

/** Runs one logged command. Throws Stop on failure / cancel. */
async function step(id: UpdateStepId, run: () => Promise<ProcResult>, hint = ''): Promise<void> {
  setStep(id, 'running')
  patchRun({ message: `${LABELS[id]} 중…` })
  pushLog(`== ${LABELS[id]} ==`)
  const r = await run()
  child = null
  if (cancelled) {
    setStep(id, 'failed')
    throw new Stop('cancelled', `사용자가 중단했어요. ("${LABELS[id]}" 단계 중이었어요. ${hint})`.trim(), id)
  }
  if (r.code !== 0) {
    setStep(id, 'failed')
    const why = r.spawnError
      ? r.spawnError
      : r.timedOut
        ? '시간이 너무 오래 걸려 멈췄어요'
        : `종료 코드 ${r.code}`
    throw new Stop('failed', `"${LABELS[id]}" 단계에서 실패했어요 (${why}). ${hint}`.trim(), id)
  }
  setStep(id, 'done')
}

export function startUpdate(): UpdateStartResult {
  if (isTeamBuild()) return { ok: false, message: '설치 파일 방식의 앱에서는 쓰지 않는 기능이에요.' }
  const st = getStatus()
  if (st.run.phase === 'running') return { ok: false, message: '이미 업데이트가 진행 중이에요.' }
  if (st.kind === 'checking') return { ok: false, message: '지금 확인하는 중이에요. 잠시 뒤에 다시 눌러 주세요.' }
  patchRun({ phase: 'running' }) // set synchronously so a second click cannot start another run
  void execute()
  return { ok: true }
}

export function cancelUpdate(): void {
  if (getStatus().run.phase !== 'running') return
  cancelled = true
  pushLog('-- 중단 요청 --')
  if (child) killTree(child)
}

async function execute(): Promise<void> {
  const packaged = app.isPackaged
  cancelled = false
  installerPath = ''
  clearLog()
  const ids: UpdateStepId[] = packaged ? ['check', 'pull', 'install', 'dist'] : ['check', 'pull', 'install']
  steps = ids.map((id) => ({ id, label: LABELS[id], state: 'todo' }))
  patchRun({ phase: 'running', steps, message: '', failedStep: undefined, readyToInstall: false })
  const startedAt = Date.now() - 2000

  try {
    // 1) fresh check (git fetch). Nothing is changed yet.
    setStep('check', 'running')
    pushLog('== 새 소식 확인 ==')
    patchRun({ message: '새 소식을 확인하는 중…' })
    await checkForRun()
    const st = getStatus()
    if (cancelled) throw new Stop('cancelled', '사용자가 중단했어요.')
    if (st.kind === 'unavailable') throw new Stop('blocked', `확인할 수 없어서 멈췄어요. ${st.reason}`, 'check')
    if (st.kind === 'latest' || (st.kind === 'rebuild-needed' && !packaged)) {
      throw new Stop('blocked', '이미 최신이에요. 할 일이 없어요.', 'check')
    }
    setStep('check', 'done')

    const dir0 = effectiveSourceDir().dir
    const bad = checkSourceDir(dir0)
    if (bad) throw new Stop('blocked', bad, 'check')
    const dir = realDir(dir0)
    const log = (l: string): void => pushLog(l)

    // 2) git pull --ff-only (skipped when the folder is already up to date and only the installed app is old)
    let lockChanged = false
    if (st.kind === 'new-commits') {
      const ref = await upstreamRef(dir)
      await preflight(dir, ref)
      const before = (await git(dir, ['rev-parse', 'HEAD'])).out.trim()
      const slash = ref.indexOf('/')
      const remote = ref.slice(0, slash)
      const branch = ref.slice(slash + 1)
      await step('pull', () => git(dir, ['pull', '--ff-only', remote, branch], { onLine: log, onChild, timeoutMs: 120_000 }), '파일은 바뀌지 않았어요.')
      const diff = await git(dir, ['diff', '--name-only', before, 'HEAD', '--', 'package-lock.json'])
      lockChanged = diff.out.trim() !== ''
      pushLog(`(받은 뒤 package-lock.json ${lockChanged ? '바뀜' : '그대로'})`)
    } else {
      setStep('pull', 'skipped')
      pushLog('== 새 코드 받기: 건너뜀 (소스 폴더는 이미 최신) ==')
      // Installed app older than the folder: did the dependency list change since that build?
      const base = st.build.commit
      const known = base ? (await git(dir, ['cat-file', '-e', `${base}^{commit}`])).code === 0 : false
      lockChanged = known ? (await git(dir, ['diff', '--name-only', base, 'HEAD', '--', 'package-lock.json'])).out.trim() !== '' : true
    }

    // 3) npm install only when package-lock.json changed
    if (lockChanged) {
      await step(
        'install',
        () => npm(dir, ['install'], { onLine: log, onChild }),
        packaged ? '설치된 앱은 그대로예요.' : '개발 창이 켜져 있으면 파일이 잠겨 실패할 수 있어요. 개발 창을 닫고 터미널에서 npm install 을 직접 실행해 보세요.'
      )
    } else {
      setStep('install', 'skipped')
      pushLog('== 필요한 부품 설치: 건너뜀 (package-lock.json 변경 없음) ==')
    }

    // 4) dev mode ends here
    if (!packaged) {
      patchRun({ phase: 'done', message: '새 코드를 받았어요. dev.bat 을 다시 실행해 주세요. (지금 열린 개발 창은 예전 코드예요)', readyToInstall: false })
      return
    }

    // 5) build the installer
    await step('dist', () => npm(dir, ['run', 'dist'], { onLine: log, onChild }), '설치된 앱은 그대로예요.')
    const found = findInstaller(dir, startedAt)
    if (!found) {
      setStep('dist', 'failed')
      throw new Stop('failed', '설치 파일을 만들었는데 release 폴더에서 새 파일을 찾지 못했어요. 설치된 앱은 그대로예요.', 'dist')
    }
    installerPath = found
    patchRun({ phase: 'done', message: '새 설치 파일이 준비됐어요. 설치하면 앱이 종료되고 새 버전이 설치돼요.', readyToInstall: true })
  } catch (e) {
    child = null
    if (e instanceof Stop) {
      patchRun({ phase: e.kind, message: e.message, failedStep: e.kind === 'failed' ? e.step : undefined })
      pushLog(`-- ${e.message} --`)
    } else {
      patchRun({ phase: 'failed', message: `예상하지 못한 오류: ${(e as Error).message}` })
      pushLog(`-- 오류: ${(e as Error).message} --`)
    }
  } finally {
    flushLog()
    // refresh the badge (new HEAD / still old build). Runs after the phase left 'running'.
    setTimeout(() => void checkNow(), 500)
  }
}

/** Stops BEFORE anything is changed when a fast-forward is impossible or local edits would be overwritten. */
async function preflight(dir: string, ref: string): Promise<void> {
  const anc = await git(dir, ['merge-base', '--is-ancestor', 'HEAD', ref])
  if (anc.code === 1) {
    throw new Stop(
      'blocked',
      '이 PC의 소스 폴더에 GitHub에 없는 커밋이 있어서 자동으로 합칠 수 없어요(fast-forward 불가). 아무것도 바꾸지 않았어요. 직접 정리한 뒤 다시 시도해 주세요.',
      'pull'
    )
  }
  if (anc.code !== 0) throw new Stop('blocked', `비교하지 못해서 멈췄어요. ${explainGitFailure(anc.out, anc.spawnError, anc.timedOut)}`, 'pull')

  const incoming = await git(dir, ['diff', '--name-only', '-z', 'HEAD', ref])
  const status = await git(dir, ['status', '--porcelain', '-z', '-uall'])
  if (incoming.code !== 0 || status.code !== 0) {
    throw new Stop('blocked', '작업 폴더 상태를 읽지 못해서 멈췄어요. 아무것도 바꾸지 않았어요.', 'pull')
  }
  const theirs = new Set(incoming.out.split('\0').filter(Boolean))
  const mine: string[] = []
  const parts = status.out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    mine.push(e.slice(3))
    if (e[0] === 'R' || e[0] === 'C') mine.push(parts[++i] ?? '') // rename/copy: the old path follows
  }
  const clash = mine.filter((f) => f && theirs.has(f))
  if (clash.length) {
    const list = clash.slice(0, 8).join(', ') + (clash.length > 8 ? ` 외 ${clash.length - 8}개` : '')
    throw new Stop(
      'blocked',
      `작업 중인 변경이 GitHub의 새 코드와 같은 파일을 건드려서 멈췄어요: ${list}. 아무것도 바꾸지 않았어요. 그 변경을 먼저 커밋하거나 정리해 주세요.`,
      'pull'
    )
  }
  if (mine.length) pushLog(`(작업 중인 변경 ${mine.length}개는 새 코드와 겹치지 않아 그대로 둡니다)`)
}

/** Newest release\AI-Hub-Setup-*.exe written after the run started. */
function findInstaller(dir: string, since: number): string {
  const rel = join(dir, 'release')
  if (!existsSync(rel)) return ''
  let best = ''
  let bestT = 0
  for (const f of readdirSync(rel)) {
    if (!/^AI-Hub-Setup-[0-9A-Za-z.-]+\.exe$/.test(f)) continue
    const t = statSync(join(rel, f)).mtimeMs
    if (t >= since && t > bestT) {
      best = join(rel, f)
      bestT = t
    }
  }
  return best
}

/** AI work that would be cut off by quitting. */
export function busyLabels(): string[] {
  return allTargets()
    .filter((t) => t.state === 'working' || t.state === 'approval')
    .map((t) => `${t.label} (${t.state === 'approval' ? '승인 기다림' : '작업 중'})`)
}

export function installAndQuit(force: boolean): UpdateInstallResult {
  const run = getStatus().run
  if (isTeamBuild()) return { ok: false, message: '설치 파일 방식의 앱에서는 쓰지 않는 기능이에요.' }
  if (!app.isPackaged) return { ok: false, message: '개발 모드에서는 설치 파일을 실행하지 않아요.' }
  if (run.phase !== 'done' || !run.readyToInstall || !installerPath || !existsSync(installerPath)) {
    return { ok: false, message: '실행할 새 설치 파일이 없어요. 업데이트를 다시 진행해 주세요.' }
  }
  const labels = busyLabels()
  if (labels.length && !force) return { ok: false, message: '진행 중인 AI 작업이 있어요.', busy: { labels } }
  try {
    const p = spawn(installerPath, [], { detached: true, stdio: 'ignore' })
    p.on('error', () => undefined)
    p.unref()
  } catch (e) {
    return { ok: false, message: `설치 파일을 실행하지 못했어요: ${(e as Error).message}` }
  }
  skipQuitConfirm() // 위에서 이미 확인을 받았으니 종료 확인 창을 또 띄우지 않는다
  setTimeout(() => app.quit(), 400)
  return { ok: true }
}

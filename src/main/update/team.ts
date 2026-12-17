// [update] 설치 파일 방식(npm run dist:team 으로 만든 앱): 새 버전 알림 + 내려받기 페이지 열기.
// 저장소 주소는 빌드에 고정(buildInfo.releaseRepo). 설정·*.user.json·화면이 보낸 값으로는 바뀌지 않는다.
// 로그인·토큰·쿠키 없이 GitHub 의 공개 releases/latest 만 읽는다. 앱이 프로그램을 대신 받거나 실행하지 않는다.
import { net, shell } from 'electron'
import texts from '../../../config/app-update.default.json'
import type { UpdateOpenResult } from '../../shared/ipc'
import { runBackup } from '../storage/backup'
import { getBuildInfo, releaseRepo } from './buildInfo'
import { patchStatus } from './state'
import {
  createScheduler,
  createTeamUpdater,
  fetchLatestRelease,
  type FetchLike,
  type FailReason,
  type TeamState
} from './teamUpdateCore'

const REASONS = texts.reasons as Record<string, string>

function toStatus(s: TeamState): void {
  patchStatus({
    kind: s.kind,
    reason: s.reason ? (REASONS[s.reason as FailReason] ?? '') : '',
    checkedAt: s.checkedAt,
    release: s.release ? { version: s.release.version, notes: s.release.notes } : null,
    opening: s.opening,
    openError: s.openError,
    // installer method: no source folder, no commits
    sourceDir: '',
    sourceDirCustom: false,
    headShort: '',
    commits: [],
    behind: 0,
    ahead: 0
  })
}

let updater: ReturnType<typeof createTeamUpdater> | null = null
let scheduler: ReturnType<typeof createScheduler> | null = null

function get(): ReturnType<typeof createTeamUpdater> {
  updater ??= createTeamUpdater({
    repo: releaseRepo(),
    currentVersion: getBuildInfo().version,
    // net.fetch follows the Windows proxy settings; credentials 'omit' = no cookies, redirects are refused
    fetchLatest: () => fetchLatestRelease(((url, init) => net.fetch(url, init)) as FetchLike, releaseRepo()),
    backup: () => runBackup(),
    openExternal: (url) => shell.openExternal(url),
    now: () => Date.now(),
    onState: toStatus,
    texts: { backupFailed: texts.backupFailed, backupHint: texts.backupHint, openFailed: texts.openFailed, gone: texts.gone, busy: texts.busy, newer: texts.newer }
  })
  return updater
}

export const teamCheck = (): Promise<void> => get().check()
export const teamOpenRelease = (): Promise<UpdateOpenResult> => get().openRelease()

export function startTeamChecks(): void {
  scheduler ??= createScheduler({
    run: teamCheck,
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) }
  })
  scheduler.start()
}

export function stopTeamChecks(): void {
  scheduler?.stop()
}

// [update] What this build was made from. The values are baked in by electron.vite.config.ts at build time.
// The way of updating (source folder / installer download page) is decided HERE by the build, never by app.isPackaged or by a folder.
import { app } from 'electron'
import type { BuildInfo } from '../../shared/ipc'
import { parseRepo } from './teamUpdateCore'

const baked = (): NonNullable<typeof __BUILD_INFO__> | undefined => (typeof __BUILD_INFO__ === 'undefined' ? undefined : __BUILD_INFO__)

/** true = built with `npm run dist:team` (installer download page). Anything else = source-folder method, as before. */
export function isTeamBuild(): boolean {
  return baked()?.mode === 'team'
}

/** The release repository (owner/repo) fixed in the build. '' = none / invalid. Settings and *.user.json never change it. */
export function releaseRepo(): string {
  const r = baked()?.releaseRepo ?? ''
  return parseRepo(r) ? r : ''
}

export function getBuildInfo(): BuildInfo {
  const b = baked()
  const team = b?.mode === 'team'
  const commit = /^[0-9a-f]{40}$/.test(b?.commit ?? '') ? (b?.commit as string) : ''
  return {
    packaged: app.isPackaged,
    version: app.getVersion(),
    commit,
    shortCommit: commit.slice(0, 7),
    commitDate: b?.commitDate ?? '',
    dirty: !!b?.dirty,
    builtSourceDir: team ? '' : (b?.sourceDir ?? ''),
    mode: team ? 'team' : 'source',
    releaseTest: team && !!b?.releaseTest
  }
}

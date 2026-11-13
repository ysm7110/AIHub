// [update] What this build was made from. The values are baked in by electron.vite.config.ts at build time.
import { app } from 'electron'
import type { BuildInfo } from '../../shared/ipc'

export function getBuildInfo(): BuildInfo {
  const b = typeof __BUILD_INFO__ === 'undefined' ? undefined : __BUILD_INFO__
  const commit = /^[0-9a-f]{40}$/.test(b?.commit ?? '') ? (b?.commit as string) : ''
  return {
    packaged: app.isPackaged,
    version: app.getVersion(),
    commit,
    shortCommit: commit.slice(0, 7),
    commitDate: b?.commitDate ?? '',
    dirty: !!b?.dirty,
    builtSourceDir: b?.sourceDir ?? ''
  }
}

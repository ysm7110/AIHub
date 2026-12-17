// [update] "앱 안에서 업데이트하기": build info, periodic check against GitHub, update runner.
// Two methods, fixed when the app is BUILT (buildInfo.mode), never guessed from app.isPackaged or a folder:
//  - source (npm run dev / npm run dist): git fetch/pull in the source folder (check.ts, runner.ts)
//  - team   (npm run dist:team): public release repository -> "new version" + download page (team.ts)
// Security: no token/credential is stored. The renderer can only ask for fixed actions; it never sends a path, address or version.
// In a team build every source-method channel is refused HERE in main (hiding the buttons is not enough).
import { dialog } from 'electron'
import texts from '../../../config/app-update.default.json'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { isTeamBuild } from './buildInfo'
import { checkNow, startChecks, stopChecks } from './check'
import { cancelUpdate, installAndQuit, startUpdate } from './runner'
import { checkSourceDir, realDir } from './source'
import { getLog, getStatus, patchStatus } from './state'
import { startTeamChecks, stopTeamChecks, teamCheck, teamOpenRelease } from './team'

const refused = { ok: false as const, message: texts.sourceOnly }

export function registerUpdateIpc(): void {
  handle('update:getStatus', () => getStatus())
  handle('update:getLog', () => (isTeamBuild() ? [] : getLog()))
  handle('update:check', async () => {
    if (isTeamBuild()) await teamCheck()
    else await checkNow()
    return getStatus()
  })
  handle('update:openRelease', () => (isTeamBuild() ? teamOpenRelease() : { ok: false, message: '소스 폴더 방식에서는 쓰지 않는 기능이에요.' }))
  handle('update:pickSourceDir', async () => {
    if (isTeamBuild()) return refused
    if (getStatus().run.phase === 'running') return { ok: false, message: '업데이트 중에는 폴더를 바꿀 수 없어요.' }
    const win = getMainWindow()
    const opts = { title: 'AI Hub 소스 폴더 고르기', properties: ['openDirectory' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return { ok: false, message: '' }
    const bad = checkSourceDir(r.filePaths[0])
    if (bad) return { ok: false, message: bad }
    settings().set('update.sourceDir', realDir(r.filePaths[0]))
    void checkNow()
    return { ok: true }
  })
  handle('update:resetSourceDir', async () => {
    if (isTeamBuild()) return getStatus()
    if (getStatus().run.phase !== 'running') {
      settings().set('update.sourceDir', '')
      await checkNow()
    }
    return getStatus()
  })
  handle('update:run', () => (isTeamBuild() ? refused : startUpdate()))
  handle('update:cancel', () => {
    if (!isTeamBuild()) cancelUpdate()
  })
  handle('update:installAndQuit', (req) => (isTeamBuild() ? refused : installAndQuit(!!req?.force)))
}

export function initUpdate(): void {
  patchStatus({}) // build the first status (build info, folder)
  if (isTeamBuild()) startTeamChecks()
  else startChecks()
}

export function disposeUpdate(): void {
  stopTeamChecks()
  stopChecks()
  cancelUpdate() // do not leave npm / electron-builder running after the app quits
}

// [update] "앱 안에서 업데이트하기": build info, periodic check against GitHub (git fetch), update runner.
// Security: no token/credential is stored (the PC's own git login is used). The renderer can only ask for fixed actions;
// the source folder is chosen with a folder picker in THIS process and verified (.git + package.json name ai-hub).
import { dialog } from 'electron'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { checkNow, startChecks, stopChecks } from './check'
import { cancelUpdate, installAndQuit, startUpdate } from './runner'
import { checkSourceDir, realDir } from './source'
import { getLog, getStatus, patchStatus } from './state'

export function registerUpdateIpc(): void {
  handle('update:getStatus', () => getStatus())
  handle('update:getLog', () => getLog())
  handle('update:check', async () => {
    await checkNow()
    return getStatus()
  })
  handle('update:pickSourceDir', async () => {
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
    if (getStatus().run.phase !== 'running') {
      settings().set('update.sourceDir', '')
      await checkNow()
    }
    return getStatus()
  })
  handle('update:run', () => startUpdate())
  handle('update:cancel', () => cancelUpdate())
  handle('update:installAndQuit', (req) => installAndQuit(!!req?.force))
}

export function initUpdate(): void {
  patchStatus({}) // build the first status (build info, folder)
  startChecks()
}

export function disposeUpdate(): void {
  stopChecks()
  cancelUpdate() // do not leave npm / electron-builder running after the app quits
}

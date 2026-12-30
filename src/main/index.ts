// [shell] Main process entry.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import { disposeActivity, initActivity } from './activity'
import { disposeClaudeCode, initClaudeCode } from './claudeCode'
import { disposeCustom, initCustom } from './custom'
import { hubEvents } from './events'
import { registerIpc, trustSender } from './ipc'
import { disposePhoneLink, initPhoneLink, phoneLinkHoldsQuit } from './phoneLink'
import { disposeQuickAsk } from './quickAsk'
import { disposeBackup, initBackup, openDbWithRecovery } from './storage/backup'
import { closeDb } from './storage/db'
import { settings } from './storage/settings'
import { disposeTerminal, initTerminal } from './terminal'
import { disposeUpdate, initUpdate } from './update'
import { disposeUsage, initUsage } from './usage'
import { initViews, destroyAllViews } from './views'
import { closesToTray, createMainWindow, markQuitting, showMainWindow } from './windows/mainWindow'
import { disposeFocusDiag, initFocusDiag } from './windows/focusDiag'
import { allowQuit, watchSessionEnd } from './windows/quitGuard'
import { createTray, destroyTray } from './windows/tray'

// User data in %APPDATA%\ai-hub (settings.json, hub.db, logins per service partition)
// AIHUB_PROFILE=test (dev only) uses %APPDATA%\ai-hub-test instead: automated tests never touch the
// user's rooms/logins and can run while the user's own window is open (the single-instance lock is per userData).
const profile = !app.isPackaged ? (process.env.AIHUB_PROFILE ?? '').replace(/[^a-z0-9-]/gi, '') : ''
app.setPath('userData', join(app.getPath('appData'), profile ? `ai-hub-${profile}` : 'ai-hub'))
// Windows toast buttons are routed by AppUserModelId + a Toast Activator CLSID. The installed app and `npm run dev`
// must NOT share them, or a button press is delivered to the wrong process (or to none). Installed: the appId
// from electron-builder.yml (also what its Start-menu shortcut carries). Dev / test profiles: their own ids.
const AUMID = app.isPackaged ? 'com.personal.aihub' : `com.personal.aihub.dev${profile ? `.${profile}` : ''}`
app.setAppUserModelId(AUMID)
if (process.platform === 'win32') {
  // Fixed per AUMID (Electron would otherwise generate a random CLSID each run, and old shortcuts keep stale ones)
  const h = createHash('sha1').update(`ai-hub-toast:${AUMID}`).digest('hex')
  const clsid = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
  try {
    app.setToastActivatorCLSID(`{${clsid}}`)
  } catch (e) {
    console.warn('[notify] setToastActivatorCLSID failed:', (e as Error)?.message)
  }
}

if (!app.requestSingleInstanceLock()) {
  // Dev mode started while another AI Hub (usually the installed one) uses the same data folder: say so instead of closing silently.
  if (!app.isPackaged) {
    dialog.showErrorBox(
      'AI Hub 개발 모드',
      '같은 데이터 폴더를 쓰는 AI Hub 가 이미 켜져 있어서 개발 창을 열 수 없어요.\n설치된 AI Hub 를 먼저 종료하거나, 개발용으로 따로 쓰려면 AIHUB_PROFILE=dev 를 지정해서 실행하세요.'
    )
  }
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())
  let mainReady = false

  app.whenReady().then(() => {
    settings() // create settings.json with defaults
    if (!openDbWithRecovery()) {
      app.exit(0) // user chose to quit at the damaged-file question (or the file cannot be opened at all)
      return
    }
    registerIpc()

    const win = createMainWindow()
    mainReady = true
    trustSender(win.webContents)
    initViews(win)
    initFocusDiag(win)
    watchSessionEnd(win)
    createTray()

    const visibility = (visible: boolean) => () => hubEvents.emit('window:visibility', { visible })
    win.on('show', visibility(true))
    win.on('restore', visibility(true))
    win.on('hide', visibility(false))
    win.on('minimize', visibility(false))

    initUsage(win)
    initCustom(win)
    initClaudeCode()
    initActivity(win)
    initTerminal(win)
    initUpdate()
    initBackup()
    initPhoneLink()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) showMainWindow()
    })
  })

  // 모든 종료 경로(창 닫기, 트레이 종료, 메뉴·단축키)가 여기를 지난다. 작업 중인 방이 있으면 물어보고 막는다.
  app.on('before-quit', (e) => {
    if (allowQuit(e) && !phoneLinkHoldsQuit(e)) markQuitting()
  })

  app.on('will-quit', () => {
    disposePhoneLink()
    disposeUpdate()
    disposeFocusDiag()
    disposeBackup()
    disposeTerminal()
    disposeActivity()
    disposeClaudeCode()
    disposeCustom()
    disposeQuickAsk()
    disposeUsage()
    destroyAllViews()
    destroyTray()
    closeDb()
  })

  // With close-to-tray the app keeps running in the tray; quit only via tray menu.
  app.on('window-all-closed', () => {
    // the start-up damaged-file question uses a short-lived helper window (storage/backup.ts): closing it is not "all windows closed"
    if (!mainReady) return
    if (!closesToTray()) app.quit()
  })
}

// [shell] Main process entry.
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { disposeActivity, initActivity } from './activity'
import { disposeClaudeCode, initClaudeCode } from './claudeCode'
import { disposeCustom, initCustom } from './custom'
import { hubEvents } from './events'
import { registerIpc, trustSender } from './ipc'
import { disposeQuickAsk } from './quickAsk'
import { closeDb, openDb } from './storage/db'
import { settings } from './storage/settings'
import { disposeTerminal, initTerminal } from './terminal'
import { disposeUsage, initUsage } from './usage'
import { initViews, destroyAllViews } from './views'
import { closesToTray, createMainWindow, markQuitting, showMainWindow } from './windows/mainWindow'
import { createTray, destroyTray } from './windows/tray'

// User data in %APPDATA%\ai-hub (settings.json, hub.db, logins per service partition)
// AIHUB_PROFILE=test (dev only) uses %APPDATA%\ai-hub-test instead: automated tests never touch the
// user's rooms/logins and can run while the user's own window is open (the single-instance lock is per userData).
const profile = !app.isPackaged ? (process.env.AIHUB_PROFILE ?? '').replace(/[^a-z0-9-]/gi, '') : ''
app.setPath('userData', join(app.getPath('appData'), profile ? `ai-hub-${profile}` : 'ai-hub'))
app.setAppUserModelId('com.personal.aihub')

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())

  app.whenReady().then(() => {
    settings() // create settings.json with defaults
    openDb()
    registerIpc()

    const win = createMainWindow()
    trustSender(win.webContents)
    initViews(win)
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

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) showMainWindow()
    })
  })

  app.on('before-quit', () => markQuitting())

  app.on('will-quit', () => {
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
    if (!closesToTray()) app.quit()
  })
}

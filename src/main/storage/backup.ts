// [shell] Daily backup of the rooms DB (hub.db) + settings.json into <userData>\backups\<YYYY-MM-DD>\,
// newest 7 kept. Logins (session/cookie/partition folders), sounds and logs are NOT included.
// Also: start-up corruption check with an ask-first restore (never automatic).
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, screen, shell } from 'electron'
import Database from 'better-sqlite3'
import type { BackupInfo, BackupResult } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { BACKUP_KEEP, dateName, foldersToDelete, needsBackup, sortBackups, stampName } from './backupCore'
import { closeDb, dbFilePath, getDb, openDb } from './db'
import { settings } from './settings'

const DB_NAME = 'hub.db'
const CHECK_EVERY_MS = 3 * 60 * 60 * 1000 // is it a new day yet? (3 hours)
const FIRST_RUN_DELAY_MS = 30 * 1000 // do not compete with start-up work

/** Always inside userData: no IPC input is ever turned into a path. */
const backupRoot = (): string => join(app.getPath('userData'), 'backups')

function listNames(): string[] {
  try {
    return readdirSync(backupRoot(), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  } catch {
    return []
  }
}

export function getBackupInfo(): BackupInfo {
  const names = sortBackups(listNames())
  let lastAt: number | null = null
  for (const n of names) {
    try {
      lastAt = statSync(join(backupRoot(), n, DB_NAME)).mtimeMs
      break
    } catch {
      /* incomplete folder: look at the next one */
    }
  }
  return { lastAt, count: names.length, dir: backupRoot() }
}

let running = false

/** Copies DB (SQLite online backup: safe while the app writes) and settings.json. Replaces today's folder. */
export async function runBackup(): Promise<BackupResult> {
  if (running) return { ...getBackupInfo(), ok: false, error: '이미 백업 중이에요.' }
  running = true
  try {
    const conn = getDb()
    if (conn.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('기록 파일 검사에 실패해서 백업을 건너뛰었어요.')
    }
    const root = backupRoot()
    const name = dateName(new Date())
    const tmp = join(root, `${name}.partial`)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    await conn.backup(join(tmp, DB_NAME))
    const settingsFile = settings().path
    if (existsSync(settingsFile)) copyFileSync(settingsFile, join(tmp, 'settings.json'))
    const final = join(root, name)
    rmSync(final, { recursive: true, force: true })
    renameSync(tmp, final)
    // keep the newest N date folders (+ remove leftovers of interrupted runs)
    for (const old of foldersToDelete(listNames(), BACKUP_KEEP)) {
      rmSync(join(root, old), { recursive: true, force: true })
    }
    for (const n of listNames()) {
      if (/^\d{4}-\d{2}-\d{2}\.partial$/.test(n) && n !== `${name}.partial`) rmSync(join(root, n), { recursive: true, force: true })
    }
    return { ...getBackupInfo(), ok: true }
  } catch (e) {
    const error = (e as Error)?.message ?? String(e)
    console.warn('[backup] failed:', error)
    return { ...getBackupInfo(), ok: false, error }
  } finally {
    running = false
  }
}

let timer: NodeJS.Timeout | null = null
let first: NodeJS.Timeout | null = null

function backupIfNewDay(): void {
  try {
    if (!needsBackup(listNames(), dateName(new Date()))) return
  } catch (e) {
    console.warn('[backup] check failed:', (e as Error)?.message)
    return
  }
  void runBackup()
}

export function initBackup(): void {
  first = setTimeout(backupIfNewDay, FIRST_RUN_DELAY_MS)
  timer = setInterval(backupIfNewDay, CHECK_EVERY_MS)
}

export function disposeBackup(): void {
  if (first) clearTimeout(first)
  if (timer) clearInterval(timer)
  first = timer = null
}

export function registerBackupIpc(): void {
  handle('shell:backupNow', () => runBackup())
  handle('shell:backupInfo', () => getBackupInfo())
  handle('shell:backupOpenFolder', async () => {
    mkdirSync(backupRoot(), { recursive: true })
    await shell.openPath(backupRoot())
  })
}

// ---- corruption check at start-up ----

/** Newest backup whose DB opens and passes quick_check, or null. */
function findRestorable(): string | null {
  for (const n of sortBackups(listNames())) {
    const file = join(backupRoot(), n, DB_NAME)
    if (!existsSync(file)) continue
    let c: Database.Database | null = null
    try {
      c = new Database(file, { readonly: true, fileMustExist: true })
      if (c.pragma('quick_check', { simple: true }) === 'ok') return n
    } catch {
      /* try an older one */
    } finally {
      try {
        c?.close()
      } catch {
        /* ignore */
      }
    }
  }
  return null
}

/** Keep the damaged files next to the DB (never delete them): hub.db.broken-<time>, hub.db-wal..., hub.db-shm... */
function setAsideBroken(): void {
  const stamp = stampName(new Date())
  const base = dbFilePath()
  for (const suffix of ['', '-wal', '-shm']) {
    const f = base + suffix
    if (existsSync(f)) renameSync(f, `${f}.broken-${stamp}`)
  }
}

/** Start-up questions come before any app window exists, so Windows may put a plain message box behind the
 *  program the user is working in. Give it a short-lived, tiny, always-on-top owner window (an owned dialog is
 *  always kept above its owner), try to take the focus, and flash the taskbar button in case Windows refuses.
 *  The helper window has no page, no preload and the safe web defaults; it is destroyed before returning. */
function showFrontMessageBox(opts: Electron.MessageBoxSyncOptions): number {
  let owner: BrowserWindow | null = null
  try {
    const wa = screen.getPrimaryDisplay().workArea
    owner = new BrowserWindow({
      width: 1,
      height: 1,
      x: Math.round(wa.x + wa.width / 2),
      y: Math.round(wa.y + wa.height / 2),
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      show: false,
      title: 'AI Hub',
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    })
    owner.setAlwaysOnTop(true, 'screen-saver')
    owner.show()
    owner.moveTop()
    owner.focus()
    owner.flashFrame(true) // if the foreground is still refused, the taskbar button blinks until the user comes
  } catch (e) {
    console.warn('[db] could not make the front owner window:', (e as Error)?.message)
    try {
      owner?.destroy()
    } catch {
      /* ignore */
    }
    owner = null
  }
  try {
    return owner ? dialog.showMessageBoxSync(owner, opts) : dialog.showMessageBoxSync(opts)
  } finally {
    try {
      owner?.destroy()
    } catch {
      /* ignore */
    }
  }
}

/** Opens the DB. If it will not open or fails PRAGMA quick_check, asks the user (restore / open as is / quit).
 *  Returns false when the app should quit. Never restores without asking. */
export function openDbWithRecovery(): boolean {
  let problem = ''
  try {
    const conn = openDb()
    const r = conn.pragma('quick_check', { simple: true })
    if (r === 'ok') return true
    problem = String(r)
  } catch (e) {
    problem = (e as Error)?.message ?? String(e)
  }
  console.warn('[db] problem found at start-up:', problem)

  const backup = findRestorable()
  const buttons = backup ? ['가장 최근 백업으로 되돌리기', '그대로 열기', '끝내기'] : ['그대로 열기', '끝내기']
  const pick = showFrontMessageBox({
    type: 'warning',
    title: 'AI Hub',
    message: '기록 파일이 손상된 것 같아요.',
    detail: backup
      ? `${backup} 날짜의 백업이 있어요. 되돌려도 손상된 파일은 지우지 않고 옆에 남겨 둬요(이름 끝에 .broken-시각).`
      : '쓸 수 있는 백업이 아직 없어요. 그대로 열면 일부 기록이 안 보이거나 오류가 날 수 있어요.',
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true
  })
  const choice = buttons[pick]

  if (choice === '끝내기') return false
  try {
    if (choice === '가장 최근 백업으로 되돌리기' && backup) {
      closeDb()
      setAsideBroken()
      copyFileSync(join(backupRoot(), backup, DB_NAME), dbFilePath())
    }
    openDb() // "open as is" (or the restored copy)
    return true
  } catch (e) {
    showFrontMessageBox({
      type: 'error',
      title: 'AI Hub',
      message: '기록 파일을 열 수 없어요.',
      detail: String((e as Error)?.message ?? e),
      buttons: ['확인'],
      noLink: true
    })
    return false
  }
}

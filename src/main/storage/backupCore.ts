// [shell] Pure helpers for the daily backup (no electron / fs imports, so they can be tested without the app).

export const BACKUP_KEEP = 7

const DATE_NAME = /^\d{4}-\d{2}-\d{2}$/
const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** Local date as YYYY-MM-DD (the backup folder name). */
export function dateName(d: Date): string {
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Local time as YYYYMMDD-HHMMSS (suffix for ".broken-" files). */
export function stampName(d: Date): string {
  return `${pad(d.getFullYear(), 4)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export const isBackupName = (name: string): boolean => DATE_NAME.test(name)

/** Valid backup folder names, newest first. Anything else in the folder is ignored. */
export function sortBackups(names: string[]): string[] {
  return names.filter(isBackupName).sort().reverse()
}

/** Folder names to delete so only the newest `keep` remain. Never returns a non-date name. */
export function foldersToDelete(names: string[], keep: number = BACKUP_KEEP): string[] {
  return sortBackups(names).slice(Math.max(0, keep))
}

/** True when there is no backup folder for `today` yet. */
export const needsBackup = (names: string[], today: string): boolean => !names.includes(today)

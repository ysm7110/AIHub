// [cc/mcp] "Is this program runnable on this PC?" for the MCP add confirmation. Pure: the file check is passed in,
// so it can be tested without the app. It looks where a spawned CLI would look: the app's own PATH (a program
// installed while the app runs is not found until the app restarts, which is also true for the CLI the app starts).

/**
 * true when `command` is an existing file, or is found in one of the PATH folders (Windows: also with the
 * PATHEXT endings such as .exe / .cmd). A name with a folder part is checked as written, never searched.
 */
export function isOnPath(
  command: string,
  env: Record<string, string | undefined>,
  isFile: (path: string) => boolean,
  win: boolean = process.platform === 'win32'
): boolean {
  const cmd = command.trim()
  if (!cmd) return false
  const sep = win ? '\\' : '/'
  const exts = win ? ['', ...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : ['']
  const dirs = /[\\/]/.test(cmd) ? [''] : (env.PATH || '').split(win ? ';' : ':').filter(Boolean)
  for (const dir of dirs) {
    const base = dir ? `${dir.replace(/[\\/]+$/, '')}${sep}${cmd}` : cmd
    for (const ext of exts) if (isFile(base + ext)) return true
  }
  return false
}

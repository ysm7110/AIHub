// [terminal] Allow-list of shells. The renderer sends only an id; the executable path is found here.
import { existsSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { TerminalShellId, TerminalShellInfo } from '../../shared/ipc'

export interface ResolvedShell extends TerminalShellInfo {
  file: string
  args: string[]
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function findOnPath(exe: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const p = join(dir.replace(/^"|"$/g, ''), exe)
    if (isFile(p)) return p
  }
  return null
}

function firstFile(list: (string | undefined)[]): string | null {
  for (const p of list) if (p && isFile(p)) return p
  return null
}

function powershell(): ResolvedShell | null {
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
  const pwsh = firstFile([join(pf, 'PowerShell', '7', 'pwsh.exe')]) ?? findOnPath('pwsh.exe')
  if (pwsh) return { id: 'powershell', label: 'PowerShell 7', file: pwsh, args: ['-NoLogo'] }
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const ps = firstFile([join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')])
  return ps ? { id: 'powershell', label: 'PowerShell', file: ps, args: ['-NoLogo'] } : null
}

function cmd(): ResolvedShell | null {
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const file = firstFile([join(root, 'System32', 'cmd.exe')])
  return file ? { id: 'cmd', label: '명령 프롬프트 (cmd)', file, args: [] } : null
}

function gitBash(): ResolvedShell | null {
  const file = firstFile([
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : undefined
  ])
  return file && existsSync(file) ? { id: 'gitbash', label: 'Git Bash', file, args: ['--login', '-i'] } : null
}

/** Installed shells, default (PowerShell) first. Checked on every call so a fresh install shows up without restart. */
export function listShells(): ResolvedShell[] {
  return [powershell(), cmd(), gitBash()].filter((s): s is ResolvedShell => !!s)
}

/** Shell for an id; unknown / missing id = the default (first installed). */
export function resolveShell(id: TerminalShellId | undefined): ResolvedShell {
  const all = listShells()
  const found = all.find((s) => s.id === id) ?? all[0]
  if (!found) throw new Error('사용할 수 있는 셸을 찾지 못했어요.')
  return found
}

// [cc] Locate the user's Claude Code CLI (claude.exe) and read its version.
// Order: settings claudeCode.exePath -> `where claude` (PATH) -> %USERPROFILE%\.local\bin\claude.exe
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** Only real executables: the SDK spawns this path directly (no shell), so .cmd/.ps1 shims won't work. */
const usable = (p: string): boolean => isAbsolute(p) && /\.exe$/i.test(p) && isFile(p)

export function configuredExePath(): string {
  const v = settings().get('claudeCode')?.exePath
  return typeof v === 'string' ? v.trim() : ''
}

function fromPath(): string | null {
  try {
    const out = execFileSync('where.exe', ['claude'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    return (
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => usable(l)) ?? null
    )
  } catch {
    return null
  }
}

let cached: { path: string | null; version: string | null; error?: string } | null = null

export function resetExeCache(): void {
  cached = null
}

function resolve(): { path: string | null; error?: string } {
  const configured = configuredExePath()
  if (configured) {
    if (usable(configured)) return { path: configured }
    return { path: null, error: `설정된 경로에 claude.exe 가 없어요: ${configured}` }
  }
  const viaPath = fromPath()
  if (viaPath) return { path: viaPath }
  const fallback = join(homedir(), '.local', 'bin', 'claude.exe')
  if (existsSync(fallback) && usable(fallback)) return { path: fallback }
  return { path: null }
}

function readVersion(exe: string): Promise<string | null> {
  return new Promise((res) => {
    execFile(exe, ['--version'], { timeout: 10000, windowsHide: true }, (err, stdout) => {
      if (err) return res(null)
      const m = String(stdout).match(/\d+\.\d+\.\d+/)
      res(m ? m[0] : String(stdout).trim().slice(0, 40) || null)
    })
  })
}

export async function getStatus(): Promise<CcStatus> {
  // A miss is never cached: the user may have just installed Claude Code
  if (!cached || !cached.path) {
    const r = resolve()
    cached = { path: r.path, version: r.path ? await readVersion(r.path) : null, error: r.error }
  }
  return {
    engine: 'claude',
    found: !!cached.path,
    path: cached.path,
    version: cached.version,
    configuredPath: configuredExePath(),
    error: cached.error
  }
}

/** Path to spawn, or null. */
export async function exePath(): Promise<string | null> {
  return (await getStatus()).path
}

/** Validate and save a user-chosen path ('' = auto). Throws with a Korean message on bad input. */
export function setConfiguredExePath(p: string): void {
  const v = String(p ?? '').trim()
  if (v.length > 1024) throw new Error('경로가 너무 길어요.')
  if (v && !usable(v)) throw new Error('claude.exe 파일의 전체 경로를 입력해 주세요. (예: C:\\Users\\이름\\.local\\bin\\claude.exe)')
  settings().set('claudeCode', { exePath: v })
  resetExeCache()
}

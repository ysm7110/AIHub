// [cc] Locate the user's Claude Code CLI (claude.exe) and read its version.
// Order: settings claudeCode.exePath -> `where claude` (PATH) -> %USERPROFILE%\.local\bin\claude.exe
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'
import { cachedLookup, fileKind, runQuick, whereLookup } from './proc'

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

async function fromPath(): Promise<{ path: string | null; failed: boolean }> {
  const w = await whereLookup('claude')
  return { path: w.lines.find((l) => usable(l)) ?? null, failed: w.kind === 'error' }
}

interface Found {
  path: string | null
  version: string | null
  error?: string
  /** a step of a miss could not be checked (where.exe failed, the fixed place could not be read): not "missing" */
  lookupFailed?: boolean
}

async function resolve(): Promise<{ path: string | null; error?: string; lookupFailed?: boolean }> {
  const configured = configuredExePath()
  if (configured) {
    if (usable(configured)) return { path: configured }
    return { path: null, error: `설정된 경로에 claude.exe 가 없어요: ${configured}` }
  }
  const viaPath = await fromPath()
  if (viaPath.path) return { path: viaPath.path }
  const fallback = join(homedir(), '.local', 'bin', 'claude.exe')
  if (existsSync(fallback) && usable(fallback)) return { path: fallback }
  return { path: null, lookupFailed: viaPath.failed || fileKind(fallback) === 'error' }
}

async function readVersion(exe: string): Promise<string | null> {
  const r = await runQuick(exe, ['--version'], 10_000)
  if (!r.ok) return null
  const m = r.stdout.match(/\d+\.\d+\.\d+/)
  return m ? m[0] : r.stdout.trim().slice(0, 40) || null
}

// A miss is never cached: the user may have just installed Claude Code. Concurrent callers share one lookup.
const lookup = cachedLookup<Found>(
  async () => {
    const r = await resolve()
    return { path: r.path, version: r.path ? await readVersion(r.path) : null, error: r.error, lookupFailed: r.lookupFailed }
  },
  (f) => !!f.path
)

export function resetExeCache(): void {
  lookup.reset()
}

const statusOf = (f: Found): CcStatus => ({
  engine: 'claude',
  found: !!f.path,
  path: f.path,
  version: f.version,
  configuredPath: configuredExePath(),
  error: f.error
})

export async function getStatus(): Promise<CcStatus> {
  return statusOf(await lookup.get())
}

/** getStatus + whether a miss could really be checked (../cliSetup/setup.ts: an unchecked miss never installs) */
export async function probeStatus(): Promise<{ status: CcStatus; lookupFailed: boolean }> {
  const f = await lookup.get()
  return { status: statusOf(f), lookupFailed: !f.path && !!f.lookupFailed }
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

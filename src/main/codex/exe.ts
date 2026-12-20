// [cc/codex] Locate the user's OpenAI Codex CLI (codex.exe) and read its version.
// Order: settings codex.exePath -> %APPDATA%\npm global install (vendor exe) -> `where codex` (resolve the
// vendor exe next to the npm shim) -> the official standalone place %LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe.
// The SDK spawns the path directly (no shell), so .cmd/.ps1 shims are never used: we always resolve the native
// vendor codex.exe.
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'
import { cachedLookup, fileKind, runQuick, whereLookup } from '../claudeCode/proc'

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

const usable = (p: string): boolean => isAbsolute(p) && /\.exe$/i.test(p) && isFile(p)

const TRIPLE = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
const PLATFORM_PKG = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64'

/** Vendor exe candidates inside an npm `node_modules` folder that holds @openai/codex. */
function vendorCandidates(nodeModules: string): string[] {
  const roots = [
    join(nodeModules, '@openai', 'codex', 'node_modules', '@openai', PLATFORM_PKG, 'vendor', TRIPLE),
    join(nodeModules, '@openai', PLATFORM_PKG, 'vendor', TRIPLE) // hoisted install
  ]
  return roots.flatMap((r) => [join(r, 'bin', 'codex.exe'), join(r, 'codex', 'codex.exe')])
}

export function configuredExePath(): string {
  const v = (settings().get('codex') as { exePath?: unknown } | undefined)?.exePath
  return typeof v === 'string' ? v.trim() : ''
}

function fromAppData(): string | null {
  const appData = process.env.APPDATA
  if (!appData) return null
  return vendorCandidates(join(appData, 'npm', 'node_modules')).find(usable) ?? null
}

async function fromPath(): Promise<{ path: string | null; failed: boolean }> {
  const w = await whereLookup('codex')
  for (const line of w.lines) {
    if (!isAbsolute(line)) continue
    // a real codex.exe on PATH (e.g. a standalone install)
    if (/\.exe$/i.test(line) && basename(line).toLowerCase() === 'codex.exe' && usable(line)) return { path: line, failed: false }
    // npm shim (codex.cmd / codex.ps1 / codex): the package lives in <shim dir>\node_modules
    const hit = vendorCandidates(join(dirname(line), 'node_modules')).find(usable)
    if (hit) return { path: hit, failed: false }
  }
  return { path: null, failed: w.kind === 'error' }
}

/**
 * The official standalone install (checked in its install.ps1, 2026-12-21): %LOCALAPPDATA%\Programs\OpenAI\Codex\bin
 * is a junction to %CODEX_HOME%\packages\standalone\current\bin and is added to the user PATH, which an app that
 * is already running does not see. So this exact place is looked at too (last, the order above is unchanged).
 */
export function standaloneCodexExe(): string | null {
  const local = process.env.LOCALAPPDATA
  if (!local) return null
  const p = join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')
  return usable(p) ? p : null
}

/** Folders the npm launcher would put on PATH for this exe (bundled rg.exe etc.). */
export function codexPathDirs(exe: string): string[] {
  // standalone: bin is a junction, the side folders (codex-path\rg.exe) sit next to its real target
  let real = exe
  try {
    real = realpathSync.native(exe)
  } catch {
    real = exe
  }
  const out: string[] = []
  for (const p of real === exe ? [exe] : [real, exe]) {
    const parent = dirname(dirname(p))
    if (basename(dirname(p)).toLowerCase() === 'bin') out.push(join(parent, 'codex-path'))
    else if (basename(dirname(p)).toLowerCase() === 'codex') out.push(join(parent, 'path'))
  }
  return [...new Set(out)].filter(isDir)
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
    return { path: null, error: `설정된 경로에 codex.exe 가 없어요: ${configured}` }
  }
  const a = fromAppData()
  if (a) return { path: a }
  const w = await fromPath()
  const p = w.path ?? standaloneCodexExe()
  if (p) return { path: p }
  const local = process.env.LOCALAPPDATA
  const fixedFailed = !!local && fileKind(join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')) === 'error'
  return { path: null, lookupFailed: w.failed || fixedFailed }
}

async function readVersion(exe: string): Promise<string | null> {
  const r = await runQuick(exe, ['--version'], 10_000)
  if (!r.ok) return null
  const m = r.stdout.match(/\d+\.\d+\.\d+/)
  return m ? m[0] : r.stdout.trim().slice(0, 40) || null
}

// A miss is never cached: the user may have just installed Codex. Concurrent callers share one lookup.
const lookup = cachedLookup<Found>(
  async () => {
    const r = await resolve()
    return { path: r.path, version: r.path ? await readVersion(r.path) : null, error: r.error, lookupFailed: r.lookupFailed }
  },
  (f) => !!f.path
)

export function resetCodexExeCache(): void {
  lookup.reset()
}

const statusOf = (f: Found): CcStatus => ({
  engine: 'codex',
  found: !!f.path,
  path: f.path,
  version: f.version,
  configuredPath: configuredExePath(),
  error: f.error
})

export async function getCodexStatus(): Promise<CcStatus> {
  return statusOf(await lookup.get())
}

/** getCodexStatus + whether a miss could really be checked (../cliSetup/setup.ts: an unchecked miss never installs) */
export async function probeCodexStatus(): Promise<{ status: CcStatus; lookupFailed: boolean }> {
  const f = await lookup.get()
  return { status: statusOf(f), lookupFailed: !f.path && !!f.lookupFailed }
}

/** Path to spawn, or null. */
export async function codexExePath(): Promise<string | null> {
  return (await getCodexStatus()).path
}

/** Validate and save a user-chosen path ('' = auto). Throws with a Korean message on bad input. */
export function setCodexExePath(p: string): void {
  // allow pasting "%APPDATA%\npm\..." as shown in the hint
  const v = String(p ?? '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .replace(/%([A-Za-z0-9_]+)%/g, (m, k: string) => process.env[k] ?? m)
  if (v.length > 1024) throw new Error('경로가 너무 길어요.')
  if (v && !usable(v)) {
    throw new Error(
      'codex.exe 파일의 전체 경로를 입력해 주세요. (codex.cmd 는 쓸 수 없어요. 예: %APPDATA%\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe)'
    )
  }
  settings().set('codex', { exePath: v })
  resetCodexExeCache()
}

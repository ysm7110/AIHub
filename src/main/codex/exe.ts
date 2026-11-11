// [cc/codex] Locate the user's OpenAI Codex CLI (codex.exe) and read its version.
// Order: settings codex.exePath -> %APPDATA%\npm global install (vendor exe) -> `where codex` (resolve the
// vendor exe next to the npm shim). The SDK spawns the path directly (no shell), so .cmd/.ps1 shims are
// never used: we always resolve the native vendor codex.exe.
import { execFile, execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'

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

function fromPath(): string | null {
  let out = ''
  try {
    out = execFileSync('where.exe', ['codex'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  } catch {
    return null
  }
  for (const line of out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (!isAbsolute(line)) continue
    // a real codex.exe on PATH (e.g. a standalone install)
    if (/\.exe$/i.test(line) && basename(line).toLowerCase() === 'codex.exe' && usable(line)) return line
    // npm shim (codex.cmd / codex.ps1 / codex): the package lives in <shim dir>\node_modules
    const hit = vendorCandidates(join(dirname(line), 'node_modules')).find(usable)
    if (hit) return hit
  }
  return null
}

/** Folders the npm launcher would put on PATH for this exe (bundled rg.exe etc.). */
export function codexPathDirs(exe: string): string[] {
  const parent = dirname(dirname(exe))
  if (basename(dirname(exe)).toLowerCase() === 'bin') return [join(parent, 'codex-path')].filter(isDir)
  if (basename(dirname(exe)).toLowerCase() === 'codex') return [join(parent, 'path')].filter(isDir)
  return []
}

let cached: { path: string | null; version: string | null; error?: string } | null = null

export function resetCodexExeCache(): void {
  cached = null
}

function resolve(): { path: string | null; error?: string } {
  const configured = configuredExePath()
  if (configured) {
    if (usable(configured)) return { path: configured }
    return { path: null, error: `설정된 경로에 codex.exe 가 없어요: ${configured}` }
  }
  const p = fromAppData() ?? fromPath()
  return { path: p }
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

export async function getCodexStatus(): Promise<CcStatus> {
  // A miss is never cached: the user may have just installed Codex
  if (!cached || !cached.path) {
    const r = resolve()
    cached = { path: r.path, version: r.path ? await readVersion(r.path) : null, error: r.error }
  }
  return {
    engine: 'codex',
    found: !!cached.path,
    path: cached.path,
    version: cached.version,
    configuredPath: configuredExePath(),
    error: cached.error
  }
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

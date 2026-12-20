// [cc/antigravity] [설치하고 켜기]: the pure parts (no imports at run time; tested by scripts/agy-install.test.mjs).
// Everything that ends up on the PowerShell command line is built here from constants only. The renderer can pick
// 'install' or 'login' and nothing else: no command, no address, no path ever comes from it.
//
// How the window is opened (./install.ts): Node spawns a console program with STARTF_USESTDHANDLES (stdio pipes or
// NUL), so a powershell.exe started straight from Electron would write into those handles, not into a window, and
// in `npm run dev` it would share the terminal's console instead of opening one. So a small launcher powershell
// (no window of its own, it only waits) runs `Start-Process` (ShellExecute = a new, normal console window with
// its own console) for the visible window and waits for that one process to end. The visible window runs the
// fixed script below, passed as -EncodedCommand (base64 of UTF-16LE) so no quoting of it is ever needed.

export type AgyInstallMode = 'install' | 'login'
export type AgyInstallPhase = 'idle' | 'checking' | 'open' | 'done' | 'failed'
/** why the phase is what it is (absent = nothing to tell) */
export type AgyInstallReason = 'skipped' | 'notFound' | 'badPath' | 'spawn' | 'needInstall' | 'lookup'
/** result of one agy lookup: error = the lookup itself threw (NOT the same as "not installed") */
export type AgyLook = 'found' | 'missing' | 'error'

/** The official installer (Google). Fixed in code on purpose: no setting can change it. */
export const AGY_INSTALL_URL = 'https://antigravity.google/cli/install.ps1'
/** Where the installer puts agy (same place ./exe.ts looks first). */
export const AGY_DEFAULT_EXE = String.raw`agy\bin\agy.exe`
/**
 * The agy sub command that signs in. NOT VERIFIED (2026-12-20): agy was not installed on the PC this was written
 * on. After installing, run `agy --help` and fix this one constant if the command is named differently (plain
 * `agy` with no sub command also starts the sign-in on first use).
 */
export const AGY_LOGIN_ARG = 'login'
/** launcher exit code: Start-Process itself failed (no window was opened) */
export const LAUNCH_FAILED_CODE = 3
/** launcher exit code: waiting for the window failed (not a normal close) */
export const WAIT_FAILED_CODE = 4
/** env names the login window reads the found agy from (values set by main from its own lookup, never parsed) */
export const AGY_EXE_ENV = 'AIHUB_AGY_EXE'
export const AGY_ARG_ENV = 'AIHUB_AGY_ARG'

/** One script for the visible window. ASCII only (Windows PowerShell 5.1 may garble other text in the console). */
export function windowScript(mode: AgyInstallMode): string {
  if (mode !== 'install' && mode !== 'login') throw new Error('bad mode')
  const done = `Write-Host 'Close this window and go back to AI Hub.'`
  const install = [
    `try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}`,
    `Write-Host 'AI Hub: installing the Antigravity CLI (agy)...'`,
    `try {`,
    `  $src = Invoke-RestMethod -Uri '${AGY_INSTALL_URL}' -MaximumRedirection 0 -ErrorAction Stop`,
    `  Invoke-Expression $src`,
    `} catch {`,
    `  Write-Host ('Install failed: ' + $_.Exception.Message) -ForegroundColor Red`,
    `  ${done}`,
    `  return`,
    `}`,
    `$agy = Join-Path $env:LOCALAPPDATA '${AGY_DEFAULT_EXE}'`,
    `$pre = @()`
  ]
  const login = [
    `$agy = [Environment]::GetEnvironmentVariable('${AGY_EXE_ENV}')`,
    `$pre = @()`,
    `$arg = [Environment]::GetEnvironmentVariable('${AGY_ARG_ENV}')`,
    `if ($arg) { $pre = @($arg) }`
  ]
  const tail = [
    `if (-not $agy -or -not (Test-Path -LiteralPath $agy -PathType Leaf)) {`,
    `  Write-Host 'agy.exe was not found.' -ForegroundColor Red`,
    `  ${done}`,
    `  return`,
    `}`,
    `$global:LASTEXITCODE = 0`,
    `try { & $agy @pre --version } catch {`,
    `  Write-Host ('agy did not start: ' + $_.Exception.Message) -ForegroundColor Red`,
    `  ${done}`,
    `  return`,
    `}`,
    `if ($LASTEXITCODE -ne 0) {`,
    `  Write-Host ('agy --version failed (exit code ' + $LASTEXITCODE + ').') -ForegroundColor Red`,
    `  ${done}`,
    `  return`,
    `}`,
    `Write-Host 'AI Hub: sign in with Google in the browser. When it is done, close this window.'`,
    `& $agy @pre ${AGY_LOGIN_ARG}`
  ]
  return [...(mode === 'install' ? install : login), ...tail].join('\r\n')
}

/** -EncodedCommand value: base64 of the UTF-16LE text */
export function encodePs(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/**
 * Arguments for the launcher powershell.exe (spawned by full path, shell:false). The visible window is the same
 * powershell.exe, found again from $env:SystemRoot inside the launcher, with -NoLogo -NoProfile -NoExit so an error
 * stays readable until the person closes it. WaitForExit waits for that one process only (not for a browser the
 * sign-in may start).
 */
export function launcherArgs(mode: AgyInstallMode): string[] {
  const b64 = encodePs(windowScript(mode))
  const launcher = [
    `$ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'`,
    `try { $p = Start-Process -FilePath $ps -ArgumentList '-NoLogo','-NoProfile','-NoExit','-EncodedCommand','${b64}' -PassThru -ErrorAction Stop } catch { exit ${LAUNCH_FAILED_CODE} }`,
    `if (-not $p) { exit ${LAUNCH_FAILED_CODE} }`,
    `try { $p.WaitForExit() } catch { exit ${WAIT_FAILED_CODE} }`,
    `exit 0`
  ].join('; ')
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher]
}

/** launcher ended: only exit code 0 is a normal close of the window; anything else (3, 4, null = killed) failed */
export function launcherFailed(code: number | null): boolean {
  return code !== 0
}

/**
 * Copy of an env for the launcher: CLAUDECODE / AIHUB_AGY_EXE / AIHUB_AGY_ARG removed in ANY letter case (Windows env
 * names are case-insensitive, a plain object copy is not), then only the given values put back.
 */
export function cleanEnv(src: Record<string, string | undefined>, put: Record<string, string> = {}): Record<string, string | undefined> {
  const drop = new Set(['CLAUDECODE', AGY_EXE_ENV, AGY_ARG_ENV])
  const env: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(src)) if (!drop.has(k.toUpperCase())) env[k] = v
  for (const [k, v] of Object.entries(put)) if (k === AGY_EXE_ENV || k === AGY_ARG_ENV) env[k] = v
  return env
}

/** cc:agyInstall request: nothing, or a plain object with only { mode: 'install' | 'login' }. Anything else is refused. */
export function parseInstallReq(req: unknown): AgyInstallMode {
  if (req === undefined || req === null) return 'install'
  if (typeof req !== 'object') throw new Error('잘못된 값')
  const proto = Object.getPrototypeOf(req)
  if (proto !== Object.prototype && proto !== null) throw new Error('잘못된 값')
  const keys = Reflect.ownKeys(req)
  if (keys.some((k) => k !== 'mode')) throw new Error('잘못된 값')
  const desc = Object.getOwnPropertyDescriptor(req, 'mode')
  if (!desc) return 'install'
  if (!('value' in desc)) throw new Error('잘못된 값') // a getter is never run
  const mode: unknown = desc.value
  if (mode === undefined) return 'install'
  if (mode !== 'install' && mode !== 'login') throw new Error('잘못된 값')
  return mode
}

/** settings antigravity.termsAcceptedAt: an ISO time written by main when the person confirmed the terms */
export function termsOk(v: unknown): boolean {
  return typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))
}

/** text key of the refusal, or null = may go on */
export function startGate(g: { enabled: boolean; termsAccepted: boolean; busy: boolean }): string | null {
  if (!g.enabled) return 'refuse.off'
  if (!g.termsAccepted) return 'refuse.terms'
  if (g.busy) return 'refuse.busy'
  return null
}

/** right before the real spawn (after every await): still on AND terms still accepted; text key of the stop or null */
export function spawnGate(g: { enabled: boolean; termsAccepted: boolean }): string | null {
  if (!g.enabled) return 'refuse.off'
  if (!g.termsAccepted) return 'refuse.terms'
  return null
}

export type AgyStartPlan =
  | { open: true; mode: AgyInstallMode }
  | { open: false; phase: 'done' | 'failed'; reason: AgyInstallReason }

/**
 * After the first lookup. The internet installer runs ONLY for mode 'install' with agy really missing:
 * install + found = nothing to do / login + missing = stop (press install) / lookup error = stop (never install).
 */
export function planStart(mode: AgyInstallMode, look: AgyLook): AgyStartPlan {
  if (look === 'error') return { open: false, phase: 'failed', reason: 'lookup' }
  if (mode === 'login') return look === 'found' ? { open: true, mode: 'login' } : { open: false, phase: 'failed', reason: 'needInstall' }
  return look === 'found' ? { open: false, phase: 'done', reason: 'skipped' } : { open: true, mode: 'install' }
}

/** After the window closed (or could not be opened) and agy was looked up again. A launch failure wins over found. */
export function afterExit(e: {
  mode: AgyInstallMode
  allowed: boolean
  look: AgyLook
  launchFailed: boolean
  configuredPath: string
  configuredExists: boolean
}): { phase: AgyInstallPhase; reason?: AgyInstallReason } {
  if (!e.allowed) return { phase: 'idle' }
  if (e.launchFailed) return { phase: 'failed', reason: 'spawn' }
  if (e.look === 'found') return { phase: 'done' }
  if (e.look === 'error') return { phase: 'failed', reason: 'lookup' }
  if (e.configuredPath && !e.configuredExists) return { phase: 'failed', reason: 'badPath' }
  return { phase: 'failed', reason: e.mode === 'login' ? 'needInstall' : 'notFound' }
}

/** text key of the state's one line */
export function stateTextKey(phase: AgyInstallPhase, mode: AgyInstallMode | null, reason?: AgyInstallReason): string {
  if (phase === 'failed') return `fail.${reason ?? 'notFound'}`
  if (phase === 'open') return mode === 'login' ? 'state.openLogin' : 'state.open'
  if (phase === 'done') return reason === 'skipped' ? 'state.skipped' : 'state.done'
  if (phase === 'checking') return 'state.checking'
  return ''
}

export interface AgyConfig {
  terms: string
  text: Record<string, string>
}

const TEXT_MAX = 500
/** the terms dialog's own words: a user file could swap yes/no so [취소] records consent. Never overridable. */
export const LOCKED_TEXT_KEYS: readonly string[] = ['confirm.title', 'confirm.yes', 'confirm.no']

/** defaults + the user's file: only known, unlocked text keys with a string value change; terms never does. */
export function mergeAgyConfig(defaults: unknown, user: unknown): AgyConfig {
  const d = (defaults ?? {}) as { terms?: unknown; text?: unknown }
  const text: Record<string, string> = {}
  if (d.text && typeof d.text === 'object') {
    for (const [k, v] of Object.entries(d.text as Record<string, unknown>)) if (typeof v === 'string') text[k] = v
  }
  const u = (user && typeof user === 'object' ? (user as { text?: unknown }).text : null) as Record<string, unknown> | null
  if (u && typeof u === 'object' && !Array.isArray(u)) {
    for (const [k, v] of Object.entries(u)) {
      if (Object.prototype.hasOwnProperty.call(text, k) && !LOCKED_TEXT_KEYS.includes(k) && typeof v === 'string' && v.trim() && v.length <= TEXT_MAX) text[k] = v
    }
  }
  return { terms: typeof d.terms === 'string' ? d.terms : '', text }
}

/** {name} -> vars.name ('' when missing) */
export function fill(s: string, vars: Record<string, string> = {}): string {
  return s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '')
}

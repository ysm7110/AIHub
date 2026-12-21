// [cc/cliSetup] Install / sign-in windows for Claude Code, Codex and Antigravity: the pure parts (no imports at run
// time; tested by scripts/cli-setup.test.mjs without the app). Moved from src/main/antigravity/installCore.ts and
// widened to three programs. Everything that ends up on a PowerShell command line is built here from the constants
// below only. The renderer picks a tool ('claude' | 'codex' | 'antigravity') and a mode ('install' | 'login') and
// nothing else: no command, no address, no path ever comes from it.
//
// How the window is opened (./setup.ts): Node spawns a console program with STARTF_USESTDHANDLES (stdio pipes or
// NUL), so a powershell.exe started straight from Electron would write into those handles, not into a window, and
// in `npm run dev` it would share the terminal's console instead of opening one. So a small launcher powershell (no
// window of its own, it only waits) runs `Start-Process` (ShellExecute = a new, normal console window) for the
// visible window and waits for that one process to end. The visible window runs the fixed script below, passed as
// -EncodedCommand (base64 of UTF-16LE) so no quoting of it is ever needed.
//
// Install: the visible window starts ONE more powershell in the same console for the download + the official
// installer. Both official installers call `exit` on errors, and `exit` inside Invoke-Expression ends the whole
// PowerShell, so in the window itself it would close it before the error can be read. In the child it only ends the
// child; the window then reports the exit code and stops.
//
// Download (checked 2026-12-21 on Windows PowerShell 5.1): Invoke-RestMethod/Invoke-WebRequest with
// -MaximumRedirection 0 -ErrorAction Stop throw on a 302 WITHOUT the response (no Location to read). So the download
// uses System.Net.HttpWebRequest with AllowAutoRedirect = $false. Claude, Codex (checked 2026-12-21: both answer
// 302): the first answer must be EXACTLY 302 with Location EXACTLY the fixed final address, the second (again
// without redirects) EXACTLY 200; anything else (also a first 200 / 301 / 303 / 307 / 308) = stop, nothing is run.
// Antigravity has no final address = its first answer must be 200. (downloadVerdict below is the same rule.)
// TLS: SecurityProtocol is SET to TLS 1.2 (+ 1.3 when this .NET knows it), never OR-ed into the old value, and
// checked afterwards (an old protocol still on or TLS 1.2 missing = stop before any download).
// No -ExecutionPolicy anywhere: Invoke-Expression of downloaded text is not subject to it (same as before for agy).

export type CliTool = 'claude' | 'codex' | 'antigravity'
export type CliMode = 'install' | 'login'
/** one word per tool (the row's status word: text `status.<status>`) */
export type CliStatus = 'checking' | 'missing' | 'loginNeeded' | 'loginUnknown' | 'open' | 'ready' | 'failed' | 'off'
/** why the status is what it is (absent = nothing to tell) */
export type CliReason =
  | 'skipped'
  | 'notFound'
  | 'badPath'
  | 'otherInstall'
  | 'otherUnknown'
  | 'spawn'
  | 'needInstall'
  | 'lookup'
  | 'off'
  | 'terms'
  /** a recent run said the sign-in was lost (./authCore.ts) */
  | 'expired'
/** one lookup of the program: error = the lookup itself failed (NOT the same as "not installed") */
export type CliLook = 'found' | 'missing' | 'error'
/** official status command: in / out / could not tell (never guessed as "out") */
export type CliLogin = 'in' | 'out' | 'unknown'
/** traces of another install method (npm, bun, Scoop, winget, shims, PATH): error = could not check */
export type CliOther = 'none' | 'found' | 'error'

export const CLI_TOOLS: readonly CliTool[] = Object.freeze(['claude', 'codex', 'antigravity'] as const)
export const CLI_MODES: readonly CliMode[] = Object.freeze(['install', 'login'] as const)

export interface CliSpec {
  tool: CliTool
  /** name on PATH (where / shims) */
  cmd: string
  /** short ASCII label for the window */
  label: string
  /** official installer address (fixed in code on purpose: no setting can change it) */
  startUrl: string
  /** the only address a redirect of startUrl may point to (exact match); null = no redirect allowed */
  finalUrl: string | null
  /** where the official installer puts the exe: env var + relative path */
  installBase: 'USERPROFILE' | 'LOCALAPPDATA'
  installRel: string
  /** sign-in sub command */
  loginArgs: readonly string[]
  /** official status command (null = never read: Antigravity terms) */
  statusArgs: readonly string[] | null
  /** global npm / bun package folder (relative to node_modules) */
  npmPackage: string | null
  /** winget package folder name prefix (%LOCALAPPDATA%\Microsoft\WinGet\Packages\<Id>_<source>). GUESSED ids. */
  wingetPrefix: string
  /** browser hint in the window (ASCII) */
  loginHint: string
  /** official self-update sub command, run first when `--help` lists no `login` sub command (an older build
   *  without it). null = never. */
  updateIfNoLogin: readonly string[] | null
}

const freeze = <T extends object>(o: T): Readonly<T> => Object.freeze(o)

export const CLI_SPECS: Readonly<Record<CliTool, Readonly<CliSpec>>> = freeze({
  claude: freeze({
    tool: 'claude',
    cmd: 'claude',
    label: 'Claude Code',
    startUrl: 'https://claude.ai/install.ps1',
    finalUrl: 'https://downloads.claude.ai/claude-code-releases/bootstrap.ps1',
    installBase: 'USERPROFILE',
    installRel: String.raw`.local\bin\claude.exe`,
    loginArgs: freeze(['auth', 'login']),
    statusArgs: freeze(['auth', 'status']),
    npmPackage: String.raw`@anthropic-ai\claude-code`,
    wingetPrefix: 'Anthropic.ClaudeCode',
    loginHint: 'AI Hub: sign in to Claude in the browser. When it is done, close this window.',
    updateIfNoLogin: null
  } as const),
  codex: freeze({
    tool: 'codex',
    cmd: 'codex',
    label: 'Codex CLI',
    startUrl: 'https://chatgpt.com/codex/install.ps1',
    finalUrl: 'https://releases.openai.com/codex/install.ps1',
    installBase: 'LOCALAPPDATA',
    installRel: String.raw`Programs\OpenAI\Codex\bin\codex.exe`,
    loginArgs: freeze(['login']),
    statusArgs: freeze(['login', 'status']),
    npmPackage: String.raw`@openai\codex`,
    wingetPrefix: 'OpenAI.Codex',
    loginHint: 'AI Hub: sign in to ChatGPT in the browser. When it is done, close this window.',
    updateIfNoLogin: null
  } as const),
  antigravity: freeze({
    tool: 'antigravity',
    cmd: 'agy',
    label: 'Antigravity CLI (agy)',
    startUrl: 'https://antigravity.google/cli/install.ps1',
    finalUrl: null,
    installBase: 'LOCALAPPDATA',
    installRel: String.raw`agy\bin\agy.exe`,
    // agy 1.6.1 (checked 2026-12-21): `agy login` signs in; `agy login --status` exits 0 signed in / 1 otherwise
    // ("not signed in"). Only the exit code and that phrase are read, through the official program (no login file).
    loginArgs: freeze(['login']),
    statusArgs: freeze(['login', '--status']),
    npmPackage: null,
    wingetPrefix: 'Google.Antigravity',
    loginHint: 'AI Hub: sign in with Google in the browser. When it is done, close this window.',
    // agy 1.5.25 (checked 2026-12-21) has no `login` ("unexpected argument") but has `update` (non-interactive,
    // 1.5.25 -> 1.6.1 in place); 1.6.1 lists "  login   Sign in to your account" in --help.
    updateIfNoLogin: freeze(['update'])
  } as const)
})

/** launcher exit code: Start-Process itself failed (no window was opened) */
export const LAUNCH_FAILED_CODE = 3
/** launcher exit code: waiting for the window failed (not a normal close) */
export const WAIT_FAILED_CODE = 4
/** launcher exit code: the sign-in command inside the window ended with 0 (the window then ends at once) (a window
 *  closed with X, a failed sign-in or any other end is never this code) */
export const LOGIN_OK_CODE = 17
/** install child exit code: the download failed (nothing was run) */
export const DOWNLOAD_FAILED_CODE = 2
/** env names the login window reads the found exe from (values set by main from its own lookup, never parsed) */
export const CLI_EXE_ENV = 'AIHUB_CLI_EXE'
export const CLI_ARG_ENV = 'AIHUB_CLI_ARG'
/** removed from every child env, any letter case (old agy names too). The Codex ones change what the official
 *  installer does (read in https://releases.openai.com/codex/install.ps1, 2026-12-21: CODEX_INSTALL_DIR moves the
 *  install away from the fixed place the app looks at, CODEX_RELEASE / CODEX_UPDATE_FROM_RELEASE pick another
 *  version, CODEX_NON_INTERACTIVE skips its questions). Claude's bootstrap.ps1 reads no such variable (same day). */
export const DROPPED_ENV: readonly string[] = Object.freeze([
  'CLAUDECODE',
  CLI_EXE_ENV,
  CLI_ARG_ENV,
  'AIHUB_AGY_EXE',
  'AIHUB_AGY_ARG',
  'CODEX_NON_INTERACTIVE',
  'CODEX_RELEASE',
  'CODEX_UPDATE_FROM_RELEASE'
])
/** every name starting with one of these is removed too (any letter case): CODEX_INSTALL_DIR / _DAEMON_ONLY /
 *  _DEFER_SELECTION / _IF_CURRENT / _IF_LATEST ..., CODEX_INSTALLER_USE_RELEASES_OPENAI_COM ... */
export const DROPPED_ENV_PREFIXES: readonly string[] = Object.freeze(['CODEX_INSTALL_', 'CODEX_INSTALLER_'])
/** login status command limit */
export const STATUS_TIMEOUT_MS = 5000
/** "is there another install" check limit (PowerShell start + file checks) */
export const OTHER_TIMEOUT_MS = 10_000

/** the one redirect code accepted (Claude, Codex; first answer only) */
export const REDIRECT_CODE = 302
/** SecurityProtocolType bits: Ssl3 48 | Tls 192 | Tls11 768 (must be off) / Tls12 3072 (must be on) */
const OLD_TLS_BITS = 48 | 192 | 768
const TLS12_BIT = 3072

function spec(tool: unknown): Readonly<CliSpec> {
  if (tool !== 'claude' && tool !== 'codex' && tool !== 'antigravity') throw new Error('bad tool')
  return CLI_SPECS[tool]
}
function checkMode(mode: unknown): CliMode {
  if (mode !== 'install' && mode !== 'login') throw new Error('bad mode')
  return mode
}

/** The child script that downloads the official installer and runs it (ASCII only). */
export function downloadScript(tool: CliTool): string {
  const s = spec(tool)
  const lines = [
    `$ProgressPreference = 'SilentlyContinue'`,
    `function Get-Once([string]$u) {`,
    `  $q = [Net.HttpWebRequest]::Create($u)`,
    `  $q.AllowAutoRedirect = $false`,
    `  $q.Timeout = 60000`,
    `  $q.ReadWriteTimeout = 60000`,
    `  try { $r = $q.GetResponse() } catch [Net.WebException] { $r = $_.Exception.Response; if (-not $r) { throw } }`,
    `  try {`,
    `    $code = [int]$r.StatusCode`,
    `    $body = $null`,
    `    if ($code -eq 200) { $sr = New-Object IO.StreamReader($r.GetResponseStream(), [Text.Encoding]::UTF8); try { $body = $sr.ReadToEnd() } finally { $sr.Close() } }`,
    `    return @{ code = $code; loc = [string]$r.Headers['Location']; body = $body }`,
    `  } finally { $r.Close() }`,
    `}`,
    `try {`,
    // set (not OR-ed): TLS 1.2 only, then 1.2 + 1.3 when this .NET has 1.3; then checked
    `  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12`,
    `  try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13 } catch {}`,
    `  $sp = [int][Net.ServicePointManager]::SecurityProtocol`,
    `  if ((($sp -band ${OLD_TLS_BITS}) -ne 0) -or (($sp -band ${TLS12_BIT}) -eq 0)) { throw 'TLS 1.2 could not be set.' }`,
    `  $a = Get-Once '${s.startUrl}'`
  ]
  if (s.finalUrl) {
    lines.push(
      `  if (($a.code -ne ${REDIRECT_CODE}) -or ($a.loc -cne '${s.finalUrl}')) { throw ('The install address changed (HTTP ' + $a.code + ').') }`,
      `  $a = Get-Once '${s.finalUrl}'`
    )
  }
  lines.push(
    `  if ($a.code -ne 200) { throw ('HTTP ' + $a.code) }`,
    `  $src = $a.body`,
    `  if (-not $src) { throw 'The install script was empty.' }`,
    `} catch {`,
    `  Write-Host ('Download failed: ' + $_.Exception.Message) -ForegroundColor Red`,
    `  exit ${DOWNLOAD_FAILED_CODE}`,
    `}`,
    `Invoke-Expression $src`
  )
  return lines.join('\r\n')
}

/**
 * The download rule of downloadScript in plain code (tests compare both): answers in order -> 'run' (the body of
 * the last one is run) or 'stop'. Claude / Codex: exactly [302 + Location === finalUrl, 200]. Antigravity: [200].
 */
export function downloadVerdict(tool: CliTool, answers: readonly { code: number; loc?: string }[]): 'run' | 'stop' {
  const s = spec(tool)
  if (!Array.isArray(answers)) return 'stop'
  if (!s.finalUrl) return answers.length === 1 && answers[0].code === 200 ? 'run' : 'stop'
  if (answers.length !== 2) return 'stop'
  const [a, b] = answers
  return a.code === REDIRECT_CODE && a.loc === s.finalUrl && b.code === 200 ? 'run' : 'stop'
}

/** One script for the visible window (ASCII only: Windows PowerShell 5.1 may garble other text in the console). */
export function windowScript(tool: CliTool, mode: CliMode): string {
  const s = spec(tool)
  checkMode(mode)
  const done = `Write-Host 'Close this window and go back to AI Hub.'`
  const stop = (msg: string): string[] => [`  Write-Host (${msg}) -ForegroundColor Red`, `  ${done}`, `  return`]
  const install = [
    `Write-Host 'AI Hub: installing ${s.label} with the official installer...'`,
    `$ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'`,
    `$global:LASTEXITCODE = 0`,
    `try { & $ps -NoLogo -NoProfile -EncodedCommand '${encodePs(downloadScript(tool))}' } catch {`,
    ...stop(`'Install failed: ' + $_.Exception.Message`),
    `}`,
    `if ($LASTEXITCODE -ne 0) {`,
    ...stop(`'Install failed (exit code ' + $LASTEXITCODE + ').'`),
    `}`,
    `$exe = Join-Path $env:${s.installBase} '${s.installRel}'`,
    `$pre = @()`
  ]
  const login = [
    `$exe = [Environment]::GetEnvironmentVariable('${CLI_EXE_ENV}')`,
    `$pre = @()`,
    `$arg = [Environment]::GetEnvironmentVariable('${CLI_ARG_ENV}')`,
    `if ($arg) { $pre = @($arg) }`
  ]
  const tail = [
    `if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {`,
    ...stop(`'${s.cmd} was not found.'`),
    `}`,
    `$global:LASTEXITCODE = 0`,
    `try { & $exe @pre --version } catch {`,
    ...stop(`'${s.cmd} did not start: ' + $_.Exception.Message`),
    `}`,
    `if ($LASTEXITCODE -ne 0) {`,
    ...stop(`'${s.cmd} --version failed (exit code ' + $LASTEXITCODE + ').'`),
    `}`,
    ...(s.updateIfNoLogin
      ? [
          `$help = (& $exe @pre --help 2>&1 | Out-String)`,
          `if ($help -notmatch '(?m)^\\s+${s.loginArgs[0]}\\s') {`,
          `  Write-Host 'AI Hub: this ${s.cmd} is too old to sign in. Updating it first...'`,
          `  $global:LASTEXITCODE = 0`,
          `  try { & $exe @pre ${s.updateIfNoLogin.join(' ')} } catch {`,
          ...stop(`'Update failed: ' + $_.Exception.Message`).map((l) => `  ${l}`),
          `  }`,
          `  $code = $LASTEXITCODE`,
          `  $help = (& $exe @pre --help 2>&1 | Out-String)`,
          `  if ($code -ne 0 -or $help -notmatch '(?m)^\\s+${s.loginArgs[0]}\\s') {`,
          `    Write-Host ('Update failed (exit code ' + $code + '). Stop Antigravity rooms in AI Hub, check the internet, and try again.') -ForegroundColor Red`,
          `    ${done}`,
          `    return`,
          `  }`,
          `}`
        ]
      : []),
    `Write-Host '${s.loginHint}'`,
    `$global:LASTEXITCODE = 1`,
    `$loginCode = 1`,
    `try { & $exe @pre ${s.loginArgs.join(' ')}; $loginCode = $LASTEXITCODE } catch { $loginCode = 1 }`,
    // only a sign-in command that ended with 0 reaches the exit code the launcher passes on (X = never)
    `if ($loginCode -eq 0) {`,
    // no waiting for Enter: the window ends right when the sign-in command succeeded, so the time main sees the code
    // is (about) the time of the success and a run that started while a window sat open is never cleared by it
    `  Write-Host 'Signed in. Closing this window.'`,
    `  exit ${LOGIN_OK_CODE}`,
    `}`,
    done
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
export function launcherArgs(tool: CliTool, mode: CliMode): string[] {
  const b64 = encodePs(windowScript(tool, mode))
  const launcher = [
    `$ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'`,
    `try { $p = Start-Process -FilePath $ps -ArgumentList '-NoLogo','-NoProfile','-NoExit','-EncodedCommand','${b64}' -PassThru -ErrorAction Stop } catch { exit ${LAUNCH_FAILED_CODE} }`,
    `if (-not $p) { exit ${LAUNCH_FAILED_CODE} }`,
    `try { $null = $p.Handle; $p.WaitForExit() } catch { exit ${WAIT_FAILED_CODE} }`,
    `$c = 0; try { $c = [int]$p.ExitCode } catch { $c = 0 }`,
    `if ($c -eq ${LOGIN_OK_CODE}) { exit ${LOGIN_OK_CODE} }`,
    `exit 0`
  ].join('; ')
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher]
}

/** launcher ended: only exit code 0 is a normal close of the window; anything else (3, 4, null = killed) failed */
export function launcherFailed(code: number | null): boolean {
  return code !== 0 && code !== LOGIN_OK_CODE
}

/** launcher ended with the sign-in success code (the only thing that clears "login lost" from a window) */
export function loginWindowOk(code: number | null): boolean {
  return code === LOGIN_OK_CODE
}

/** a name removed from every child env (DROPPED_ENV / DROPPED_ENV_PREFIXES, any letter case) */
export function droppedEnvName(k: string): boolean {
  const u = String(k).toUpperCase()
  return DROPPED_ENV.includes(u) || DROPPED_ENV_PREFIXES.some((p) => u.startsWith(p))
}

/** Copy of an env for a child: DROPPED_ENV removed in ANY letter case, then only the two exe values put back. */
export function cleanEnv(src: Record<string, string | undefined>, put: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(src)) if (!droppedEnvName(k)) env[k] = v
  for (const [k, v] of Object.entries(put)) if (k === CLI_EXE_ENV || k === CLI_ARG_ENV) env[k] = v
  return env
}

/** a plain object (or null prototype) with only own data properties from `allowed`; anything else throws */
function plainFields(req: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!req || typeof req !== 'object') throw new Error('잘못된 값')
  const proto = Object.getPrototypeOf(req)
  if (proto !== Object.prototype && proto !== null) throw new Error('잘못된 값')
  const out: Record<string, unknown> = {}
  for (const k of Reflect.ownKeys(req)) {
    if (typeof k !== 'string' || !allowed.includes(k)) throw new Error('잘못된 값')
    const d = Object.getOwnPropertyDescriptor(req, k)
    if (!d || !('value' in d)) throw new Error('잘못된 값') // a getter is never run
    out[k] = d.value
  }
  return out
}

/** cc:cliSetup request: exactly { tool, mode } with known values. Anything else is refused. */
export function parseSetupReq(req: unknown): { tool: CliTool; mode: CliMode } {
  const f = plainFields(req, ['tool', 'mode'])
  if (!CLI_TOOLS.includes(f.tool as CliTool) || !CLI_MODES.includes(f.mode as CliMode)) throw new Error('잘못된 값')
  return { tool: f.tool as CliTool, mode: f.mode as CliMode }
}

/** cc:cliSetupInfo request: nothing, or { refresh?: boolean, tool?: CliTool }. tool = only that program is looked
 *  up / asked for its sign-in by this call (none = all three, as before). */
export function parseInfoReq(req: unknown): { refresh: boolean; tool: CliTool | null } {
  if (req === undefined || req === null) return { refresh: false, tool: null }
  const f = plainFields(req, ['refresh', 'tool'])
  if (f.refresh !== undefined && typeof f.refresh !== 'boolean') throw new Error('잘못된 값')
  if (f.tool !== undefined && !CLI_TOOLS.includes(f.tool as CliTool)) throw new Error('잘못된 값')
  return { refresh: f.refresh === true, tool: (f.tool as CliTool | undefined) ?? null }
}

/** IPC sender check: the app's main window AND its top frame (never a sub frame / another window) */
export function fromAppTopFrame(
  e: { sender: unknown; senderFrame?: unknown },
  win: { isDestroyed: () => boolean; webContents: { mainFrame: unknown } } | null | undefined
): boolean {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return false
  const f = e.senderFrame as { parent?: unknown; processId?: unknown; routingId?: unknown } | null | undefined
  const top = win.webContents.mainFrame as { processId?: unknown; routingId?: unknown } | null | undefined
  if (!f || !top) return false
  if (f === top) return true
  // the same frame object may come back as another wrapper: same process + routing id and no parent
  return f.parent == null && typeof f.routingId === 'number' && f.processId === top.processId && f.routingId === top.routingId
}

/** settings antigravity.termsAcceptedAt: an ISO time written by main when the person confirmed the terms */
export function termsOk(v: unknown): boolean {
  return typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))
}

/** Antigravity only: off / terms missing (text key) or null */
export function agyGate(tool: CliTool, g: { enabled: boolean; termsAccepted: boolean }): string | null {
  if (tool !== 'antigravity') return null
  if (!g.enabled) return 'refuse.off'
  if (!g.termsAccepted) return 'refuse.terms'
  return null
}

/** text key of the refusal before anything starts, or null = may go on. One window for all three tools. */
export function startGate(tool: CliTool, g: { enabled: boolean; termsAccepted: boolean; busy: boolean }): string | null {
  return agyGate(tool, g) ?? (g.busy ? 'refuse.busy' : null)
}

/**
 * One window for all three tools. take() is synchronous (called before the first await of a request), so two clicks
 * in the same moment can never both pass. The holder releases it when no window opened, or after the window closed
 * and the program was looked at again.
 */
export function windowLock(): { holder: () => CliTool | null; take: (tool: CliTool) => boolean; release: (tool: CliTool) => void } {
  let holder: CliTool | null = null
  return {
    holder: () => holder,
    take(tool) {
      if (holder !== null) return false
      holder = tool
      return true
    },
    release(tool) {
      if (holder === tool) holder = null
    }
  }
}

export type CliPlan =
  | { kind: 'open'; mode: CliMode }
  /** install asked but the program is there: no window, read the sign-in state instead */
  | { kind: 'skip' }
  /** install asked, program missing: check other install methods first */
  | { kind: 'checkOther' }
  | { kind: 'fail'; reason: CliReason }

/**
 * After the lookup(s). The internet installer runs ONLY for mode 'install' with the program really missing, no
 * broken path in the settings and NO trace of another install method (and that check itself worked).
 * A login request never turns into the installer.
 */
export function planStart(e: { mode: CliMode; look: CliLook; badPath: boolean; other?: CliOther }): CliPlan {
  if (e.look === 'error') return { kind: 'fail', reason: 'lookup' }
  if (e.look === 'found') return e.mode === 'login' ? { kind: 'open', mode: 'login' } : { kind: 'skip' }
  if (e.badPath) return { kind: 'fail', reason: 'badPath' }
  if (e.mode === 'login') return { kind: 'fail', reason: 'needInstall' }
  if (e.other === undefined) return { kind: 'checkOther' }
  if (e.other === 'found') return { kind: 'fail', reason: 'otherInstall' }
  if (e.other === 'error') return { kind: 'fail', reason: 'otherUnknown' }
  return { kind: 'open', mode: 'install' }
}

/** After the window closed (or could not be opened) and the program was looked up again. Launch failure wins. */
export function afterExit(e: {
  mode: CliMode
  allowed: boolean
  look: CliLook
  launchFailed: boolean
  badPath: boolean
}): { kind: 'off' } | { kind: 'found' } | { kind: 'fail'; reason: CliReason } {
  if (!e.allowed) return { kind: 'off' }
  if (e.launchFailed) return { kind: 'fail', reason: 'spawn' }
  if (e.look === 'found') return { kind: 'found' }
  if (e.look === 'error') return { kind: 'fail', reason: 'lookup' }
  if (e.badPath) return { kind: 'fail', reason: 'badPath' }
  return { kind: 'fail', reason: e.mode === 'login' ? 'needInstall' : 'notFound' }
}

/** status once the program was found, from the official status command (none = ready) */
export function foundStatus(tool: CliTool, login: CliLogin | null): CliStatus {
  if (CLI_SPECS[tool].statusArgs === null) return 'ready'
  if (login === 'in') return 'ready'
  if (login === 'out') return 'loginNeeded'
  return 'loginUnknown'
}

/** status of a plain check (settings screen opened / after a window): no window is opened by this */
export function checkedStatus(e: {
  tool: CliTool
  enabled: boolean
  termsAccepted: boolean
  look: CliLook
  badPath: boolean
  login: CliLogin | null
}): { status: CliStatus; reason?: CliReason } {
  const g = agyGate(e.tool, e)
  if (g) return { status: 'off', reason: g === 'refuse.off' ? 'off' : 'terms' }
  if (e.look === 'error') return { status: 'failed', reason: 'lookup' }
  if (e.look === 'found') return { status: foundStatus(e.tool, e.login) }
  if (e.badPath) return { status: 'failed', reason: 'badPath' }
  return { status: 'missing' }
}

/** `claude auth status` (JSON by default): only loggedIn is read; anything else = unknown */
export function parseClaudeAuth(stdout: string, timedOut = false): CliLogin {
  if (timedOut) return 'unknown'
  const t = String(stdout ?? '').trim()
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a < 0 || b <= a) return 'unknown'
  try {
    const j = JSON.parse(t.slice(a, b + 1)) as { loggedIn?: unknown }
    return j.loggedIn === true ? 'in' : j.loggedIn === false ? 'out' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * `codex login status`: exit code 0 = in; exit code 1 AND the output says "Not logged in" = out; anything else
 * (exit 1 for a failed check, other codes, not started / killed / timeout) = unknown. Codex uses exit code 1 for
 * both "not signed in" and "could not check" (codex-rs/cli/src/login.rs). The output is only read here, never kept.
 */
export function codexLogin(r: { exitCode: number | null; timedOut: boolean; startError: boolean; stdout?: string; stderr?: string }): CliLogin {
  if (r.timedOut || r.startError || r.exitCode === null) return 'unknown'
  if (r.exitCode === 0) return 'in'
  if (r.exitCode === 1 && /Not logged in/.test(`${r.stdout ?? ''}\n${r.stderr ?? ''}`)) return 'out'
  return 'unknown'
}

/** `agy login --status`: exit 0 = signed in; exit 1 with "not signed in" = out; anything else = unknown */
export function agyLogin(r: { exitCode: number | null; timedOut: boolean; startError: boolean; stdout?: string; stderr?: string }): CliLogin {
  if (r.timedOut || r.startError || r.exitCode === null) return 'unknown'
  if (r.exitCode === 0) return 'in'
  if (r.exitCode === 1 && /not signed in/i.test(`${r.stdout ?? ''}\n${r.stderr ?? ''}`)) return 'out'
  return 'unknown'
}

// ---------- the lookup: found / none / error (an error never opens the installer) ----------

/** fs error code -> 'none' (really not there: ENOENT, ENOTDIR) or 'error' (could not tell: EINVAL, ENAMETOOLONG,
 *  EACCES, EPERM, EBUSY, anything unknown) */
export function fsErrorKind(code: unknown): 'none' | 'error' {
  return code === 'ENOENT' || code === 'ENOTDIR' ? 'none' : 'error'
}

export type WhereKind = 'found' | 'none' | 'error'

/**
 * One `where.exe <name>` run: exit 0 with lines = found (all lines dropped, e.g. only a hit in the app's own folder =
 * none), exit 1 = none (where.exe's "could not find"), where.exe missing / not started / timeout / another exit code
 * (2 = bad call) = error.
 */
export function whereVerdict(r: { exe: boolean; started: boolean; timedOut: boolean; exitCode: number | null; lines: readonly string[] }): WhereKind {
  if (!r.exe || !r.started || r.timedOut) return 'error'
  if (r.exitCode === 0) return r.lines.length ? 'found' : 'none'
  if (r.exitCode === 1) return 'none'
  return 'error'
}

/**
 * One lookup of a program for the install / sign-in rows. checkFailed = the status call itself failed or ran out of
 * time; lookupError = a step inside failed (where.exe error, a fixed place that could not be read, a .cmd whose
 * program could not be worked out). A settings path that is set but gave no program = badPath (its stat failing =
 * error). found always wins (a working program is a working program).
 */
export function lookOutcome(e: {
  checkFailed: boolean
  found: boolean
  lookupError: boolean
  configured: boolean
  configuredKind: 'file' | 'none' | 'error' | null
}): { look: CliLook; badPath: boolean } {
  if (e.checkFailed) return { look: 'error', badPath: false }
  if (e.found) return { look: 'found', badPath: false }
  if (e.lookupError || (e.configured && e.configuredKind === 'error')) return { look: 'error', badPath: false }
  if (e.configured) return { look: 'missing', badPath: true }
  return { look: 'missing', badPath: false }
}

/** the settings path of a tool as one comparable value: change count + the value itself */
export function pathStamp(changes: number, value: string): string {
  return `${changes}\u0000${value}`
}

/**
 * Judge with the settings path unchanged: stamp before, judge (awaits), stamp after. Changed meanwhile = that
 * judgement is thrown away and made again (at most `tries` times; still changing = { fresh: false }, refuse).
 * The caller opens the window without any await after this (and checks the stamp once more right before).
 */
export async function judgeFresh<T>(stamp: () => string, judge: () => Promise<T>, tries = 3): Promise<{ fresh: true; value: T; stamp: string } | { fresh: false }> {
  for (let i = 0; i < tries; i++) {
    const s0 = stamp()
    const value = await judge()
    if (stamp() === s0) return { fresh: true, value, stamp: s0 }
  }
  return { fresh: false }
}

/** text key of the state's one line */
export function stateTextKey(status: CliStatus, mode: CliMode | null, reason?: CliReason): string {
  switch (status) {
    case 'failed':
      return `fail.${reason ?? 'notFound'}`
    case 'open':
      return mode === 'login' ? 'state.openLogin' : 'state.open'
    case 'ready':
      return reason === 'skipped' ? 'state.skipped' : 'state.ready'
    case 'loginNeeded':
      return reason === 'skipped' ? 'state.skippedLogin' : reason === 'expired' ? 'state.loginExpired' : 'state.loginNeeded'
    case 'loginUnknown':
      return reason === 'skipped' ? 'state.skippedLogin' : 'state.loginUnknown'
    case 'off':
      return reason === 'terms' ? 'state.offTerms' : 'state.off'
    case 'checking':
      return 'state.checking'
    case 'missing':
      return 'state.missing'
  }
}

// ---------- other install methods (so a second copy is never installed) ----------

/** PowerShell (no window) that prints the user and machine PATH as JSON (latest registry values, Unicode safe) */
export const PATH_READ_SCRIPT = [
  `[Console]::OutputEncoding = [Text.Encoding]::UTF8`,
  `$o = @{ user = [Environment]::GetEnvironmentVariable('Path', 'User'); machine = [Environment]::GetEnvironmentVariable('Path', 'Machine') }`,
  `$o | ConvertTo-Json -Compress`
].join('; ')

/** output of PATH_READ_SCRIPT -> the two values, or null (not what we printed = the check failed) */
export function parsePathJson(stdout: string): { user: string; machine: string } | null {
  try {
    const j = JSON.parse(String(stdout ?? '').trim()) as { user?: unknown; machine?: unknown }
    if (!j || typeof j !== 'object' || Array.isArray(j) || !('user' in j) || !('machine' in j)) return null
    const str = (v: unknown): string | null => (v === null || v === undefined ? '' : typeof v === 'string' ? v : null)
    const user = str(j.user)
    const machine = str(j.machine)
    return user === null || machine === null ? null : { user, machine }
  } catch {
    return null
  }
}

const isAbs = (p: string): boolean => /^[A-Za-z]:\\/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p)
const winJoin = (...parts: string[]): string => parts.map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, ''))).join('\\')

/** a PATH value -> absolute folders (%VAR% expanded from env, quotes removed, relative entries dropped) */
export function pathDirs(value: string, env: Record<string, string | undefined>): string[] {
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]))
  return String(value ?? '')
    .split(';')
    .map((p) => p.trim().replace(/^"(.*)"$/, '$1').replace(/%([A-Za-z0-9_()]+)%/g, (m, k: string) => lower.get(k.toUpperCase()) ?? m).replace(/\//g, '\\'))
    .filter((p) => p && !p.includes('%') && isAbs(p))
}

/** PATH folders checked at most (after removing doubles). More = the check is not done at all (tooMany). */
export const MAX_PATH_DIRS = 300

/**
 * Files whose existence means "installed another way" (any one is enough), and the winget packages folder to
 * list. pathValues = process PATH + the user / machine PATH just read from the registry (the app's own PATH is the
 * one it started with). Never a sign-in file: only program files, shims and package folders.
 * tooMany: the PATH has more than MAX_PATH_DIRS folders = the caller must treat the check as failed (never as
 * "none"); the npm / bun / Scoop / WinGet folders are always added on top (never cut by the limit).
 */
export function otherInstallTargets(
  tool: CliTool,
  env: Record<string, string | undefined>,
  pathValues: string[]
): { files: string[]; wingetDir: string | null; wingetPrefix: string; tooMany: boolean } {
  const s = spec(tool)
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]))
  const get = (k: string): string => {
    const v = lower.get(k)
    return typeof v === 'string' && isAbs(v) ? v : ''
  }
  const seen = new Set<string>()
  const dirs: string[] = []
  let tooMany = false
  const addDir = (d: string, fromPath = false): void => {
    const k = d.replace(/\\+$/, '').toLowerCase()
    if (!d || seen.has(k)) return
    if (fromPath && dirs.length >= MAX_PATH_DIRS) {
      tooMany = true
      return
    }
    seen.add(k)
    dirs.push(d.replace(/\\+$/, ''))
  }
  for (const v of pathValues) for (const d of pathDirs(v, env)) addDir(d, true)
  const appData = get('APPDATA')
  const home = get('USERPROFILE')
  const local = get('LOCALAPPDATA')
  const scoop = get('SCOOP') || (home ? winJoin(home, 'scoop') : '')
  if (appData) addDir(winJoin(appData, 'npm'))
  if (home) addDir(winJoin(home, '.bun', 'bin'))
  if (scoop) addDir(winJoin(scoop, 'shims'))
  if (local) addDir(winJoin(local, 'Microsoft', 'WinGet', 'Links'))
  const files: string[] = []
  for (const d of dirs) for (const ext of ['.exe', '.cmd', '.ps1', '.bat', '']) files.push(winJoin(d, s.cmd + ext))
  if (s.npmPackage) {
    if (appData) files.push(winJoin(appData, 'npm', 'node_modules', s.npmPackage, 'package.json'))
    if (home) files.push(winJoin(home, '.bun', 'install', 'global', 'node_modules', s.npmPackage, 'package.json'))
  }
  if (home || local) files.push(winJoin(s.installBase === 'USERPROFILE' ? home : local, s.installRel))
  if (tool === 'codex') {
    const codexHome = get('CODEX_HOME') || (home ? winJoin(home, '.codex') : '')
    if (codexHome) files.push(winJoin(codexHome, 'packages', 'standalone', 'current', 'bin', 'codex.exe'))
  }
  const once = new Set<string>()
  return {
    files: files.filter((f) => isAbs(f) && !once.has(f.toLowerCase()) && !!once.add(f.toLowerCase())),
    wingetDir: local ? winJoin(local, 'Microsoft', 'WinGet', 'Packages') : null,
    wingetPrefix: s.wingetPrefix,
    tooMany
  }
}

/** a winget packages folder name belongs to the tool ("<Id>_<source>"; case-insensitive) */
export function wingetMatch(name: string, prefix: string): boolean {
  const n = name.toLowerCase()
  const p = prefix.toLowerCase()
  return n === p || n.startsWith(`${p}_`) || n.startsWith(`${p}.`)
}

// ---------- texts ----------

export interface AgyConfig {
  terms: string
  text: Record<string, string>
}

const TEXT_MAX = 500
/** the terms dialog's own words: a user file could swap yes/no so [취소] records consent. Never overridable. */
export const LOCKED_TEXT_KEYS: readonly string[] = Object.freeze(['confirm.title', 'confirm.yes', 'confirm.no'])

function mergeText(defaults: unknown, user: unknown, locked: readonly string[]): Record<string, string> {
  const text: Record<string, string> = {}
  if (defaults && typeof defaults === 'object' && !Array.isArray(defaults)) {
    for (const [k, v] of Object.entries(defaults as Record<string, unknown>)) if (typeof v === 'string') text[k] = v
  }
  if (user && typeof user === 'object' && !Array.isArray(user)) {
    for (const [k, v] of Object.entries(user as Record<string, unknown>)) {
      if (Object.prototype.hasOwnProperty.call(text, k) && !locked.includes(k) && typeof v === 'string' && v.trim() && v.length <= TEXT_MAX) text[k] = v
    }
  }
  return text
}

const textOf = (o: unknown): unknown => (o && typeof o === 'object' ? (o as { text?: unknown }).text : null)

/** config/antigravity.default.json + antigravity.user.json: only known, unlocked text keys change; terms never. */
export function mergeAgyConfig(defaults: unknown, user: unknown): AgyConfig {
  const d = (defaults ?? {}) as { terms?: unknown }
  return { terms: typeof d.terms === 'string' ? d.terms : '', text: mergeText(textOf(defaults), textOf(user), LOCKED_TEXT_KEYS) }
}

/** config/cli-setup.default.json + cli-setup.user.json: only known text keys with a short non-empty string */
export function mergeCliText(defaults: unknown, user: unknown): Record<string, string> {
  return mergeText(textOf(defaults), textOf(user), [])
}

/** {name} -> vars.name ('' when missing) */
export function fill(s: string, vars: Record<string, string> = {}): string {
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : ''))
}

// [codex] Windows 실행 제한 장치 (sandbox) — pure rules, no electron / fs (tested by scripts/codex-win-sandbox.test.mjs).
// On Windows, Codex with approvalPolicy 'never' refuses every command ("blocked by policy") unless its Windows
// sandbox is switched on: without one it has nothing to confine a command with. The app therefore passes exactly
// ONE config value to the CLI, `windows.sandbox = "unelevated"` (Codex's own restricted-token sandbox; it needs no
// admin setup). Compared with no sandbox (where nothing runs at all) it lets commands run confined: read-only rooms
// cannot write, 수정 허용 rooms can write inside the work folder only. It is WEAKER than Codex's "elevated" sandbox,
// and a --config value wins over config files, so it must never replace a choice somebody already made: when any
// Codex config file we can find (the person's ~/.codex/config.toml, a .codex/config.toml in or above the work
// folder) mentions a Windows sandbox, or one of them cannot be read, nothing is passed. When in doubt: nothing.

export const WIN_SANDBOX_MODE = 'unelevated'

/** The only config object the app may ever hand to the Codex SDK. */
export const winSandboxConfig = (): { windows: { sandbox: string } } => ({ windows: { sandbox: WIN_SANDBOX_MODE } })

/** Is `config` exactly the object above (nothing more, nothing else)? */
export function isWinSandboxConfig(config: unknown): boolean {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false
  const keys = Object.keys(config)
  if (keys.length !== 1 || keys[0] !== 'windows') return false
  const w = (config as { windows: unknown }).windows
  if (!w || typeof w !== 'object' || Array.isArray(w)) return false
  const wk = Object.keys(w)
  return wk.length === 1 && wk[0] === 'sandbox' && (w as { sandbox: unknown }).sandbox === WIN_SANDBOX_MODE
}

/**
 * Does this config.toml text seem to choose a Windows sandbox? Deliberately broad (a wrong "yes" only means the app
 * passes nothing, a wrong "no" could weaken somebody's stronger choice):
 *  - a `[windows]` table header (any quoting / spacing), whatever is in it
 *  - any line that is not a comment and names both "windows" and "sandbox": `windows.sandbox = …`,
 *    `windows = { sandbox = … }`, `windows . sandbox`, the old `elevated_windows_sandbox = true` feature flags
 */
export function userSetsWinSandbox(toml: string): boolean {
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (/^\[\s*["']?windows["']?\s*\]/i.test(line)) return true
    if (/windows/i.test(line) && /sandbox/i.test(line)) return true
  }
  return false
}

/**
 * The config to pass for this run, or undefined: not Windows, a config file could not be read (`unreadable`), or
 * one of the config texts already chooses a Windows sandbox.
 */
export function winSandboxFor(
  platform: string,
  tomls: readonly string[],
  unreadable: boolean
): { windows: { sandbox: string } } | undefined {
  if (platform !== 'win32' || unreadable) return undefined
  if (tomls.some(userSetsWinSandbox)) return undefined
  return winSandboxConfig()
}

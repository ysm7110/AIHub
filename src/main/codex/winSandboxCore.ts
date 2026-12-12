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
    // a table whose last name is "windows" ([windows], ["windows"], [profiles.work.windows]) - not an MCP server's
    if (/^\[[^\]]*["']?windows["']?\s*\]/i.test(line) && !/^\[\s*mcp_servers\b/i.test(line)) return true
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

/**
 * The same switch for `codex exec` command lines (자동 검토 ./../claudeCode/review.ts): two fixed arguments or none.
 * resources/aihub-agents-mcp.cjs (도우미) cannot import this file and carries its own copy of the rule; the two are
 * compared by scripts/codex-win-sandbox.test.mjs.
 */
export function winSandboxCliArgs(platform: string, tomls: readonly string[], unreadable: boolean): string[] {
  return winSandboxFor(platform, tomls, unreadable) ? ['-c', `windows.sandbox="${WIN_SANDBOX_MODE}"`] : []
}

// ---------- 한글 깨짐 안내 (Windows + read-only) ----------
// In a read-only run on Windows the sandboxed PowerShell runs in ConstrainedLanguage mode: Codex's own
// `[Console]::OutputEncoding = UTF8` fails and PowerShell output (Get-Content, dir, error text) arrives in CP949,
// so Korean is garbled. `cmd /c type <file>` and `rg` are not affected. Codex is told so in a short note put before
// what the app sends it (rooms, 자동 검토, 도우미). workspace-write runs and other systems are fine: no note.

/** key of the note in config/subagents.default.json (the person's own: userData/subagents.json; '' = no note) */
export const WIN_HINT_KEY = 'codexWinReadOnlyHint'
const WIN_HINT_MAX = 1000

/**
 * The note for this run ('' = none). `layers`: settings objects, a later one wins; a layer without the key (or with
 * a value that is not text) changes nothing.
 */
export function winReadOnlyHint(platform: string, sandboxMode: string | undefined, ...layers: unknown[]): string {
  if (platform !== 'win32' || sandboxMode !== 'read-only') return ''
  let text = ''
  for (const l of layers) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) continue
    const v = (l as Record<string, unknown>)[WIN_HINT_KEY]
    if (typeof v === 'string') text = v
  }
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, WIN_HINT_MAX)
}

/** `lead` (if any) before `text`, the way a Codex room's Unity note is put before a message. */
export const withLead = (text: string, lead: string): string => (lead ? `${lead}\n\n---\n\n${text}` : text)

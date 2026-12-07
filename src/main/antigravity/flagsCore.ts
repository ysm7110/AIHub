// [cc/antigravity] Pure checks for the flags passed to `agy -p` (no electron imports: testable on plain node).

const UNSAFE_RE = /danger|bypass|skip[-_]?permission|yolo|full[-_]?access/i

/** Since agy v1.5.7 `agy -p` without agentMode runs in `auto` (approves edits and "safe" commands by itself).
 *  `--settings` (session only, never saved) with agentMode "" = the documented `default` mode: asks first, and
 *  headless soft-denies what needs approval. Checked on agy 1.5.6: init reports permission_mode "request-review". */
export const AGY_DEFAULT_MODE_SETTINGS = '{"agentMode":""}'
const SAFE_MODES = new Set(['accept-edits', 'plan'])

/** Throws if any flag (not the prompt text) could skip permissions or leave agy in its auto default. */
export function assertSafeAgyFlags(flags: string[]): void {
  for (const f of flags) if (UNSAFE_RE.test(f)) throw new Error(`blocked agy flag ${f}`)
  const mode = flags.indexOf('--mode')
  if (mode >= 0 && !SAFE_MODES.has(flags[mode + 1])) throw new Error(`blocked agy mode ${flags[mode + 1]}`)
  const st = flags.indexOf('--settings')
  if (st >= 0 && flags[st + 1] !== AGY_DEFAULT_MODE_SETTINGS) throw new Error('blocked agy --settings')
  // exactly one of: an explicit safe --mode, or the default-mode settings (never left to agy's auto default)
  if (mode >= 0 === st >= 0) throw new Error('agy mode not pinned')
}

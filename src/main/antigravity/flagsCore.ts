// [cc/antigravity] Pure checks for the flags passed to `agy -p` (no electron imports: testable on plain node).

const UNSAFE_RE = /danger|bypass|skip[-_]?permission|yolo|full[-_]?access/i

/** Read-only for one run (`--settings` = session only, never saved). Tested on agy 1.5.25 (2026-12-07):
 *  - agentMode "" alone (documented `default`) still let headless agy create/edit workspace files without asking;
 *  - toolPermission "strict" also blocks reading (empty answer), allow-rules don't help;
 *  - these deny rules: reads work, file create/edit and shell commands are refused, and the answer still comes back.
 *  agentMode "" also keeps agy off its `auto` default (v1.5.7+). */
export const AGY_READ_ONLY_SETTINGS = '{"agentMode":"","permissions":{"deny":["write_file(*)","command(*)"]}}'
/** --mode values we pass: accept-edits ("edit" rooms). plan is not used: headless plan runs returned an empty answer. */
const SAFE_MODES = new Set(['accept-edits'])

const count = (flags: string[], name: string): number => flags.filter((f) => f === name).length

/** Throws if any flag (not the prompt text) could skip permissions, or the mode isn't pinned exactly once. */
export function assertSafeAgyFlags(flags: string[]): void {
  for (const f of flags) {
    if (UNSAFE_RE.test(f)) throw new Error(`blocked agy flag ${f}`)
    // `--mode=x` / `--settings=x` would slip past the value checks below
    if (/^--(mode|settings)=/i.test(f)) throw new Error(`blocked agy flag ${f}`)
  }
  const modes = count(flags, '--mode')
  const settings = count(flags, '--settings')
  // exactly one pin: one --mode accept-edits, or one read-only --settings (never agy's own auto default)
  if (modes + settings !== 1) throw new Error('agy mode not pinned exactly once')
  if (modes) {
    const v = flags[flags.indexOf('--mode') + 1]
    if (!SAFE_MODES.has(v)) throw new Error(`blocked agy mode ${v}`)
  } else if (flags[flags.indexOf('--settings') + 1] !== AGY_READ_ONLY_SETTINGS) {
    throw new Error('blocked agy --settings')
  }
}

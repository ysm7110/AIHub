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

// ---------- 방 도우미 (Antigravity rooms calling Claude / Codex through the app's "aihub-room" MCP server) ----------
// Headless agy waits for approval on an MCP tool that no allow rule covers (and the turn times out), so the run gets
// exactly the chosen tools as allow rules: mcp(aihub-room/ask_claude) / mcp(aihub-room/ask_codex), never a wildcard.
// Checked on agy 1.6.1 (2026-12-21): read-only = allow + the same deny rules + agentMode "" (the tool is called, writes
// and commands are still refused); edit rooms = --mode accept-edits + a --settings with only the allow rule (the tool
// is called, files are still edited, a shell command is still refused, init reports the same permission_mode
// "request-review" as --mode accept-edits alone: the mode is not widened).

/** the helpers an Antigravity room may call (never itself), in the stored order */
export type AgyRoomHelper = 'claude' | 'codex'
const AGY_ROOM_HELPERS: readonly AgyRoomHelper[] = ['claude', 'codex']
/** must equal ROOM_SERVER / HELPER_TOOL in ../codex/collabCore.ts (scripts/codex-collab.test.mjs compares) */
const ROOM_TOOL: Record<AgyRoomHelper, string> = { claude: 'mcp(aihub-room/ask_claude)', codex: 'mcp(aihub-room/ask_codex)' }

/** the helper list in its fixed order, unknown names dropped, no repeats */
const helperList = (helpers: readonly string[]): AgyRoomHelper[] => AGY_ROOM_HELPERS.filter((h) => helpers.includes(h))

/**
 * The one --settings value of an Antigravity room run, or null (no --settings: an edit room without helpers).
 *  read room: the read-only settings, with the chosen helpers' allow rules when there are any;
 *  edit room: only the allow rules (the mode comes from --mode accept-edits).
 */
export function agyRoomSettings(permission: 'read' | 'edit', helpers: readonly string[] = []): string | null {
  const allow = helperList(helpers).map((h) => ROOM_TOOL[h])
  if (permission === 'edit') return allow.length ? JSON.stringify({ permissions: { allow } }) : null
  if (!allow.length) return AGY_READ_ONLY_SETTINGS
  return JSON.stringify({ agentMode: '', permissions: { allow, deny: ['write_file(*)', 'command(*)'] } })
}

/** every helper combination (none, claude, codex, both) */
const COMBOS: AgyRoomHelper[][] = [[], ['claude'], ['codex'], ['claude', 'codex']]
/** the exact strings agyRoomSettings can make, per room kind (nothing else ever passes) */
export const AGY_READ_SETTINGS: readonly string[] = COMBOS.map((c) => agyRoomSettings('read', c) as string)
export const AGY_EDIT_SETTINGS: readonly string[] = COMBOS.flatMap((c) => {
  const s = agyRoomSettings('edit', c)
  return s ? [s] : []
})

/** a path in (or the whole of) ../claudeCode/videoStoreCore.ts STAGED_DIR / SENT_DIR */
const VIDEO_PATH_RE = /[\\/]cc-video(?:-staged)?(?:[\\/]|$)/i

const count = (flags: string[], name: string): number => flags.filter((f) => f === name).length

/**
 * Throws if any flag (not the prompt text) could skip permissions, or the mode isn't pinned exactly once:
 *  - read-only: no --mode, exactly one --settings that is one of AGY_READ_SETTINGS (letter for letter);
 *  - edit: exactly one --mode accept-edits, and at most one --settings that is one of AGY_EDIT_SETTINGS;
 *  - --add-dir into the app's video folders: only this room's own sent videos (videoDir), never staged ones.
 */
export function assertSafeAgyFlags(flags: string[], videoDir: string | null = null): void {
  flags.forEach((f, i) => {
    if (f === '--add-dir' && VIDEO_PATH_RE.test(flags[i + 1] ?? '') && flags[i + 1] !== videoDir) throw new Error('blocked agy --add-dir')
  })
  for (const f of flags) {
    if (UNSAFE_RE.test(f)) throw new Error(`blocked agy flag ${f}`)
    // `--mode=x` / `--settings=x` would slip past the value checks below
    if (/^--(mode|settings|add-dir)=/i.test(f)) throw new Error(`blocked agy flag ${f}`)
  }
  const modes = count(flags, '--mode')
  const settings = count(flags, '--settings')
  const settingsValue = settings ? flags[flags.indexOf('--settings') + 1] : undefined
  if (modes > 1 || settings > 1) throw new Error('agy mode not pinned exactly once')
  if (modes) {
    const v = flags[flags.indexOf('--mode') + 1]
    if (!SAFE_MODES.has(v)) throw new Error(`blocked agy mode ${v}`)
    if (settings && !AGY_EDIT_SETTINGS.includes(settingsValue as string)) throw new Error('blocked agy --settings')
    return
  }
  // never agy's own auto default: without --mode the read-only settings must be there
  if (!settings) throw new Error('agy mode not pinned exactly once')
  if (!AGY_READ_SETTINGS.includes(settingsValue as string)) throw new Error('blocked agy --settings')
}

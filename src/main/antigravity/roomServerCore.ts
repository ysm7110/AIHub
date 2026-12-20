// [cc/antigravity] 방 도우미 for Antigravity rooms: the "aihub-room" entry in Antigravity's own MCP config — pure
// rules (no electron / fs; tested by scripts/codex-collab.test.mjs). ./roomServer.ts reads the files and runs `agy mcp add`.
// agy cannot take an MCP server per run (--settings has no mcpServers), so the app registers ONE entry in the person's
// global ~/.gemini/config/mcp_config.json, only through `agy mcp add` (never by writing the file):
//   aihub-room: <this app's exe> <resources/aihub-agents-mcp.cjs> --for antigravity, env ELECTRON_RUN_AS_NODE=1
// No data folder in it (the test and the real profile share one agy config): each run hands its own through env, and
// the script has no tools at all without that env (a terminal agy, an agy started by a helper).
// Ownership (Codex review 2): what the app registered is written to <userData>/agy-room-server.json. Only an entry
// that is exactly what this app would register now is used. Anything else is never replaced or removed by the app:
// that run goes on without helpers and the room gets one grey line (도구 → 연결 is where the person removes it).

export const AGY_ROOM_SERVER = 'aihub-room'
export const AGY_ROOM_RECORD_VERSION = 1

/** what the app registers (and records) */
export interface AgyRoomEntry {
  command: string
  args: string[]
  env: Record<string, string>
}

/** this app's own entry: exe + script + --for antigravity, ELECTRON_RUN_AS_NODE=1 and nothing else */
export function agyRoomEntry(p: { exe: string; script: string }): AgyRoomEntry {
  return { command: p.exe, args: [p.script, '--for', 'antigravity'], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

/** the `agy mcp add` spec (../claudeCode/mcpCore.ts buildAgyAdd checks it again) */
export function agyRoomAddSpec(e: AgyRoomEntry): { name: string; transport: 'stdio'; command: string; args: string[]; env: string[] } {
  return {
    name: AGY_ROOM_SERVER,
    transport: 'stdio',
    command: e.command,
    args: [...e.args],
    env: Object.entries(e.env).map(([k, v]) => `${k}=${v}`)
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** same path: Windows ignores upper / lower case and / vs \ */
const samePath = (a: unknown, b: string, win: boolean): boolean =>
  typeof a === 'string' && (win ? a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase() : a === b)

/**
 * Is `raw` (one mcpServers entry of mcp_config.json) exactly `want`? Fields agy itself writes: command, args, env and
 * "disabled" (false; true is told apart by the caller). type may only be "stdio". Any other field (cwd, serverUrl,
 * headers, a timeout …), another env, another argument = no.
 */
export function agyEntrySame(raw: unknown, want: AgyRoomEntry, win: boolean, allowDisabled = false): boolean {
  if (!isObj(raw)) return false
  const keys = Object.keys(raw)
  if (keys.some((k) => !['command', 'args', 'env', 'disabled', 'type'].includes(k))) return false
  if (raw.type !== undefined && raw.type !== 'stdio') return false
  if (raw.disabled !== undefined && raw.disabled !== false && !(allowDisabled && raw.disabled === true)) return false
  if (!samePath(raw.command, want.command, win)) return false
  const a = raw.args
  if (!Array.isArray(a) || a.length !== want.args.length) return false
  if (!samePath(a[0], want.args[0], win) || a.slice(1).some((x, i) => x !== want.args[i + 1])) return false
  const env = raw.env ?? {}
  if (!isObj(env)) return false
  const wantKeys = Object.keys(want.env)
  return Object.keys(env).length === wantKeys.length && wantKeys.every((k) => env[k] === want.env[k])
}

/** <userData>/agy-room-server.json: what the app registered last. null = none / not this shape. */
export function parseAgyRoomRecord(text: string | null): AgyRoomEntry | null {
  if (!text) return null
  try {
    const j = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
    if (!isObj(j) || j.version !== AGY_ROOM_RECORD_VERSION || j.name !== AGY_ROOM_SERVER || !isObj(j.entry)) return null
    const e = j.entry
    if (typeof e.command !== 'string' || !Array.isArray(e.args) || e.args.some((x) => typeof x !== 'string') || !isObj(e.env)) return null
    if (Object.values(e.env).some((v) => typeof v !== 'string')) return null
    return { command: e.command, args: e.args as string[], env: e.env as Record<string, string> }
  } catch {
    return null
  }
}

export const agyRoomRecordText = (e: AgyRoomEntry): string =>
  `${JSON.stringify({ version: AGY_ROOM_RECORD_VERSION, name: AGY_ROOM_SERVER, entry: e }, null, 2)}\n`

/**
 * What Antigravity's config says about aihub-room, for this app:
 *  - 'missing': no such entry (the app may add it)
 *  - 'ours': exactly this app's entry (record = the app registered it; otherwise another profile / an earlier
 *    registration of the very same entry: it runs this app's own script, so it is taken and recorded)
 *  - 'disabled': this app's entry, switched off in Antigravity (agy mcp disable): not used, not changed
 *  - 'stale': the app's earlier entry (= the record) but this app now lives elsewhere (update / moved): not used,
 *    not replaced (the person removes it in 도구 → 연결, the next send registers the new one)
 *  - 'foreign': another entry under that name (any upper / lower case), or more than one: never touched
 *  - 'unsure': the file is there but could not be read or understood
 * text = the file's text, '' = no file, null = there but unreadable.
 */
export type AgyRoomState = 'missing' | 'ours' | 'disabled' | 'stale' | 'foreign' | 'unsure'

export function agyRoomState(text: string | null, want: AgyRoomEntry, record: AgyRoomEntry | null, win: boolean): AgyRoomState {
  if (text === null) return 'unsure'
  const t = text.replace(/^\uFEFF/, '').trim()
  if (!t) return 'missing'
  let j: unknown
  try {
    j = JSON.parse(t)
  } catch {
    return 'unsure'
  }
  if (!isObj(j)) return 'unsure'
  if (j.mcpServers === undefined) return 'missing'
  if (!isObj(j.mcpServers)) return 'unsure'
  const names = Object.keys(j.mcpServers).filter((k) => k.toLowerCase() === AGY_ROOM_SERVER)
  if (!names.length) return 'missing'
  if (names.length > 1 || names[0] !== AGY_ROOM_SERVER) return 'foreign'
  const raw = j.mcpServers[AGY_ROOM_SERVER]
  if (agyEntrySame(raw, want, win)) return 'ours'
  if (agyEntrySame(raw, want, win, true)) return 'disabled'
  if (record && agyEntrySame(raw, record, win, true)) return 'stale'
  return 'foreign'
}

/**
 * <work folder>/.agents/mcp_config.json (Antigravity's workspace MCP config): does it define aihub-room? Then which
 * one agy starts is not certain and the app does not hand its own. '' = no file; null = there but unreadable = true.
 */
export function agyWorkspaceTaken(text: string | null): boolean {
  if (text === null) return true
  const t = text.replace(/^\uFEFF/, '').trim()
  if (!t) return false
  try {
    const j = JSON.parse(t) as unknown
    if (!isObj(j)) return true
    if (j.mcpServers === undefined) return false
    if (!isObj(j.mcpServers)) return true
    return Object.keys(j.mcpServers).some((k) => k.toLowerCase() === AGY_ROOM_SERVER)
  } catch {
    return true
  }
}

/** env names the app gives an Antigravity room run with helpers (and removes from every other agy run) */
export const AGY_COLLAB_ENV = { room: 'AIHUB_COLLAB_ROOM', run: 'AIHUB_COLLAB_RUN', data: 'AIHUB_COLLAB_DATA' } as const

/**
 * The agy child's env: AI Hub's own CLAUDECODE leftovers and every AIHUB_COLLAB_* (any letter case: Windows env names
 * are case-insensitive) removed, then — only for a run with helpers — the room id, run id and data folder. Nothing
 * secret: the helper server re-checks each call against rooms.live.json, which only AI Hub main writes.
 */
export function agyChildEnv(
  base: Record<string, string | undefined>,
  collab: { room: string; run: string; data: string } | null
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(base)) {
    const up = k.toUpperCase()
    if (up === 'CLAUDECODE' || up === 'CLAUDE_CODE_ENTRYPOINT' || up === 'CLAUDE_CODE_SSE_PORT' || up.startsWith('AIHUB_COLLAB_')) continue
    env[k] = v
  }
  env.NO_COLOR = '1'
  if (collab) {
    env[AGY_COLLAB_ENV.room] = collab.room
    env[AGY_COLLAB_ENV.run] = collab.run
    env[AGY_COLLAB_ENV.data] = collab.data
  }
  return env
}

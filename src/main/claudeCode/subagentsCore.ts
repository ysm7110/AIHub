// [cc/subagents] Pure helpers for 서로 도우미로 쓰기 (no electron / fs / child_process: checkable with a plain script).
import type { CcEngine, CcHelperEffort, CcMcpAddSpec, CcMcpEngine, CcMcpServer, CcSubagentState } from '../../shared/ipc'
import { CC_EFFORTS_OF, CC_MODEL_VALUE_RE, SUBAGENT_MODEL_RE } from '../../shared/ipc/cc'

export const SUBAGENT_NAME = 'aihub-agents'

/** helpers each side gets (never itself) */
export const SUBAGENT_HELPERS: Record<CcMcpEngine, string[]> = {
  claude: ['Codex'],
  codex: ['Claude Code']
}

/** Helpers shown for a side: + Antigravity only when Antigravity is on in Settings AND its helper switch is on. */
export const helpersFor = (engine: CcMcpEngine, agyHelper: boolean): string[] => [
  ...SUBAGENT_HELPERS[engine],
  ...(agyHelper ? ['Antigravity (읽기 전용)'] : [])
]

export interface SubagentPaths {
  /** AI Hub.exe (installed) or electron.exe (dev): run with ELECTRON_RUN_AS_NODE=1 */
  exe: string
  /** resources/aihub-agents-mcp.cjs outside app.asar */
  script: string
  /** AI Hub data folder (settings.json, subagents.json, subagents.runtime.json) */
  data: string
}

/** The add request for the existing MCP wrapper (validated again by buildAdd). Claude: user scope. */
export function subagentAddSpec(engine: CcMcpEngine, p: SubagentPaths): CcMcpAddSpec {
  return {
    engine,
    name: SUBAGENT_NAME,
    transport: 'stdio',
    ...(engine === 'claude' ? { scope: 'user' as const } : {}),
    command: p.exe,
    args: [p.script, '--for', engine, '--data', p.data],
    env: ['ELECTRON_RUN_AS_NODE=1']
  }
}

const norm = (s: string): string => s.replace(/\\/g, '/').replace(/["']/g, '').toLowerCase()

/** missing / ok (points at this app's current exe, script and data folder) / stale (anything else) */
export function subagentState(servers: CcMcpServer[], p: SubagentPaths): { state: CcSubagentState; server?: CcMcpServer } {
  const server = servers.find((s) => s.name === SUBAGENT_NAME)
  if (!server) return { state: 'missing' }
  const t = norm(server.target)
  const ok = [p.exe, p.script, p.data].every((x) => t.includes(norm(x)))
  return { state: ok ? 'ok' : 'stale', server }
}

/**
 * Codex waits only 60 s for an MCP tool by default: set tool_timeout_sec inside the [mcp_servers.aihub-agents]
 * table (replace an existing value, or insert right after the header). Other tables are untouched. Returns null
 * when the table is not there.
 */
export function withToolTimeout(toml: string, seconds: number): string | null {
  const nl = toml.includes('\r\n') ? '\r\n' : '\n'
  const lines = toml.split(/\r?\n/)
  const head = lines.findIndex((l) => /^\s*\[\s*mcp_servers\s*\.\s*"?aihub-agents"?\s*\]\s*(#.*)?$/.test(l))
  if (head < 0) return null
  let end = lines.length
  for (let i = head + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i
      break
    }
  }
  const row = `tool_timeout_sec = ${Math.round(seconds)}`
  const at = lines.slice(head + 1, end).findIndex((l) => /^\s*tool_timeout_sec\s*=/.test(l))
  if (at >= 0) lines[head + 1 + at] = row
  else lines.splice(head + 1, 0, row)
  return lines.join(nl)
}

export interface SubagentOptions {
  allowEdits: boolean
  /** Antigravity 도우미 switch (default off; also needs Antigravity on in Settings) */
  antigravityHelper: boolean
  timeoutMin: number
  /** Claude 협업: helper answers a room's AI may get in one turn (1..10) */
  collabMaxCalls: number
  claudeRole: string
  codexRole: string
  antigravityRole: string
  models: Record<CcEngine, string>
  efforts: Record<CcEngine, CcHelperEffort>
}

// Keep this in sync with mergeOptions in resources/aihub-agents-mcp.cjs. An empty string clears an override.
const isModel = (helper: CcEngine, v: unknown): v is string =>
  typeof v === 'string' && (v === '' || SUBAGENT_MODEL_RE.test(v) || (helper !== 'antigravity' && CC_MODEL_VALUE_RE.test(v)))

function isEffort(helper: CcEngine, v: unknown): v is CcHelperEffort {
  if (helper === 'antigravity') return v === 'default'
  return v === 'persistent' ? helper === 'codex' : CC_EFFORTS_OF[helper].some((e) => v === e)
}

/** Model and effort are saved together. Model-only clients reset the previous override. */
export function helperModelPatch(
  helper: unknown,
  model: unknown,
  effort: unknown = 'default',
  effortsOf?: (engine: CcMcpEngine, model: string) => readonly string[] | undefined
): Record<string, string> {
  if (helper !== 'claude' && helper !== 'codex' && helper !== 'antigravity') throw new Error('도우미 이름이 올바르지 않아요.')
  if (!isModel(helper, model)) throw new Error('도우미 모델 이름이 올바르지 않아요.')
  if (!isEffort(helper, effort)) throw new Error('도우미 추론 강도가 올바르지 않아요.')
  if (helper === 'antigravity') return { antigravityModel: model }
  const supported = effortsOf?.(helper, model)
  const selected = supported ? supported.includes(effort) : effort !== 'persistent'
  return { [`${helper}Model`]: model, [`${helper}Effort`]: selected ? effort : 'default' }
}

/** Same as the script's cleanRole: control characters (except newlines) become spaces, trimmed, max 1000. */
export function cleanRole(v: unknown): string | null {
  if (typeof v !== 'string') return null
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000)
}

/** Same rules as the script's mergeOptions (only the fields the screen shows). */
export function mergeSubagentOptions(...layers: unknown[]): SubagentOptions {
  const o: SubagentOptions = {
    allowEdits: false,
    antigravityHelper: false,
    timeoutMin: 10,
    collabMaxCalls: 8,
    claudeRole: '',
    codexRole: '',
    antigravityRole: '',
    models: { claude: '', codex: '', antigravity: '' },
    efforts: { claude: 'default', codex: 'default', antigravity: 'default' }
  }
  for (const l of layers) {
    if (!l || typeof l !== 'object') continue
    const r = l as Record<string, unknown>
    if (typeof r.allowEdits === 'boolean') o.allowEdits = r.allowEdits
    if (typeof r.antigravityHelper === 'boolean') o.antigravityHelper = r.antigravityHelper
    if (Number.isInteger(r.timeoutMin) && (r.timeoutMin as number) >= 1 && (r.timeoutMin as number) <= 60) o.timeoutMin = r.timeoutMin as number
    if (Number.isInteger(r.collabMaxCalls) && (r.collabMaxCalls as number) >= 1 && (r.collabMaxCalls as number) <= 10) {
      o.collabMaxCalls = r.collabMaxCalls as number
    }
    for (const helper of ['claude', 'codex', 'antigravity'] as const) {
      const v = r[`${helper}Model`]
      if (isModel(helper, v) && v !== o.models[helper]) {
        o.models[helper] = v
        o.efforts[helper] = 'default'
      }
      const effort = r[`${helper}Effort`]
      if (isEffort(helper, effort)) o.efforts[helper] = effort
    }
    for (const k of ['claudeRole', 'codexRole', 'antigravityRole'] as const) {
      const v = cleanRole(r[k])
      if (v !== null) o[k] = v
    }
  }
  return o
}

/** Role key of a helper in subagents.json */
export function roleKey(helper: unknown): 'claudeRole' | 'codexRole' | 'antigravityRole' {
  if (helper !== 'claude' && helper !== 'codex' && helper !== 'antigravity') throw new Error('도우미 이름이 올바르지 않아요.')
  return `${helper}Role`
}

const TEXT_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,40}$/

/** Screen words of the 도우미 settings: the default "text" object, the user's "text" over it (one-line strings only,
 *  at most 300 characters, known keys only). */
export function mergeHelperText(defaults: unknown, user: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  const d = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? (defaults as Record<string, unknown>) : {}
  for (const [k, v] of Object.entries(d)) if (TEXT_KEY_RE.test(k) && typeof v === 'string') out[k] = v
  const u = user && typeof user === 'object' && !Array.isArray(user) ? (user as Record<string, unknown>) : {}
  for (const [k, v] of Object.entries(u)) {
    // eslint-disable-next-line no-control-regex
    if (k in out && typeof v === 'string' && v.length <= 300) out[k] = v.replace(/[\u0000-\u001f\u007f]/g, ' ')
  }
  return out
}

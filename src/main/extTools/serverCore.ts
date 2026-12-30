// [cc/ext] The MCP server "aihub-tools" as handed to a Claude / Codex room run, and the exact checks of it (pure).
// It is the relay resources/aihub-tools-mcp.cjs, run by the app's own exe. The pipe name and the one-time ticket reach
// only the relay's environment:
//  - Claude: Options.mcpServers env
//  - Codex: the SDK turns every config value into `--config key=value` arguments, which any program of this PC can list.
//    So the config only names two variables (env_vars) that Codex hands on to this one server; their values are in the
//    environment of codex.exe. Checked with made-up values on codex-cli 0.179: its other MCP servers do not get them
//    unless they ask by name (such a server counts as a direct one: ./gateCore.ts), but shell commands DO, so the run's
//    config empties the two for commands (EXT_SHELL_POLICY).
import { isAbsolute } from 'node:path'

export const EXT_SERVER = 'aihub-tools'
export const EXT_SCRIPT = 'aihub-tools-mcp.cjs'
export const EXT_TOOL_PREFIX = `mcp__${EXT_SERVER}__`
/** longer than the gate itself takes at most (./hub.ts SEND_BY_MS + the change + the look after it, or + the tests + stopping them:
 *  ./servers/unityTests.ts TEST_TIMES) */
export const EXT_TIMEOUT_SEC = 10 * 60
export const EXT_PIPE_VAR = 'AIHUB_EXT_PIPE'
export const EXT_TICKET_VAR = 'AIHUB_EXT_TOKEN'
const VARS = [EXT_PIPE_VAR, EXT_TICKET_VAR]
export const EXT_VARS: readonly string[] = VARS
/** Codex config for a run with the relay: commands see the two variables empty (every other setting stays the person's) */
export const extShellPolicy = (): { set: Record<string, string> } => ({ set: { [EXT_PIPE_VAR]: '', [EXT_TICKET_VAR]: '' } })
export const isExtShellPolicy = (v: unknown): boolean =>
  isObj(v) && hasKeys(v, ['set']) && isObj(v.set) && hasKeys(v.set, VARS) && VARS.every((k) => (v.set as Record<string, unknown>)[k] === '')
/** the same as the CLI reports for every server handed over by the app (../codex/collabCore.ts ROOM_SERVER_SOURCE) */
const EXT_SOURCE = 'dynamic'

export interface ExtPaths {
  exe: string
  script: string
}
/** what the app gives this run: the last check before the start compares with it */
export interface ExtWant {
  paths: ExtPaths
  tools: readonly string[]
}
export interface ExtSecret {
  pipe: string
  ticket: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const hasKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o)
  return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x))
}
// eslint-disable-next-line no-control-regex
const okPath = (v: unknown): v is string => typeof v === 'string' && v.length <= 1024 && isAbsolute(v) && !/[\u0000-\u001f"]/.test(v)
/** exactly the program and the script the app chose for this run */
const isOurs = (s: Record<string, unknown>, p: ExtPaths): boolean =>
  okPath(p.exe) && okPath(p.script) && /[\\/]aihub-tools-mcp\.cjs$/.test(p.script) && s.command === p.exe && Array.isArray(s.args) && s.args.length === 1 && s.args[0] === p.script

// ---------- Claude ----------

export interface ClaudeExtServer {
  type: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
  timeout: number
}

export const claudeExtServer = (p: ExtPaths, s: ExtSecret): ClaudeExtServer => ({
  type: 'stdio',
  command: p.exe,
  args: [p.script],
  env: { ELECTRON_RUN_AS_NODE: '1', [EXT_PIPE_VAR]: s.pipe, [EXT_TICKET_VAR]: s.ticket },
  timeout: EXT_TIMEOUT_SEC * 1000
})

/** Is this exactly what claudeExtServer() makes with these paths? */
export function isClaudeExtServer(s: unknown, paths: ExtPaths): boolean {
  if (!isObj(s) || !hasKeys(s, ['type', 'command', 'args', 'env', 'timeout'])) return false
  if (s.type !== 'stdio' || !isOurs(s, paths) || s.timeout !== EXT_TIMEOUT_SEC * 1000) return false
  const e = s.env
  return isObj(e) && hasKeys(e, ['ELECTRON_RUN_AS_NODE', ...VARS]) && e.ELECTRON_RUN_AS_NODE === '1' && VARS.every((v) => typeof e[v] === 'string' && !!e[v])
}

/** full Claude names of the tools */
export const extToolNames = (tools: readonly string[]): string[] => tools.map((t) => `${EXT_TOOL_PREFIX}${t}`)

/**
 * One Claude tool call: 'ask' = a tool this run got, from exactly the app's server (the gate decides and shows the card,
 * so Claude's own card is left out); 'deny' = our name, but not this run's tool or not the app's server; null = not ours.
 */
export function extToolDecision(toolName: string, tools: readonly string[] | null, server?: unknown): 'ask' | 'deny' | null {
  if (toolName !== `mcp__${EXT_SERVER}` && !toolName.startsWith(EXT_TOOL_PREFIX)) return null
  if (!tools?.includes(toolName)) return 'deny'
  return isObj(server) && server.name === EXT_SERVER && server.source === EXT_SOURCE ? 'ask' : 'deny'
}

// ---------- Codex ----------

export interface CodexExtServer {
  command: string
  args: string[]
  enabled: true
  tool_timeout_sec: number
  env: { ELECTRON_RUN_AS_NODE: '1' }
  env_vars: string[]
  tools: Record<string, { approval_mode: 'approve' }>
}

/** Every tool is named on its own; nothing is approved for the whole server. */
export const codexExtServer = (p: ExtPaths, tools: readonly string[]): CodexExtServer => ({
  command: p.exe,
  args: [p.script],
  enabled: true,
  tool_timeout_sec: EXT_TIMEOUT_SEC,
  env: { ELECTRON_RUN_AS_NODE: '1' },
  env_vars: [...VARS],
  tools: Object.fromEntries(tools.map((t) => [t, { approval_mode: 'approve' as const }]))
})

/** Is this exactly what codexExtServer() makes with these paths and this run's tools? */
export function isCodexExtServer(s: unknown, want: ExtWant): boolean {
  if (!isObj(s) || !hasKeys(s, ['command', 'args', 'enabled', 'tool_timeout_sec', 'env', 'env_vars', 'tools'])) return false
  if (!isOurs(s, want.paths) || s.enabled !== true || s.tool_timeout_sec !== EXT_TIMEOUT_SEC) return false
  if (!isObj(s.env) || !hasKeys(s.env, ['ELECTRON_RUN_AS_NODE']) || s.env.ELECTRON_RUN_AS_NODE !== '1') return false
  if (!Array.isArray(s.env_vars) || s.env_vars.length !== VARS.length || !VARS.every((v, i) => (s.env_vars as unknown[])[i] === v)) return false
  if (!isObj(s.tools) || !want.tools.length || !hasKeys(s.tools, want.tools)) return false
  return Object.values(s.tools).every((t) => isObj(t) && hasKeys(t, ['approval_mode']) && t.approval_mode === 'approve')
}

/** what codex.exe gets in its environment for the relay */
export const extEnv = (s: ExtSecret): Record<string, string> => ({ [EXT_PIPE_VAR]: s.pipe, [EXT_TICKET_VAR]: s.ticket })

/** another server of the person's Codex config switched off for one run: exactly { enabled: false } */
export const isServerOff = (s: unknown): boolean => isObj(s) && hasKeys(s, ['enabled']) && s.enabled === false

// ---------- progress log ----------

export const NOT_RUN_MARK = '[AI Hub: 실행하지 않음]'
export const UNSURE_MARK = '[AI Hub: 확인 필요]'

export const CALLED_MARK = '[AI Hub: 결과 모름]'

// ---------- tests ----------

/** counted by the app itself (./servers/unityTests.ts), never taken from a text of the project */
export interface TestCounts {
  passed: number
  failed: number
  skipped: number
  inconclusive: number
  notRun: number
}
/** how every answer about a test run begins: only this much of it is ever read again */
export const testMark = (c: TestCounts): string => `[AI Hub: 테스트 통과 ${c.passed} · 실패 ${c.failed} · 건너뜀 ${c.skipped} · 결론 없음 ${c.inconclusive} · 돌지 않음 ${c.notRun}]`
export const TEST_UNSURE_MARK = '[AI Hub: 테스트 확인 필요]'
export const TEST_STOP_MARK = '[AI Hub: 테스트 중지 요청]'
export const TEST_REFUSED_MARK = '[AI Hub: 테스트 시작 안 됨]'
const TEST_TOOL = 'test_start'
/** a refusal that begins with this has its own word in the progress log */
export const TEST_NONE = '맞는 테스트가 없어 돌리지 않았어요'
const TEST_RE = /^(?:Error: )?\[AI Hub: 테스트 (?:(확인 필요)|(중지 요청)|시작 안 됨|통과 (\d{1,7}) · 실패 (\d{1,7}) · 건너뜀 (\d{1,7}) · 결론 없음 (\d{1,7}) · 돌지 않음 (\d{1,7}))\]/

/** The progress line of a test run: fixed words and the numbers of the mark at the very beginning. '' = it is none.
 *  tool = whose answer it is: what another tool's answer begins with is only data */
export function testOutcome(text: string, isError: boolean, tool: string): string {
  if (tool !== TEST_TOOL && tool !== `${EXT_TOOL_PREFIX}${TEST_TOOL}`) return ''
  if (isError && text.replace(/^Error: /, '').startsWith(`${NOT_RUN_MARK} ${TEST_NONE}`)) return TEST_NONE
  const m = TEST_RE.exec(text)
  if (!m) return ''
  if (m[2]) return '테스트 중지를 요청했어요. Unity 에서 멈췄는지 확인해 주세요'
  if (!m[1] && m[3] === undefined) return isError ? '테스트를 시작하지 못했어요' : '결과 확인 필요'
  const [passed, failed, skipped, inconclusive, notRun] = m.slice(3).map(Number)
  const more = `${skipped ? ` · 건너뜀 ${skipped}개` : ''}${notRun ? ` · 돌지 않음 ${notRun}개` : ''}`
  if (!m[1] && isError && failed) return `테스트 ${passed + failed + skipped + inconclusive}개 중 ${failed}개 실패${more}`
  if (!m[1] && isError && !passed) return '통과한 테스트가 없어요'
  if (!m[1] && !isError && passed && !failed && !inconclusive) return more ? `테스트 ${passed}개 통과${more}` : `테스트 ${passed}개 모두 통과`
  return '결과 확인 필요'
}

/** What the progress log and the saved tool line say about a finished call: a fixed word, never the program's own text
 *  (it may hold values, paths or scene contents). */
export const extOutcome = (text: string, isError: boolean, tool = ''): string =>
  testOutcome(text, isError, tool) ||
  (!isError ? (text.startsWith(CALLED_MARK) ? '불렀어요. 결과는 확인하지 못했어요' : '') : text.includes(NOT_RUN_MARK) ? '실행하지 않음' : text.includes(UNSURE_MARK) ? '됐는지 확인 필요' : '오류가 났어요')

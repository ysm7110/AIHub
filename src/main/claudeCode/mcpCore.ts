// [cc/mcp] Pure helpers for the MCP 연결 screen (no electron / fs / child_process here, so they can be checked
// with a plain script): input validation, argument arrays for `claude mcp ...` / `codex mcp ...`, output parsing
// and secret masking. Nothing in this file runs a program.
import type {
  CcMcpAddSpec,
  CcMcpEngine,
  CcMcpScope,
  CcMcpServer,
  CcMcpStatus,
  CcMcpTransport
} from '../../shared/ipc'

export const MASK = '••••'

export const MCP_ENGINES: CcMcpEngine[] = ['claude', 'codex']
export const MCP_SCOPES: CcMcpScope[] = ['user', 'project', 'local']
/** transports the add form may send, per engine (Codex CLI: stdio or streamable HTTP only) */
export const MCP_ADD_TRANSPORTS: Record<CcMcpEngine, CcMcpTransport[]> = {
  claude: ['http', 'stdio', 'sse'],
  codex: ['http', 'stdio']
}

/** new server name (also safe as a CLI positional: never starts with '-') */
export const MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
/** header name: starts with a letter / digit so `--header "<name>: v"` is never read as a flag */
const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\u0000-\u001f\u007f]/

const LIMITS = {
  url: 2048,
  command: 1024,
  args: 64,
  arg: 2048,
  env: 32,
  headers: 16,
  value: 4096,
  json: 16 * 1024
}

const fail = (msg: string): never => {
  throw new Error(msg)
}

export function checkMcpEngine(v: unknown): CcMcpEngine {
  // The MCP 연결 screen manages Claude Code / Codex. Antigravity (`agy mcp ...`) is only reached from MCP 양쪽 맞추기
  // (./mcpSync.ts) while it is on in Settings: see the "Antigravity" section at the end of this file.
  return v === 'claude' || v === 'codex' ? v : fail('MCP 연결은 Claude Code 와 Codex 에서만 쓸 수 있어요.')
}

export function checkMcpName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : ''
  return MCP_NAME_RE.test(s)
    ? s
    : fail('이름은 영문·숫자로 시작하고 영문, 숫자, - _ . 만 쓸 수 있어요. (최대 64자)')
}

/** Name of a server that already exists (may contain spaces, e.g. "claude.ai Claude Docs"): must be one the
 *  CLI itself listed. Always passed after `--`. */
export function checkExistingName(v: unknown, known: (name: string) => boolean): string {
  const s = typeof v === 'string' ? v : ''
  if (MCP_NAME_RE.test(s)) return s
  if (s && s.length <= 128 && !CTRL_RE.test(s) && !s.startsWith('-') && known(s)) return s
  return fail('목록에 없는 연결이에요. 목록을 새로 고친 뒤 다시 해 주세요.')
}

export function checkMcpScope(v: unknown): CcMcpScope {
  return MCP_SCOPES.includes(v as CcMcpScope) ? (v as CcMcpScope) : fail('범위를 다시 골라 주세요.')
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** https:// only; http:// for this PC (localhost / 127.0.0.1). ws = also wss:// (add-json WebSocket servers). */
export function checkMcpUrl(v: unknown, ws = false): string {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) fail('주소를 입력해 주세요.')
  if (s.length > LIMITS.url || CTRL_RE.test(s) || /\s/.test(s)) fail('주소가 너무 길거나 쓸 수 없는 글자가 있어요.')
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return fail('주소 모양이 올바르지 않아요. (예: https://mcp.example.com/mcp)')
  }
  if (u.username || u.password) fail('주소에 아이디·비밀번호를 넣지 말고 헤더로 넣어 주세요.')
  const local = LOCAL_HOSTS.has(u.hostname.toLowerCase())
  const secure = u.protocol === 'https:' || (ws && u.protocol === 'wss:')
  const plainLocal = local && (u.protocol === 'http:' || (ws && u.protocol === 'ws:'))
  if (!secure && !plainLocal) fail('주소는 https:// 로 시작해야 해요. (http:// 는 localhost / 127.0.0.1 만 돼요)')
  return s
}

const cleanArg = (v: unknown, max: number, what: string): string => {
  if (typeof v !== 'string') fail(`${what} 값이 올바르지 않아요.`)
  const s = v as string
  if (s.length > max) fail(`${what}이(가) 너무 길어요.`)
  if (/[\u0000\r\n]/.test(s)) fail(`${what}에 줄바꿈은 쓸 수 없어요.`)
  return s
}

function checkCommand(v: unknown): string {
  const s = cleanArg(typeof v === 'string' ? v.trim() : v, LIMITS.command, '명령')
  if (!s) fail('실행할 프로그램을 입력해 주세요. (예: npx)')
  if (s.startsWith('-')) fail('프로그램 이름은 - 로 시작할 수 없어요.')
  return s
}

function checkArgs(v: unknown): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > LIMITS.args) fail(`인수는 ${LIMITS.args}개까지 넣을 수 있어요.`)
  return (v as unknown[]).map((a) => cleanArg(a, LIMITS.arg, '인수'))
}

interface Pair {
  key: string
  value: string
}

function checkEnv(v: unknown): Pair[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > LIMITS.env) fail(`환경 변수는 ${LIMITS.env}개까지 넣을 수 있어요.`)
  return (v as unknown[]).map((e) => {
    const s = cleanArg(e, LIMITS.value + 80, '환경 변수')
    const i = s.indexOf('=')
    const key = i < 0 ? '' : s.slice(0, i)
    if (!ENV_KEY_RE.test(key) || key.length > 64) fail('환경 변수 이름은 영문, 숫자, _ 만 쓸 수 있어요. (예: API_KEY)')
    return { key, value: s.slice(i + 1) }
  })
}

function checkHeaders(v: unknown): Pair[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > LIMITS.headers) fail(`헤더는 ${LIMITS.headers}개까지 넣을 수 있어요.`)
  return (v as unknown[]).map((h) => {
    const s = cleanArg(h, LIMITS.value + 80, '헤더')
    const i = s.indexOf(':')
    const key = i < 0 ? '' : s.slice(0, i).trim()
    const value = i < 0 ? '' : s.slice(i + 1).trim()
    if (!HEADER_NAME_RE.test(key)) fail('헤더 이름은 영문, 숫자, - 만 쓸 수 있어요. (예: Authorization)')
    if (!value || CTRL_RE.test(value)) fail(`헤더 ${key} 의 값을 확인해 주세요.`)
    return { key, value }
  })
}

// ---------- secret masking ----------

const SECRET_WORD = '(?:key|token|secret|password|passwd|pwd|auth|credential|bearer|cookie|session)'

/** Hide anything that looks like a secret in free text shown in the UI (CLI output, command lines). */
export function maskText(text: string): string {
  let section = false
  return text
    .split('\n')
    .map((line) => {
      // `claude mcp get`: indented rows under "Headers:" / "Environment:" are always values
      if (/^\s*(Headers|Environment|Env)\s*:\s*$/i.test(line)) {
        section = true
        return line
      }
      if (section) {
        const m = /^(\s{3,}[^\s:=][^:=]*[:=])\s*\S.*$/.exec(line)
        if (m) return `${m[1]} ${MASK}`
        section = false
      }
      return maskLine(line)
    })
    .join('\n')
}

function maskLine(line: string): string {
  return (
    line
      // user:password@ in URLs, and query values (?key=...)
      .replace(/:\/\/[^\s/@]+@/g, `://${MASK}@`)
      .replace(/([?&][^=&\s"']+)=[^&\s"']+/g, `$1=${MASK}`)
      // "name": "value" / name: value / NAME=value where the name looks secret
      .replace(
        new RegExp(
          `(["']?[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*["']?\\s*[:=]\\s*)("[^"]*"|'[^']*'|(?:(?:Bearer|Basic)\\s+)?[^\\s,}]+)`,
          'gi'
        ),
        (_m, k: string, v: string) => (v.includes(MASK) ? `${k}${v}` : `${k}${MASK}`)
      )
      // Authorization-style values anywhere else
      .replace(/\b(Bearer|Basic)\s+(?!•)[^\s"',}]+/gi, `$1 ${MASK}`)
      // --api-key VALUE / --token VALUE (not --bearer-token-env-var NAME: that is a variable name)
      .replace(
        new RegExp(`(?<![A-Za-z0-9_])(--?[A-Za-z0-9_-]*${SECRET_WORD}[A-Za-z0-9_-]*)\\s+(?![-•])\\S+`, 'gi'),
        (m, f: string) => (/-env-var$/i.test(f) ? m : `${f} ${MASK}`)
      )
      // well-known token shapes
      .replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|xox[a-z]|pat|eyJ)[-_A-Za-z0-9]{16,}(?:\.[-_A-Za-z0-9]+)*/g, MASK)
  )
}

/** Replace exact secret values (what the user just typed) wherever the CLI echoes them back. */
export function maskValues(text: string, secrets: string[]): string {
  let out = text
  for (const s of [...new Set(secrets)].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.split(s).join(MASK)
  }
  return out
}

/** Mask values of secret-looking keys / env / header maps inside parsed JSON (Codex `--json`, add-json preview). */
export function maskJson(v: unknown, underSecret = false): unknown {
  if (Array.isArray(v)) {
    // ["--token", "value"]: the value after a secret-looking flag
    const flag = new RegExp(`^--?[A-Za-z0-9_-]*${SECRET_WORD}[A-Za-z0-9_-]*$`, 'i')
    return v.map((x, i) => {
      const prev: unknown = v[i - 1]
      const afterFlag = typeof prev === 'string' && flag.test(prev) && !/-env-var$/i.test(prev)
      return afterFlag && typeof x === 'string' && !x.startsWith('-') ? MASK : maskJson(x, underSecret)
    })
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const secretMap = /^(env|headers|http_headers|env_http_headers)$/i.test(k)
      const secretKey = new RegExp(SECRET_WORD, 'i').test(k) && !/_env_var$|env_vars$|status$/i.test(k)
      out[k] = maskJson(val, underSecret || secretMap || secretKey)
    }
    return out
  }
  if (typeof v === 'string') return underSecret ? (v ? MASK : v) : maskLine(v)
  return underSecret && v !== null && v !== undefined && typeof v !== 'boolean' ? MASK : v
}

// ---------- argument arrays ----------

export interface McpCommand {
  /** argument array for execFile / spawn (shell: false) */
  args: string[]
  /** same command for the confirmation dialog, secrets masked */
  display: string
  /** exact secret values inside args (masked if the CLI prints them back) */
  secrets: string[]
  /** the server runs a program on this PC */
  stdio: boolean
  transport: CcMcpTransport
  scope?: CcMcpScope
}

const quote = (a: string): string => (a === '' || /[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)

class Argv {
  args: string[] = []
  shown: string[] = []
  secrets: string[] = []
  add(real: string, shown: string = real): this {
    this.args.push(real)
    this.shown.push(quote(shown))
    return this
  }
  /** user-typed argument: shown through the generic masking */
  user(real: string): this {
    return this.add(real, maskLine(real))
  }
  secret(real: string, shown: string, value: string): this {
    if (value) this.secrets.push(value)
    return this.add(real, shown)
  }
  display(cli: string): string {
    // "--token VALUE" pairs: mask across neighbouring arguments too
    return maskLine([cli, ...this.shown].join(' '))
  }
}

interface JsonServer {
  json: string
  shown: string
  stdio: boolean
  transport: CcMcpTransport
  secrets: string[]
}

/** One server object pasted from docs ({"command": ...} or {"type": "http", "url": ...}). */
export function checkServerJson(v: unknown): JsonServer {
  const raw = typeof v === 'string' ? v.trim() : ''
  if (!raw) fail('JSON 을 붙여 넣어 주세요.')
  if (raw.length > LIMITS.json) fail('JSON 이 너무 길어요.')
  let o: unknown
  try {
    o = JSON.parse(raw)
  } catch {
    return fail('JSON 모양이 올바르지 않아요. { 로 시작하고 } 로 끝나는지 확인해 주세요.')
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fail('연결 하나의 JSON({ ... })을 붙여 넣어 주세요.')
  const src = o as Record<string, unknown>
  const ALLOWED = ['type', 'command', 'args', 'env', 'url', 'headers', 'oauth']
  const extra = Object.keys(src).filter((k) => !ALLOWED.includes(k))
  if (extra.length) fail(`여기서 지원하지 않는 항목이 있어요: ${extra.slice(0, 5).join(', ')}`)

  const strMap = (m: unknown, what: string, keyRe: RegExp): Record<string, string> | undefined => {
    if (m === undefined) return undefined
    if (!m || typeof m !== 'object' || Array.isArray(m)) fail(`${what} 은(는) { "이름": "값" } 모양이어야 해요.`)
    const out: Record<string, string> = {}
    const entries = Object.entries(m as Record<string, unknown>)
    if (entries.length > LIMITS.env) fail(`${what} 이(가) 너무 많아요.`)
    for (const [k, val] of entries) {
      if (!keyRe.test(k)) fail(`${what} 이름을 확인해 주세요: ${k.slice(0, 40)}`)
      out[k] = cleanArg(val, LIMITS.value, what)
    }
    return out
  }

  const type = src.type === undefined ? undefined : String(src.type)
  if (type !== undefined && !['stdio', 'http', 'sse', 'ws'].includes(type)) fail('type 은 stdio, http, sse, ws 중 하나여야 해요.')
  const out: Record<string, unknown> = {}
  const secrets: string[] = []
  let stdio = false
  let transport: CcMcpTransport
  if (src.url !== undefined) {
    if (src.command !== undefined) fail('url 과 command 를 함께 쓸 수 없어요.')
    if (type === 'stdio') fail('주소(url)가 있으면 type 은 http, sse, ws 중 하나여야 해요.')
    if (!type) fail('주소(url)가 있으면 "type": "http" (또는 "sse") 를 함께 적어 주세요.')
    transport = type as CcMcpTransport
    out.type = type
    out.url = checkMcpUrl(src.url, type === 'ws')
    const headers = strMap(src.headers, 'headers', HEADER_NAME_RE)
    if (headers) {
      out.headers = headers
      secrets.push(...Object.values(headers))
    }
    if (src.oauth !== undefined) {
      const oa = src.oauth as Record<string, unknown>
      if (!oa || typeof oa !== 'object' || Array.isArray(oa)) fail('oauth 항목을 확인해 주세요.')
      const o2: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(oa)) {
        if (k === 'clientId' && typeof val === 'string' && val.length <= 256 && !CTRL_RE.test(val)) o2.clientId = val
        else if (k === 'callbackPort' && Number.isInteger(val) && (val as number) > 0 && (val as number) < 65536) o2.callbackPort = val
        else fail(`oauth 에서 지원하지 않는 항목이에요: ${k.slice(0, 40)}`)
      }
      out.oauth = o2
    }
  } else {
    if (type !== undefined && type !== 'stdio') fail('주소(url)가 없으면 command 가 있어야 해요.')
    if (src.headers !== undefined || src.oauth !== undefined) fail('headers / oauth 는 주소(url) 연결에서만 쓸 수 있어요.')
    stdio = true
    transport = 'stdio'
    out.type = 'stdio'
    out.command = checkCommand(src.command)
    out.args = checkArgs(src.args)
    const env = strMap(src.env, 'env', ENV_KEY_RE)
    if (env) {
      out.env = env
      secrets.push(...Object.values(env))
    }
  }
  return { json: JSON.stringify(out), shown: JSON.stringify(maskJson(out)), stdio, transport, secrets }
}

/**
 * Validate an add request and build the exact CLI arguments.
 *  claude: mcp add --transport <t> --scope <s> <name> [-e K=V]... [--header "N: v"]... -- <commandOrUrl> [args...]
 *          mcp add-json --scope <s> -- <name> <json>
 *  codex:  mcp add [--env K=V]... <name> -- <command> [args...]
 *          mcp add --url <url> [--bearer-token-env-var VAR] <name>
 * `--` ends option parsing in both CLIs, so nothing the user typed after it can become a CLI flag.
 */
export function buildAdd(spec: CcMcpAddSpec): McpCommand {
  const s = (spec ?? {}) as Partial<CcMcpAddSpec>
  const engine = checkMcpEngine(s.engine)
  const name = checkMcpName(s.name)
  const a = new Argv()

  if (s.json !== undefined) {
    if (engine !== 'claude') fail('JSON 으로 추가는 Claude Code 에서만 돼요.')
    const scope = checkMcpScope(s.scope ?? 'user')
    const j = checkServerJson(s.json)
    a.add('mcp').add('add-json').add('--scope').add(scope).add('--').add(name)
    a.add(j.json, j.shown)
    a.secrets.push(...j.secrets)
    return { args: a.args, display: a.display('claude'), secrets: a.secrets, stdio: j.stdio, transport: j.transport, scope }
  }

  const transport = s.transport as CcMcpTransport
  if (!MCP_ADD_TRANSPORTS[engine].includes(transport)) {
    fail(engine === 'codex' ? 'Codex 는 웹 주소(HTTP)와 내 PC 프로그램(stdio)만 돼요.' : '종류를 다시 골라 주세요.')
  }
  const stdio = transport === 'stdio'
  const env = checkEnv(s.env)
  const headers = checkHeaders(s.headers)
  if (!stdio && env.length) fail('환경 변수는 내 PC 프로그램(stdio) 연결에서만 쓸 수 있어요.')
  if (stdio && headers.length) fail('헤더는 웹 주소 연결에서만 쓸 수 있어요.')

  if (engine === 'claude') {
    const scope = checkMcpScope(s.scope ?? 'user')
    a.add('mcp').add('add').add('--transport').add(transport).add('--scope').add(scope).add(name)
    for (const e of env) a.add('-e').secret(`${e.key}=${e.value}`, `${e.key}=${MASK}`, e.value)
    for (const h of headers) a.add('--header').secret(`${h.key}: ${h.value}`, `${h.key}: ${MASK}`, h.value)
    a.add('--')
    if (stdio) {
      a.user(checkCommand(s.command))
      for (const arg of checkArgs(s.args)) a.user(arg)
    } else a.user(checkMcpUrl(s.url))
    return { args: a.args, display: a.display('claude'), secrets: a.secrets, stdio, transport, scope }
  }

  // codex: no scope (always ~/.codex/config.toml), no headers on the command line
  if (headers.length) fail('Codex 는 헤더를 직접 넣을 수 없어요. 토큰이 든 환경 변수 이름을 적어 주세요.')
  a.add('mcp').add('add')
  if (stdio) {
    for (const e of env) a.add('--env').secret(`${e.key}=${e.value}`, `${e.key}=${MASK}`, e.value)
    a.add(name).add('--').user(checkCommand(s.command))
    for (const arg of checkArgs(s.args)) a.user(arg)
  } else {
    a.add('--url').user(checkMcpUrl(s.url))
    if (s.bearerEnv !== undefined && s.bearerEnv !== '') {
      const v = typeof s.bearerEnv === 'string' ? s.bearerEnv.trim() : ''
      if (!ENV_KEY_RE.test(v) || v.length > 64) fail('환경 변수 이름은 영문, 숫자, _ 만 쓸 수 있어요. (예: GITHUB_TOKEN)')
      a.add('--bearer-token-env-var').add(v)
    }
    a.add(name)
  }
  return { args: a.args, display: a.display('codex'), secrets: a.secrets, stdio, transport }
}

/** `mcp remove [--scope s] -- <name>` (scope: Claude only; absent = whichever scope has it) */
export function buildRemove(engine: CcMcpEngine, name: string, scope?: CcMcpScope): string[] {
  return engine === 'claude' && scope ? ['mcp', 'remove', '--scope', scope, '--', name] : ['mcp', 'remove', '--', name]
}
export const buildGet = (engine: CcMcpEngine, name: string): string[] =>
  engine === 'codex' ? ['mcp', 'get', '--json', '--', name] : ['mcp', 'get', '--', name]
export const buildList = (engine: CcMcpEngine): string[] => (engine === 'codex' ? ['mcp', 'list', '--json'] : ['mcp', 'list'])
export const buildLogin = (name: string): string[] => ['mcp', 'login', '--', name]
export const buildLogout = (name: string): string[] => ['mcp', 'logout', '--', name]

// ---------- output parsing ----------

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g
export const stripAnsi = (s: string): string => s.replace(ANSI_RE, '').replace(/\r/g, '')

const STATUS_TEXT: Record<CcMcpStatus, string> = {
  connected: '연결됨',
  'needs-login': '로그인 필요',
  failed: '연결 실패',
  pending: '승인 대기',
  disabled: '꺼짐',
  unknown: '확인 안 됨'
}
export const statusLabel = (s: CcMcpStatus): string => STATUS_TEXT[s]

/** English status texts the CLI prints that are not one of the known states -> Korean (first match wins). */
const RAW_STATUS_KO: Array<[RegExp, string]> = [
  [
    /folder not trusted/i,
    '확인 건너뜀 (이 폴더를 아직 믿는 폴더로 등록하지 않아서 연결을 확인하지 않았어요. 이 폴더에서 claude 를 한 번 실행해 주세요)'
  ],
  [/skipped|not checked/i, '확인 건너뜀']
]
/** Unknown status text for the screen: known English texts in Korean, any other text without Korean as '확인 안 됨'. */
export function koStatusText(raw: string): string {
  for (const [re, ko] of RAW_STATUS_KO) if (re.test(raw)) return ko
  return /[가-힣]/.test(raw) ? raw.slice(0, 80) : STATUS_TEXT.unknown
}

function claudeStatus(raw: string): CcMcpStatus {
  const t = raw.toLowerCase()
  if (/fail|error|unreachable|timed? ?out/.test(t)) return 'failed'
  if (/needs? auth|unauthori|log ?in|not authenticated/.test(t)) return 'needs-login'
  if (/pending/.test(t)) return 'pending'
  if (/disabled/.test(t)) return 'disabled'
  if (/\bconnected\b/.test(t)) return 'connected'
  return 'unknown'
}

function transportOf(target: string, tag?: string): CcMcpTransport {
  const t = (tag ?? '').toLowerCase()
  if (t === 'http' || t === 'sse' || t === 'ws' || t === 'stdio') return t
  if (/^https?:\/\//i.test(target)) return 'http'
  if (/^wss?:\/\//i.test(target)) return 'ws'
  return target ? 'stdio' : 'unknown'
}

/** Claude built-ins that are not in the user's MCP config (claude.ai connectors, plugin servers). */
export const isClaudeBuiltin = (name: string): boolean => /^claude\.ai /i.test(name) || /^plugin:/i.test(name)

/**
 * `claude mcp list` (v2.1: no --json). After "Checking MCP server health…" one line per server:
 *   <name>: <command line or URL>[ (HTTP|SSE)] - <symbol> <status text>
 * e.g. "claude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✔ Connected". Unknown lines are skipped.
 */
export function parseClaudeList(out: string): CcMcpServer[] {
  const rows: CcMcpServer[] = []
  const seen = new Set<string>()
  for (const line of stripAnsi(out).split('\n')) {
    if (!line.trim() || /^\s/.test(line)) continue
    if (/^Checking MCP server health/i.test(line) || /^No MCP servers configured/i.test(line)) continue
    const m = /^(.+?): (.*) - (\S+) (.+)$/.exec(line) ?? /^(.+?): (.*) - (.+)$/.exec(line)
    let name: string
    let target: string
    let rawStatus = ''
    if (m) {
      name = m[1]
      target = m[2]
      rawStatus = (m.length === 5 ? m[4] : m[3]).trim()
    } else {
      const m2 = /^(.+?): (\S.*)$/.exec(line)
      if (!m2 || !/^(https?:|wss?:)/i.test(m2[2])) continue // not a server line (a warning, a hint ...)
      name = m2[1]
      target = m2[2]
    }
    name = name.trim()
    if (!name || name.length > 128 || seen.has(name)) continue
    seen.add(name)
    const tag = / \((HTTP|SSE|WS|stdio)\)$/i.exec(target)
    if (tag) target = target.slice(0, tag.index)
    const status = rawStatus ? claudeStatus(rawStatus) : 'unknown'
    const transport = transportOf(target.trim(), tag?.[1])
    const builtin = isClaudeBuiltin(name)
    rows.push({
      name,
      engine: 'claude',
      transport,
      target: maskLine(target.trim()).slice(0, 400),
      status,
      statusText: status === 'unknown' && rawStatus ? koStatusText(rawStatus) : STATUS_TEXT[status],
      builtin: builtin || undefined,
      canLogin: transport === 'http' || transport === 'sse' || /^claude\.ai /i.test(name)
    })
  }
  return rows
}

/**
 * `codex mcp list --json`: an array of
 *   { name, enabled, transport: { type: 'stdio', command, args, env } | { type: 'streamable_http', url,
 *     bearer_token_env_var }, auth_status: 'unsupported' | 'not_logged_in' | 'bearer_token' | 'o_auth' }
 * (no health check is made by Codex). Env / header values are never copied out.
 */
export function parseCodexList(out: string): CcMcpServer[] {
  const text = stripAnsi(out)
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let arr: unknown
  try {
    arr = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new Error('Codex 가 돌려준 목록을 읽지 못했어요.')
  }
  if (!Array.isArray(arr)) return []
  const rows: CcMcpServer[] = []
  for (const it of arr as Record<string, unknown>[]) {
    if (!it || typeof it !== 'object') continue
    const name = typeof it.name === 'string' ? it.name : ''
    if (!name || name.length > 128) continue
    const tr = (it.transport && typeof it.transport === 'object' ? it.transport : {}) as Record<string, unknown>
    const type = String(tr.type ?? '').toLowerCase()
    const url = typeof tr.url === 'string' ? tr.url : ''
    const command = typeof tr.command === 'string' ? tr.command : ''
    const args = Array.isArray(tr.args) ? tr.args.filter((x): x is string => typeof x === 'string') : []
    const http = !!url || type.includes('http')
    const transport: CcMcpTransport = http ? 'http' : type === 'sse' ? 'sse' : command || type === 'stdio' ? 'stdio' : 'unknown'
    const auth = String(it.auth_status ?? '').toLowerCase()
    let status: CcMcpStatus = 'unknown'
    let statusText = '설정됨 (연결 확인은 대화에서 해요)'
    if (it.enabled === false) {
      status = 'disabled'
      statusText = STATUS_TEXT.disabled
    } else if (auth === 'not_logged_in') {
      status = 'needs-login'
      statusText = STATUS_TEXT['needs-login']
    } else if (auth === 'o_auth' || auth === 'oauth') {
      status = 'connected'
      statusText = '로그인됨'
    } else if (auth === 'bearer_token') {
      status = 'connected'
      statusText = '토큰 사용'
    }
    rows.push({
      name,
      engine: 'codex',
      transport,
      target: maskLine(http ? url : [command, ...args].map(quote).join(' ')).slice(0, 400),
      status,
      statusText,
      canLogin: http && auth !== 'bearer_token' && auth !== 'unsupported',
      loggedIn: auth === 'o_auth' || auth === 'oauth' || undefined
    })
  }
  return rows
}

/** Text for 자세히: Claude = the CLI's own text, Codex = its JSON; both with secrets masked. */
export function formatGet(engine: CcMcpEngine, out: string): string {
  const text = stripAnsi(out).trim()
  if (engine === 'codex') {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.stringify(maskJson(JSON.parse(text.slice(start, end + 1))), null, 2)
      } catch {
        /* fall through: masked text */
      }
    }
  }
  const masked = maskText(text).slice(0, 8000)
  return engine === 'claude' ? koGetText(masked) : masked
}

const GET_LABEL_KO: Record<string, string> = {
  scope: '범위',
  status: '상태',
  type: '방식',
  command: '프로그램',
  args: '인수',
  url: '주소',
  environment: '환경 값',
  env: '환경 값',
  headers: '헤더'
}
const GET_SCOPE_KO: Array<[RegExp, string]> = [
  [/^local\b/i, '이 프로젝트에서 나만 씀'],
  [/^user\b/i, '내 모든 프로젝트에서 씀'],
  [/^project\b/i, '프로젝트와 함께 공유(.mcp.json)']
]

/**
 * `claude mcp get` text (already masked) with its labels and the status / scope words in Korean. Values (program,
 * arguments, addresses) stay as they are; the "To remove this server, run: …" hint is dropped (the list has its
 * own 지우기 button). A line it does not know is kept as it is.
 */
export function koGetText(text: string): string {
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (/^\s*To remove this server\b/i.test(line)) continue
    // only the server's own rows (indented once): the name line (no indent) and the rows inside "Headers:" /
    // "Environment:" (indented deeper) are the user's own words
    const m = /^([ \t]{1,2})([A-Za-z]+):(\s*)(.*)$/.exec(line)
    const label = m ? GET_LABEL_KO[m[2].toLowerCase()] : undefined
    if (!m || !label) {
      out.push(line)
      continue
    }
    let value = m[4]
    const key = m[2].toLowerCase()
    if (key === 'status' && value) {
      const raw = value.replace(/^[^A-Za-z가-힣]+/, '')
      const st = claudeStatus(raw)
      value = st === 'unknown' ? koStatusText(raw) : STATUS_TEXT[st]
    } else if (key === 'scope' && value) {
      value = GET_SCOPE_KO.find(([re]) => re.test(value))?.[1] ?? value
    }
    out.push(`${m[1]}${label}:${value ? ` ${value}` : ''}`)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// ---------- Antigravity (agy mcp ...) ----------
// Official: `agy mcp list | add | remove | enable | disable`, global config ~/.gemini/config/mcp_config.json
// ({ mcpServers: { name: { command, args, env, cwd, serverUrl|url, headers, disabled, ... } } }), stdio and
// Streamable HTTP only (no SSE / httpUrl / sseUrl). The config file is read only (never written): changes go
// through `agy mcp add / remove`. Credential files next to it (OAuth tokens) are never read.

/** One server from Antigravity's config. env values stay in main (secret ones are never copied). */
export interface AgyMcpEntry {
  name: string
  transport: CcMcpTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  /** names only */
  headerNames: string[]
  cwd?: string
  disabled: boolean
  /** Korean: why another program can't take it as is ('' / undefined = fine) */
  unsupported?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** mcp_config.json text -> lower-case name -> entry. '' (an empty file) = no servers; null = not JSON. */
export function parseAgyConfig(text: string): Map<string, AgyMcpEntry> | null {
  const map = new Map<string, AgyMcpEntry>()
  const t = text.replace(/^﻿/, '').trim()
  if (!t) return map
  let j: unknown
  try {
    j = JSON.parse(t)
  } catch {
    return null
  }
  if (!isObj(j)) return null
  const servers = j.mcpServers
  if (!isObj(servers)) return map
  for (const [name, raw] of Object.entries(servers).slice(0, 200)) {
    if (!name || name.length > 128 || !isObj(raw)) continue
    const o = raw
    const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    const smap = (v: unknown): Record<string, string> => {
      const out: Record<string, string> = {}
      if (isObj(v)) for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val
      return out
    }
    const url = typeof o.serverUrl === 'string' && o.serverUrl ? o.serverUrl : typeof o.url === 'string' && o.url ? o.url : ''
    const e: AgyMcpEntry = { name, transport: 'unknown', headerNames: [], disabled: o.disabled === true }
    if (typeof o.cwd === 'string' && o.cwd) e.cwd = o.cwd
    if (url) {
      e.transport = 'http'
      e.url = url
      e.headerNames = Object.keys(isObj(o.headers) ? o.headers : {})
    } else if (typeof o.command === 'string' && o.command) {
      e.transport = 'stdio'
      e.command = o.command
      e.args = strs(o.args)
      e.env = smap(o.env)
    } else if (typeof o.sseUrl === 'string' || typeof o.httpUrl === 'string') {
      e.transport = typeof o.sseUrl === 'string' ? 'sse' : 'http'
      e.unsupported = 'Antigravity 가 쓰지 않는 옛 형식(sseUrl / httpUrl)이에요.'
    } else e.unsupported = '명령(command)도 주소(serverUrl)도 없어요.'
    map.set(name.toLowerCase(), e)
  }
  return map
}

/**
 * `agy mcp list` -> server names, or null when the output is not understood (then the config file is used).
 * Checked on agy 1.5.25 with no servers: "No MCP servers configured." The listing with servers was not seen yet,
 * so lines are read conservatively: JSON, or "name: ...", "name (…)", "- name" / "• name" where the name is a
 * plain server name.
 */
export function parseAgyList(out: string): string[] | null {
  const text = stripAnsi(out).trim()
  if (!text) return null
  if (/^No MCP servers configured/im.test(text)) return []
  if (/^[[{]/.test(text)) {
    try {
      const j = JSON.parse(text) as unknown
      const arr = Array.isArray(j) ? j : isObj(j) && isObj(j.mcpServers) ? Object.keys(j.mcpServers) : isObj(j) && Array.isArray(j.servers) ? j.servers : null
      if (!arr) return null
      const names = arr
        .map((x) => (typeof x === 'string' ? x : isObj(x) && typeof x.name === 'string' ? x.name : ''))
        .filter((n) => n && n.length <= 128 && !CTRL_RE.test(n))
      return [...new Set(names)]
    } catch {
      return null
    }
  }
  const names: string[] = []
  const HEAD = /^(configured|mcp|servers?|name|global|workspace|usage|available|no |run |total)\b/i
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    if (!line.trim() || HEAD.test(line.trim())) continue
    const m = /^\s*(?:[-*•✓✔✗✘●○]\s+)?([A-Za-z0-9][A-Za-z0-9_.-]{0,63})(?::\s|:$|\s+\(|\s{2,}|\s+[-–—]\s|$)/.exec(line)
    if (m && !names.includes(m[1])) names.push(m[1])
  }
  return names.length ? names : null
}

/** Shown target (secrets masked). */
export function agyTarget(e: AgyMcpEntry): string {
  const t = e.url ? e.url : e.command ? [e.command, ...(e.args ?? [])].map(quote).join(' ') : ''
  return maskLine(t).slice(0, 400)
}

/** What `agy mcp add` gets from MCP 양쪽 맞추기 (never headers: tokens are not copied). */
export interface AgyAddSpec {
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  /** KEY=value, non-secret values only */
  env?: string[]
  url?: string
}

/**
 * agy mcp add [-t http] [-e K=V]... <name> -- <command> [args...]   (stdio)
 * agy mcp add -t http <name> <url>                                    (Streamable HTTP)
 * Flags must come before <name> (agy rejects them after it); `--` keeps a command / args that begin with '-' as
 * values. The name never starts with '-' (MCP_NAME_RE).
 */
export function buildAgyAdd(spec: AgyAddSpec): McpCommand {
  const s = (spec ?? {}) as Partial<AgyAddSpec>
  const name = checkMcpName(s.name)
  const a = new Argv()
  a.add('mcp').add('add')
  if (s.transport === 'stdio') {
    for (const e of checkEnv(s.env)) a.add('-e').secret(`${e.key}=${e.value}`, `${e.key}=${MASK}`, e.value)
    a.add(name).add('--').user(checkCommand(s.command))
    for (const arg of checkArgs(s.args)) a.user(arg)
    return { args: a.args, display: a.display('agy'), secrets: a.secrets, stdio: true, transport: 'stdio' }
  }
  if (s.transport !== 'http') return fail('Antigravity 는 웹 주소(HTTP)와 내 PC 프로그램(stdio)만 돼요.')
  if (s.env?.length) fail('환경 변수는 내 PC 프로그램(stdio) 연결에서만 쓸 수 있어요.')
  a.add('-t').add('http').add(name).user(checkMcpUrl(s.url))
  return { args: a.args, display: a.display('agy'), secrets: a.secrets, stdio: false, transport: 'http' }
}

/** `agy mcp remove <name>`: only a name agy itself listed (known) and never one that starts with '-'. */
export function buildAgyRemove(name: unknown, known: (name: string) => boolean): string[] {
  const s = typeof name === 'string' ? name : ''
  if (!s || s.startsWith('-') || s.length > 128 || CTRL_RE.test(s) || !known(s)) {
    return fail('목록에 없는 연결이에요. [새로 고침] 뒤 다시 해 주세요.')
  }
  return ['mcp', 'remove', s]
}
export const AGY_LIST_ARGS = ['mcp', 'list']

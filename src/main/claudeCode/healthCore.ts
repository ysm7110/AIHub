// [cc/health] Pure helpers for 도구 점검 + MCP 양쪽 맞추기 (no electron / fs / child_process here, so they can be
// checked with a plain script): settings merge, PATH lookup, version / Serena output parsing, Serena YAML reading
// and the one-line language_servers fix, language guess, MCP list compare and the "copy to the other side" spec.
import type { CcMcpAddSpec, CcMcpPreset, CcMcpServer, CcMcpTransport } from '../../shared/ipc'
import type { HealthSerenaState, McpSyncEngine, McpSyncRow, McpSyncSide } from '../../shared/ipc/health'
import { MCP_NAME_RE, agyTarget, type AgyAddSpec, type AgyMcpEntry } from './mcpCore'

// ---------- settings ----------

export interface LangRule {
  language: string
  match: string[]
  reason: string
}

export interface HealthConfig {
  tools: Record<string, { label: string; hint: string }>
  serenaLanguages: LangRule[]
  mcpSync: { appManaged: string[]; skip: string[]; presets: Record<McpSyncEngine, Record<string, string>> }
  serenaHealthCheckSec: number
}

type Raw = Record<string, unknown>
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {})
const strs = (v: unknown, max = 200): string[] | null =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, max)).slice(0, 60) : null

export const LANG_RE = /^[a-z][a-z0-9_]{0,39}$/

function cleanRules(v: unknown): LangRule[] | null {
  if (!Array.isArray(v)) return null
  const out: LangRule[] = []
  for (const r of v) {
    const o = obj(r)
    const language = typeof o.language === 'string' ? o.language.trim() : ''
    const match = strs(o.match, 200)?.filter((m) => m && !m.includes('..') && !/^[\\/]/.test(m) && !/[\r\n:]/.test(m)) ?? []
    if (!LANG_RE.test(language) || !match.length) continue
    out.push({ language, match, reason: typeof o.reason === 'string' ? o.reason.slice(0, 200) : '{match}' })
  }
  return out
}

/** defaults + the user file (only the keys it has). Broken / odd user values fall back to the defaults. */
export function mergeHealthConfig(def: unknown, user: unknown): HealthConfig {
  const d = obj(def)
  const u = obj(user)
  const tools: HealthConfig['tools'] = {}
  for (const src of [obj(d.tools), obj(u.tools)]) {
    for (const [k, v] of Object.entries(src)) {
      const o = obj(v)
      const prev = tools[k] ?? { label: k, hint: '' }
      tools[k] = {
        label: typeof o.label === 'string' && o.label.trim() ? o.label.slice(0, 60) : prev.label,
        hint: typeof o.hint === 'string' ? o.hint.slice(0, 400) : prev.hint
      }
    }
  }
  const dm = obj(d.mcpSync)
  const um = obj(u.mcpSync)
  const presets = (src: Raw): Record<McpSyncEngine, Record<string, string>> => {
    const out: Record<McpSyncEngine, Record<string, string>> = { claude: {}, codex: {}, antigravity: {} }
    for (const e of ['claude', 'codex', 'antigravity'] as McpSyncEngine[]) {
      for (const [k, v] of Object.entries(obj(src[e]))) if (typeof v === 'string') out[e][k.toLowerCase()] = v
    }
    return out
  }
  const dp = presets(obj(dm.presets))
  const up = presets(obj(um.presets))
  const sec = typeof u.serenaHealthCheckSec === 'number' ? u.serenaHealthCheckSec : d.serenaHealthCheckSec
  return {
    tools,
    serenaLanguages: cleanRules(u.serenaLanguages) ?? cleanRules(d.serenaLanguages) ?? [],
    mcpSync: {
      appManaged: strs(um.appManaged) ?? strs(dm.appManaged) ?? [],
      skip: strs(um.skip) ?? strs(dm.skip) ?? [],
      presets: {
        claude: { ...dp.claude, ...up.claude },
        codex: { ...dp.codex, ...up.codex },
        antigravity: { ...dp.antigravity, ...up.antigravity }
      }
    },
    serenaHealthCheckSec: typeof sec === 'number' && Number.isFinite(sec) ? Math.max(20, Math.min(900, Math.round(sec))) : 180
  }
}

// ---------- programs ----------

/** First `name` + extension found in the folders (exe before cmd). '' = not found. Never runs anything. */
export function findInDirs(name: string, dirs: string[], isFile: (p: string) => boolean, exts = ['.exe', '.cmd']): string {
  const seen = new Set<string>()
  for (const ext of exts) {
    for (const raw of dirs) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '')
      if (!dir || seen.has(`${dir.toLowerCase()}|${ext}`)) continue
      seen.add(`${dir.toLowerCase()}|${ext}`)
      const p = `${dir}\\${name}${ext}`
      if (isFile(p)) return p
    }
  }
  return ''
}

/** "Serena 2.1.0" / "uv 0.13.9 (…)" / "v26.13.1" / "1.0.1" -> "2.1.0" … ('' = none) */
export function parseVersion(out: string): string {
  const m = /v?(\d+\.\d+(?:\.\d+)?(?:[-.+][0-9A-Za-z.]+)?)/.exec(out)
  return m ? m[1].slice(0, 40) : ''
}

// ---------- Serena files ----------

const unquote = (s: string): string => {
  const t = s.trim()
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'")
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t) as string
    } catch {
      return t.slice(1, -1)
    }
  }
  return t
}

/** strip a trailing " # comment" (not inside quotes) */
function splitComment(s: string): { value: string; comment: string } {
  let q: string | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) {
      if (c === q) q = null
    } else if (c === '"' || c === "'") q = c
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return { value: s.slice(0, i).trimEnd(), comment: s.slice(i) }
  }
  return { value: s.trimEnd(), comment: '' }
}

function inlineList(v: string): string[] | null {
  const t = v.trim()
  if (!t.startsWith('[') || !t.endsWith(']')) return null
  const body = t.slice(1, -1).trim()
  if (!body) return []
  return body
    .split(',')
    .map(unquote)
    .filter(Boolean)
}

/** ~/.serena/serena_config.yml `projects:` (a block list of folder paths; also `projects: [..]`). */
export function parseSerenaProjects(text: string): string[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  const i = lines.findIndex((l) => /^projects\s*:/.test(l))
  if (i < 0) return []
  const rest = splitComment(lines[i].replace(/^projects\s*:/, '')).value
  if (rest.trim()) return (inlineList(rest) ?? []).slice(0, 200)
  const out: string[] = []
  for (const l of lines.slice(i + 1)) {
    if (!l.trim() || /^\s*#/.test(l)) continue
    const m = /^\s*-\s+(.+)$/.exec(l)
    if (!m) break
    const v = unquote(splitComment(m[1]).value)
    if (v) out.push(v)
    if (out.length >= 200) break
  }
  return out
}

export interface ProjectYml {
  state: Extract<HealthSerenaState, 'ok' | 'empty' | 'noKey'>
  languages: string[]
  /** 0-based index of the language_servers line (-1 = none) */
  line: number
}

/** `.serena/project.yml`: is language_servers empty? (old files may use a single `language:` key: that is ok) */
export function analyzeProjectYml(text: string): ProjectYml {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
  const i = lines.findIndex((l) => /^language_servers\s*:/.test(l))
  if (i < 0) {
    const old = lines.find((l) => /^language\s*:/.test(l))
    const v = old ? unquote(splitComment(old.replace(/^language\s*:/, '')).value) : ''
    return v ? { state: 'ok', languages: [v], line: -1 } : { state: 'noKey', languages: [], line: -1 }
  }
  const rest = splitComment(lines[i].replace(/^language_servers\s*:/, '')).value.trim()
  let langs: string[] = []
  if (rest) langs = inlineList(rest) ?? (rest === 'null' || rest === '~' ? [] : [unquote(rest)])
  else {
    for (const l of lines.slice(i + 1)) {
      if (!l.trim() || /^\s*#/.test(l)) continue
      const m = /^\s*-\s+(.+)$/.exec(l)
      if (!m) break
      const v = unquote(splitComment(m[1]).value)
      if (v) langs.push(v)
    }
  }
  return { state: langs.length ? 'ok' : 'empty', languages: langs, line: i }
}

export interface YmlFix {
  text: string
  /** 1-based */
  lineNo: number
  before: string
  after: string
}

export const languagesLine = (langs: string[]): string => `language_servers: [${langs.map((l) => JSON.stringify(l)).join(', ')}]`

/**
 * Change only the empty language_servers line (or add it at the end when the key is missing). Every other byte of
 * the file stays as it was (line endings too). null = nothing to fix (already has languages / bad input).
 */
export function fixProjectYml(text: string, langs: string[]): YmlFix | null {
  if (!langs.length || !langs.every((l) => LANG_RE.test(l))) return null
  const a = analyzeProjectYml(text)
  if (a.state === 'ok') return null
  const after = languagesLine(langs)
  const lines = text.split('\n')
  if (a.state === 'empty') {
    const raw = lines[a.line]
    const cr = raw.endsWith('\r') ? '\r' : ''
    const before = raw.replace(/\r$/, '')
    const { comment } = splitComment(before.replace(/^language_servers\s*:/, ''))
    lines[a.line] = `${after}${comment ? ` ${comment}` : ''}${cr}`
    return { text: lines.join('\n'), lineNo: a.line + 1, before, after: lines[a.line].replace(/\r$/, '') }
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const sep = text === '' || text.endsWith('\n') ? '' : eol
  const out = `${text}${sep}${after}${eol}`
  return { text: out, lineNo: out.split('\n').length - 1, before: '', after }
}

// ---------- language guess ----------

export interface FolderProbe {
  /** names directly inside `rel` ('' = the project folder); [] when unreadable */
  list: (rel: string) => string[]
  exists: (rel: string) => boolean
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.serena', 'library', 'temp', 'obj', 'bin', 'out', 'dist', 'build', 'logs', '.venv', 'venv'])

/** Languages for an empty language_servers, from the rules (in rule order). Looks in the folder and one level down. */
export function guessLanguages(probe: FolderProbe, rules: LangRule[]): { languages: string[]; reasons: string[] } {
  const top = probe.list('')
  const subdirs = top.filter((n) => !n.startsWith('.') && !SKIP_DIRS.has(n.toLowerCase()) && probe.exists(n + '/')).slice(0, 40)
  const bases = ['', ...subdirs]
  const names = new Map<string, string[]>()
  const namesOf = (b: string): string[] => {
    let v = names.get(b)
    if (!v) names.set(b, (v = b ? probe.list(b) : top))
    return v
  }
  const languages: string[] = []
  const reasons: string[] = []
  for (const r of rules) {
    if (languages.includes(r.language)) continue
    let hit = ''
    for (const b of bases) {
      for (const m of r.match) {
        let found = ''
        if (m.includes('/')) found = probe.exists(b ? `${b}/${m}` : m) ? m : ''
        else if (m.startsWith('*')) found = namesOf(b).find((n) => n.toLowerCase().endsWith(m.slice(1).toLowerCase())) ?? ''
        else found = namesOf(b).find((n) => n.toLowerCase() === m.toLowerCase()) ?? ''
        if (found) {
          hit = b ? `${b}/${found}` : found
          break
        }
      }
      if (hit) break
    }
    if (hit) {
      languages.push(r.language)
      reasons.push(r.reason.replace('{match}', hit))
    }
  }
  return { languages: languages.slice(0, 6), reasons: reasons.slice(0, 6) }
}

// ---------- serena project health-check output ----------

export function summarizeSerenaHealth(
  stdout: string,
  stderr: string,
  code: number | null,
  timedOut: boolean
): { ok: boolean; summary: string; lines: string[] } {
  const all = `${stdout}\n${stderr}`.replace(/\r/g, '').split('\n')
  const lines = all
    .map((l) => l.trim())
    .filter((l) => l && (/^(ERROR|WARNING|CRITICAL)\b/.test(l) || /Traceback|Exception|❌|✅|Health check (passed|failed|completed)|Log saved to/i.test(l)))
    .map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l))
  const short = lines.slice(-15)
  if (timedOut) return { ok: false, summary: '점검이 정해진 시간 안에 끝나지 않아 멈췄어요. 언어 서버를 처음 받는 중일 수 있어요. 잠시 뒤 다시 해 보세요.', lines: short }
  const passed = /Health check passed|✅/.test(stdout)
  const failed = /Health check failed|❌/.test(stdout) || lines.some((l) => /^(ERROR|CRITICAL)\b/.test(l))
  if (code === 0 && passed && !failed) return { ok: true, summary: '점검 통과: Serena 도구와 언어 서버가 모두 동작해요.', lines: short }
  if (code === 0 && !failed) return { ok: true, summary: '점검이 끝났어요. 아래 내용을 확인해 주세요.', lines: short.length ? short : all.filter(Boolean).slice(-5) }
  return {
    ok: false,
    summary: '문제가 있어요. 아래 줄을 확인해 주세요. (언어 서버 설치가 필요하거나 language_servers 가 비었을 수 있어요)',
    lines: short.length ? short : all.filter(Boolean).slice(-8)
  }
}

// ---------- MCP compare / copy ----------

export interface McpSource {
  transport: CcMcpTransport
  command?: string
  args?: string[]
  /** values stay in main: only non-secret ones are copied */
  env?: Record<string, string>
  url?: string
  /** names only */
  headerNames?: string[]
  /** Codex http: env var that holds a bearer token */
  bearerEnv?: string
  /** Antigravity: working folder of a stdio server (not copied, only noted) */
  cwd?: string
}

const sArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const sMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(obj(v))) if (typeof val === 'string') out[k] = val
  return out
}

/** One server object from ~/.claude.json / .mcp.json ({ type?, command, args, env } | { type, url, headers }). */
export function claudeSource(v: unknown): McpSource | null {
  const o = obj(v)
  const type = typeof o.type === 'string' ? o.type.toLowerCase() : ''
  if (typeof o.url === 'string' && o.url) {
    const t: CcMcpTransport = type === 'sse' ? 'sse' : type === 'ws' ? 'ws' : 'http'
    return { transport: t, url: o.url, headerNames: Object.keys(obj(o.headers)) }
  }
  if (typeof o.command === 'string' && o.command) {
    return { transport: 'stdio', command: o.command, args: sArr(o.args), env: sMap(o.env) }
  }
  return null
}

/** `codex mcp list --json` -> name -> source (lower-case names) */
export function parseCodexSources(out: string): Map<string, McpSource> {
  const map = new Map<string, McpSource>()
  const start = out.indexOf('[')
  const end = out.lastIndexOf(']')
  if (start < 0 || end <= start) return map
  let arr: unknown
  try {
    arr = JSON.parse(out.slice(start, end + 1))
  } catch {
    return map
  }
  if (!Array.isArray(arr)) return map
  for (const it of arr) {
    const o = obj(it)
    const name = typeof o.name === 'string' ? o.name : ''
    if (!name) continue
    const tr = obj(o.transport)
    const type = String(tr.type ?? '').toLowerCase()
    if (typeof tr.url === 'string' && tr.url) {
      map.set(name.toLowerCase(), {
        transport: type === 'sse' ? 'sse' : 'http',
        url: tr.url,
        bearerEnv: typeof tr.bearer_token_env_var === 'string' ? tr.bearer_token_env_var : undefined,
        headerNames: [...Object.keys(obj(tr.http_headers)), ...Object.keys(obj(tr.env_http_headers))]
      })
    } else if (typeof tr.command === 'string' && tr.command) {
      map.set(name.toLowerCase(), { transport: 'stdio', command: tr.command, args: sArr(tr.args), env: sMap(tr.env) })
    }
  }
  return map
}

const SECRET_KEY_RE = /key|token|secret|password|passwd|pwd|auth|credential|bearer|cookie|session/i
const TOKEN_VALUE_RE = /^(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|xox[a-z]|pat|eyJ)[-_A-Za-z0-9]{16,}|^[A-Za-z0-9_\-+/=]{32,}$/

/** env name / value that looks like a secret: never copied */
export const isSecretEnv = (key: string, value: string): boolean => SECRET_KEY_RE.test(key) || TOKEN_VALUE_RE.test(value)

/** One Antigravity config entry as a copy source (null = nothing another program can take). */
export function agySource(e: AgyMcpEntry): McpSource | null {
  if (e.unsupported) return null
  if (e.transport === 'http' && e.url) return { transport: 'http', url: e.url, headerNames: [...e.headerNames], ...(e.cwd ? { cwd: e.cwd } : {}) }
  if (e.transport === 'stdio' && e.command) {
    return { transport: 'stdio', command: e.command, args: [...(e.args ?? [])], env: { ...(e.env ?? {}) }, ...(e.cwd ? { cwd: e.cwd } : {}) }
  }
  return null
}

/** Antigravity side for the compare table (agy has no health check: configured / disabled only). */
export function agySide(e: AgyMcpEntry): McpSyncSide {
  return {
    status: e.disabled ? 'disabled' : 'unknown',
    statusText: e.disabled ? '꺼짐' : e.unsupported ? '설정됨 (옛 형식)' : '설정됨',
    transport: e.transport,
    target: agyTarget(e)
  }
}

/**
 * Antigravity rows: names from `agy mcp list` (null = output not understood) and details from its config file
 * (null = unreadable). The file wins for details; a name only agy listed gets an "unknown" row (not copyable).
 */
export function agyEntries(listed: string[] | null, file: Map<string, AgyMcpEntry> | null): AgyMcpEntry[] {
  const out = new Map<string, AgyMcpEntry>()
  if (file) for (const [k, e] of file) out.set(k, e)
  for (const n of listed ?? []) {
    if (!out.has(n.toLowerCase())) {
      out.set(n.toLowerCase(), { name: n, transport: 'unknown', headerNames: [], disabled: false, unsupported: '설정 파일에서 내용을 찾지 못했어요.' })
    }
  }
  return [...out.values()]
}

const side = (s: CcMcpServer): McpSyncSide => ({ status: s.status, statusText: s.statusText, transport: s.transport, target: s.target })

/** Plugin / desktop-app servers Codex adds by itself (not the user's own). */
const looksBundled = (s: CcMcpServer): boolean => /\\WindowsApps\\|[\\/]\.codex[\\/]plugins[\\/]|^(?:"?)\.[\\/]/i.test(s.target)

export const SYNC_LABEL: Record<McpSyncEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
/** copy source order: the first side that has it (and that the target can take) */
const SOURCE_ORDER: McpSyncEngine[] = ['claude', 'codex', 'antigravity']

/** '' = the target can take this transport; otherwise the Korean reason. */
export function cannotTake(to: McpSyncEngine, t: CcMcpTransport): string {
  if (t === 'ws' || t === 'unknown') return '이 종류의 연결은 옮길 수 없어요.'
  if (t === 'sse' && to !== 'claude') return `${SYNC_LABEL[to]} 는 SSE 연결을 쓸 수 없어요.`
  return ''
}

export interface McpSyncSides {
  claude: CcMcpServer[] | null
  codex: CcMcpServer[] | null
  /** undefined = Antigravity is off (not compared at all); null = could not be read */
  antigravity?: AgyMcpEntry[] | null
}

/** The side a copy to `to` would read from (first in SOURCE_ORDER that has it and can be taken), or null. */
export function pickSource(row: McpSyncRow, to: McpSyncEngine, agyUsable: (name: string) => boolean = () => true): McpSyncEngine | null {
  for (const from of SOURCE_ORDER) {
    if (from === to) continue
    const s = row[from]
    if (!s) continue
    if (from === 'antigravity' && !agyUsable(row.name)) continue
    if (!cannotTake(to, s.transport)) return from
  }
  return null
}

export function compareMcp(sides: McpSyncSides, cfg: HealthConfig['mcpSync']): McpSyncRow[] {
  const app = new Set(cfg.appManaged.map((n) => n.toLowerCase()))
  const skip = new Set(cfg.skip.map((n) => n.toLowerCase()))
  const agyOn = sides.antigravity !== undefined
  const engines: McpSyncEngine[] = agyOn ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex']
  const anyError = sides.claude === null || sides.codex === null || (agyOn && sides.antigravity === null)
  const keys = new Map<string, { claude?: CcMcpServer; codex?: CcMcpServer; antigravity?: AgyMcpEntry }>()
  for (const s of sides.claude ?? []) keys.set(s.name.toLowerCase(), { ...keys.get(s.name.toLowerCase()), claude: s })
  for (const s of sides.codex ?? []) keys.set(s.name.toLowerCase(), { ...keys.get(s.name.toLowerCase()), codex: s })
  for (const e of sides.antigravity ?? []) keys.set(e.name.toLowerCase(), { ...keys.get(e.name.toLowerCase()), antigravity: e })
  const agyUsable = (name: string): boolean => {
    const e = keys.get(name.toLowerCase())?.antigravity
    return !!e && !!agySource(e)
  }
  const rows: McpSyncRow[] = []
  for (const [key, v] of keys) {
    const name = v.claude?.name ?? v.codex?.name ?? v.antigravity?.name ?? key
    const row: McpSyncRow = { name, kind: 'both', copyTo: [] }
    if (v.claude) row.claude = side(v.claude)
    if (v.codex) row.codex = side(v.codex)
    if (v.antigravity) row.antigravity = agySide(v.antigravity)
    const missing = engines.filter((e) => !row[e])
    const onlyBundled = !!v.codex && !v.claude && !v.antigravity && looksBundled(v.codex)
    if (app.has(key)) {
      row.kind = 'app'
      row.note = '앱이 관리해요. [서로 도우미로 쓰기]에서 켜고 꺼요.'
    } else if (v.claude?.builtin || skip.has(key) || onlyBundled) {
      row.kind = 'builtin'
      row.note = '그 프로그램에 원래 들어 있는 연결이라 옮기지 않아요.'
    } else if (missing.length) {
      row.kind = 'partial'
      if (!MCP_NAME_RE.test(name)) row.note = '이름에 쓸 수 없는 글자가 있어 옮길 수 없어요.'
      else {
        const cannot: Partial<Record<McpSyncEngine, string>> = {}
        for (const to of missing) {
          if (pickSource(row, to, agyUsable)) row.copyTo.push(to)
          else {
            const only = v.antigravity && !v.claude && !v.codex ? v.antigravity.unsupported : ''
            const first = SOURCE_ORDER.map((f) => row[f]).find(Boolean)
            cannot[to] = only || (first ? cannotTake(to, first.transport) : '') || '이 종류의 연결은 옮길 수 없어요.'
          }
        }
        if (Object.keys(cannot).length) row.cannot = cannot
      }
    }
    if (v.antigravity && row.kind !== 'app') row.agyRemovable = true
    // a side that could not be read: nothing is "missing" there for sure
    if (anyError) row.copyTo = []
    rows.push(row)
  }
  const order: Record<McpSyncRow['kind'], number> = { partial: 0, both: 1, app: 2, builtin: 3 }
  return rows.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name))
}

export interface SyncPlan {
  to: McpSyncEngine
  /** Claude / Codex: the add request for ./mcp.ts */
  spec?: CcMcpAddSpec
  /** Antigravity: the `agy mcp add` request */
  agy?: AgyAddSpec
  secretsLeft: string[]
  notes: string[]
  preset: string
}

/** The add request for the other program. Secrets are never copied: their names come back in secretsLeft. */
export function buildSyncSpec(to: McpSyncEngine, name: string, src: McpSource, preset: CcMcpPreset | null, from: McpSyncEngine | null = null): SyncPlan {
  if (!MCP_NAME_RE.test(name)) throw new Error('이름에 쓸 수 없는 글자가 있어 옮길 수 없어요.')
  const notes: string[] = []
  const secretsLeft: string[] = []
  const env: string[] = []
  for (const [k, v] of Object.entries(src.env ?? {})) {
    if (isSecretEnv(k, v)) secretsLeft.push(k)
    else env.push(`${k}=${v}`)
  }
  const make = (p: { transport: CcMcpTransport; command?: string; args?: string[]; url?: string }, presetLabel: string): SyncPlan => {
    const why = cannotTake(to, p.transport)
    if (why) throw new Error(why)
    if (to === 'antigravity') {
      const agy: AgyAddSpec =
        p.transport === 'stdio'
          ? { name, transport: 'stdio', command: p.command, args: [...(p.args ?? [])], env }
          : { name, transport: 'http', url: p.url }
      return { to, agy, secretsLeft, notes, preset: presetLabel }
    }
    const scope = to === 'claude' ? ({ scope: 'user' } as const) : {}
    const spec: CcMcpAddSpec =
      p.transport === 'stdio'
        ? { engine: to, name, transport: 'stdio', command: p.command, args: [...(p.args ?? [])], env, ...scope }
        : { engine: to, name, transport: p.transport, url: p.url, ...scope }
    return { to, spec, secretsLeft, notes, preset: presetLabel }
  }
  if (preset) {
    notes.push(`그대로 옮기지 않고 '자주 쓰는 연결'의 ${preset.label} 설정을 써요.`)
    return preset.transport === 'stdio'
      ? make({ transport: 'stdio', command: preset.target, args: preset.args }, preset.label)
      : make({ transport: preset.transport, url: preset.target }, preset.label)
  }
  if (from === 'antigravity') notes.push('Antigravity 설정 파일(mcp_config.json)에서 읽은 내용이에요.')
  if (src.cwd) notes.push('원래 설정의 실행 폴더(cwd)는 옮기지 않았어요. 필요하면 받는 쪽 설정에서 직접 넣어 주세요.')
  if (src.transport === 'stdio') {
    if (!src.command) throw new Error('실행할 프로그램을 찾지 못해 옮길 수 없어요.')
    if (/^\.{1,2}[\\/]/.test(src.command)) notes.push('프로그램 경로가 상대 경로라 다른 쪽에서는 못 찾을 수 있어요.')
    if ((src.args ?? []).some((a) => /^--context(=|$)/.test(a))) {
      notes.push('인수에 --context 가 있어요. 받는 프로그램에 맞는 값인지 확인해 주세요. (예: Serena)')
    }
    return make({ transport: 'stdio', command: src.command, args: src.args }, '')
  }
  if (src.transport === 'http' || src.transport === 'sse') {
    if (!src.url) throw new Error('주소를 찾지 못해 옮길 수 없어요.')
    const plan = make({ transport: src.transport, url: src.url }, '')
    for (const h of src.headerNames ?? []) secretsLeft.push(h)
    if (src.headerNames?.length) {
      notes.push(
        to === 'codex'
          ? '헤더(토큰)는 옮기지 않았어요. 토큰이 필요하면 [연결 추가]에서 토큰이 든 환경 변수 이름을 넣거나, 추가한 뒤 [로그인]을 눌러 주세요.'
          : to === 'antigravity'
            ? '헤더(토큰)는 옮기지 않았어요. 필요하면 터미널에서 agy mcp add -H "이름: 값" 으로 다시 넣어 주세요.'
            : '헤더(토큰)는 옮기지 않았어요. 필요하면 [연결 추가]에서 헤더를 직접 넣거나, 추가한 뒤 [로그인]을 눌러 주세요.'
      )
    }
    if (src.bearerEnv) {
      secretsLeft.push(src.bearerEnv)
      notes.push(`Codex 에서는 환경 변수 ${src.bearerEnv} 의 토큰을 썼어요. 받는 쪽에서는 추가한 뒤 로그인하거나 헤더를 직접 넣어 주세요.`)
    }
    return plan
  }
  throw new Error('이 종류의 연결은 옮길 수 없어요.')
}

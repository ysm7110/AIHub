// [cc/mcp] MCP 연결 관리: a thin wrapper around the official `claude mcp ...` / `codex mcp ...` commands.
// The app stores nothing itself: servers stay in each CLI's own files (shared with the terminal).
//  - every call: spawn with an ARGUMENT ARRAY, shell: false, a hard timeout, CLAUDECODE removed from env
//  - only user actions from the MCP screen reach these handlers (never model output, never automatic)
//  - secrets (env / header values) go to the CLI as arguments only: not logged, not stored, masked in results
//  - Antigravity: only for MCP 양쪽 맞추기 (./mcpSync.ts) and only while it is on in Settings (agyAllowed, checked
//    again right before every spawn): `agy mcp list | add | remove` through the app's own agy lookup (agySpawn).
//    Its config ~/.gemini/config/mcp_config.json is read only; no other file under ~/.gemini is ever read.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import {
  CcChannels,
  type CcMcpAddSpec,
  type CcMcpEngine,
  type CcMcpEvent,
  type CcMcpList,
  type CcMcpOp,
  type CcMcpPreset,
  type CcMcpPreview,
  type CcMcpResult,
  type CcMcpScope,
  type CcMcpServer
} from '../../shared/ipc'
import { AGY_OFF_MSG } from '../../shared/ipc'
import presetDefaults from '../../../config/mcp-presets.default.json'
import { agyAllowed, agySpawn } from '../antigravity/exe'
import { isOnPath } from './onPath'
import { agyEntries } from './healthCore'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { codexExePath } from '../codex/exe'
import { exePath } from './exe'
import * as rooms from './rooms'
import { toolStartBlock } from './toolGate'
import {
  AGY_LIST_ARGS,
  MCP_NAME_RE,
  buildAgyAdd,
  buildAgyRemove,
  parseAgyConfig,
  parseAgyList,
  type AgyAddSpec,
  type AgyMcpEntry,
  MCP_SCOPES,
  buildAdd,
  buildGet,
  buildList,
  buildLogin,
  buildLogout,
  buildRemove,
  checkExistingName,
  checkMcpEngine,
  checkMcpUrl,
  formatGet,
  maskText,
  maskValues,
  parseClaudeList,
  parseCodexList,
  stripAnsi
} from './mcpCore'

const TIMEOUT = { list: 40_000, get: 40_000, change: 20_000, login: 120_000 }
const CACHE_MS = 30_000
const MAX_OUT = 256 * 1024

type JobEngine = CcMcpEngine | 'antigravity'
const CLI_NAME: Record<JobEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

// ---------- running the CLI ----------

interface RunResult {
  ok: boolean
  stdout: string
  stderr: string
  timedOut: boolean
  cancelled: boolean
}

function killTree(cp: ChildProcess): void {
  if (cp.exitCode !== null || cp.signalCode !== null || !cp.pid) return
  if (process.platform === 'win32') {
    // a login may have started helpers (browser opener, callback server)
    execFile('taskkill.exe', ['/pid', String(cp.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (err) => {
      if (err) cp.kill()
    })
  } else cp.kill('SIGTERM')
}

function cliEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CLAUDECODE // never look like a nested Claude Code session
  env.NO_COLOR = '1'
  return env
}

/** Run `<exe> <args...>` (no shell). Never rejects; settles at the latest 2 s after the timeout / a cancel. */
function runCli(
  exe: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number; onLine?: (line: string) => void; onChild?: (cancel: () => void) => void }
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    let timedOut = false
    let cancelled = false
    let late: NodeJS.Timeout | undefined
    const finish = (ok: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(late)
      resolve({ ok: ok && !timedOut && !cancelled, stdout, stderr, timedOut, cancelled })
    }
    let child: ChildProcess
    try {
      child = spawn(exe, args, {
        cwd: opts.cwd,
        env: cliEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch {
      resolve({ ok: false, stdout: '', stderr: '', timedOut: false, cancelled: false })
      return
    }
    const stop = (): void => {
      killTree(child)
      late = setTimeout(() => finish(false), 2000) // a grandchild may keep the pipes open
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, opts.timeoutMs)
    opts.onChild?.(() => {
      if (done) return
      cancelled = true
      stop()
    })
    const pipe = (stream: NodeJS.ReadableStream | null, add: (s: string) => void): void => {
      if (!stream) return
      let rest = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        add(chunk)
        if (!opts.onLine) return
        const parts = (rest + chunk).split(/\r?\n|\r/)
        rest = parts.pop() ?? ''
        for (const p of parts) if (p.trim()) opts.onLine(stripAnsi(p))
      })
      stream.on('end', () => {
        if (opts.onLine && rest.trim()) opts.onLine(stripAnsi(rest))
      })
    }
    pipe(child.stdout, (s) => {
      if (stdout.length < MAX_OUT) stdout += s
    })
    pipe(child.stderr, (s) => {
      if (stderr.length < MAX_OUT) stderr += s
    })
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
  })
}

async function exeOf(engine: CcMcpEngine): Promise<string> {
  const p = engine === 'codex' ? await codexExePath() : await exePath()
  if (!p) throw new Error(`${CLI_NAME[engine]} 를 찾지 못했어요. 먼저 설치하거나 경로를 설정해 주세요.`)
  return p
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The room's work folder when it still exists (any engine's room: it is only used as a project folder). */
function roomCwd(roomId: unknown): string | null {
  if (roomId === undefined || roomId === null || roomId === '') return null
  const room = rooms.getRoom(rooms.checkId(roomId))
  return room && isDir(room.cwd) ? room.cwd : null
}

/** Claude: project folder when there is one (its .mcp.json / local servers apply there); otherwise home.
 *  Codex: always home (one global list in ~/.codex/config.toml). */
const cwdFor = (engine: CcMcpEngine, project: string | null): string =>
  engine === 'claude' && project ? project : homedir()

// ---------- Claude scope hints (which file a server is in) ----------

const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** Only the NAMES of configured servers are read (to show the scope and to remove from the right one); values
 *  in these files (tokens, env) are never copied anywhere. Unreadable file = no hint. */
function claudeScopes(project: string | null): Map<string, CcMcpScope> {
  const out = new Map<string, CcMcpScope>()
  const names = (v: unknown): string[] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [])
  const readJson = (p: string): Record<string, unknown> | null => {
    try {
      if (!existsSync(p) || statSync(p).size > 32 * 1024 * 1024) return null
      const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
      return j && typeof j === 'object' ? (j as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  const dir = process.env.CLAUDE_CONFIG_DIR
  const main = readJson(dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json'))
  // lowest priority first: user < project < local (the CLI uses the most specific one)
  for (const n of names(main?.mcpServers)) out.set(n, 'user')
  if (project) {
    for (const n of names(readJson(join(project, '.mcp.json'))?.mcpServers)) out.set(n, 'project')
    const projects = main?.projects
    if (projects && typeof projects === 'object') {
      const want = normPath(project)
      for (const [k, v] of Object.entries(projects as Record<string, unknown>)) {
        if (normPath(k) !== want) continue
        for (const n of names((v as Record<string, unknown> | null)?.mcpServers)) out.set(n, 'local')
      }
    }
  }
  return out
}

// ---------- list (cached 30 s per engine + folder) ----------

const cache = new Map<string, CcMcpList>()
const pending = new Map<string, Promise<CcMcpList>>()
/** every name a CLI listed in this session: get / login / logout / remove accept only these (or plain names) */
const known: Record<CcMcpEngine, Set<string>> = { claude: new Set(), codex: new Set() }
const builtins = new Set<string>()

const cacheKey = (engine: CcMcpEngine, cwd: string): string => `${engine}|${normPath(cwd)}`

function forget(engine: CcMcpEngine): void {
  for (const k of [...cache.keys()]) if (k.startsWith(`${engine}|`)) cache.delete(k)
}

const short = (s: string, max = 300): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

async function fetchList(engine: CcMcpEngine, cwd: string, project: string | null): Promise<CcMcpList> {
  const base = { engine, fetchedAt: Date.now(), cwd, projectCwd: project }
  let exe: string
  try {
    exe = await exeOf(engine)
  } catch (e) {
    return { ...base, servers: [], error: (e as Error).message }
  }
  const r = await runCli(exe, buildList(engine), { cwd, timeoutMs: TIMEOUT.list })
  if (r.timedOut) return { ...base, servers: [], error: '목록 확인이 40초 안에 끝나지 않았어요. 잠시 뒤 다시 해 주세요.' }
  let servers: CcMcpServer[] = []
  try {
    servers = engine === 'codex' ? parseCodexList(r.stdout) : parseClaudeList(r.stdout || r.stderr)
  } catch (e) {
    return { ...base, servers: [], error: (e as Error).message }
  }
  if (!r.ok && !servers.length) {
    const why = short(maskText(stripAnsi(r.stderr || r.stdout)))
    return { ...base, servers: [], error: why ? `목록을 읽지 못했어요: ${why}` : '목록을 읽지 못했어요.' }
  }
  if (engine === 'claude') {
    const scopes = claudeScopes(project)
    for (const s of servers) {
      const scope = scopes.get(s.name)
      if (scope) {
        s.scope = scope
        s.builtin = undefined // it is in the user's own config after all
      }
    }
  }
  for (const s of servers) {
    known[engine].add(s.name)
    if (s.builtin) builtins.add(`${engine}|${s.name}`)
    else builtins.delete(`${engine}|${s.name}`)
  }
  return { ...base, servers }
}

export function list(engine: CcMcpEngine, roomId?: unknown, refresh = false): Promise<CcMcpList> {
  const project = roomCwd(roomId)
  const cwd = cwdFor(engine, project)
  const key = cacheKey(engine, cwd)
  const hit = cache.get(key)
  if (!refresh && hit && Date.now() - hit.fetchedAt < CACHE_MS) return Promise.resolve({ ...hit, projectCwd: project })
  const running = pending.get(key)
  if (running) return running
  const p = fetchList(engine, cwd, project)
    .then((res) => {
      if (!res.error) cache.set(key, res)
      return res
    })
    .finally(() => {
      if (pending.get(key) === p) pending.delete(key)
    })
  pending.set(key, p)
  return p
}

const existing = (engine: CcMcpEngine, name: unknown): string => checkExistingName(name, (n) => known[engine].has(n))

export async function get(engine: CcMcpEngine, name: unknown, roomId?: unknown): Promise<CcMcpResult> {
  const n = existing(engine, name)
  const exe = await exeOf(engine)
  const r = await runCli(exe, buildGet(engine, n), { cwd: cwdFor(engine, roomCwd(roomId)), timeoutMs: TIMEOUT.get })
  const output = formatGet(engine, r.stdout || r.stderr)
  if (r.timedOut) return { ok: false, output, timedOut: true, error: '확인이 40초 안에 끝나지 않았어요.' }
  if (!r.ok) return { ok: false, output, error: short(maskText(stripAnsi(r.stderr || r.stdout))) || '정보를 읽지 못했어요.' }
  return { ok: true, output }
}

// ---------- add / remove / login / logout: one at a time per engine, output streamed, cancellable ----------

const jobs = new Map<JobEngine, () => void>()

function emit(ev: CcMcpEvent): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:mcpEvent', ev)
}

/** What to spawn for an engine. Antigravity: only the app's own agy lookup, only while it is on. */
async function spawnOf(engine: JobEngine): Promise<{ command: string; prefix: string[] }> {
  if (engine !== 'antigravity') return { command: await exeOf(engine), prefix: [] }
  if (!agyAllowed()) throw new Error(AGY_OFF_MSG)
  const updBlock = toolStartBlock('antigravity') // ./toolUpdate.ts is replacing agy
  if (updBlock) throw new Error(updBlock)
  const sp = await agySpawn()
  if (!sp) throw new Error('Antigravity(agy)를 찾지 못했어요. 설정에서 경로를 확인해 주세요.')
  return sp
}

async function job(
  engine: JobEngine,
  op: CcMcpOp,
  name: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  /** secrets typed for this command: hidden wherever the CLI prints them back */
  secrets: string[] = [],
  /** no progress lines to the MCP screen (the app's own registration for Antigravity room helpers) */
  quiet = false
): Promise<CcMcpResult> {
  if (jobs.has(engine)) throw new Error('다른 작업이 끝난 뒤에 다시 해 주세요.')
  // reserve before the first await so two quick clicks never run two commands
  let cancelRun: (() => void) | null = null
  let cancelled = false
  jobs.set(engine, () => {
    cancelled = true
    cancelRun?.()
  })
  // login prints the sign-in address: its query must stay intact, so only typed secrets are masked there
  const clean = (s: string): string => (op === 'login' ? maskValues(s, secrets) : maskText(maskValues(s, secrets)))
  try {
    const sp = await spawnOf(engine)
    if (cancelled) return { ok: false, output: '', cancelled: true }
    // last check right before the spawn: Antigravity may have been switched off meanwhile
    if (engine === 'antigravity' && !agyAllowed()) throw new Error(AGY_OFF_MSG)
    const r = await runCli(sp.command, [...sp.prefix, ...args], {
      cwd,
      timeoutMs,
      onLine: (line) => {
        if (!quiet) emit({ engine, op, name, text: clean(line).slice(0, 2000) })
      },
      onChild: (c) => {
        cancelRun = c
      }
    })
    if (engine === 'antigravity') agyCache = null
    else forget(engine) // the next list asks the CLI again
    const output = clean(stripAnsi([r.stdout, r.stderr].filter((s) => s.trim()).join('\n')).trim()).slice(0, 8000)
    if (r.cancelled) return { ok: false, output, cancelled: true }
    if (r.timedOut) {
      return { ok: false, output, timedOut: true, error: `${Math.round(timeoutMs / 1000)}초 안에 끝나지 않아 멈췄어요.` }
    }
    if (!r.ok) return { ok: false, output, error: short(output) || `${CLI_NAME[engine]} 가 오류로 끝났어요.` }
    return { ok: true, output }
  } finally {
    jobs.delete(engine)
  }
}

/** Folder for an add: scope project / local must land in the room's work folder. */
function addCwd(engine: CcMcpEngine, scope: CcMcpScope | undefined, roomId: unknown): string {
  if (engine !== 'claude' || !scope || scope === 'user') return homedir()
  const project = roomCwd(roomId)
  if (!project) throw new Error('이 범위는 방(작업 폴더)을 연 상태에서만 쓸 수 있어요. 방을 고른 뒤 다시 해 주세요.')
  return project
}

const SAVED_TO: Record<CcMcpScope, string> = {
  user: 'Claude Code 설정 파일(내 사용자 폴더의 .claude.json)',
  local: 'Claude Code 설정 파일(내 사용자 폴더의 .claude.json, 이 폴더 전용 칸)',
  project: '작업 폴더의 .mcp.json 파일 (이 폴더를 함께 쓰는 사람에게도 보여요)'
}

export function preview(spec: CcMcpAddSpec): CcMcpPreview {
  const c = buildAdd(spec)
  const engine = checkMcpEngine(spec?.engine)
  const out: CcMcpPreview = {
    command: c.display,
    cwd: addCwd(engine, c.scope, spec?.roomId),
    stdio: c.stdio,
    savedTo: engine === 'codex' ? 'Codex 설정 파일(내 사용자 폴더의 .codex\\config.toml)' : SAVED_TO[c.scope ?? 'user']
  }
  // the form's program name (not the JSON way): warn before adding when it is not installed here
  const cmd = c.stdio && typeof spec?.command === 'string' ? spec.command.trim() : ''
  if (cmd && !isOnPath(cmd, process.env, isFile)) {
    const hint = listPresets().find((p) => p.transport === 'stdio' && p.target === cmd && p.install)?.install ?? ''
    out.missing = { command: cmd.slice(0, 200), hint }
  }
  return out
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export async function add(spec: CcMcpAddSpec): Promise<CcMcpResult> {
  const c = buildAdd(spec) // validates everything again
  const engine = checkMcpEngine(spec.engine)
  const cwd = addCwd(engine, c.scope, spec.roomId)
  // Codex starts the OAuth sign-in right after adding an HTTP server: give it the login time
  const timeoutMs = engine === 'codex' && !c.stdio ? TIMEOUT.login : TIMEOUT.change
  const r = await job(engine, 'add', spec.name, c.args, cwd, timeoutMs, c.secrets)
  if (r.ok) known[engine].add(spec.name)
  return r
}

export async function remove(engine: CcMcpEngine, name: unknown, scope: unknown, roomId?: unknown): Promise<CcMcpResult> {
  const n = existing(engine, name)
  if (builtins.has(`${engine}|${n}`)) {
    throw new Error('이 연결은 여기서 지울 수 없어요. (claude.ai 연결은 claude.ai 설정에서, 플러그인 연결은 플러그인에서 관리해요)')
  }
  const sc = engine === 'claude' && MCP_SCOPES.includes(scope as CcMcpScope) ? (scope as CcMcpScope) : undefined
  // project / local servers are only visible from their folder
  const cwd = cwdFor(engine, roomCwd(roomId))
  return job(engine, 'remove', n, buildRemove(engine, n, sc), cwd, TIMEOUT.change)
}

export async function login(engine: CcMcpEngine, name: unknown, roomId?: unknown): Promise<CcMcpResult> {
  const n = existing(engine, name)
  return job(engine, 'login', n, buildLogin(n), cwdFor(engine, roomCwd(roomId)), TIMEOUT.login)
}

export async function logout(engine: CcMcpEngine, name: unknown, roomId?: unknown): Promise<CcMcpResult> {
  const n = existing(engine, name)
  return job(engine, 'logout', n, buildLogout(n), cwdFor(engine, roomCwd(roomId)), TIMEOUT.change)
}

export function cancel(engine: JobEngine): void {
  jobs.get(engine)?.()
}

/** App quit: stop a running login / add. */
export function disposeMcp(): void {
  for (const c of [...jobs.values()]) c()
}

// ---------- Antigravity (MCP 양쪽 맞추기 only) ----------

const AGY_TIMEOUT = { list: 40_000, change: 40_000 }
let agyCache: { at: number; res: AgyMcpList } | null = null
/** names agy listed / its config had in this session: remove accepts only these */
const agyKnown = new Set<string>()

export interface AgyMcpList {
  entries: AgyMcpEntry[]
  error?: string
}

/** ~/.gemini/config/mcp_config.json (read only). No file = no servers; null = unreadable / not JSON. */
function readAgyConfig(): Map<string, AgyMcpEntry> | null {
  const file = join(homedir(), '.gemini', 'config', 'mcp_config.json')
  try {
    if (!existsSync(file)) return new Map()
    if (statSync(file).size > 4 * 1024 * 1024) return null
    return parseAgyConfig(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Antigravity's own MCP list: `agy mcp list` (names) + its config file (details). Nothing runs while it is off. */
export async function agyMcpList(refresh = false): Promise<AgyMcpList> {
  if (!agyAllowed()) return { entries: [], error: AGY_OFF_MSG }
  if (!refresh && agyCache && Date.now() - agyCache.at < CACHE_MS) return agyCache.res
  let sp: { command: string; prefix: string[] }
  try {
    sp = await spawnOf('antigravity')
  } catch (e) {
    return { entries: [], error: (e as Error).message }
  }
  if (!agyAllowed()) return { entries: [], error: AGY_OFF_MSG }
  const r = await runCli(sp.command, [...sp.prefix, ...AGY_LIST_ARGS], { cwd: homedir(), timeoutMs: AGY_TIMEOUT.list })
  const listed = r.timedOut ? null : parseAgyList(r.stdout || r.stderr)
  const file = readAgyConfig()
  if (listed === null && file === null) {
    const why = r.timedOut ? '40초 안에 끝나지 않았어요.' : short(maskText(stripAnsi(r.stderr || r.stdout)))
    return { entries: [], error: why ? `목록을 읽지 못했어요: ${why}` : '목록을 읽지 못했어요.' }
  }
  const res: AgyMcpList = { entries: agyEntries(listed, file) }
  for (const e of res.entries) agyKnown.add(e.name)
  agyCache = { at: Date.now(), res }
  return res
}

export function agyMcpPreview(spec: AgyAddSpec): CcMcpPreview {
  const c = buildAgyAdd(spec)
  const out: CcMcpPreview = {
    command: c.display,
    cwd: homedir(),
    stdio: c.stdio,
    savedTo: 'Antigravity 설정 파일(내 사용자 폴더의 .gemini\\config\\mcp_config.json)'
  }
  const cmd = c.stdio && typeof spec?.command === 'string' ? spec.command.trim() : ''
  if (cmd && !isOnPath(cmd, process.env, isFile)) {
    const hint = listPresets().find((p) => p.transport === 'stdio' && p.target === cmd && p.install)?.install ?? ''
    out.missing = { command: cmd.slice(0, 200), hint }
  }
  return out
}

/** `agy mcp add ...` (after the user confirmed). Validated again here. */
export async function agyMcpAdd(spec: AgyAddSpec): Promise<CcMcpResult> {
  const c = buildAgyAdd(spec)
  const r = await job('antigravity', 'add', spec.name, c.args, homedir(), AGY_TIMEOUT.change, c.secrets)
  if (r.ok) agyKnown.add(spec.name)
  return r
}

/**
 * 방 도우미 (../antigravity/roomServer.ts): `agy mcp add` of the app's own aihub-room entry, decided by main only
 * (never from the renderer). Same checks (buildAgyAdd), same one-at-a-time lock as the MCP screen (busy = refused, the
 * run goes on without helpers), no progress lines to that screen.
 */
export async function agyRoomServerAdd(spec: AgyAddSpec): Promise<CcMcpResult> {
  const c = buildAgyAdd(spec)
  const r = await job('antigravity', 'add', spec.name, c.args, homedir(), AGY_TIMEOUT.change, c.secrets, true)
  if (r.ok) agyKnown.add(spec.name)
  return r
}

/** `agy mcp remove <name>` (after the user confirmed). Only a name Antigravity itself showed. */
export async function agyMcpRemove(name: unknown): Promise<CcMcpResult> {
  const args = buildAgyRemove(name, (n) => agyKnown.has(n))
  return job('antigravity', 'remove', args[2], args, homedir(), AGY_TIMEOUT.change)
}

// ---------- "자주 쓰는 연결" (prefill only) ----------

type Raw = Record<string, unknown>
const PRESET_ID_RE = /^[A-Za-z0-9_-]{1,40}$/

function readUserPresets(): Raw[] {
  const p = join(app.getPath('userData'), 'mcp-presets.user.json')
  if (!existsSync(p)) return []
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { presets?: unknown }
    return Array.isArray(j.presets) ? (j.presets.filter((x) => x && typeof x === 'object') as Raw[]) : []
  } catch {
    return [] // broken JSON: defaults only (the user fixes the file)
  }
}

function cleanPreset(o: Raw): CcMcpPreset | null {
  const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const id = str(o.id, 60)
  const name = str(o.name, 80)
  const transport = o.transport
  if (!PRESET_ID_RE.test(id) || !MCP_NAME_RE.test(name)) return null
  if (transport !== 'http' && transport !== 'sse' && transport !== 'stdio') return null
  let target = str(o.target, 2048)
  let docs = str(o.docs, 2048)
  try {
    if (transport === 'stdio') {
      if (!target || target.startsWith('-') || /[\r\n\u0000]/.test(target)) return null
    } else target = checkMcpUrl(target)
  } catch {
    return null
  }
  try {
    docs = docs ? checkMcpUrl(docs) : ''
  } catch {
    docs = ''
  }
  const args =
    transport === 'stdio' && Array.isArray(o.args)
      ? o.args.filter((a): a is string => typeof a === 'string' && a.length <= 2048 && !/[\r\n\u0000]/.test(a)).slice(0, 64)
      : []
  const install = transport === 'stdio' ? str(o.install, 400) : ''
  return {
    id,
    name,
    label: str(o.label, 60) || name,
    description: str(o.description, 200),
    transport,
    target,
    args,
    docs,
    ...(install ? { install } : {})
  }
}

export function listPresets(): CcMcpPreset[] {
  const byId = new Map<string, CcMcpPreset>()
  for (const o of (presetDefaults as { presets: Raw[] }).presets) {
    const p = cleanPreset(o)
    if (p) byId.set(p.id, p)
  }
  for (const o of readUserPresets()) {
    const id = typeof o.id === 'string' ? o.id.trim() : ''
    if (o.hidden === true) byId.delete(id)
    else {
      const p = cleanPreset(o)
      if (p) byId.set(p.id, p)
    }
  }
  return [...byId.values()].slice(0, 30)
}

// ---------- IPC ----------

/** A failed action comes back as { ok: false, error } so the dialog can show it in place. */
const safe = async (run: () => Promise<CcMcpResult>): Promise<CcMcpResult> => {
  try {
    return await run()
  } catch (e) {
    return { ok: false, output: '', error: String((e as Error)?.message ?? e).slice(0, 400) }
  }
}

export function registerMcpIpc(): void {
  handle(CcChannels.mcpList, (req) => list(checkMcpEngine(req?.engine), req?.roomId, req?.refresh === true))
  handle(CcChannels.mcpGet, (req) => safe(() => get(checkMcpEngine(req?.engine), req?.name, req?.roomId)))
  handle(CcChannels.mcpPreview, (req) => preview(req))
  handle(CcChannels.mcpAdd, (req) => safe(() => add(req)))
  handle(CcChannels.mcpRemove, (req) => safe(() => remove(checkMcpEngine(req?.engine), req?.name, req?.scope, req?.roomId)))
  handle(CcChannels.mcpLogin, (req) => safe(() => login(checkMcpEngine(req?.engine), req?.name, req?.roomId)))
  handle(CcChannels.mcpLogout, (req) => safe(() => logout(checkMcpEngine(req?.engine), req?.name, req?.roomId)))
  handle(CcChannels.mcpCancel, (req) => cancel(req?.engine === 'antigravity' ? 'antigravity' : checkMcpEngine(req?.engine)))
  handle(CcChannels.mcpPresets, () => listPresets())
}

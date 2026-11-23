// [cc/health] 도구 건강검진판 (IPC cc:health*). Shows what is installed and whether it really works:
// Claude / Codex / Node / uv / Serena / Unity CLI / Antigravity, both MCP lists, and Serena projects whose
// .serena/project.yml has an empty language_servers (Serena then looks "connected" but finds nothing).
//  - the renderer sends only a project index: paths come from ~/.serena/serena_config.yml, programs from PATH
//  - every program runs as a fixed exe + argument array (no shell), windowsHide, with a hard timeout; stdout parsed
//  - nothing runs by itself: only when the panel is opened / [다시 점검] / [Serena 점검 실행] is pressed
//  - the only write: [고치기] changes the one language_servers line (temp file -> rename), after a confirm
// Pure parts: ./healthCore.ts. Settings: config/health.default.json + %APPDATA%\ai-hub\health.user.json
import { execFile, spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join, normalize } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/health.default.json'
import unityDefaults from '../../../config/unity.default.json'
import type {
  HealthSerena,
  HealthSerenaFixPreview,
  HealthSerenaProject,
  HealthSerenaRun,
  HealthTool,
  HealthToolId,
  HealthTools
} from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { latestEnv, mergeEnv } from '../terminal/env'
import { getAgyStatus } from '../antigravity/exe'
import { getCodexStatus } from '../codex/exe'
import { getStatus } from './exe'
import { safeStatus } from './proc'
import { expandVars, resolveUnityExe, type FsProbe } from './unityCore'
import {
  LANG_RE,
  analyzeProjectYml,
  findInDirs,
  fixProjectYml,
  guessLanguages,
  mergeHealthConfig,
  parseSerenaProjects,
  parseVersion,
  summarizeSerenaHealth,
  type HealthConfig
} from './healthCore'

// ---------- settings ----------

function readJson(p: string, maxBytes = 1024 * 1024): unknown {
  try {
    if (!existsSync(p) || statSync(p).size > maxBytes) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown
  } catch {
    return null // broken user file: defaults (the user fixes the file)
  }
}

export function healthConfig(): HealthConfig {
  return mergeHealthConfig(defaults, readJson(join(app.getPath('userData'), 'health.user.json')))
}

// ---------- files / env ----------

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
const fsProbe: FsProbe = { isFile, isDir }

/** process.env + the PATH / variables Windows has now (a program installed after the app started is found). */
async function freshEnv(): Promise<Record<string, string>> {
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) base[k] = v
  const env = mergeEnv(base, await latestEnv().catch(() => null))
  delete env.CLAUDECODE
  env.NO_COLOR = '1'
  return env
}

const pathOf = (env: Record<string, string | undefined>): string =>
  env[Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path'] ?? ''

function searchDirs(env: Record<string, string>): string[] {
  const dirs = [...pathOf(process.env).split(delimiter), ...pathOf(env).split(delimiter)]
    .map((d) => (d.includes('%') ? expandVars(d, env) ?? '' : d))
    .filter(Boolean)
  // usual install folders that may not be on PATH yet
  const extra = ['%USERPROFILE%\\.local\\bin', '%LOCALAPPDATA%\\Microsoft\\WinGet\\Links', '%ProgramFiles%\\nodejs', '%APPDATA%\\npm']
  for (const d of extra) {
    const v = expandVars(d, env)
    if (v) dirs.push(v)
  }
  return dirs
}

// ---------- running ----------

interface Proc {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  startError?: string
}

const OUT_MAX = 512 * 1024

function killTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined)
  } else {
    try {
      process.kill(pid)
    } catch {
      /* gone */
    }
  }
}

/** `<exe> <args...>`: absolute .exe only (no shell, no .cmd), hard timeout, settles 2 s after a kill at the latest. */
function run(exe: string, args: string[], o: { timeoutMs: number; env: Record<string, string>; cwd?: string }): Promise<Proc> {
  return new Promise((resolve) => {
    if (!isAbsolute(exe) || !/\.exe$/i.test(exe)) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, startError: 'not an exe' })
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    let late: NodeJS.Timeout | undefined
    const finish = (r: Proc): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(late)
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(exe, args, { cwd: o.cwd ?? homedir(), env: o.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, startError: (e as Error).message })
      return
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      if (stdout.length < OUT_MAX) stdout += d
    })
    child.stderr?.on('data', (d: string) => {
      stderr = (stderr + d).slice(-64 * 1024)
    })
    // set before the kill: the 'close' that the kill causes must still report a time-out
    let killed = false
    child.on('error', (e) => finish({ code: null, stdout, stderr, timedOut: killed, startError: e.message }))
    child.on('close', (code) => finish({ code: killed ? null : code, stdout, stderr, timedOut: killed }))
    const timer = setTimeout(() => {
      killed = true
      killTree(child.pid)
      late = setTimeout(() => finish({ code: null, stdout, stderr, timedOut: true }), 2000)
    }, o.timeoutMs)
  })
}

// ---------- programs ----------

async function versionOf(exe: string, env: Record<string, string>): Promise<string> {
  if (!/\.exe$/i.test(exe)) return ''
  const r = await run(exe, ['--version'], { timeoutMs: 15_000, env })
  return r.code === 0 ? parseVersion(r.stdout) : ''
}

async function plainTool(
  id: HealthToolId,
  name: string,
  dirs: string[],
  env: Record<string, string>,
  cfg: HealthConfig
): Promise<HealthTool> {
  const t = cfg.tools[id] ?? { label: id, hint: '' }
  const path = findInDirs(name, dirs, isFile)
  if (!path) return { id, label: t.label, found: false, path: null, version: '', hint: t.hint }
  const version = await versionOf(path, env)
  return {
    id,
    label: t.label,
    found: true,
    path,
    version,
    hint: t.hint,
    ...(version ? {} : { note: /\.exe$/i.test(path) ? '버전을 읽지 못했어요. 설치가 깨졌을 수 있어요.' : '버전은 확인하지 않았어요.' })
  }
}

function unityExeDirs(env: Record<string, string>): string[] {
  const user = readJson(join(app.getPath('userData'), 'unity.user.json')) as { exeDirs?: unknown } | null
  const list = Array.isArray(user?.exeDirs) ? user.exeDirs : (unityDefaults as { exeDirs: string[] }).exeDirs
  return list
    .filter((d): d is string => typeof d === 'string')
    .map((d) => expandVars(d, env))
    .filter((d): d is string => !!d)
}

async function unityTool(dirs: string[], env: Record<string, string>, cfg: HealthConfig): Promise<HealthTool> {
  const t = cfg.tools.unity ?? { label: 'Unity CLI', hint: '' }
  const path = resolveUnityExe([...dirs, ...unityExeDirs(env)], fsProbe)
  if (!path) return { id: 'unity', label: t.label, found: false, path: null, version: '', hint: t.hint }
  const version = await versionOf(path, env)
  return { id: 'unity', label: t.label, found: true, path, version, hint: t.hint, ...(version ? {} : { note: '버전은 확인하지 않았어요.' }) }
}

async function cliTool(id: 'claude' | 'codex' | 'antigravity', cfg: HealthConfig): Promise<HealthTool> {
  const t = cfg.tools[id] ?? { label: id, hint: '' }
  const get = id === 'claude' ? getStatus : id === 'codex' ? getCodexStatus : getAgyStatus
  const s = await safeStatus(id, get)
  if (s.disabled) return { id, label: t.label, found: false, disabled: true, path: null, version: '', hint: t.hint, note: '설정에서 꺼져 있어요.' }
  return {
    id,
    label: t.label,
    found: s.found,
    path: s.path,
    version: s.version ?? '',
    hint: t.hint,
    ...(s.error ? { note: s.error.slice(0, 200) } : {})
  }
}

export async function checkTools(): Promise<HealthTools> {
  const cfg = healthConfig()
  const env = await freshEnv()
  const dirs = searchDirs(env)
  const tools = await Promise.all([
    cliTool('claude', cfg),
    cliTool('codex', cfg),
    plainTool('node', 'node', dirs, env, cfg),
    plainTool('uv', 'uv', dirs, env, cfg),
    plainTool('serena', 'serena', dirs, env, cfg),
    unityTool(dirs, env, cfg),
    cliTool('antigravity', cfg)
  ])
  return { tools, checkedAt: Date.now() }
}

// ---------- Serena projects ----------

function serenaHome(): string {
  const h = process.env.SERENA_HOME
  return h && isAbsolute(h) ? h : join(homedir(), '.serena')
}
const serenaConfigFile = (): string => join(serenaHome(), 'serena_config.yml')
const projectYml = (root: string): string => join(root, '.serena', 'project.yml')

function readText(p: string, max = 2 * 1024 * 1024): string | null {
  try {
    if (statSync(p).size > max) return null
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/** Project folders listed in serena_config.yml (absolute, existing or not). */
function serenaProjects(): { found: boolean; paths: string[] } {
  const text = readText(serenaConfigFile())
  if (text === null) return { found: false, paths: [] }
  return {
    found: true,
    // eslint-disable-next-line no-control-regex
    paths: parseSerenaProjects(text).filter((p) => isAbsolute(p) && p.length < 1024 && !/[\u0000-\u001f]/.test(p)).map((p) => normalize(p))
  }
}

function folderProbe(root: string): { list: (rel: string) => string[]; exists: (rel: string) => boolean } {
  return {
    list: (rel) => {
      try {
        return readdirSync(rel ? join(root, rel) : root).slice(0, 2000)
      } catch {
        return []
      }
    },
    exists: (rel) => (rel.endsWith('/') ? isDir(join(root, rel)) : existsSync(join(root, rel)))
  }
}

function inspectProject(index: number, root: string, cfg: HealthConfig): HealthSerenaProject {
  const base = { index, path: root, name: basename(root) || root, languages: [] as string[], suggested: [] as string[], reasons: [] as string[] }
  if (!isDir(root)) return { ...base, state: 'noFolder' }
  const file = projectYml(root)
  if (!existsSync(file)) return { ...base, state: 'noFile' }
  const text = readText(file)
  if (text === null) return { ...base, state: 'unreadable' }
  const a = analyzeProjectYml(text)
  if (a.state === 'ok') return { ...base, state: 'ok', languages: a.languages.slice(0, 10) }
  const g = guessLanguages(folderProbe(root), cfg.serenaLanguages)
  return { ...base, state: a.state, suggested: g.languages, reasons: g.reasons }
}

export function checkSerena(): HealthSerena {
  const cfg = healthConfig()
  const { found, paths } = serenaProjects()
  return {
    configFile: serenaConfigFile(),
    found,
    projects: paths.map((p, i) => inspectProject(i, p, cfg)),
    checkedAt: Date.now()
  }
}

/** The renderer sends an index; the path is read again from Serena's own list. */
function projectAt(index: unknown): string {
  const { paths } = serenaProjects()
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= paths.length) {
    throw new Error('목록이 바뀌었어요. [다시 점검]을 누른 뒤 다시 해 주세요.')
  }
  const root = paths[index]
  if (!isDir(root)) throw new Error('프로젝트 폴더가 없어요.')
  return root
}

function planFix(index: unknown): { root: string; file: string; text: string; preview: HealthSerenaFixPreview; next: string } {
  const root = projectAt(index)
  const file = projectYml(root)
  const text = readText(file)
  if (text === null) throw new Error('.serena\\project.yml 을 읽지 못했어요.')
  const g = guessLanguages(folderProbe(root), healthConfig().serenaLanguages)
  if (!g.languages.length) {
    throw new Error('폴더 내용으로 언어를 짐작하지 못했어요. project.yml 의 language_servers 에 언어를 직접 적어 주세요. (예: ["typescript"])')
  }
  const fix = fixProjectYml(text, g.languages)
  if (!fix) throw new Error('이미 언어가 적혀 있어요. 고칠 것이 없어요.')
  return {
    root,
    file,
    text,
    next: fix.text,
    preview: { index: index as number, file, lineNo: fix.lineNo, before: fix.before, after: fix.after, languages: g.languages, reasons: g.reasons }
  }
}

export function fixPreview(index: unknown): HealthSerenaFixPreview {
  return planFix(index).preview
}

export function applyFix(index: unknown, after: unknown): { ok: boolean; message: string } {
  try {
    const p = planFix(index)
    if (typeof after !== 'string' || after !== p.preview.after) {
      return { ok: false, message: '파일이나 짐작한 언어가 그사이 바뀌었어요. [다시 점검] 뒤 다시 해 주세요.' }
    }
    if (!p.preview.languages.every((l) => LANG_RE.test(l))) return { ok: false, message: '언어 이름이 올바르지 않아요.' }
    const tmp = `${p.file}.${process.pid}.tmp`
    writeFileSync(tmp, p.next, 'utf8')
    renameSync(tmp, p.file)
    return { ok: true, message: `고쳤어요: ${p.preview.after}  Serena 를 쓰는 대화는 새로 시작해야 적용돼요.` }
  } catch (e) {
    return { ok: false, message: String((e as Error)?.message ?? e).slice(0, 300) }
  }
}

let serenaRunning = false

export async function runSerenaCheck(index: unknown): Promise<HealthSerenaRun> {
  const root = projectAt(index)
  if (serenaRunning) return { ok: false, summary: '다른 점검이 끝난 뒤에 다시 해 주세요.', lines: [] }
  serenaRunning = true
  try {
    const env = await freshEnv()
    env.PYTHONIOENCODING = 'utf-8'
    env.PYTHONUTF8 = '1'
    const exe = findInDirs('serena', searchDirs(env), isFile, ['.exe'])
    if (!exe) return { ok: false, summary: 'serena 프로그램을 찾지 못했어요. 먼저 설치해 주세요.', lines: [] }
    const sec = healthConfig().serenaHealthCheckSec
    const r = await run(exe, ['project', 'health-check', root], { timeoutMs: sec * 1000, env, cwd: root })
    if (r.startError) return { ok: false, summary: `serena 를 실행하지 못했어요: ${r.startError.slice(0, 200)}`, lines: [] }
    return summarizeSerenaHealth(r.stdout, r.stderr, r.code, r.timedOut)
  } finally {
    serenaRunning = false
  }
}

// ---------- IPC ----------

export function registerHealthIpc(): void {
  handle('cc:healthTools', () => checkTools())
  handle('cc:healthSerena', () => checkSerena())
  handle('cc:healthSerenaFixPreview', (req) => fixPreview(req?.index))
  handle('cc:healthSerenaFix', (req) => applyFix(req?.index, req?.after))
  handle('cc:healthSerenaRun', (req) => runSerenaCheck(req?.index))
}

// [cc/unity] Unity 연결: lets the AI of a Claude Code / Codex room drive the Unity editor through the official
// Unity CLI (`unity` command). IPC cc:unity*.
//  - the renderer only sends a room id and a fixed action name: every path (project root from the saved room's
//    work folder, the unity exe, powershell.exe) and every argument is decided here; no shell string is built
//    from input (a .cmd CLI goes through cmd.exe only with checked, quoted arguments)
//  - nothing runs by itself: install / open / setup run only when the panel's confirm button is pressed
//  - wording (AI hint, fix prompt), extra flags and search folders: config/unity.default.json + unity.user.json
// Pure parts (detection, JSON parsing): ./unityCore.ts
import { execFile, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/unity.default.json'
import {
  CC_UNITY_ACTIONS,
  CcChannels,
  type CcRoom,
  type CcUnityAction,
  type CcUnityActionResult,
  type CcUnityDetect,
  type CcUnityEditor,
  type CcUnityStatus
} from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { latestEnv, mergeEnv } from '../terminal/env'
import { getMainWindow } from '../windows/mainWindow'
import { guarded } from '../extTools/store'
import * as rooms from './rooms'
import { parseRecompile, type RecompileResult } from './unityCheckCore'
import {
  argPathOk,
  cleanFlags,
  cmdSafe,
  expandVars,
  fillFixPrompt,
  fillHint,
  findUnityRoot,
  parseProjectVersion,
  parseStatus,
  pipelineVersion,
  resolveUnityExe,
  type FsProbe
} from './unityCore'
import { pipelineOutdated } from './unityUpdateCore'
import { readUpdState } from './unityUpdateStore'

// ---------- settings ----------

interface UnityConfig {
  hint: string[]
  fixPrompt: string
  extraFlags: string[]
  exeDirs: string[]
  statusTimeoutSec: number
  installTimeoutSec: number
}

type Raw = Record<string, unknown>
export const userPath = (): string => join(app.getPath('userData'), 'unity.user.json')

function readUser(): Raw {
  const p = userPath()
  if (!existsSync(p)) return {}
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown
    return j && typeof j === 'object' && !Array.isArray(j) ? (j as Raw) : {}
  } catch {
    return {} // broken JSON: defaults only (the user fixes the file)
  }
}

const lines = (v: unknown, def: string[], max: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, max)).slice(0, 40) : def
const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

export function config(): UnityConfig {
  const d = defaults as unknown as UnityConfig
  const u = readUser()
  return {
    hint: lines(u.hint, d.hint, 600),
    fixPrompt: typeof u.fixPrompt === 'string' && u.fixPrompt.trim() ? u.fixPrompt.slice(0, 2000) : d.fixPrompt,
    extraFlags: cleanFlags(u.extraFlags, cleanFlags(d.extraFlags, [])),
    exeDirs: lines(u.exeDirs, d.exeDirs, 300),
    statusTimeoutSec: int(u.statusTimeoutSec, d.statusTimeoutSec, 5, 300),
    installTimeoutSec: int(u.installTimeoutSec, d.installTimeoutSec, 60, 3600)
  }
}

// ---------- files ----------

const fsProbe: FsProbe = {
  isFile: (p) => {
    try {
      return statSync(p).isFile()
    } catch {
      return false
    }
  },
  isDir: (p) => {
    try {
      return statSync(p).isDirectory()
    } catch {
      return false
    }
  }
}

/** more folders than this in a work folder = not looked through (each one costs a disk check on the main thread) */
const SUB_DIRS_MAX = 300

/** names of the real folders directly in dir (links and junctions are left out) */
function subDirs(dir: string): string[] {
  try {
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    return names.length > SUB_DIRS_MAX ? [] : names
  } catch {
    return []
  }
}

function readText(p: string): string {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

export function detectCwd(cwd: string): CcUnityDetect {
  const root = findUnityRoot(cwd, fsProbe, subDirs)
  if (!root || !argPathOk(root)) return { isUnity: false, projectPath: '', editorVersion: '' }
  return {
    isUnity: true,
    projectPath: root,
    editorVersion: parseProjectVersion(readText(join(root, 'ProjectSettings', 'ProjectVersion.txt')))
  }
}

export const pipelineOf = (root: string): string => pipelineVersion(readText(join(root, 'Packages', 'manifest.json')))

// ---------- finding the CLI ----------

const pathKey = (env: Record<string, string | undefined>): string =>
  Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path'

const pathDirs = (env: Record<string, string | undefined>): string[] =>
  (env[pathKey(env)] ?? '')
    .split(delimiter)
    .map((d) => (d.includes('%') ? expandVars(d, env) ?? '' : d))
    .filter(Boolean)

function extraDirs(env: Record<string, string | undefined>): string[] {
  return config()
    .exeDirs.map((d) => expandVars(d, env))
    .filter((d): d is string => !!d)
}

/** Without the registry (sync; used when a run starts). */
function resolveSync(): string {
  return resolveUnityExe([...pathDirs(process.env), ...extraDirs(process.env)], fsProbe)
}

/** Environment for unity / powershell: the app's env + the PATH / variables Windows has now (a CLI installed after
 *  the app started is found) + no agent hints in the CLI's output. */
export async function unityEnv(): Promise<Record<string, string>> {
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) base[k] = v
  const env = mergeEnv(base, await latestEnv())
  delete env.CLAUDECODE
  env.UNITY_NO_AGENT_HINTS = '1'
  return env
}

let exeCache: { at: number; exe: string } | null = null
const EXE_CACHE_MS = 3000

export async function findExe(fresh = false): Promise<string> {
  if (!fresh && exeCache && Date.now() - exeCache.at < EXE_CACHE_MS) return exeCache.exe
  const env = await unityEnv()
  const exe = resolveUnityExe([...pathDirs(process.env), ...pathDirs(env), ...extraDirs(env)], fsProbe)
  exeCache = { at: Date.now(), exe }
  if (exe) addToAppPath(dirname(exe))
  return exe
}

/** The CLIs this app starts (Claude Code / Codex) inherit process.env: a CLI folder found later (installed while
 *  the app runs, or outside PATH) is added at the end so the AI's `unity ...` works without restarting. */
function addToAppPath(dir: string): void {
  const key = pathKey(process.env)
  const cur = process.env[key] ?? ''
  const low = dir.toLowerCase().replace(/[\\/]+$/, '')
  if (cur.split(delimiter).some((d) => d.toLowerCase().replace(/[\\/]+$/, '') === low)) return
  process.env[key] = cur ? `${cur}${delimiter}${dir}` : dir
}

// ---------- running ----------

export interface ProcResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  startError?: string
}

const OUT_MAX = 256 * 1024
const ERR_TAIL = 16 * 1024
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g

function killTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true
    }, () => undefined)
  } else {
    try {
      process.kill(pid)
    } catch {
      /* gone */
    }
  }
}

function runProc(
  file: string,
  args: string[],
  o: { timeoutMs: number; env: Record<string, string>; cwd?: string; verbatim?: boolean; keepOnTimeout?: boolean }
): Promise<ProcResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (r: ProcResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, {
        cwd: o.cwd,
        env: o.env,
        windowsHide: true,
        windowsVerbatimArguments: !!o.verbatim,
        stdio: ['ignore', 'pipe', 'pipe']
      })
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
      stderr = (stderr + d).slice(-ERR_TAIL)
    })
    child.on('error', (e) => finish({ code: null, stdout, stderr, timedOut: false, startError: e.message }))
    child.on('close', (code) => finish({ code, stdout, stderr, timedOut: false }))
    const timer = setTimeout(() => {
      if (o.keepOnTimeout) child.unref()
      else killTree(child.pid)
      finish({ code: null, stdout, stderr, timedOut: true })
    }, o.timeoutMs)
  })
}

// ---------- 자동 업데이트와 함께 쓰기 (./unityUpdate.ts) ----------

/** true while the updater replaces / rolls back the CLI: other unity commands wait for it (they get an error) */
let updating = false
/** unity commands from the app running right now */
let inflight = 0
/** `unity mcp` programs of 외부 도구, also idle ones: the CLI's file cannot be replaced while one runs */
let held = 0
/** the project whose package is being installed / upgraded now */
let packageRoot = ''
/** a panel action (install / open / setup / upgrade) is running */
let busy = false

const UPDATING_MSG = 'Unity CLI 를 업데이트하는 중이에요. 잠시 뒤 다시 해 주세요.'

export const unityActivity = (): { helperBusy: boolean; inflight: number; updating: boolean } => ({ helperBusy: busy, inflight, updating })

/** Take the update lock only when nothing of the app uses the CLI (synchronous: no await between check and set). */
export function tryUpdateLock(): boolean {
  if (updating || busy || inflight > 0 || held > 0) return false
  updating = true
  return true
}

const sameRoot = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
/** the CLI, or this project's package, is being replaced right now */
export const unityUpdating = (root: string): boolean => updating || (!!packageRoot && sameRoot(packageRoot, root))

/** 외부 도구: `unity mcp` is running until the returned function is called. null = an update is going on right now. */
export function holdUnity(root: string): (() => void) | null {
  if (unityUpdating(root)) return null
  held++
  let mine = true
  return () => {
    if (mine) held--
    mine = false
  }
}

/** 외부 도구 (../extTools/index.ts binds it: it imports this file). No root = every project. */
export interface ExtSide {
  /** a request, an open card or a change with an unknown result ('' = none) */
  using: (root?: string) => string
  /** ends the idle connections; true = their programs are gone (false after a few seconds) */
  rest: (root?: string) => Promise<boolean>
  /** the editor of this project was just seen ready */
  ready: (root: string) => void
}
let ext: ExtSide = { using: () => '', rest: async () => true, ready: () => undefined }
export const bindExtSide = (e: ExtSide): void => {
  ext = e
}
export const extUsing = (root?: string): string => ext.using(root)
export const extRest = (root?: string): Promise<boolean> => ext.rest(root)

/** The project's package is changed (Unity loads the project again): an idle connection is ended first, and requests
 *  that come meanwhile are told about the update. */
async function withPackage(root: string, f: () => Promise<ProcResult>): Promise<ProcResult> {
  packageRoot = root
  try {
    if (!(await ext.rest(root))) return { code: null, stdout: '', stderr: '', timedOut: false, startError: '이 프로젝트의 Unity 연결이 아직 끝나지 않았어요. 잠시 뒤 다시 눌러 주세요.' }
    return await f()
  } finally {
    packageRoot = ''
  }
}

export function releaseUpdateLock(): void {
  updating = false
}

/** A room in a Unity project may not start a run while the CLI is being replaced (its AI would call `unity`).
 *  '' = fine to start. */
export function unityStartBlock(cwd: string): string {
  if (!updating) return ''
  try {
    return detectCwd(cwd).isUnity ? 'Unity 도구(CLI)를 업데이트하는 중이에요. 보통 1분 안에 끝나요. 끝난 뒤에 보내 주세요.' : ''
  } catch {
    return ''
  }
}

/** What uses this project right now ('' = nothing); set by ./unityUpdate.ts (it knows the runs and the checks). */
let projectBusy: (root: string) => string = () => ''
export function setProjectBusyProbe(f: (root: string) => string): void {
  projectBusy = f
}

/** after an update / rollback: the exe and its version are looked up again */
export function resetUnityCaches(): void {
  versionCache.clear()
  exeCache = null
}

/** `unity <args>`; a .cmd / .bat CLI runs through cmd.exe with every argument checked and quoted.
 *  own = the updater itself (runs while the update lock is held). */
export async function runUnity(
  exe: string,
  args: string[],
  o: { timeoutMs: number; cwd?: string; keepOnTimeout?: boolean },
  own = false
): Promise<ProcResult> {
  if (updating && !own) return { code: null, stdout: '', stderr: '', timedOut: false, startError: UPDATING_MSG }
  inflight++
  try {
    return await runUnityNow(exe, args, o)
  } finally {
    inflight--
  }
}

async function runUnityNow(
  exe: string,
  args: string[],
  o: { timeoutMs: number; cwd?: string; keepOnTimeout?: boolean }
): Promise<ProcResult> {
  const env = await unityEnv()
  if (/\.(cmd|bat)$/i.test(exe)) {
    if (![exe, ...args].every(cmdSafe)) {
      return { code: null, stdout: '', stderr: '', timedOut: false, startError: '경로에 쓸 수 없는 글자(" % & ^ 등)가 있어요.' }
    }
    const comspec = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
    const line = `"${[exe, ...args].map((a) => `"${a}"`).join(' ')}"`
    return runProc(comspec, ['/d', '/s', '/c', line], { ...o, env, verbatim: true })
  }
  return runProc(exe, args, { ...o, env })
}

export const tail = (r: ProcResult, max = 4000): string =>
  [r.stdout, r.stderr]
    .map((x) => x.replace(ANSI_RE, '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(-max)

const versionCache = new Map<string, string>()

async function versionOf(exe: string): Promise<string> {
  const hit = versionCache.get(exe)
  if (hit !== undefined) return hit
  const r = await runUnity(exe, ['--version'], { timeoutMs: 15_000 })
  const first = r.stdout.replace(ANSI_RE, '').trim().split(/\r?\n/)[0] ?? ''
  const v = r.code === 0 ? first.slice(0, 80) : ''
  if (r.code === 0) versionCache.set(exe, v)
  return v
}

// ---------- the steps ----------

const PS_SCRIPT = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; irm https://unity.com/install.ps1 | iex'
const psExe = (): string =>
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT]

function argsOf(action: Exclude<CcUnityAction, 'installCli'>, root: string, engine: CcRoom['engine']): string[] {
  const flags = config().extraFlags
  if (action === 'installPipeline') return ['pipeline', 'install', '--project-path', root, ...flags]
  if (action === 'upgradePipeline') return ['pipeline', 'upgrade', '--project-path', root, ...flags]
  if (action === 'openEditor') return ['open', root, ...flags]
  return ['setup', engine === 'codex' ? 'codex' : 'claude', ...flags]
}

const statusArgs = (root: string): string[] => ['status', '--project-path', root, '--format', 'json', ...config().extraFlags]

const show = (a: string): string => (/[\s"]/.test(a) || !a ? `"${a}"` : a)

/** the command line [올리기] runs for a project (shown in the confirm box) */
export const upgradeCommand = (root: string): string => ['unity', ...argsOf('upgradePipeline', root, 'claude')].map(show).join(' ')

function commandsOf(root: string, engine: CcRoom['engine']): Record<CcUnityAction, string> {
  return {
    installCli: `powershell ${PS_ARGS.slice(0, -1).join(' ')} "${PS_SCRIPT}"`,
    installPipeline: ['unity', ...argsOf('installPipeline', root, engine)].map(show).join(' '),
    openEditor: ['unity', ...argsOf('openEditor', root, engine)].map(show).join(' '),
    setupSkill: ['unity', ...argsOf('setupSkill', root, engine)].map(show).join(' '),
    upgradePipeline: upgradeCommand(root)
  }
}

const NOT_UNITY = '이 방의 작업 폴더에서 Unity 프로젝트를 찾지 못했어요. (작업 폴더와 바로 아래 폴더에 ProjectSettings/ProjectVersion.txt 가 없거나, 아래에 프로젝트가 여러 개예요. 여러 개면 방의 작업 폴더를 그중 하나로 골라 주세요)'

/** A Claude Code / Codex room that is not an AI 회의 participant. */
function unityRoom(id: unknown): CcRoom {
  const room = rooms.getRoom(rooms.checkId(id))
  if (!room) throw new Error('방을 찾을 수 없어요.')
  if (room.engine !== 'claude' && room.engine !== 'codex') throw new Error('Unity 연결은 Claude Code · Codex 방에서만 쓸 수 있어요.')
  if (room.teamId) throw new Error('AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.')
  return room
}

export async function editorStatus(exe: string, root: string): Promise<CcUnityEditor> {
  const r = await runUnity(exe, statusArgs(root), { timeoutMs: config().statusTimeoutSec * 1000, cwd: root })
  if (r.startError === UPDATING_MSG) {
    return { state: 'unknown', code: '', message: UPDATING_MSG, exitCode: null, compileErrors: [], compileErrorCount: 0 }
  }
  if (r.startError) {
    return { state: 'error', code: '', message: `unity 를 실행하지 못했어요: ${r.startError}`, exitCode: null, compileErrors: [], compileErrorCount: 0 }
  }
  const e = parseStatus(r.stdout, r.code, r.timedOut)
  if (e.state === 'error' && !e.message) {
    const first = r.stdout.replace(ANSI_RE, '').trim().split(/\r?\n/)[0] ?? ''
    e.message = `종료 코드 ${r.code ?? '-'}${first ? ` · ${first.slice(0, 200)}` : ''}`
  }
  return e
}

/**
 * 작업 후 자동 확인: make the RUNNING editor refresh and compile now (`unity recompile`). A running editor does not
 * go into safe mode for new errors (that only happens when it starts), so `unity status` alone cannot see them.
 */
export async function editorRecompile(exe: string, root: string, timeoutMs: number): Promise<RecompileResult> {
  // the CLI's own wait (--timeout, seconds) ends first, so its answer (with the errors) still arrives
  const sec = String(Math.max(10, Math.round(timeoutMs / 1000)))
  const r = await runUnity(exe, ['recompile', '--project-path', root, '--timeout', sec, '--format', 'json', ...config().extraFlags], {
    timeoutMs: timeoutMs + 15_000,
    cwd: root
  })
  if (r.startError) return { outcome: 'unknown', errors: [], count: 0, message: `unity 를 실행하지 못했어요: ${r.startError}` }
  return parseRecompile(r.stdout, r.code, r.timedOut)
}

async function status(room: CcRoom, withEditor: boolean): Promise<CcUnityStatus> {
  const det = detectCwd(room.cwd)
  if (!det.isUnity) throw new Error(NOT_UNITY)
  const root = det.projectPath
  const exe = await findExe()
  const version = exe ? await versionOf(exe) : ''
  const pv = pipelineOf(root)
  const latest = readUpdState().pipelineLatest
  const editor: CcUnityEditor =
    exe && withEditor
      ? await editorStatus(exe, root)
      : { state: 'unknown', code: '', message: '', exitCode: null, compileErrors: [], compileErrorCount: 0 }
  if (editor.state === 'ready') ext.ready(root)
  const cfg = config()
  return {
    ...det,
    cli: { installed: !!exe, version },
    pipeline: { installed: !!pv, version: pv, latest, outdated: !!pv && pipelineOutdated(pv, latest) },
    editor,
    hintOn: !!room.unityHint,
    commands: commandsOf(root, room.engine),
    fixPrompt: editor.state === 'safeMode' ? fillFixPrompt(cfg.fixPrompt, editor.compileErrors, editor.compileErrorCount) : '',
    optionsFile: userPath()
  }
}

async function action(room: CcRoom, a: CcUnityAction): Promise<CcUnityActionResult> {
  const det = detectCwd(room.cwd)
  if (!det.isUnity) throw new Error(NOT_UNITY)
  const root = det.projectPath
  const cfg = config()
  if (a === 'installCli') {
    if (process.platform !== 'win32') return { ok: false, output: '', error: 'Windows 에서만 설치 버튼을 쓸 수 있어요.' }
    const r = await runProc(psExe(), PS_ARGS, { timeoutMs: cfg.installTimeoutSec * 1000, env: await unityEnv() })
    versionCache.clear()
    const exe = await findExe(true)
    const out = tail(r)
    if (exe) return { ok: true, output: out }
    if (r.startError) return { ok: false, output: out, error: `PowerShell 을 실행하지 못했어요: ${r.startError}` }
    if (r.timedOut) return { ok: false, output: out, error: '설치가 시간 안에 끝나지 않았어요.' }
    return {
      ok: false,
      output: out,
      error:
        r.code === 0
          ? '설치는 끝났지만 unity 명령을 찾지 못했어요. 앱을 다시 시작한 뒤 [다시 확인]을 눌러 보세요.'
          : `설치 중 오류가 났어요 (종료 코드 ${r.code}).`
    }
  }
  const exe = await findExe()
  if (!exe) return { ok: false, output: '', error: '먼저 ① Unity CLI 를 설치해 주세요.' }
  if (a === 'upgradePipeline') {
    // never by itself: only after the confirm box (it changes the project's Packages/manifest.json)
    const before = pipelineOf(root)
    if (!before) return { ok: false, output: '', error: '이 프로젝트에는 아직 연결 패키지가 없어요. ② 에서 먼저 설치해 주세요.' }
    const using = projectBusy(root)
    if (using) return { ok: false, output: '', error: `${using} 끝난 뒤에 다시 눌러 주세요. (패키지를 바꾸면 Unity 가 프로젝트를 다시 불러와요)` }
    const r = await withPackage(root, () => runUnity(exe, argsOf(a, root, room.engine), { timeoutMs: 180_000, cwd: root }))
    return r.code === 0 ? { ok: true, output: tail(r) } : { ok: false, output: tail(r), error: failText(r) }
  }
  if (a === 'installPipeline') {
    const using = projectBusy(root)
    if (using) return { ok: false, output: '', error: `${using} 끝난 뒤에 다시 눌러 주세요. (패키지를 넣으면 Unity 가 프로젝트를 다시 불러와요)` }
    const r = await withPackage(root, () => runUnity(exe, argsOf(a, root, room.engine), { timeoutMs: 180_000, cwd: root }))
    const ok = !r.startError && (r.code === 0 || !!pipelineOf(root))
    return ok ? { ok, output: tail(r) } : { ok, output: tail(r), error: failText(r) }
  }
  if (a === 'openEditor') {
    // the CLI may keep running while the editor loads: after 45 s it is left running and the panel polls status
    const r = await runUnity(exe, argsOf(a, root, room.engine), { timeoutMs: 45_000, cwd: root, keepOnTimeout: true })
    const ok = r.code === 0 || r.timedOut
    return ok ? { ok, output: tail(r) } : { ok, output: tail(r), error: failText(r) }
  }
  const r = await runUnity(exe, argsOf('setupSkill', root, room.engine), { timeoutMs: 180_000, cwd: root })
  return r.code === 0 ? { ok: true, output: tail(r) } : { ok: false, output: tail(r), error: failText(r) }
}

function failText(r: ProcResult): string {
  if (r.startError) return `unity 를 실행하지 못했어요: ${r.startError}`
  if (r.timedOut) return '시간 안에 끝나지 않았어요.'
  return `실패했어요 (종료 코드 ${r.code}). 아래 출력 내용을 확인해 주세요.`
}

// ---------- AI 안내 (used by the runners) ----------

/** Codex rooms whose switch was turned on during a thread: the hint goes with the next message once. */
const codexPending = new Set<string>()

/** The hint text for a room with AI 안내 on ('' = off / not a Unity folder any more / the room uses 외부 도구, whose own
 *  hint replaces it: ../extTools/index.ts). */
export function unityHintFor(room: CcRoom): string {
  if (!room.unityHint || (room.engine !== 'claude' && room.engine !== 'codex')) return ''
  try {
    if (guarded(room.id, 'unity')) return ''
    const det = detectCwd(room.cwd)
    if (!det.isUnity) return ''
    const exe = resolveSync()
    if (exe) addToAppPath(dirname(exe))
    return fillHint(config().hint, det.projectPath)
  } catch {
    return '' // never blocks a run
  }
}

/** Codex: the hint to put before the message (first message of a thread, or the first after switching on). */
export function codexUnityLead(room: CcRoom): string {
  if (!room.unityHint) return ''
  if (room.sessionId && !codexPending.has(room.id)) return ''
  codexPending.delete(room.id)
  return unityHintFor(room)
}

// ---------- IPC ----------

const sendRoom = (roomId: string): void => {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:event', { roomId, type: 'room', room: rooms.getRoom(roomId) })
}

export function registerUnityIpc(): void {
  handle(CcChannels.unityDetect, (req) => {
    const room = rooms.getRoom(rooms.checkId(req?.roomId))
    if (!room || (room.engine !== 'claude' && room.engine !== 'codex') || room.teamId) {
      return { isUnity: false, projectPath: '', editorVersion: '' }
    }
    return detectCwd(room.cwd)
  })
  handle(CcChannels.unityStatus, (req) => {
    if (req?.editor !== undefined && typeof req.editor !== 'boolean') throw new Error('잘못된 값')
    return status(unityRoom(req?.roomId), !!req?.editor)
  })
  handle(CcChannels.unityAction, async (req) => {
    const room = unityRoom(req?.roomId)
    if (!CC_UNITY_ACTIONS.includes(req?.action)) throw new Error('알 수 없는 작업')
    if (busy) return { ok: false, output: '', error: '다른 Unity 작업이 아직 진행 중이에요. 끝난 뒤 다시 눌러 주세요.' }
    if (updating) return { ok: false, output: '', error: UPDATING_MSG }
    busy = true
    try {
      return await action(room, req.action)
    } finally {
      busy = false
    }
  })
  handle(CcChannels.unitySetHint, (req) => {
    const room = unityRoom(req?.roomId)
    if (typeof req.on !== 'boolean') throw new Error('잘못된 값')
    if (req.on && !detectCwd(room.cwd).isUnity) throw new Error(NOT_UNITY)
    rooms.setUnityHint(room.id, req.on)
    if (req.on && room.engine === 'codex' && room.sessionId) codexPending.add(room.id)
    if (!req.on) codexPending.delete(room.id)
    sendRoom(room.id)
    return rooms.getRoom(room.id)!
  })
}

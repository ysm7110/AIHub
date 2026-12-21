// [cc/cliSetup] [설치하기] / [로그인 창 열기] for Claude Code, Codex and Antigravity (moved from
// src/main/antigravity/install.ts and widened). Opens ONE visible PowerShell window (for all three together) that runs
// the official installer (fixed address in ./setupCore.ts) then the program's own sign-in, only after the person
// pressed a button in the app window. The renderer sends { tool, mode } and nothing else. The state lives here only;
// screens get it from cc:cliSetupInfo / cc:cliSetup and the cc:cliSetupEvent.
//
// Never: reading sign-in files (~/.claude/.credentials*, ~/.codex/auth.json, ~/.gemini), showing or logging account
// names / mails (the status commands' output is read for one value and dropped; Antigravity too, only through
// `agy login --status`), a hidden install, -ExecutionPolicy Bypass, any "run without asking" option. The window is the person's:
// closing it is how they say "done" (then the program and its sign-in are looked at again; closing alone is never a
// success); quitting the app leaves it alone.
//
// Antigravity: off (settings antigravity.enabled) or no terms record (antigravity.termsAcceptedAt) = every request
// and every status check for it is refused here, nothing is looked up or started.
//
// Also registered here (main window top frame only, like cc:cliSetup): cc:setExePath, cc:setAgyEnabled,
// cc:agyAcceptTerms. A settings path saved while a request is judging throws that judgement away (pathChanges).
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app, ipcMain } from 'electron'
import {
  CcChannels,
  type CcAgyInfo,
  type CcCliSetupInfo,
  type CcCliSetupState,
  type CcStatus,
  type InvokeChannel,
  type InvokeReq,
  type InvokeRes
} from '../../shared/ipc'
import agyDefaults from '../../../config/antigravity.default.json'
import cliDefaults from '../../../config/cli-setup.default.json'
import { hubEvents } from '../events'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { agyAllowed, agySpawn, configuredAgyPath, probeAgyStatus, resetAgyCache } from '../antigravity/exe'
import { configuredExePath as configuredCodexPath, probeCodexStatus, resetCodexExeCache } from '../codex/exe'
import { configuredExePath as configuredClaudePath, probeStatus as probeClaudeStatus, resetExeCache as resetClaudeCache } from '../claudeCode/exe'
import { fileKind, runQuick, safeStatus } from '../claudeCode/proc'
import {
  applyLoginWindow,
  applyOutcome,
  expiredChanged,
  isExpired,
  isLoginError,
  mergeExpired,
  parseAuthState,
  parseAuthWords,
  parseOutcome,
  serializeAuthState,
  type AuthState
} from './authCore'
import {
  CLI_ARG_ENV,
  CLI_EXE_ENV,
  CLI_SPECS,
  CLI_TOOLS,
  MAX_PATH_DIRS,
  OTHER_TIMEOUT_MS,
  PATH_READ_SCRIPT,
  STATUS_TIMEOUT_MS,
  afterExit,
  agyGate,
  checkedStatus,
  cleanEnv,
  agyLogin,
  codexLogin,
  encodePs,
  fill,
  foundStatus,
  fromAppTopFrame,
  fsErrorKind,
  judgeFresh,
  launcherArgs,
  launcherFailed,
  loginWindowOk,
  lookOutcome,
  mergeAgyConfig,
  mergeCliText,
  otherInstallTargets,
  parseClaudeAuth,
  parseInfoReq,
  parsePathJson,
  parseSetupReq,
  pathStamp,
  planStart,
  startGate,
  stateTextKey,
  termsOk,
  wingetMatch,
  windowLock,
  type AgyConfig,
  type CliLogin,
  type CliLook,
  type CliMode,
  type CliOther,
  type CliPlan,
  type CliReason,
  type CliStatus,
  type CliTool
} from './setupCore'

const USER_FILE_MAX = 64 * 1024

function readUserJson(name: string): unknown {
  try {
    const p = join(app.getPath('userData'), name)
    if (statSync(p).size <= USER_FILE_MAX) return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    /* missing or broken = the defaults */
  }
  return null
}

/** Antigravity terms + the terms dialog's words (read on every use: a hand edit applies without a restart) */
export function agyConfig(): AgyConfig {
  return mergeAgyConfig(agyDefaults, readUserJson('antigravity.user.json'))
}

/** status words, buttons, lines (config/cli-setup.default.json + cli-setup.user.json) */
export function cliText(): Record<string, string> {
  return mergeCliText(cliDefaults, readUserJson('cli-setup.user.json'))
}

// ---------- "a recent run lost its sign-in" (pure rules: ./authCore.ts) ----------

const AUTH_FILE = 'cli-login-state.json'
const authWords = parseAuthWords((cliDefaults as { authWords?: unknown }).authWords)
let authState: AuthState | null = null

/** For the runners: is this tool error output a lost sign-in? (the words come from config/cli-setup.default.json) */
export function loginErrorIn(tool: CliTool, text: unknown): boolean {
  return isLoginError(tool, text, authWords)
}

function loadAuth(): AuthState {
  if (!authState) authState = parseAuthState(readUserJson(AUTH_FILE))
  return authState
}

/** the new mark is kept in memory and written next to the settings (PC only, never the backup/git; no account, no error text) */
function saveAuth(next: AuthState): void {
  authState = next
  try {
    const p = join(app.getPath('userData'), AUTH_FILE)
    writeFileSync(`${p}.tmp`, serializeAuthState(next), 'utf8')
    renameSync(`${p}.tmp`, p)
  } catch {
    /* kept in memory for this run */
  }
}

/** the official check's status with the mark put on it */
const withMark = (tool: CliTool, r: { status: CliStatus; reason?: CliReason }): { status: CliStatus; reason?: CliReason } =>
  mergeExpired(r, isExpired(loadAuth(), tool))

/** 'cli:run-outcome' from a runner: remember it, and read the row again when what it shows changed */
function onRunOutcome(v: unknown): void {
  const o = parseOutcome(v)
  if (!o || (o.tool === 'antigravity' && gateNow('antigravity'))) return
  const before = loadAuth()
  const after = applyOutcome(before, o)
  if (after === before) return
  saveAuth(after)
  if (expiredChanged(before, after, o.tool) && states[o.tool].at !== 0) void refreshTool(o.tool)
}

/** one text by key, {vars} filled (the key itself when the file lacks it) */
const say = (key: string, vars: Record<string, string> = {}): string => fill(cliText()[key] ?? key, vars)

function termsAccepted(): boolean {
  return termsOk((settings().get('antigravity') as { termsAcceptedAt?: unknown } | undefined)?.termsAcceptedAt)
}

/** The person confirmed the terms dialog (the caller turns Antigravity on right after). */
export function recordAgyTerms(): void {
  settings().set('antigravity.termsAcceptedAt', new Date().toISOString())
}

/** off / terms missing text key for Antigravity (null for the others or when allowed) */
const gateNow = (tool: CliTool): string | null => agyGate(tool, { enabled: agyAllowed(), termsAccepted: termsAccepted() })

const errText = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200)

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function powershellExe(): string | null {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const p = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return isAbsolute(p) && isFile(p) ? p : null
}

/** where the official installer puts the exe */
function fixedExe(tool: CliTool): string | null {
  const s = CLI_SPECS[tool]
  const base = s.installBase === 'USERPROFILE' ? homedir() : process.env.LOCALAPPDATA
  if (!base || !isAbsolute(base)) return null
  return join(base, s.installRel)
}

// ---------- state ----------

const initial = (tool: CliTool): CcCliSetupState => ({ tool, status: 'checking', mode: null, message: '', at: 0, busy: null })
const states: Record<CliTool, CcCliSetupState> = { claude: initial('claude'), codex: initial('codex'), antigravity: initial('antigravity') }
/** the tool whose window is open / starting / being checked after closing (one for all three), else null */
const lock = windowLock()
/** bumped when a request starts: a background check that began before it never overwrites its result */
const gen: Record<CliTool, number> = { claude: 0, codex: 0, antigravity: 0 }
const refreshing = new Set<CliTool>()
/** bumped (before and after) every cc:setExePath of that tool: a judgement made across a change is thrown away */
const pathChanges: Record<CliTool, number> = { claude: 0, codex: 0, antigravity: 0 }

function configuredPath(tool: CliTool): string {
  return tool === 'claude' ? configuredClaudePath() : tool === 'codex' ? configuredCodexPath() : configuredAgyPath()
}

const stampOf = (tool: CliTool): string => pathStamp(pathChanges[tool], configuredPath(tool))

function send(channel: 'cc:cliSetupEvent', value: unknown): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send(channel, value)
}

/** the stored state with the window lock as it is now */
const cur = (tool: CliTool): CcCliSetupState => ({ ...states[tool], busy: lock.holder() })

function setState(tool: CliTool, status: CliStatus, mode: CliMode | null, reason?: CliReason, error = ''): CcCliSetupState {
  const text = cliText()
  const key = stateTextKey(status, mode, reason)
  const message = fill(text[key] ?? '', { name: text[`name.${tool}`] ?? CLI_SPECS[tool].label, error }).trim()
  const s: CcCliSetupState = { tool, status, mode, ...(reason ? { reason } : {}), message, at: Date.now(), busy: lock.holder() }
  states[tool] = s
  send('cc:cliSetupEvent', s)
  return s
}

/** release the window lock and tell the screens (one event of that tool with busy null) */
function releaseLock(tool: CliTool): void {
  if (lock.holder() !== tool) return
  lock.release(tool)
  const s: CcCliSetupState = { ...states[tool], busy: lock.holder(), at: Math.max(Date.now(), states[tool].at) }
  states[tool] = s
  send('cc:cliSetupEvent', s)
}

// ---------- looking ----------

interface Look {
  look: CliLook
  /** the settings path is set but gave no program */
  badPath: boolean
  error: string
  /** what to start (found only) */
  command?: string
  prefix?: string[]
}

/**
 * Found / really missing / the lookup itself failed (an error must never open the installer: where.exe failed or
 * timed out, a fixed place or the settings path could not be read, an agy.cmd that could not be worked out). The
 * cached lookups of the runners are dropped first (the program may have just been installed or removed).
 * fixedFirst (right after an install window): the official install place is looked at before PATH (the app's PATH
 * is the old one).
 */
async function look(tool: CliTool, fixedFirst = false): Promise<Look> {
  const configured = configuredPath(tool)
  const configuredKind = configured ? fileKind(configured) : null
  if (fixedFirst && !configured && tool !== 'antigravity') {
    const f = fixedExe(tool)
    if (f && isFile(f)) return { look: 'found', badPath: false, error: '', command: f, prefix: [] }
  }
  let lookupFailed = false
  let st: CcStatus
  try {
    const probe = tool === 'claude' ? probeClaudeStatus : tool === 'codex' ? probeCodexStatus : probeAgyStatus
    if (tool === 'claude') resetClaudeCache()
    else if (tool === 'codex') resetCodexExeCache()
    else resetAgyCache()
    st = await safeStatus(tool, async () => {
      const p = await probe()
      lookupFailed = p.lookupFailed
      return p.status
    })
  } catch (e) {
    return { look: 'error', badPath: false, error: errText(e) }
  }
  const o = lookOutcome({ checkFailed: !!st.checkFailed, found: !!st.found && !!st.path, lookupError: lookupFailed, configured: !!configured, configuredKind })
  if (o.look === 'error') return { look: 'error', badPath: false, error: (st.error || say('err.lookup')).slice(0, 200) }
  if (o.look === 'missing') return { look: 'missing', badPath: o.badPath, error: '' }
  if (tool !== 'antigravity') return { look: 'found', badPath: false, error: '', command: st.path ?? '', prefix: [] }
  try {
    const s = await agySpawn()
    // null here = switched off meanwhile (the gate after the lookup refuses then)
    return s ? { look: 'found', badPath: false, error: '', command: s.command, prefix: s.prefix } : { look: 'missing', badPath: false, error: '' }
  } catch (e) {
    return { look: 'error', badPath: false, error: errText(e) }
  }
}

interface CodeResult {
  exitCode: number | null
  timedOut: boolean
  startError: boolean
  stdout: string
  stderr: string
}

/** run a program with a deadline: exit code (null = killed / not started), output kept in memory only */
function runCode(file: string, args: string[], ms: number): Promise<CodeResult> {
  return new Promise((resolve) => {
    let done = false
    let p: ChildProcess | undefined
    const finish = (r: CodeResult): void => {
      if (done) return
      done = true
      clearTimeout(hard)
      resolve(r)
    }
    const hard = setTimeout(() => {
      try {
        p?.kill()
      } catch {
        /* gone */
      }
      finish({ exitCode: null, timedOut: true, startError: false, stdout: '', stderr: '' })
    }, ms + 1000)
    try {
      p = execFile(
        file,
        args,
        { timeout: ms, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024, cwd: homedir(), env: cleanEnv(process.env) as NodeJS.ProcessEnv, shell: false },
        (err, stdout, stderr) => {
          const e = err as (Error & { code?: unknown; killed?: boolean }) | null
          const out = { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
          if (!e) return finish({ exitCode: 0, timedOut: false, startError: false, ...out })
          finish({
            exitCode: typeof e.code === 'number' && !e.killed ? e.code : null,
            timedOut: !!e.killed,
            startError: typeof e.code === 'string',
            ...out
          })
        }
      )
    } catch {
      finish({ exitCode: null, timedOut: false, startError: true, stdout: '', stderr: '' })
    }
  })
}

/** official sign-in status through the program's own status command. The output is not kept. */
async function loginOf(tool: CliTool, l: Look): Promise<CliLogin | null> {
  const args = CLI_SPECS[tool].statusArgs
  if (!args || !l.command) return null
  const r = await runCode(l.command, [...(l.prefix ?? []), ...args], STATUS_TIMEOUT_MS)
  if (tool === 'claude') return r.startError ? 'unknown' : parseClaudeAuth(r.stdout, r.timedOut)
  if (tool === 'antigravity') return agyLogin(r)
  return codexLogin(r)
}

/** any trace of another install method? none / found / error (timeout, a failed check or too many PATH folders =
 *  error, never "none") */
async function otherInstall(tool: CliTool): Promise<{ other: CliOther; error: string }> {
  const ps = powershellExe()
  if (!ps) return { other: 'error', error: say('err.noPowershell') }
  const started = Date.now()
  const r = await runQuick(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(PATH_READ_SCRIPT)], OTHER_TIMEOUT_MS, homedir())
  if (!r.ok) return { other: 'error', error: say(r.timedOut ? 'err.timeout' : 'err.pathRead') }
  const pv = parsePathJson(r.stdout)
  if (!pv) return { other: 'error', error: say('err.pathRead') }
  const t = otherInstallTargets(tool, process.env, [process.env.PATH ?? '', pv.user, pv.machine])
  if (t.tooMany) return { other: 'error', error: say('err.pathTooMany', { max: String(MAX_PATH_DIRS) }) }
  const exists = async (f: string): Promise<boolean> => {
    try {
      const s = await stat(f)
      return s.isFile()
    } catch (e) {
      if (fsErrorKind((e as { code?: unknown }).code) === 'none') return false
      throw e
    }
  }
  const winget = async (): Promise<boolean> => {
    if (!t.wingetDir) return false
    try {
      return (await readdir(t.wingetDir)).some((n) => wingetMatch(n, t.wingetPrefix))
    } catch (e) {
      if (fsErrorKind((e as { code?: unknown }).code) === 'none') return false
      throw e
    }
  }
  const left = Math.max(1000, OTHER_TIMEOUT_MS - (Date.now() - started))
  let timer: NodeJS.Timeout | undefined
  try {
    const hits = await Promise.race([
      Promise.all([...t.files.map(exists), winget()]),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(say('err.timeout'))), left)
      })
    ])
    return { other: hits.some(Boolean) ? 'found' : 'none', error: '' }
  } catch (e) {
    return { other: 'error', error: errText(e) }
  } finally {
    clearTimeout(timer)
  }
}

// ---------- the window ----------

async function onExit(tool: CliTool, mode: CliMode, launchFailed: boolean, error = '', signedIn = false): Promise<void> {
  try {
    // the sign-in command ended with 0 in the window: the only thing (besides a newer successful run) that clears the mark
    if (signedIn) saveAuth(applyLoginWindow(loadAuth(), tool, Date.now()))
    setState(tool, 'checking', mode)
    const allowed = !gateNow(tool)
    const l = allowed ? await look(tool, mode === 'install') : { look: 'missing' as const, badPath: false, error: '' }
    const r = afterExit({ mode, allowed: !gateNow(tool), look: l.look, launchFailed, badPath: l.badPath })
    if (r.kind === 'off') {
      const c = checkedStatus({ tool, enabled: agyAllowed(), termsAccepted: termsAccepted(), look: 'missing', badPath: false, login: null })
      setState(tool, c.status, null, c.reason)
    } else if (r.kind === 'found') {
      // closing the window is never a sign-in by itself: ask the program again
      const m = withMark(tool, { status: foundStatus(tool, await loginOf(tool, l)) })
      setState(tool, m.status, mode, m.reason)
    } else setState(tool, 'failed', mode, r.reason, r.reason === 'lookup' ? l.error : error)
  } catch (e) {
    setState(tool, 'failed', mode, 'lookup', errText(e))
  } finally {
    releaseLock(tool)
  }
}

/** Opens the window. Returns '' when it started, else the error (the state is already set then). stamp = the
 *  settings path the judgement was made with: changed since = refused (the caller looks again). */
function openWindow(tool: CliTool, mode: CliMode, l: Look, stamp: string): { error: string; pathChanged?: boolean } {
  const ps = powershellExe()
  if (!ps) return { error: setState(tool, 'failed', mode, 'spawn', say('err.noPowershell')).message }
  const put: Record<string, string> = {}
  if (mode === 'login') {
    // the login window starts the program main found itself (read as a value by the fixed script, never as code)
    if (!l.command) return { error: setState(tool, 'failed', mode, 'needInstall').message }
    put[CLI_EXE_ENV] = l.command
    if (l.prefix?.[0]) put[CLI_ARG_ENV] = l.prefix[0]
  }
  // last checks right before the spawn (no await from here on)
  const g = gateNow(tool)
  if (g) return { error: stopped(tool, g) }
  if (stampOf(tool) !== stamp) return { error: setState(tool, 'failed', mode, 'lookup', say('refuse.pathChanged')).message, pathChanged: true }
  const env = cleanEnv(process.env, put) as NodeJS.ProcessEnv
  let p: ChildProcess
  try {
    // the launcher has no window of its own (it only opens the visible one and waits, see ./setupCore.ts)
    p = spawn(ps, launcherArgs(tool, mode), { shell: false, windowsHide: true, stdio: 'ignore', cwd: homedir(), env })
  } catch (e) {
    return { error: setState(tool, 'failed', mode, 'spawn', errText(e)).message }
  }
  let ended = false
  const end = (failed: boolean, error = '', signedIn = false): void => {
    if (ended) return
    ended = true
    void onExit(tool, mode, failed, error, signedIn)
  }
  p.once('error', (e) => end(true, errText(e)))
  // 0 and the sign-in success code are a normal close of the window (3 = Start-Process failed, 4 = waiting failed, null = killed)
  p.once('exit', (code, signal) => end(launcherFailed(code), launcherFailed(code) ? say('err.exitCode', { code: String(code ?? signal ?? '?') }) : '', loginWindowOk(code)))
  setState(tool, 'open', mode)
  return { error: '' }
}

/** Antigravity switched off / terms gone while looking: its off state, the refusal text back */
function stopped(tool: CliTool, key: string): string {
  const c = checkedStatus({ tool, enabled: agyAllowed(), termsAccepted: termsAccepted(), look: 'missing', badPath: false, login: null })
  setState(tool, c.status, null, c.reason)
  return cliText()[key] ?? key
}

/** cc:cliSetup */
export async function startCliSetup(req: unknown): Promise<{ ok: boolean; error?: string; state: CcCliSetupState }> {
  const { tool, mode } = parseSetupReq(req)
  const gate = startGate(tool, { enabled: agyAllowed(), termsAccepted: termsAccepted(), busy: lock.holder() !== null })
  if (gate || !lock.take(tool)) {
    const key = gate ?? 'refuse.busy'
    return { ok: false, error: cliText()[key] ?? key, state: cur(tool) }
  }
  // taken before the first await: a second click (any tool) is refused from here on
  gen[tool]++
  let keep = false
  let lookAgain = false
  try {
    setState(tool, 'checking', null)
    // the whole judgement is made again when the settings path changed while it ran (cc:setExePath)
    const j = await judgeFresh(
      () => stampOf(tool),
      async (): Promise<{ l: Look; plan: CliPlan; error: string }> => {
        const l = await look(tool)
        let plan = planStart({ mode, look: l.look, badPath: l.badPath })
        let error = l.error
        if (plan.kind === 'checkOther' && !gateNow(tool)) {
          const o = await otherInstall(tool)
          plan = planStart({ mode, look: l.look, badPath: l.badPath, other: o.other })
          error = o.error
        }
        return { l, plan, error }
      }
    )
    const g = gateNow(tool)
    if (g) return { ok: false, error: stopped(tool, g), state: cur(tool) }
    if (!j.fresh) {
      lookAgain = true
      const s = setState(tool, 'failed', mode, 'lookup', say('refuse.pathChanged'))
      return { ok: false, error: s.message, state: s }
    }
    const { l, plan, error } = j.value
    if (plan.kind === 'skip') {
      const m = withMark(tool, { status: foundStatus(tool, await loginOf(tool, l)), reason: 'skipped' })
      const s = setState(tool, m.status, null, m.reason)
      return { ok: true, state: s }
    }
    if (plan.kind === 'fail' || plan.kind === 'checkOther') {
      const s = setState(tool, 'failed', mode, plan.kind === 'fail' ? plan.reason : 'otherUnknown', error)
      return { ok: false, error: s.message, state: s }
    }
    const o = openWindow(tool, plan.mode, l, j.stamp)
    keep = !o.error
    lookAgain = !!o.pathChanged
    return o.error ? { ok: false, error: o.error, state: cur(tool) } : { ok: true, state: cur(tool) }
  } catch (e) {
    const s = setState(tool, 'failed', mode, 'lookup', errText(e))
    return { ok: false, error: s.message, state: s }
  } finally {
    if (!keep) releaseLock(tool)
    // refused because the path changed: read the state again with the new path (never opens a window)
    if (lookAgain) void refreshTool(tool)
  }
}

/** one background check of a tool (settings screen opened): never opens a window */
async function refreshTool(tool: CliTool): Promise<void> {
  if (refreshing.has(tool) || lock.holder() === tool) return
  const g = gateNow(tool)
  if (g) {
    if (states[tool].status !== 'off' || states[tool].at === 0) stopped(tool, g)
    return
  }
  refreshing.add(tool)
  const g0 = gen[tool]
  try {
    setState(tool, 'checking', null)
    const l = await look(tool)
    const login = l.look === 'found' ? await loginOf(tool, l) : null
    if (gen[tool] !== g0 || lock.holder() === tool) return // a request started meanwhile: its result stands
    const c = withMark(tool, checkedStatus({ tool, enabled: agyAllowed(), termsAccepted: termsAccepted(), look: l.look, badPath: l.badPath, login }))
    setState(tool, c.status, null, c.reason, c.reason === 'lookup' ? l.error : '')
  } catch (e) {
    if (gen[tool] === g0 && lock.holder() !== tool) setState(tool, 'failed', null, 'lookup', errText(e))
  } finally {
    refreshing.delete(tool)
  }
}

/** cc:cliSetupInfo. tool = only that program is looked up / asked (the others are returned as they are). */
export function cliSetupInfo(req: unknown): CcCliSetupInfo {
  const { refresh, tool: only } = parseInfoReq(req)
  for (const tool of CLI_TOOLS) {
    const g = gateNow(tool)
    // Antigravity off: shown as off at once, nothing looked up (an open window still finishes in onExit)
    if (g) {
      if (lock.holder() !== tool && (states[tool].status !== 'off' || states[tool].at === 0)) stopped(tool, g)
    } else if ((only === null || only === tool) && (refresh || states[tool].at === 0 || states[tool].status === 'off')) void refreshTool(tool)
  }
  return {
    tools: { claude: cur('claude'), codex: cur('codex'), antigravity: cur('antigravity') },
    busy: lock.holder(),
    agy: { enabled: agyAllowed(), termsAccepted: termsAccepted() },
    text: cliText()
  }
}

/** invoke handler for the app's main window top frame only (the mini window / quick ask / a sub frame never) */
function handleMain<K extends InvokeChannel>(channel: K, fn: (req: InvokeReq<K>) => InvokeRes<K> | Promise<InvokeRes<K>>): void {
  ipcMain.handle(channel, (event, req: InvokeReq<K>) => {
    if (!fromAppTopFrame(event, getMainWindow())) throw new Error(`IPC ${channel} rejected: not the app window`)
    return fn(req)
  })
}

/** what ../claudeCode/index.ts does for the moved channels (their behaviour is unchanged) */
export interface CliSetupDeps {
  /** save one program's settings path ('' = auto; validation inside, throws a Korean message) and return its status */
  setExePath: (path: string, tool: CliTool) => CcStatus | Promise<CcStatus>
  /** the Antigravity switch (kills its runs when off) */
  setAgyEnabled: (enabled: boolean) => void
}

/** cc:setExePath engine: missing = claude (as before), anything else unknown = refused */
function exePathTool(v: unknown): CliTool {
  if (v === undefined || v === null) return 'claude'
  if (!CLI_TOOLS.includes(v as CliTool)) throw new Error('알 수 없는 엔진')
  return v as CliTool
}

export function registerCliSetupIpc(deps: CliSetupDeps): void {
  hubEvents.on('cli:run-outcome', onRunOutcome)
  handleMain(CcChannels.cliSetup, (req) => startCliSetup(req))
  handleMain(CcChannels.cliSetupInfo, (req) => cliSetupInfo(req))
  handleMain(CcChannels.setExePath, async (req) => {
    const path = typeof req?.path === 'string' ? req.path : ''
    const tool = exePathTool(req?.engine)
    // before AND after: a judgement running across the save (also a failed one) is thrown away
    pathChanges[tool]++
    try {
      return await deps.setExePath(path, tool)
    } finally {
      pathChanges[tool]++
    }
  })
  handleMain(CcChannels.setAgyEnabled, (req) => {
    if (typeof req?.enabled !== 'boolean') throw new Error('잘못된 값')
    deps.setAgyEnabled(req.enabled)
    return { enabled: agyAllowed() }
  })
  // [설치하고 켜기] terms confirmed: record it, then the same switch path
  handleMain(CcChannels.agyAcceptTerms, () => {
    recordAgyTerms()
    deps.setAgyEnabled(true)
    return agyInfo()
  })
}

// ---------- cc:agyEnabled / cc:agyAcceptTerms answer (the terms dialog) ----------

export function agyInfo(): CcAgyInfo {
  const cfg = agyConfig()
  return { enabled: agyAllowed(), termsAccepted: termsAccepted(), terms: cfg.terms, text: cfg.text }
}

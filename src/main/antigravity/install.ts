// [cc/antigravity] [설치하고 켜기]: opens ONE visible PowerShell window that runs Google's official agy installer
// (fixed address in ./installCore.ts) and then the agy sign-in, only after the person pressed the button AND
// confirmed the terms (settings antigravity.enabled AND antigravity.termsAcceptedAt). The renderer sends a mode
// ('install' | 'login') and nothing else. The state lives here only; screens get it from cc:agyEnabled /
// cc:agyInstall and the cc:agyInstallEvent.
//
// Never: reading ~/.gemini or any sign-in data, checking whether the person is signed in, a hidden install, any
// "run without asking" option. The window is the person's: closing it is how they say "done"; quitting the app
// leaves it alone.
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { CcChannels, type CcAgyInfo, type CcAgyInstallState } from '../../shared/ipc'
import defaults from '../../../config/antigravity.default.json'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { agyAllowed, agySpawn, configuredAgyPath, getAgyStatus, resetAgyCache } from './exe'
import {
  AGY_ARG_ENV,
  AGY_EXE_ENV,
  afterExit,
  cleanEnv,
  fill,
  launcherArgs,
  launcherFailed,
  mergeAgyConfig,
  parseInstallReq,
  planStart,
  spawnGate,
  startGate,
  stateTextKey,
  termsOk,
  type AgyConfig,
  type AgyInstallMode,
  type AgyLook,
  type AgyInstallPhase,
  type AgyInstallReason
} from './installCore'

const USER_FILE_MAX = 64 * 1024

/** read on every use, so a hand edit applies without a restart; missing or broken = the defaults */
export function agyConfig(): AgyConfig {
  let user: unknown = null
  try {
    const p = join(app.getPath('userData'), 'antigravity.user.json')
    if (statSync(p).size <= USER_FILE_MAX) user = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    user = null
  }
  return mergeAgyConfig(defaults, user)
}

function termsAccepted(): boolean {
  return termsOk((settings().get('antigravity') as { termsAcceptedAt?: unknown } | undefined)?.termsAcceptedAt)
}

/** The person confirmed the terms dialog (the caller turns Antigravity on right after). */
export function recordAgyTerms(): void {
  settings().set('antigravity.termsAcceptedAt', new Date().toISOString())
}

let state: CcAgyInstallState = { phase: 'idle', mode: null, message: '', at: 0 }
/** the launcher of the open window (at most one) */
let child: ChildProcess | null = null

function setState(phase: AgyInstallPhase, mode: AgyInstallMode | null, reason?: AgyInstallReason, error = ''): void {
  const key = stateTextKey(phase, mode, reason)
  const message = key ? fill(agyConfig().text[key] ?? '', { error }).trim() : ''
  state = { phase, mode, ...(reason ? { reason } : {}), message, at: Date.now() }
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:agyInstallEvent', state)
}

export function agyInfo(): CcAgyInfo {
  const cfg = agyConfig()
  // switched off after a window: nothing to show any more (an open window still finishes in onExit)
  const install = !agyAllowed() && !child ? { phase: 'idle' as const, mode: null, message: '', at: state.at } : state
  return { enabled: agyAllowed(), termsAccepted: termsAccepted(), install, terms: cfg.terms, text: cfg.text }
}

/** found / really missing / the lookup itself threw (an error must never open the installer) */
async function look(): Promise<{ look: AgyLook; error: string }> {
  resetAgyCache() // a miss is not cached anyway; this also drops a lookup that is still running
  try {
    return { look: (await getAgyStatus()).found ? 'found' : 'missing', error: '' }
  } catch (e) {
    return { look: 'error', error: errText(e) }
  }
}

const errText = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200)

/** stop text key when the start must not go on any more (switched off / terms gone), else null */
function gateNow(): string | null {
  return spawnGate({ enabled: agyAllowed(), termsAccepted: termsAccepted() })
}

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

async function onExit(mode: AgyInstallMode, launchFailed: boolean, error = ''): Promise<void> {
  child = null
  setState('checking', mode)
  const l = agyAllowed() ? await look() : { look: 'missing' as const, error: '' }
  const configured = configuredAgyPath()
  const r = afterExit({
    mode,
    allowed: agyAllowed(),
    look: l.look,
    launchFailed,
    configuredPath: configured,
    configuredExists: !!configured && isFile(configured)
  })
  setState(r.phase, r.phase === 'idle' ? null : mode, r.reason, r.reason === 'lookup' ? l.error : error)
}

/** Stops before a spawn: back to idle with the refusal text (no window). */
function stopped(key: string): string {
  setState('idle', null)
  return agyConfig().text[key] ?? key
}

/** Opens the window. Returns '' when it started, else the error (the state is already 'failed' / 'idle' then). */
async function openWindow(mode: AgyInstallMode): Promise<string> {
  const ps = powershellExe()
  if (!ps) {
    setState('failed', mode, 'spawn', 'powershell.exe 를 찾지 못했어요.')
    return state.message
  }
  const put: Record<string, string> = {}
  if (mode === 'login') {
    // the login window starts the agy main found itself (read as a value by the fixed script, never as code).
    // No agy here = stop; a login request never turns into the internet installer.
    let s: Awaited<ReturnType<typeof agySpawn>>
    try {
      s = await agySpawn()
    } catch (e) {
      setState('failed', mode, 'lookup', errText(e))
      return state.message
    }
    const g = gateNow()
    if (g) return stopped(g)
    if (!s) {
      setState('failed', mode, 'needInstall')
      return state.message
    }
    put[AGY_EXE_ENV] = s.command
    if (s.prefix[0]) put[AGY_ARG_ENV] = s.prefix[0]
  }
  // last check right before the spawn (no await from here on): still on and the terms still accepted
  const g = gateNow()
  if (g) return stopped(g)
  const env = cleanEnv(process.env, put) as NodeJS.ProcessEnv
  let p: ChildProcess
  try {
    // the launcher has no window of its own (it only opens the visible one and waits, see ./installCore.ts)
    p = spawn(ps, launcherArgs(mode), { shell: false, windowsHide: true, stdio: 'ignore', cwd: homedir(), env })
  } catch (e) {
    setState('failed', mode, 'spawn', errText(e))
    return state.message
  }
  child = p
  let ended = false
  const end = (launchFailed: boolean, error = ''): void => {
    if (ended) return
    ended = true
    void onExit(mode, launchFailed, error)
  }
  p.once('error', (e) => end(true, errText(e)))
  // only 0 is a normal close of the window (3 = Start-Process failed, 4 = waiting failed, null = killed)
  p.once('exit', (code, signal) => end(launcherFailed(code), launcherFailed(code) ? `(종료 코드 ${code ?? signal ?? '?'})` : ''))
  setState('open', mode)
  return ''
}

/** cc:agyInstall */
export async function startAgyInstall(req: unknown): Promise<{ ok: boolean; error?: string; state: CcAgyInstallState }> {
  const mode = parseInstallReq(req)
  const gate = startGate({ enabled: agyAllowed(), termsAccepted: termsAccepted(), busy: !!child || state.phase === 'checking' })
  if (gate) return { ok: false, error: agyConfig().text[gate] ?? gate, state }
  setState('checking', null)
  const l = await look()
  // switched off (or terms gone) while looking
  const g = gateNow()
  if (g) return { ok: false, error: stopped(g), state }
  const plan = planStart(mode, l.look)
  if (!plan.open) {
    if (plan.phase === 'done') {
      setState('done', null, plan.reason)
      return { ok: true, state }
    }
    setState('failed', mode, plan.reason, l.error)
    return { ok: false, error: state.message, state }
  }
  const error = await openWindow(plan.mode)
  return error ? { ok: false, error, state } : { ok: true, state }
}

export function registerAgyInstallIpc(): void {
  handle(CcChannels.agyInstall, (req) => startAgyInstall(req))
}

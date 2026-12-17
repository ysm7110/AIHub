// [update] In-memory status shown by the badge / panel, and the log of the running update.
import type { UpdateRun, UpdateStatus } from '../../shared/ipc'
import { getMainWindow } from '../windows/mainWindow'
import { getBuildInfo } from './buildInfo'
import { effectiveSourceDir } from './source'

export const IDLE_RUN: UpdateRun = { phase: 'idle', steps: [], message: '', readyToInstall: false }

let status: UpdateStatus | null = null
const log: string[] = []
const LOG_MAX = 1000

function initial(): UpdateStatus {
  const src = effectiveSourceDir()
  const build = getBuildInfo()
  return {
    build,
    sourceDir: src.dir,
    sourceDirCustom: src.custom,
    kind: 'unchecked',
    reason: '',
    checkedAt: null,
    headShort: '',
    commits: [],
    behind: 0,
    ahead: 0,
    run: IDLE_RUN,
    release: null,
    opening: false,
    openError: ''
  }
}

export function getStatus(): UpdateStatus {
  if (!status) status = initial()
  return status
}

export function send(channel: 'update:status' | 'update:log', payload: unknown): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload)
}

export function patchStatus(p: Partial<UpdateStatus>): UpdateStatus {
  status = { ...getStatus(), ...p }
  send('update:status', status)
  return status
}

export function patchRun(p: Partial<UpdateRun>): void {
  patchStatus({ run: { ...getStatus().run, ...p } })
}

export function getLog(): string[] {
  return log
}
export function clearLog(): void {
  log.length = 0
}

let pending: string[] = []
let timer: NodeJS.Timeout | null = null
export function pushLog(line: string): void {
  const l = line.slice(0, 600)
  log.push(l)
  if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
  pending.push(l)
  timer ??= setTimeout(flushLog, 100)
}
export function flushLog(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!pending.length) return
  const lines = pending
  pending = []
  send('update:log', { lines })
}

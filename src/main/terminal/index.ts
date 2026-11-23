// [terminal] pty sessions (node-pty). Only the app UI window may call these channels (handle() checks the
// sender); website views have a different preload and are never trusted. The renderer can pick a shell id
// and a folder, never an executable path.
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { spawn, type IPty } from '@lydell/node-pty'
import { TerminalChannels, type EventChannel, type EventMap } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { latestEnv, mergeEnv } from './env'
import { listShells, resolveShell } from './shells'

const MAX_SESSIONS = 10
const FLUSH_MS = 16
const MAX_WRITE = 1_000_000

interface Session {
  pty: IPty
  buf: string
  timer: NodeJS.Timeout | null
  closed: boolean
}

const sessions = new Map<string, Session>()

function send<K extends EventChannel>(channel: K, payload: EventMap[K]): void {
  const w = getMainWindow()
  if (w && !w.isDestroyed()) w.webContents.send(channel, payload)
}

function flush(id: string, s: Session): void {
  if (s.timer) clearTimeout(s.timer)
  s.timer = null
  if (!s.buf) return
  const data = s.buf
  s.buf = ''
  send('terminal:data', { id, data })
}

const clampInt = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback

function safeCwd(cwd: unknown): string {
  if (typeof cwd === 'string' && cwd) {
    try {
      if (existsSync(cwd) && statSync(cwd).isDirectory()) return cwd
    } catch {
      /* fall through to home */
    }
  }
  return homedir()
}

async function ptyEnv(): Promise<Record<string, string>> {
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    // Do not leak Electron / profile internals into the user's shell
    if (v === undefined || k.startsWith('ELECTRON_') || k.startsWith('AIHUB_')) continue
    base[k] = v
  }
  // Programs installed after AI Hub started (new PATH entries) show up in a new / restarted terminal
  const env = mergeEnv(base, await latestEnv())
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'AIHub'
  return env
}

function kill(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  s.closed = true // no exit event for a session the UI itself closed
  sessions.delete(id)
  if (s.timer) clearTimeout(s.timer)
  try {
    s.pty.kill()
  } catch {
    /* already gone */
  }
}

export function killAllTerminals(): void {
  for (const id of [...sessions.keys()]) kill(id)
}

export function registerTerminalIpc(): void {
  handle(TerminalChannels.shells, () => listShells().map(({ id, label }) => ({ id, label })))

  handle(TerminalChannels.create, async (req) => {
    if (sessions.size >= MAX_SESSIONS) throw new Error(`터미널은 최대 ${MAX_SESSIONS}개까지 열 수 있어요.`)
    const sh = resolveShell(req?.shell)
    const cwd = safeCwd(req?.cwd)
    const cols = clampInt(req?.cols, 2, 1000, 80)
    const rows = clampInt(req?.rows, 1, 500, 24)
    const env = await ptyEnv()
    if (sessions.size >= MAX_SESSIONS) throw new Error(`터미널은 최대 ${MAX_SESSIONS}개까지 열 수 있어요.`)
    const id = randomUUID()
    const pty = spawn(sh.file, sh.args, { name: 'xterm-256color', cols, rows, cwd, env })
    const session: Session = { pty, buf: '', timer: null, closed: false }
    sessions.set(id, session)

    pty.onData((data) => {
      if (session.closed) return
      session.buf += data
      if (!session.timer) session.timer = setTimeout(() => flush(id, session), FLUSH_MS)
    })
    pty.onExit(({ exitCode }) => {
      if (session.closed) return
      flush(id, session)
      session.closed = true
      sessions.delete(id)
      send('terminal:exit', { id, code: exitCode })
    })
    return { id, shell: sh.id, cwd }
  })

  handle(TerminalChannels.write, ({ id, data }) => {
    const s = sessions.get(id)
    if (!s || typeof data !== 'string' || data.length > MAX_WRITE) return
    try {
      s.pty.write(data)
    } catch {
      /* exited */
    }
  })

  handle(TerminalChannels.resize, ({ id, cols, rows }) => {
    const s = sessions.get(id)
    if (!s) return
    try {
      s.pty.resize(clampInt(cols, 2, 1000, 80), clampInt(rows, 1, 500, 24))
    } catch {
      /* exited */
    }
  })

  handle(TerminalChannels.kill, ({ id }) => kill(id))
}

/** A reload / navigation of the app UI loses its xterm views: end their sessions so no shell is orphaned. */
export function initTerminal(win: BrowserWindow): void {
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) killAllTerminals()
  })
  win.on('closed', killAllTerminals)
}

export function disposeTerminal(): void {
  killAllTerminals()
}

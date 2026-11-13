// [update] Runs FIXED commands with an argument array (never a shell string). Nothing here takes text from the renderer.
import { spawn, type ChildProcess } from 'node:child_process'

export interface ProcResult {
  code: number | null
  /** stdout + stderr */
  out: string
  /** spawn failed (e.g. git not installed) */
  spawnError?: string
  timedOut?: boolean
}

interface ProcOpts {
  cwd: string
  timeoutMs?: number
  /** called for each output line (progress log) */
  onLine?: (line: string) => void
  /** called once with the child so the caller can cancel it */
  onChild?: (child: ChildProcess) => void
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_PAGER: 'cat' }
  // The dev app is started by npm/electron-vite: those variables would leak into npm install / dist.
  delete e.ELECTRON_RUN_AS_NODE
  delete e.NODE_ENV
  return e
}

export function runProc(cmd: string, args: string[], opts: ProcOpts): Promise<ProcResult> {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    let timedOut = false
    let child: ChildProcess
    const finish = (r: ProcResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: env(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      return resolve({ code: null, out: '', spawnError: (e as Error).message })
    }
    opts.onChild?.(child)
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          killTree(child)
        }, opts.timeoutMs)
      : undefined
    const rest = { o: '', e: '' }
    const feed = (key: 'o' | 'e', chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      out += text
      if (!opts.onLine) return
      const parts = (rest[key] + text).split(/\r\n|\n|\r/)
      rest[key] = parts.pop() ?? ''
      for (const p of parts) {
        const line = p.replace(ANSI, '').trimEnd()
        if (line) opts.onLine(line)
      }
    }
    child.stdout?.on('data', (c: Buffer) => feed('o', c))
    child.stderr?.on('data', (c: Buffer) => feed('e', c))
    child.on('error', (e) => finish({ code: null, out, spawnError: e.message }))
    child.on('close', (code) => {
      for (const k of ['o', 'e'] as const) {
        const line = rest[k].replace(ANSI, '').trimEnd()
        if (line) opts.onLine?.(line)
      }
      finish({ code, out: out.replace(ANSI, ''), timedOut })
    })
  })
}

export const git = (cwd: string, args: string[], extra: Partial<ProcOpts> = {}): Promise<ProcResult> =>
  runProc('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeoutMs: 30_000, ...extra })

/** npm is a .cmd file: Node refuses to start .cmd files directly, so it goes through cmd.exe. The arguments are constants. */
export const npm = (cwd: string, args: ('install' | 'run' | 'dist' | '--version')[], extra: Partial<ProcOpts> = {}): Promise<ProcResult> =>
  runProc(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], { cwd, ...extra })

/** Stops a child and everything it started (npm -> node -> electron-builder). */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return
  try {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
  } catch {
    child.kill()
  }
}

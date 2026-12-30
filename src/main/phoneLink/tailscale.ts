// [phoneLink] Runs the user's installed tailscale.exe: reads its state and holds ONE foreground `serve` as a child process.
// Never `--bg` and never `funnel`. Tailscale itself removes a foreground serve when its command ends. Node puts a child that is not
// `detached` into a Windows job that ends with this process, so a killed AI Hub takes the command along (seen in scripts/phone-link.test.mjs).
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { leadsTo, parseJson, parseWho, slot443, type Slot, type Who } from './tailscaleCore'
import { T } from './text'

/** The one place its installer uses (administrators only). PATH is never searched. */
const EXE = 'C:\\Program Files\\Tailscale\\tailscale.exe'
const READ_MS = 10_000
const READY_MS = 20_000
const GONE_MS = 5000
const STEP_MS = 300

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** nothing of the app's own environment that Tailscale does not need */
function env(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const k of ['SystemRoot', 'SystemDrive', 'windir', 'ProgramData', 'ProgramFiles', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) {
    if (process.env[k] !== undefined) out[k] = process.env[k]
  }
  return out
}

/** why a slot is not usable */
export const slotError = (s: Slot): string => (s === 'unread' ? T.unread : s === 'beside' ? T.beside : T.taken)

export interface Serving {
  /** null = it is up (checked in Tailscale's own state), else why not */
  ready: Promise<string | null>
  /** the command ended, for whatever reason */
  ended: Promise<void>
  /** at once, also while the app quits */
  stop: () => void
  /** After stop(): the command has really ended AND Tailscale's own state leads nowhere to our port any more. false = not seen in time */
  gone: () => Promise<boolean>
}

export class Tailscale {
  private file: string
  private pre: string[]
  private goneMs: number

  /** tests only: another program instead of tailscale.exe */
  constructor(file = EXE, pre: string[] = [], goneMs = GONE_MS) {
    this.file = file
    this.pre = pre
    this.goneMs = goneMs
  }

  /** null = did not answer */
  private read(args: string[]): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(
        this.file,
        [...this.pre, ...args],
        { timeout: READ_MS, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: env() },
        (e, out) => resolve(e ? null : out)
      )
    })
  }

  async who(): Promise<Who> {
    if (!existsSync(this.file)) return { ok: false, error: T.noTailscale }
    const out = await this.read(['status', '--json', '--peers=false'])
    return out === null ? { ok: false, error: T.noAnswer } : parseWho(parseJson(out))
  }

  async slot(host: string, port: number): Promise<Slot> {
    const out = await this.read(['serve', 'status', '--json'])
    return out === null ? 'unread' : slot443(parseJson(out), host, port)
  }

  /** Only after slot() said 'free'. Tailscale also refuses a second listener on the port by itself. */
  serve(host: string, port: number): Serving {
    let over = false
    let child: ChildProcess | null = null
    let end = (): void => undefined
    const ended = new Promise<void>((r) => (end = r))
    const finish = (): void => {
      over = true
      end()
    }
    const stop = (): void => {
      try {
        child?.kill()
      } catch {
        /* already gone */
      }
    }
    try {
      child = spawn(this.file, [...this.pre, 'serve', '--bg=false', '--https=443', `http://127.0.0.1:${port}`], {
        windowsHide: true,
        detached: false, // needed: see the head of this file
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'], // no input: a question from it is never answered
        env: env()
      })
      // 'error' also comes when ending it failed: a command that has started is over only when it exits
      const { pid } = child
      child.on('error', (e) => {
        console.warn('[phoneLink] tailscale:', (e as NodeJS.ErrnoException).code ?? e.message)
        if (pid === undefined) finish()
      })
      child.once('exit', finish)
      child.stdout?.resume()
      let said = ''
      child.stderr?.on('data', (b: Buffer) => {
        if (said.length < 500) console.warn('[phoneLink] tailscale serve:', (said += b.toString('utf8')).slice(0, 500))
      })
    } catch {
      finish()
    }
    const ready = (async (): Promise<string | null> => {
      for (const until = Date.now() + READY_MS; Date.now() < until && !over; ) {
        const s = await this.slot(host, port)
        if (over) break
        if (s === 'ours') return null
        if (s === 'taken' || s === 'beside') {
          stop()
          return slotError(s)
        }
        await Promise.race([sleep(STEP_MS), ended])
      }
      stop()
      return T.serveFailed
    })()
    return {
      ready,
      ended,
      stop,
      gone: () => {
        if (!over) stop() // again, in case it did not work the first time
        return this.gone(ended, () => over, port)
      }
    }
  }

  private async gone(ended: Promise<void>, over: () => boolean, port: number): Promise<boolean> {
    const until = Date.now() + this.goneMs
    await Promise.race([ended, sleep(this.goneMs)])
    while (over()) {
      const out = await this.read(['serve', 'status', '--json'])
      if (out !== null && leadsTo(parseJson(out), port) === false) return true
      if (Date.now() > until) break
      await sleep(STEP_MS)
    }
    return false
  }
}

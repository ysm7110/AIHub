// [cc/ext] 도우미와 부딪히지 않기: a helper that may edit files (ask_claude / ask_codex, 수정 맡기기) and a change of a Unity
// project whose folder overlaps never go on at the same time (docs/plans/2026-12-28-external-tools-2b.md).
//  - resources/aihub-agents-mcp.cjs asks here right before it starts such a helper: its own local pipe (nothing to do with the
//    tickets of ./pipe.ts), one connection per helper call. All it can do is reserve "a helper edits this room's folder" and
//    give it back. The address is in rooms.live.json. What is asked about is looked up here; an answer never allows more than
//    what the room's run already had.
//  - both sides are decided here in one step without waiting: a change on its way (./hub.ts changing) refuses the helper, a
//    reservation refuses the change (./hub.ts check)
//  - given back when the helper is really gone, never because time passed. Only in memory: nothing is left after a restart
//   script -> app: ask{room, run, helper, by}  pid{pid}  free{}      app -> script: ok{}  no{why}  stop{}
//  by = the script's own process. free without a pid = the helper was never started. The app asks to stop and keeps listening: what
//  the script still has to say (which process it had just started) is never cut off.
// No electron here; what it must know comes in through the two bind functions (tested by scripts/helper-guard.test.mjs).
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { foldersOverlap } from '../codex/collabCore'
import { Lines } from './wire'

const HELLO_MS = 10_000
const MAX_CONNECTIONS = 32
const LINE_BYTES = 4096
/** how often it is looked whether a helper is still there */
const STEP_MS = 2000
/** without the connection the program behind a process number is asked for this often (another one may have got the number) */
const NAME_MS = 30_000
/** without its connection a helper is told to stop: still there after this = the person is told */
const STUCK_MS = 10_000

export interface HelperAsk {
  room: string
  run: string
  helper: 'claude' | 'codex'
  /** the process that asks */
  by: number
}
/** unity = a Unity change is on its way · busy = another room, or a helper that is not gone yet, may write there · permission =
 *  the room or this run may not (any more) · ended = no such run or helper · path = where the folder really lies is not known */
export type HelperNo = 'unity' | 'busy' | 'permission' | 'ended' | 'path'
/** '' = no helper · 'stuck' = one that should be over by now, but is not */
export type HelperHere = '' | 'busy' | 'stuck'

/** ../claudeCode/roomHelpers.ts. All synchronous. */
export interface RoomSide {
  /** folder = the room's, links resolved for certain; limitMs = a helper's own time limit */
  look: (a: HelperAsk) => { ok: true; folder: string; limitMs: number } | { ok: false; why: HelperNo }
  /** another running room may write in there */
  writer: (roomId: string, folder: string) => boolean
  /** the real folder, null = not known */
  real: (folder: string) => string | null
}
/** ./index.ts */
export interface UnitySide {
  /** the rooms with a change on its way in a project that `hits` */
  changing: (hits: (project: string) => boolean) => string[]
  /** what is shown for projects in or around `folder` is another thing now */
  changed: (folder: string) => void
}
export interface GuardOptions {
  stepMs?: number
  stuckMs?: number
  /** the program file's name of a process, '' = not known */
  name?: (pid: number) => Promise<string>
}

/** a process, and the name its program had when it was told of ('' = not known) */
interface Proc {
  pid: number
  name: string
}
interface Hold {
  runId: string
  folder: string
  /** over its time limit from here on */
  late: number
  /** the script, and the helper once it was started */
  by: Proc
  helper: Proc | null
  /** since when its connection is gone (0 = it is there) */
  lost: number
  stuck: boolean
  /** when its name was asked for last */
  asked: number
  sock: Socket
}

const isPid = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 2 ** 32
const ID_RE = /^[A-Za-z0-9-]{1,64}$/
type Msg = ({ t: 'ask' } & HelperAsk) | { t: 'pid'; pid: number } | { t: 'free' }
/** One line, or null when it is nothing we know (exact keys only). */
export function parseHelper(line: string): Msg | null {
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  const keys = Object.keys(o).sort().join()
  if (o.t === 'ask' && keys === 'by,helper,room,run,t' && isPid(o.by) && (o.helper === 'claude' || o.helper === 'codex') && typeof o.room === 'string' && typeof o.run === 'string' && ID_RE.test(o.room) && ID_RE.test(o.run)) {
    return { t: 'ask', room: o.room, run: o.run, helper: o.helper, by: o.by }
  }
  if (o.t === 'pid' && keys === 'pid,t' && isPid(o.pid)) return { t: 'pid', pid: o.pid }
  return o.t === 'free' && keys === 't' ? { t: 'free' } : null
}

/** surely not there any more */
const gone = (pid: number): boolean => {
  try {
    process.kill(pid, 0) // signal 0 only asks
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}
/** Whatever the file is called (a person may have chosen codex-v2.exe): only that it is still the same name counts. */
function programName(pid: number): Promise<string> {
  if (process.platform !== 'win32') return Promise.resolve('')
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe')
  return new Promise((ok) => {
    execFile(exe, ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10_000 }, (e, out) => {
      const name = e ? null : /^"([^"]+)","(\d+)"/m.exec(out)
      ok(name && name[2] === String(pid) ? name[1].toLowerCase() : '')
    })
  })
}

export class HelperGuard {
  readonly path: string
  private server: Server | null = null
  private ready: Promise<boolean> | null = null
  private up = false
  private closed = false
  private open = new Set<Socket>()
  private holds = new Set<Hold>()
  private timer: NodeJS.Timeout | undefined
  private rooms: RoomSide | null = null
  private unity: UnitySide | null = null
  private o: GuardOptions

  constructor(o: GuardOptions = {}) {
    this.o = o
    const name = `aihub-guard-${randomBytes(16).toString('hex')}`
    this.path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`)
  }
  bindRooms(r: RoomSide): void {
    this.rooms = r
  }
  bindUnity(u: UnitySide): void {
    this.unity = u
  }

  /** false = no helper may edit now (the script finds no address); tried again at the next call. Never throws. */
  start(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    return (this.ready ??= new Promise<boolean>((resolve) => {
      const server = createServer((s) => this.accept(s))
      server.maxConnections = MAX_CONNECTIONS
      server.on('error', () => {
        if (this.up) return
        this.ready = null
        resolve(false)
      })
      server.listen(this.path, () => {
        server.unref()
        this.server = server
        this.up = !this.closed
        if (this.closed) server.close()
        resolve(this.up)
      })
    }))
  }
  /** for rooms.live.json ('' = not there) */
  address(): string {
    return this.up ? this.path : ''
  }

  private hits(folder: string): (project: string) => boolean {
    return (project) => {
      const real = this.rooms?.real(project)
      return !real || foldersOverlap(folder, real) // not known = as if it did
    }
  }
  /** The rooms with a Unity change on its way in a project that overlaps `folder` (real). */
  changers(folder: string): string[] {
    return this.unity?.changing(this.hits(folder)) ?? []
  }
  /** Does a helper edit in or around this project? Asked before every Unity change, waits for nothing. */
  here(project: string): HelperHere {
    let out: HelperHere = ''
    for (const h of this.holds) {
      if (!this.hits(h.folder)(project)) continue
      if (h.stuck) return 'stuck'
      out = 'busy'
    }
    return out
  }

  /** Everything is looked at and the reservation made in one step. */
  private reserve(a: HelperAsk, sock: Socket): Hold | HelperNo {
    const r = this.rooms?.look(a)
    if (!r || this.closed) return 'ended'
    if (!r.ok) return r.why
    if (this.changers(r.folder).length) return 'unity'
    if ([...this.holds].some((h) => foldersOverlap(h.folder, r.folder)) || this.rooms?.writer(a.room, r.folder)) return 'busy'
    const h: Hold = { runId: a.run, folder: r.folder, late: Date.now() + r.limitMs + 60_000, by: this.proc(a.by), helper: null, lost: 0, stuck: false, asked: 0, sock }
    this.holds.add(h)
    this.timer ??= setInterval(() => this.look(), this.o.stepMs ?? STEP_MS).unref()
    this.changed(h)
    return h
  }
  private name(pid: number): Promise<string> {
    return (this.o.name ?? programName)(pid).catch(() => '')
  }
  private proc(pid: number): Proc {
    const p = { pid, name: '' }
    void this.name(pid).then((n) => (p.name = n))
    return p
  }
  private changed(h: Hold): void {
    try {
      this.unity?.changed(h.folder)
    } catch {
      /* only the screen */
    }
  }
  /** The connection stays: the script may not have seen yet that its helper ended, and a lost one means "stop it" there. */
  private drop(h: Hold): void {
    if (!this.holds.delete(h)) return
    if (!this.holds.size) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.changed(h)
  }
  /** Its connection is over: free when the helper is gone, else it is looked after. The script never said which one it is (nor
   *  that there is none): there may be one, so not before the script itself is gone, which ends its helper on Windows. */
  private over(h: Hold): void {
    if (gone((h.helper ?? h.by).pid)) this.drop(h)
    else h.lost ||= Date.now()
  }
  private look(): void {
    const now = Date.now()
    for (const h of [...this.holds]) {
      const p = h.helper ?? h.by
      if ((h.helper || h.lost) && gone(p.pid)) {
        this.drop(h)
        continue
      }
      const stuck = now >= h.late || (!!h.lost && now - h.lost >= (this.o.stuckMs ?? STUCK_MS))
      if (stuck && !h.stuck) {
        h.stuck = true
        this.changed(h)
      }
      if (!h.lost || now - h.asked < NAME_MS) continue
      h.asked = now
      // both names are known and differ: another program got the number. Else it may be the same, and stays
      void this.name(p.pid).then((n) => n && p.name && n !== p.name && this.drop(h))
    }
  }

  private accept(sock: Socket): void {
    if (this.closed) return void sock.destroy()
    this.open.add(sock)
    const lines = new Lines(LINE_BYTES)
    let hold: Hold | null = null
    const timer = setTimeout(() => !hold && sock.destroy(), HELLO_MS)
    sock.on('error', () => undefined)
    sock.on('close', () => {
      clearTimeout(timer)
      this.open.delete(sock)
      if (hold) this.over(hold)
    })
    sock.on('data', (chunk: Buffer) => {
      const got = lines.push(chunk)
      if (!got) return void sock.destroy()
      for (const line of got) {
        if (sock.destroyed) return
        const m = parseHelper(line)
        if (!m) return void sock.destroy()
        if (!hold) {
          if (m.t !== 'ask') return void sock.destroy()
          const r = this.reserve(m, sock)
          if (typeof r === 'string') return void sock.end(`${JSON.stringify({ t: 'no', why: r })}\n`)
          hold = r
          sock.write('{"t":"ok"}\n')
        } else if (m.t === 'pid' && !hold.helper) hold.helper = this.proc(m.pid)
        else if (m.t === 'free') {
          if (hold.helper) this.over(hold)
          else this.drop(hold)
          return void sock.destroy()
        } else return void sock.destroy()
      }
    })
  }

  /** The run is over: the script is told to stop its helper; the project is free when that is gone. */
  closeRun(runId: string): void {
    for (const h of this.holds) if (h.runId === runId && !h.sock.destroyed) h.sock.write('{"t":"stop"}\n')
  }
  dispose(): void {
    this.closed = true
    this.up = false
    for (const s of [...this.open]) s.destroy()
    clearInterval(this.timer)
    this.timer = undefined
    this.server?.close()
    this.server = null
  }
}

/** the app's one */
export const helperGuard = new HelperGuard()

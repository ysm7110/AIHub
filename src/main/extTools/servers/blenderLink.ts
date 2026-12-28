// [cc/ext] The Blender programs connected to AI Hub. A connection is made only when the person gives AI Hub the code Blender
// copied (./blenderPipe.ts); when it ends, nothing connects again by itself. Only the fixed ops of ./blenderCore.ts are
// ever sent, a request is sent once, and nothing is sent to a Blender whose installed add-on is not the app's.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import { clipboard } from 'electron'
import words from '../../../../config/blender.default.json'
import { atLeast, errorText, opArgs, parseHello, parseState, type BlenderCalled, type BlenderFile } from './blenderCore'
import { codeMark, normalizeCode, pairBlender, type BlenderSession } from './blenderPipe'
import { countConnected, trustedAddon } from './blenderSetup'

export interface Blender {
  /** this connection */
  id: string
  pid: number
  version: string
  /** the real path of the open file, '' = never saved (or it cannot be found on disk) */
  file: string
  name: string
  /** how often a file was opened since: another number = another state of things, object numbers are new */
  opens: number
  dirty: boolean
  mode: string
  /** the installed add-on is the app's */
  trusted: boolean
}

export interface BlenderTarget {
  file: string
  opens: number
}

export interface LinkDeps {
  /** dir = where the running Blender loaded the add-on from */
  trusted: (version: string, dir: string) => boolean
  clipboard: { read: () => string | Promise<string>; clear: () => void }
  real?: (path: string) => string
  waitMs?: number
  handshakeMs?: number
  callTimeoutMs?: number
}

const UNSAVED = '저장 안 한 파일'

interface Entry {
  id: string
  pid: number
  version: string
  dir: string
  session: BlenderSession
  state: BlenderFile
  file: string
  next: number
  waiting: Map<number, (a: BlenderCalled) => void>
}

const failed = (why: string): BlenderCalled => ({ ok: false, why, text: errorText(why) })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createBlenderHub(d: LinkDeps) {
  const all = new Map<string, Entry>()
  const listeners = new Set<(list: Blender[]) => void>()
  /** marks of codes that were used up, and of the ones being tried now (never the codes) */
  const used = new Set<string>()
  const trying = new Set<string>()
  const stop = new AbortController()

  const real = d.real ?? ((p: string) => realpathSync.native(p))
  const resolved = (file: string): string => {
    // a network path could hold up the app while it is looked for: treated as unsaved
    if (!file || /^[\\/]{2}/.test(file)) return ''
    try {
      return real(file)
    } catch {
      return ''
    }
  }

  const view = (e: Entry, trusted = d.trusted(e.version, e.dir)): Blender => ({
    id: e.id,
    pid: e.pid,
    version: e.version,
    file: e.file,
    name: e.state.file ? win32.basename(e.state.file) : UNSAVED,
    opens: e.state.opens,
    dirty: e.state.dirty,
    mode: e.state.mode,
    trusted
  })
  const list = (): Blender[] => [...all.values()].map((e) => view(e))
  const changed = (): void => {
    const now = list()
    for (const cb of listeners) {
      try {
        cb(now)
      } catch {
        /* one listener must not stop the others */
      }
    }
  }

  const drop = (e: Entry): void => {
    if (all.get(e.id) !== e) return
    all.delete(e.id)
    for (const answer of [...e.waiting.values()]) answer(failed('gone'))
    e.session.close()
    changed()
  }

  const receive = (e: Entry, m: unknown): void => {
    if (!isObj(m)) return drop(e)
    if (m.event === 'state') {
      const state = parseState(m.state)
      if (!state) return drop(e)
      e.file = resolved(state.file)
      e.state = state
      return changed()
    }
    // an answer to something that was given up is let go
    if (typeof m.id !== 'number') return drop(e)
    e.waiting.get(m.id)?.(m.ok === true ? { ok: true, data: m.data } : failed(typeof m.error === 'string' ? m.error.slice(0, 40) : 'failed'))
  }

  /** the code on the clipboard is of no use any more */
  const forget = async (code: string): Promise<void> => {
    try {
      if (normalizeCode(await d.clipboard.read()) === code) d.clipboard.clear()
    } catch {
      /* no clipboard */
    }
  }

  const connect = async (input: string): Promise<{ ok: boolean; text: string }> => {
    const no = (why: keyof typeof words.connect, version = ''): { ok: false; text: string } => ({ ok: false, text: words.connect[why].replace('{version}', version).replace('{min}', words.minVersion) })
    const code = normalizeCode(input)
    if (!code) return no('format')
    const mark = codeMark(code)
    if (used.has(mark)) return no('used')
    if (trying.has(mark)) return no('busy')
    trying.add(mark)
    try {
      const paired = await pairBlender(code, { waitMs: d.waitMs ?? words.connectWaitMs, handshakeMs: d.handshakeMs ?? words.handshakeMs, maxFails: words.maxFails, signal: stop.signal })
      if (!paired.ok) {
        if (paired.why === 'too-many') {
          used.add(mark)
          await forget(code)
        }
        return no(paired.why)
      }
      used.add(mark)
      const { session } = paired
      const hello = parseHello(session.hello)
      const refuse = !hello ? no('failed') : !atLeast(hello.version, words.minVersion) ? no('version', hello.version) : !d.trusted(hello.version, hello.dir) ? no('untrusted') : null
      if (refuse || !hello) {
        session.close()
        await forget(code)
        return refuse ?? no('failed')
      }
      const { pid, version, dir, ...state } = hello
      const e: Entry = { id: randomUUID(), pid, version, dir, session, state, file: resolved(state.file), next: 1, waiting: new Map() }
      // the same program connected again: the old connection is over
      for (const old of [...all.values()]) if (old.pid === pid) drop(old)
      all.set(e.id, e)
      // only now is Blender told that it is connected
      session.send({ welcome: true })
      session.listen(
        (m) => receive(e, m),
        () => drop(e)
      )
      changed()
      await forget(code)
      return { ok: true, text: words.connect.ok.replace('{name}', view(e, true).name).replace('{version}', version) }
    } finally {
      trying.delete(mark)
    }
  }

  /** target = the file the request is meant for, as `list` told it (none = the one open now). The add-on looks again in the
   *  very turn it answers, and refuses when it is another one by then. */
  const call = (id: string, op: string, args: unknown, signal?: AbortSignal, target?: BlenderTarget): Promise<BlenderCalled> => {
    const e = all.get(id)
    if (!e) return Promise.resolve(failed('gone'))
    if (!d.trusted(e.version, e.dir)) {
      drop(e)
      return Promise.resolve(failed('untrusted'))
    }
    const checked = opArgs(op, args)
    if (!checked) return Promise.resolve(failed('bad-op'))
    if (signal?.aborted) return Promise.resolve(failed('aborted'))
    if (target && (target.file !== e.file || target.opens !== e.state.opens)) return Promise.resolve(failed('moved'))
    // Blender's own letters of the path, as last told: what it compares with
    const meant = { file: e.state.file, opens: e.state.opens }
    return new Promise((resolve) => {
      const rid = e.next++
      const answer = (a: BlenderCalled): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        e.waiting.delete(rid)
        resolve(a)
      }
      const abort = (): void => answer(failed('aborted'))
      const timer = setTimeout(() => answer(failed('timeout')), d.callTimeoutMs ?? words.callTimeoutMs)
      signal?.addEventListener('abort', abort, { once: true })
      e.waiting.set(rid, answer)
      try {
        e.session.send({ id: rid, op, args: checked, target: meant })
      } catch {
        answer(failed('failed'))
      }
    })
  }

  const disconnect = (id: string): void => {
    const e = all.get(id)
    if (e) drop(e)
  }

  return {
    connect,
    disconnect,
    list,
    call,
    on: (cb: (list: Blender[]) => void): (() => void) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    count: () => all.size,
    dispose: (): void => {
      stop.abort()
      for (const e of [...all.values()]) drop(e)
      listeners.clear()
    }
  }
}

const links = createBlenderHub({ trusted: trustedAddon, clipboard: { read: () => clipboard.readText(), clear: () => clipboard.clear() } })
countConnected(links.count)

export const connectBlender = (code: string): Promise<{ ok: boolean; text: string }> => links.connect(code)
export const disconnectBlender = (id: string): void => links.disconnect(id)
export const blenders = (): Blender[] => links.list()
/** returns how to stop listening */
export const onBlenders = (cb: (list: Blender[]) => void): (() => void) => links.on(cb)
export const callBlender = (id: string, op: string, args: unknown, signal?: AbortSignal, target?: BlenderTarget): Promise<BlenderCalled> => links.call(id, op, args, signal, target)
/** app quit */
export const disposeBlender = (): void => links.dispose()

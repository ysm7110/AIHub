// [cc/ext] The Blender programs connected to AI Hub. A connection is made only when the person gives AI Hub the code Blender
// copied (./blenderPipe.ts); when it ends, nothing connects again by itself. Only the fixed ops of ./blenderCore.ts are
// ever sent, a request is sent once, and nothing is sent to a Blender whose installed add-on is not the app's.
// A connection only looks. To change things: startEdit makes a second key and six digits, the person presses on BOTH
// screens, then each change is planned (planBlender), shown, and exactly that plan is sent once (runBlenderPlan). An export goes
// the same way (planExport, runExport); its bytes are fetched in parts. Blender is never told where the file will lie.
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import { clipboard } from 'electron'
import words from '../../../../config/blender.default.json'
import more from '../../../../config/external-tools-blender.default.json'
import { EXPORT_PART, atLeast, changeArgs, errorText, exportNames, isChange, opArgs, parseExportPlan, parseExported, parseHello, parsePart, parsePlan, parseState, type BlenderCalled, type BlenderFile } from './blenderCore'
import { codeMark, editExchange, normalizeCode, pairBlender, type BlenderSession } from './blenderPipe'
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
  /** may this connection change things? checking = the numbers are being compared, waiting = pressed here, not yet in Blender */
  edit: BlenderEdit
  /** the folder Blender says it loaded the add-on from */
  addonDir: string
}

export type BlenderEdit = 'view' | 'checking' | 'waiting' | 'open'
export type PlanValue = string | number | boolean | null | number[]
/** what one change would do, made by the add-on. The card shows before / after / names; mark ties it to the exact state */
export interface BlenderPlan {
  op: 'create_object' | 'set_transform' | 'set_color'
  before: Record<string, PlanValue>
  after: Record<string, PlanValue>
  names: Record<string, string>
  mark: string
}
/** what an export would hold, made by the add-on. nested = one of the objects lies below another one of them */
export interface BlenderExportPlan {
  op: 'export_fbx'
  objects: string[]
  /** with the modifiers applied */
  faces: number
  nested: boolean
  scene: string
  mark: string
}
/** what a change that was not reported done left behind. undone = tried, failed and put back (nothing changed);
 *  unsure = it may or may not have been done. Every other why of a change: it was never begun */
export type BlenderRunWhy = 'undone' | 'unsure'
export type BlenderPlanned = { ok: true; plan: BlenderPlan } | { ok: false; why: string; text: string }
export type BlenderExportPlanned = { ok: true; plan: BlenderExportPlan } | { ok: false; why: string; text: string }
export type BlenderExported = { ok: true; data: Buffer } | { ok: false; why: string; text: string }
export interface BlenderEditStart {
  ok: boolean
  text: string
  /** six digits, for the screen only: never in the list, a record or anything an AI reads */
  digits?: string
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
  /** an export, up to its last part */
  exportTimeoutMs?: number
  /** how long the comparing of the numbers may take, from [바꾸기 준비] to both buttons */
  editMs?: number
  /** a clock that only goes forward, in ms */
  now?: () => number
}

const UNSAVED = '저장 안 한 파일'
/** from [바꾸기 준비] until both have pressed (the add-on counts the same) */
const EDIT_MS = 60_000
const PLANS_MAX = 32

interface Entry {
  id: string
  pid: number
  version: string
  dir: string
  session: BlenderSession
  state: BlenderFile
  file: string
  next: number
  waiting: Map<number, Waiting>
  edit: BlenderEdit
  /** one try per connection */
  tried: boolean
  exchange: Exchange | null
  /** pressed in Blender */
  theirs: boolean
  /** the plans handed out and not used yet: mark -> the whole plan, letter for letter */
  plans: Map<string, string>
  /** one export at a time, up to its last part */
  exporting: boolean
}

interface Waiting {
  answer: (a: BlenderCalled) => void
  /** why when the connection ends before the answer */
  gone: string
}

interface Exchange {
  step: 'commit' | 'reveal' | 'confirm'
  dh: ReturnType<typeof editExchange>
  c?: Buffer
  /** by the clock: the timer alone may run after what arrived, or after the button */
  until: number
  timer: NodeJS.Timeout
  started: (r: BlenderEditStart) => void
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
  const now = d.now ?? (() => performance.now())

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
    trusted,
    edit: e.edit,
    addonDir: e.dir
  })
  const list = (): Blender[] => [...all.values()].map((e) => view(e))
  const changed = (): void => {
    const latest = list()
    for (const cb of listeners) {
      try {
        cb(latest)
      } catch {
        /* one listener must not stop the others */
      }
    }
  }

  const drop = (e: Entry): void => {
    if (all.get(e.id) !== e) return
    all.delete(e.id)
    for (const w of [...e.waiting.values()]) w.answer(failed(w.gone))
    if (e.exchange) {
      clearTimeout(e.exchange.timer)
      e.exchange.started({ ok: false, text: more.edit.failed })
      e.exchange = null
    }
    e.plans.clear()
    e.session.close()
    changed()
  }

  const receive = (e: Entry, m: unknown): void => {
    if (!isObj(m)) return drop(e)
    // from the new key on only the two buttons are spoken about
    if ('edit' in m) return 'event' in m || 'id' in m ? drop(e) : editMessage(e, m)
    if (e.exchange && e.exchange.step !== 'commit') return drop(e)
    if (m.event === 'state') {
      const state = parseState(m.state)
      if (!state) return drop(e)
      e.file = resolved(state.file)
      // another file: what was planned is for nothing
      if (state.file !== e.state.file || state.opens !== e.state.opens) e.plans.clear()
      e.state = state
      return changed()
    }
    // an answer to something that was given up is let go
    if (typeof m.id !== 'number') return drop(e)
    e.waiting.get(m.id)?.answer(m.ok === true ? { ok: true, data: m.data } : failed(typeof m.error === 'string' ? m.error.slice(0, 40) : 'failed'))
  }

  const openWhenBoth = (e: Entry): void => {
    if (e.edit === 'waiting' && e.theirs) {
      e.edit = 'open'
      if (e.exchange) clearTimeout(e.exchange.timer)
      e.exchange = null
    }
    changed()
  }

  /** the second key being made. Anything out of turn ends the connection. */
  const editMessage = (e: Entry, m: Record<string, unknown>): void => {
    const x = e.exchange
    if (!x || now() >= x.until) return drop(e)
    const hex = (v: unknown, bytes: number): Buffer | null => (typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v) ? Buffer.from(v, 'hex') : null)
    if (x.step === 'commit' && m.edit === 'commit') {
      const c = hex(m.c, 32)
      if (!c) return drop(e)
      x.c = c
      x.step = 'reveal'
      return e.session.send({ edit: 'A', a: x.dh.a.toString('hex') })
    }
    if (x.step === 'reveal' && m.edit === 'B' && x.c) {
      const b = hex(m.b, 256)
      const keys = b && x.dh.finish(e.session.bound, x.c, b)
      if (!keys || !e.session.rekey(keys.toBlender, keys.toApp)) return drop(e)
      x.step = 'confirm'
      return x.started({ ok: true, text: more.edit.compare, digits: keys.digits })
    }
    if (x.step === 'confirm' && m.edit === 'confirm' && !e.theirs) {
      e.theirs = true
      return openWhenBoth(e)
    }
    drop(e)
  }

  const startEdit = (id: string): Promise<BlenderEditStart> => {
    const e = all.get(id)
    const no = (text: string): Promise<BlenderEditStart> => Promise.resolve({ ok: false, text })
    if (!e) return no(errorText('gone'))
    if (e.edit === 'open') return no(more.edit.already)
    if (e.tried) return no(more.edit.once)
    if (!d.trusted(e.version, e.dir)) {
      drop(e)
      return no(errorText('untrusted'))
    }
    e.tried = true
    e.edit = 'checking'
    // nothing asked before is waited for: Blender throws its queue away too
    for (const w of [...e.waiting.values()]) w.answer(failed('checking'))
    return new Promise((started) => {
      const limit = d.editMs ?? EDIT_MS
      const timer = setTimeout(() => drop(e), limit)
      e.exchange = { step: 'commit', dh: editExchange(), until: now() + limit, timer, started }
      e.session.send({ edit: 'begin' })
      changed()
    })
  }

  const confirmEdit = (id: string): { ok: boolean; text: string } => {
    const e = all.get(id)
    if (!e) return { ok: false, text: errorText('gone') }
    // only the numbers of this very connection, shown and not yet pressed
    if (e.edit !== 'checking' || e.exchange?.step !== 'confirm') return { ok: false, text: more.edit.notNow }
    if (now() >= e.exchange.until) {
      drop(e)
      return { ok: false, text: more.edit.failed }
    }
    e.session.send({ edit: 'confirm' })
    e.edit = 'waiting'
    openWhenBoth(e)
    return { ok: true, text: e.theirs ? more.edit.open : more.edit.waiting }
  }

  /** the whole connection ends: a new code is needed */
  const cancelEdit = (id: string): { ok: boolean; text: string } => {
    const e = all.get(id)
    if (!e) return { ok: false, text: errorText('gone') }
    if (e.edit === 'view') return { ok: false, text: more.edit.notNow }
    e.session.send({ edit: 'cancel' })
    drop(e)
    return { ok: true, text: more.edit.cancelled }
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
      const e: Entry = { id: randomUUID(), pid, version, dir, session, state, file: resolved(state.file), next: 1, waiting: new Map(), edit: 'view', tried: false, exchange: null, theirs: false, plans: new Map(), exporting: false }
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

  /** sends one request and waits for its answer. gone = why when it was sent and no answer comes */
  const send = (e: Entry, message: Record<string, unknown>, signal: AbortSignal | undefined, lost: { gone: string; timeout: string; aborted: string }, limit: number): Promise<BlenderCalled> =>
    new Promise((resolve) => {
      const rid = e.next++
      const answer = (a: BlenderCalled): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        e.waiting.delete(rid)
        resolve(a)
      }
      const abort = (): void => answer(failed(lost.aborted))
      const timer = setTimeout(() => answer(failed(lost.timeout)), limit)
      signal?.addEventListener('abort', abort, { once: true })
      e.waiting.set(rid, { answer, gone: lost.gone })
      try {
        e.session.send({ id: rid, ...message })
      } catch {
        answer(failed('failed'))
      }
    })

  const LOOK = { gone: 'gone', timeout: 'timeout', aborted: 'aborted' }
  /** a change that was sent and not answered may have been done */
  const CHANGE = { gone: 'unsure', timeout: 'unsure', aborted: 'unsure' }

  /** the connection for a request, or why there is none. The file meant and the file there now must be the same */
  const reach = (id: string, signal: AbortSignal | undefined, target: BlenderTarget | undefined): { e: Entry; meant: BlenderTarget } | { why: string } => {
    const e = all.get(id)
    if (!e) return { why: 'gone' }
    if (!d.trusted(e.version, e.dir)) {
      drop(e)
      return { why: 'untrusted' }
    }
    if (signal?.aborted) return { why: 'aborted' }
    if (e.exchange) return { why: 'checking' }
    // the path is followed again now: a link on the way may lead elsewhere since Blender last told of it
    if (target && (target.file !== e.file || target.opens !== e.state.opens || resolved(e.state.file) !== e.file)) return { why: 'moved' }
    // Blender's own letters of the path, as last told: what it compares with
    return { e, meant: { file: e.state.file, opens: e.state.opens } }
  }

  /** an op that only looks. target = the file the request is meant for, as `list` told it (none = the one open now). The
   *  add-on looks again in the very turn it answers, and refuses when it is another one by then. */
  const call = async (id: string, op: string, args: unknown, signal?: AbortSignal, target?: BlenderTarget): Promise<BlenderCalled> => {
    const r = reach(id, signal, target)
    if ('why' in r) return failed(r.why)
    const checked = opArgs(op, args)
    if (!checked) return failed('bad-op')
    return send(r.e, { op, args: checked, target: r.meant }, signal, LOOK, d.callTimeoutMs ?? words.callTimeoutMs)
  }

  /** the plan is kept, letter for letter: only a kept one is ever carried out */
  const keep = (e: Entry, p: { mark: string }): void => {
    e.plans.set(p.mark, JSON.stringify(p))
    // only the latest ones are kept
    for (const mark of e.plans.keys()) {
      if (e.plans.size <= PLANS_MAX) break
      e.plans.delete(mark)
    }
  }
  /** `reach` for what needs the person's yes in both programs */
  const reachOpen = (id: string, signal: AbortSignal | undefined, target: BlenderTarget): ReturnType<typeof reach> => {
    if (!target) return { why: 'moved' }
    const r = reach(id, signal, target)
    if ('why' in r) return r
    if (r.e.edit !== 'open') return { why: 'not-open' }
    // a path that cannot be followed is nothing to change (never saved: the add-on says so itself)
    return r.e.state.file && !r.e.file ? { why: 'moved' } : r
  }

  const plan = async (id: string, op: string, args: unknown, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderPlanned> => {
    const no = (why: string): BlenderPlanned => ({ ok: false, why, text: errorText(why) })
    const r = reachOpen(id, signal, target)
    if ('why' in r) return no(r.why)
    if (!isChange(op)) return no('bad-op')
    const checked = changeArgs(op, args)
    if (!checked) return no('bad-args')
    const a = await send(r.e, { op: 'plan', args: { op, args: checked }, target: r.meant }, signal, LOOK, d.callTimeoutMs ?? words.callTimeoutMs)
    if (!a.ok) return { ok: false, why: a.why, text: a.text }
    const got = parsePlan(a.data, op, checked)
    if (!got) return no('bad-answer')
    keep(r.e, got)
    return { ok: true, plan: got }
  }

  /** carries out the plan the person approved, once. why 'unsure' = it was sent and may or may not have been done */
  const run = async (id: string, wanted: BlenderPlan, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderCalled> => {
    const r = reachOpen(id, signal, target)
    if ('why' in r) return failed(r.why)
    const kept = r.e.plans.get(wanted?.mark)
    if (!kept || kept !== JSON.stringify(wanted)) return failed('stale')
    r.e.plans.delete(wanted.mark)
    const limit = d.callTimeoutMs ?? words.callTimeoutMs
    // the clock of this PC: Blender does nothing after it
    return send(r.e, { op: wanted.op, args: { plan: JSON.parse(kept) as unknown }, target: r.meant, until: Date.now() + limit }, signal, CHANGE, limit)
  }

  /** changes nothing. names = the exact names, each once */
  const planExport = async (id: string, names: readonly string[], target: BlenderTarget, signal?: AbortSignal): Promise<BlenderExportPlanned> => {
    const no = (why: string): BlenderExportPlanned => ({ ok: false, why, text: errorText(why) })
    const r = reachOpen(id, signal, target)
    if ('why' in r) return no(r.why)
    if (!exportNames(JSON.stringify(names))) return no('bad-args')
    if (r.e.exporting) return no('export-busy')
    const a = await send(r.e, { op: 'plan', args: { op: 'export_fbx', args: { names: [...names] } }, target: r.meant }, signal, LOOK, d.callTimeoutMs ?? words.callTimeoutMs)
    if (!a.ok) return { ok: false, why: a.why, text: a.text }
    const got = parseExportPlan(a.data, names)
    if (!got) return no('bad-answer')
    keep(r.e, got)
    return { ok: true, plan: got }
  }

  /** The approved export, once: the whole .fbx, checked. Nothing is written here, so whatever goes wrong nothing was done.
   *  Before every part the connection and the file are looked at again. */
  const runExport = async (id: string, wanted: BlenderExportPlan, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderExported> => {
    const no = (why: string): BlenderExported => ({ ok: false, why, text: errorText(why) })
    const first = reachOpen(id, signal, target)
    if ('why' in first) return no(first.why)
    const { e } = first
    if (e.exporting) return no('export-busy')
    const kept = e.plans.get(wanted?.mark)
    if (!kept || kept !== JSON.stringify(wanted)) return no('stale')
    e.plans.delete(wanted.mark)
    const limit = d.exportTimeoutMs ?? words.exportTimeoutMs
    const end = now() + limit
    e.exporting = true
    try {
      const a = await send(e, { op: 'export_fbx', args: { plan: JSON.parse(kept) as unknown }, target: first.meant, until: Date.now() + limit }, signal, LOOK, limit)
      if (!a.ok) return no(a.why)
      const file = parseExported(a.data)
      if (!file) return no('bad-answer')
      const parts: Buffer[] = []
      for (let at = 0; at < file.size; at += EXPORT_PART) {
        const r = reachOpen(id, signal, target)
        if ('why' in r) return no(r.why)
        const left = end - now()
        if (left <= 0) return no('timeout')
        const got = await send(e, { op: 'export_part', args: { id: file.id, at }, target: r.meant }, signal, LOOK, Math.min(left, d.callTimeoutMs ?? words.callTimeoutMs))
        if (!got.ok) return no(got.why)
        const part = parsePart(got.data, file, at)
        if (!part) return no('bad-answer')
        parts.push(part)
      }
      const data = Buffer.concat(parts)
      if (createHash('sha256').update(data).digest('hex') !== file.sha256) return no('bad-answer')
      return now() < end ? { ok: true, data } : no('timeout')
    } finally {
      e.exporting = false
    }
  }

  /** why this very file of this connection may not be changed right now ('' = it may). Asks nothing, waits for nothing */
  const problem = (id: string, target: BlenderTarget): string => {
    const r = reachOpen(id, undefined, target)
    return 'why' in r ? r.why : ''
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
    startEdit,
    confirmEdit,
    cancelEdit,
    plan,
    run,
    planExport,
    runExport,
    problem,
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

export const startEdit = (id: string): Promise<BlenderEditStart> => links.startEdit(id)
export const confirmEdit = async (id: string): Promise<{ ok: boolean; text: string }> => links.confirmEdit(id)
export const cancelEdit = async (id: string): Promise<{ ok: boolean; text: string }> => links.cancelEdit(id)
export const planBlender = (id: string, op: string, args: unknown, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderPlanned> => links.plan(id, op, args, target, signal)
export const runBlenderPlan = (id: string, plan: BlenderPlan, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderCalled> => links.run(id, plan, target, signal)
export const planExport = (id: string, names: readonly string[], target: BlenderTarget, signal?: AbortSignal): Promise<BlenderExportPlanned> => links.planExport(id, names, target, signal)
export const runExport = (id: string, plan: BlenderExportPlan, target: BlenderTarget, signal?: AbortSignal): Promise<BlenderExported> => links.runExport(id, plan, target, signal)
export const blenderProblem = (id: string, target: BlenderTarget): string => links.problem(id, target)

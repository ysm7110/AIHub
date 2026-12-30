// [cc/ext] One `unity mcp` per project: started when an AI (or [테스트]) needs it, ended after 5 idle minutes. It is
// pinned to the project (--project-path), offers itself only our tools (--tools), and is used only after the editor
// itself said it has this very project open: until then nobody else sees the connection. The app's own questions
// (state, scenes, objects) follow the same rule as the AI's: only a tool that counts as 'read' is called.
// Lost connection (`unity mcp` ended, or it says the editor does not answer): cards and running requests are given up at
// once, nothing is sent again. While a run uses the project it is opened again after 1, 5 and 15 seconds, always as a NEW
// connection with every check; else only the next request or [연결 테스트] opens it.
// No electron here (the app's side: ./unity.ts).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { ExtLinkState } from '../../../shared/ipc'
import { sameFolder } from '../folder'
import type { ExtRefuse } from '../gateCore'
import { LinkLost, LinkSlow, NotSent, StdioClient, type McpAnswer } from './stdioClient'
import { serverVerdict, type ExtArgs, type ExtKind } from './toolCore'
import type { Queries } from './unityValues'
import { MENU_TOOL, NO_OBJECT, OLD_TREE, PREFAB_MODE, SERVER_TOOLS, UNITY_TOOLS, isGlobalId, isNotThere, isOutage, linkOf, parentPath, parseFound, parseInside, parseMenus, parseScenes, parseState, parseTree, parseWhole, passes, pinObject, troubleWhy, type OpenScenes, type PinnedObject, type UnityState, type UnityTrouble } from './unityCore'

const IDLE_MS = 5 * 60_000
const OPEN_MS = 15_000
const STATUS_MS = 15_000
const RETRY_MS = [1000, 5000, 15_000]
/** still compiling / loading after those: looked at again every last RETRY_MS, this many times in all (about 5 minutes) */
const TRIES_BUSY = 20
/** a request waits this long at most for an editor that is only busy for a moment */
const WAIT_MS = 40_000
/** a connection that lasted this long was a good one: the tries are counted from the start again */
const STABLE_MS = 30_000
/** a connection that lacks some of our tools is opened anew for the next request after this: the package may be another one by now
 *  (`unity mcp` does not say so when it is updated while the editor runs: seen with 1.0.1 -> 1.2.0) */
const ODD_MS = 5000
/** closing it takes at most this long (./stdioClient.ts ends it for certain after 2 seconds) */
const GONE_MS = 6000
/** while a card waits, the editor is asked this often whether it is still there */
const BEAT_MS = 5000
/** "my tools changed" this many times during one check = not to be trusted */
const PEEKS = 5

/** trouble = what stands in the way, when that is known */
export type LinkFail = { ok: false; why: ExtRefuse; text: string; trouble?: UnityTrouble }
export interface StateNow {
  state: UnityState
  /** this start of the editor ('' = not known) */
  editor: string
  /** null = not readable. place = the active one (as where() tells it); saved = it has a file; roots = the numbers of
   *  its top objects; count = open scenes; path = the file of the active one; open = every open one;
   *  flat = only the scenes were looked at: roots says nothing, and a prefab may be open for editing;
   *  whole = a mark of everything in the active one (only when asked for; '' = not readable) */
  scene: { label: string; key: string; place: string; saved: boolean; roots: string[]; count: number; path: string; open: OpenScenes['open']; whole?: string; flat?: true } | null
  /** the objects asked for, in order */
  targets: PinnedObject[]
  /** the answers to `more` */
  reads?: McpAnswer[]
}
/** The editor's state while a card waits, whoever asked for it (null = asked, but not known). late = a later question was
 *  answered already */
/** nothing was sent, or it was only a question: a menu is running, so Unity answers nothing. The connection is fine */
class MenuOn extends NotSent {}
export type Seen = (s: UnityState | null, late: boolean) => void
export interface LinkHold {
  release: () => void
}

export interface UnityLinkDeps {
  /** the real project folder */
  project: string
  /** links resolved */
  real: (p: string) => string
  /** the CLI and its environment, or why it cannot start */
  program: () => Promise<{ exe: string; env: Record<string, string>; release: () => void } | { trouble: UnityTrouble }>
  /** asked after a failed try: what is wrong with the editor (`unity status`) */
  why: () => Promise<UnityTrouble>
  /** cause and what to do, in plain Korean ('again' = only for the screen: being opened again) */
  say: (t: UnityTrouble | 'again') => string
  /** a run uses this project now */
  wanted: () => boolean
  /** changes with every start of the editor on this project ('' = not known) */
  mark: () => string
  changed: () => void
  idleMs?: number
  retryMs?: readonly number[]
  waitMs?: number
  stableMs?: number
  oddMs?: number
  beatMs?: number
}

const UNREAD = '열린 장면을 확인하지 못해 바꾸지 않았어요.'
type Found = NonNullable<ReturnType<typeof parseFound>>
const TOOLS_CHANGED = 'notifications/tools/list_changed'
/** Whose is the connection that is there for this key? A key does not tell Game from game, but a disk may: 'other' = it belongs
 *  to such a second project, 'none' = nobody's any more */
export function holderOf(l: Pick<UnityLink, 'project' | 'inUse'> | undefined, folder: string): 'none' | 'this' | 'other' {
  if (!l) return 'none'
  if (sameFolder(l.project, folder)) return 'this'
  return l.inUse || existsSync(l.project) ? 'other' : 'none'
}
const placeOf = (s: { name: string; path: string }): string => JSON.stringify([s.name, s.path])

/** where the verdict about OLD_TREE is kept */
const FLAT = 'scene_get_hierarchy 1.0.1'
const verdictsOf = (tools: readonly unknown[]): Map<string, ExtKind | null> => {
  const byName = (n: string): unknown => {
    const same = tools.filter((t) => (t as { name?: unknown } | null)?.name === n)
    return same.length === 1 ? same[0] : undefined // twice the same name: which one runs is not known
  }
  const out = new Map<string, ExtKind | null>(SERVER_TOOLS.map((d) => [d.name, serverVerdict(d, byName(d.name))]))
  out.set(FLAT, serverVerdict(OLD_TREE, byName(OLD_TREE.name)))
  for (const d of UNITY_TOOLS) if (d.uses) out.set(d.name, d.uses.every((n) => out.get(n)) ? d.kind : null)
  for (const d of UNITY_TOOLS) if (d.asks?.some((n) => out.get(n) !== 'read')) out.set(d.name, null)
  return out
}

type Up = { ok: true; gen: number }
type Down = LinkFail

export class UnityLink {
  state: ExtLinkState = 'off'
  problem = ''
  /** another number = another connection (a card belongs to one) */
  gen = 0
  private client: StdioClient | null = null
  /** being checked: not used by anybody yet */
  private candidate: StdioClient | null = null
  private opening: Promise<Up | Down> | null = null
  /** tries made since the connection was lost; null = it is not being opened again by itself */
  private tries: number | null = null
  private retry: NodeJS.Timeout | undefined
  /** what the shown problem is ('failed') */
  private trouble: UnityTrouble | undefined
  /** the editor's mark when the connection was checked */
  private mark = ''
  /** the server said its tools are other ones: they are being checked */
  private peeking: Promise<void> | null = null
  /** … and it said so again meanwhile */
  private peekAgain = false
  /** a menu is running (over when it answered). Unity answers nothing meanwhile, for as long as a window of it waits for the
   *  person: nobody asks it anything then (MenuOn), and no silence counts against the connection */
  private menu: Promise<unknown> | null = null
  /** lost connections since the last good one, and when this one was made */
  private spent = 0
  private upAt = 0
  /** the try that is going on is not wanted any more */
  private giveUp = false
  private beat: NodeJS.Timeout | undefined
  private beating = false
  /** programs that are not over yet, also those that were given up */
  private procs = new Set<StdioClient>()
  /** requests inside ensure() */
  private asking = 0
  private holds = new Set<{ lost: () => void; seen?: Seen }>()
  /** questions about the state: how many were asked, and the newest one that was answered */
  private asks = 0
  private told = 0
  private verdicts = new Map<string, ExtKind | null>()
  private idle: NodeJS.Timeout | undefined
  private busy = 0
  private closed = false

  private deps: UnityLinkDeps
  readonly project: string

  constructor(deps: UnityLinkDeps) {
    this.deps = deps
    this.project = deps.project
  }

  private set(state: ExtLinkState, problem = ''): void {
    if (this.state === state && this.problem === problem) return
    this.state = state
    this.problem = problem
    this.deps.changed()
  }

  private touch(): void {
    clearTimeout(this.idle)
    if (this.closed || !this.client || this.busy || this.holds.size) return
    this.idle = setTimeout(() => this.drop('off'), this.deps.idleMs ?? IDLE_MS)
    this.idle.unref()
  }

  private failed(t: UnityTrouble): LinkFail {
    return { ok: false, why: troubleWhy(t), text: this.deps.say(t), trouble: t }
  }

  private end(state: ExtLinkState, t?: UnityTrouble): void {
    this.trouble = state === 'failed' ? t : undefined
    this.set(state, state === 'reconnecting' ? this.deps.say('again') : state === 'failed' && t ? this.deps.say(t) : '')
  }

  /** The connection is gone or not to be trusted any more. */
  private lose(t: UnityTrouble): void {
    if (this.closed || !this.client) return
    if (Date.now() - this.upAt >= (this.deps.stableMs ?? STABLE_MS)) this.spent = 0
    if (!this.deps.wanted()) return this.drop(t === 'lost' ? 'off' : 'failed', t)
    // it connects but never lasts: no more by itself (the next request tries again)
    if (this.spent >= (this.deps.retryMs ?? RETRY_MS).length) return this.drop('failed', t)
    this.tries = this.spent++
    this.drop('reconnecting')
    this.later()
  }

  private later(): void {
    const ms = this.deps.retryMs ?? RETRY_MS
    clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      if (this.tries === null) return
      this.tries++
      if (this.deps.wanted()) void this.attempt()
      else this.settle()
    }, ms[Math.min(this.tries ?? 0, ms.length - 1)])
    this.retry.unref()
  }

  /** The run ended, or its room may not use Unity any more: not opened by itself; a try nobody waits for is given up. */
  settle(): void {
    if (this.closed || this.deps.wanted()) return
    clearTimeout(this.retry)
    this.tries = null
    this.spent = 0
    if (this.asking) return // ensure() comes here again
    if (this.opening) {
      this.giveUp = true
      this.candidate?.kill()
    } else if (this.state === 'connecting' || this.state === 'reconnecting') this.end(this.trouble ? 'failed' : 'off', this.trouble)
  }

  /** Somebody else just saw the editor ready: an old "closed" is not shown any longer (the next request connects). */
  seenReady(): void {
    if (this.state === 'failed' && this.trouble !== 'toolMismatch' && this.trouble !== 'cannotRun') this.end('off')
  }

  /** in use right now (a request, a card, or being opened) */
  get inUse(): boolean {
    return !!this.opening || this.busy > 0 || this.holds.size > 0
  }

  /** An idle connection is ended (Unity CLI or package update). true = every program is really gone, within GONE_MS. */
  async rest(): Promise<boolean> {
    if (this.inUse) return false
    if (this.client) this.drop('off')
    let t: NodeJS.Timeout | undefined
    const late = new Promise<boolean>((r) => (t = setTimeout(() => r(false), GONE_MS)))
    const gone = Promise.all([...this.procs].map((c) => c.ended)).then(() => true)
    return Promise.race([gone, late]).finally(() => clearTimeout(t))
  }

  private drop(state: ExtLinkState, t?: UnityTrouble): void {
    const c = this.client
    this.client = null
    clearTimeout(this.idle)
    this.verdicts = new Map()
    c?.close()
    this.end(state, t)
    const waiting = [...this.holds]
    this.holds.clear()
    for (const h of waiting) h.lost()
  }

  /** A card waits: the connection is not ended for being idle; lost = it is gone (called once). */
  hold(gen: number, lost: () => void, seen?: Seen): LinkHold {
    const h = { lost, seen }
    if (gen !== this.gen || !this.client?.alive) {
      lost()
      return { release: () => undefined }
    }
    this.holds.add(h)
    clearTimeout(this.idle)
    if (!this.beat) {
      this.beat = setInterval(() => this.stillThere(), this.deps.beatMs ?? BEAT_MS)
      this.beat.unref()
    }
    return {
      release: () => {
        if (this.holds.delete(h)) this.touch()
      }
    }
  }

  /**
   * A card waits. When the editor closes, `unity mcp` goes on and does not always tell (not in its first seconds), so it
   * is asked. Only "nobody there" counts: an editor that is slow (a dialog is open in it) keeps its card.
   */
  private stillThere(): void {
    const c = this.client
    if (!c || !this.holds.size) {
      clearInterval(this.beat)
      this.beat = undefined
      return
    }
    if (this.beating || this.peeking || this.menu) return
    this.beating = true
    this.askState(c)
      .catch((e: unknown) => {
        if (e instanceof LinkLost && !(e instanceof LinkSlow) && this.client === c) this.lose('lost')
      })
      .finally(() => (this.beating = false))
  }

  /** App quit: the program is ended now, nothing is left behind. */
  dispose(): void {
    this.closed = true
    this.tries = null
    clearTimeout(this.idle)
    clearTimeout(this.retry)
    clearInterval(this.beat)
    this.candidate?.kill()
    this.client?.kill()
    this.client = this.candidate = null
    this.verdicts = new Map()
    this.state = 'off'
  }

  /** Connected and checked, or the cause. A request that comes while the editor is only busy waits for it a moment. */
  async ensure(signal?: AbortSignal): Promise<Up | LinkFail> {
    const no: LinkFail = { ok: false, why: 'cancelled', text: '' }
    if (signal?.aborted) return no
    this.asking++
    let quit = (): void => undefined
    const taken = new Promise<LinkFail>((r) => (quit = () => r(no)))
    signal?.addEventListener('abort', quit, { once: true })
    try {
      return await Promise.race([this.connect(signal), taken])
    } finally {
      signal?.removeEventListener('abort', quit)
      this.asking--
      if (!this.asking) this.settle()
    }
  }

  private async connect(signal?: AbortSignal): Promise<Up | LinkFail> {
    const until = Date.now() + (this.deps.waitMs ?? WAIT_MS)
    for (;;) {
      if (this.closed) return { ok: false, why: 'ended', text: '' }
      if (signal?.aborted) return { ok: false, why: 'cancelled', text: '' }
      if (this.giveUp && this.opening) {
        await this.opening // given up for somebody else: a new one after it
        continue
      }
      if (!this.opening && this.client?.alive) {
        if (this.menu) return this.failed('menu')
        if (this.peeking) {
          await this.peeking
          continue
        }
        const odd = !this.inUse && Date.now() - this.upAt >= (this.deps.oddMs ?? ODD_MS) && SERVER_TOOLS.some((d) => !this.verdicts.get(d.name))
        if (this.deps.mark() === this.mark && !odd) return { ok: true, gen: this.gen }
        this.drop('off') // another start of the editor, or maybe another package: every check again
      }
      const r = await this.attempt()
      if (r.ok || !r.trouble) return r
      if (!passes(r.trouble) || Date.now() > until) return this.failed(r.trouble)
      await new Promise((done) => setTimeout(done, Math.min(2000, (this.deps.retryMs ?? RETRY_MS)[0])))
    }
  }

  /** One try, shared by everybody who asks meanwhile. */
  private attempt(): Promise<Up | Down> {
    if (this.closed) return Promise.resolve({ ok: false, why: 'ended', text: '' })
    if (this.opening) return this.opening
    clearTimeout(this.retry)
    this.giveUp = false
    if (this.tries === null) this.set('connecting')
    return (this.opening = this.open()
      .then((r) => this.tried(r))
      .finally(() => (this.opening = null)))
  }

  /** What a try means for the state and for the next one. */
  private tried(r: Up | UnityTrouble): Up | Down {
    if (this.closed) return { ok: false, why: 'ended', text: '' }
    if (this.giveUp) {
      this.giveUp = false
      this.tries = null
      this.drop('off')
      return { ok: false, why: 'cancelled', text: '' }
    }
    if (typeof r !== 'string') {
      this.tries = null
      this.upAt = Date.now()
      this.end('connected')
      this.touch()
      return r
    }
    this.verdicts = new Map()
    const wait = passes(r)
    const ms = this.deps.retryMs ?? RETRY_MS
    // a first try that only met a busy editor goes on like a lost connection
    if (this.tries === null && wait) this.tries = 0
    if (this.tries !== null && r !== 'updating' && this.deps.wanted() && this.tries < (wait && r !== 'lost' ? TRIES_BUSY : ms.length)) {
      this.trouble = wait ? undefined : r
      this.set('reconnecting', this.deps.say(wait ? 'again' : r))
      this.later()
    } else if (wait && this.asking) {
      // a request without a run ([연결 테스트]) still waits: shown as connecting until it gives up
      this.tries = null
      this.trouble = r
    } else {
      this.tries = null
      // an update is over in a minute: told to who asked, not kept on the screen
      this.end(r === 'updating' ? 'off' : 'failed', r)
    }
    return this.failed(r)
  }

  private async open(): Promise<Up | UnityTrouble> {
    this.verdicts = new Map()
    const p = await this.deps.program().catch(() => ({ trouble: 'unknown' as const }))
    if ('trouble' in p) return p.trouble
    if (this.closed || this.giveUp) {
      p.release()
      return 'unknown'
    }
    let c: StdioClient
    try {
      const args = ['mcp', '--project-path', this.deps.project, '--tools', SERVER_TOOLS.map((t) => t.name).join(','), '--no-banner', '--non-interactive']
      c = new StdioClient(p.exe, args, { cwd: this.deps.project, env: p.env })
    } catch {
      p.release()
      return 'cannotRun'
    }
    // the CLI's file counts as in use until the process is really gone
    this.procs.add(c)
    void c.ended.then(() => {
      this.procs.delete(c)
      p.release()
    })
    this.candidate = c
    let noticed = false
    c.onExit = () => {
      if (this.client === c) this.lose('lost')
    }
    // told while it is still being checked: checked once more before anybody uses it
    c.onNotice = (m) => {
      if (m !== TOOLS_CHANGED) return
      if (this.client === c) this.peek()
      else noticed = true
    }
    const mark = this.deps.mark()
    let verdicts = new Map<string, ExtKind | null>()
    const look = async (): Promise<UnityTrouble | null> => {
      verdicts = verdictsOf(await c.open(OPEN_MS))
      if (verdicts.get('editor_status') !== 'read') {
        // without an editor the CLI lists other tools: that is no wrong version. Only with a ready one, asked twice
        const t = await this.deps.why()
        if (t !== 'lost') return t
        verdicts = verdictsOf(await c.tools(OPEN_MS))
        if (verdicts.get('editor_status') !== 'read') return 'toolMismatch'
      }
      const s = await this.askState(c)
      if (!s) return this.deps.why()
      return this.isOurs(s) ? null : 'wrongProject'
    }
    const bad = await look().catch(async (e: unknown) => {
      if (this.giveUp || this.closed) return 'lost' as const
      const t = await this.deps.why().catch(() => 'unknown' as const)
      return e instanceof LinkSlow && t === 'lost' ? 'slow' : t
    })
    this.candidate = null
    if (bad || this.closed || !c.alive) {
      c.close()
      return bad || 'lost'
    }
    // every check passed: from here on others may use it
    this.client = c
    this.verdicts = verdicts
    this.mark = mark
    this.gen++
    if (noticed) this.peek()
    return { ok: true, gen: this.gen }
  }

  /**
   * The server says its tools changed (it does about 5 seconds after its start, and when the editor closed or came back):
   * the same checks again on this connection. Other tools or no answer = the connection is over, its cards are taken back.
   */
  private peek(): void {
    this.peekAgain = true
    if (this.peeking || !this.client) return
    const mine = this.client
    this.peeking = this.use(this.gen, async (c) => {
      await this.menu
      for (let n = 0; this.peekAgain; n++) {
        this.peekAgain = false
        if (n >= PEEKS) throw new LinkLost('the tools keep changing')
        const now = verdictsOf(await c.tools(OPEN_MS))
        // before anything is called: also editor_status only counts as a question when the new list says so
        if ([...now].some(([name, v]) => v !== this.verdicts.get(name))) throw new LinkLost('other tools')
        const s = await this.askState(c, true)
        if (!s || !this.isOurs(s)) throw new LinkLost('not this project')
      }
    })
      .catch(() => {
        if (this.client === mine) this.lose('lost') // any failure: not trusted any more
      })
      .finally(() => (this.peeking = null))
  }

  private isOurs(s: UnityState): boolean {
    return sameFolder(this.deps.real(s.projectPath), this.deps.real(this.deps.project))
  }

  private async askState(c: StdioClient, peek = false): Promise<UnityState | null> {
    const r = await (peek ? this.raw(c, 'editor_status', {}, STATUS_MS) : this.say(c, 'editor_status', {}, STATUS_MS))
    return r.isError ? null : parseState(r.text)
  }

  /** One call. The editor not answering counts as a lost connection, also when `unity mcp` itself goes on. */
  private async say(c: StdioClient, tool: string, args: ExtArgs, timeoutMs: number): Promise<McpAnswer> {
    if (this.menu && this.client === c) throw new MenuOn('a menu is running')
    if (this.peeking && this.client === c) throw new NotSent('being checked') // whoever asks waits first (checked())
    return this.raw(c, tool, args, timeoutMs)
  }
  private async raw(c: StdioClient, tool: string, args: ExtArgs, timeoutMs: number): Promise<McpAnswer> {
    const mine = tool === 'editor_status' && this.client === c ? { n: ++this.asks, waiting: [...this.holds] } : null
    let state: UnityState | null = null
    try {
      const a = await c.call(tool, args, timeoutMs)
      if (isOutage(a)) throw new LinkLost('the editor does not answer')
      if (mine && !a.isError) state = parseState(a.text)
      return a
    } finally {
      if (mine) this.tell(mine, state)
    }
  }
  /** Every state anybody reads is told to the cards that waited when it was asked for (a later one knows a newer state). */
  private tell(q: { n: number; waiting: readonly { seen?: Seen }[] }, state: UnityState | null): void {
    const late = q.n < this.told
    this.told = Math.max(this.told, q.n)
    for (const h of q.waiting) h.seen?.(state, late)
  }

  /** While the tools are being checked nothing is sent. Waits for it; the connection must have passed. */
  private async checked(c: StdioClient): Promise<void> {
    while (this.peeking) {
      if (this.menu) throw new MenuOn('a menu is running') // the check itself waits for it
      await this.peeking
    }
    if (this.client !== c) throw new NotSent('another connection')
  }

  /** the class of a tool after the server's own list was looked at (null = not offered, undefined = not connected yet) */
  verdict(tool: string): ExtKind | null | undefined {
    return this.verdicts.get(tool)
  }

  editor(): string {
    return this.deps.mark()
  }

  /** Runs f on the connection `gen` and on no other one (NotSent when that is over). */
  private async use<T>(gen: number, f: (c: StdioClient) => Promise<T>): Promise<T> {
    const c = this.client
    if (gen !== this.gen || !c?.alive) throw new NotSent('another connection')
    this.busy++
    clearTimeout(this.idle)
    try {
      return await f(c)
    } catch (e) {
      // asked just before a menu began (the menu's own call: it is over by now)
      if (e instanceof LinkLost && this.menu && this.client === c && c.alive) throw new MenuOn('a menu is running')
      // no answer in time: this connection is not trusted any more
      if (e instanceof LinkLost && this.client === c) this.lose(e instanceof LinkSlow ? 'slow' : 'lost')
      throw e instanceof LinkSlow ? new LinkSlow(this.deps.say('slow')) : e
    } finally {
      this.busy--
      this.touch()
    }
  }

  /**
   * What the editor says right now, on the connection `gen`: the open scenes, the top objects of the active one, the
   * objects a change names (handles), and LAST the state (project, play mode, compiling), so nothing slow stands between
   * the state and the change that follows. go = asked before every question; false stops at once. closer = also: no prefab is
   * open for editing, and the first object with everything in it. whole = also a mark of the whole active scene.
   * more = what else is asked about the objects just found (only with tools that count as 'read', or for the list of menus).
   * last = waited for when only the state is left to ask.
   */
  async look(gen: number, handles: readonly string[] = [], go: () => boolean = () => true, closer = false, whole = false, more?: (targets: readonly PinnedObject[]) => Queries | undefined, last?: () => Promise<void>, tests = false): Promise<StateNow | LinkFail> {
    const stop = (why: ExtRefuse, text = ''): LinkFail => ({ ok: false, why, text })
    // tests are about no object: 1.0.1, which cannot tell the top objects only, is just asked which scenes are open, and then nobody knows
    // whether a prefab is open for editing (scene.flat)
    const flat = tests && this.verdicts.get(FLAT) === 'read'
    closer ||= tests && !flat
    const needs = ['editor_status', 'scene_list_open', ...(flat ? [] : ['scene_get_hierarchy']), ...(handles.length || closer ? ['gameobject_find'] : [])]
    try {
      return await this.use(gen, async (c): Promise<StateNow | LinkFail> => {
        if (needs.some((n) => this.verdicts.get(n) !== 'read')) return this.failed('toolMismatch')
        const editor = this.deps.mark()
        const ask = async (name: string, args: ExtArgs): Promise<McpAnswer | null> => {
          await this.checked(c)
          return go() ? this.say(c, name, args, STATUS_MS) : null
        }
        const l = await ask('scene_list_open', {})
        if (!l) return stop('cancelled')
        const scenes = l.isError ? null : parseScenes(l.text)
        const t = flat ? undefined : await ask('scene_get_hierarchy', { depth: 0, 'include-components': false })
        if (t === null) return stop('cancelled')
        const tree = t ? (t.isError ? null : parseTree(t.text)) : flat && scenes ? { name: scenes.name, path: scenes.path, active: true, roots: [] } : null
        const same = !!scenes && !!tree && tree.active && tree.name === scenes.name && tree.path === scenes.path
        const targets: PinnedObject[] = []
        // closer: every object of the open scenes, so the ones below are not asked for one by one
        let all: Found | null = null
        if (closer) {
          const got = scenes && same ? await this.offStage(ask, scenes, tree.roots) : stop('target', UNREAD)
          if ('ok' in got) return got
          all = got.all
        }
        let mark: string | undefined
        if (whole && scenes) {
          const w = await ask('scene_get_hierarchy', { 'include-components': true })
          if (!w) return stop('cancelled')
          const text = w.isError ? '' : parseWhole(w.text, scenes)
          mark = text && createHash('sha256').update(text).digest('hex')
        }
        for (const handle of handles) {
          if (!scenes || !same) return stop('target', UNREAD)
          let path = handle
          let id = ''
          if (all && isGlobalId(handle)) {
            const o = all.find((x) => x.global.toLowerCase() === handle.toLowerCase())
            if (!o) return stop('target', NO_OBJECT)
            path = o.path
            id = o.id
          } else if (isGlobalId(handle)) {
            const r = await ask('scene_get_hierarchy', { root: handle, depth: 0, 'include-components': false })
            if (!r) return stop('cancelled')
            const own = r.isError ? null : parseTree(r.text)
            if (own?.roots.length !== 1) return stop('target', NO_OBJECT)
            path = own.roots[0].path
            id = own.roots[0].id
          }
          let found: Found | null
          if (all) found = all.filter((o) => o.path === path)
          else {
            const f = await ask('gameobject_find', { 'hierarchy-path': path })
            if (!f) return stop('cancelled')
            found = f.isError ? null : parseFound(f.text)
          }
          if (!found?.length) return stop('target', NO_OBJECT)
          id ||= found[0].id
          const whole = all && !targets.length
          const r = await ask('scene_get_hierarchy', whole ? { root: id, 'include-components': true } : { root: id, depth: 0, 'include-components': false })
          if (!r) return stop('cancelled')
          const pin = pinObject(handle, found, id, r.isError ? null : parseTree(r.text), scenes)
          if ('problem' in pin) return stop('target', pin.problem)
          if (!all || !whole) {
            targets.push(pin)
            continue
          }
          const inside = parseInside(r.text)
          if (!inside) return stop('target', NO_OBJECT)
          const up = parentPath(pin.path)
          const above = all.filter((o) => o.path === up)
          targets.push({
            ...pin,
            key: JSON.stringify([pin.key, createHash('sha256').update(inside.text).digest('hex')]),
            inside: { count: inside.count, names: inside.names, components: inside.components, link: linkOf(found.find((o) => o.id === id)?.global ?? ''), above: !up ? null : above.length === 1 ? linkOf(above[0].global) : '' }
          })
        }
        const reads: McpAnswer[] = []
        const next = more?.(targets)
        for (let q = next?.(reads); q; q = next?.(reads)) {
          const lists = q.tool === MENU_TOOL && !Object.keys(q.args).length && !!this.verdicts.get(MENU_TOOL)
          if (!lists && this.verdicts.get(q.tool) !== 'read') return this.failed('toolMismatch')
          const a = await ask(q.tool, q.args)
          if (!a) return stop('cancelled')
          reads.push(a)
        }
        await last?.()
        let state: UnityState | null
        // the tools changed around the last question: only an answer after that check counts
        do {
          await this.checked(c)
          if (!go()) return stop('cancelled')
          state = await this.askState(c)
        } while (this.peeking)
        if (!state) {
          this.lose('lost')
          return stop('not-connected')
        }
        if (!this.isOurs(state)) {
          this.drop('failed', 'wrongProject')
          return this.failed('wrongProject')
        }
        return {
          state,
          editor: this.deps.mark() === editor ? editor : '',
          scene: scenes && tree && same ? { label: scenes.label, key: scenes.key, place: placeOf(scenes), saved: !!scenes.path, roots: tree.roots.map((r) => r.id), count: scenes.count, path: scenes.path, open: scenes.open, ...(flat ? { flat } : {}), ...(mark === undefined ? {} : { whole: mark }) } : null,
          targets,
          reads
        }
      })
    } catch (e) {
      return e instanceof MenuOn ? this.failed('menu') : e instanceof LinkSlow ? this.failed('slow') : stop('not-connected')
    }
  }

  /**
   * Is the editor in its normal mode? Neither its state nor the list of scenes tells that a prefab is open for editing (seen
   * on 6000.3), but finding objects finds that prefab too: a top object that is in none of the open scenes. all = what it
   * found.
   */
  private async offStage(ask: (name: string, args: ExtArgs) => Promise<McpAnswer | null>, scenes: OpenScenes, roots: readonly { id: string }[]): Promise<{ all: Found } | LinkFail> {
    const no = (why: ExtRefuse, text = ''): LinkFail => ({ ok: false, why, text })
    const known = new Set(roots.map((r) => r.id))
    for (const path of scenes.others) {
      const o = path ? await ask('scene_get_hierarchy', { path, depth: 0, 'include-components': false }) : undefined
      if (o === null) return no('cancelled')
      const t = o && !o.isError ? parseTree(o.text) : null
      if (!t || t.path !== path) return no('target', '함께 열려 있는 다른 장면을 확인하지 못해 바꾸지 않았어요. 사용자에게 장면을 하나만 열어 달라고 하세요.')
      for (const r of t.roots) known.add(r.id)
    }
    const f = await ask('gameobject_find', { type: 'UnityEngine.Transform' })
    if (!f) return no('cancelled')
    const all = f.isError ? null : parseFound(f.text)
    if (!all) return no('target', UNREAD)
    return all.some((o) => !parentPath(o.path) && !known.has(o.id)) ? no('editor-busy', PREFAB_MODE) : { all }
  }

  /** the scene an object is in now ('' = not known) */
  async where(gen: number, id: string): Promise<string> {
    if (this.verdicts.get('scene_get_hierarchy') !== 'read') return ''
    try {
      const r = await this.call(gen, 'scene_get_hierarchy', { root: id, depth: 0, 'include-components': false }, STATUS_MS)
      const t = r.isError ? null : parseTree(r.text)
      return t && t.roots.length === 1 && t.roots[0].id === id ? placeOf(t) : ''
    } catch {
      return ''
    }
  }

  /** Does the editor say that this object is not there any more? (false = it is, or not known) */
  async gone(gen: number, id: string): Promise<boolean> {
    if (this.verdicts.get('scene_get_hierarchy') !== 'read') return false
    try {
      return isNotThere(await this.call(gen, 'scene_get_hierarchy', { root: id, depth: 0, 'include-components': false }, STATUS_MS))
    } catch {
      return false
    }
  }

  /** A change is never held back here: what was looked at before it would be old by then (NotSent, the gate looks again). */
  call(gen: number, tool: string, args: ExtArgs, timeoutMs: number, go: () => boolean = () => true): Promise<McpAnswer> {
    return this.use(gen, async (c) => {
      if (this.verdicts.get(tool) === 'read' && this.peeking) await this.checked(c)
      if (!go()) throw new NotSent('withdrawn')
      const sent = this.say(c, tool, args, timeoutMs)
      if (tool !== MENU_TOOL) return sent
      const over = (this.menu = sent.catch(() => undefined))
      return sent.finally(() => {
        if (this.menu === over) this.menu = null
      })
    })
  }

  /** Every menu the editor has now, for the person to pick from. Without a path the tool only lists (looked up in its schema:
   *  ./unityCore.ts, and tried). */
  async menus(gen: number, go: () => boolean): Promise<string[] | LinkFail> {
    const no = (why: ExtRefuse, text = ''): LinkFail => ({ ok: false, why, text })
    try {
      return await this.use(gen, async (c): Promise<string[] | LinkFail> => {
        await this.checked(c)
        if (!this.verdicts.get(MENU_TOOL)) return this.failed('toolMismatch')
        if (!go()) return no('cancelled')
        const a = await this.say(c, MENU_TOOL, {}, STATUS_MS)
        await this.checked(c)
        if (!go()) return no('cancelled')
        const s = await this.askState(c)
        if (!s) return no('not-connected')
        if (!this.isOurs(s)) {
          this.drop('failed', 'wrongProject')
          return this.failed('wrongProject')
        }
        // its menus are about to be other ones
        if (s.compiling || s.reloading) return this.failed('busy')
        return (a.isError ? null : parseMenus(a.text)) ?? no('not-connected')
      })
    } catch (e) {
      return e instanceof MenuOn ? this.failed('menu') : e instanceof LinkSlow ? this.failed('slow') : no('not-connected')
    }
  }
}

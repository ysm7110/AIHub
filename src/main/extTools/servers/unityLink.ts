// [cc/ext] One `unity mcp` per project: started when an AI (or [테스트]) needs it, ended after 5 idle minutes. It is
// pinned to the project (--project-path), offers itself only our tools (--tools), and is used only after the editor
// itself said it has this very project open: until then nobody else sees the connection. The app's own questions
// (state, scenes, objects) follow the same rule as the AI's: only a tool that counts as 'read' is called.
// No electron here (the app's side: ./unity.ts).
import type { ExtLinkState } from '../../../shared/ipc'
import { projectKey, type ExtRefuse } from '../gateCore'
import { LinkLost, NotSent, StdioClient, type McpAnswer } from './stdioClient'
import { serverVerdict, type ExtArgs, type ExtKind } from './toolCore'
import { NO_OBJECT, UNITY_TOOLS, isGlobalId, parseFound, parseScenes, parseState, parseTree, pinObject, type PinnedObject, type UnityState } from './unityCore'

const IDLE_MS = 5 * 60_000
const OPEN_MS = 15_000
const STATUS_MS = 15_000

export type LinkFail = { ok: false; why: ExtRefuse; text: string }
export interface StateNow {
  state: UnityState
  /** this start of the editor ('' = not known) */
  editor: string
  /** null = not readable. place = the active one (as where() tells it); saved = it has a file; roots = the numbers of
   *  its top objects; count = open scenes */
  scene: { label: string; key: string; place: string; saved: boolean; roots: string[]; count: number } | null
  /** the objects asked for, in order */
  targets: PinnedObject[]
}
export interface LinkHold {
  release: () => void
}

export interface UnityLinkDeps {
  /** the real project folder */
  project: string
  /** links resolved */
  real: (p: string) => string
  /** the CLI and its environment, or why it cannot start (plain Korean) */
  program: () => Promise<{ exe: string; env: Record<string, string>; release: () => void } | { problem: string }>
  /** changes with every start of the editor on this project ('' = not known) */
  mark: () => string
  changed: () => void
  idleMs?: number
}

const placeOf = (s: { name: string; path: string }): string => JSON.stringify([s.name, s.path])

const CHANGED = 'Unity CLI 의 도구 모양이 AI Hub 가 아는 것과 달라 연결하지 않았어요. Unity CLI 와 연결 패키지, AI Hub 를 새 버전으로 맞춰 주세요.'
const CLOSED = 'Unity 에디터가 이 프로젝트로 열려 있지 않거나 연결 패키지가 준비되지 않았어요. Unity 창에서 [에디터 열기]를 누르고, 다 열린 뒤 다시 해 주세요.'

export class UnityLink {
  state: ExtLinkState = 'off'
  problem = ''
  /** another number = another connection (a card belongs to one) */
  gen = 0
  private client: StdioClient | null = null
  /** being checked: not used by anybody yet */
  private candidate: StdioClient | null = null
  private opening: Promise<{ ok: true; gen: number } | LinkFail> | null = null
  private holds = new Set<{ lost: () => void }>()
  private verdicts = new Map<string, ExtKind | null>()
  private idle: NodeJS.Timeout | undefined
  private busy = 0
  private closed = false

  private deps: UnityLinkDeps

  constructor(deps: UnityLinkDeps) {
    this.deps = deps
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

  private drop(state: ExtLinkState, problem = ''): void {
    const c = this.client
    this.client = null
    clearTimeout(this.idle)
    this.verdicts = new Map()
    c?.close()
    this.set(state, problem)
    const waiting = [...this.holds]
    this.holds.clear()
    for (const h of waiting) h.lost()
  }

  /** A card waits: the connection is not ended for being idle; lost = it is gone (called once). */
  hold(gen: number, lost: () => void): LinkHold {
    const h = { lost }
    if (gen !== this.gen || !this.client?.alive) {
      lost()
      return { release: () => undefined }
    }
    this.holds.add(h)
    clearTimeout(this.idle)
    return {
      release: () => {
        if (this.holds.delete(h)) this.touch()
      }
    }
  }

  /** App quit: the program is ended now, nothing is left behind. */
  dispose(): void {
    this.closed = true
    clearTimeout(this.idle)
    this.candidate?.kill()
    this.client?.kill()
    this.client = this.candidate = null
    this.verdicts = new Map()
    this.state = 'off'
  }

  ensure(): Promise<{ ok: true; gen: number } | LinkFail> {
    if (this.closed) return Promise.resolve({ ok: false, why: 'ended', text: '' })
    if (!this.opening && this.client?.alive) return Promise.resolve({ ok: true, gen: this.gen })
    this.opening ??= this.open().finally(() => (this.opening = null))
    return this.opening
  }

  private async open(): Promise<{ ok: true; gen: number } | LinkFail> {
    this.verdicts = new Map()
    this.set('connecting')
    const fail = (why: ExtRefuse, text: string): LinkFail => {
      const c = this.candidate
      this.candidate = null
      c?.close()
      if (!this.closed) this.drop('failed', text)
      return { ok: false, why, text }
    }
    const p = await this.deps.program().catch(() => ({ problem: 'Unity CLI 를 준비하지 못했어요.' }))
    if ('problem' in p) return fail('not-connected', p.problem)
    if (this.closed) {
      p.release()
      return { ok: false, why: 'ended', text: '' }
    }
    let c: StdioClient
    try {
      const args = ['mcp', '--project-path', this.deps.project, '--tools', UNITY_TOOLS.map((t) => t.name).join(','), '--no-banner', '--non-interactive']
      c = new StdioClient(p.exe, args, { cwd: this.deps.project, env: p.env })
    } catch {
      p.release()
      return fail('not-connected', 'Unity CLI(unity.exe)를 바로 실행할 수 없는 설치 방식이에요. Unity 창 ① 에서 다시 설치해 주세요.')
    }
    this.candidate = c
    c.onExit = () => {
      p.release()
      // nothing is running now; the next call starts it again
      if (this.client === c && !this.closed) this.drop('off')
    }
    let verdicts: Map<string, ExtKind | null>
    try {
      const tools = await c.open(OPEN_MS)
      if (!tools.length) return fail('not-connected', CLOSED)
      const byName = new Map(tools.map((t) => [(t as { name?: unknown } | null)?.name, t]))
      verdicts = new Map(UNITY_TOOLS.map((d) => [d.name, serverVerdict(d, byName.get(d.name))]))
      if (verdicts.get('editor_status') !== 'read') return fail('tool-changed', CHANGED)
      const s = await this.askState(c)
      if (!s) return fail('not-connected', CLOSED)
      if (!this.isOurs(s)) return fail('wrong-project', '연결된 Unity 가 이 방의 프로젝트가 아니에요. 이 방의 프로젝트를 Unity 로 열어 주세요.')
    } catch {
      return fail('not-connected', CLOSED)
    }
    if (this.closed || !c.alive) return fail(this.closed ? 'ended' : 'not-connected', this.closed ? '' : CLOSED)
    // every check passed: from here on others may use it
    this.candidate = null
    this.client = c
    this.verdicts = verdicts
    this.gen++
    this.set('connected')
    this.touch()
    return { ok: true, gen: this.gen }
  }

  private isOurs(s: UnityState): boolean {
    return projectKey(this.deps.real(s.projectPath)) === projectKey(this.deps.real(this.deps.project))
  }

  private async askState(c: StdioClient): Promise<UnityState | null> {
    const r = await c.call('editor_status', {}, STATUS_MS)
    return r.isError ? null : parseState(r.text)
  }

  /** the class of a tool after the server's own list was looked at (null = not offered, undefined = not connected yet) */
  verdict(tool: string): ExtKind | null | undefined {
    return this.verdicts.get(tool)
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
      // no answer in time: this connection is not trusted any more
      if (e instanceof LinkLost && this.client === c) this.drop('failed', 'Unity 와의 연결이 끊겼어요. 에디터가 열려 있는지 확인해 주세요. 다음 요청 때 다시 연결해요.')
      throw e
    } finally {
      this.busy--
      this.touch()
    }
  }

  /**
   * What the editor says right now, on the connection `gen`: the open scenes, the top objects of the active one, the
   * objects a change names (handles), and LAST the state (project, play mode, compiling), so nothing slow stands between
   * the state and the change that follows. go = asked before every question; false stops at once.
   */
  async look(gen: number, handles: readonly string[] = [], go: () => boolean = () => true): Promise<StateNow | LinkFail> {
    const stop = (why: ExtRefuse, text = ''): LinkFail => ({ ok: false, why, text })
    const needs = ['editor_status', 'scene_list_open', 'scene_get_hierarchy', ...(handles.length ? ['gameobject_find'] : [])]
    try {
      return await this.use(gen, async (c): Promise<StateNow | LinkFail> => {
        if (needs.some((n) => this.verdicts.get(n) !== 'read')) return stop('tool-changed', CHANGED)
        const editor = this.deps.mark()
        const ask = async (name: string, args: ExtArgs): Promise<McpAnswer | null> => (go() ? c.call(name, args, STATUS_MS) : null)
        const l = await ask('scene_list_open', {})
        if (!l) return stop('cancelled')
        const scenes = l.isError ? null : parseScenes(l.text)
        const t = await ask('scene_get_hierarchy', { depth: 0, 'include-components': false })
        if (!t) return stop('cancelled')
        const tree = t.isError ? null : parseTree(t.text)
        const same = !!scenes && !!tree && tree.active && tree.name === scenes.name && tree.path === scenes.path
        const targets: PinnedObject[] = []
        for (const handle of handles) {
          if (!scenes || !same) return stop('target', '열린 장면을 확인하지 못해 바꾸지 않았어요.')
          let path = handle
          let id = ''
          if (isGlobalId(handle)) {
            const r = await ask('scene_get_hierarchy', { root: handle, depth: 0, 'include-components': false })
            if (!r) return stop('cancelled')
            const own = r.isError ? null : parseTree(r.text)
            if (own?.roots.length !== 1) return stop('target', NO_OBJECT)
            path = own.roots[0].path
            id = own.roots[0].id
          }
          const f = await ask('gameobject_find', { 'hierarchy-path': path })
          if (!f) return stop('cancelled')
          const found = f.isError ? null : parseFound(f.text)
          if (!found?.length) return stop('target', NO_OBJECT)
          id ||= found[0].id
          const r = await ask('scene_get_hierarchy', { root: id, depth: 0, 'include-components': false })
          if (!r) return stop('cancelled')
          const pin = pinObject(handle, found, id, r.isError ? null : parseTree(r.text), scenes)
          if ('problem' in pin) return stop('target', pin.problem)
          targets.push(pin)
        }
        if (!go()) return stop('cancelled')
        const state = await this.askState(c)
        if (!state) {
          this.drop('failed', CLOSED)
          return stop('not-connected', CLOSED)
        }
        if (!this.isOurs(state)) {
          this.drop('failed', '연결된 Unity 가 이 방의 프로젝트가 아니에요.')
          return stop('wrong-project')
        }
        return {
          state,
          editor: this.deps.mark() === editor ? editor : '',
          scene: scenes && tree && same ? { label: scenes.label, key: scenes.key, place: placeOf(scenes), saved: !!scenes.path, roots: tree.roots.map((r) => r.id), count: scenes.count } : null,
          targets
        }
      })
    } catch {
      return stop('not-connected')
    }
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

  call(gen: number, tool: string, args: ExtArgs, timeoutMs: number): Promise<McpAnswer> {
    return this.use(gen, (c) => c.call(tool, args, timeoutMs))
  }
}

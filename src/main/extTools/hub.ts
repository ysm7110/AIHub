// [cc/ext] The gate: every external tool call of every room passes here, in the app's main process. For each call it
// looks up the room by the ticket's session (never by what the relay says), checks tool, values and the room's
// permission of this very moment, asks the person for a change, checks everything again and only then calls the program.
// The app's side (rooms, cards, database) comes in as HubDeps, so the whole flow runs in tests without the app.
import type { ExtCardInfo, ExtServerId } from '../../shared/ipc'
import {
  Locks,
  currentAccess,
  cutResult,
  refusal,
  refusalDetail,
  refuseText,
  sameBase,
  type CallState,
  type CardBase,
  type ExtAccess,
  type ExtRefuse
} from './gateCore'
import { UNSURE_MARK } from './serverCore'
import type { McpAnswer } from './servers/stdioClient'
import { cardValues, checkArgs, inputSchema, type ExtArgs, type ExtKind, type ExtToolDef } from './servers/toolCore'
import { LinkLost, LinkSlow, NotSent } from './servers/stdioClient'
import type { PinnedObject } from './servers/unityCore'
import type { LinkFail, LinkHold, StateNow } from './servers/unityLink'

const READ_MS = 60_000
export const CHANGE_MS = 2 * 60_000
/** a change is sent within this time after it was asked for, or never (the card itself: 5 minutes). The AI's side waits
 *  longer (./serverCore.ts EXT_TIMEOUT_SEC), so nothing runs that it has given up on. */
export const SEND_BY_MS = 6 * 60_000
/** what was looked at right before a change is this old at most when the change is sent */
const FRESH_MS = 2000
export const MAX_AT_ONCE = 8
/** an editor that only compiles or loads is looked at again this long before a change is refused (never after the card) */
const BUSY_WAIT_MS = 40_000
const BUSY_STEP_MS = 2000

/** one run with external tools (made when the run starts, found again by its ticket) */
export interface ExtSession {
  runId: string
  roomId: string
  serverId: ExtServerId
  ai: 'Claude' | 'Codex'
  /** projectKey() of the folder this run was started for */
  project: string
  /** that folder as shown */
  target: string
  ceiling: ExtAccess
}

/** a program's connection as the gate needs it (./servers/unityLink.ts). gen = which connection: everything after
 *  ensure() names it, so a request never goes on over another one. */
export interface ExtLink {
  /** aborted = the request does not wait any longer */
  ensure(signal?: AbortSignal): Promise<{ ok: true; gen: number } | LinkFail>
  verdict(tool: string): ExtKind | null | undefined
  look(gen: number, handles: readonly string[], go: () => boolean, closer?: boolean): Promise<StateNow | LinkFail>
  /** the scene an object is in ('' = not known), told like StateNow.scene.place */
  where(gen: number, id: string): Promise<string>
  /** go = asked right before it is sent */
  call(gen: number, tool: string, args: ExtArgs, timeoutMs: number, go?: () => boolean): Promise<McpAnswer>
  hold(gen: number, lost: () => void): LinkHold
}

/** A change that needs a file of ours first. key = that file (content, guid and .meta) when it is there already with exactly
 *  this content and is used again; '' = it is not there and will be made. Both
 *  calls are made up by the app: tool names and values never come from the AI as they are. */
export interface FileFirst {
  path: string
  key: string
  write: { tool: string; args: ExtArgs }
  then: { tool: string; args: ExtArgs }
}
/** key = what must stay the same until the change runs; notes = more lines for the card */
export type Checked = { key: string[]; notes: ExtCardInfo['values']; file?: FileFirst } | { problem: string }

/** what the server module knows (./servers/unityCore.ts) */
export interface ExtProgram {
  name: string
  tools: readonly ExtToolDef[]
  busy: (s: StateNow['state']) => string
  /** busy, but over by itself in a moment */
  passing: (s: StateNow['state']) => boolean
  word: (field: string, value: string) => string
  /** the answer of a change: the object it is about, refused by the program, or null = what happened is not known */
  result: (a: McpAnswer, sent: { def: ExtToolDef; args: ExtArgs }) => { done: true; id: string } | { done: false } | null
  /** reads what `check` needs and must not wait for (whole files). Never throws; takes as long as it takes */
  prepare: (def: ExtToolDef, args: ExtArgs, project: string, signal: AbortSignal) => Promise<void>
  /** the answer of FileFirst.write: 'odd' = the file is there but is not what it should be, 'no' = nothing was written */
  made: (a: McpAnswer, path: string) => 'made' | 'odd' | 'no' | null
  /** what else this change must meet (files, the object's place): before the card and again right before it is sent, so it
   *  waits for nothing. targets = the objects of def.refs that were given, by field */
  check: (def: ExtToolDef, args: ExtArgs, targets: Readonly<Record<string, PinnedObject>>, project: string) => Checked
}

export type CardAnswer = { ok: true } | { ok: false; why: 'denied' | 'no-answer' | 'cancelled'; text?: string }

export interface CallRecord {
  session: ExtSession
  tool: string
  kind: ExtKind
  decision: 'auto' | 'allowed' | 'refused'
  /** '' = not run */
  outcome: '' | 'ok' | 'fail' | 'unsure'
  reason: ExtRefuse | ''
  ms: number
}

export interface HubDeps {
  /** the room and run as they are at this moment (synchronous: nothing can happen between the check and the call) */
  now: (s: ExtSession) => { state: CallState; roomName: string }
  link: (s: ExtSession) => ExtLink
  program: (id: ExtServerId) => ExtProgram
  label: (tool: string) => string
  ask: (s: ExtSession, tool: string, card: ExtCardInfo, signal: AbortSignal) => Promise<CardAnswer>
  record: (r: CallRecord) => void
  lockChanged: (project: string) => void
  clock?: () => number
  busyWaitMs?: number
  busyStepMs?: number
}

export type Reply = { ok: true; text: string; isError: boolean } | { ok: false; reason: ExtRefuse; text: string }

const UNSURE = `${UNSURE_MARK} 실행하던 중에 연결이 끊기거나 답이 늦어, 바뀌었는지 알 수 없어요. 다시 보내지 말고 먼저 조회해서 됐는지 확인하세요.`
const ELSEWHERE = `${UNSURE_MARK} 바꾸기는 보냈지만, 결과가 승인한 장면의 물체인지 확인하지 못했어요. 다시 보내지 말고 먼저 조회해서 어디에 됐는지 확인하고 사용자에게 알려 주세요.`
const WRITE_MS = 60_000
const leftFile = (path: string, why: string): string =>
  `모델을 가리키는 파일(${path})까지만 됐고 장면에는 아직 놓지 않았어요. 이유: ${why} AI Hub 는 그 파일을 지우지 않았어요. 그대로 있으면 다음 요청 때 다시 써요. 이 사실을 사용자에게 알려 주세요.`
const oddFile = (path: string): string =>
  `모델을 가리키는 파일(${path})을 만들었지만 Unity 가 프리팹으로 읽지 못해 장면에 놓지 않았어요. 다시 요청해도 같으니, 사용자에게 Unity 콘솔을 보고 그 파일을 지워 달라고 알려 주세요.`
const fileUnsure = (path: string): string =>
  `${UNSURE_MARK} 장면에는 아무것도 놓지 않았어요. 모델을 가리키는 파일(${path})이 만들어졌는지는 알 수 없어요. 다시 보내지 말고 먼저 asset_find 로 확인하세요.`
const CARD_LOST = '승인을 기다리는 동안 프로그램과의 연결이 끊겨 실행하지 않았어요. 바뀐 것은 없어요. 지금 상태를 다시 확인한 뒤 필요하면 다시 요청하세요.'
const SLOW = 'Unity 의 답이 느려 지금 상태를 확실히 알 수 없어서 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'

class Refused extends Error {
  readonly why: ExtRefuse
  readonly detail: string
  /** asking again in a moment may help */
  passing = false
  constructor(why: ExtRefuse, detail = '') {
    super(why)
    this.why = why
    this.detail = detail
  }
}

/** one request on its way */
interface Req {
  s: ExtSession
  /** the room's settings number when it came in (withdraw) */
  epoch: number
  ctl: AbortController
  /** not sent after this */
  until: number
  /** the program's connection ended while a card was open */
  lost: boolean
  claimed: boolean
}

type Rec = Omit<CallRecord, 'ms'>
type Base = { base: CardBase; scene: string; place: string; fixed: ExtArgs; shown: ExtArgs; notes: ExtCardInfo['values']; file?: FileFirst }

export class ExtHub {
  readonly locks = new Locks()
  /** changes of one project run one after another */
  private queue = new Map<string, Promise<unknown>>()
  private epochs = new Map<string, number>()
  private live = new Set<Req>()

  private d: HubDeps

  constructor(d: HubDeps) {
    this.d = d
  }

  /**
   * The person blocked the room, switched it off, lowered its permission or changed its folder: every request that came
   * in before counts as withdrawn, also one that was allowed already and waits its turn, and also when the setting is
   * put back right after. (A change that was already sent cannot be taken back.)
   */
  withdraw(roomId: string): void {
    this.epochs.set(roomId, this.epoch(roomId) + 1)
    for (const r of [...this.live]) if (r.s.roomId === roomId) r.ctl.abort()
  }
  private epoch(roomId: string): number {
    return this.epochs.get(roomId) ?? 0
  }

  /** The tools a session is shown now (a change is never listed where it would be refused). */
  list(s: ExtSession): unknown[] {
    const a = currentAccess(this.d.now(s).state)
    if (a === 'none') return []
    const link = this.d.link(s)
    return this.d.program(s.serverId).tools.flatMap((t) => {
      const seen = link.verdict(t.name)
      if (seen === null) return []
      const kind = seen ?? t.kind
      if (kind === 'change' && a !== 'ask') return []
      return [
        {
          name: t.name,
          description: t.desc,
          inputSchema: inputSchema(t),
          annotations: { readOnlyHint: kind === 'read', destructiveHint: false, idempotentHint: kind === 'read', openWorldHint: false }
        }
      ]
    })
  }

  /** Never throws. */
  async call(s: ExtSession, tool: string, raw: unknown, signal: AbortSignal): Promise<Reply> {
    const t0 = this.clock()
    const def = this.d.program(s.serverId).tools.find((t) => t.name === tool)
    const rec: Rec = { session: s, tool: def ? tool : '?', kind: def?.kind ?? 'change', decision: 'refused', outcome: '', reason: '' }
    const r: Req = { s, epoch: this.epoch(s.roomId), ctl: new AbortController(), until: t0 + SEND_BY_MS, lost: false, claimed: false }
    const gone = (): void => r.ctl.abort()
    if (signal.aborted) gone()
    else signal.addEventListener('abort', gone, { once: true })
    this.live.add(r)
    try {
      if (!def) throw new Refused('unknown-tool')
      return await this.run(r, def, raw, rec)
    } catch (e) {
      const why = e instanceof Refused ? e.why : 'not-connected'
      rec.reason = why
      return { ok: false, reason: why, text: refuseText(why, e instanceof Refused ? e.detail : '') }
    } finally {
      this.live.delete(r)
      signal.removeEventListener('abort', gone)
      if (r.claimed) this.lock(s.project, () => this.locks.leave(s.project, s.runId))
      try {
        this.d.record({ ...rec, ms: this.clock() - t0 })
      } catch {
        /* the record never decides anything */
      }
    }
  }

  private clock(): number {
    return (this.d.clock ?? Date.now)()
  }

  /** Asked again after everything that was waited for. */
  private check(r: Req, kind: ExtKind): void {
    const why = refusal(this.d.now(r.s).state, kind) ?? (r.epoch !== this.epoch(r.s.roomId) ? 'withdrawn' : r.lost ? 'not-connected' : r.ctl.signal.aborted ? 'cancelled' : kind === 'change' && this.clock() > r.until ? 'expired' : null)
    if (why) throw new Refused(why, why === 'not-connected' ? CARD_LOST : '')
  }

  /** a step of the project lock; tells when who holds it is another one now */
  private lock<T>(project: string, f: () => T): T {
    const before = this.locks.holder(project)?.runId
    const out = f()
    if (this.locks.holder(project)?.runId !== before) this.tell(project)
    return out
  }

  /** only the screen: a problem there never changes what is said about a request */
  private tell(project: string): void {
    try {
      this.d.lockChanged(project)
    } catch {
      /* seen at the next change */
    }
  }

  /** The project belongs to the run that asked first, from the moment it asked. */
  private claim(r: Req): void {
    const { s } = r
    if (r.claimed) return
    const got = this.lock(s.project, () => this.locks.claim(s.project, { runId: s.runId, roomId: s.roomId, roomName: this.d.now(s).roomName }))
    if (!got.ok) throw new Refused('locked', `지금 '${got.by.roomName}' 방이 이 프로젝트를 고치는 중이라 바꾸지 않았어요. 그 방의 작업이 끝난 뒤 다시 해 주세요.`)
    r.claimed = true
  }

  private async run(r: Req, def: ExtToolDef, raw: unknown, rec: Rec): Promise<Reply> {
    this.check(r, def.kind)
    const checked = checkArgs(def, raw)
    if (!checked.ok) throw new Refused('bad-args', `보낸 값이 맞지 않아 실행하지 않았어요. ${checked.why}`)
    const args = checked.args
    if (def.kind === 'change') this.claim(r)
    const link = this.d.link(r.s)
    const s0 = r.s.project
    const patient = this.clock() + (this.d.busyWaitMs ?? BUSY_WAIT_MS)
    let again = false
    for (;;) {
      const up = await link.ensure(r.ctl.signal)
      if (!up.ok) {
        this.check(r, def.kind) // switched off, blocked or stopped while it waited: that is the reason
        throw new Refused(up.why, up.text)
      }
      // the server's own marks may only make it stricter
      const kind = link.verdict(def.name)
      if (!kind) throw new Refused('tool-changed')
      rec.kind = kind
      this.check(r, kind) // the connection took a moment
      if (kind === 'change') {
        this.claim(r)
        let first: Base
        try {
          await this.d.program(r.s.serverId).prepare(def, args, r.s.target, r.ctl.signal)
          first = await this.base(r, def, args, link, up.gen)
        } catch (e) {
          // the connection was lost before there was a card: only looked so far, so once more over the new one
          if (!again && e instanceof Refused && e.why === 'not-connected') {
            again = true
            continue
          }
          if (e instanceof Refused && e.passing && this.clock() < patient) {
            await this.pause(r)
            this.check(r, kind)
            continue
          }
          throw e
        }
        return this.change(r, def, args, first, link, up.gen, rec)
      }
      rec.decision = 'auto'
      let a: McpAnswer
      try {
        a = await link.call(up.gen, def.name, args, READ_MS, () => !r.ctl.signal.aborted)
      } catch (e) {
        this.check(r, kind)
        // reading twice changes nothing; what was too slow would only be slow again
        if (!again && (e instanceof NotSent || (e instanceof LinkLost && !(e instanceof LinkSlow)))) {
          again = true
          continue
        }
        rec.outcome = 'fail'
        if (e instanceof LinkSlow) throw new Refused('editor-busy', e.message)
        throw new Refused('not-connected')
      }
      rec.outcome = a.isError ? 'fail' : 'ok'
      this.check(r, kind) // blocked or stopped meanwhile: what was read is not handed over
      if (!a.isError && this.locks.open(s0) === 'unsure') await this.lookAfter(s0, link, up.gen, () => !r.ctl.signal.aborted)
      this.check(r, kind)
      return { ok: true, text: cutResult(a.text), isError: a.isError }
    }
  }

  /** waits a moment, or until the request is withdrawn */
  private pause(r: Req): Promise<void> {
    return new Promise((done) => {
      const over = (): void => {
        clearTimeout(t)
        r.ctl.signal.removeEventListener('abort', over)
        done()
      }
      const t = setTimeout(over, this.d.busyStepMs ?? BUSY_STEP_MS)
      r.ctl.signal.addEventListener('abort', over, { once: true })
    })
  }

  /**
   * A change without a known result: a complete look at the program that began after it (project, state, open scenes)
   * lets an update go on. Who may change the project next is not touched: that still takes its own new look.
   */
  async lookAfter(project: string, link: ExtLink, gen: number, go: () => boolean): Promise<StateNow | LinkFail> {
    const mark = this.locks.mark()
    const now = await link.look(gen, [], go)
    if (!('ok' in now) && now.scene && now.editor && now.state.ready) this.locks.looked(project, mark)
    return now
  }

  /** The program's state for a change, or a refusal. */
  private async base(r: Req, def: ExtToolDef, args: ExtArgs, link: ExtLink, gen: number): Promise<Base> {
    const { s } = r
    const refs = (def.refs ?? []).filter((k) => typeof args[k] === 'string')
    const mark = this.locks.mark()
    const now = await link.look(gen, refs.map((k) => args[k] as string), () => !r.ctl.signal.aborted, def.closer)
    this.check(r, 'change')
    if ('ok' in now) throw new Refused(now.why, now.text)
    const program = this.d.program(s.serverId)
    const busy = program.busy(now.state)
    if (busy) {
      const e = new Refused('editor-busy', busy)
      e.passing = program.passing(now.state)
      throw e
    }
    if (!now.scene) throw new Refused('editor-busy', '열린 장면을 확인하지 못해 바꾸지 않았어요. Unity 에서 장면을 연 뒤 다시 해 주세요.')
    if (!now.editor) throw new Refused('editor-busy', '어느 에디터인지 확인하지 못해 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.')
    if (!now.scene.saved && !now.scene.roots.length) throw new Refused('editor-busy', '저장하지 않은 빈 장면은 다른 장면과 구별할 수 없어 바꾸지 않아요. 장면을 먼저 저장해 달라고 사용자에게 알려 주세요.')
    const free = def.needsOneSceneWithout
    if (free && args[free] === undefined && now.scene.count !== 1) throw new Refused('target', `장면이 여러 개 열려 있으면 어느 장면에 만들어질지 정할 수 없어요. 활성 장면에 있는 물체를 ${free} 로 정해서 다시 요청하거나, 사용자에게 장면을 하나만 열어 달라고 하세요.`)
    if (def.needsOneScene && now.scene.count !== 1) throw new Refused('target', '장면이 여러 개 열려 있으면 어느 장면에 놓일지 정할 수 없어요. 사용자에게 장면을 하나만 열어 달라고 하세요.')
    const more = program.check(def, args, Object.fromEntries(refs.map((k, i) => [k, now.targets[i]])), s.target)
    if ('problem' in more) throw new Refused('target', more.problem)
    // the scenes were read after everything sent before: what an earlier change did is visible now
    this.locks.stateRead(s.project, s.runId, mark)
    const pinned = (f: (i: number) => string): ExtArgs => ({ ...args, ...Object.fromEntries(refs.map((k, i) => [k, f(i)])) })
    return {
      base: { link: gen, editor: now.editor, scene: now.scene.key, roots: now.scene.roots, dirty: now.state.dirty === true, loads: now.state.loads, targets: [...now.targets.map((t) => t.key), ...more.key] },
      scene: now.scene.label,
      place: now.scene.place,
      fixed: pinned((i) => now.targets[i].id),
      shown: pinned((i) => now.targets[i].path),
      notes: more.notes,
      ...(more.file ? { file: more.file } : {})
    }
  }

  /** first = the state the card stands for. From here on nothing is ever asked or sent again over another connection. */
  private async change(r: Req, def: ExtToolDef, args: ExtArgs, first: Base, link: ExtLink, gen: number, rec: Rec): Promise<Reply> {
    const { s } = r
    const program = this.d.program(s.serverId)
    const hold = link.hold(gen, () => {
      r.lost = true
      r.ctl.abort()
    })
    try {
      this.check(r, 'change')
      const card: ExtCardInfo = {
        serverId: s.serverId,
        program: program.name,
        ai: s.ai,
        roomName: this.d.now(s).roomName,
        project: s.target.split(/[\\/]/).filter(Boolean).pop() ?? s.target,
        target: s.target,
        scene: first.scene,
        action: this.d.label(def.name),
        values: [...cardValues(def, first.shown, program.word), ...first.notes]
      }
      this.locks.cardShown(s.project, s.runId)
      const answer = await this.d.ask(s, def.name, card, r.ctl.signal)
      if (!answer.ok) {
        if (answer.why === 'cancelled') this.check(r, 'change') // the exact reason, when there is one
        throw new Refused(answer.why, answer.text)
      }
      return await this.inTurn(s.project, () => this.send(r, def, args, first, link, gen, rec))
    } finally {
      hold.release()
    }
  }

  /**
   * Allowed: everything the card stood for must still be so. The editor's state is the last thing asked and the checks
   * after it do not wait for anything. The whole look may take FRESH_MS (else once more, then no). What stays: the person
   * can press play, edit or change scenes in that short time (only Unity itself could check and change in one step); a
   * change that landed in another scene is seen afterwards and told.
   */
  private async send(r: Req, def: ExtToolDef, args: ExtArgs, first: Base, link: ExtLink, gen: number, rec: Rec): Promise<Reply> {
    const { s } = r
    this.check(r, 'change') // withdrawn while waiting its turn: the program is not even asked
    const look = async (): Promise<Base | null> => {
      await this.d.program(s.serverId).prepare(def, args, s.target, r.ctl.signal)
      const from = this.clock()
      const b = await this.base(r, def, args, link, gen).catch((e: unknown) => {
        // the object the card named is gone or is another one now
        throw e instanceof Refused && e.why === 'target' ? new Refused('changed-meanwhile') : e
      })
      return this.clock() - from <= FRESH_MS ? b : null
    }
    const again = (await look()) ?? (await look())
    if (!again) throw new Refused('editor-busy', SLOW)
    // the file of ours is the very one the card stands for, or still not there
    if (!sameBase(first.base, again.base) || first.file?.key !== again.file?.key) throw new Refused('changed-meanwhile')
    if (!this.lock(s.project, () => this.locks.sending(s.project, s.runId))) throw new Refused('changed-meanwhile')
    let known = true
    try {
      // nothing is waited for between the checks inside base() (files last) and the first request sent here
      rec.decision = 'allowed'
      let tool = def.name
      let args1 = again.fixed
      const f = again.file
      if (f) {
        const no = await this.fileFirst(r, f, again, look, link, gen, rec)
        if (no) {
          known = !no.unsure
          return no.reply
        }
        tool = f.then.tool
        args1 = f.then.args
      }
      let a: McpAnswer
      try {
        a = await link.call(gen, tool, args1, CHANGE_MS)
      } catch (e) {
        if (!f || !(e instanceof NotSent)) throw e
        return this.left(f, new Refused('not-connected'), rec)
      }
      const got = this.d.program(s.serverId).result(a, { def, args: args1 })
      if (f && got && !got.done) return this.left(f, new Refused('changed-meanwhile', `Unity 가 거절했어요 (${cutResult(a.text).slice(0, 300)}).`), rec)
      if (!got) throw new Error('not an answer this program gives')
      if (got.done && (await link.where(gen, got.id)) !== again.place) {
        known = false
        rec.outcome = 'unsure'
        return { ok: true, text: ELSEWHERE, isError: true }
      }
      rec.outcome = got.done ? 'ok' : 'fail'
      return { ok: true, text: cutResult(a.text), isError: !got.done }
    } catch (e) {
      if (e instanceof NotSent) throw new Refused('not-connected')
      // never sent again by the app
      known = false
      rec.outcome = 'unsure'
      return { ok: true, text: UNSURE, isError: true }
    } finally {
      this.lock(s.project, () => this.locks.settled(s.project, s.runId, known))
    }
  }

  /** the file is there, the scene is as it was. It is never deleted: that nobody uses it by now cannot be known, and the
   *  next call uses it again. */
  private left(f: FileFirst, e: Refused, rec: Rec): Reply {
    rec.outcome = 'fail'
    rec.reason = e.why
    return { ok: true, text: leftFile(f.path, refusalDetail(e.why, e.detail)), isError: true }
  }

  /** Makes the file of a FileFirst change (after the card and the look right before it) and looks at everything once more.
   *  null = go on; else what the AI is told. */
  private async fileFirst(r: Req, f: FileFirst, before: Base, look: () => Promise<Base | null>, link: ExtLink, gen: number, rec: Rec): Promise<{ reply: Reply; unsure?: boolean } | null> {
    if (f.key) return null // looked at a moment ago
    let made: ReturnType<ExtProgram['made']>
    try {
      made = this.d.program(r.s.serverId).made(await link.call(gen, f.write.tool, f.write.args, WRITE_MS), f.path)
    } catch (e) {
      if (e instanceof NotSent) throw e
      made = null
    }
    if (!made) {
      rec.outcome = 'unsure'
      return { reply: { ok: true, text: fileUnsure(f.path), isError: true }, unsure: true }
    }
    if (made === 'no') {
      rec.outcome = 'fail'
      return { reply: { ok: true, text: `Unity 가 파일(${f.path}) 만들기를 거절했어요. 만들어진 파일도, 장면에 놓인 것도 없어요.`, isError: true } }
    }
    if (made === 'odd') {
      rec.outcome = 'fail'
      return { reply: { ok: true, text: oddFile(f.path), isError: true } }
    }
    try {
      this.check(r, 'change')
      const now = (await look()) ?? (await look())
      if (!now) throw new Refused('editor-busy', SLOW)
      if (!sameBase(before.base, now.base) || !now.file?.key) throw new Refused('changed-meanwhile')
      this.check(r, 'change')
      return null
    } catch (e) {
      return { reply: this.left(f, e instanceof Refused ? e : new Refused('not-connected'), rec) }
    }
  }

  private inTurn<T>(project: string, f: () => Promise<T>): Promise<T> {
    const p = (this.queue.get(project) ?? Promise.resolve()).then(f, f)
    const tail = p.catch(() => undefined)
    this.queue.set(project, tail)
    void tail.then(() => {
      if (this.queue.get(project) === tail) this.queue.delete(project)
    })
    return p
  }

  /** What is on its way for a project ('' = any): the program may not be ended or updated then. unsure = a change whose
   *  result nobody has looked at yet. */
  using(project = ''): 'request' | 'unsure' | null {
    const mine = [...this.live].some((r) => !project || r.s.project === project)
    const lock = this.locks.open(project)
    return mine || lock === 'sending' ? 'request' : lock
  }

  runEnded(runId: string): void {
    const projects = new Set([...this.live].filter((r) => r.s.runId === runId).map((r) => r.s.project))
    for (const r of [...this.live]) if (r.s.runId === runId) r.ctl.abort()
    for (const p of this.locks.runEnded(runId)) projects.add(p)
    for (const p of projects) this.tell(p)
  }
}

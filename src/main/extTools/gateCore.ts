// [cc/ext] The gate's rules (pure: no electron, fs or child_process; tested by scripts/ext-tools-gate.test.mjs).
// Who gets external tools, what a room may do right now, one-time tickets, the per-project change lock, and why a call
// is refused. All of it is decided in the app's main process: the relay (resources/aihub-tools-mcp.cjs) only carries lines.
import { createHash, randomBytes } from 'node:crypto'
import { parse as parseToml } from 'smol-toml'
import type { CcEngine, CcPermission, ExtWhy } from '../../shared/ipc'
import { EXT_VARS, NOT_RUN_MARK } from './serverCore'
import type { ExtKind } from './servers/toolCore'

// ---------- which runs ----------

export interface ExtTarget {
  engine: CcEngine
  /** run.human: a person sent it in the room's own chat */
  human: boolean
  appMade: boolean
  scheduled: boolean
  claudeReviewOnce: boolean
  compacting: boolean
  keepAlive: boolean
  teamRoom: boolean
  compareRoom: boolean
}

/** Only a message a person sent in an ordinary Claude / Codex room (the same line as 방 도우미, collabPlanFor). */
export const extRunOk = (t: ExtTarget): boolean =>
  (t.engine === 'claude' || t.engine === 'codex') && t.human && !t.appMade && !t.scheduled && !t.claudeReviewOnce && !t.compacting && !t.keepAlive && !t.teamRoom && !t.compareRoom

// ---------- what a room may do ----------

/** ask = every change has its card · auto = some have none (ExtToolDef.auto, ./autoCore.ts) */
export type ExtAccess = 'none' | 'read' | 'ask' | 'auto'
const RANK: Record<ExtAccess, number> = { none: 0, read: 1, ask: 2, auto: 3 }
/** what has nothing against it: "no limit from here", never "may change something" (that is canChange) */
export const TOP: ExtAccess = 'auto'
export const lower = (a: ExtAccess, b: ExtAccess): ExtAccess => (RANK[a] <= RANK[b] ? a : b)
export const isLower = (a: ExtAccess, b: ExtAccess): boolean => RANK[a] < RANK[b]
/** may ask for changes at all */
export const canChange = (a: ExtAccess): boolean => !isLower(a, 'ask')
/** a value that can only keep a room lower */
const atMost = (v: unknown): ExtAccess => (v === 'read' || v === 'ask' ? v : 'none')
/** what a project gives an AI, as stored; a value this app does not know allows nothing. (Only here is 'auto' one) */
export const asAccess = (v: unknown): ExtAccess => (v === 'auto' ? v : atMost(v))

export interface ExtNow {
  /** the switch is on, for the project it was switched on for */
  on: boolean
  blocked: boolean
  permission: CcPermission
  /** Claude: planning until its plan card is answered */
  planMode: boolean
  /** [모든 방 멈춤] */
  paused: boolean
  /** ext_rooms.level as stored: 'project' | 'ask' | 'read' */
  level: string
  /** what the project gives this AI, as stored (ExtAccess) */
  ai: string
  engine: CcEngine
  /** the most this program can do so far, in any room (./host.ts ExtHost.max); absent = no limit */
  max?: ExtAccess
  /** … and why it is that low for this very room now, in words (./host.ts ExtHost.limit); absent = the program's own limit */
  held?: string
}

/** what an AI can do at most. Antigravity: not yet (it has no approval card, and its ticket could be seen by others) */
const ENGINE_MAX: Partial<Record<CcEngine, ExtAccess>> = { claude: TOP, codex: TOP }

/**
 * THE permission of a room: the lowest of everything that has a say. The tool list, the card, the check right before a
 * change, picking a menu and the screen all ask here. 'auto' needs both: the AI has it in the project, and the room is 수정 허용.
 * why = the first one, in this order, that keeps it this low ('' = nothing does).
 */
export function judge(n: ExtNow): { access: ExtAccess; why: ExtWhy } {
  const say: [ExtAccess, ExtWhy][] = [
    [n.blocked ? 'none' : TOP, 'blocked'],
    [n.on ? TOP : 'none', 'off'],
    [n.paused ? 'none' : TOP, 'paused'],
    [ENGINE_MAX[n.engine] ?? 'none', 'engine'],
    [n.max ?? TOP, 'program'],
    [n.permission === 'edit' ? TOP : atMost(n.permission), 'permission'],
    [n.planMode ? 'read' : TOP, 'plan'],
    [n.level === 'project' ? TOP : atMost(n.level), 'level'],
    [asAccess(n.ai), 'ai']
  ]
  let out: { access: ExtAccess; why: ExtWhy } = { access: TOP, why: '' }
  for (const [access, why] of say) if (isLower(access, out.access)) out = { access, why }
  return out
}
export const accessOf = (n: ExtNow): ExtAccess => judge(n).access

/** why a room only looks, in the words the AI, the card's refusal and the screen all use */
export const READ_WHY: Record<'permission' | 'plan' | 'level' | 'ai' | 'program' | 'lowered', string> = {
  permission: "이 방의 권한이 '읽기만'이에요. 바꾸려면 방 설정에서 권한을 올려야 해요.",
  plan: '계획을 승인하기 전이에요. 바꾸려면 먼저 계획 카드에 답해야 해요.',
  level: "이 방의 Unity 를 '보기만'으로 두었어요.",
  ai: "이 프로젝트에서 이 AI 의 Unity 권한이 '읽기 전용'이에요.",
  program: 'AI Hub 에서 아직 보기만 되는 프로그램이에요.',
  lowered: '이 작업을 하는 동안 사용자가 권한을 낮췄어요. 다시 올렸어도 지금 하는 작업이 끝난 뒤 보내는 메시지부터 적용돼요.'
}
const HERE = new Set<string>(['level', 'ai'])
/** inWindow = shown in the Unity window itself, where these are changed: not told where to go */
export const readWhy = (why: ExtWhy | 'lowered', inWindow = false): string =>
  READ_WHY[(why in READ_WHY ? why : 'lowered') as keyof typeof READ_WHY] + (HERE.has(why) && !inWindow ? ' Unity 창에서 바꿀 수 있어요.' : '')

/** everything that keeps the room at looking, not only the first: raising one of two changes nothing (방 권한 + 보기만) */
const RAISED: Partial<Record<ExtWhy, Partial<ExtNow>>> = { permission: { permission: 'edit' }, plan: { planMode: false }, level: { level: 'project' }, ai: { ai: TOP } }
export function readWhys(n: ExtNow, inWindow = false): string {
  const out: string[] = []
  let now = n
  for (let j = judge(now); j.access === 'read' && out.length < 5; j = judge(now)) {
    const held = j.why === 'program' ? now.held : ''
    out.push(held || readWhy(j.why, inWindow))
    if (j.why === 'program' && !held) break // nothing the person could raise changes it
    now = { ...now, ...(held ? { max: undefined, held: undefined } : RAISED[j.why]) }
  }
  return out.join(' 그리고 ') || readWhy('lowered', inWindow)
}

/** Its AI has 'auto' in this project, but this room asks every time: everything that keeps it there. [] = that is not so */
export function askWhys(n: ExtNow): ('permission' | 'level')[] {
  if (n.ai !== 'auto' || judge(n).access !== 'ask') return []
  return [...(n.permission === 'edit' ? [] : ['permission' as const]), ...(n.level === 'project' ? [] : ['level' as const])]
}

// ---------- refusals ----------

export type ExtRefuse =
  | 'ended'
  | 'off'
  | 'blocked'
  | 'paused'
  | 'no-access'
  | 'lowered'
  | 'project'
  | 'unknown-tool'
  | 'read-only'
  | 'bad-args'
  | 'bad-call'
  | 'too-many'
  | 'not-connected'
  | 'wrong-project'
  | 'tool-changed'
  | 'editor-busy'
  | 'locked'
  | 'denied'
  | 'no-answer'
  | 'cancelled'
  | 'changed-meanwhile'
  | 'withdrawn'
  | 'expired'
  | 'target'
  | 'helper'
  | 'no-tests'

const TEXT: Record<ExtRefuse, string> = {
  ended: '이 작업은 이미 끝났거나 중지됐어요.',
  off: '사용자가 이 방의 외부 도구를 껐어요.',
  blocked: '사용자가 이 방의 연결을 차단했어요.',
  paused: '사용자가 모든 방의 외부 도구를 멈췄어요.',
  'no-access': "사용자가 이 프로젝트에서 이 AI 의 권한을 '접근 불가'로 두었어요.",
  lowered: '이 작업을 하는 동안 사용자가 외부 도구를 껐거나 막은 적이 있어요. 다시 켰어도 지금 하는 작업이 끝난 뒤 보내는 메시지부터 쓸 수 있어요.',
  project: '이 방의 프로젝트가 바뀌어 연결을 멈췄어요.',
  'unknown-tool': '이 방에서 쓸 수 없는 도구예요.',
  'read-only': '이 방은 지금 보기만 할 수 있어요. 바꾸는 도구는 쓸 수 없어요.',
  'bad-args': '보낸 값이 맞지 않아 실행하지 않았어요.',
  'bad-call': '요청 형식이 맞지 않아요.',
  'too-many': '한꺼번에 너무 많이 요청했어요. 앞 요청이 끝난 뒤 다시 해 주세요.',
  'not-connected': '프로그램과의 연결이 끊겨 실행하지 않았어요. 잠시 뒤 다시 해 주세요.',
  'wrong-project': '연결된 프로그램이 이 방의 프로젝트가 아니라 실행하지 않았어요.',
  'tool-changed': '프로그램의 도구 모양이 AI Hub 가 아는 것과 달라 이 도구는 쓰지 않아요. 프로그램과 AI Hub 를 새 버전으로 맞춰 달라고 사용자에게 알려 주세요.',
  'editor-busy': '프로그램이 바쁜 상태라 바꾸지 않았어요.',
  locked: '다른 방이 이 프로젝트를 고치는 중이에요.',
  denied: '사용자가 이 변경을 거절했어요.',
  'no-answer': '5분 동안 답이 없어 거절된 것으로 했어요.',
  cancelled: '요청이 취소됐어요.',
  'changed-meanwhile': '승인을 기다리는 동안 상태가 바뀌어 실행하지 않았어요. 지금 상태를 다시 확인한 뒤 필요하면 다시 요청하세요.',
  withdrawn: '요청한 뒤에 사용자가 이 방의 설정(차단·스위치·권한·폴더)을 바꿔서 실행하지 않았어요.',
  expired: '요청한 지 너무 오래돼 실행하지 않았어요. 바뀐 것은 없어요. 필요하면 다시 요청하세요.',
  target: '바꿀 물체를 하나로 정할 수 없어 실행하지 않았어요.',
  helper: '도우미가 코드를 고치는 중이라 바꾸지 않았어요. 끝난 뒤 다시 해 주세요.',
  'no-tests': '맞는 테스트가 없어 돌리지 않았어요.'
}
/** refusals the AI must not try to get around */
const FINAL = new Set<ExtRefuse>(['off', 'blocked', 'paused', 'no-access', 'lowered', 'read-only', 'denied', 'unknown-tool'])

/** the reason alone, for a change that got part of the way */
export const refusalDetail = (why: ExtRefuse, detail = ''): string => detail || TEXT[why]

/** What the AI is told. detail = the exact reason when there is one. */
export const refuseText = (why: ExtRefuse, detail = ''): string =>
  `${NOT_RUN_MARK} ${refusalDetail(why, detail)}${FINAL.has(why) ? ' 다른 방법으로 돌아가지 말고 사용자에게 알려 주세요.' : ''}`

export interface CallState {
  /** the run goes on and is not being stopped */
  live: boolean
  now: ExtNow
  /** what this run got when it started, or the lowest it had since (whatever is raised counts from the next message) */
  ceiling: ExtAccess
  /** the room still works in the project (Blender: on the very open file) this run was started for */
  sameProject: boolean
  /** … it does not: the exact reason, when there is a better one than the usual */
  moved?: string
}

export const currentAccess = (s: CallState): ExtAccess => (s.live && s.sameProject ? lower(s.ceiling, accessOf(s.now)) : 'none')

/** Asked before a call and again right before a change runs. null = go on. */
export function refusal(s: CallState, kind: ExtKind): ExtRefuse | null {
  if (!s.live) return 'ended'
  if (s.now.blocked) return 'blocked'
  if (!s.now.on) return 'off'
  if (!s.sameProject) return 'project'
  const now = judge(s.now)
  if (now.access === 'none') return now.why === 'paused' ? 'paused' : 'no-access'
  const a = currentAccess(s)
  if (a === 'none') return 'lowered'
  return kind === 'change' && !canChange(a) ? 'read-only' : null
}
/** the exact reason of a 'read-only' */
export const readOnlyDetail = (s: CallState): string => {
  return `지금은 보기만 할 수 있어 바꾸지 않았어요. ${readWhys(s.now)}`
}

/** What a card stands for besides its fixed values: all of it must still be so when the change runs. */
export interface CardBase {
  /** this very connection to the program */
  link: number
  /** every open scene: name, path, which one is active, unsaved or not */
  scene: string
  /** instance ids of the active scene's top objects */
  roots: readonly string[]
  /** something is not saved */
  dirty: boolean
  /** script reloads of this editor session */
  loads: number
  /** this start of the editor */
  editor: string
  /** the objects the change names: instance id, global id, path and scene of each */
  targets: readonly string[]
}
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
/** Every top object must be the very same one. An edit deeper in a scene that already had unsaved changes is not seen.
 *  A card asked for AFTER an earlier change of the same run has that change in its base (Unity marks the scene unsaved
 *  in its very next answer); of two cards that wait at the same time, the second one falls when the first one ran. */
export const sameBase = (a: CardBase, b: CardBase): boolean =>
  a.link === b.link &&
  a.editor === b.editor &&
  a.scene === b.scene &&
  a.loads === b.loads &&
  a.dirty === b.dirty &&
  sameList(a.targets, b.targets) &&
  sameList(a.roots, b.roots)

// ---------- projects ----------

/** one spelling per folder: `real` has links resolved by the caller; slashes, a closing slash and case do not count */
export const projectKey = (real: string): string => real.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

// ---------- tickets ----------

export const TICKET_MS = 2 * 60_000
export const TICKET_RE = /^[0-9a-f]{64}$/

/** One-time tickets: 32 random bytes, good for one first connection within 2 minutes, dropped when the run ends. Only
 *  their hash is kept. */
export class Tickets<T extends { runId: string }> {
  private map = new Map<string, { data: T; until: number }>()
  private hash = (t: string): string => createHash('sha256').update(t).digest('hex')
  issue(data: T, now: number): string {
    for (const [k, v] of this.map) if (v.until <= now) this.map.delete(k)
    const ticket = randomBytes(32).toString('hex')
    this.map.set(this.hash(ticket), { data, until: now + TICKET_MS })
    return ticket
  }
  /** takes it out in the same step: a second try with the same ticket finds nothing */
  redeem(ticket: unknown, now: number): T | null {
    if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) return null
    const k = this.hash(ticket)
    const hit = this.map.get(k)
    this.map.delete(k)
    return hit && hit.until > now ? hit.data : null
  }
  revoke(runId: string): void {
    for (const [k, v] of this.map) if (v.data.runId === runId) this.map.delete(k)
  }
  get size(): number {
    return this.map.size
  }
}

// ---------- one run changes a project ----------

export interface LockHolder {
  runId: string
  roomId: string
  roomName: string
}
interface Lock extends LockHolder {
  /** requests of this run that are being worked on */
  holds: number
  /** a card was shown, or a change went without one: the run keeps the project until it ends */
  used: boolean
  ended: boolean
  /** a change was sent and its answer is not here yet: nobody else gets the project, also when the run has ended */
  sending: boolean
  /** a change got no answer: nothing is changed until the program's state was read again after that */
  unsure: boolean
  /** … but somebody looked at the program after it: enough to update the program, never to change something in it */
  looked: boolean
  since: number
}

/**
 * Who may change a project. Decided at once when a change is asked for (claim), before anything is awaited.
 * It always ends: `sending` is settled by the answer, the time limit or the end of the connection; an `unsure` lock
 * whose run is over goes to the next run that asks, which must read the state first.
 */
export class Locks {
  private map = new Map<string, Lock>()
  private seq = 0

  claim(project: string, who: LockHolder): { ok: true } | { ok: false; by: LockHolder } {
    const cur = this.map.get(project)
    if (cur?.runId === who.runId && !cur.ended) {
      cur.holds++
      return { ok: true }
    }
    if (cur && !(cur.ended && cur.unsure && !cur.sending)) return { ok: false, by: cur }
    this.map.set(project, { ...who, holds: 1, used: false, ended: false, sending: false, unsure: !!cur, looked: !!cur?.looked, since: cur?.since ?? 0 })
    return { ok: true }
  }
  /** one request of the run is over; a claim that never got as far as a card (or a change) is given back */
  leave(project: string, runId: string): void {
    const cur = this.own(project, runId)
    if (!cur) return
    cur.holds--
    this.tidy(project, cur)
  }
  /** right before a card, or before a change without one */
  keep(project: string, runId: string): void {
    const cur = this.own(project, runId)
    if (cur) cur.used = true
  }
  /** taken before the state is read, given to stateRead() after it: a reading that began earlier proves nothing */
  mark(): number {
    return this.seq
  }
  stateRead(project: string, runId: string, mark: number): void {
    const cur = this.own(project, runId)
    if (cur && mark >= cur.since) cur.unsure = false
  }
  /** a full look at the program that began at `mark` passed every check, whoever asked for it */
  looked(project: string, mark: number): void {
    const cur = this.map.get(project)
    if (cur?.unsure && !cur.sending && mark >= cur.since) cur.looked = true
  }
  /** right before a change is sent. false = not this run's project (any more), or its state is not known */
  sending(project: string, runId: string): boolean {
    const cur = this.own(project, runId)
    if (!cur || cur.ended || cur.unsure || cur.sending) return false
    return (cur.sending = true)
  }
  /** known = the program answered (or nothing was sent) */
  settled(project: string, runId: string, known: boolean): void {
    const cur = this.own(project, runId)
    if (!cur) return
    cur.sending = false
    if (!known) {
      cur.unsure = true
      cur.looked = false
      cur.since = ++this.seq
    }
    this.tidy(project, cur)
  }
  /** the projects it had */
  runEnded(runId: string): string[] {
    const out: string[] = []
    for (const [p, l] of [...this.map]) {
      if (l.runId !== runId) continue
      l.ended = true
      out.push(p)
      this.tidy(p, l)
    }
    return out
  }
  /** a change whose result nobody has looked at yet ('' = any project that `counts`) */
  open(project: string, counts: (project: string) => boolean = () => true): 'sending' | 'unsure' | null {
    const list = [...this.map].filter(([p]) => (!project || p === project) && counts(p)).map(([, l]) => l)
    return list.some((l) => l.sending) ? 'sending' : list.some((l) => l.unsure && !l.looked) ? 'unsure' : null
  }
  /** who keeps others from changing the project now */
  holder(project: string): LockHolder | null {
    const cur = this.map.get(project)
    return cur && !(cur.ended && !cur.sending) ? cur : null
  }
  private own(project: string, runId: string): Lock | undefined {
    const cur = this.map.get(project)
    return cur?.runId === runId ? cur : undefined
  }
  private tidy(project: string, l: Lock): void {
    if (l.sending || (!l.ended && (l.used || l.holds > 0))) return
    if (l.unsure) l.ended = true
    else this.map.delete(project)
  }
}

// ---------- the same program registered directly ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
type IsDirect = (command: unknown, args: unknown) => boolean
/** A registered server that asks for the relay's own variables could take its ticket: treated like a direct one. */
const wantsTicket = (s: Record<string, unknown>): boolean =>
  Array.isArray(s.env_vars) && s.env_vars.some((v) => EXT_VARS.includes(String(isObj(v) ? v.name : v).toUpperCase()))
/** servers whose command is of no interest */
const none: IsDirect = () => false
const directIn = (servers: unknown, isDirect: IsDirect): string[] =>
  isObj(servers) ? Object.entries(servers).flatMap(([n, s]) => (isObj(s) && s.enabled !== false && (isDirect(s.command ?? s.url, s.args) || wantsTicket(s)) ? [n] : [])) : []
const hasName = (servers: unknown, name: string): boolean => isObj(servers) && Object.prototype.hasOwnProperty.call(servers, name)
const slash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const isUnder = (folder: string, parent: string): boolean => slash(folder) === slash(parent) || slash(folder).startsWith(`${slash(parent)}/`)

export interface DirectServers {
  /** server names to switch off for this run */
  off: string[]
  /** false = there is (or may be) one that cannot be switched off for certain */
  sure: boolean
  /** the person has a server with OUR name */
  taken: boolean
  /** … and it can be switched off by name (Codex: it is in the person's own file) */
  oursOff: boolean
  /** of `off`: could take the ticket of a run, so it is off in every run that gets one, whatever program that is for */
  leaks: string[]
  /** there is (or may be) such a one that cannot be switched off for certain: no ticket for the run */
  leaky: boolean
}

/**
 * Claude settings: main = ~/.claude.json, mcpJsons = the .mcp.json files of the folder and the folders above it.
 * unreadable = one of them is there but could not be read. Switching off = the tools are taken away from the run
 * (disallowedTools + the PreToolUse hook), which works for every name.
 */
export function claudeDirect(main: unknown, mcpJsons: readonly unknown[], folder: string, unreadable: boolean, isDirect: IsDirect, ours: string): DirectServers {
  const maps: unknown[] = [isObj(main) ? main.mcpServers : undefined, ...mcpJsons.map((j) => (isObj(j) ? j.mcpServers : undefined))]
  if (isObj(main) && isObj(main.projects)) for (const [p, v] of Object.entries(main.projects)) if (isObj(v) && isUnder(folder, p)) maps.push(v.mcpServers)
  const taken = maps.some((m) => hasName(m, ours))
  return { off: [...new Set(maps.flatMap((m) => directIn(m, isDirect)))], sure: !unreadable, taken, oursOff: taken, leaks: [], leaky: false } // the ticket is only in the environment of our own server
}

/** a name the Codex SDK can put into `--config mcp_servers.<name>.enabled=false` as it is */
const BARE_RE = /^[A-Za-z0-9_-]{1,100}$/

/**
 * Codex settings: user = ~/.codex/config.toml ('' = none), project = the .codex/config.toml files of the folder and above.
 * Only an entry of the person's own file can be switched off for certain: a project file may be one Codex does not trust
 * and so does not read, and switching off a server that is not there makes Codex refuse to start.
 */
export function codexDirect(user: string, project: readonly string[], unreadable: boolean, isDirect: IsDirect, ours: string): DirectServers {
  const out: DirectServers = { off: [], sure: !unreadable, taken: false, oursOff: false, leaks: [], leaky: unreadable }
  const read = (text: string): Record<string, unknown> => {
    try {
      return parseToml(text.replace(/^\uFEFF/, '')) as Record<string, unknown>
    } catch {
      out.sure = false
      out.leaky = true
      return {}
    }
  }
  const mine = read(user)
  const others = project.map(read)
  if (isObj(mine.profiles)) others.push(...Object.values(mine.profiles).filter(isObj))
  // what one file asks for counts for the entry of the same name in the person's own file: there it can be switched off
  const ownName = (n: string): boolean => BARE_RE.test(n) && hasName(mine.mcp_servers, n)
  const leaks = [...new Set([mine, ...others].flatMap((o) => directIn(o.mcp_servers, none)))]
  out.leaks = leaks.filter(ownName)
  if (leaks.length !== out.leaks.length) out.leaky = true
  out.off = directIn(mine.mcp_servers, isDirect)
  if (out.off.some((n) => !BARE_RE.test(n))) out.sure = false
  out.off = [...new Set([...out.off.filter((n) => BARE_RE.test(n)), ...out.leaks])]
  out.taken = out.oursOff = hasName(mine.mcp_servers, ours)
  for (const o of others) {
    if (directIn(o.mcp_servers, isDirect).some((n) => !out.off.includes(n))) out.sure = false
    if (hasName(o.mcp_servers, ours)) out.taken = true
  }
  return out
}

/** Claude's name of a server inside tool names (mcp__<this>__tool) */
export const claudeServerPart = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_')

// ---------- results ----------

/** what the program says why, without where in its code */
export const firstLine = (text: string): string => text.slice(0, 2000).split('\n')[0].slice(0, 300)

export const RESULT_MAX = 40_000
export const cutResult = (text: string): string =>
  text.length > RESULT_MAX ? `${text.slice(0, RESULT_MAX)}\n[... ${text.length - RESULT_MAX}자 더 있음. 범위를 좁혀 다시 물어보세요]` : text

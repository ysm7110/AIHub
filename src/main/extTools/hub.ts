// [cc/ext] The gate: every external tool call of every room passes here, in the app's main process. For each call it
// looks up the room by the ticket's session (never by what the relay says), checks tool, values and the room's
// permission of this very moment, asks the person for a change, checks everything again and only then calls the program.
// (일부 자동 허용: some changes of a run need no card. What may, and up to when: ./autoCore.ts; everything else about them is the same.)
// The app's side (rooms, cards, database) comes in as HubDeps, so the whole flow runs in tests without the app.
import { isDeepStrictEqual } from 'node:util'
import type { ExtCardInfo, ExtServerId } from '../../shared/ipc'
import { AutoRun, movedOnly, unchanged, type AutoDone, type Plain } from './autoCore'
import {
  Locks,
  canChange,
  currentAccess,
  cutResult,
  firstLine,
  readOnlyDetail,
  refusal,
  refusalDetail,
  refuseText,
  sameBase,
  type CallState,
  type CardBase,
  type ExtAccess,
  type ExtRefuse
} from './gateCore'
import { CALLED_MARK, NOT_RUN_MARK, UNSURE_MARK } from './serverCore'
import type { McpAnswer } from './servers/stdioClient'
import { cardValues, checkArgs, inputSchema, type ExtArgs, type ExtKind, type ExtToolDef } from './servers/toolCore'
import { LinkLost, LinkSlow, NotSent } from './servers/stdioClient'
import { isPlaying, type Failure, type PinnedObject } from './servers/unityCore'
import type { LinkFail, LinkHold, StateNow } from './servers/unityLink'
import type { TestEnd, TestIo, TestPlan } from './servers/unityTests'
import type { After, Change, Queries } from './servers/unityValues'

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
/** the answer to a start / stop itself; its state is what counts. SEND_BY_MS + this + PLAY_WAIT_MS stay below what the AI's
 *  side waits (./serverCore.ts EXT_TIMEOUT_SEC) */
export const PLAY_CALL_MS = 60_000
/** after the game was told to start / stop, its state is looked at again this long (starting reloads the scripts: the
 *  connection is gone meanwhile) … */
export const PLAY_WAIT_MS = 2 * 60_000
/** … but no longer than this while the editor does nothing at all (e.g. a compile error kept the game from starting) */
const PLAY_QUIET_MS = 15_000
const PLAY_STEP_MS = 1000
/** this many times in a row no connection: the editor is gone */
const PLAY_MISSES = 5
/** reading an object that was just made or moved. Later than this = not known, so the next change of it has a card */
const OWN_MS = 15_000
/** the look whether a game is still playing after its run */
const LEFT_MS = 30_000
/** after tests Unity goes back to the scenes that were open (seen: about a second). Other scenes count as the person's own after this */
const SETTLE_MS = 10_000

/** one program of a run with external tools (made when the run starts; its ticket finds all of them) */
export interface ExtSession {
  runId: string
  roomId: string
  serverId: ExtServerId
  ai: 'Claude' | 'Codex'
  /** what this run was started for, as the key of its lock, its turns and its link. No two programs ever share one
   *  (./index.ts projectIn) */
  project: string
  /** that folder as shown */
  target: string
  /** the open file it works on (Blender): real path, '' = never saved. Only for the record: `project` holds which one it is */
  file?: string
  /** the room's work folder as it is written, and with its links resolved when the run started */
  cwd: string
  folder: string
  ceiling: ExtAccess
}

/** a program's connection as the gate needs it (./servers/unityLink.ts). gen = which connection: everything after
 *  ensure() names it, so a request never goes on over another one. */
export interface ExtLink {
  /** aborted = the request does not wait any longer */
  ensure(signal?: AbortSignal): Promise<{ ok: true; gen: number } | LinkFail>
  verdict(tool: string): ExtKind | null | undefined
  /** this start of the editor ('' = not known), like StateNow.editor */
  editor(): string
  look(gen: number, handles: readonly string[], go: () => boolean, closer?: boolean, whole?: boolean, more?: (targets: readonly PinnedObject[]) => Queries | undefined, last?: () => Promise<void>, tests?: boolean): Promise<StateNow | LinkFail>
  /** every menu the program has now. go as in `call` */
  menus(gen: number, go: () => boolean): Promise<string[] | LinkFail>
  /** the scene an object is in ('' = not known), told like StateNow.scene.place */
  where(gen: number, id: string): Promise<string>
  /** the program says this object is not there any more (false = it is, or not known) */
  gone(gen: number, id: string): Promise<boolean>
  /** go = asked right before it is sent */
  call(gen: number, tool: string, args: ExtArgs, timeoutMs: number, go?: () => boolean): Promise<McpAnswer>
  hold(gen: number, lost: () => void, seen?: (s: StateNow['state'] | null, late: boolean) => void): LinkHold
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
/** where a request may look for files: the program's project, and the room's work folder (see ExtSession) */
export interface ExtPlace {
  project: string
  cwd: string
  folder: string
}
/** a file from outside the project that goes into it, with the content the card stands for */
export interface SourceFile {
  file: string
  hash: string
  size: number
}
/** the app's own copy of a SourceFile, made after the approval: the program is given this one */
export interface Staged {
  path: string
  /** nobody touched it since (asked right before it is sent) */
  same: () => boolean
  drop: () => Promise<void>
}
/** the file a change leaves behind. real = where it really must lie. Either new with this very content, or (a scene saved in
 *  place) written again since `was`, still with its guid, and without unsaved changes in the program */
export type FileProof = { path: string; real: string } & ({ hash: string; size: number } | { was: string; guid: string })
/** the file a change is saved to, once the program itself says that all is as it should be. real = where it really must lie.
 *  values = it must hold these; was = the hash of its content before; guid = still this one (else the one the program told) */
export interface SavedFile {
  path: string
  real: string
  guid?: string
  was?: string
  values?: readonly Change[]
}
/** key = what must stay the same until the change runs; notes = more lines for the card; send = values the app itself fills
 *  in; tests = what the test run must have in the end; why = the kind of refusal ('target' when absent); source = sent as the value `source`, as the app's own copy; proof = looked at after it is done; after = asked of the program after it is done, and then saved = looked at */
export type Checked = { key: string[]; notes: ExtCardInfo['values']; file?: FileFirst; send?: ExtArgs; source?: SourceFile; proof?: FileProof; after?: After; saved?: SavedFile; tests?: TestPlan } | { problem: string; why?: ExtRefuse }

/** What one change would do, worked out by the program itself. plan = all of it, for nobody but the program; values = the same for
 *  the card, before and after */
export type ExtPlanned = { ok: true; plan: unknown; values: ExtCardInfo['values'] } | { ok: false; why: ExtRefuse; text: string }
/** done / not (never begun) / undone (begun, failed and put back: nothing is changed) / not known */
export type ExtPlanDone = { did: 'yes'; text: string } | { did: 'no'; why: ExtRefuse; text: string } | { did: 'undone'; text: string } | { did: 'unsure'; text?: string }
/** A program that plans its changes (Blender): the card shows the plan, and that very plan is what is sent. project = ExtSession.project */
export interface ExtPlans {
  /** changes nothing. folder = the one the card names */
  make: (project: string, def: ExtToolDef, args: ExtArgs, signal: AbortSignal, folder: string) => Promise<ExtPlanned>
  /** once, with a plan of `make`. The program looks again itself, and does nothing when anything is another way by then.
   *  still = may it still be done? (null = yes). For a program that gets everything ready first and writes at the end: asked again
   *  right before that, with nothing waited for in between */
  run: (project: string, plan: unknown, signal: AbortSignal, still: () => (ExtPlanDone & { did: 'no' }) | null) => Promise<ExtPlanDone>
}

/** what the server module knows (./servers/unityCore.ts) */
export interface ExtProgram {
  name: string
  /** what one room at a time may change, with 을/를 */
  locks?: string
  tools: readonly ExtToolDef[]
  /** every change goes this way then (ExtHub planned), and what is said below about changes is not asked */
  plans?: ExtPlans
  busy: (s: StateNow['state'], def?: ExtToolDef) => string
  /** busy, but over by itself in a moment */
  passing: (s: StateNow['state'], def?: ExtToolDef) => boolean
  word: (field: string, value: string) => string
  /** the answer of a change: the object it is about, refused by the program, or null = what happened is not known.
   *  odd = a new file is there, but the program cannot read it as what it should be */
  result: (a: McpAnswer, sent: { def: ExtToolDef; args: ExtArgs }) => { done: true; id: string; guid?: string; odd?: true } | { done: false } | null
  /** what the program is asked for `check`, when that is more than the objects. id = the first of def.refs */
  reads: (def: ExtToolDef, args: ExtArgs, id: string) => Queries | undefined
  /** 일부 자동 허용: an object a run made (its number `id`), as it is. tools = what `reads` asks with (without them nothing is moved
   *  by itself) · look = null when that is not certain, or it is more than what `made` (the values of ExtToolDef.auto 'make') gives */
  own?: { tools: readonly string[]; reads: (id: string) => Queries; look: (got: readonly McpAnswer[], id: string, place: string, made: ExtArgs) => Plain | null }
  /** reads what `check` needs and must not wait for (whole files). Never throws; takes as long as it takes */
  prepare: (def: ExtToolDef, args: ExtArgs, place: ExtPlace, signal: AbortSignal) => Promise<void>
  /** the program refused before it did anything: surely nothing is changed (when in doubt: false) */
  untouched: (a: McpAnswer) => boolean
  /** what an error says about a change */
  failure: (a: McpAnswer) => Failure | null
  /** why the program must not even be asked about the file these values name ('' = it may). Asked right before, waits for nothing */
  refuse: (def: ExtToolDef, args: ExtArgs, place: ExtPlace) => string
  /** null = it could not be read, or its content is another one by now. Never throws */
  stage: (f: SourceFile, signal: AbortSignal) => Promise<Staged | null>
  /** guid = what the program said it gave the file. false = it is not so, or not known. Never throws */
  proved: (project: string, p: FileProof, guid: string, signal: AbortSignal) => Promise<boolean>
  /** guid as in `proved`. 'changed' = the file has another content by now, in a format that is not read; 'no' = it is not in the
   *  file, or not known. Never throws */
  saved: (project: string, p: SavedFile, guid: string, signal: AbortSignal) => Promise<'yes' | 'changed' | 'no'>
  /** the answer of FileFirst.write: 'odd' = the file is there but is not what it should be, 'no' = nothing was written */
  made: (a: McpAnswer, path: string) => 'made' | 'odd' | 'no' | null
  /** ExtToolDef.picture: asks the program (call) until there is one checked picture, small enough. image = base64 of a PNG */
  picture: (tool: string, call: (args: ExtArgs) => Promise<McpAnswer>) => Promise<McpAnswer & { image?: string }>
  /** a shorter form of what a reading tool answered, where cutting off its end would lose what matters. null = the usual cut */
  shorten?: (tool: string, text: string) => string | null
  /** ExtToolDef.local: the answer of the app itself. listed = the program's menus, asked just now. Never throws */
  local?: (def: ExtToolDef, place: ExtPlace, signal: AbortSignal, listed: readonly string[]) => Promise<McpAnswer>
  /** ExtToolDef.calls, what the AI is told: the call was taken / refused; unsure = added when no good answer came */
  calls?: { done: string; refused: string; unsure: string }
  /** asked on its own before a change is looked at, because it may take long; the answers come first in what `check` gets.
   *  allowed = the person said yes to its card: only then what runs code of the project may be asked */
  lead?: (def: ExtToolDef, allowed: boolean) => Queries | undefined
  /** why not ('' = go on), by those answers so far: said before anything about the state and the scenes */
  early?: (def: ExtToolDef, got: readonly McpAnswer[]) => string
  /** ExtToolDef.tests: starts them (sent = the values of the card), waits for the end or stops them. Throws only when nothing was sent */
  tests?: (io: TestIo, project: string, sent: ExtArgs, plan: TestPlan) => Promise<TestEnd>
  /** nobody knows whether tests that were sent at `since` (Date.now) are over: '' = they are for certain, else why nothing is changed yet. Never throws */
  testsOver?: (ask: TestIo['ask'], project: string, since: number) => Promise<string>
  /** the card of ExtToolDef.play 'stop' */
  stopNotes: ExtCardInfo['values']
  /** what else this change must meet (files, the object's place): before the card and again right before it is sent, so it
   *  waits for nothing. targets = the objects of def.refs that were given, by field;
   *  scene = the open scenes as just read; got = the answers to `reads` */
  check: (def: ExtToolDef, args: ExtArgs, targets: Readonly<Record<string, PinnedObject>>, place: ExtPlace, scene: NonNullable<StateNow['scene']>, got: readonly McpAnswer[]) => Checked
}

export type CardAnswer = { ok: true } | { ok: false; why: 'denied' | 'no-answer' | 'cancelled'; text?: string }

export interface CallRecord {
  session: ExtSession
  tool: string
  kind: ExtKind
  decision: 'auto' | 'allowed' | 'refused'
  /** '' = not run; called = it was started, what came of it is not known (ExtToolDef.calls) */
  outcome: '' | 'ok' | 'fail' | 'unsure' | 'called'
  /** undone = with outcome 'fail': it was begun, failed and was put back */
  reason: ExtRefuse | TestEnd['reason'] | 'undone' | ''
  ms: number
}

export interface HubDeps {
  /** the room and run as they are at this moment (synchronous: nothing can happen between the check and the call) */
  now: (s: ExtSession) => { state: CallState; roomName: string }
  link: (s: ExtSession) => ExtLink
  program: (id: ExtServerId) => ExtProgram
  label: (tool: string) => string
  /** the app's words about any program, as they are for this one */
  words?: (program: ExtServerId, text: string) => string
  ask: (s: ExtSession, tool: string, card: ExtCardInfo, signal: AbortSignal) => Promise<CardAnswer>
  record: (r: CallRecord) => void
  /** a game plays although the run that started one is over or may not use the program any more; sure = just seen */
  stillPlaying?: (s: ExtSession, sure: boolean) => void
  /** tests were still running when the run that started them was stopped, so its AI tells nobody. how = they were told to stop, or not even that */
  testsLeft?: (s: ExtSession, how: 'stopped' | 'left') => void
  lockChanged: (project: string) => void
  /** a run is over that changed something without a card: what it did, told once, with the last answer that was still on its way */
  autoDone?: (s: ExtSession, done: AutoDone) => void
  /** why a helper that edits files in or around the project keeps it from being changed ('' = none does). Waits for nothing */
  helper?: (project: string, program: ExtServerId) => string
  /** the card's words why there is one again */
  askWhy?: (why: 'unsure' | 'limit') => string
  clock?: () => number
  busyWaitMs?: number
  busyStepMs?: number
  proofMs?: number
  playWaitMs?: number
  playQuietMs?: number
  playStepMs?: number
  settleMs?: number
}

/** image = base64 of a PNG */
export type Reply = { ok: true; text: string; isError: boolean; image?: string } | { ok: false; reason: ExtRefuse; text: string }

const UNSURE = `${UNSURE_MARK} 실행하던 중에 연결이 끊기거나 답이 늦어, 바뀌었는지 알 수 없어요. 다시 보내지 말고 먼저 조회해서 됐는지 확인하세요.`
const ELSEWHERE = `${UNSURE_MARK} 바꾸기는 보냈지만, 결과가 승인한 장면의 물체인지 확인하지 못했어요. 다시 보내지 말고 먼저 조회해서 어디에 됐는지 확인하고 사용자에게 알려 주세요.`
const UNPROVED = `${UNSURE_MARK} 바꾸기는 보냈지만, 결과가 승인한 대로인지 확인하지 못했어요. 다시 보내지 말고 먼저 조회해서 지금 상태를 확인하고 사용자에게 알려 주세요.`
const halfway = (text: string): string =>
  `${UNSURE_MARK} Unity 가 실행하던 중에 오류를 냈어요. 일부가 바뀌었을 수 있어요. 다시 보내지 말고 먼저 조회해서 지금 상태를 확인하고 사용자에게 알려 주세요. (${firstLine(text)})`
/** the program gave an error that is no refusal */
const failed = (why: Failure | null, text: string): string => (why === 'during' ? halfway(text) : why === 'lost' ? UNSURE : `${UNSURE_MARK} Unity 의 답이 뜻을 알 수 없는 오류라 결과를 확인하지 못했어요. 바뀌었을 수도 있어요. 다시 보내지 말고 먼저 조회해서 지금 상태를 확인하세요. (${firstLine(text)})`)
const unsaved = (path: string, isNew: boolean, changed: boolean): string =>
  changed ? `${UNSURE_MARK} Unity 안의 값은 다시 읽어 확인했어요. 파일은 바뀌었지만 (${path}) 읽을 수 없는 형식이라 파일에 적힌 값은 확인하지 못했어요. 다시 보내지 말고 이 사실을 사용자에게 알려 주세요.` : `${UNSURE_MARK} Unity 안에서는 ${isNew ? '만들어졌지만' : '바뀌었지만'} 파일 저장은 확인하지 못했어요 (${path}). 다시 보내지 말고, 사용자에게 Unity 에서 File → Save Project 로 저장한 뒤 확인해 달라고 알려 주세요.`
const oddImport = (path: string): string =>
  `파일(${path})은 프로젝트에 들어갔지만 Unity 가 그 종류의 파일로 읽지 못했어요. 파일이 깨졌거나 내용이 확장자와 다를 수 있어요. 다시 요청해도 같으니, 사용자에게 Unity 콘솔을 보고 그 파일을 Unity 에서 지워 달라고 알려 주세요.`
const SCENE_MOVED = '그 사이 장면이 바뀌었어요. 저장하지 않았어요. 장면을 다시 확인한 뒤 다시 요청해 주세요.'
const WRITE_MS = 60_000
/** reading files (before the card, before sending, the app's own copy, the look at the result) takes at most this long */
const FILES_MS = 60_000
const DROP_MS = 3000

/** f, but never longer than ms and not after `signal`: null then, and what f still gives goes to `late`. A disk that does not
 *  answer may never hold a project. */
function bounded<T>(ms: number, signal: AbortSignal, f: (signal: AbortSignal) => Promise<T>, late?: (v: T) => void): Promise<T | null> {
  return new Promise((resolve) => {
    const ctl = new AbortController()
    let over = false
    const end = (v: T | null): void => {
      if (over) return
      over = true
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      resolve(v)
    }
    const stop = (): void => {
      ctl.abort()
      end(null)
    }
    const timer = setTimeout(stop, ms)
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    f(ctl.signal).then(
      (v) => (over ? late?.(v) : end(v)),
      () => end(null)
    )
  })
}
const leftFile = (path: string, why: string): string =>
  `모델을 가리키는 파일(${path})까지만 됐고 장면에는 아직 놓지 않았어요. 이유: ${why} AI Hub 는 그 파일을 지우지 않았어요. 그대로 있으면 다음 요청 때 다시 써요. 이 사실을 사용자에게 알려 주세요.`
const oddFile = (path: string): string =>
  `모델을 가리키는 파일(${path})을 만들었지만 Unity 가 프리팹으로 읽지 못해 장면에 놓지 않았어요. 다시 요청해도 같으니, 사용자에게 Unity 콘솔을 보고 그 파일을 지워 달라고 알려 주세요.`
const fileUnsure = (path: string): string =>
  `${UNSURE_MARK} 장면에는 아무것도 놓지 않았어요. 모델을 가리키는 파일(${path})이 만들어졌는지는 알 수 없어요. 다시 보내지 말고 먼저 asset_find 로 확인하세요.`
const CARD_LOST = '승인을 기다리는 동안 프로그램과의 연결이 끊겨 실행하지 않았어요. 바뀐 것은 없어요. 지금 상태를 다시 확인한 뒤 필요하면 다시 요청하세요.'
const STARTED = '게임을 시작했고, 재생 중인 것을 확인했어요. 재생 중에는 바꾸는 도구를 쓸 수 없어요. 볼 일이 끝나면 editor_playmode_stop 으로 멈추세요.'
const START_UNSURE = `${UNSURE_MARK} 게임을 시작하라고 보냈지만 재생 중인 것을 확인하지 못했어요. 컴파일 오류가 있으면 시작되지 않아요. 다시 보내지 말고 먼저 editor_status 와 console_get 으로 확인하세요.`
const STOPPED = '게임을 멈췄고, 멈춘 것을 확인했어요. 재생 중에 장면에서 바뀐 것은 사라졌어요.'
const STOP_UNSURE = `${UNSURE_MARK} 게임을 멈추라고 보냈지만 멈춘 것을 확인하지 못했어요. 다시 보내지 말고 먼저 editor_status 로 확인하세요.`
const NOT_PLAYING = '게임이 재생 중이 아니에요. 이미 멈춰 있어서 아무것도 하지 않았어요.'
const NO_MARKS = '지금 재생을 다른 재생과 구별할 정보를 받지 못해 멈추지 않았어요. 사용자에게 Unity 에서 재생(▶) 버튼을 다시 눌러 직접 멈춰 달라고 하세요.'
const PLAYING = '게임이 이미 재생 중이라 새로 시작하지 않았어요. 사용자가 켠 것일 수 있어요. 지금 화면을 보려면 capture_game_view 를 쓰세요.'
const UNANSWERED = '앞서 보낸 테스트 요청의 답을 아직 기다리는 중이라 아무것도 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'
const UNSETTLED = '테스트가 끝난 뒤 Unity 가 장면을 되돌리는 중일 수 있어 아무것도 바꾸지 않았어요. 잠시 뒤 다시 해 주세요. 계속 같으면 사용자에게 Unity 에서 열린 장면을 저장하거나 저장된 장면을 열어 달라고 하세요.'
const SLOW = 'Unity 의 답이 느려 지금 상태를 확실히 알 수 없어서 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'

/** not without a card after all. Nothing was sent or counted */
class NeedsCard extends Error {}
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
  /** the AI does not get the answer any more */
  deaf: () => boolean
  /** the program's connection ended while a card was open */
  lost: boolean
  /** ExtToolDef.calls: the menu it asks for; taken = why the person took that back ('' = not) */
  menu: string
  taken: string
  claimed: boolean
  /** stops the game: a helper that edits code never stands in its way, nor it in a helper's */
  stop: boolean
  /** without a card: it was counted, so it never goes a second time */
  sent: boolean
}

type Rec = Omit<CallRecord, 'ms'>
type Base = { ids: string[]; reads: readonly McpAnswer[]; base: CardBase; scene: string; place: string; fixed: ExtArgs; shown: ExtArgs; notes: ExtCardInfo['values']; file?: FileFirst; source?: SourceFile; proof?: FileProof; after?: After; saved?: SavedFile; tests?: TestPlan; turn: number }

/** Can this still be the game seen before? (late = asked for before that one was: its frames tell nothing) */
const samePlay = (was: StateNow['state'], now: StateNow['state'], late: boolean): boolean =>
  isPlaying(now) && !now.compiling && !now.reloading && now.loads === was.loads && (late || now.frame >= was.frame)
const placeOf = (s: ExtSession): ExtPlace => ({ project: s.target, cwd: s.cwd, folder: s.folder })

export class ExtHub {
  readonly locks = new Locks()
  /** changes of one project run one after another */
  private queue = new Map<string, Promise<unknown>>()
  private epochs = new Map<string, number>()
  /** project -> even: how often it was changed (or may have been), times two, whoever asked for it; odd while a change is
   *  being sent. A card made meanwhile keeps the odd number, which is never right again. */
  private turns = new Map<string, number>()
  /** project -> the number in `turns` after code of the project was started by name: what it changed (or still will) is not
   *  known, so no card from before stands for anything any more */
  private wild = new Map<string, number>()
  private live = new Set<Req>()
  /** project -> the run that told the game to start last, until it was seen stopped or its room was told that it goes on */
  private plays = new Map<string, ExtSession>()
  /** project -> tests that were started: nothing is changed until they are seen to be over and Unity went back to the scenes from before
   *  (`scene`), or the editor was started again (only stopping a game is never held back). unsure = their end was not seen; over = when it
   *  was (0 = not yet). Looking at the scenes says nothing about that. (The lock of their run does not wait for it.) */
  private loose = new Map<string, { editor: string; scene: string; since: number; unsure: boolean; over: number; open: boolean }>()

  /** the program of a project's key */
  private owner = new Map<string, ExtServerId>()

  /** run and program -> what it did and may still do without a card. Only of runs that go on, or have an answer on its way */
  private autos = new Map<string, AutoRun<ExtSession>>()

  private d: HubDeps

  constructor(d: HubDeps) {
    this.d = d
  }

  /**
   * The person blocked the room, switched it off, lowered what it may do (./gateCore.ts judge) or changed its folder: every request that came
   * in before counts as withdrawn, also one that was allowed already and waits its turn, and also when the setting is
   * put back right after. (A change that was already sent cannot be taken back.) program = only what goes to this one;
   * without it, everything of the room.
   */
  withdraw(roomId: string, program?: ExtServerId): void {
    const all = program === undefined
    const k = all ? roomId : `${roomId}\n${program}`
    this.epochs.set(k, (this.epochs.get(k) ?? 0) + 1)
    const hit = (s: ExtSession): boolean => s.roomId === roomId && (all || s.serverId === program)
    for (const r of [...this.live]) if (hit(r.s)) r.ctl.abort()
    this.tellPlaying(hit)
  }
  /** The person took a menu off the list: every request for it that came in before is withdrawn, in all rooms of the project,
   *  also when it is picked again right after. */
  recall(project: string, menu: string, why: string): void {
    for (const r of [...this.live]) {
      if (r.s.project !== project || r.menu !== menu) continue
      r.taken = why
      r.ctl.abort()
    }
  }
  /** both only go up */
  private epoch(s: ExtSession): number {
    return (this.epochs.get(s.roomId) ?? 0) + (this.epochs.get(`${s.roomId}\n${s.serverId}`) ?? 0)
  }
  private auto(s: ExtSession): AutoRun<ExtSession> | undefined {
    return this.autos.get(`${s.runId}\n${s.serverId}`)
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
      if (kind === 'change' && !canChange(a)) return []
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
    const r: Req = { s, epoch: this.epoch(s), ctl: new AbortController(), until: t0 + SEND_BY_MS, deaf: () => signal.aborted || !this.d.now(s).state.live, lost: false, menu: '', taken: '', claimed: false, stop: def?.play === 'stop', sent: false }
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
      const auto = this.auto(s)
      if (auto && def?.auto && rec.decision === 'auto') {
        if (rec.outcome === 'ok') auto.done[def.auto]++
        else if (rec.outcome === 'unsure') auto.done.unsure++
      }
      this.autoOver(s)
    }
  }

  /** The run is over and nothing of it is on its way any more: what it did without a card is told, and forgotten. */
  private autoOver(s: ExtSession): void {
    const a = this.auto(s)
    if (!a?.ended || [...this.live].some((r) => r.s.runId === s.runId && r.s.serverId === s.serverId)) return
    this.autos.delete(`${s.runId}\n${s.serverId}`)
    if (!a.done.make && !a.done.move && !a.done.unsure) return
    try {
      this.d.autoDone?.(a.session, a.done)
    } catch {
      /* only a line in the room */
    }
  }

  private clock(): number {
    return (this.d.clock ?? Date.now)()
  }

  /** Asked again after everything that was waited for. */
  private check(r: Req, kind: ExtKind): void {
    const { state } = this.d.now(r.s)
    const why = refusal(state, kind) ?? (r.epoch !== this.epoch(r.s) || r.taken ? 'withdrawn' : r.lost ? 'not-connected' : r.ctl.signal.aborted ? 'cancelled' : kind === 'change' && this.clock() > r.until ? 'expired' : null)
    if (why) throw new Refused(why, why === 'read-only' ? (this.d.words?.(r.s.serverId, readOnlyDetail(state)) ?? readOnlyDetail(state)) : why === 'project' ? (state.moved ?? '') : why === 'not-connected' ? CARD_LOST : why === 'withdrawn' && r.epoch === this.epoch(r.s) ? r.taken : '')
    const helper = kind === 'change' && !r.stop ? this.d.helper?.(r.s.target, r.s.serverId) : ''
    if (helper) throw new Refused('helper', helper)
  }
  /** The rooms with a change on its way, from the moment it was asked for until its result was looked at, in a project that `hits`.
   *  Looking at a project, or keeping it after a change, is none. (./helperGuard.ts; check() and claim() are one step.) */
  changing(hits: (project: string) => boolean, program?: ExtServerId): string[] {
    return [...new Set([...this.live].flatMap((r) => (r.claimed && !r.stop && (!program || r.s.serverId === program) && hits(r.s.target) ? [r.s.roomId] : [])))]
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
    this.owner.set(s.project, s.serverId)
    const got = this.lock(s.project, () => this.locks.claim(s.project, { runId: s.runId, roomId: s.roomId, roomName: this.d.now(s).roomName }))
    if (!got.ok) throw new Refused('locked', `지금 '${got.by.roomName}' 방이 ${this.d.program(s.serverId).locks ?? '이 프로젝트를'} 고치는 중이라 바꾸지 않았어요. 그 방의 작업이 끝난 뒤 다시 해 주세요.`)
    r.claimed = true
  }

  private async run(r: Req, def: ExtToolDef, raw: unknown, rec: Rec): Promise<Reply> {
    this.check(r, def.kind)
    const checked = checkArgs(def, raw)
    if (!checked.ok) throw new Refused('bad-args', `보낸 값이 맞지 않아 실행하지 않았어요. ${checked.why}`)
    const args = checked.args
    if (def.calls) r.menu = String(args.path)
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
        const { plans } = this.d.program(r.s.serverId)
        if (plans) return this.planned(r, def, args, plans, rec)
        if (!this.auto(r.s)) this.autos.set(`${r.s.runId}\n${r.s.serverId}`, new AutoRun(r.s)) // the run goes on: check() just said so
        let first: Base | undefined
        let play: StateNow | undefined
        try {
          if (def.play === 'stop') play = await this.seePlay(r, link, up.gen)
          else {
            const done = this.mayAuto(r, def, args, link) ? await this.inTurn(s0, () => this.sendAuto(r, def, args, link, up.gen, rec)) : null
            if (done) return done
            // a card stands for the scene as it is: not as it is before what goes without one
            if (currentAccess(this.d.now(r.s).state) === 'auto' && this.queue.has(s0)) await this.inTurn(s0, async () => undefined)
            this.check(r, kind)
            const lead = await this.lead(r, def, link, up.gen, false)
            await this.prepare(r, def, args)
            first = await this.base(r, def, args, link, up.gen, false, lead)
          }
        } catch (e) {
          if (r.sent) throw e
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
        return first ? this.change(r, def, args, first, link, up.gen, rec) : this.stopPlay(r, def, play as StateNow, link, up.gen, rec)
      }
      rec.decision = 'auto'
      const no = this.d.program(r.s.serverId).refuse(def, args, placeOf(r.s))
      if (no) throw new Refused('target', no)
      const ask = (x: ExtArgs): Promise<McpAnswer> => link.call(up.gen, def.name, x, READ_MS, () => !r.ctl.signal.aborted)
      let a: McpAnswer & { image?: string }
      try {
        a = await (def.local ? this.local(r, def, link, up.gen) : def.picture ? this.d.program(r.s.serverId).picture(def.name, (x) => ask(x)) : ask(args))
      } catch (e) {
        this.check(r, kind)
        if (e instanceof Refused) throw e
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
      const short = a.isError ? null : this.d.program(r.s.serverId).shorten?.(def.name, a.text)
      return { ok: true, text: short ?? cutResult(a.text), isError: a.isError, ...(a.image ? { image: a.image } : {}) }
    }
  }

  private async local(r: Req, def: ExtToolDef, link: ExtLink, gen: number): Promise<McpAnswer> {
    const listed = await link.menus(gen, () => !r.ctl.signal.aborted)
    if (!Array.isArray(listed)) throw listed.why === 'not-connected' ? new NotSent('no list') : new Refused(listed.why, listed.text)
    const got = await bounded(FILES_MS, r.ctl.signal, async (signal) => this.d.program(r.s.serverId).local?.(def, placeOf(r.s), signal, listed) ?? null)
    return got ?? { text: '제때 확인하지 못했어요. 잠시 뒤 다시 해 주세요.', isError: true }
  }

  /** last = right before the state is asked: for tests that one look at the code is enough */
  private async prepare(r: Req, def: ExtToolDef, args: ExtArgs, last = false): Promise<void> {
    if (def.tests && !last) return
    await bounded(FILES_MS, r.ctl.signal, (signal) => this.d.program(r.s.serverId).prepare(def, args, placeOf(r.s), signal))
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
    const now = await (this.loose.get(project)?.unsure ? this.glance(link, gen, go) : link.look(gen, [], go))
    if (!('ok' in now) && now.scene && now.editor && (now.state.ready || isPlaying(now.state))) this.locks.looked(project, mark)
    return now
  }

  /** after tests: they may have run in a program that cannot tell its top objects */
  private async glance(link: ExtLink, gen: number, go: () => boolean): Promise<StateNow | LinkFail> {
    const full = await link.look(gen, [], go)
    return 'ok' in full && full.why === 'tool-changed' ? link.look(gen, [], go, false, false, undefined, undefined, true) : full
  }

  /** Tests (loose): are they over by now, and the scenes back? Else nothing is changed. */
  private async testsOver(r: Req, link: ExtLink, gen: number): Promise<void> {
    const was = this.loose.get(r.s.project)
    if (!was) return
    const done = (): void => {
      if (this.loose.get(r.s.project) === was) this.loose.delete(r.s.project)
    }
    const editor = link.editor()
    if (was.editor && editor && editor !== was.editor) return done()
    if (!was.over) {
      // its call is not even answered: it may still be about to begin
      if (was.open) throw new Refused('editor-busy', UNANSWERED)
      const ask: TestIo['ask'] = async (tool, args, ms) => {
        if (link.verdict(tool) !== 'read') throw new NotSent('no question')
        return link.call(gen, tool, args, ms, () => !r.ctl.signal.aborted)
      }
      const no = await bounded(READ_MS, r.ctl.signal, async () => this.d.program(r.s.serverId).testsOver?.(ask, r.s.target, was.since) ?? null)
      this.check(r, 'change')
      if (no !== '') throw new Refused('editor-busy', no ?? '')
      was.over = this.clock()
      was.unsure = false // only the scenes may still be on their way back
    }
    const mark = this.locks.mark()
    const now = await this.glance(link, gen, () => !r.ctl.signal.aborted)
    this.check(r, 'change')
    if ('ok' in now) throw new Refused(now.why, now.text)
    if (isPlaying(now.state)) throw new Refused('editor-busy', this.d.program(r.s.serverId).busy(now.state))
    const late = this.clock() - was.over >= (this.d.settleMs ?? SETTLE_MS)
    // a cancelled run says so before the scenes are back; the one the tests are in has no file
    if (!now.scene || !now.state.ready || now.state.compiling || now.state.reloading || (now.scene.key !== was.scene && !(late && now.scene.open.every((o) => o.path)))) {
      const e = new Refused('editor-busy', UNSETTLED)
      e.passing = !late
      throw e
    }
    this.locks.looked(r.s.project, mark)
    done()
  }

  /** ExtProgram.lead: the slow questions. How old their answers are does not count; what must be new is looked at after it. */
  private async lead(r: Req, def: ExtToolDef, link: ExtLink, gen: number, allowed: boolean): Promise<McpAnswer[]> {
    await this.testsOver(r, link, gen)
    const program = this.d.program(r.s.serverId)
    const next = program.lead?.(def, allowed)
    const got: McpAnswer[] = []
    for (let q = next?.(got); q; q = next?.(got)) {
      if (link.verdict(q.tool) !== 'read') throw new Refused('tool-changed')
      try {
        got.push(await link.call(gen, q.tool, q.args, READ_MS, () => !r.ctl.signal.aborted))
      } catch (e) {
        throw e instanceof LinkSlow ? new Refused('editor-busy', e.message) : new Refused('not-connected')
      } finally {
        this.check(r, 'change')
      }
      if (program.failure(got[got.length - 1]) === 'lost') throw new Refused('not-connected') // nothing more is asked
      const no = program.early?.(def, got)
      if (no) throw new Refused('editor-busy', no)
    }
    return got
  }

  /** The program's state for a change, or a refusal. lead = what was asked before */
  private async base(r: Req, def: ExtToolDef, args: ExtArgs, link: ExtLink, gen: number, auto = false, lead: readonly McpAnswer[] = []): Promise<Base> {
    const { s } = r
    const program = this.d.program(s.serverId)
    const refs = (def.refs ?? []).filter((k) => typeof args[k] === 'string')
    const mark = this.locks.mark()
    const turn = this.turns.get(s.project) ?? 0
    let no = ''
    let seen = ''
    const more = (t: readonly PinnedObject[]): Queries | undefined => {
      const id = t[0]?.id ?? ''
      seen = id
      const next = !auto || !id ? program.reads(def, args, id) : this.auto(s)?.own.has(id) ? program.own?.reads(id) : undefined
      return next && ((got) => ((no = program.refuse(def, args, placeOf(s))) ? null : next(got)))
    }
    // the scripts were read before this look began: whether they still are the same is asked as late as can be
    const last = def.calls || def.tests ? (): Promise<void> => this.prepare(r, def, args, true) : undefined
    const now = await link.look(gen, refs.map((k) => args[k] as string), () => !r.ctl.signal.aborted, def.closer, def.whole, more, last, def.tests)
    if (auto && def.auto === 'move' && 'ok' in now) this.auto(s)?.forget(seen, String(args[refs[0]]))
    this.check(r, 'change')
    if ('ok' in now) throw new Refused(now.why, now.text)
    if (def.play && isPlaying(now.state)) throw new Refused('editor-busy', PLAYING)
    const got = [...lead, ...(now.reads ?? [])]
    const early = program.early?.(def, got)
    if (early) throw new Refused('editor-busy', early)
    const busy = program.busy(now.state, def)
    if (busy) {
      const e = new Refused('editor-busy', busy)
      e.passing = program.passing(now.state, def)
      throw e
    }
    if (!now.scene) throw new Refused('editor-busy', '열린 장면을 확인하지 못해 바꾸지 않았어요. Unity 에서 장면을 연 뒤 다시 해 주세요.')
    if (!now.editor) throw new Refused('editor-busy', '어느 에디터인지 확인하지 못해 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.')
    if (!now.scene.saved && !now.scene.roots.length) throw new Refused('editor-busy', '저장하지 않은 빈 장면은 다른 장면과 구별할 수 없어 바꾸지 않아요. 장면을 먼저 저장해 달라고 사용자에게 알려 주세요.')
    const free = def.needsOneSceneWithout
    if (free && args[free] === undefined && now.scene.count !== 1) throw new Refused('target', `장면이 여러 개 열려 있으면 어느 장면에 만들어질지 정할 수 없어요. 활성 장면에 있는 물체를 ${free} 로 정해서 다시 요청하거나, 사용자에게 장면을 하나만 열어 달라고 하세요.`)
    if (def.needsOneScene && now.scene.count !== 1) throw new Refused('target', '장면이 여러 개 열려 있으면 어느 장면에 놓일지 정할 수 없어요. 사용자에게 장면을 하나만 열어 달라고 하세요.')
    // whatever kind of tool the program says it is, and also when nothing was asked about the file
    no ||= program.refuse(def, args, placeOf(s))
    if (no) throw new Refused('target', no)
    const checked = program.check(def, args, Object.fromEntries(refs.map((k, i) => [k, now.targets[i]])), placeOf(s), now.scene, got)
    if ('problem' in checked) throw new Refused(checked.why ?? 'target', checked.problem)
    // the scenes were read after everything sent before: what an earlier change did is visible now
    this.locks.stateRead(s.project, s.runId, mark)
    const pinned = (f: (i: number) => string): ExtArgs => ({ ...args, ...Object.fromEntries(refs.map((k, i) => [k, f(i)])) })
    return {
      ids: now.targets.map((t) => t.id),
      reads: now.reads ?? [],
      turn,
      base: { link: gen, editor: now.editor, scene: now.scene.key, roots: now.scene.roots, dirty: now.state.dirty === true, loads: now.state.loads, targets: [...now.targets.map((t) => t.key), ...checked.key] },
      scene: now.scene.label,
      place: now.scene.place,
      fixed: { ...(def.sends ? {} : pinned((i) => now.targets[i].id)), ...checked.send },
      shown: pinned((i) => now.targets[i].path),
      notes: checked.notes,
      ...(checked.file ? { file: checked.file } : {}),
      ...(checked.source ? { source: checked.source } : {}),
      ...(checked.proof ? { proof: checked.proof } : {}),
      ...(checked.after ? { after: checked.after } : {}),
      ...(checked.saved ? { saved: checked.saved } : {}),
      ...(checked.tests ? { tests: checked.tests } : {})
    }
  }

  // ---------- without a card (./autoCore.ts) ----------

  /** Worth a turn? What really decides is asked there (sendNow). */
  private mayAuto(r: Req, def: ExtToolDef, args: ExtArgs, link: ExtLink): boolean {
    const a = this.auto(r.s)
    if (!def.auto || !a || a.over || currentAccess(this.d.now(r.s).state) !== 'auto') return false
    if (def.auto === 'make') return !(def.refs ?? []).some((k) => args[k] !== undefined)
    const own = this.d.program(r.s.serverId).own
    // the object may just be on its way
    return !!own && own.tools.every((t) => link.verdict(t) === 'read') && (a.own.size > 0 || this.queue.has(r.s.project))
  }
  /** Is this one of the changes that need no card in this room? null = no · '' = yes, now · else why it needs one from now on */
  private autoWhy(r: Req, def: ExtToolDef, b: Base): null | '' | 'unsure' | 'limit' {
    const a = this.auto(r.s)
    if (!def.auto || !a || currentAccess(this.d.now(r.s).state) !== 'auto') return null
    if (def.auto === 'make' ? b.ids.length : !a.own.has(b.ids[0])) return null
    return a.over
  }
  /** In its turn: the state is only read now, after everything before it. null = it needs a card (which never waits in a turn). */
  private async sendAuto(r: Req, def: ExtToolDef, args: ExtArgs, link: ExtLink, gen: number, rec: Rec): Promise<Reply | null> {
    this.check(r, 'change')
    try {
      return await this.sendNow(r, def, args, null, link, gen, rec, null, { release: () => undefined })
    } catch (e) {
      if (e instanceof NeedsCard) return null
      throw e
    }
  }
  /** After an object was made (also with a card), or moved without one: from here on it may be moved without a card, when everything
   *  about it is certain. Else it never may again in this run. was = as it was before it was moved */
  private async keepOwn(r: Req, def: ExtToolDef, args: ExtArgs, id: string, b: Base, was: Plain | null, made: ExtArgs, link: ExtLink, gen: number): Promise<void> {
    const { s } = r
    const own = this.d.program(s.serverId).own
    const a = this.auto(s)
    a?.own.delete(id)
    // (also after the last one without a card: then it is one of these, and its next card says why)
    if (!own || !a || a.stopped || a.ended || currentAccess(this.d.now(s).state) !== 'auto') return
    // made: at the top, and not one that was there before
    if (def.auto === 'make' ? b.ids.length || b.base.roots.includes(id) : !was) return
    if (own.tools.some((t) => link.verdict(t) !== 'read')) return
    const look = await bounded(OWN_MS, r.ctl.signal, async (signal) => {
      const next = own.reads(id)
      const got: McpAnswer[] = []
      for (let q = next(got); q; q = next(got)) got.push(await link.call(gen, q.tool, q.args, OWN_MS, () => !signal.aborted))
      return own.look(got, id, b.place, made)
    })
    if (look && !a.ended && (!was || movedOnly(was, look, args))) a.own.set(id, { look, made, editor: b.base.editor, loads: b.base.loads, place: b.place })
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
      const why = this.autoWhy(r, def, first)
      await this.askCard(r, def, first.scene, [...cardValues(def, first.shown, program.word), ...first.notes], why ? this.d.askWhy?.(why) : '')
      return await this.inTurn(s.project, () => this.send(r, def, args, first, link, gen, rec, hold))
    } finally {
      hold.release()
    }
  }

  /**
   * A change of a program that plans it itself. The card stands for the whole plan: once allowed, the plan is made again only to
   * see that it is still the same, and what is sent is the one from the card. Without a certain answer it is told as not known,
   * and never sent again. Always with a card.
   */
  private async planned(r: Req, def: ExtToolDef, args: ExtArgs, plans: ExtPlans, rec: Rec): Promise<Reply> {
    const { s } = r
    const plan = async (): Promise<ExtPlanned & { ok: true }> => {
      const mark = this.locks.mark()
      const got = await bounded(READ_MS, r.ctl.signal, (signal) => plans.make(s.project, def, args, signal, s.target))
      this.check(r, 'change')
      if (!got) throw new Refused('not-connected')
      if (!got.ok) throw new Refused(got.why, got.text)
      this.locks.stateRead(s.project, s.runId, mark) // it says how things are after everything sent before
      return got
    }
    const { plan: first, values } = await plan()
    /** nobody else has this one */
    const fixed: unknown = structuredClone(first)
    await this.askCard(r, def, '', values)
    return this.inTurn(s.project, async () => {
      this.check(r, 'change')
      const again = await plan()
      if (!isDeepStrictEqual(again.plan, fixed)) throw new Refused('changed-meanwhile')
      this.check(r, 'change') // the last thing before it is sent
      if (!this.lock(s.project, () => this.locks.sending(s.project, s.runId))) throw new Refused('changed-meanwhile')
      let known = false
      try {
        // nothing was waited for since the check. Once sent it cannot be taken back: its answer is
        // waited for even when the run is stopped
        rec.decision = 'allowed'
        const still = (): (ExtPlanDone & { did: 'no' }) | null => {
          try {
            this.check(r, 'change')
            return null
          } catch (e) {
            if (!(e instanceof Refused)) throw e
            return { did: 'no', why: e.why, text: e.detail }
          }
        }
        const got = await bounded(CHANGE_MS, new AbortController().signal, (signal) => plans.run(s.project, fixed, signal, still))
        known = !!got && got.did !== 'unsure'
        if (got?.did === 'no') {
          rec.decision = 'refused'
          throw new Refused(got.why, got.text)
        }
        if (got?.did === 'undone') {
          rec.outcome = 'fail'
          rec.reason = 'undone'
          return { ok: true, text: cutResult(got.text), isError: true }
        }
        rec.outcome = known ? 'ok' : 'unsure'
        return got?.did === 'yes' ? { ok: true, text: cutResult(got.text), isError: false } : { ok: true, text: got?.text ? cutResult(`${UNSURE_MARK} ${got.text}`) : UNSURE, isError: true }
      } finally {
        this.lock(s.project, () => this.locks.settled(s.project, s.runId, known))
      }
    })
  }

  /** Shows the card; comes back only when it was allowed. */
  private async askCard(r: Req, def: ExtToolDef, scene: string, values: ExtCardInfo['values'], why = ''): Promise<void> {
    const { s } = r
    const card: ExtCardInfo = {
      serverId: s.serverId,
      program: this.d.program(s.serverId).name,
      ai: s.ai,
      roomName: this.d.now(s).roomName,
      project: s.target.split(/[\\/]/).filter(Boolean).pop() ?? s.target,
      target: s.target,
      scene,
      action: this.d.label(def.name),
      values,
      ...(why ? { why } : {})
    }
    this.locks.keep(s.project, s.runId)
    const answer = await this.d.ask(s, def.name, card, r.ctl.signal)
    if (answer.ok) return
    if (answer.why !== 'no-answer') this.check(r, 'change') // the exact reason, when there is one: a card that was taken back is no refusal of the person
    throw new Refused(answer.why, answer.text)
  }

  // ---------- the game in the editor ----------

  /**
   * Looks again and again until `done`, over new connections too: starting the game ends the old one. null = not seen in
   * time, or the editor is gone or does nothing. Goes on when the run is stopped meanwhile: what was sent cannot be taken back,
   * and the room must be told right.
   */
  private async watch(link: ExtLink, done: (now: StateNow) => boolean, gaveUp: (now: StateNow) => boolean): Promise<StateNow | null> {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.d.playWaitMs ?? PLAY_WAIT_MS)
    let quiet = 0
    let misses = 0
    try {
      while (!ctl.signal.aborted && misses < PLAY_MISSES) {
        const up = await link.ensure(ctl.signal)
        const now = up.ok ? await link.look(up.gen, [], () => !ctl.signal.aborted) : up
        if ('ok' in now) {
          if (now.why === 'ended') return null
          if (!up.ok) misses++
          quiet = 0
        } else {
          misses = 0
          if (done(now)) return now
          quiet = gaveUp(now) ? quiet || Date.now() : 0
          if (quiet && Date.now() - quiet >= (this.d.playQuietMs ?? PLAY_QUIET_MS)) return null
        }
        await new Promise((next) => setTimeout(next, this.d.playStepMs ?? PLAY_STEP_MS))
      }
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** The start itself, right after every check of sendNow(). known = seen playing, or surely refused. */
  private async startPlay(r: Req, def: ExtToolDef, link: ExtLink, gen: number, was: Base, rec: Rec): Promise<{ reply: Reply; known: boolean }> {
    const { s } = r
    this.plays.delete(s.project) // an old one is over: it did not play a moment ago
    this.auto(s)?.own.clear() // the scene is another one while it plays, and loaded again after it
    try {
      const a = await link.call(gen, def.name, {}, PLAY_CALL_MS)
      const got = this.d.program(s.serverId).result(a, { def, args: {} })
      if (got && !got.done) {
        rec.outcome = 'fail'
        return { reply: { ok: true, text: `Unity 가 시작을 거절했어요. 게임은 시작되지 않았어요. (${firstLine(a.text)})`, isError: true }, known: true }
      }
    } catch (e) {
      if (e instanceof NotSent) throw e
      // the scripts are reloaded and the editor does not answer: its state tells
    }
    const now = await this.watch(link, (n) => isPlaying(n.state) && !n.state.compiling && !n.state.reloading, (n) => !n.state.compiling && !n.state.reloading)
    const same = !!now && now.editor === was.base.editor
    this.plays.set(s.project, s)
    // the run ended, or the room was blocked, while it started: nobody else says that it plays
    if (!canChange(currentAccess(this.d.now(s).state))) this.tellPlaying((x) => x === s)
    rec.outcome = same ? 'ok' : 'unsure'
    return { reply: { ok: true, text: same ? STARTED : START_UNSURE, isError: !same }, known: same }
  }

  /** The tests, right after every check of sendNow(). They go on until their end, their time is over, or the request is withdrawn (stopped,
   *  blocked, paused …): then they are told to stop, when they are ours for certain. */
  private async runTests(r: Req, link: ExtLink, gen: number, was: Base, rec: Rec): Promise<{ reply: Reply; known: boolean }> {
    const { s } = r
    const { tests } = this.d.program(s.serverId)
    if (!tests || !was.tests) throw new NotSent('no plan')
    this.auto(s)?.own.clear() // tests open scenes of their own, and any code of the project may run
    /** the runner gave up before the call was answered */
    let left = false
    let refused = false
    // refused after all: nothing of it runs, or ever did
    const free = (): void => {
      if (left && refused && this.loose.get(s.project) === mine) this.loose.delete(s.project)
    }
    const io: TestIo = {
      ask: (tool, args, ms) => {
        const asked = link.call(gen, tool, args, ms)
        if (tool !== 'test_run') return asked
        mine.open = true
        asked.then((a) => void (refused = this.d.program(s.serverId).failure(a) === 'refused'), () => undefined).finally(() => {
          mine.open = false
          free()
        })
        return asked
      },
      go: () => !r.ctl.signal.aborted && canChange(currentAccess(this.d.now(s).state))
    }
    const mine = { editor: was.base.editor, scene: was.base.scene, since: Date.now(), unsure: true, over: 0, open: false }
    this.loose.set(s.project, mine)
    const got = await tests(io, s.target, was.fixed, was.tests).catch((e: unknown) => {
      if (e instanceof NotSent) this.loose.delete(s.project)
      throw e
    })
    mine.unsure = !got.known
    if (got.known) mine.over = this.clock()
    left = !got.known
    free()
    rec.outcome = got.outcome
    rec.reason = got.reason
    if (got.running && r.deaf()) {
      try {
        this.d.testsLeft?.(s, got.running)
      } catch {
        /* only a line in the room */
      }
    }
    // like for what is looked at: blocked, paused or withdrawn meanwhile, and what the project says is not handed over
    // (that the time to send is over does not count here)
    const shut = !!refusal(this.d.now(s).state, 'change') || r.epoch !== this.epoch(s) || !!r.taken || r.ctl.signal.aborted
    return { reply: { ok: true, text: shut ? got.shut : got.text, isError: shut || got.outcome !== 'ok' }, known: got.known }
  }

  /** The state for a stop: no scene is needed and nothing in it is compared (a game changes it all the time). */
  private async seePlay(r: Req, link: ExtLink, gen: number): Promise<StateNow> {
    const mark = this.locks.mark()
    const now = await link.look(gen, [], () => !r.ctl.signal.aborted)
    this.check(r, 'change')
    if ('ok' in now) throw new Refused(now.why, now.text)
    if (isPlaying(now.state) ? now.state.compiling || now.state.reloading : this.d.program(r.s.serverId).passing(now.state)) {
      // stopped: maybe it is about to start
      const e = new Refused('editor-busy', 'Unity 가 스크립트를 컴파일하거나 불러오는 중이에요. 끝난 뒤 다시 해 주세요.')
      e.passing = true
      throw e
    }
    if (!isPlaying(now.state)) return now // nothing is sent, so nothing an earlier change left open is settled by this
    if (now.state.loads < 0 || now.state.frame < 0) throw new Refused('editor-busy', NO_MARKS)
    if (!now.editor) throw new Refused('editor-busy', '어느 에디터인지 확인하지 못해 멈추지 않았어요. 잠시 뒤 다시 해 주세요.')
    if (now.scene) this.locks.stateRead(r.s.project, r.s.runId, mark) // as complete as before any other change
    return now
  }

  /**
   * Always asked for: who started the game cannot be known for certain. The card stands for the game that plays now, so
   * the card is worth nothing (`other`) once anybody saw that one stopped, or it may be another one, or a look at the state
   * failed: what happened meanwhile is not known then. A slow answer is an answer; none within the link's 15 seconds is a
   * failed look (the editor answers in well under a second while it plays, and a card can be asked for again). What stays: in
   * a project that does not reload its scripts on play, a game that is stopped and started again between two looks (the link
   * looks every few seconds) and has more frames by the next one looks like the same.
   */
  private async stopPlay(r: Req, def: ExtToolDef, first: StateNow, link: ExtLink, gen: number, rec: Rec): Promise<Reply> {
    const { s } = r
    const stopped = (): Reply => {
      this.plays.delete(s.project)
      rec.decision = 'auto'
      rec.outcome = 'ok'
      return { ok: true, text: NOT_PLAYING, isError: false }
    }
    if (!isPlaying(first.state)) return stopped()
    const turn = this.turns.get(s.project) ?? 0
    let last = first.state
    let other = false
    const lost = (): void => {
      r.lost = true
      r.ctl.abort()
    }
    const hold = link.hold(gen, lost, (now, late) => {
      other ||= !now || !samePlay(last, now, late)
      if (now && !late) last = now
    })
    try {
      this.check(r, 'change')
      await this.askCard(r, def, first.scene?.label ?? '', this.d.program(s.serverId).stopNotes)
      return await this.inTurn(s.project, async () => {
        this.check(r, 'change')
        const look = async (): Promise<StateNow | null> => {
          const from = this.clock()
          const now = await this.seePlay(r, link, gen)
          return this.clock() - from <= FRESH_MS ? now : null
        }
        const now = (await look()) ?? (await look())
        if (!now) throw new Refused('editor-busy', SLOW)
        if (!isPlaying(now.state)) return stopped()
        if (other || now.editor !== first.editor || !samePlay(last, now.state, false) || (this.turns.get(s.project) ?? 0) !== turn) throw new Refused('changed-meanwhile')
        if (!this.lock(s.project, () => this.locks.sending(s.project, s.runId))) throw new Refused('changed-meanwhile')
        this.turns.set(s.project, turn + 1)
        let known = false
        let sent = true
        try {
          rec.decision = 'allowed'
          hold.release()
          try {
            await link.call(gen, def.name, {}, PLAY_CALL_MS)
          } catch (e) {
            if (e instanceof NotSent) {
              sent = false
              known = true
              throw new Refused('not-connected')
            }
          }
          known = !!(await this.watch(link, (n) => !isPlaying(n.state) && n.editor === now.editor, (n) => isPlaying(n.state)))
          if (known) this.plays.delete(s.project)
          rec.outcome = known ? 'ok' : 'unsure'
          return { ok: true, text: known ? STOPPED : STOP_UNSURE, isError: !known }
        } finally {
          this.autoStop(s, !known)
          this.turns.set(s.project, sent ? turn + 2 : turn)
          this.lock(s.project, () => this.locks.settled(s.project, s.runId, known))
        }
      })
    } finally {
      hold.release()
    }
  }

  /**
   * A run is over, or its room may not use the program any more, and the game it started may still play. It is never stopped by
   * the app: the person may be playing it right now, and stopping throws away what was changed while it played. The room is
   * told once, without saying who started what plays now: the person may have stopped it and started another one.
   */
  private tellPlaying(whose: (s: ExtSession) => boolean): void {
    for (const [project, s] of [...this.plays]) {
      if (!whose(s)) continue
      this.plays.delete(project)
      void this.playsNow(s)
        .catch(() => null)
        .then((yes) => {
          if (yes !== false) this.d.stillPlaying?.(s, yes === true)
        })
        .catch(() => undefined)
    }
  }
  /** null = not known */
  private async playsNow(s: ExtSession): Promise<boolean | null> {
    const link = this.d.link(s)
    return bounded(LEFT_MS, new AbortController().signal, async (signal) => {
      const up = await link.ensure(signal)
      const now = up.ok ? await link.look(up.gen, [], () => !signal.aborted) : up
      return 'ok' in now ? null : isPlaying(now.state)
    })
  }

  /**
   * Allowed: everything the card stood for must still be so. The editor's state is the last thing asked and the checks
   * after it do not wait for anything. The whole look may take FRESH_MS (else once more, then no). What stays: the person
   * can press play, edit or change scenes in that short time (only Unity itself could check and change in one step); a
   * change that landed in another scene is seen afterwards and told.
   */
  private async send(r: Req, def: ExtToolDef, args: ExtArgs, first: Base, link: ExtLink, gen: number, rec: Rec, hold: LinkHold): Promise<Reply> {
    this.check(r, 'change') // withdrawn while waiting its turn: the program is not even asked
    if (!first.source) return this.sendNow(r, def, args, first, link, gen, rec, null, hold)
    // the program copies the file itself a moment later: it is given a copy nobody else knows of, made from the content on
    // the card, so changing the file in the room's folder after the last check changes nothing
    const from = first.source
    const drop = (c: Staged | null): Promise<unknown> => bounded(DROP_MS, new AbortController().signal, async () => c?.drop())
    const copy = await bounded(this.d.proofMs ?? FILES_MS, r.ctl.signal, (signal) => this.d.program(r.s.serverId).stage(from, signal), (c) => void drop(c))
    try {
      this.check(r, 'change')
      if (!copy) throw new Refused('changed-meanwhile')
      return await this.sendNow(r, def, args, first, link, gen, rec, copy, hold)
    } finally {
      await drop(copy)
    }
  }

  /** first = null: without a card (sendAuto). Then this one look decides whether that may be, and is what the change goes by. */
  private async sendNow(r: Req, def: ExtToolDef, args: ExtArgs, first: Base | null, link: ExtLink, gen: number, rec: Rec, copy: Staged | null, hold: LinkHold): Promise<Reply> {
    const { s } = r
    const program = this.d.program(s.serverId)
    const changed = (): Refused => new Refused('changed-meanwhile', def.whole ? SCENE_MOVED : '')
    const seen = (lead: readonly McpAnswer[]): Promise<Base> =>
      this.base(r, def, args, link, gen, !first, lead).catch((e: unknown) => {
        if (!first) throw e
        // the object the card named is gone or is another one now
        throw e instanceof Refused && e.why === 'target' ? changed() : e
      })
    /** does the card still stand for this? */
    const stands = (card: Base, now: Base): boolean => sameBase(card.base, now.base) && card.turn >= (this.wild.get(s.project) ?? 0)
    // listing the tests runs code of the project already: only for a card that is still good
    if (first && def.tests && !stands(first, await seen(await this.lead(r, def, link, gen, false)))) throw changed()
    const lead = await this.lead(r, def, link, gen, !!first)
    const look = async (): Promise<Base | null> => {
      await this.prepare(r, def, args)
      const from = this.clock()
      const b = await seen(lead)
      return this.clock() - from <= FRESH_MS ? b : null
    }
    const again = (await look()) ?? (await look())
    const auto = this.auto(s)
    if (!again && !first && def.auto === 'move') auto?.forget('', String(args[(def.refs ?? [])[0]]))
    if (!again) throw new Refused('editor-busy', SLOW)
    /** what is moved without a card, as it is now */
    let was: Plain | null = null
    let made = args
    if (first) {
      // the file of ours is the very one the card stands for, or still not there
      if (!stands(first, again) || first.file?.key !== again.file?.key || (copy && !copy.same())) throw changed()
      // a card about the whole scene stands for it as it was: any other change since then is not on the card, seen or not
      if ((def.whole || def.calls) && first.turn !== again.turn) throw changed()
    } else {
      if (!auto || this.autoWhy(r, def, again) !== '') throw new NeedsCard()
      if (def.auto === 'move') {
        const [id] = again.ids
        const o = auto.own.get(id)
        // whatever comes now, it is only one of these again when that was seen afterwards (keepOwn)
        auto.own.delete(id)
        if (!o) throw new NeedsCard()
        made = o.made
        was = program.own?.look(again.reads, id, again.place, made) ?? null
        if (!unchanged(o, { look: was, editor: again.base.editor, loads: again.base.loads, place: again.place })) throw new NeedsCard()
      }
      this.locks.keep(s.project, s.runId)
    }
    if (!this.lock(s.project, () => this.locks.sending(s.project, s.runId))) throw new Refused('changed-meanwhile')
    let known = true
    /** nothing was sent, or the program surely did nothing: open cards about the scene stay good */
    let untouched = false
    const more = def.calls ? ` ${program.calls?.unsure}` : ''
    const turn = this.turns.get(s.project) ?? 0
    this.turns.set(s.project, turn + 1)
    try {
      // nothing is waited for between the checks inside base() (files last) and the first request sent here
      rec.decision = first ? 'allowed' : 'auto'
      if (!first && auto) {
        auto.sent++
        r.sent = true
      }
      if (def.play) {
        hold.release() // the connection may end now without anything being wrong
        const got = await this.startPlay(r, def, link, gen, again, rec)
        known = got.known
        return got.reply
      }
      if (def.tests) {
        hold.release()
        const got = await this.runTests(r, link, gen, again, rec)
        known = got.known
        return got.reply
      }
      // nothing answers while a window of the menu waits for the person: that is no lost connection
      if (def.calls) hold.release()
      let tool = def.sends ?? def.name
      let args1: ExtArgs = copy ? { ...again.fixed, source: copy.path } : again.fixed
      const f = again.file
      if (f) {
        const no = await this.fileFirst(r, f, again, look, link, gen, rec)
        if (no) {
          known = !no.unsure
          untouched = !!no.untouched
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
        untouched = !!f.key
        return this.left(f, new Refused('not-connected'), rec)
      }
      const got = program.result(a, { def, args: args1 })
      // (when a file was made for it just before, that is a change)
      untouched = !!got && !got.done && (!f || !!f.key) && program.untouched(a)
      if (f && got && !got.done) return this.left(f, new Refused('changed-meanwhile', `Unity 가 거절했어요 (${cutResult(a.text).slice(0, 300)}).`), rec)
      if (!got && a.isError) {
        known = false
        rec.outcome = 'unsure'
        return { ok: true, text: `${failed(program.failure(a), a.text)}${more}`, isError: true }
      }
      if (!got) throw new Error('not an answer this program gives')
      if (def.calls) {
        rec.outcome = got.done ? 'called' : 'fail'
        return { ok: true, text: got.done ? `${CALLED_MARK} ${program.calls?.done}` : `${NOT_RUN_MARK} ${program.calls?.refused}`, isError: !got.done }
      }
      if (got.done && again.after) {
        const now = program.refuse(def, args, placeOf(s)) ? null : await this.readAgain(r, again.after, got.id, link, gen)
        const file = again.saved
        const kept = file && now?.ok && !got.odd ? await bounded(this.d.proofMs ?? FILES_MS, r.ctl.signal, (signal) => program.saved(s.target, file, got.guid ?? '', signal)) : 'yes'
        if (file && kept !== 'yes') {
          known = false
          rec.outcome = 'unsure'
          return { ok: true, text: unsaved(file.path, !!def.makes, kept === 'changed'), isError: true }
        }
        // a value the program says it did not take, although it reads as sent: not known what that means
        known = !!now && !(now.ok && got.odd)
        rec.outcome = !known ? 'unsure' : now?.ok ? 'ok' : 'fail'
        return { ok: true, text: known && now ? cutResult(now.text) : UNPROVED, isError: rec.outcome !== 'ok' }
      }
      const other = again.proof || def.removes
      if (got.done && !(again.proof ? await this.proved(r, again.proof, got.guid ?? '', link, gen) : def.removes ? await link.gone(gen, got.id) : (await link.where(gen, got.id)) === again.place)) {
        known = false
        rec.outcome = 'unsure'
        return { ok: true, text: other ? UNPROVED : ELSEWHERE, isError: true }
      }
      if (got.done && got.odd) {
        rec.outcome = 'fail'
        return { ok: true, text: oddImport(String(args1[def.makes ?? ''])), isError: true }
      }
      rec.outcome = got.done ? 'ok' : 'fail'
      if (got.done && (def.auto === 'make' || was)) await this.keepOwn(r, def, args, got.id, again, was, made, link, gen).catch(() => undefined) // it is done, whatever comes of this
      return { ok: true, text: cutResult(a.text), isError: !got.done }
    } catch (e) {
      if (e instanceof NotSent) {
        untouched = true // the only one sent, or the first
        throw new Refused('not-connected')
      }
      // never sent again by the app
      known = false
      rec.outcome = 'unsure'
      return { ok: true, text: `${UNSURE}${more}`, isError: true }
    } finally {
      // before anybody else has a turn
      this.autoStop(s, !known || (!!def.calls && !untouched))
      if ((def.calls || def.tests) && !untouched) this.wild.set(s.project, turn + 2)
      this.turns.set(s.project, untouched ? turn : turn + 2)
      this.lock(s.project, () => this.locks.settled(s.project, s.runId, known))
    }
  }

  private autoStop(s: ExtSession, stop: boolean): void {
    const a = this.auto(s)
    if (a && stop) a.stopped = true
  }

  /** Is the file as it should be, and (a saved scene) does the program say that nothing is unsaved any more? Too slow, or the
   *  run is over: not known. */
  private async proved(r: Req, p: FileProof, guid: string, link: ExtLink, gen: number): Promise<boolean> {
    const ok = await bounded(this.d.proofMs ?? FILES_MS, r.ctl.signal, async (signal) => {
      if (!(await this.d.program(r.s.serverId).proved(r.s.target, p, guid, signal))) return false
      if (!('was' in p)) return true
      const now = await link.look(gen, [], () => !signal.aborted)
      return !('ok' in now) && now.scene?.open.find((o) => o.path === p.path)?.dirty === false
    })
    return ok === true
  }

  /** What the program says about it now. Too slow, no answer, or the run is over: null */
  private readAgain(r: Req, after: After, id: string, link: ExtLink, gen: number): Promise<ReturnType<After['tell']>> {
    return bounded(this.d.proofMs ?? FILES_MS, r.ctl.signal, async (signal) => {
      const got: McpAnswer[] = []
      for (let q = after.next(got, id); q; q = after.next(got, id)) {
        if (link.verdict(q.tool) !== 'read') return null
        got.push(await link.call(gen, q.tool, q.args, READ_MS, () => !signal.aborted))
      }
      return after.tell(got, id)
    })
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
  private async fileFirst(r: Req, f: FileFirst, before: Base, look: () => Promise<Base | null>, link: ExtLink, gen: number, rec: Rec): Promise<{ reply: Reply; unsure?: boolean; untouched?: boolean } | null> {
    if (f.key) return null // looked at a moment ago
    const program = this.d.program(r.s.serverId)
    let made: ReturnType<ExtProgram['made']>
    let untouched = false
    try {
      const a = await link.call(gen, f.write.tool, f.write.args, WRITE_MS)
      made = program.made(a, f.path)
      untouched = made === 'no' && program.untouched(a)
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
      return { reply: { ok: true, text: `Unity 가 파일(${f.path}) 만들기를 거절했어요. 만들어진 파일도, 장면에 놓인 것도 없어요.`, isError: true }, untouched }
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
   *  result nobody has looked at yet. program = only its projects. */
  using(project = '', program?: ExtServerId): 'request' | 'unsure' | null {
    const mine = [...this.live].some((r) => (!project || r.s.project === project) && (!program || r.s.serverId === program))
    const lock = this.locks.open(project, (p) => !program || this.owner.get(p) === program)
    return mine || lock === 'sending' ? 'request' : lock
  }

  /** The run is over, for every program it had. */
  runEnded(runId: string): void {
    this.tellPlaying((s) => s.runId === runId)
    const projects = new Set([...this.live].filter((r) => r.s.runId === runId).map((r) => r.s.project))
    for (const r of [...this.live]) if (r.s.runId === runId) r.ctl.abort()
    for (const p of this.locks.runEnded(runId)) projects.add(p)
    for (const p of projects) this.tell(p)
    for (const a of [...this.autos.values()]) {
      if (a.session.runId !== runId) continue
      a.ended = true
      this.autoOver(a.session)
    }
  }
}

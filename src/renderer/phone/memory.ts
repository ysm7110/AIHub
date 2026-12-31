// [phone] What the person is doing right now, kept in memory only (never in the browser's storage) so that a new
// 본인 확인, a lost connection or a look at another room does not lose it. Logging out empties it.
import { useSyncExternalStore } from 'react'
import { PHONE_FILES_MAX, type PhoneAnswerReq, type PhoneSendReq, type PhoneStopReq } from '../../shared/phoneApi'
import { ApiError, call, codeOf, confirmMe, getState, messageOf, onState, sessionNow } from './api'
import { clearFiles, filesLost, filesOf, onFiles, removeFiles } from './files'
import text from './text.json'

type Job =
  | { kind: 'send'; req: PhoneSendReq }
  | { kind: 'answer'; req: PhoneAnswerReq; done: string }
  | { kind: 'stop'; req: PhoneStopReq }
/** One thing the person asked for. It keeps its onceId until the result is known.
 *  going = on its way, confirming = 본인 확인 is open, fresh = needs 본인 확인, unknown = no answer came, login = signed out before it was done.
 *  maybe = one try got no answer: the PC may have done it.
 *  session = the login it was asked under. The PC knows the onceId only there, so under another one it is never sent again. */
export type Op = Job & { session: string; phase: 'going' | 'confirming' | 'fresh' | 'unknown' | 'login'; problem?: string; maybe?: boolean }
export interface Notice {
  text: string
  bad: boolean
}
/** the choices made on a question card so far */
export interface Pick {
  labels: string[]
  own: boolean
  text: string
}

const drafts = new Map<string, string>()
const picks = new Map<string, Pick[]>()
const notices = new Map<string, Notice>()
/** "<roomId> main" = sending or answering, "<roomId> stop" = stopping (must work while the other one hangs) */
const ops = new Map<string, Op>()

let version = 0
const listeners = new Set<() => void>()
const changed = (): void => {
  version++
  listeners.forEach((f) => f())
}
export const useMemory = (): number =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => version
  )

let onSettled: (signedOut: boolean) => void = () => {}
/** called after every try: the open screen reads anew */
export const setOnSettled = (f: (signedOut: boolean) => void): void => {
  onSettled = f
}

export const draftOf = (roomId: string): string => drafts.get(roomId) ?? ''
export const setDraft = (roomId: string, t: string): void => {
  drafts.set(roomId, t)
  changed()
}
export const picksOf = (card: string): Pick[] => picks.get(card) ?? []
export const setPicks = (card: string, p: Pick[]): void => {
  picks.set(card, p)
  changed()
}
export const noticeOf = (roomId: string): Notice | undefined => notices.get(roomId)
export const setNotice = (roomId: string, n?: Notice): void => {
  if (n?.text) notices.set(roomId, n)
  else if (!notices.delete(roomId)) return
  changed()
}

const slot = (roomId: string, stop: boolean): string => `${roomId} ${stop ? 'stop' : 'main'}`
const slotOf = (op: Job): string => slot(op.req.roomId, op.kind === 'stop')
export const opOf = (roomId: string, stop = false): Op | undefined => ops.get(slot(roomId, stop))

/** the line about files that is shown now: goes by itself once they are in order ('' from ./files.ts) */
const fileNotices = new Map<string, string>()
const sayFiles = (roomId: string, message: string): void => {
  if (message) {
    fileNotices.set(roomId, message)
    setNotice(roomId, { text: message, bad: true })
    return
  }
  const said = fileNotices.get(roomId)
  // "only five" holds as long as there are five
  if (said === text.files.tooMany && filesOf(roomId).length >= PHONE_FILES_MAX) return
  if (said && said === notices.get(roomId)?.text) setNotice(roomId)
}
onFiles(changed, sayFiles)

/** Given up for good: what was written goes back to the input, and the person decides after a look at the room. */
function drop(key: string, op: Op): void {
  const roomId = op.req.roomId
  ops.delete(key)
  if (op.kind === 'send' && !draftOf(roomId).trim()) drafts.set(roomId, op.req.text)
  notices.set(roomId, { text: text.op.otherLogin[op.kind], bad: true })
}

/** After every new state: things left from another login are dropped. While logged out they wait. */
onState(() => {
  const now = sessionNow()
  if (!now) return
  for (const [k, op] of [...ops]) {
    if (op.session !== now) drop(k, op)
    else if (op.phase === 'login' && op.maybe) ops.set(k, { ...op, phase: 'unknown' })
  }
  changed()
})

export function clearAll(): void {
  clearFiles()
  for (const m of [drafts, picks, notices, ops]) m.clear()
  changed()
}

const ROUTE = { send: 'POST /api/send', answer: 'POST /api/answer', stop: 'POST /api/stop' } as const
const AGAIN_MS = 1500

/** Starts one thing. Refused while the last one of this room is unresolved. */
export function start(job: Job): void {
  if (ops.has(slotOf(job))) return
  setNotice(job.req.roomId)
  void go({ ...job, session: sessionNow() })
}

async function go(job: Job & { session: string; maybe?: boolean }): Promise<void> {
  const key = slotOf(job)
  const roomId = job.req.roomId
  const op: Op = { ...job, phase: 'going', problem: undefined }
  if (sessionNow() && op.session !== sessionNow()) {
    drop(key, op)
    return changed()
  }
  ops.set(key, op)
  changed()
  // false = logged out, or in again under another login: this result belongs to nobody any more
  const mine = (): boolean => ops.get(key) === op
  const halt = (phase: Op['phase']): void => {
    ops.set(key, { ...op, phase })
  }
  let signedOut = false
  try {
    try {
      await call(ROUTE[op.kind], { body: op.req })
    } catch (e) {
      if (codeOf(e) !== 'offline') throw e
      op.maybe = true
      // the same onceId again: the PC gives the first result and does nothing twice
      await new Promise((r) => setTimeout(r, AGAIN_MS))
      if (!mine()) return
      await call(ROUTE[op.kind], { body: op.req })
    }
    if (!mine()) return
    ops.delete(key)
    if (op.kind === 'send' && draftOf(roomId).trim() === op.req.text) drafts.delete(roomId)
    if (op.kind === 'send' && op.req.files) removeFiles(roomId, op.req.files)
    setNotice(roomId, { text: op.kind === 'answer' ? op.done : text.op.done[op.kind], bad: false })
  } catch (e) {
    if (!mine()) return
    const code = codeOf(e)
    if (code === 'offline' || code === 'slow') halt('unknown')
    else if (code === 'fresh') halt('fresh')
    else if (code === 'login') {
      halt('login')
      signedOut = true
    } else if ((op.maybe || code === 'busy') && !(e instanceof ApiError && e.result)) {
      // turned away at the entrance: an earlier try may have got through, so its onceId must stay. 'busy' (too many requests)
      // counts always: browsers repeat a request by themselves when the connection breaks, and this page is not told.
      ops.set(key, { ...op, phase: 'unknown', problem: messageOf(e) })
    } else {
      ops.delete(key)
      if (op.kind === 'send' && op.req.files) {
        if (code === 'gone') filesLost(roomId, op.req.files)
        sayFiles(roomId, messageOf(e))
      } else setNotice(roomId, { text: messageOf(e), bad: true })
      // the token may have changed (the PC app was restarted): the next try must not fail for that
      void getState().catch(() => {})
    }
  }
  changed()
  onSettled(signedOut)
}

/** [다시 보내기]: the very same request */
export function again(op: Op): void {
  if (ops.get(slotOf(op)) === op) void go(op)
}

/** [본인 확인하고 이어서 하기] */
export async function confirmAndGo(op: Op): Promise<void> {
  const key = slotOf(op)
  if (ops.get(key) !== op) return
  const busy: Op = { ...op, phase: 'confirming', problem: undefined }
  ops.set(key, busy)
  changed()
  try {
    await confirmMe()
  } catch (e) {
    if (ops.get(key) !== busy) return
    ops.set(key, { ...op, problem: e instanceof ApiError ? e.message : text.failed })
    changed()
    return
  }
  if (ops.get(key) === busy) await go(op)
}

export function giveUp(op: Op): void {
  if (ops.get(slotOf(op)) !== op) return
  ops.delete(slotOf(op))
  changed()
}

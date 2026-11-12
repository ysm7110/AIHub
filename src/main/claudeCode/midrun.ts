// [cc] Talking while a run is in progress: every cc:send goes through sendMessage().
//  - idle room        -> start a run
//  - steer (Claude)   -> pushed into the running CLI (runner.steerRun; open approval cards are refused with it)
//  - queue            -> waits here (main memory) and starts by itself when the run ends well; after an error /
//                        stop it waits for [지금 보내기] (cc:queueSendNow)
//  - interrupt        -> stop the run, then start a new one with this message
import { randomUUID } from 'node:crypto'
import {
  CC_STEER_ENGINES,
  ccDefaultSendMode,
  type CcEngine,
  type CcQueueHold,
  type CcQueuedMessage,
  type CcSendMode
} from '../../shared/ipc'
import { hubEvents } from '../events'
import type { PreparedAttachments } from './attachments'
import * as rooms from './rooms'
import { runs, send } from './runCore'
import { startRun, steerRun, stopRun } from './runner'

/** waiting messages per room (more is refused) */
export const CC_QUEUE_MAX = 20

interface Item {
  id: string
  text: string
  att: PreparedAttachments | null
  createdAt: number
}

export type SendResult = {
  ok: boolean
  error?: string
  how?: 'started' | 'steered' | 'denied' | 'queued' | 'restarting'
}

const queues = new Map<string, Item[]>()
const holds = new Map<string, CcQueueHold>()
/** "중지하고 보내기": started when the stopped run has ended */
const restartWith = new Map<string, Item>()

const pub = (i: Item): CcQueuedMessage => ({
  id: i.id,
  text: i.text,
  ...(i.att?.infos.length ? { attachments: i.att.infos } : {}),
  createdAt: i.createdAt
})

export function queueSnapshot(roomId: string): { queue: CcQueuedMessage[]; queueHold: CcQueueHold | null } {
  return { queue: (queues.get(roomId) ?? []).map(pub), queueHold: holds.get(roomId) ?? null }
}

function emitQueue(roomId: string): void {
  const s = queueSnapshot(roomId)
  send({ roomId, type: 'queue', items: s.queue, hold: s.queueHold })
}

const item = (text: string, att: PreparedAttachments | null): Item => ({
  id: randomUUID(),
  text,
  att,
  createdAt: Date.now()
})

/** Start one message now; if it can't start, it goes back to the front of the queue and the queue waits. */
async function startItem(roomId: string, it: Item): Promise<SendResult> {
  const r = await startRun(roomId, it.text, it.att)
  if (r.ok) return { ok: true, how: 'started' }
  if (!rooms.getRoom(roomId)) return { ok: false, error: r.error }
  queues.set(roomId, [it, ...(queues.get(roomId) ?? []).filter((x) => x.id !== it.id)])
  holds.set(roomId, { reason: 'error', note: r.error })
  emitQueue(roomId)
  return { ok: false, error: r.error }
}

async function sendNext(roomId: string): Promise<SendResult> {
  const list = queues.get(roomId)
  const next = list?.shift()
  if (!next) return { ok: false, error: '기다리는 메시지가 없어요.' }
  if (!list!.length) queues.delete(roomId)
  holds.delete(roomId)
  emitQueue(roomId)
  return startItem(roomId, next)
}

/** cc:send (text / attachments already checked and read by the caller). */
export async function sendMessage(
  roomId: string,
  text: string,
  att: PreparedAttachments | null,
  mode: CcSendMode | undefined
): Promise<SendResult> {
  const room = rooms.getRoom(roomId)
  if (!room) return { ok: false, error: '방을 찾을 수 없어요.' }
  if (!runs.has(roomId) && !restartWith.has(roomId)) {
    const r = await startRun(roomId, text, att)
    return r.ok ? { ok: true, how: 'started' } : { ok: false, error: r.error }
  }
  let m = mode ?? ccDefaultSendMode(room.engine)
  if (m === 'steer' && !CC_STEER_ENGINES.includes(room.engine)) m = 'queue'
  if (m === 'steer' && !restartWith.has(roomId)) {
    const r = steerRun(roomId, text, att)
    if (r.ok) return { ok: true, how: r.how }
    if (!r.closed) return { ok: false, error: r.error }
    // the run takes no more input (it is finishing): send right after it instead
    m = 'queue'
  }
  if (m === 'interrupt') {
    if (restartWith.has(roomId)) return { ok: false, error: '이미 중지하고 보낼 메시지가 있어요. 끝날 때까지 기다려 주세요.' }
    restartWith.set(roomId, item(text, att))
    if (runs.has(roomId)) void stopRun(roomId)
    else void onRunEnd(roomId, false, true) // ended in the meantime
    return { ok: true, how: 'restarting' }
  }
  const list = queues.get(roomId) ?? []
  if (list.length >= CC_QUEUE_MAX) return { ok: false, error: `기다리는 메시지는 ${CC_QUEUE_MAX}개까지예요.` }
  list.push(item(text, att))
  queues.set(roomId, list)
  emitQueue(roomId)
  return { ok: true, how: 'queued' }
}

async function onRunEnd(roomId: string, ok: boolean, stopped: boolean): Promise<void> {
  if (!rooms.getRoom(roomId)) {
    forgetRoom(roomId)
    return
  }
  if (runs.has(roomId)) return // something else already started a run (schedule, compare)
  const rs = restartWith.get(roomId)
  if (rs) {
    restartWith.delete(roomId)
    holds.delete(roomId)
    await startItem(roomId, rs)
    return
  }
  const list = queues.get(roomId)
  if (!list?.length) {
    if (holds.delete(roomId)) emitQueue(roomId)
    return
  }
  if (!ok || stopped) {
    holds.set(roomId, { reason: stopped ? 'stopped' : 'error' })
    emitQueue(roomId)
    return
  }
  await sendNext(roomId)
}

hubEvents.on('cc:run-end', ({ roomId, ok, stopped }) => {
  // after endRun has finished its own events (run-end, room) for this run
  setImmediate(() => void onRunEnd(roomId, ok, stopped).catch(() => undefined))
})

export function editQueued(roomId: string, id: string, text: string): { ok: boolean; error?: string } {
  const list = queues.get(roomId)
  const it = list?.find((x) => x.id === id)
  if (!list || !it) return { ok: false, error: '이미 보냈거나 없는 메시지예요.' }
  if (!text && !it.att) {
    removeQueued(roomId, id)
    return { ok: true }
  }
  it.text = text
  emitQueue(roomId)
  return { ok: true }
}

export function removeQueued(roomId: string, id: string): void {
  const list = queues.get(roomId)
  if (!list) return
  const next = list.filter((x) => x.id !== id)
  if (next.length) queues.set(roomId, next)
  else {
    queues.delete(roomId)
    holds.delete(roomId)
  }
  emitQueue(roomId)
}

/** [지금 보내기]: room must be idle. Automatic sending resumes after it. */
export async function sendQueuedNow(roomId: string): Promise<SendResult> {
  if (runs.has(roomId) || restartWith.has(roomId)) return { ok: false, error: '아직 실행 중이에요. 끝나면 이어서 보내요.' }
  return sendNext(roomId)
}

/** Room deleted. */
export function forgetRoom(roomId: string): void {
  queues.delete(roomId)
  holds.delete(roomId)
  restartWith.delete(roomId)
}

/** Antigravity switched off: drop every waiting message of that engine's rooms (nothing starts by itself). */
export function dropEngineQueues(engine: CcEngine): void {
  for (const id of new Set([...queues.keys(), ...holds.keys(), ...restartWith.keys()])) {
    if (rooms.getRoom(id)?.engine !== engine) continue
    forgetRoom(id)
    emitQueue(id)
  }
}

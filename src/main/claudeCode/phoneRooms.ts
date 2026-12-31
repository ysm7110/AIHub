// [cc] 폰에서 방 쓰기, the rooms' side: what the entrance (../phoneLink) may see and do. Every request is judged here anew, from
// the room and its run as they are at that moment. Rules: ./phoneRoomsCore.ts · contract: src/shared/phoneApi.ts
//  - AI 회의 rooms and rooms in the trash do not exist for a phone
//  - a room that changes things without asking: look, stop, refuse. More only while the PC's switch (unasked) is on
//  - sending only starts a run in a room at rest (./midrun.ts sendFromPhone); it never waits and never joins a running one
import { randomUUID } from 'node:crypto'
import { AGY_OFF_MSG, type CcPermissionRequest, type CcRoom } from '../../shared/ipc'
import {
  PHONE_MESSAGES_MAX,
  type PhoneCard,
  type PhoneError,
  type PhoneResult,
  type PhoneRoom,
  type PhoneRoomsPort
} from '../../shared/phoneApi'
import { agyAllowed } from '../antigravity/exe'
import { codexConfigTexts } from '../codex/winSandbox'
import { roomBusy, sendFromPhone } from './midrun'
import { addPhoneFile, takePhoneFiles } from './phoneFiles'
import { FILE_SAYS } from './phoneFilesCore'
import { PHONE_SAYS, asksFirst, codexHasServers, folderName, phoneCard, phoneMessage, plainText, textProblem, type CardFacts } from './phoneRoomsCore'
import * as rooms from './rooms'
import { runs, type Pending, type Run } from './runCore'
import { answerFromPhone, grantsOf, stopRun } from './runner'

const no = (error: PhoneError['error'], message: string): PhoneResult => ({ ok: false, error, message })

/** null = none for a phone */
function roomOf(id: unknown): CcRoom | null {
  if (typeof id !== 'string' || !id || id.length > 100) return null
  const room = rooms.getRoom(id)
  return room && !room.teamId ? room : null
}

/** seen = what was already looked up for another room of the same list */
function changesUnasked(room: CcRoom, seen = new Map<string, boolean>()): boolean {
  return !asksFirst(room, () => {
    let has = seen.get(room.cwd)
    if (has === undefined) {
      const { tomls, unreadable } = codexConfigTexts(room.cwd)
      seen.set(room.cwd, (has = codexHasServers(tomls, unreadable, true)))
    }
    return has
  })
}

function publicRoom(room: CcRoom, unasked: boolean, seen?: Map<string, boolean>): PhoneRoom {
  const run = runs.get(room.id)
  const changes = changesUnasked(room, seen)
  return {
    id: room.id,
    name: room.name,
    engine: room.engine,
    folder: folderName(room.cwd),
    state: run?.stopping ? 'stopping' : run?.pending.size ? 'waiting' : run || roomBusy(room.id) ? 'working' : 'idle',
    updatedAt: room.updatedAt,
    open: !changes || unasked,
    unasked: changes
  }
}

/** a card's facts never change: looked at once, however often the phone asks */
const known = new WeakMap<CcPermissionRequest, CardFacts | null>()
function factsOf(p: Pending): CardFacts | null {
  let f = known.get(p.request)
  if (f === undefined) {
    try {
      f = p.facts?.() ?? null
    } catch {
      f = null // not certain: only refusing
    }
    known.set(p.request, f)
  }
  return f
}

/** given out only with all of a long card (GET /api/card), and needed to allow it: a page that has just the beginning, or was
 *  loaded before there were long cards, cannot */
const seals = new WeakMap<CcPermissionRequest, string>()
function sealOf(p: Pending): string {
  let s = seals.get(p.request)
  if (!s) seals.set(p.request, (s = randomUUID()))
  return s
}

/** What a phone may do with this card right now. A run started on the PC has none of the phone run's protection. The run goes on
 *  as the room was when it started (an allowed plan too), so the room is judged as it was then and as it is now. */
function cardOf(run: Run, p: Pending, room: CcRoom, unasked: boolean, all = false): PhoneCard {
  const then = run.startedAs
  return phoneCard(p.request, factsOf(p), {
    closed: !unasked && (!then || changesUnasked(room) || changesUnasked(then)),
    mine: !!run.phone || unasked,
    changed: run.grants !== grantsOf(room),
    outside: p.outside
  }, all)
}

const whyNot = (room: CcRoom, open: boolean): string =>
  !open ? PHONE_SAYS.closed : roomBusy(room.id) ? PHONE_SAYS.busy : room.engine === 'antigravity' && !agyAllowed() ? AGY_OFF_MSG : ''

/** one of the app's own reasons not to start; it may name the whole work folder */
const said = (room: CcRoom, text: string | undefined): string => (text ? text.replaceAll(room.cwd, () => folderName(room.cwd)) : PHONE_SAYS.failed)

/** not certain = the login is over */
const sure = (alive: () => boolean) => (): boolean => {
  try {
    return alive() === true
  } catch {
    return false
  }
}

export const phoneRooms: PhoneRoomsPort = {
  list(unasked) {
    const seen = new Map<string, boolean>()
    return rooms.listRooms().flatMap((r) => (r.teamId ? [] : [publicRoom(r, unasked === true, seen)]))
  },

  view(roomId, unasked) {
    const room = roomOf(roomId)
    if (!room) return null
    const shown = publicRoom(room, unasked === true)
    const run = runs.get(room.id)
    const last = rooms.recentChat(room.id, PHONE_MESSAGES_MAX + 1)
    const why = whyNot(room, shown.open)
    return {
      room: shown,
      messages: last.slice(-PHONE_MESSAGES_MAX).flatMap((m) => phoneMessage(m) ?? []),
      more: last.length > PHONE_MESSAGES_MAX,
      live: run ? plainText(run.live + run.deltaBuf).text : '',
      runId: run?.runId ?? null,
      cards: run && !run.stopping ? [...run.pending.values()].map((p) => cardOf(run, p, room, unasked === true)) : [],
      canSend: !why,
      ...(why ? { whyNot: why } : {})
    }
  },

  card(roomId, runId, requestId, unasked) {
    const room = roomOf(roomId)
    const run = room && runs.get(room.id)
    const p = run && run.runId === runId && !run.stopping ? run.pending.get(requestId) : undefined
    return room && run && p ? { ...cardOf(run, p, room, unasked === true, true), seal: sealOf(p) } : null
  },

  addFile(req, unasked, alive) {
    const room = roomOf(req?.roomId)
    if (!room) return no('blocked', PHONE_SAYS.notHere)
    if (changesUnasked(room) && unasked !== true) return no('blocked', PHONE_SAYS.closed)
    if (!sure(alive)()) return no('login', PHONE_SAYS.login)
    const problem = addPhoneFile(req)
    return problem ? no('bad', problem) : { ok: true }
  },

  async send(req, unasked, alive) {
    const room = roomOf(req?.roomId)
    if (!room) return no('blocked', PHONE_SAYS.notHere)
    if (typeof req.text !== 'string') return no('bad', PHONE_SAYS.bad)
    const files = req.files ?? []
    const problem = files.length && !req.text.trim() ? '' : textProblem(req.text)
    if (problem) return no('bad', problem)
    if (changesUnasked(room) && unasked !== true) return no('blocked', PHONE_SAYS.closed)
    // nothing is awaited from the first line up to the room being taken (./midrun.ts, ./runner.ts startRun)
    if (roomBusy(room.id)) return no('busy', PHONE_SAYS.busy)
    const took = takePhoneFiles(room.id, files)
    if (typeof took === 'string') return no(took === FILE_SAYS.gone ? 'gone' : 'bad', took)
    let sent = false
    const r = await sendFromPhone(room.id, req.text.trim(), took.att, sure(alive))
      .then((x) => ((sent = x.ok), x))
      .finally(() => took.done(sent))
    return r.ok ? { ok: true } : r.refused ? no('login', PHONE_SAYS.login) : r.busy ? no('busy', PHONE_SAYS.busy) : no('failed', said(room, r.error))
  },

  async answer(req, unasked, alive) {
    const room = roomOf(req?.roomId)
    if (!room) return no('blocked', PHONE_SAYS.notHere)
    const { runId, requestId, kind, decision, answers } = req
    if (decision !== 'allow' && decision !== 'deny') return no('bad', PHONE_SAYS.bad)
    const r = await answerFromPhone({ roomId: room.id, runId, requestId, kind, decision, answers }, () => {
      const now = roomOf(room.id)
      const run = runs.get(room.id)
      const p = run?.pending.get(requestId)
      if (!now || !run || !p) return PHONE_SAYS.gone
      const card = cardOf(run, p, now, unasked === true)
      return card.why ?? (card.long && req.seal !== sealOf(p) ? PHONE_SAYS.rest : '')
    }, sure(alive))
    return r.ok ? { ok: true } : r.why === 'login' ? no('login', PHONE_SAYS.login) : no(r.why, r.why === 'gone' ? PHONE_SAYS.gone : r.text || PHONE_SAYS.gate)
  },

  async stop(req) {
    const room = roomOf(req?.roomId)
    if (!room) return no('blocked', PHONE_SAYS.notHere)
    const run = runs.get(room.id)
    if (!run || run.runId !== req.runId) return no('gone', PHONE_SAYS.gone)
    // it is being stopped from here on; how long the program takes to end is not waited for
    void stopRun(room.id).catch(() => undefined)
    return { ok: true }
  }
}

// [cc/workroom] 작업실: what every AI of every room is doing now, for the 작업실 view, the room list marks and the
// header chip (renderer: wrStore.ts asks, Workroom.tsx / WrAlert.tsx / RoomList.tsx draw).
// Built from memory only: the running runs (./runCore.ts runs: progress log, 진행판, waiting cards), each room's last
// ended run of this app session and the room list.
// No model is called. Of the conversation only the first line of what the person sent is read (사용자가 보낸 말의
// 첫 줄만: the card's "맡긴 일", Run.asked / Run.askedMore); answers, thinking and tool output are not. That line goes
// out only in the answers of cc:workroom / cc:workroomOutside: it is never put in hubEvents, a notification, the
// mini window, the phone message or the "내 답 필요" list, and never written to disk (memory only: `lasts`, `asks`).
// Nothing can be answered through these channels: cards are answered only in the room. Pure parts: ./workroomCore.ts.
// Settings: config/workroom.default.json + %APPDATA%\ai-hub\workroom.user.json (read on every use).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/workroom.default.json'
import type { CcWorkroom, CcWrOutside } from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import * as rooms from './rooms'
import * as activity from '../activity/state'
import { getDb } from '../storage/db'
import { modelErrorHint } from './models'
import { firstLine } from '../../shared/workroomView'
import { runs, setAfterRun, type Run, type RunAsk } from './runCore'
import { watchList } from './watch'
import { toolPlain } from './watchCore'
import { buildWorkroom, mergeConfig, outsideRows, type WrAskIn, type WrConfig, type WrRoomIn, type WrRunIn } from './workroomCore'

const USER_FILE_MAX = 256 * 1024

function readUser(): unknown {
  const p = join(app.getPath('userData'), 'workroom.user.json')
  try {
    if (!existsSync(p) || statSync(p).size > USER_FILE_MAX) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))
  } catch {
    return null // broken JSON: defaults only
  }
}

const config = (): WrConfig => mergeConfig(defaults, readUser())

/** rooms whose last run ended with an error and were not visited from the panel since (memory only) */
const fails = new Map<string, { at: number; reason: string }>()
/** each room's last ended run of this app session: its finished AIs stay on the picture until the next run */
const lasts = new Map<string, { run: WrRunIn; endedAt: number; stopped?: boolean; failed?: boolean; seen?: boolean }>()
const LASTS_MAX = 200
/** panes that can show a chat at once (split panes of every engine tab) */
const LOOKING_MAX = 16

/** the same easy words as 자동 실행 보기 (watchCore toolPlain), without the call's input */
const plain = (tool: string): string => {
  const label = toolPlain(tool, {}).label
  return label === tool ? '' : label // unknown tool: its raw name is not shown
}

/** each room's last request by a person (its first line; memory only): kept on the card while a run the app
 *  started by itself (정리하기, 캐시 유지, 검토 뒤 자동 수정) goes on and after it */
const asks = new Map<string, WrAskIn>()
const ASKS_MAX = 500
const ASK_LINE_MAX = 100
/** (the picture is asked for every few seconds: a message is cut once) */
const askLines = new WeakMap<RunAsk, WrAskIn>()

/** the first line of a message that has words in it (code blocks, rules and marks passed over); a message of code
 *  only: its first line with a letter in it */
function askOf(a: RunAsk): WrAskIn {
  const hit = askLines.get(a)
  if (hit) return hit
  const line = firstLine(a.text, ASK_LINE_MAX) || (a.text.split(/\r?\n/).find((l) => /[\p{L}\p{N}]/u.test(l) && !/^\s*(`{3,}|~{3,})/.test(l)) ?? '').trim().slice(0, ASK_LINE_MAX)
  const out: WrAskIn = { line, images: a.images, files: a.files }
  askLines.set(a, out)
  return out
}

/** 맡긴 일 of a run: what the person said to start it, else (the app's own run) the room's request before it */
function askFor(run: Run): WrAskIn | undefined {
  if (!run.asked) return asks.get(run.roomId)
  const ask = askOf(run.asked)
  if (asks.get(run.roomId) !== ask) {
    asks.delete(run.roomId) // newest at the end
    asks.set(run.roomId, ask)
    for (const id of asks.keys()) {
      if (asks.size <= ASKS_MAX) break
      asks.delete(id)
    }
  }
  return ask
}

/** what the picture needs of a run (tool names and short input summaries only, as in the progress log; of what the
 *  person sent only the first line) */
function runIn(run: Run, live: boolean): WrRunIn {
  // "오래 소식 없음": the activity area's own rule (src/main/activity/stall.ts), read as it is
  const quiet = live && activity.getTarget(activity.ccKey(run.roomId, run.engine))?.stalled === true
  const ask = askFor(run)
  return {
    startedAt: run.startedAt,
    ...(ask ? { ask } : {}),
    ...(run.askedMore ? { more: askOf(run.askedMore) } : {}),
    // question / plan cards: only that one waits (their content never leaves the room's chat)
    pending: live
      ? [...run.pending.values()].map((p) => {
          const at = run.permEntries.get(p.request.requestId)?.at
          return {
            requestId: p.request.requestId,
            kind: p.kind ?? 'tool',
            tool: p.request.toolName,
            summary: p.kind === 'question' || p.kind === 'plan' ? '' : p.request.summary,
            ...(at !== undefined ? { at } : {})
          }
        })
      : [],
    log: (live ? run.log : run.log.filter((e) => e.kind === 'tool' && /ask_(codex|claude|antigravity)/.test(`${e.tool} ${e.target ?? ''}`))).map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      tool: e.tool,
      target: e.target,
      status: e.status
    })),
    todos: run.board.todos.map((x) => ({ ...x })),
    agents: [...run.board.agents.values()].map((a) => ({ ...a })),
    moreAgents: run.board.moreAgents,
    ...(quiet ? { quietSince: run.activityAt ?? run.startedAt } : {})
  }
}

/** rooms whose conversation ended with an error before this app session (read once; `fails` and `lasts` are memory
 *  only, so without this a room that failed yesterday would read "지난 일을 마치고 쉬고 있어요") */
let pastFailed: Set<string> | null = null
function pastFails(): Set<string> {
  if (pastFailed) return pastFailed
  pastFailed = new Set()
  try {
    const rows = getDb()
      .prepare(
        "SELECT m.room_id AS id FROM cc_messages m JOIN (SELECT MAX(id) AS id FROM cc_messages WHERE role != 'log' GROUP BY room_id) x ON x.id = m.id WHERE m.role = 'error'"
      )
      .all() as { id: string }[]
    for (const r of rows) pastFailed.add(r.id)
  } catch {
    /* not known: such rooms read as before */
  }
  return pastFailed
}

/** The reason of a failed run in one line the person can read: the app's own Korean hint when it knows the error,
 *  the error's first line when that is Korean, else nothing (the full error is in the room). */
function failReason(error: string): string {
  const hint = modelErrorHint(error)
  if (hint) return hint.split(/(?<=요\.)\s/)[0]
  const first = error.split(/\r?\n/)[0].slice(0, 200)
  return /[가-힣]/.test(first) ? first : ''
}

/** when each room's chat was last on the screen (told with every request, every few seconds) */
const lookedAt = new Map<string, number>()
/** the screen tells what it shows only every few seconds, and the person may leave the room right after the error
 *  card came up: a chat that was on the screen this shortly before the failure counts as seen failing */
const LOOKED_GRACE_MS = 10_000
const sawFail = (roomId: string, failedAt: number): boolean => (lookedAt.get(roomId) ?? 0) > failedAt - LOOKED_GRACE_MS

function snapshot(looking: string[]): CcWorkroom {
  const agy = agyAllowed()
  const past = pastFails()
  // rooms whose chat is on the screen: their ended run was seen (they leave the "방금 끝난" rooms)
  // only what was looked at lately matters (sawFail): old entries go, never the fresh ones
  if (lookedAt.size > 500) for (const [id, at] of lookedAt) if (Date.now() - at > 10 * 60_000) lookedAt.delete(id)
  for (const id of looking) {
    lookedAt.set(id, Date.now())
    const last = runs.has(id) ? undefined : lasts.get(id)
    if (last) last.seen = true
    // a run that failed while its chat was on the screen: the error card was in front of the person, so it is not
    // kept as an open "문제" (it used to stay until the room was picked again in the list)
    if (!runs.has(id)) fails.delete(id)
  }
  const input: WrRoomIn[] = []
  for (const r of rooms.listRooms()) {
    // AI 회의 participant rooms are driven by the meeting (hidden from the tabs); Antigravity only while it is on
    if (r.teamId || (r.engine === 'antigravity' && !agy)) continue
    const run = runs.get(r.id)
    const fail = fails.get(r.id)
    const last = lasts.get(r.id)
    input.push({
      id: r.id,
      name: r.name,
      engine: r.engine,
      updatedAt: r.updatedAt,
      ...(r.sessionId ? { hasSession: true } : {}),
      ...(r.interrupted ? { interrupted: true } : {}),
      ...(fail ? { fail } : {}),
      ...(!run && !last && past.has(r.id) ? { pastFailed: true } : {}),
      ...(run ? { run: runIn(run, true) } : last ? { last } : {})
    })
  }
  return buildWorkroom(input, { cfg: config(), now: Date.now(), plain })
}

async function outside(): Promise<CcWrOutside[]> {
  const cfg = config()
  if (!cfg.outside.enabled) return []
  try {
    return outsideRows((await watchList()).folders, cfg)
  } catch {
    return []
  }
}

export function registerWorkroomIpc(): void {
  handle('cc:workroom', (req) => {
    const raw = (req as { looking?: unknown } | undefined)?.looking
    const looking = Array.isArray(raw) ? raw.slice(0, LOOKING_MAX).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100) : []
    return snapshot(looking)
  })
  handle('cc:workroomSeen', (req) => {
    const id = (req as { roomId?: unknown } | undefined)?.roomId
    if (typeof id !== 'string' || id.length > 100) return
    fails.delete(id)
    const last = lasts.get(id)
    if (last) last.seen = true
  })
  handle('cc:workroomOutside', () => outside())

  setAfterRun((run) => {
    // a keep-alive message the app sent by itself is not the person's work
    if (run.keepAlive) return
    // (failed in front of the person: not kept as an open "문제", even when they move to another room right after)
    if (run.ok || run.stopping || sawFail(run.roomId, run.failedAt ?? Date.now())) fails.delete(run.roomId)
    else fails.set(run.roomId, { at: Date.now(), reason: failReason(run.error ?? '') })
    if (fails.size > 500) fails.clear()
    lasts.delete(run.roomId) // newest at the end
    lasts.set(run.roomId, { run: runIn(run, false), endedAt: Date.now(), ...(run.stopping ? { stopped: true } : !run.ok ? { failed: true } : {}) })
    for (const id of lasts.keys()) {
      if (lasts.size <= LASTS_MAX) break
      lasts.delete(id)
    }
  })
  hubEvents.on('cc:run-start', ({ roomId }) => {
    pastFails().delete(roomId)
    fails.delete(roomId)
  })
}

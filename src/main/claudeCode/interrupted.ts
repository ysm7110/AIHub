// [cc] 끊긴 작업 알려 주고 이어가기: runs that were still working when the app closed (quit, update, PC restart) or
// died (crash, forced end). Rows: ./runMarks.ts (cc_run_marks, 0016).
//  - app start  (initInterrupted): rows left by the last session become notices, one per room. For each, the folder
//    as it is now is saved as the run's end snapshot and a normal 'log' message (interrupted: 'quit' | 'crash') is
//    written into the chat, so "바뀐 파일 보기 · 되돌리기" work for it like for any finished run.
//  - app quit   (quitInterrupted): called first in disposeClaudeCode(), synchronous, while the database is open.
//  - Nothing is ever continued by itself. [이어서 하기] (cc:resumeInterrupted, ./index.ts) starts a normal run in
//    the same conversation; a new message from the user, or [닫기], closes the notice.
// AI 회의 participant rooms get the log + change list too, but no notice (only their meeting drives them).
import type { CcInterrupted, CcLogEntry, CcRunChanges, CcRunLog } from '../../shared/ipc'
import { getDb } from '../storage/db'
import { recoverChanges, runLogId } from './changes'
import * as rooms from './rooms'
import { emitRoom, runs, send } from './runCore'
import { dropMarks, listMarks, markDone, parseDetail, quitMarks, sweepMarks, type MarkDetail, type MarkRow } from './runMarks'

/** a new run of the room waits at most this long for the cut-off run's end snapshot */
const SETTLE_MAX_MS = 20_000
const MAX_ENTRIES = 301
const EDGE = new Set(['start', 'done', 'error', 'stop'])

const RESUME_TEXT =
  '지난번 작업이 앱이 꺼지면서 중간에 멈췄어요. 어디까지 했는지 먼저 확인하고(파일 상태, 할 일 목록), 이미 끝난 단계는 다시 하지 말고 남은 일을 이어서 진행해 주세요.'
const FRESH_TEXT = '지난번에 보낸 아래 요청이 시작하자마자 앱이 꺼져서 진행되지 못했어요. 다시 진행해 주세요.'
const ATT_NOTE = '\n\n(그때 붙였던 첨부 파일은 다시 전달되지 않았어요. 필요하면 알려 주세요.)'

interface Info {
  row: MarkRow
  reason: 'quit' | 'crash'
  detail: MarkDetail
  ready: boolean
}

/** open notices by room */
const infos = new Map<string, Info>()
/** end snapshot + log message being made, by room */
const jobs = new Map<string, Promise<void>>()

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** The progress log as it was last saved (anything odd is dropped). */
function savedEntries(row: MarkRow): CcLogEntry[] {
  let raw: unknown
  try {
    raw = row.log ? JSON.parse(row.log) : []
  } catch {
    raw = []
  }
  const out: CcLogEntry[] = []
  for (const v of Array.isArray(raw) ? raw.slice(0, MAX_ENTRIES) : []) {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const kind = str(o.kind, 20)
    if (!kind) continue
    const status = o.status === 'running' || o.status === 'ok' || o.status === 'error' ? o.status : undefined
    out.push({
      id: out.length,
      runId: row.run_id,
      at: num(o.at),
      kind: kind as CcLogEntry['kind'],
      ...(str(o.tool, 128) ? { tool: str(o.tool, 128) } : {}),
      ...(str(o.target, 300) ? { target: str(o.target, 300) } : {}),
      ...(status ? { status } : {}),
      ...(typeof o.durationMs === 'number' ? { durationMs: num(o.durationMs) } : {}),
      ...(str(o.result, 2000) ? { result: str(o.result, 2000) } : {})
    })
  }
  return out
}

/** The step the run was on: the newest one still open, else the newest one. */
function lastStep(entries: CcLogEntry[]): MarkDetail['last'] {
  const steps = entries.filter((e) => !EDGE.has(e.kind))
  const e = [...steps].reverse().find((x) => x.status === 'running') ?? steps[steps.length - 1]
  return e ? { kind: e.kind, ...(e.tool ? { tool: e.tool } : {}), ...(e.target ? { target: e.target } : {}) } : undefined
}

const pub = (i: Info): CcInterrupted => ({
  runId: i.row.run_id,
  startedAt: i.row.started_at,
  at: i.row.beat_at,
  reason: i.reason,
  ready: i.ready,
  ...(i.detail.last ? { last: i.detail.last } : {}),
  ...(i.detail.changes ? { changes: i.detail.changes } : {}),
  ...(i.detail.sessionOk ? {} : { fresh: true })
})

function emit(roomId: string): void {
  const i = infos.get(roomId)
  send({ roomId, type: 'interrupted', info: i ? pub(i) : null })
  try {
    emitRoom(roomId) // the room list shows the mark
  } catch {
    /* room deleted */
  }
}

export const interruptedOf = (roomId: string): CcInterrupted | null => {
  const i = infos.get(roomId)
  return i ? pub(i) : null
}

/** Write the cut-off run into the chat: end snapshot now, change list, 'log' message. */
async function recover(info: Info): Promise<void> {
  const { row, detail } = info
  const roomId = row.room_id
  try {
    const room = rooms.getRoom(roomId)
    if (!room) {
      infos.delete(roomId)
      return
    }
    const entries = savedEntries(row)
    detail.last = lastStep(entries)
    const fallback: CcRunChanges | undefined = detail.noSnap
      ? { state: detail.noSnap, ...(detail.noSnapError ? { error: detail.noSnapError } : {}), files: [], total: 0, add: 0, del: 0 }
      : undefined
    const changes = await recoverChanges(roomId, row.run_id, fallback)
    detail.changes = { state: changes.state, total: changes.total, add: changes.add, del: changes.del }

    // already written by an earlier start that could not finish its bookkeeping: never twice
    let messageId = runLogId(roomId, row.run_id)
    if (messageId === null) {
      const durationMs = Math.max(0, row.beat_at - row.started_at)
      for (const e of entries) {
        if (e.status !== 'running') continue
        e.status = 'error'
        e.durationMs = Math.max(0, durationMs - e.at)
      }
      if (!entries.length) entries.push({ id: 0, runId: row.run_id, at: 0, kind: 'start', status: 'ok' })
      entries.push({
        id: entries.length,
        runId: row.run_id,
        at: durationMs,
        kind: 'stop',
        status: 'error',
        durationMs,
        result: info.reason === 'quit' ? '앱을 끄면서 중간에 멈췄어요' : '앱이 갑자기 꺼지면서 중간에 멈췄어요'
      })
      const log: CcRunLog = {
        runId: row.run_id,
        startedAt: row.started_at,
        durationMs,
        outcome: 'stopped',
        interrupted: info.reason,
        ...(detail.model ? { model: detail.model } : {}),
        ...(detail.effort ? { effort: detail.effort } : {}),
        entries,
        changes
      }
      // tool lines of that turn would otherwise spin forever
      try {
        getDb()
          .prepare(
            `UPDATE cc_messages SET content = json_set(content, '$.tool.status', 'error')
              WHERE room_id = ? AND role = 'tool' AND created_at >= ? AND json_valid(content)
                AND json_extract(content, '$.tool.status') = 'running'`
          )
          .run(roomId, row.started_at - 1000)
      } catch {
        /* cosmetic */
      }
      const m = rooms.addLogMessage(roomId, log)
      messageId = m.id
      send({ roomId, type: 'message', message: m })
    }
    markDone(row.run_id, messageId, detail)
    if (infos.get(roomId) !== info) return // closed meanwhile (new message, room deleted)
    if (room.teamId) {
      clearInterrupted(roomId)
      return
    }
    info.ready = true
    emit(roomId)
  } catch {
    // the notice still works (continue / close), only without a file list
    if (infos.get(roomId) === info) {
      info.ready = true
      emit(roomId)
    }
  }
}

/** Called once at app start, before anything can start a run (schedules included). */
export function initInterrupted(): void {
  rooms.setInterruptedProbe((id) => infos.has(id))
  let rows: MarkRow[] = []
  try {
    sweepMarks()
    rows = listMarks()
  } catch {
    return // e.g. the table is missing: the feature is simply off
  }
  for (const row of rows) {
    const info: Info = {
      row,
      reason: row.reason === 'quit' ? 'quit' : 'crash',
      detail: parseDetail(row.detail),
      ready: row.message_id !== null
    }
    infos.set(row.room_id, info)
    if (info.ready) continue
    const job = recover(info).finally(() => {
      if (jobs.get(row.room_id) === job) jobs.delete(row.room_id)
    })
    jobs.set(row.room_id, job)
  }
}

/** Wait until the room's cut-off run has its end snapshot (so a new run's changes are not counted into it). */
export async function settleInterrupted(roomId: string): Promise<void> {
  const job = jobs.get(roomId)
  if (!job) return
  let timer: NodeJS.Timeout | undefined
  await Promise.race([job, new Promise<void>((resolve) => (timer = setTimeout(resolve, SETTLE_MAX_MS)))])
  clearTimeout(timer)
}

/** Close the room's notice (its log message and change list stay in the chat). */
export function clearInterrupted(roomId: string): void {
  if (!infos.delete(roomId)) return
  dropMarks(roomId)
  emit(roomId)
}

/** What [이어서 하기] sends (null = the room has no open notice). */
export function resumeText(roomId: string): string | null {
  const i = infos.get(roomId)
  if (!i) return null
  if (i.detail.sessionOk || !i.detail.prompt) return RESUME_TEXT
  return `${FRESH_TEXT}\n\n${i.detail.prompt}${i.detail.hadAtt ? ATT_NOTE : ''}`
}

/**
 * App quit: every run still working is cut off now. Its streamed tail is kept as a message (as the end of a run
 * would do) and its row becomes a notice for the next start. Synchronous; must run before the runs are killed and
 * before the database closes.
 */
export function quitInterrupted(): void {
  for (const run of runs.values()) {
    if (!run.marked) continue
    try {
      clearTimeout(run.deltaTimer)
      const tail = run.live + run.deltaBuf
      run.live = ''
      run.deltaBuf = ''
      if (tail.trim()) rooms.addMessage(run.roomId, 'assistant', tail)
    } catch {
      /* room deleted / database closed */
    }
  }
  quitMarks(runs.values())
}

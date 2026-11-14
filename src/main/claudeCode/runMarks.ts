// [cc] cc_run_marks (0016_cc_interrupted.sql): one row per run while it works, so a run that was cut off by the app
// closing can be recognized at the next start (./interrupted.ts). Storage only: no run logic, no events.
//  - beginMark   run started                 -> row 'running'
//  - beatMark    while it works (throttled)  -> beat_at + the progress log so far (beat_at alone also every 10 s)
//  - endMark     run ended by itself         -> row deleted
//  - quitMarks   app is quitting             -> rows of the still-running runs become 'interrupted' / 'quit'
//  - sweepMarks  app start                   -> rows still 'running' become 'interrupted' / 'crash'
// Every function swallows database errors: a mark that cannot be written must never break a run.
import type { CcLogEntry, CcRunChanges } from '../../shared/ipc'
import { getDb } from '../storage/db'

/** how often a running run's row is refreshed at most (after a crash the saved log is at most this old) */
export const MARK_SAVE_MS = 5_000
const PROMPT_MAX = 100_000

/** What a mark needs of a run (./runCore.ts Run has all of it). */
export interface MarkedRun {
  roomId: string
  runId: string
  engine: string
  startedAt: number
  log: CcLogEntry[]
  gotInit: boolean
  scheduled: boolean
  model?: string
  effort?: string
  changes?: CcRunChanges
  snap?: unknown
  /** a row exists for this run */
  marked?: boolean
  /** when the row was last written */
  markAt?: number
  /** the row already says the CLI confirmed the conversation */
  markInit?: boolean
  /** what was sent to the CLI; kept in the row only until the CLI confirmed the conversation */
  markPrompt?: string
  markAtt?: boolean
  /** steps were added since the row was last written (written with the next liveness tick at the latest) */
  markDirty?: boolean
}

export interface MarkDetail {
  engine?: string
  model?: string
  effort?: string
  scheduled?: boolean
  /** the CLI confirmed the session / thread: the request is part of the conversation that will be resumed */
  sessionOk?: boolean
  /** !sessionOk: the request itself, so 이어서 하기 can send it again */
  prompt?: string
  hadAtt?: boolean
  /** no start snapshot was taken: why (CcRunChanges.state) */
  noSnap?: CcRunChanges['state']
  noSnapError?: string
  /** written when the run's log message was made at the next start */
  changes?: Pick<CcRunChanges, 'state' | 'total' | 'add' | 'del'>
  /** the step it was on (kept here once the saved log is dropped) */
  last?: Pick<CcLogEntry, 'kind' | 'tool' | 'target'>
}

export interface MarkRow {
  run_id: string
  room_id: string
  state: string
  reason: string | null
  started_at: number
  beat_at: number
  detail: string | null
  log: string | null
  message_id: number | null
}

/** after quitMarks: the database is about to close, nothing is written anymore */
let closed = false

/** While any run is marked, beat_at of every 'running' row moves on even when the runs are quiet (a long command,
 *  a long wait for the model): after a crash it then tells about when the app died, not when the last step was. */
const ALIVE_MS = 10_000
const live = new Set<MarkedRun>()
let alive: NodeJS.Timeout | undefined
function keepAlive(): void {
  if (closed || !live.size) {
    clearInterval(alive)
    alive = undefined
    return
  }
  if (alive) return
  alive = setInterval(() => {
    if (closed || !live.size) return keepAlive()
    const now = Date.now()
    try {
      getDb().prepare("UPDATE cc_run_marks SET beat_at = ? WHERE state = 'running'").run(now)
    } catch {
      /* next tick */
    }
    // steps that came right after a save and were followed by silence (e.g. an approval card left open)
    for (const run of live) if (run.markDirty) save(run, now)
  }, ALIVE_MS)
  alive.unref?.()
}

function save(run: MarkedRun, now: number): void {
  run.markAt = now
  run.markDirty = false
  if (run.gotInit) run.markInit = true
  try {
    getDb()
      .prepare("UPDATE cc_run_marks SET beat_at = ?, detail = ?, log = ? WHERE run_id = ? AND state = 'running'")
      .run(now, detailOf(run), JSON.stringify(run.log), run.runId)
  } catch {
    run.markDirty = true // next beat / tick
  }
}

function detailOf(run: MarkedRun): string {
  const d: MarkDetail = {
    engine: run.engine,
    ...(run.model ? { model: run.model } : {}),
    ...(run.effort ? { effort: run.effort } : {}),
    ...(run.scheduled ? { scheduled: true } : {}),
    sessionOk: run.gotInit,
    ...(!run.gotInit && run.markPrompt ? { prompt: run.markPrompt } : {}),
    ...(!run.gotInit && run.markAtt ? { hadAtt: true } : {}),
    ...(!run.snap && run.changes && run.changes.state !== 'ok'
      ? { noSnap: run.changes.state, ...(run.changes.error ? { noSnapError: run.changes.error.slice(0, 300) } : {}) }
      : {})
  }
  return JSON.stringify(d)
}

export function beginMark(run: MarkedRun, prompt: string, hadAtt: boolean): void {
  if (closed) return
  try {
    run.markPrompt = prompt && prompt.length <= PROMPT_MAX ? prompt : undefined
    run.markAtt = hadAtt
    const now = Date.now()
    getDb()
      .prepare(
        `INSERT OR REPLACE INTO cc_run_marks (run_id, room_id, state, reason, started_at, beat_at, detail, log, message_id)
         VALUES (?, ?, 'running', NULL, ?, ?, ?, ?, NULL)`
      )
      .run(run.runId, run.roomId, run.startedAt, now, detailOf(run), JSON.stringify(run.log))
    run.marked = true
    run.markAt = now
    run.markInit = run.gotInit
    run.markDirty = false
    live.add(run)
    keepAlive()
  } catch {
    run.marked = false
  }
}

/** Refresh the row: at most every MARK_SAVE_MS, and at once when the CLI has just confirmed the conversation. */
export function beatMark(run: MarkedRun, now: number): void {
  if (closed || !run.marked) return
  const init = run.gotInit && !run.markInit
  if (!init && now - (run.markAt ?? 0) < MARK_SAVE_MS) {
    run.markDirty = true
    return
  }
  save(run, now)
}

export function endMark(run: MarkedRun): void {
  if (closed || !run.marked) return
  run.marked = false
  live.delete(run)
  keepAlive()
  try {
    getDb().prepare("DELETE FROM cc_run_marks WHERE run_id = ? AND state = 'running'").run(run.runId)
  } catch {
    /* swept at the next start (it would then show as cut off) */
  }
}

/** App quit, before the database closes: what is still running was cut off. Synchronous. */
export function quitMarks(running: Iterable<MarkedRun>): void {
  if (closed) return
  const now = Date.now()
  try {
    const upd = getDb().prepare(
      "UPDATE cc_run_marks SET state = 'interrupted', reason = 'quit', beat_at = ?, detail = ?, log = ? WHERE run_id = ? AND state = 'running'"
    )
    for (const run of running) {
      if (!run.marked) continue
      try {
        upd.run(now, detailOf(run), JSON.stringify(run.log), run.runId)
      } catch {
        /* stays 'running': found as a crash at the next start */
      }
    }
  } catch {
    /* database already closed */
  }
  closed = true
  live.clear()
  keepAlive()
}

/** App start (no run exists yet): rows left 'running' died with the app. Keeps one notice per room (the newest). */
export function sweepMarks(): void {
  const db = getDb()
  db.prepare("UPDATE cc_run_marks SET state = 'interrupted', reason = 'crash' WHERE state = 'running'").run()
  const rows = db
    .prepare("SELECT run_id, room_id FROM cc_run_marks WHERE state = 'interrupted' ORDER BY started_at DESC, rowid DESC")
    .all() as { run_id: string; room_id: string }[]
  const seen = new Set<string>()
  const del = db.prepare('DELETE FROM cc_run_marks WHERE run_id = ?')
  for (const r of rows) {
    if (seen.has(r.room_id)) del.run(r.run_id)
    else seen.add(r.room_id)
  }
}

export function listMarks(): MarkRow[] {
  return getDb().prepare("SELECT * FROM cc_run_marks WHERE state = 'interrupted' ORDER BY started_at").all() as MarkRow[]
}

export function parseDetail(raw: string | null): MarkDetail {
  try {
    const d = raw ? (JSON.parse(raw) as MarkDetail) : {}
    return d && typeof d === 'object' ? d : {}
  } catch {
    return {}
  }
}

/** The run's log message was written: remember it (and the size of its change list) with the notice. */
export function markDone(runId: string, messageId: number, detail: MarkDetail): void {
  if (closed) return
  try {
    getDb().prepare('UPDATE cc_run_marks SET message_id = ?, detail = ?, log = NULL WHERE run_id = ?').run(messageId, JSON.stringify(detail), runId)
  } catch {
    /* the notice works without it until the next start */
  }
}

/** The room's notice is closed. */
export function dropMarks(roomId: string): void {
  if (closed) return
  try {
    getDb().prepare("DELETE FROM cc_run_marks WHERE room_id = ? AND state = 'interrupted'").run(roomId)
  } catch {
    /* ignore */
  }
}

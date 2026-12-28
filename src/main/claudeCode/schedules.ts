// [cc] 기능 C: scheduled runs (cc_schedules, 0011). The scheduler lives in main and only works while the app runs.
// - A schedule missed while the app was off runs ONCE when the app starts ("놓친 실행을 따라잡음"), never several times.
// - Skipped (and recorded): the room already running, the engine's plan limit >= 95%, the daily cap of every schedule
//   together (settings claudeCode.scheduleDailyMax, default 24) reached.
// - The run is a normal turn of the room (user message marked ⏰). Approval cards can't be answered: runner.ts denies
//   them automatically for scheduled runs (Codex / Antigravity never ask: sandbox / soft-deny), runCore notes it.
// - Activity notifications come for free: startRun / endRun emit cc:run-start / cc:run-end.
import { randomUUID } from 'node:crypto'
import {
  CC_SCHEDULE_DAILY_DEFAULT,
  CC_SCHEDULE_PROMPT_MAX,
  CC_SCHEDULES_PER_ROOM_MAX,
  type CcEngine,
  type CcSchedule,
  type CcScheduleRule,
  type CcScheduleRun,
  type CcScheduleStatus,
  type LimitWindow
} from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { getDb } from '../storage/db'
import { settings } from '../storage/settings'
import { deferEnabled, getLimits } from '../usage/limits'
import { listCommands } from './commands'
import * as rooms from './rooms'
import { runs, send } from './runCore'
import { startRun } from './runner'

const TICK_MS = 30_000
/** a due time this far in the past (PC asleep, app just started) counts as missed */
const LATE_MS = 10 * 60_000
const LIMIT_SKIP_PCT = 95
const HOUR = 3_600_000
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const STATUSES: CcScheduleStatus[] = [
  'running',
  'ok',
  'error',
  'stopped',
  'skipped-busy',
  'skipped-limit',
  'skipped-cap',
  'failed-start'
]

interface Row {
  id: string
  room_id: string
  prompt: string
  rule: string
  enabled: number
  next_run_at: number | null
  last_run_at: number | null
  last_status: string | null
  last_note: string
  created_at: number
}

// ---------- rules ----------

/** IPC rule -> validated rule (throws a Korean message). */
export function checkRule(v: unknown): CcScheduleRule {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const time = (): string => {
    if (typeof o.time !== 'string' || !TIME_RE.test(o.time)) throw new Error('시각은 HH:MM (예: 09:00) 으로 적어 주세요.')
    return o.time
  }
  switch (o.type) {
    case 'once': {
      const at = Number(o.at)
      if (!Number.isFinite(at) || at < 946_684_800_000 || at > Date.now() + 366 * 24 * HOUR)
        throw new Error('실행할 날짜와 시각을 골라 주세요. (1년 안)')
      return { type: 'once', at: Math.floor(at) }
    }
    case 'daily':
      return { type: 'daily', time: time() }
    case 'weekdays':
      return { type: 'weekdays', time: time() }
    case 'weekly': {
      const days = Array.isArray(o.days) ? [...new Set(o.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : []
      if (!days.length || days.length !== (o.days as unknown[]).length) throw new Error('요일을 하나 이상 골라 주세요.')
      return { type: 'weekly', days: days.sort(), time: time() }
    }
    case 'interval': {
      const hours = Number(o.hours)
      if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 7) throw new Error('반복 간격은 1~168시간으로 적어 주세요.')
      return { type: 'interval', hours }
    }
    default:
      throw new Error('알 수 없는 반복 방식')
  }
}

const parseRule = (s: string): CcScheduleRule | null => {
  try {
    return checkRule(JSON.parse(s))
  } catch {
    // a one-shot in the past is still a valid stored rule
    try {
      const o = JSON.parse(s) as { type?: string; at?: number }
      return o.type === 'once' && typeof o.at === 'number' ? { type: 'once', at: o.at } : null
    } catch {
      return null
    }
  }
}

/** First run time strictly after `after` (local time). once: its time if still ahead, else null. */
export function nextRun(rule: CcScheduleRule, after: number): number | null {
  if (rule.type === 'once') return rule.at > after ? rule.at : null
  if (rule.type === 'interval') return after + rule.hours * HOUR
  const [h, m] = rule.time.split(':').map(Number)
  const base = new Date(after)
  for (let i = 0; i <= 8; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, h, m, 0, 0)
    const t = d.getTime()
    if (t <= after) continue
    const wd = d.getDay()
    if (rule.type === 'weekdays' && (wd === 0 || wd === 6)) continue
    if (rule.type === 'weekly' && !rule.days.includes(wd)) continue
    return t
  }
  return null
}

// ---------- storage ----------

const toSchedule = (r: Row): CcSchedule | null => {
  const rule = parseRule(r.rule)
  if (!rule) return null
  return {
    id: r.id,
    roomId: r.room_id,
    prompt: r.prompt,
    rule,
    enabled: !!r.enabled,
    nextRunAt: r.next_run_at,
    lastRunAt: r.last_run_at,
    lastStatus: STATUSES.includes(r.last_status as CcScheduleStatus) ? (r.last_status as CcScheduleStatus) : null,
    lastNote: r.last_note ?? '',
    createdAt: r.created_at
  }
}

/** schedules (and their history) of rooms in the trash are never listed, changed or run */
const LIVE_ROOM = 'room_id IN (SELECT id FROM cc_rooms WHERE deleted_at IS NULL)'

export function listSchedules(roomId?: string): CcSchedule[] {
  const rows = (
    roomId
      ? getDb().prepare(`SELECT * FROM cc_schedules WHERE room_id = ? AND ${LIVE_ROOM} ORDER BY created_at`).all(roomId)
      : getDb().prepare(`SELECT * FROM cc_schedules WHERE ${LIVE_ROOM} ORDER BY created_at`).all()
  ) as Row[]
  return rows.map(toSchedule).filter((s): s is CcSchedule => !!s)
}

export function getSchedule(id: string): CcSchedule | null {
  const r = getDb().prepare(`SELECT * FROM cc_schedules WHERE id = ? AND ${LIVE_ROOM}`).get(id) as Row | undefined
  return r ? toSchedule(r) : null
}

export function checkPrompt(v: unknown): string {
  const p = typeof v === 'string' ? v.trim() : ''
  if (!p) throw new Error('예약할 메시지를 입력해 주세요.')
  if (p.length > CC_SCHEDULE_PROMPT_MAX) throw new Error('메시지가 너무 길어요.')
  return p
}

export function emitSchedules(): void {
  send({ roomId: '', type: 'schedules', schedules: listSchedules() })
}

export function saveSchedule(input: {
  id?: string
  roomId: string
  prompt: string
  rule: CcScheduleRule
  enabled: boolean
}): CcSchedule {
  const db = getDb()
  const now = Date.now()
  const next = input.enabled ? nextRun(input.rule, now) : null
  if (input.enabled && next === null) throw new Error('이미 지난 시각이에요. 앞으로의 시각을 골라 주세요.')
  if (input.id) {
    db.prepare('UPDATE cc_schedules SET prompt = ?, rule = ?, enabled = ?, next_run_at = ? WHERE id = ?').run(
      input.prompt,
      JSON.stringify(input.rule),
      input.enabled ? 1 : 0,
      next,
      input.id
    )
  } else {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM cc_schedules WHERE room_id = ?').get(input.roomId) as { n: number }).n
    if (n >= CC_SCHEDULES_PER_ROOM_MAX) throw new Error(`한 방에 예약은 ${CC_SCHEDULES_PER_ROOM_MAX}개까지 만들 수 있어요.`)
    input.id = randomUUID()
    db.prepare(
      `INSERT INTO cc_schedules (id, room_id, prompt, rule, enabled, next_run_at, last_run_at, last_status, last_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '', ?)`
    ).run(input.id, input.roomId, input.prompt, JSON.stringify(input.rule), input.enabled ? 1 : 0, next, now)
  }
  emitSchedules()
  return getSchedule(input.id)!
}

export function deleteSchedule(id: string): void {
  getDb().prepare('DELETE FROM cc_schedules WHERE id = ?').run(id)
  emitSchedules()
}

/** Room moved to the trash (rooms.trashRoom switched its schedules off in the same step, whatever happens here): a scheduled run going on is stopped with it, so
 *  its history line is closed here and its end changes nothing any more. */
export function forgetRoomRuns(roomId: string): void {
  const p = pendingRun.get(roomId)
  if (!p) return
  const note = '방을 휴지통으로 옮겨 중지했어요.'
  const db = getDb()
  db.transaction(() => {
    db.prepare("UPDATE cc_schedule_runs SET status = 'stopped', note = ? WHERE id = ?").run(note, p.historyId)
    db.prepare("UPDATE cc_schedules SET last_status = 'stopped', last_note = ? WHERE id = ?").run(note, p.scheduleId)
  })()
  pendingRun.delete(roomId) // only now: when it could not be written, the end of the run tries again
}

export function scheduleRuns(scheduleId?: string): CcScheduleRun[] {
  const rows = (
    scheduleId
      ? getDb().prepare(`SELECT * FROM cc_schedule_runs WHERE schedule_id = ? AND ${LIVE_ROOM} ORDER BY id DESC LIMIT 100`).all(scheduleId)
      : getDb().prepare(`SELECT * FROM cc_schedule_runs WHERE ${LIVE_ROOM} ORDER BY id DESC LIMIT 100`).all()
  ) as { id: number; schedule_id: string; room_id: string; at: number; status: string; note: string; caught_up: number }[]
  return rows.map((r) => ({
    id: r.id,
    scheduleId: r.schedule_id,
    roomId: r.room_id,
    at: r.at,
    status: STATUSES.includes(r.status as CcScheduleStatus) ? (r.status as CcScheduleStatus) : 'error',
    note: r.note,
    caughtUp: !!r.caught_up
  }))
}

// ---------- daily cap ----------

export function dailyMax(): number {
  const v = Number(settings().get('claudeCode')?.scheduleDailyMax)
  return Number.isInteger(v) && v >= 1 && v <= 200 ? v : CC_SCHEDULE_DAILY_DEFAULT
}

export function setDailyMax(n: unknown): number {
  const v = Number(n)
  if (!Number.isInteger(v) || v < 1 || v > 200) throw new Error('하루 최대 횟수는 1~200 사이로 적어 주세요.')
  settings().set('claudeCode', { ...settings().get('claudeCode'), scheduleDailyMax: v })
  return v
}

const localMidnight = (): number => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** scheduled runs actually started today (skips don't count) */
export function usedToday(): number {
  return (
    getDb()
      .prepare(`SELECT COUNT(*) AS n FROM cc_schedule_runs WHERE at >= ? AND status NOT LIKE 'skipped-%' AND status != 'failed-start'`)
      .get(localMidnight()) as { n: number }
  ).n
}

// ---------- running ----------

/** runId -> schedule run row being filled when the run ends */
const pendingRun = new Map<string, { scheduleId: string; roomId: string; historyId: number }>()

function record(s: CcSchedule, status: CcScheduleStatus, note: string, caughtUp: boolean): number {
  const db = getDb()
  const now = Date.now()
  const info = db
    .prepare('INSERT INTO cc_schedule_runs (schedule_id, room_id, at, status, note, caught_up) VALUES (?, ?, ?, ?, ?, ?)')
    .run(s.id, s.roomId, now, status, note, caughtUp ? 1 : 0)
  db.prepare('UPDATE cc_schedules SET last_run_at = ?, last_status = ?, last_note = ? WHERE id = ?').run(
    now,
    status,
    (caughtUp ? '놓친 실행을 따라잡음. ' : '') + note,
    s.id
  )
  return Number(info.lastInsertRowid)
}

/** `/name rest` -> the command template with {{input}} = rest (same rule as the input box). */
export function expandSlash(engine: CcEngine, prompt: string): string {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(prompt)
  if (!m) return prompt
  const cmd = listCommands(engine).find((c) => c.name.toLowerCase() === m[1].toLowerCase())
  if (!cmd) return prompt
  const rest = (m[2] ?? '').trim()
  const re = /\{\{\s*input\s*\}\}/g
  return re.test(cmd.template) ? cmd.template.replace(re, () => rest) : rest ? `${cmd.template}\n\n${rest}` : cmd.template
}

/** windows whose period is still running (an expired window's % is stale: it was reset already) */
function liveWindows(engine: CcEngine): LimitWindow[] {
  if (engine === 'antigravity') return []
  const now = Date.now()
  return (getLimits()[engine]?.windows ?? []).filter((w) => w.resetsAt === null || w.resetsAt > now)
}

function limitPct(engine: CcEngine): number | null {
  const wins = liveWindows(engine)
  return wins.length ? Math.max(...wins.map((w) => w.usedPct)) : null
}

/** 한도 도우미: 0 = nothing to wait for, else the time the full windows reset (+ 2 min margin) */
const DEFER_MARGIN_MS = 2 * 60_000
function deferTarget(engine: CcEngine): number | null {
  const full = liveWindows(engine).filter((w) => w.usedPct >= LIMIT_SKIP_PCT && w.resetsAt !== null)
  if (!full.length) return null
  return Math.max(...full.map((w) => w.resetsAt as number)) + DEFER_MARGIN_MS
}

/** schedule id -> reset time it was already deferred to (once per period: the next due time runs / skips normally) */
const deferredTo = new Map<string, number>()

/** Run one due schedule (or record why not), then plan the next time. */
async function fire(s: CcSchedule, caughtUp: boolean): Promise<void> {
  const db = getDb()
  const now = Date.now()
  // it waited for the ones before it: switched off, changed or its room put in the trash meanwhile = not run (and above all
  // not switched on again below)
  const cur = getSchedule(s.id)
  if (!cur?.enabled || cur.nextRunAt !== s.nextRunAt) return
  // plan the next time first: whatever happens below, this due time is consumed exactly once
  const next = s.rule.type === 'once' ? null : nextRun(s.rule, now)
  db.prepare('UPDATE cc_schedules SET next_run_at = ?, enabled = ? WHERE id = ?').run(
    next,
    s.rule.type === 'once' ? 0 : 1,
    s.id
  )
  const room = rooms.getRoom(s.roomId)
  if (!room) return
  try {
    if (runs.has(room.id)) {
      record(s, 'skipped-busy', '방이 이미 실행 중이라 건너뛰었어요.', caughtUp)
      return
    }
    const pct = limitPct(room.engine)
    if (pct !== null && pct >= LIMIT_SKIP_PCT && deferEnabled(s.id)) {
      const target = deferTarget(room.engine)
      if (target !== null && deferredTo.get(s.id) !== target && target - now < 8 * 24 * HOUR) {
        deferredTo.set(s.id, target)
        // re-arm for just after the reset (a one-time schedule is switched back on until then)
        db.prepare('UPDATE cc_schedules SET next_run_at = ?, enabled = 1 WHERE id = ?').run(target, s.id)
        const t = new Date(target).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
        const day = new Date(target).toDateString() === new Date().toDateString() ? '' : `${new Date(target).getMonth() + 1}월 ${new Date(target).getDate()}일 `
        record(s, 'skipped-limit', `한도 때문에 미룸 → ${day}${t} (한도 ${Math.round(pct)}%)`, caughtUp)
        return
      }
    }
    if (pct !== null && pct >= LIMIT_SKIP_PCT) {
      record(s, 'skipped-limit', `사용량 한도가 ${Math.round(pct)}%라 건너뛰었어요.`, caughtUp)
      return
    }
    const max = dailyMax()
    if (usedToday() >= max) {
      record(s, 'skipped-cap', `오늘 예약 실행 상한(${max}회)에 닿아 건너뛰었어요.`, caughtUp)
      return
    }
    const prompt = expandSlash(room.engine, s.prompt)
    const r = await startRun(room.id, s.prompt, null, { scheduled: true, prompt })
    if (!r.ok || !r.runId) {
      record(s, 'failed-start', r.error ?? '시작하지 못했어요.', caughtUp)
      return
    }
    const historyId = record(s, 'running', caughtUp ? '놓친 실행을 따라잡는 중' : '실행 중', caughtUp)
    pendingRun.set(room.id, { scheduleId: s.id, roomId: room.id, historyId })
  } finally {
    emitSchedules()
  }
}

let ticking = false
/** schedules already logged as skipped because Antigravity is off (one log line each per app run) */
const agyOffLogged = new Set<string>()
async function tick(startup: boolean): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const now = Date.now()
    const due = (
      getDb()
        .prepare(`SELECT * FROM cc_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND ${LIVE_ROOM} ORDER BY next_run_at`)
        .all(now) as Row[]
    )
      .map(toSchedule)
      .filter((s): s is CcSchedule => !!s)
    for (const s of due) {
      // Antigravity off: its schedules stay untouched (not consumed, not recorded) and never start agy
      if (!agyAllowed() && rooms.getRoom(s.roomId)?.engine === 'antigravity') {
        if (!agyOffLogged.has(s.id)) {
          agyOffLogged.add(s.id)
          console.log(`[cc] schedule ${s.id} skipped: Antigravity is off (settings > 서비스)`)
        }
        continue
      }
      const missed = startup || (s.nextRunAt ?? now) < now - LATE_MS
      await fire(s, missed)
    }
  } catch (e) {
    console.error('[cc] scheduler tick failed', e)
  } finally {
    ticking = false
  }
}

let timer: NodeJS.Timeout | null = null
let offEnd: (() => void) | null = null

export function initScheduler(): void {
  if (timer) return
  offEnd = hubEvents.on('cc:run-end', ({ roomId, ok, stopped }) => {
    const p = pendingRun.get(roomId)
    if (!p) return
    pendingRun.delete(roomId)
    const status: CcScheduleStatus = stopped ? 'stopped' : ok ? 'ok' : 'error'
    const note = stopped ? '중지됐어요.' : ok ? '완료했어요.' : '오류로 끝났어요. 방의 대화를 확인해 주세요.'
    try {
      const db = getDb()
      const prev = db.prepare('SELECT caught_up FROM cc_schedule_runs WHERE id = ?').get(p.historyId) as
        | { caught_up: number }
        | undefined
      const caught = !!prev?.caught_up
      db.prepare('UPDATE cc_schedule_runs SET status = ?, note = ? WHERE id = ?').run(status, note, p.historyId)
      db.prepare('UPDATE cc_schedules SET last_status = ?, last_note = ? WHERE id = ?').run(
        status,
        (caught ? '놓친 실행을 따라잡음. ' : '') + note,
        p.scheduleId
      )
      emitSchedules()
    } catch {
      /* schedule deleted meanwhile */
    }
  })
  // runs that never reported back (app quit mid-run) are closed
  getDb().prepare(`UPDATE cc_schedule_runs SET status = 'stopped', note = '앱이 꺼져 끝까지 실행하지 못했어요.' WHERE status = 'running'`).run()
  getDb().prepare(`UPDATE cc_schedules SET last_status = 'stopped' WHERE last_status = 'running'`).run()
  // missed while the app was off: run once now (a few seconds after start, so the window is up)
  setTimeout(() => void tick(true), 5_000).unref?.()
  timer = setInterval(() => void tick(false), TICK_MS)
  timer.unref?.()
}

export function disposeScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
  offEnd?.()
  offEnd = null
}

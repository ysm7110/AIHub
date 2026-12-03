// [cc] AI 회의 storage (0012_cc_team.sql): meeting rooms, participants (hidden engine rooms), transcript, usage.
// All IPC input of the team channels is validated here (checkTeamInput etc.).
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import {
  CC_ENGINES,
  CC_TEAM_MODES,
  TEAM_MEMBERS_MIN,
  TEAM_NAME_MAX,
  TEAM_ROUNDS_DEFAULT,
  TEAM_ROUNDS_MAX,
  type CcEngine,
  type CcRunLog,
  type CcSearchHit,
  type CcTeam,
  type CcTeamInput,
  type CcTeamMember,
  type CcTeamMemberInput,
  type CcTeamMessage,
  type CcTeamMode,
  type CcTeamSpeaker,
  type CcTeamUsage,
  type CcUsageTotals
} from '../../shared/ipc'
import { getDb } from '../storage/db'
import * as rooms from './rooms'

interface TeamRow {
  id: string
  name: string
  cwd: string
  mode: string
  max_rounds: number
  pause_each_round: number
  writer: string | null
  section_id: string | null
  created_at: number
  updated_at: number
}

interface MemberRow {
  team_id: string
  engine: string
  room_id: string
  sort: number
  seen_id: number
}

interface MessageRow {
  id: number
  team_id: string
  speaker: string
  content: string
  created_at: number
}

const MAX_MESSAGES = 500
const SPEAKERS: CcTeamSpeaker[] = ['user', 'system', ...CC_ENGINES]
export const ENGINE_LABEL: Record<CcEngine, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

/** injected by the orchestrator (team.ts) so this file stays storage-only */
let isRunning: (teamId: string) => boolean = () => false
export function setTeamRunningProbe(fn: (teamId: string) => boolean): void {
  isRunning = fn
}

// ---------- validation ----------

export function checkTeamId(v: unknown): string {
  return rooms.checkId(v)
}

/** throws a Korean message. Installation of the engines is checked by the caller (async). */
export function checkTeamInput(v: unknown): CcTeamInput {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  // eslint-disable-next-line no-control-regex
  const name = typeof o.name === 'string' ? o.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, TEAM_NAME_MAX) : ''
  if (!name) throw new Error('회의방 이름을 입력해 주세요.')
  const cwdRaw = typeof o.cwd === 'string' ? o.cwd.trim() : ''
  if (!cwdRaw || cwdRaw.length > 1024 || !isAbsolute(cwdRaw)) throw new Error('작업 폴더를 골라 주세요.')
  const cwd = normalize(cwdRaw)
  let isDir = false
  try {
    isDir = statSync(cwd).isDirectory()
  } catch {
    /* missing */
  }
  if (!isDir) throw new Error('작업 폴더가 없어요. 다시 골라 주세요.')
  if (!CC_TEAM_MODES.includes(o.mode as CcTeamMode)) throw new Error('알 수 없는 진행 방식')
  const mode = o.mode as CcTeamMode
  const maxRounds = Number(o.maxRounds)
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > TEAM_ROUNDS_MAX)
    throw new Error(`최대 라운드는 1~${TEAM_ROUNDS_MAX} 사이로 정해 주세요.`)
  if (typeof o.pauseEachRound !== 'boolean') throw new Error('잘못된 값')
  if (!Array.isArray(o.members) || o.members.length < TEAM_MEMBERS_MIN || o.members.length > CC_ENGINES.length)
    throw new Error(`참가자를 ${TEAM_MEMBERS_MIN}~${CC_ENGINES.length}명 골라 주세요.`)
  const seen = new Set<CcEngine>()
  const members: CcTeamMemberInput[] = []
  for (const m of o.members) {
    const x = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
    if (x.engine === undefined || x.engine === null) throw new Error('알 수 없는 엔진')
    const engine = rooms.checkEngine(x.engine)
    if (seen.has(engine)) throw new Error('같은 AI를 두 번 넣을 수 없어요.')
    seen.add(engine)
    const model = rooms.checkModel(x.model ?? 'default', engine)
    const mm = rooms.checkModelEffort(x, engine, model)
    members.push({ engine, model: mm.model, modelSlug: mm.modelSlug, effort: mm.effort })
  }
  let writer: CcEngine | null = null
  if (o.writer !== null && o.writer !== undefined && o.writer !== '') {
    writer = rooms.checkEngine(o.writer)
    if (!seen.has(writer)) throw new Error('작성자는 참가자 중에서 골라 주세요.')
  }
  return { name, cwd, mode, maxRounds, pauseEachRound: o.pauseEachRound, writer, members }
}

// ---------- teams ----------

const toMember = (m: MemberRow): CcTeamMember | null => {
  const room = rooms.getRoom(m.room_id)
  if (!room) return null
  return { engine: room.engine, roomId: room.id, model: room.model, modelSlug: room.modelSlug, effort: room.effort, lastModel: room.lastModel }
}

function membersOf(teamId: string): CcTeamMember[] {
  const rows = getDb().prepare('SELECT * FROM cc_team_members WHERE team_id = ? ORDER BY sort').all(teamId) as MemberRow[]
  return rows.map(toMember).filter((m): m is CcTeamMember => !!m)
}

const toTeam = (r: TeamRow): CcTeam => {
  const members = membersOf(r.id)
  const writer = CC_ENGINES.includes(r.writer as CcEngine) ? (r.writer as CcEngine) : null
  return {
    id: r.id,
    name: r.name,
    cwd: r.cwd,
    sectionId: r.section_id,
    mode: CC_TEAM_MODES.includes(r.mode as CcTeamMode) ? (r.mode as CcTeamMode) : 'discuss',
    maxRounds: Math.min(TEAM_ROUNDS_MAX, Math.max(1, r.max_rounds || TEAM_ROUNDS_DEFAULT)),
    pauseEachRound: !!r.pause_each_round,
    writer: writer && members.some((m) => m.engine === writer) ? writer : null,
    members,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    running: isRunning(r.id)
  }
}

export function listTeams(): CcTeam[] {
  const rows = getDb().prepare('SELECT * FROM cc_teams ORDER BY updated_at DESC').all() as TeamRow[]
  return rows.map(toTeam)
}

export function getTeam(id: string): CcTeam | null {
  const r = getDb().prepare('SELECT * FROM cc_teams WHERE id = ?').get(id) as TeamRow | undefined
  return r ? toTeam(r) : null
}

export const teamExists = (id: string): boolean =>
  !!getDb().prepare('SELECT 1 FROM cc_teams WHERE id = ?').get(id)

/** meeting of a participant room (null = ordinary room) */
export function teamOfRoom(roomId: string): CcTeam | null {
  const t = rooms.getRoom(roomId)?.teamId
  return t ? getTeam(t) : null
}

const memberRoomName = (team: string, engine: CcEngine): string => `${team} · ${ENGINE_LABEL[engine]}`.slice(0, 60)

function addMember(teamId: string, teamName: string, cwd: string, m: CcTeamMemberInput, sort: number): void {
  const room = rooms.createRoom(
    {
      name: memberRoomName(teamName, m.engine),
      cwd,
      engine: m.engine,
      model: m.model,
      modelSlug: m.modelSlug ?? '',
      effort: m.effort ?? 'default',
      // every turn passes its own permission (writer / read); the stored one is the safe default
      permission: 'read',
      sectionId: null
    },
    teamId
  )
  getDb()
    .prepare('INSERT INTO cc_team_members (team_id, engine, room_id, sort, seen_id) VALUES (?, ?, ?, ?, 0)')
    .run(teamId, m.engine, room.id, sort)
}

export function createTeam(input: CcTeamInput, sectionId: string | null): CcTeam {
  const id = randomUUID()
  const now = Date.now()
  const db = getDb()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO cc_teams (id, name, cwd, mode, max_rounds, pause_each_round, writer, section_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, input.name, input.cwd, input.mode, input.maxRounds, input.pauseEachRound ? 1 : 0, input.writer, sectionId, now, now)
    input.members.forEach((m, i) => addMember(id, input.name, input.cwd, m, i))
  })()
  return getTeam(id)!
}

/**
 * Apply new settings. Returns the participant rooms that were removed (the caller stops / forgets them first).
 * Folder change: every participant starts a new CLI session and is given the transcript again.
 */
export function updateTeam(id: string, input: CcTeamInput, sectionId: string | null | undefined): { team: CcTeam; removed: string[] } {
  const prev = getTeam(id)
  if (!prev) throw new Error('회의방을 찾을 수 없어요.')
  const db = getDb()
  const cwdChanged = prev.cwd.toLowerCase() !== input.cwd.toLowerCase()
  const removed: string[] = []
  db.transaction(() => {
    db.prepare(
      `UPDATE cc_teams SET name = ?, cwd = ?, mode = ?, max_rounds = ?, pause_each_round = ?, writer = ?, updated_at = ?,
       section_id = CASE WHEN ? THEN ? ELSE section_id END WHERE id = ?`
    ).run(
      input.name,
      input.cwd,
      input.mode,
      input.maxRounds,
      input.pauseEachRound ? 1 : 0,
      input.writer,
      Date.now(),
      sectionId !== undefined ? 1 : 0,
      sectionId ?? null,
      id
    )
    const keep = new Set(input.members.map((m) => m.engine))
    for (const m of prev.members) {
      if (!keep.has(m.engine)) {
        removed.push(m.roomId)
        db.prepare('DELETE FROM cc_team_members WHERE team_id = ? AND engine = ?').run(id, m.engine)
      }
    }
    input.members.forEach((m, i) => {
      const old = prev.members.find((x) => x.engine === m.engine)
      if (!old) return addMember(id, input.name, input.cwd, m, i)
      db.prepare('UPDATE cc_team_members SET sort = ? WHERE team_id = ? AND engine = ?').run(i, id, m.engine)
      rooms.setRoomModel(old.roomId, m.model, m.modelSlug ?? '', m.effort ?? 'default')
      db.prepare('UPDATE cc_rooms SET name = ? WHERE id = ?').run(memberRoomName(input.name, m.engine), old.roomId)
      if (cwdChanged) {
        db.prepare('UPDATE cc_rooms SET cwd = ?, session_id = NULL WHERE id = ?').run(input.cwd, old.roomId)
        db.prepare('UPDATE cc_team_members SET seen_id = 0 WHERE team_id = ? AND engine = ?').run(id, m.engine)
      }
    })
  })()
  return { team: getTeam(id)!, removed }
}

export function deleteTeam(id: string): void {
  // participant rooms go with the meeting (cc_rooms.team_id ON DELETE CASCADE), and their messages with them
  getDb().prepare('DELETE FROM cc_teams WHERE id = ?').run(id)
}

export function deleteMemberRoom(roomId: string): void {
  rooms.deleteRoom(roomId)
}

export function touchTeam(id: string): void {
  getDb().prepare('UPDATE cc_teams SET updated_at = ? WHERE id = ?').run(Date.now(), id)
}

export function moveTeam(id: string, sectionId: string | null): void {
  getDb().prepare('UPDATE cc_teams SET section_id = ? WHERE id = ?').run(sectionId, id)
}

export function seenOf(teamId: string, engine: CcEngine): number {
  const r = getDb().prepare('SELECT seen_id FROM cc_team_members WHERE team_id = ? AND engine = ?').get(teamId, engine) as
    | { seen_id: number }
    | undefined
  return r?.seen_id ?? 0
}

export function setSeen(teamId: string, engine: CcEngine, id: number): void {
  getDb().prepare('UPDATE cc_team_members SET seen_id = ? WHERE team_id = ? AND engine = ?').run(id, teamId, engine)
}

// ---------- transcript ----------

interface Content {
  text?: unknown
  round?: unknown
  ref?: unknown
  log?: CcRunLog
  error?: unknown
  notice?: unknown
}

const toMessage = (r: MessageRow): CcTeamMessage => {
  let c: Content = {}
  try {
    c = JSON.parse(r.content)
  } catch {
    /* corrupt row: show empty */
  }
  const ref = c.ref as { roomId?: unknown; runId?: unknown } | undefined
  return {
    id: r.id,
    teamId: r.team_id,
    speaker: SPEAKERS.includes(r.speaker as CcTeamSpeaker) ? (r.speaker as CcTeamSpeaker) : 'system',
    text: typeof c.text === 'string' ? c.text : '',
    ...(typeof c.round === 'number' ? { round: c.round } : {}),
    ...(ref && typeof ref.roomId === 'string' && typeof ref.runId === 'string'
      ? { ref: { roomId: ref.roomId, runId: ref.runId } }
      : {}),
    ...(c.log && Array.isArray(c.log.entries) ? { log: c.log } : {}),
    ...(c.error === true ? { error: true } : {}),
    ...(c.notice === true ? { notice: true } : {}),
    createdAt: r.created_at
  }
}

export function listTeamMessages(teamId: string): CcTeamMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM (SELECT * FROM cc_team_messages WHERE team_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
    .all(teamId, MAX_MESSAGES) as MessageRow[]
  return rows.map(toMessage)
}

export function allTeamMessages(teamId: string): CcTeamMessage[] {
  const rows = getDb().prepare('SELECT * FROM cc_team_messages WHERE team_id = ? ORDER BY id').all(teamId) as MessageRow[]
  return rows.map(toMessage)
}

/** messages newer than `afterId`, oldest first */
export function teamMessagesAfter(teamId: string, afterId: number): CcTeamMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM cc_team_messages WHERE team_id = ? AND id > ? ORDER BY id')
    .all(teamId, afterId) as MessageRow[]
  return rows.map(toMessage)
}

export function lastTeamMessageId(teamId: string): number {
  const r = getDb().prepare('SELECT MAX(id) AS m FROM cc_team_messages WHERE team_id = ?').get(teamId) as { m: number | null }
  return r.m ?? 0
}

export function addTeamMessage(
  teamId: string,
  speaker: CcTeamSpeaker,
  text: string,
  extra: { round?: number; ref?: { roomId: string; runId: string }; log?: CcRunLog; error?: boolean; notice?: boolean } = {}
): CcTeamMessage {
  const now = Date.now()
  const content = JSON.stringify({ text, ...extra })
  const info = getDb()
    .prepare('INSERT INTO cc_team_messages (team_id, speaker, content, created_at) VALUES (?, ?, ?, ?)')
    .run(teamId, speaker, content, now)
  return { id: Number(info.lastInsertRowid), teamId, speaker, text, ...extra, createdAt: now }
}

/** last cc_messages id of a participant room (replies of the next run are the ones after it) */
export function lastRoomMessageId(roomId: string): number {
  const r = getDb().prepare('SELECT MAX(id) AS m FROM cc_messages WHERE room_id = ?').get(roomId) as { m: number | null }
  return r.m ?? 0
}

// ---------- search (cc:search with engine 'team') ----------

export function searchTeams(q: string): CcSearchHit[] {
  const rows = getDb()
    .prepare(
      `SELECT m.id AS id, m.team_id AS team_id, m.speaker AS speaker, m.created_at AS created_at,
              json_extract(m.content, '$.text') AS text, t.name AS team_name
         FROM cc_team_messages m JOIN cc_teams t ON t.id = m.team_id
        WHERE m.speaker != 'system' AND json_valid(m.content)
          AND instr(lower(coalesce(json_extract(m.content, '$.text'), '')), lower(?)) > 0
        ORDER BY m.id DESC LIMIT 50`
    )
    .all(q) as { id: number; team_id: string; speaker: string; created_at: number; text: string; team_name: string }[]
  return rows.map((r) => {
    const flat = String(r.text ?? '').replace(/\s+/g, ' ')
    const found = flat.toLowerCase().indexOf(q.toLowerCase())
    const at = Math.max(0, found)
    const len = found < 0 ? 0 : q.length
    const from = Math.max(0, at - 30)
    const to = Math.min(flat.length, at + len + 70)
    const who = r.speaker === 'user' ? '' : `${ENGINE_LABEL[r.speaker as CcEngine] ?? r.speaker}: `
    return {
      messageId: r.id,
      roomId: r.team_id,
      roomName: r.team_name,
      role: r.speaker === 'user' ? 'user' : 'assistant',
      createdAt: r.created_at,
      before: who + (from > 0 ? '…' : '') + flat.slice(from, at),
      match: flat.slice(at, at + len),
      after: flat.slice(at + len, to) + (to < flat.length ? '…' : '')
    }
  })
}

// ---------- usage (cc:teamUsage) ----------

const num = (path: string): string =>
  `CASE WHEN json_type(m.content, '${path}') IN ('integer', 'real') THEN json_extract(m.content, '${path}') ELSE 0 END`

/** Finished-run logs of every participant room, summed per meeting and engine (since = epoch ms). */
export function teamUsage(since?: number): Omit<CcTeamUsage, 'usdToKrw'> {
  const rows = getDb()
    .prepare(
      `SELECT r.team_id AS team_id, r.engine AS engine, m.room_id AS room_id,
              SUM(${num('$.log.tokensIn')}) AS tin, SUM(${num('$.log.tokensOut')}) AS tout,
              COUNT(*) AS runs
         FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.role = 'log' AND m.created_at >= ? AND r.team_id IS NOT NULL AND json_valid(m.content)
        GROUP BY r.team_id, r.engine, m.room_id`
    )
    .all(since ?? 0) as { team_id: string; engine: string; room_id: string; tin: number | null; tout: number | null; runs: number }[]
  // a log's costUsd is the conversation's running total: per-run cost comes from runCosts (rooms.ts)
  const costs = rooms.runCosts(since ?? 0)
  const zero = (): CcUsageTotals => ({ in: 0, out: 0, runs: 0, costUsd: 0 })
  const add = (a: CcUsageTotals, b: CcUsageTotals): void => {
    a.in += b.in
    a.out += b.out
    a.runs += b.runs
    a.costUsd += b.costUsd
  }
  const out: Omit<CcTeamUsage, 'usdToKrw'> = { total: zero(), byEngine: {}, byTeam: {}, byTeamEngine: {} }
  for (const r of rows) {
    if (!CC_ENGINES.includes(r.engine as CcEngine)) continue
    const e = r.engine as CcEngine
    const t: CcUsageTotals = {
      in: Math.max(0, Math.round(r.tin ?? 0)),
      out: Math.max(0, Math.round(r.tout ?? 0)),
      runs: r.runs,
      costUsd: costs.get(r.room_id) ?? 0
    }
    add(out.total, t)
    add((out.byEngine[e] ??= zero()), t)
    add((out.byTeam[r.team_id] ??= zero()), t)
    add(((out.byTeamEngine[r.team_id] ??= {})[e] ??= zero()), t)
  }
  return out
}

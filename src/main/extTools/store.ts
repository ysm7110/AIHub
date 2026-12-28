// [cc/ext] ext_rooms (a room's switch) and ext_calls (what was called), see migrations/0027_ext_tools.sql; ext_menus (the
// menus the person picked), see 0028_ext_menus.sql; ext_projects (per project) and ext_common (all rooms), see 0029_ext_stage2.sql and 0030_ext_auto.sql; `file` in ext_rooms and ext_calls (Blender), see 0031_ext_files.sql.
// Permission values come out as they are stored: ./gateCore.ts judge() decides what an unknown one means.
import type { CcEngine, ExtServerId } from '../../shared/ipc'
import { getDb } from '../storage/db'

const KEEP_MS = 30 * 24 * 60 * 60_000
const KEEP_ROWS = 2000

export interface ExtRoomRow {
  on: boolean
  blocked: boolean
  /** the real folder it was switched on for, letter by letter; before 0029 its projectKey() (./index.ts rowOf) */
  project: string
  /** 'project' | 'ask' | 'read' */
  level: string
}

export function getRow(roomId: string, serverId: ExtServerId): ExtRoomRow {
  const r = getDb().prepare('SELECT on_off, blocked, project, level FROM ext_rooms WHERE room_id = ? AND server_id = ?').get(roomId, serverId) as
    | { on_off: number; blocked: number; project: string; level: string }
    | undefined
  return { on: r?.on_off === 1, blocked: r?.blocked === 1, project: r?.project ?? '', level: r?.level ?? 'project' }
}

export function setOn(roomId: string, serverId: ExtServerId, on: boolean, project: string): void {
  getDb()
    .prepare(
      `INSERT INTO ext_rooms (room_id, server_id, on_off, project) VALUES (?, ?, ?, ?)
       ON CONFLICT (room_id, server_id) DO UPDATE SET on_off = excluded.on_off, project = excluded.project`
    )
    .run(roomId, serverId, on ? 1 : 0, on ? project : '')
}

export function setLevel(roomId: string, serverId: ExtServerId, level: string): void {
  getDb()
    .prepare(
      `INSERT INTO ext_rooms (room_id, server_id, level) VALUES (?, ?, ?)
       ON CONFLICT (room_id, server_id) DO UPDATE SET level = excluded.level`
    )
    .run(roomId, serverId, level)
}

/** The person switched a room on. The first time in a project also says "새 방에도 켜기" (later their own choice stays). */
export function turnOn(roomId: string, serverId: ExtServerId, project: string, level: string, guid: string): void {
  const db = getDb()
  db.transaction(() => {
    setOn(roomId, serverId, true, project)
    setLevel(roomId, serverId, level)
    db.prepare(
      `INSERT INTO ext_projects (server_id, project, guid, new_rooms) VALUES (?, ?, ?, 1)
       ON CONFLICT (server_id, project) DO UPDATE SET guid = excluded.guid, new_rooms = 1 WHERE new_rooms IS NULL`
    ).run(serverId, project, guid)
  })()
}

/** A new room, with what it takes over (./inheritCore.ts). */
export function putRoom(roomId: string, serverId: ExtServerId, r: ExtRoomRow): void {
  getDb()
    .prepare('INSERT OR REPLACE INTO ext_rooms (room_id, server_id, on_off, blocked, project, level) VALUES (?, ?, ?, ?, ?, ?)')
    .run(roomId, serverId, r.on ? 1 : 0, r.blocked ? 1 : 0, r.on ? r.project : '', r.level)
}

export function setBlocked(roomId: string, serverId: ExtServerId, blocked: boolean): void {
  getDb()
    .prepare(
      `INSERT INTO ext_rooms (room_id, server_id, blocked) VALUES (?, ?, ?)
       ON CONFLICT (room_id, server_id) DO UPDATE SET blocked = excluded.blocked`
    )
    .run(roomId, serverId, blocked ? 1 : 0)
}

/** The room moved to another folder: every switch goes off (a block stays). */
export function folderChanged(roomId: string): void {
  getDb().prepare("UPDATE ext_rooms SET on_off = 0, project = '', file = '' WHERE room_id = ?").run(roomId)
}

/** The file the room worked on last (real path, '' = none): only a reminder, see 0031_ext_files.sql. */
export const getFile = (roomId: string, serverId: ExtServerId): string =>
  (getDb().prepare('SELECT file FROM ext_rooms WHERE room_id = ? AND server_id = ?').get(roomId, serverId) as { file: string } | undefined)?.file ?? ''
export function setFile(roomId: string, serverId: ExtServerId, file: string): void {
  getDb().prepare('INSERT INTO ext_rooms (room_id, server_id, file) VALUES (?, ?, ?) ON CONFLICT (room_id, server_id) DO UPDATE SET file = excluded.file').run(roomId, serverId, file)
}

/** The person chose the gate for this room (on, or blocked): the direct ways to the same program are closed too. */
export function guarded(roomId: string, serverId: ExtServerId): boolean {
  const r = getRow(roomId, serverId)
  return r.on || r.blocked
}

/** the external programs that are switched on in this room */
export const roomIsOn = (roomId: string): ExtServerId[] =>
  (getDb().prepare('SELECT server_id FROM ext_rooms WHERE room_id = ? AND on_off = 1 ORDER BY server_id DESC').all(roomId) as { server_id: ExtServerId }[]).map((r) => r.server_id)

/** every room whose switch is on */
export const roomsOn = (serverId: ExtServerId): string[] =>
  (getDb().prepare('SELECT room_id FROM ext_rooms WHERE server_id = ? AND on_off = 1').all(serverId) as { room_id: string }[]).map((r) => r.room_id)

// ---------- a project, and all rooms ----------
// project = its real folder, letter by letter as the disk has it, NOT projectKey(): Game and game may be two projects

export interface ProjectRow {
  guid: string
  /** null = nobody decided yet */
  newRooms: boolean | null
  /** "일부 자동 허용도 새 방에 넘기기". A trigger of 0030 puts it back to off */
  autoNewRooms: boolean
  /** as stored */
  ai: Record<CcEngine, string>
}
export function getProject(serverId: ExtServerId, project: string): ProjectRow {
  const r = getDb().prepare('SELECT guid, new_rooms, auto_new_rooms, ai_claude, ai_codex, ai_antigravity FROM ext_projects WHERE server_id = ? AND project = ?').get(serverId, project) as
    | { guid: string; new_rooms: number | null; auto_new_rooms: number; ai_claude: string; ai_codex: string; ai_antigravity: string }
    | undefined
  return { guid: r?.guid ?? '', newRooms: r?.new_rooms == null ? null : r.new_rooms === 1, autoNewRooms: r?.auto_new_rooms === 1, ai: { claude: r?.ai_claude ?? 'ask', codex: r?.ai_codex ?? 'ask', antigravity: r?.ai_antigravity ?? 'read' } }
}
const AI_COLUMN = { claude: 'ai_claude', codex: 'ai_codex' } as const
export function setAi(serverId: ExtServerId, project: string, ai: keyof typeof AI_COLUMN, level: string): void {
  const c = AI_COLUMN[ai]
  getDb().prepare(`INSERT INTO ext_projects (server_id, project, ${c}) VALUES (?, ?, ?) ON CONFLICT (server_id, project) DO UPDATE SET ${c} = excluded.${c}`).run(serverId, project, level)
}
/** guid = the project this was said for (kept when switched off) */
export function setNewRooms(serverId: ExtServerId, project: string, on: boolean, guid: string): void {
  getDb()
    .prepare(
      `INSERT INTO ext_projects (server_id, project, guid, new_rooms) VALUES (?, ?, ?, ?)
       ON CONFLICT (server_id, project) DO UPDATE SET new_rooms = excluded.new_rooms, guid = CASE WHEN excluded.new_rooms = 1 THEN excluded.guid ELSE guid END`
    )
    .run(serverId, project, guid, on ? 1 : 0)
}

/** (the project has a row: it is only offered where something was set) */
export function setAutoNewRooms(serverId: ExtServerId, project: string, on: boolean): void {
  getDb().prepare('UPDATE ext_projects SET auto_new_rooms = ? WHERE server_id = ? AND project = ?').run(on ? 1 : 0, serverId, project)
}

/** anything but 0 = paused */
export const isPaused = (serverId: ExtServerId): boolean => {
  const r = getDb().prepare('SELECT paused FROM ext_common WHERE server_id = ?').get(serverId) as { paused: number } | undefined
  return !!r && r.paused !== 0
}
export function setPaused(serverId: ExtServerId, paused: boolean): void {
  getDb().prepare('INSERT INTO ext_common (server_id, paused) VALUES (?, ?) ON CONFLICT (server_id) DO UPDATE SET paused = excluded.paused').run(serverId, paused ? 1 : 0)
}

// ---------- picked menus (of a project, not of a room) ----------
// project = its real folder, as above

export interface MenuRow {
  id: number
  path: string
  file: string
  hash: string
}
export const pickedMenus = (serverId: ExtServerId, project: string): MenuRow[] =>
  getDb().prepare('SELECT id, path, file, hash FROM ext_menus WHERE server_id = ? AND project = ? ORDER BY path').all(serverId, project) as MenuRow[]

/** Also when it is picked already: the new row has another id, so nothing that was asked for the old one goes on. */
export function pickMenu(serverId: ExtServerId, project: string, m: { path: string; file: string; hash: string }): void {
  const db = getDb()
  db.transaction(() => {
    dropMenu(serverId, project, m.path)
    db.prepare('INSERT INTO ext_menus (server_id, project, path, file, hash, picked_at) VALUES (?, ?, ?, ?, ?, ?)').run(serverId, project, m.path, m.file, m.hash, Date.now())
  })()
}
export function dropMenu(serverId: ExtServerId, project: string, path: string): void {
  getDb().prepare('DELETE FROM ext_menus WHERE server_id = ? AND project = ? AND path = ?').run(serverId, project, path)
}

export interface CallRow {
  roomId: string
  runId: string
  ai: string
  serverId: ExtServerId
  project: string
  /** the open file it was about (absent = none) */
  file?: string
  tool: string
  kind: string
  decision: string
  outcome: string
  reason: string
  ms: number
}

export function addCall(c: CallRow): void {
  const db = getDb()
  const now = Date.now()
  db.prepare(
    `INSERT INTO ext_calls (at, room_id, run_id, ai, server_id, project, file, tool, kind, decision, outcome, reason, ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(now, c.roomId, c.runId, c.ai, c.serverId, c.project, c.file ?? '', c.tool, c.kind, c.decision, c.outcome, c.reason, Math.round(c.ms))
  prune()
}

export interface RecentCall {
  id: number
  at: number
  room_id: string
  room: string
  ai: string
  file: string
  tool: string
  kind: string
  decision: string
  outcome: string
  reason: string
}
/** newest first, without rooms in the trash. key = projectKey() of the folder: how it was stored before 0029 (the folder itself = without those) */
export const recentCalls = (serverId: ExtServerId, project: string, key: string, max: number): RecentCall[] =>
  getDb()
    .prepare(
      `SELECT c.id, c.at, c.room_id, r.name AS room, c.ai, c.file, c.tool, c.kind, c.decision, c.outcome, c.reason
         FROM ext_calls c JOIN cc_rooms r ON r.id = c.room_id WHERE c.server_id = ? AND c.project IN (?, ?) AND r.deleted_at IS NULL ORDER BY c.id DESC LIMIT ?`
    )
    .all(serverId, project, key, max) as RecentCall[]

/** Also at app start and once a day: records do not stay longer because nobody uses the tools any more. */
export function prune(): void {
  getDb().prepare('DELETE FROM ext_calls WHERE at < ? OR id <= (SELECT MAX(id) FROM ext_calls) - ?').run(Date.now() - KEEP_MS, KEEP_ROWS)
}

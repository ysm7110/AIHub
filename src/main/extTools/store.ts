// [cc/ext] ext_rooms (a room's switch) and ext_calls (what was called), see migrations/0027_ext_tools.sql; ext_menus (the
// menus the person picked), see 0028_ext_menus.sql.
import type { ExtServerId } from '../../shared/ipc'
import { getDb } from '../storage/db'

const KEEP_MS = 30 * 24 * 60 * 60_000
const KEEP_ROWS = 2000

export interface ExtRoomRow {
  on: boolean
  blocked: boolean
  /** projectKey() of the folder it was switched on for */
  project: string
}

export function getRow(roomId: string, serverId: ExtServerId): ExtRoomRow {
  const r = getDb().prepare('SELECT on_off, blocked, project FROM ext_rooms WHERE room_id = ? AND server_id = ?').get(roomId, serverId) as
    | { on_off: number; blocked: number; project: string }
    | undefined
  return { on: r?.on_off === 1, blocked: r?.blocked === 1, project: r?.project ?? '' }
}

export function setOn(roomId: string, serverId: ExtServerId, on: boolean, project: string): void {
  getDb()
    .prepare(
      `INSERT INTO ext_rooms (room_id, server_id, on_off, project) VALUES (?, ?, ?, ?)
       ON CONFLICT (room_id, server_id) DO UPDATE SET on_off = excluded.on_off, project = excluded.project`
    )
    .run(roomId, serverId, on ? 1 : 0, on ? project : '')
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
  getDb().prepare("UPDATE ext_rooms SET on_off = 0, project = '' WHERE room_id = ?").run(roomId)
}

/** The person chose the gate for this room (on, or blocked): the direct ways to the same program are closed too. */
export function guarded(roomId: string, serverId: ExtServerId): boolean {
  const r = getRow(roomId, serverId)
  return r.on || r.blocked
}

export const roomsOfProject = (serverId: ExtServerId, project: string): string[] =>
  (getDb().prepare('SELECT room_id FROM ext_rooms WHERE server_id = ? AND project = ? AND on_off = 1').all(serverId, project) as { room_id: string }[]).map((r) => r.room_id)

// ---------- picked menus (of a project, not of a room) ----------
// project = its real folder, letter by letter as the disk has it, NOT projectKey(): Game and game may be two projects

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
    `INSERT INTO ext_calls (at, room_id, run_id, ai, server_id, project, tool, kind, decision, outcome, reason, ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(now, c.roomId, c.runId, c.ai, c.serverId, c.project, c.tool, c.kind, c.decision, c.outcome, c.reason, Math.round(c.ms))
  prune()
}

/** Also at app start and once a day: records do not stay longer because nobody uses the tools any more. */
export function prune(): void {
  getDb().prepare('DELETE FROM ext_calls WHERE at < ? OR id <= (SELECT MAX(id) FROM ext_calls) - ?').run(Date.now() - KEEP_MS, KEEP_ROWS)
}

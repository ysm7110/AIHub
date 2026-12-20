// [cc] 처음 켤 때 한 번 옮기기, the database part (0025): pure over a small database interface, so that
// scripts/codex-collab.test.mjs can run it on node:sqlite. ./rooms.ts moveHelpersOnce runs it inside ONE transaction.
import type { CcDelegate, CcPermission } from '../../shared/ipc'
import { cleanHelpers, helpersText, roomDelegate, type Helper } from '../codex/collabCore'

/** what better-sqlite3 and node:sqlite both offer */
export interface MiniDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
    run(...args: unknown[]): unknown
  }
}

export type MovedFor = (permission: CcPermission) => { helpers: Helper[]; delegate: CcDelegate }

/**
 * Already done (cc_helper_move has its row) = nothing, returns null. Else the rooms 0025 marked (helper_move = 1) that
 * are still a Claude room outside AI 회의, not 읽기만, without helpers get what `moved` says (null = no room is moved),
 * every mark is cleared and the done row is written. Returns how many rooms got helpers.
 */
export function moveHelpersIn(db: MiniDb, moved: MovedFor | null, note: { matched: boolean; templates: number }, now: number): number | null {
  if (db.prepare('SELECT 1 FROM cc_helper_move WHERE id = 1').get()) return null
  let n = 0
  if (moved) {
    const rows = db
      .prepare(
        "SELECT id, permission FROM cc_rooms WHERE helper_move = 1 AND engine = 'claude' AND team_id IS NULL AND permission <> 'read' AND helpers = ''"
      )
      .all() as { id: string; permission: string }[]
    const upd = db.prepare('UPDATE cc_rooms SET helpers = ?, delegate = ? WHERE id = ?')
    for (const r of rows) {
      const permission = r.permission as CcPermission
      const m = moved(permission)
      const list = cleanHelpers('claude', m.helpers)
      if (!list.length) continue
      upd.run(helpersText(list), roomDelegate(permission, m.delegate, list) ?? 'advice', r.id)
      n++
    }
  }
  db.prepare('UPDATE cc_rooms SET helper_move = 0 WHERE helper_move <> 0').run()
  db.prepare('INSERT INTO cc_helper_move (id, done_at, matched, rooms, templates) VALUES (1, ?, ?, ?, ?)').run(
    now,
    note.matched ? 1 : 0,
    n,
    note.templates
  )
  return n
}

// [shell] SQLite connection (%APPDATA%\ai-hub\hub.db) and migration runner.
// Migrations: src/main/storage/migrations/NNNN_<area>.sql, applied once each in file-name order.
// Each area writes only its own numbered file; never edit a file that was already shipped.
import { join } from 'node:path'
import { app } from 'electron'
import Database from 'better-sqlite3'

// Bundled at build time as raw strings, so no SQL files need to ship separately.
const migrationFiles = import.meta.glob('./migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true
}) as Record<string, string>

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (!db) throw new Error('DB not opened yet: call openDb() after app ready')
  return db
}

export const dbFilePath = (): string => join(app.getPath('userData'), 'hub.db')

export function openDb(): Database.Database {
  if (db) return db
  const conn = new Database(dbFilePath())
  try {
    conn.pragma('journal_mode = WAL')
    conn.pragma('foreign_keys = ON')
    runMigrations(conn)
  } catch (e) {
    conn.close() // a failed open must not leave the file locked (recovery moves it)
    throw e
  }
  db = conn
  return db
}

export function closeDb(): void {
  db?.close()
  db = null
}

function runMigrations(conn: Database.Database): void {
  conn.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)
  const applied = new Set(
    conn.prepare('SELECT name FROM _migrations').all().map((r) => (r as { name: string }).name)
  )
  const pending = Object.entries(migrationFiles)
    .map(([path, sql]) => ({ name: path.split('/').pop()!, sql }))
    .filter((m) => !applied.has(m.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  for (const m of pending) {
    conn.transaction(() => {
      conn.exec(m.sql)
      conn.prepare('INSERT INTO _migrations (name) VALUES (?)').run(m.name)
    })()
    console.log(`[db] applied migration ${m.name}`)
  }
}

// [cc/antigravity] 방 도우미 for Antigravity rooms: make sure Antigravity's own MCP config has the app's "aihub-room"
// entry before a run with helpers starts. Rules: ./roomServerCore.ts. Reads only ~/.gemini/config/mcp_config.json
// (never another file under ~/.gemini) and <work folder>/.agents/mcp_config.json; registers only through
// `agy mcp add` (../claudeCode/mcp.ts agyRoomServerAdd), never removes or replaces anything.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { agyRoomServerAdd } from '../claudeCode/mcp'
import { agyAllowed } from './exe'
import {
  agyRoomAddSpec,
  agyRoomEntry,
  agyRoomRecordText,
  agyRoomState,
  agyWorkspaceTaken,
  parseAgyRoomRecord,
  type AgyRoomEntry
} from './roomServerCore'

const RECORD_FILE = 'agy-room-server.json'
const MAX_BYTES = 4 * 1024 * 1024
const WIN = process.platform === 'win32'

/** '' = no file, null = there but unreadable / too big */
function readText(p: string): string | null {
  try {
    if (!existsSync(p)) return ''
    if (statSync(p).size > MAX_BYTES) return null
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

const agyConfigFile = (): string => join(homedir(), '.gemini', 'config', 'mcp_config.json')
const recordFile = (): string => join(app.getPath('userData'), RECORD_FILE)

function writeRecord(e: AgyRoomEntry): void {
  const p = recordFile()
  const tmp = `${p}.${process.pid}.tmp`
  writeFileSync(tmp, agyRoomRecordText(e), 'utf8')
  renameSync(tmp, p)
}

/**
 * Why this run gets no helpers (the text key in config/subagents.default.json "text"), or ok. added = the app just
 * registered it (the room is told once, with where it can be removed).
 */
export type AgyRoomReady = { ok: true; added: boolean } | { ok: false; why: 'agyRegFailed' | 'agyRegForeign' | 'agyRegStale' | 'agyRegDisabled' | 'agyRegUnsure' | 'agyRegWorkspace' }

async function ensure(p: { exe: string; script: string }, cwd: string): Promise<AgyRoomReady> {
  if (agyWorkspaceTaken(readText(join(cwd, '.agents', 'mcp_config.json')))) return { ok: false, why: 'agyRegWorkspace' }
  const want = agyRoomEntry(p)
  const record = parseAgyRoomRecord(readText(recordFile()) || null)
  const state = agyRoomState(readText(agyConfigFile()), want, record, WIN)
  if (state === 'ours') {
    try {
      if (!record || !sameRecord(record, want)) writeRecord(want)
    } catch {
      /* the record is only for telling an old entry apart: the run can still use the entry */
    }
    return { ok: true, added: false }
  }
  if (state === 'disabled') return { ok: false, why: 'agyRegDisabled' }
  if (state === 'stale') return { ok: false, why: 'agyRegStale' }
  if (state === 'foreign') return { ok: false, why: 'agyRegForeign' }
  if (state === 'unsure') return { ok: false, why: 'agyRegUnsure' }
  // missing: register (Antigravity may have been switched off meanwhile)
  if (!agyAllowed()) return { ok: false, why: 'agyRegFailed' }
  try {
    const r = await agyRoomServerAdd(agyRoomAddSpec(want))
    if (!r.ok) return { ok: false, why: 'agyRegFailed' }
  } catch {
    return { ok: false, why: 'agyRegFailed' }
  }
  // read back: only an entry that is now exactly ours is used
  if (agyRoomState(readText(agyConfigFile()), want, record, WIN) !== 'ours') return { ok: false, why: 'agyRegFailed' }
  // the work folder's own config may have changed while `agy mcp add` ran
  if (agyWorkspaceTaken(readText(join(cwd, '.agents', 'mcp_config.json')))) return { ok: false, why: 'agyRegWorkspace' }
  try {
    writeRecord(want)
  } catch {
    /* see above */
  }
  return { ok: true, added: true }
}

const sameRecord = (a: AgyRoomEntry, b: AgyRoomEntry): boolean => JSON.stringify(a) === JSON.stringify(b)

/** one check / registration at a time in this app (two rooms starting together never add twice) */
let queue: Promise<unknown> = Promise.resolve()

export function ensureAgyRoomServer(p: { exe: string; script: string }, cwd: string): Promise<AgyRoomReady> {
  const next = queue.then(
    () => ensure(p, cwd),
    () => ensure(p, cwd)
  )
  queue = next.catch(() => undefined)
  return next.catch(() => ({ ok: false as const, why: 'agyRegFailed' as const }))
}

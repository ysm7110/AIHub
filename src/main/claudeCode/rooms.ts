// [cc] Rooms + messages in hub.db (migrations 0004_cc.sql, 0006_cc_engine.sql). Shared by Claude Code and Codex rooms.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import {
  CC_ENGINES,
  CC_MODELS,
  CC_PERMISSIONS,
  CODEX_EFFORTS,
  CODEX_PERMISSIONS,
  type CcEffort,
  type CcEngine,
  type CcMessage,
  type CcModel,
  type CcPermission,
  type CcRole,
  type CcRoom,
  type CcRoomInput,
  type CcRunLog,
  type CcToolInfo
} from '../../shared/ipc'
import { getDb } from '../storage/db'

interface RoomRow {
  id: string
  engine: string
  effort: string
  name: string
  cwd: string
  model: string
  permission: string
  allowed_tools: string
  session_id: string | null
  created_at: number
  updated_at: number
}

interface MessageRow {
  id: number
  room_id: string
  role: string
  content: string
  created_at: number
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const TOOL_RE = /^[A-Za-z0-9_.:-]{1,128}$/
const MAX_MESSAGES = 500

// ---------- validation (all IPC input goes through these) ----------

export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('잘못된 방 ID')
  return id
}

export function checkEngine(v: unknown): CcEngine {
  if (v === undefined || v === null) return 'claude'
  if (!CC_ENGINES.includes(v as CcEngine)) throw new Error('알 수 없는 엔진')
  return v as CcEngine
}

/** engine: the room's engine (create = from input, update = the existing room's). */
export function checkRoomInput(v: unknown, engine: CcEngine): CcRoomInput {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 60) : ''
  if (!name) throw new Error('방 이름을 입력해 주세요.')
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
  const model = CC_MODELS.includes(o.model as CcModel) ? (o.model as CcModel) : null
  if (!model || (engine === 'codex' && model !== 'default')) throw new Error('알 수 없는 모델')
  const perms = engine === 'codex' ? CODEX_PERMISSIONS : CC_PERMISSIONS
  const permission = perms.includes(o.permission as CcPermission) ? (o.permission as CcPermission) : null
  if (!permission) throw new Error('알 수 없는 권한 단계')
  let effort: CcEffort = 'default'
  if (engine === 'codex' && o.effort !== undefined) {
    if (!CODEX_EFFORTS.includes(o.effort as CcEffort)) throw new Error('알 수 없는 추론 강도')
    effort = o.effort as CcEffort
  }
  return { name, cwd, model, permission, engine, effort }
}

const parseTools = (s: string): string[] => {
  try {
    const a = JSON.parse(s)
    return Array.isArray(a) ? a.filter((t): t is string => typeof t === 'string' && TOOL_RE.test(t)) : []
  } catch {
    return []
  }
}

const toRoom = (r: RoomRow, running: boolean): CcRoom => {
  const engine: CcEngine = r.engine === 'codex' ? 'codex' : 'claude'
  const codex = engine === 'codex'
  const perms = codex ? CODEX_PERMISSIONS : CC_PERMISSIONS
  return {
  id: r.id,
  engine,
  name: r.name,
  cwd: r.cwd,
  model: !codex && CC_MODELS.includes(r.model as CcModel) ? (r.model as CcModel) : 'default',
  permission: perms.includes(r.permission as CcPermission) ? (r.permission as CcPermission) : codex ? 'read' : 'ask',
  effort: codex && CODEX_EFFORTS.includes(r.effort as CcEffort) ? (r.effort as CcEffort) : 'default',
  allowedTools: parseTools(r.allowed_tools),
  sessionId: r.session_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  running
  }
}

// ---------- rooms ----------

/** isRunning is injected by the runner so this file stays storage-only. */
let isRunning: (roomId: string) => boolean = () => false
export function setRunningProbe(fn: (roomId: string) => boolean): void {
  isRunning = fn
}

/** engine undefined = every room */
export function listRooms(engine?: CcEngine): CcRoom[] {
  const rows = (
    engine
      ? getDb().prepare('SELECT * FROM cc_rooms WHERE engine = ? ORDER BY updated_at DESC').all(engine)
      : getDb().prepare('SELECT * FROM cc_rooms ORDER BY updated_at DESC').all()
  ) as RoomRow[]
  return rows.map((r) => toRoom(r, isRunning(r.id)))
}

export function getRoom(id: string): CcRoom | null {
  const r = getDb().prepare('SELECT * FROM cc_rooms WHERE id = ?').get(id) as RoomRow | undefined
  return r ? toRoom(r, isRunning(r.id)) : null
}

export function createRoom(input: CcRoomInput): CcRoom {
  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, effort, allowed_tools, session_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?)`
    )
    .run(
      id,
      input.engine ?? 'claude',
      input.name,
      input.cwd,
      input.model,
      input.permission,
      input.effort ?? 'default',
      now,
      now
    )
  return getRoom(id)!
}

/** Returns the updated room and whether the work folder changed (session must restart). */
export function updateRoom(id: string, input: CcRoomInput): { room: CcRoom; cwdChanged: boolean } {
  const prev = getRoom(id)
  if (!prev) throw new Error('방을 찾을 수 없어요.')
  const cwdChanged = prev.cwd.toLowerCase() !== input.cwd.toLowerCase()
  getDb()
    .prepare(
      `UPDATE cc_rooms SET name = ?, cwd = ?, model = ?, permission = ?, effort = ?, updated_at = ?,
       session_id = CASE WHEN ? THEN NULL ELSE session_id END WHERE id = ?`
    )
    .run(
      input.name,
      input.cwd,
      input.model,
      input.permission,
      input.effort ?? 'default',
      Date.now(),
      cwdChanged ? 1 : 0,
      id
    )
  return { room: getRoom(id)!, cwdChanged }
}

export function deleteRoom(id: string): void {
  getDb().prepare('DELETE FROM cc_rooms WHERE id = ?').run(id)
}

export function setSessionId(id: string, sessionId: string | null): void {
  getDb().prepare('UPDATE cc_rooms SET session_id = ? WHERE id = ?').run(sessionId, id)
}

export function touchRoom(id: string): void {
  getDb().prepare('UPDATE cc_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), id)
}

export function addAllowedTool(id: string, tool: string): void {
  if (!TOOL_RE.test(tool)) return
  const room = getRoom(id)
  if (!room || room.allowedTools.includes(tool)) return
  const next = [...room.allowedTools, tool].slice(0, 100)
  getDb().prepare('UPDATE cc_rooms SET allowed_tools = ? WHERE id = ?').run(JSON.stringify(next), id)
}

// ---------- messages ----------

const toMessage = (r: MessageRow): CcMessage => {
  let c: { text?: unknown; tool?: CcToolInfo; log?: CcRunLog } = {}
  try {
    c = JSON.parse(r.content)
  } catch {
    /* corrupt row: show empty */
  }
  return {
    id: r.id,
    roomId: r.room_id,
    role: r.role as CcRole,
    text: typeof c.text === 'string' ? c.text : '',
    tool: c.tool,
    log: r.role === 'log' && c.log && Array.isArray(c.log.entries) ? c.log : undefined,
    createdAt: r.created_at
  }
}

export function listMessages(roomId: string): CcMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM (SELECT * FROM cc_messages WHERE room_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
    .all(roomId, MAX_MESSAGES) as MessageRow[]
  return rows.map(toMessage)
}

export function addMessage(roomId: string, role: CcRole, text: string, tool?: CcToolInfo): CcMessage {
  const now = Date.now()
  const content = JSON.stringify(tool ? { text, tool } : { text })
  const info = getDb()
    .prepare('INSERT INTO cc_messages (room_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(roomId, role, content, now)
  return {
    id: Number(info.lastInsertRowid),
    roomId,
    role,
    text,
    tool,
    createdAt: now
  }
}

/** A finished run's progress log, stored as role 'log' (no schema change: content JSON { text: '', log }). */
export function addLogMessage(roomId: string, log: CcRunLog): CcMessage {
  const now = Date.now()
  const info = getDb()
    .prepare('INSERT INTO cc_messages (room_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(roomId, 'log', JSON.stringify({ text: '', log }), now)
  return {
    id: Number(info.lastInsertRowid),
    roomId,
    role: 'log',
    text: '',
    log,
    createdAt: now
  }
}

export function updateToolMessage(msg: CcMessage, tool: CcToolInfo): CcMessage {
  getDb()
    .prepare('UPDATE cc_messages SET content = ? WHERE id = ?')
    .run(JSON.stringify({ text: msg.text, tool }), msg.id)
  return { ...msg, tool }
}

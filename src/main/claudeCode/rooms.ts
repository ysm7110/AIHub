// [cc] Rooms + messages in hub.db (migrations 0004_cc.sql, 0006_cc_engine.sql, 0007_cc_agy.sql). Message extras
// (tool, log, attachments) live in the content JSON column. Shared by Claude Code, Codex and Antigravity rooms.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import {
  AGY_MODEL_RE,
  AGY_PERMISSIONS,
  CC_ENGINES,
  CC_MODELS,
  CC_PERMISSIONS,
  CODEX_EFFORTS,
  CODEX_PERMISSIONS,
  type CcEffort,
  type CcAttachmentInfo,
  type CcEngine,
  type CcMessage,
  type CcModel,
  type CcPermission,
  type CcRole,
  type CcRoom,
  type CcRoomInput,
  type CcRunLog,
  type CcToolInfo,
  type CcUsageSummary,
  type CcUsageTotals
} from '../../shared/ipc'
import { getDb } from '../storage/db'

interface RoomRow {
  id: string
  engine: string
  effort: string
  model_slug?: string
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
  if (!model || (engine !== 'claude' && model !== 'default')) throw new Error('알 수 없는 모델')
  const perms = permsOf(engine)
  const permission = perms.includes(o.permission as CcPermission) ? (o.permission as CcPermission) : null
  if (!permission) throw new Error('알 수 없는 권한 단계')
  let effort: CcEffort = 'default'
  if (engine === 'codex' && o.effort !== undefined) {
    if (!CODEX_EFFORTS.includes(o.effort as CcEffort)) throw new Error('알 수 없는 추론 강도')
    effort = o.effort as CcEffort
  }
  let modelSlug = ''
  if (engine === 'antigravity' && o.modelSlug !== undefined && o.modelSlug !== null) {
    if (typeof o.modelSlug !== 'string') throw new Error('알 수 없는 모델')
    modelSlug = o.modelSlug.trim()
    // agy passes it as `--model <slug>`: a value starting with '-' or with spaces is never accepted
    if (modelSlug && !AGY_MODEL_RE.test(modelSlug))
      throw new Error('모델 이름은 영문·숫자·.-_:/ 만 쓸 수 있어요. (비워 두면 agy 기본 모델)')
  }
  return { name, cwd, model, permission, engine, effort, modelSlug }
}

/** Permission levels a room of this engine may use. */
export const permsOf = (engine: CcEngine): CcPermission[] =>
  engine === 'codex' ? CODEX_PERMISSIONS : engine === 'antigravity' ? AGY_PERMISSIONS : CC_PERMISSIONS

const parseTools = (s: string): string[] => {
  try {
    const a = JSON.parse(s)
    return Array.isArray(a) ? a.filter((t): t is string => typeof t === 'string' && TOOL_RE.test(t)) : []
  } catch {
    return []
  }
}

const toRoom = (r: RoomRow, running: boolean): CcRoom => {
  const engine: CcEngine = CC_ENGINES.includes(r.engine as CcEngine) ? (r.engine as CcEngine) : 'claude'
  const codex = engine === 'codex'
  const claude = engine === 'claude'
  const perms = permsOf(engine)
  const slug = typeof r.model_slug === 'string' ? r.model_slug : ''
  return {
  id: r.id,
  engine,
  name: r.name,
  cwd: r.cwd,
  model: claude && CC_MODELS.includes(r.model as CcModel) ? (r.model as CcModel) : 'default',
  permission: perms.includes(r.permission as CcPermission) ? (r.permission as CcPermission) : claude ? 'ask' : 'read',
  effort: codex && CODEX_EFFORTS.includes(r.effort as CcEffort) ? (r.effort as CcEffort) : 'default',
  modelSlug: engine === 'antigravity' && AGY_MODEL_RE.test(slug) ? slug : '',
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
      `INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, effort, model_slug, allowed_tools, session_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?)`
    )
    .run(
      id,
      input.engine ?? 'claude',
      input.name,
      input.cwd,
      input.model,
      input.permission,
      input.effort ?? 'default',
      input.modelSlug ?? '',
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
      `UPDATE cc_rooms SET name = ?, cwd = ?, model = ?, permission = ?, effort = ?, model_slug = ?, updated_at = ?,
       session_id = CASE WHEN ? THEN NULL ELSE session_id END WHERE id = ?`
    )
    .run(
      input.name,
      input.cwd,
      input.model,
      input.permission,
      input.effort ?? 'default',
      input.modelSlug ?? '',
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

/** Attachment chips of a user message (content JSON key "attachments"; no schema change needed). */
const parseAttachments = (v: unknown): CcAttachmentInfo[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out = v
    .filter((a) => a && typeof a === 'object' && typeof a.name === 'string')
    .slice(0, 20)
    .map((a) => ({
      name: String(a.name).slice(0, 200),
      kind: a.kind === 'image' ? ('image' as const) : ('text' as const),
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0
    }))
  return out.length ? out : undefined
}

const toMessage = (r: MessageRow): CcMessage => {
  let c: { text?: unknown; tool?: CcToolInfo; log?: CcRunLog; attachments?: unknown } = {}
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
    attachments: r.role === 'user' ? parseAttachments(c.attachments) : undefined,
    createdAt: r.created_at
  }
}

export function listMessages(roomId: string): CcMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM (SELECT * FROM cc_messages WHERE room_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
    .all(roomId, MAX_MESSAGES) as MessageRow[]
  return rows.map(toMessage)
}

export function addMessage(
  roomId: string,
  role: CcRole,
  text: string,
  tool?: CcToolInfo,
  attachments?: CcAttachmentInfo[]
): CcMessage {
  const now = Date.now()
  const att = attachments?.length ? attachments : undefined
  const content = JSON.stringify({ text, ...(tool ? { tool } : {}), ...(att ? { attachments: att } : {}) })
  const info = getDb()
    .prepare('INSERT INTO cc_messages (room_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(roomId, role, content, now)
  return {
    id: Number(info.lastInsertRowid),
    roomId,
    role,
    text,
    tool,
    attachments: att,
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

// ---------- token usage (cc:usageSummary) ----------

interface UsageRow {
  room_id: string
  tin: number | null
  tout: number | null
  runs: number
  cost: number | null
}

/** numeric JSON field of the log, 0 when absent / not a number */
const num = (path: string): string =>
  `CASE WHEN json_type(m.content, '${path}') IN ('integer', 'real') THEN json_extract(m.content, '${path}') ELSE 0 END`

/** Sum finished-run logs of one engine's rooms per room (since = epoch ms, inclusive; undefined = all time).
 *  Uses the partial index idx_cc_messages_log_time (0008_cc_usage.sql). */
export function usageSummary(engine: CcEngine, since?: number): Omit<CcUsageSummary, 'usdToKrw'> {
  const rows = getDb()
    .prepare(
      `SELECT m.room_id AS room_id,
              SUM(${num('$.log.tokensIn')}) AS tin,
              SUM(${num('$.log.tokensOut')}) AS tout,
              COUNT(*) AS runs,
              SUM(${num('$.log.costUsd')}) AS cost
         FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.role = 'log' AND m.created_at >= ? AND r.engine = ? AND json_valid(m.content)
        GROUP BY m.room_id`
    )
    .all(since ?? 0, engine) as UsageRow[]
  const total: CcUsageTotals = { in: 0, out: 0, runs: 0, costUsd: 0 }
  const byRoom: Record<string, CcUsageTotals> = {}
  for (const r of rows) {
    const t: CcUsageTotals = {
      in: Math.max(0, Math.round(r.tin ?? 0)),
      out: Math.max(0, Math.round(r.tout ?? 0)),
      runs: r.runs,
      costUsd: Math.max(0, r.cost ?? 0)
    }
    byRoom[r.room_id] = t
    total.in += t.in
    total.out += t.out
    total.runs += t.runs
    total.costUsd += t.costUsd
  }
  return { total, byRoom }
}

export function updateToolMessage(msg: CcMessage, tool: CcToolInfo): CcMessage {
  getDb()
    .prepare('UPDATE cc_messages SET content = ? WHERE id = ?')
    .run(JSON.stringify({ text: msg.text, tool }), msg.id)
  return { ...msg, tool }
}

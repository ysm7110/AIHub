// [cc] Rooms + messages in hub.db (migrations 0004_cc.sql, 0006_cc_engine.sql, 0007_cc_agy.sql). Message extras
// (tool, log, attachments) live in the content JSON column. Shared by Claude Code, Codex and Antigravity rooms.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import {
  AGY_PERMISSIONS,
  CC_COLLAB_MODES,
  CC_REVIEW_MODES,
  CC_EFFORTS_OF,
  CC_ENGINES,
  CC_MODEL_ALIASES,
  CC_MODEL_ID_RE,
  CC_MODEL_VALUE_RE,
  CC_MODELS,
  CC_PERMISSIONS,
  CC_RULES_MAX,
  CC_SECTION_NAME_MAX,
  CC_SECTION_SCOPES,
  CC_SECTIONS_MAX,
  CODEX_PERMISSIONS,
  type CcCollabMode,
  type CcDelegate,
  type CcEffort,
  type CcAttachmentInfo,
  type CcEngine,
  type CcMessage,
  type CcModel,
  type CcPermission,
  type CcRole,
  type CcRoom,
  type CcRoomInput,
  type CcRoomLink,
  type CcContext,
  type CcRule,
  type CcReviewInfo,
  type CcReviewMode,
  type CcRunLog,
  type CcSearchHit,
  type CcSection,
  type CcSectionScope,
  type CcToolInfo,
  type CcUsageSummary,
  type CcUsageTotals,
  type CcUnityCheckInfo
} from '../../shared/ipc'
import { getDb } from '../storage/db'
import type { ExtServerId } from '../../shared/ipc'
import { sameFolder } from '../extTools/folder'
import { folderChanged as extFolderChanged, roomIsOn as extIsOn } from '../extTools/store'
import { ENGINE_HELPERS, cleanHelpers, fromLegacyCollab, helpersText, legacyCollab, roomDelegate, type Helper } from '../codex/collabCore'
import { moveHelpersIn, type MovedFor } from './helperMoveCore'
import { supportedEffort } from './models'
import { cleanReviewInfo } from './reviewCore'
import { cleanUnityCheck } from './unityCheckCore'
import { cleanRules, rulesFromTools, toolsFromRules } from './rules'

interface RoomRow {
  id: string
  engine: string
  effort: string
  model_slug?: string
  last_model?: string
  name: string
  cwd: string
  model: string
  permission: string
  allowed_tools: string
  /** 0014: JSON CcRule[]; NULL = not converted yet (allowed_tools are the allow rules) */
  rules?: string | null
  /** 0015: JSON { used, window, at, approx? }; NULL = not known */
  context?: string | null
  /** 0017: 계획 먼저 받기 (Claude rooms) */
  plan_first?: number | null
  /** 0018: 간결 답변 / 긴 명령 결과 줄이기 (Claude rooms) */
  concise?: number | null
  trim_output?: number | null
  /** 0019: Unity 연결 AI 안내 (Claude + Codex rooms) */
  unity_hint?: number | null
  /** 0020: 자동 교차 검토 'auto' | 'on' | 'off' */
  review_mode?: string | null
  /** 0023: Claude 협업 'off' | 'review' | 'dev' (Codex rooms). No longer read: moved to helpers / delegate (0024). */
  collab?: string | null
  /** 0024: 도우미 comma list ('' = none), 맡기는 정도 'advice' | 'edit', Claude 잔여량 안내 (1 = on) */
  helpers?: string | null
  delegate?: string | null
  quota_note?: number | null
  /** 0022: 캐시 만료 전 안내 (Claude rooms; 0 = off) */
  cache_warn?: number | null
  /** 0032: moved to the trash then (./trash.ts); NULL = an ordinary room */
  deleted_at?: number | null
  session_id: string | null
  section_id?: string | null
  compare_group_id?: string | null
  team_id?: string | null
  created_at: number
  updated_at: number
}

interface SectionRow {
  id: string
  engine: string
  name: string
  sort: number
  collapsed: number
  created_at: number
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

type RoomOptions = Omit<NonNullable<CcRoomInput['roomOptions']>, 'collab'>

const OPTION_KEYS = ['reviewMode', 'collab', 'cacheWarnOff', 'helpers', 'delegate', 'quotaNote']

/** 도우미 list from IPC: an array of names this engine may call, no repeats. Anything else is refused. */
function checkHelpers(v: unknown, engine: CcEngine): Helper[] {
  const allowed = ENGINE_HELPERS[engine] ?? []
  if (!Array.isArray(v) || v.length > allowed.length || new Set(v).size !== v.length ||
      v.some((h) => typeof h !== 'string' || !allowed.includes(h as Helper)))
    throw new Error('이 방에서 고를 수 없는 도우미예요.')
  return cleanHelpers(engine, v)
}

/** Room options of a save. The OLD collab value is turned into the new fields (never wider than before). Returned
 *  without collab. 수정 맡기기 is refused unless the room may edit. */
function checkRoomOptions(value: unknown, engine: CcEngine, permission: CcPermission): RoomOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !OPTION_KEYS.includes(k)))
    throw new Error('잘못된 방 설정이에요.')
  const o = value as NonNullable<CcRoomInput['roomOptions']>
  const { reviewMode, collab, cacheWarnOff } = o
  if (reviewMode !== undefined && (engine === 'antigravity' || !CC_REVIEW_MODES.includes(reviewMode)))
    throw new Error('이 방에서 사용할 수 없는 자동 검토 설정이에요.')
  if (cacheWarnOff !== undefined && (engine !== 'claude' || typeof cacheWarnOff !== 'boolean'))
    throw new Error('이 방에서 사용할 수 없는 캐시 안내 설정이에요.')
  let helpers: Helper[] | undefined
  let delegate: CcDelegate | undefined
  let quotaNote: boolean | undefined
  if (collab !== undefined) {
    if (o.helpers !== undefined || o.delegate !== undefined || o.quotaNote !== undefined) throw new Error('잘못된 방 설정이에요.')
    const valid = engine === 'codex' ? CC_COLLAB_MODES.includes(collab as CcCollabMode)
      : engine === 'claude' && (collab === 'on' || collab === 'off')
    const moved = valid ? fromLegacyCollab(engine, collab) : null
    if (!moved) throw new Error('이 방에서 사용할 수 없는 협업 또는 잔여량 안내 설정이에요.')
    if (collab === 'dev' && permission !== 'edit') throw new Error('개발 맡기기는 수정 허용 방에서만 쓸 수 있어요.')
    ;({ helpers, delegate, quotaNote } = moved)
  } else {
    if (o.helpers !== undefined) {
      helpers = checkHelpers(o.helpers, engine)
    }
    if (o.delegate !== undefined) {
      if (o.delegate !== 'advice' && o.delegate !== 'edit')
        throw new Error('이 방에서 사용할 수 없는 맡기는 정도예요.')
      if (o.delegate === 'edit' && permission !== 'edit')
        throw new Error('수정 맡기기는 방 권한이 작업 폴더 수정 허용일 때만 고를 수 있어요.')
      delegate = o.delegate
    }
    if (o.quotaNote !== undefined) {
      if (engine !== 'claude' || typeof o.quotaNote !== 'boolean') throw new Error('이 방에서 사용할 수 없는 잔여량 안내 설정이에요.')
      quotaNote = o.quotaNote
    }
  }
  return {
    reviewMode,
    cacheWarnOff,
    ...(helpers !== undefined ? { helpers } : {}),
    ...(delegate !== undefined ? { delegate } : {}),
    ...(quotaNote !== undefined ? { quotaNote } : {})
  }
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
  const model = checkModel(o.model, engine)
  const perms = permsOf(engine)
  const permission = perms.includes(o.permission as CcPermission) ? (o.permission as CcPermission) : null
  if (!permission) throw new Error('알 수 없는 권한 단계')
  const m = checkModelEffort(o, engine, model)
  if (o.planFirst !== undefined && typeof o.planFirst !== 'boolean') throw new Error('잘못된 값')
  // 계획 먼저 받기: Claude Code rooms that can change files (a 읽기만 room has nothing to approve)
  const planFirst = o.planFirst === undefined ? undefined : o.planFirst && engine === 'claude' && permission !== 'read'
  // 토큰 절약: Claude Code rooms only (Codex options are locked down by assertSafeCodexOptions)
  if (o.concise !== undefined && typeof o.concise !== 'boolean') throw new Error('잘못된 값')
  if (o.trimOutput !== undefined && typeof o.trimOutput !== 'boolean') throw new Error('잘못된 값')
  const concise = o.concise === undefined ? undefined : o.concise && engine === 'claude'
  const trimOutput = o.trimOutput === undefined ? undefined : o.trimOutput && engine === 'claude'
  return {
    name,
    cwd,
    model: m.model,
    permission,
    engine,
    effort: m.effort,
    modelSlug: m.modelSlug,
    ...(o.roomOptions === undefined ? {} : { roomOptions: checkRoomOptions(o.roomOptions, engine, permission) }),
    ...(planFirst !== undefined ? { planFirst } : {}),
    ...(concise !== undefined ? { concise } : {}),
    ...(trimOutput !== undefined ? { trimOutput } : {})
  }
}

export function checkModel(v: unknown, engine: CcEngine): CcModel {
  const model = CC_MODELS.includes(v as CcModel) ? (v as CcModel) : null
  if (!model || (engine !== 'claude' && model !== 'default')) throw new Error('알 수 없는 모델')
  return model
}

/**
 * effort / exact model of a room input (shared by cc:createRoom, cc:updateRoom, cc:setRoomModel, the compare send and
 * AI 회의 members). The model value is only ever a string matching the safe pattern (catalog values all match it;
 * 직접 입력 must too), so nothing else can reach a CLI. An effort the chosen model does not list falls back to
 * 'default' (the renderer explains it); `model` may come back changed ('custom' + an alias -> that alias).
 */
export function checkModelEffort(
  o: Record<string, unknown>,
  engine: CcEngine,
  model: CcModel
): { effort: CcEffort; modelSlug: string; model: CcModel } {
  let effort: CcEffort = 'default'
  if (o.effort !== undefined && o.effort !== null) {
    if (!CC_EFFORTS_OF[engine].includes(o.effort as CcEffort)) throw new Error('이 엔진에서 쓸 수 없는 추론 강도예요.')
    effort = o.effort as CcEffort
  }
  let modelSlug = ''
  // Claude: only with model 'custom'; Codex / Antigravity: optional
  if ((engine !== 'claude' || model === 'custom') && o.modelSlug !== undefined && o.modelSlug !== null) {
    if (typeof o.modelSlug !== 'string') throw new Error('알 수 없는 모델')
    modelSlug = o.modelSlug.trim()
    // passed as a CLI value: a value starting with '-' or with spaces is never accepted
    if (modelSlug && !(engine === 'antigravity' ? CC_MODEL_ID_RE : CC_MODEL_VALUE_RE).test(modelSlug))
      throw new Error(
        engine === 'antigravity'
          ? '모델 이름은 영문·숫자·.-_:/@+ 만 쓸 수 있어요. (비워 두면 기본 모델)'
          : '모델 ID는 영문·숫자·.-_:[] 만 쓸 수 있어요. (목록에서 고르거나 비워 두면 기본 모델)'
      )
  }
  if (engine === 'claude' && model === 'custom' && !modelSlug) throw new Error('직접 입력할 모델 ID를 적어 주세요.')
  // 'custom' + one of the old aliases = that alias (one way to store each choice)
  if (engine === 'claude' && model === 'custom' && CC_MODEL_ALIASES.includes(modelSlug as CcModel)) {
    model = modelSlug as CcModel
    modelSlug = ''
  }
  if (engine !== 'claude' && modelSlug === 'default') modelSlug = ''
  effort = supportedEffort({ engine, model, modelSlug }, effort).effort
  return { effort, modelSlug, model }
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

/** A room's 승인 규칙: the rules column, or (rooms from before it existed) its "계속 허용" tools as allow rules. */
const parseRules = (r: RoomRow): CcRule[] => {
  if (typeof r.rules !== 'string') return rulesFromTools(parseTools(r.allowed_tools))
  try {
    return cleanRules(JSON.parse(r.rules), false)
  } catch {
    return rulesFromTools(parseTools(r.allowed_tools))
  }
}

/** 0015 context column -> CcContext (null = unknown / broken) */
const parseContext = (raw: unknown): CcContext | null => {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const j = JSON.parse(raw) as { used?: unknown; window?: unknown; at?: unknown; approx?: unknown }
    const used = Number(j.used)
    if (!Number.isFinite(used) || used < 0) return null
    const win = Number(j.window)
    const windowTokens = Number.isFinite(win) && win > 0 ? Math.round(win) : null
    return {
      usedTokens: Math.round(used),
      windowTokens,
      pct: windowTokens ? Math.max(0, Math.min(100, Math.round((used / windowTokens) * 100))) : null,
      at: Number(j.at) || 0,
      ...(j.approx === true ? { approx: true } : {})
    }
  } catch {
    return null
  }
}

/** Set by ./interrupted.ts: the room has an open 끊긴 작업 notice (kept in memory there, so no query per room). */
let isInterrupted: (roomId: string) => boolean = () => false
export function setInterruptedProbe(fn: (roomId: string) => boolean): void {
  isInterrupted = fn
}

const toRoom = (r: RoomRow, running: boolean): CcRoom => {
  const engine: CcEngine = CC_ENGINES.includes(r.engine as CcEngine) ? (r.engine as CcEngine) : 'claude'
  const claude = engine === 'claude'
  const perms = permsOf(engine)
  const raw = typeof r.model_slug === 'string' ? r.model_slug : ''
  const slug = CC_MODEL_ID_RE.test(raw) ? raw : ''
  let model: CcModel = claude && CC_MODELS.includes(r.model as CcModel) ? (r.model as CcModel) : 'default'
  // approval cards exist only in Claude rooms
  const rules = claude ? parseRules(r) : []
  if (model === 'custom' && !slug) model = 'default'
  const permission: CcPermission = perms.includes(r.permission as CcPermission) ? (r.permission as CcPermission) : claude ? 'ask' : 'read'
  // 도우미 (0024): only names this engine may call; 수정 맡기기 only while the room may edit
  const helpers = r.team_id ? [] : cleanHelpers(engine, r.helpers ?? '')
  const delegate = roomDelegate(permission, r.delegate, helpers)
  const quotaNote = claude && r.quota_note === 1
  const collab = legacyCollab(engine, helpers, delegate, quotaNote)
  return {
  id: r.id,
  engine,
  name: r.name,
  cwd: r.cwd,
  model,
  permission,
  effort: CC_EFFORTS_OF[engine].includes(r.effort as CcEffort) ? (r.effort as CcEffort) : 'default',
  // Claude keeps a typed id only while 'custom' is chosen
  modelSlug: claude && model !== 'custom' ? '' : slug,
  lastModel: typeof r.last_model === 'string' && CC_MODEL_ID_RE.test(r.last_model) ? r.last_model : '',
  allowedTools: toolsFromRules(rules),
  rules,
  sessionId: r.session_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  sectionId: typeof r.section_id === 'string' ? r.section_id : null,
  compareGroupId: typeof r.compare_group_id === 'string' ? r.compare_group_id : null,
  teamId: typeof r.team_id === 'string' ? r.team_id : null,
  context: parseContext(r.context),
  running,
  ...(isInterrupted(r.id) ? { interrupted: true } : {}),
  ...(claude && r.plan_first === 1 && r.permission !== 'read' ? { planFirst: true } : {}),
  ...(claude && r.concise === 1 ? { concise: true } : {}),
  ...(claude && r.trim_output === 1 ? { trimOutput: true } : {}),
  ...((engine === 'claude' || engine === 'codex') && r.unity_hint === 1 ? { unityHint: true } : {}),
  ...((engine === 'claude' || engine === 'codex') && (r.review_mode === 'on' || r.review_mode === 'off')
    ? { reviewMode: r.review_mode }
    : {}),
  ...(collab ? { collab } : {}),
  ...(helpers.length ? { helpers } : {}),
  ...(delegate ? { delegate } : {}),
  ...(quotaNote ? { quotaNote: true } : {}),
  ...(claude && r.cache_warn === 0 ? { cacheWarnOff: true } : {})
  }
}

// ---------- rooms ----------

/** isRunning is injected by the runner so this file stays storage-only. */
let isRunning: (roomId: string) => boolean = () => false
export function setRunningProbe(fn: (roomId: string) => boolean): void {
  isRunning = fn
}

/** engine undefined = every room. AI 회의 participant rooms (team_id) and rooms in the trash are never listed. */
export function listRooms(engine?: CcEngine): CcRoom[] {
  const rows = (
    engine
      ? getDb().prepare('SELECT * FROM cc_rooms WHERE engine = ? AND team_id IS NULL AND deleted_at IS NULL ORDER BY updated_at DESC').all(engine)
      : getDb().prepare('SELECT * FROM cc_rooms WHERE team_id IS NULL AND deleted_at IS NULL ORDER BY updated_at DESC').all()
  ) as RoomRow[]
  return rows.map((r) => toRoom(r, isRunning(r.id)))
}

/** null = no such room, or it is in the trash: nothing can be sent, scheduled or set there */
export function getRoom(id: string): CcRoom | null {
  const r = getDb().prepare('SELECT * FROM cc_rooms WHERE id = ? AND deleted_at IS NULL').get(id) as RoomRow | undefined
  return r ? toRoom(r, isRunning(r.id)) : null
}

/** true = some room (AI 회의 participants included) works in exactly this folder */
export function isRoomFolder(cwd: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM cc_rooms WHERE cwd = ? AND deleted_at IS NULL LIMIT 1').get(cwd)
}

/** teamId: AI 회의 participant room (hidden from the engine tabs) */
export function createRoom(input: CcRoomInput, teamId: string | null = null): CcRoom {
  const id = randomUUID()
  const now = Date.now()
  const options = teamId ? undefined : input.roomOptions
  getDb()
    .prepare(
      `INSERT INTO cc_rooms (id, engine, name, cwd, model, permission, effort, model_slug, allowed_tools, session_id, section_id, team_id,
       plan_first, concise, trim_output, review_mode, helpers, delegate, quota_note, cache_warn, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      input.sectionId ?? null,
      teamId,
      // never for AI 회의 participant rooms (nobody answers a plan card there)
      input.planFirst && !teamId ? 1 : 0,
      input.concise ? 1 : 0,
      input.trimOutput ? 1 : 0,
      options?.reviewMode ?? 'auto',
      helpersText(options?.helpers ?? []),
      options?.delegate === 'edit' && input.permission === 'edit' ? 'edit' : 'advice',
      options?.quotaNote ? 1 : 0,
      options?.cacheWarnOff ? 0 : 1,
      now,
      now
    )
  return getRoom(id)!
}

/** AI 회의 participant room: only the meeting may drive it (cc:send / settings / delete are refused). */
export function isTeamRoom(id: string): boolean {
  return !!getRoom(id)?.teamId
}

/** Returns the updated room and whether the work folder changed (session must restart). 도우미 were allowed for the
 *  old folder only: another folder switches them off (collabReset = there were some). 잔여량 안내 allows nothing and
 *  stays. 수정 맡기기 is lowered to 의견만 whenever the room is not 'edit' (never revived later by itself). extReset = 외부 도구
 *  were on for the old folder and are off now. */
export function updateRoom(id: string, input: CcRoomInput): { room: CcRoom; cwdChanged: boolean; collabReset: boolean; extReset: ExtServerId[] } {
  const prev = getRoom(id)
  if (!prev) throw new Error('방을 찾을 수 없어요.')
  const cwdChanged = !sameFolder(prev.cwd, input.cwd)
  const options = input.roomOptions
  const reset = cwdChanged
  const collabReset = reset && !!prev.helpers?.length
  const helpers = reset ? [] : options?.helpers ?? prev.helpers ?? []
  // prev.delegate is only 'edit' while the room was 'edit': a dormant grant is never revived
  const delegate = !reset && input.permission === 'edit' && (options?.delegate ?? prev.delegate) === 'edit' ? 'edit' : 'advice'
  getDb()
    .prepare(
      `UPDATE cc_rooms SET name = ?, cwd = ?, model = ?, permission = ?, effort = ?, model_slug = ?, updated_at = ?,
       last_model = CASE WHEN ? THEN '' ELSE last_model END,
       session_id = CASE WHEN ? THEN NULL ELSE session_id END,
       context = CASE WHEN ? THEN NULL ELSE context END,
       helpers = ?, delegate = ?, quota_note = COALESCE(?, quota_note), helper_move = 0,
       review_mode = COALESCE(?, review_mode), cache_warn = COALESCE(?, cache_warn),
       plan_first = CASE WHEN ? THEN ? ELSE plan_first END,
       concise = CASE WHEN ? THEN ? ELSE concise END,
       trim_output = CASE WHEN ? THEN ? ELSE trim_output END,
       section_id = CASE WHEN ? THEN ? ELSE section_id END WHERE id = ?`
    )
    .run(
      input.name,
      input.cwd,
      input.model,
      input.permission,
      input.effort ?? 'default',
      input.modelSlug ?? '',
      Date.now(),
      prev.model !== input.model || prev.modelSlug !== (input.modelSlug ?? '') ? 1 : 0,
      cwdChanged ? 1 : 0,
      cwdChanged ? 1 : 0,
      helpersText(helpers),
      delegate,
      options?.quotaNote === undefined ? null : options.quotaNote ? 1 : 0,
      options?.reviewMode ?? null,
      options?.cacheWarnOff === undefined ? null : options.cacheWarnOff ? 0 : 1,
      input.planFirst !== undefined ? 1 : 0,
      input.planFirst ? 1 : 0,
      input.concise !== undefined ? 1 : 0,
      input.concise ? 1 : 0,
      input.trimOutput !== undefined ? 1 : 0,
      input.trimOutput ? 1 : 0,
      input.sectionId !== undefined ? 1 : 0,
      input.sectionId ?? null,
      id
    )
  const extReset = cwdChanged ? extIsOn(id) : []
  if (cwdChanged) extFolderChanged(id) // 외부 도구 were switched on for the old folder only
  return { room: getRoom(id)!, cwdChanged, collabReset, extReset }
}

/** Model / effort only (header chip, compare send). Keeps the session and the list order. */
export function setRoomModel(id: string, model: CcModel, modelSlug: string, effort: CcEffort): CcRoom {
  const prev = getRoom(id)
  // another model: what the last run used no longer says anything about the next one
  const keep = !!prev && prev.model === model && prev.modelSlug === modelSlug
  getDb()
    .prepare("UPDATE cc_rooms SET model = ?, model_slug = ?, effort = ?, last_model = CASE WHEN ? THEN last_model ELSE '' END WHERE id = ?")
    .run(model, modelSlug, effort, keep ? 1 : 0, id)
  return getRoom(id)!
}

/** 계획 먼저 받기 on / off (the caller checked that the room may use it). */
export function setPlanFirst(id: string, on: boolean): void {
  getDb().prepare('UPDATE cc_rooms SET plan_first = ? WHERE id = ?').run(on ? 1 : 0, id)
}

/** 간결 답변 / 긴 명령 결과 줄이기 on / off; undefined = unchanged (the caller checked the room is a Claude room). */
export function setSaver(id: string, concise: boolean | undefined, trimOutput: boolean | undefined): void {
  const db = getDb()
  if (concise !== undefined) db.prepare('UPDATE cc_rooms SET concise = ? WHERE id = ?').run(concise ? 1 : 0, id)
  if (trimOutput !== undefined) db.prepare('UPDATE cc_rooms SET trim_output = ? WHERE id = ?').run(trimOutput ? 1 : 0, id)
}

/** 캐시 만료 전 안내 on / off (the caller checked that it is a Claude room). */
export function setCacheWarn(id: string, on: boolean): void {
  getDb().prepare('UPDATE cc_rooms SET cache_warn = ? WHERE id = ?').run(on ? 1 : 0, id)
}

/** Unity 연결 AI 안내 on / off (the caller checked the engine). */
export function setUnityHint(id: string, on: boolean): void {
  getDb().prepare('UPDATE cc_rooms SET unity_hint = ? WHERE id = ?').run(on ? 1 : 0, id)
}

/** 자동 교차 검토 room override (the caller checked the engine and the value). */
export function setReviewMode(id: string, mode: CcReviewMode): void {
  getDb().prepare('UPDATE cc_rooms SET review_mode = ? WHERE id = ?').run(mode, id)
}

/** 도우미 + 맡기는 정도 (cleaned here again: other names dropped, 'edit' only in an 'edit' room). */
export function setHelpers(id: string, helpers: readonly string[], delegate: CcDelegate): void {
  const room = getRoom(id)
  if (!room) return
  const list = cleanHelpers(room.engine, helpers)
  getDb()
    .prepare('UPDATE cc_rooms SET helpers = ?, delegate = ?, helper_move = 0 WHERE id = ?')
    .run(helpersText(list), roomDelegate(room.permission, delegate, list) ?? 'advice', id)
}

/** 처음 켤 때 한 번 옮기기 already decided (0025 cc_helper_move has its row) */
export function helperMoveDone(): boolean {
  return !!getDb().prepare('SELECT 1 FROM cc_helper_move WHERE id = 1').get()
}

/** The one-time move (./helperMoveCore.ts) in ONE transaction with its done row. null = already done. */
export function moveHelpersOnce(moved: MovedFor | null, note: { matched: boolean; templates: number }): number | null {
  const db = getDb()
  return db.transaction(() => moveHelpersIn(db, moved, note, Date.now()))()
}

/** AI 잔여량 안내 of a Claude room (the caller checked the engine). */
export function setQuotaNote(id: string, on: boolean): void {
  getDb().prepare('UPDATE cc_rooms SET quota_note = ? WHERE id = ?').run(on ? 1 : 0, id)
}

/** A new room made from another room of the same engine and work folder ("새 방으로 이어가기", "작은 모델로 새 방")
 *  takes over that room's own switches: 계획 먼저 · 토큰 절약 · Unity 안내 · 자동 검토 · 도우미 · 잔여량 안내 · 캐시 안내 ·
 *  승인 규칙 (with "계속 허용" tools). Another engine or folder: nothing (도우미 are allowed per folder).
 *  수정 맡기기 needs an 'edit' room, else it is lowered to 의견만. 외부 도구 are not copied here: ../extTools/index.ts extInherit. */
export function copyRoomSettings(fromId: string, toId: string): void {
  const a = getRoom(fromId)
  const b = getRoom(toId)
  if (!a || !b || !sameRoomPlace(a, b.engine, b.cwd)) return
  setPlanFirst(toId, !!a.planFirst)
  setSaver(toId, !!a.concise, !!a.trimOutput)
  setUnityHint(toId, !!a.unityHint)
  setReviewMode(toId, a.reviewMode ?? 'auto')
  if (a.helpers?.length) setHelpers(toId, a.helpers, a.delegate ?? 'advice')
  if (a.quotaNote) setQuotaNote(toId, true)
  setCacheWarn(toId, !a.cacheWarnOff)
  if (a.rules.length) setRules(toId, a.rules.map((r) => ({ ...r, id: randomUUID() })))
}

/** createRoom + copyRoomSettings (fromId null = no other room) in one transaction: a failure leaves no half-made room.
 *  also = what belongs to it as well (외부 도구: ../extTools/index.ts extInherit). */
export function createRoomFrom(input: CcRoomInput, fromId: string | null, also?: (room: CcRoom) => void): CcRoom {
  return getDb().transaction(() => {
    const room = createRoom(input)
    if (fromId) copyRoomSettings(fromId, room.id)
    also?.(getRoom(room.id)!)
    return getRoom(room.id)!
  })()
}

/** Same engine and same work folder (what copyRoomSettings needs). */
export function sameRoomPlace(a: CcRoom, engine: CcEngine, cwd: string): boolean {
  return a.engine === engine && sameFolder(a.cwd, cwd)
}

/** Full model id the CLI reported for a run made with the room's own model setting ('' = forget). */
export function setLastModel(id: string, modelId: string): void {
  const v = modelId.trim().slice(0, 80)
  getDb()
    .prepare('UPDATE cc_rooms SET last_model = ? WHERE id = ?')
    .run(CC_MODEL_ID_RE.test(v) ? v : '', id)
}

// ---------- sections (0010_cc_sections.sql) ----------

/** Section owner from IPC input: an engine tab or 'team' (AI 회의). */
export function checkScope(v: unknown): CcSectionScope {
  if (!CC_SECTION_SCOPES.includes(v as CcSectionScope)) throw new Error('알 수 없는 탭')
  return v as CcSectionScope
}

const toSection = (r: SectionRow): CcSection => ({
  id: r.id,
  engine: CC_SECTION_SCOPES.includes(r.engine as CcSectionScope) ? (r.engine as CcSectionScope) : 'claude',
  name: r.name,
  sort: r.sort,
  collapsed: !!r.collapsed,
  createdAt: r.created_at
})

/** Section name: trimmed, control characters removed, 1..CC_SECTION_NAME_MAX characters. */
export function checkSectionName(v: unknown): string {
  // eslint-disable-next-line no-control-regex
  const name = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : ''
  if (!name) throw new Error('섹션 이름을 입력해 주세요.')
  if ([...name].length > CC_SECTION_NAME_MAX) throw new Error(`섹션 이름은 ${CC_SECTION_NAME_MAX}자까지 쓸 수 있어요.`)
  return name
}

export function getSection(id: string): CcSection | null {
  const r = getDb().prepare('SELECT * FROM cc_sections WHERE id = ?').get(id) as SectionRow | undefined
  return r ? toSection(r) : null
}

/** engine undefined = every engine */
export function listSections(engine?: CcSectionScope): CcSection[] {
  const rows = (
    engine
      ? getDb().prepare('SELECT * FROM cc_sections WHERE engine = ? ORDER BY sort, created_at').all(engine)
      : getDb().prepare('SELECT * FROM cc_sections ORDER BY engine, sort, created_at').all()
  ) as SectionRow[]
  return rows.map(toSection)
}

/**
 * Section reference from IPC input for a room of `engine`.
 * undefined = not given; null / '' = no section; otherwise an existing section of the same engine.
 */
export function checkSectionRef(v: unknown, engine: CcSectionScope): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  const id = checkId(v)
  const s = getSection(id)
  if (!s) throw new Error('섹션을 찾을 수 없어요.')
  if (s.engine !== engine) throw new Error('다른 탭의 섹션으로는 옮길 수 없어요.')
  return id
}

export function createSection(engine: CcSectionScope, name: string): CcSection {
  const db = getDb()
  const count = (db.prepare('SELECT COUNT(*) AS n FROM cc_sections WHERE engine = ?').get(engine) as { n: number }).n
  if (count >= CC_SECTIONS_MAX) throw new Error(`섹션은 ${CC_SECTIONS_MAX}개까지 만들 수 있어요.`)
  const max = (db.prepare('SELECT MAX(sort) AS m FROM cc_sections WHERE engine = ?').get(engine) as { m: number | null }).m
  const id = randomUUID()
  db.prepare('INSERT INTO cc_sections (id, engine, name, sort, collapsed, created_at) VALUES (?, ?, ?, ?, 0, ?)').run(
    id,
    engine,
    name,
    (max ?? -1) + 1,
    Date.now()
  )
  return getSection(id)!
}

export function renameSection(id: string, name: string): CcSection {
  getDb().prepare('UPDATE cc_sections SET name = ? WHERE id = ?').run(name, id)
  return getSection(id)!
}

export function setSectionCollapsed(id: string, collapsed: boolean): void {
  getDb().prepare('UPDATE cc_sections SET collapsed = ? WHERE id = ?').run(collapsed ? 1 : 0, id)
}

/** Deletes the section; returns the ids of rooms that were inside (now section_id = NULL). Rooms in the trash leave it
 *  too, but are not returned: the screen does not know them. */
export function deleteSection(id: string): string[] {
  const db = getDb()
  return db.transaction(() => {
    const ids = (db.prepare('SELECT id FROM cc_rooms WHERE section_id = ? AND deleted_at IS NULL').all(id) as { id: string }[]).map((r) => r.id)
    db.prepare('UPDATE cc_rooms SET section_id = NULL WHERE section_id = ?').run(id)
    db.prepare('DELETE FROM cc_sections WHERE id = ?').run(id)
    return ids
  })()
}

/** ids: this engine's sections top to bottom (already validated); sections not listed keep their order after them. */
export function reorderSections(engine: CcSectionScope, ids: string[]): CcSection[] {
  const db = getDb()
  const all = listSections(engine).map((s) => s.id)
  const order = [...ids, ...all.filter((id) => !ids.includes(id))]
  const upd = db.prepare('UPDATE cc_sections SET sort = ? WHERE id = ? AND engine = ?')
  db.transaction(() => order.forEach((id, i) => upd.run(i, id, engine)))()
  return listSections(engine)
}

/** Move a room to a section (null = none). updated_at is kept so the list order does not jump. */
/** Section of `engine` with this name (case-insensitive), or a new one at the bottom. */
export function sectionByName(engine: CcEngine, name: string): CcSection {
  const hit = listSections(engine).find((s) => s.name.toLowerCase() === name.toLowerCase())
  return hit ?? createSection(engine, name)
}

export function setCompareGroup(roomId: string, groupId: string | null): void {
  getDb().prepare('UPDATE cc_rooms SET compare_group_id = ? WHERE id = ?').run(groupId, roomId)
}

export function compareRooms(groupId: string): CcRoom[] {
  const rows = getDb().prepare('SELECT * FROM cc_rooms WHERE compare_group_id = ? AND deleted_at IS NULL ORDER BY created_at').all(groupId) as RoomRow[]
  return rows.map((r) => toRoom(r, isRunning(r.id)))
}

export function moveRoom(roomId: string, sectionId: string | null): void {
  getDb().prepare('UPDATE cc_rooms SET section_id = ? WHERE id = ?').run(sectionId, roomId)
}

/** For good, with everything that hangs on the row. An ordinary room goes to the trash first (trashRoom). */
export function deleteRoom(id: string): void {
  getDb().prepare('DELETE FROM cc_rooms WHERE id = ?').run(id)
}

// ---------- 휴지통 (0032, ./trash.ts) ----------

export interface TrashedRoom {
  id: string
  name: string
  cwd: string
  deletedAt: number
}
const TRASHED = 'SELECT id, name, cwd, deleted_at AS deletedAt FROM cc_rooms WHERE deleted_at IS NOT NULL AND team_id IS NULL'

/** newest first; engine undefined = every one */
export function trashedRooms(engine?: CcEngine): TrashedRoom[] {
  const order = ' ORDER BY deleted_at DESC'
  return (
    engine ? getDb().prepare(`${TRASHED} AND engine = ?${order}`).all(engine) : getDb().prepare(TRASHED + order).all()
  ) as TrashedRoom[]
}

/** null = not in the trash */
export const trashedRoom = (id: string): TrashedRoom | null =>
  (getDb().prepare(`${TRASHED} AND id = ?`).get(id) as TrashedRoom | undefined) ?? null

/** also a room in the trash */
export const roomExists = (id: string): boolean => !!getDb().prepare('SELECT 1 FROM cc_rooms WHERE id = ?').get(id)

/** The room's conversation, also of a room in the trash (its run may still be ending). */
export const sessionIdOf = (id: string): string | null =>
  (getDb().prepare('SELECT session_id FROM cc_rooms WHERE id = ?').get(id) as { session_id: string | null } | undefined)?.session_id ?? null

/** Everything that could make the room do something by itself is taken away. Returns how many schedules it has. */
function quietRoom(id: string): number {
  const db = getDb()
  db.prepare('DELETE FROM cc_queue WHERE room_id = ?').run(id)
  db.prepare("DELETE FROM cc_run_marks WHERE room_id = ? AND state = 'interrupted'").run(id)
  db.prepare('UPDATE cc_schedules SET enabled = 0, next_run_at = NULL WHERE room_id = ?').run(id)
  return (db.prepare('SELECT COUNT(*) AS n FROM cc_schedules WHERE room_id = ?').get(id) as { n: number }).n
}

/** false = no such room, already in the trash, or an AI 회의 participant */
export function trashRoom(id: string, now: number): boolean {
  const db = getDb()
  return db.transaction(() => {
    const r = db.prepare('UPDATE cc_rooms SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND team_id IS NULL').run(now, id)
    if (!r.changes) return false
    quietRoom(id)
    return true
  })()
}

/** null = not in the trash. The caller made sure that no run of it is left. When another room of the same AI took its
 *  place in the compare group meanwhile, it comes back without the link: compare sends keep going to that one. */
export function restoreRoom(id: string): { schedules: number } | null {
  const db = getDb()
  return db.transaction(() => {
    const r = db.prepare('UPDATE cc_rooms SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL AND team_id IS NULL').run(id)
    if (!r.changes) return null
    db.prepare(
      `UPDATE cc_rooms SET compare_group_id = NULL WHERE id = ? AND EXISTS (SELECT 1 FROM cc_rooms o
        WHERE o.compare_group_id = cc_rooms.compare_group_id AND o.engine = cc_rooms.engine AND o.id <> cc_rooms.id AND o.deleted_at IS NULL)`
    ).run(id)
    // again: the app may have closed while its last run was ending. That run's tool lines would spin forever.
    const schedules = quietRoom(id)
    db.prepare(
      `UPDATE cc_messages SET content = json_set(content, '$.tool.status', 'error')
        WHERE room_id = ? AND role = 'tool' AND CASE WHEN json_valid(content) THEN json_extract(content, '$.tool.status') END = 'running'`
    ).run(id)
    return { schedules }
  })()
}

export function setSessionId(id: string, sessionId: string | null): void {
  // a new conversation starts empty: the old meter value says nothing about it
  if (sessionId === null) getDb().prepare('UPDATE cc_rooms SET session_id = NULL, context = NULL WHERE id = ?').run(id)
  else getDb().prepare('UPDATE cc_rooms SET session_id = ? WHERE id = ?').run(sessionId, id)
}

/** 대화 용량 as the CLI last reported it (windowTokens null = unknown; ctx null = forget). */
export function setContext(
  id: string,
  ctx: { usedTokens: number; windowTokens: number | null; approx?: boolean } | null
): void {
  const json = ctx
    ? JSON.stringify({
        used: Math.max(0, Math.round(ctx.usedTokens)),
        window: ctx.windowTokens && ctx.windowTokens > 0 ? Math.round(ctx.windowTokens) : null,
        at: Date.now(),
        ...(ctx.approx ? { approx: true } : {})
      })
    : null
  getDb().prepare('UPDATE cc_rooms SET context = ? WHERE id = ?').run(json, id)
}

export function touchRoom(id: string): void {
  getDb().prepare('UPDATE cc_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), id)
}

/** "이 방에서 계속 허용": a whole-tool allow rule. */
export function addAllowedTool(id: string, tool: string): void {
  if (!TOOL_RE.test(tool)) return
  const room = getRoom(id)
  if (!room || room.allowedTools.includes(tool)) return
  setRules(id, [...room.rules, { id: randomUUID(), tool, action: 'allow' as const }].slice(-CC_RULES_MAX))
}

/** Replace a room's 승인 규칙 (already validated: ./rules.ts cleanRules). allowed_tools keeps the whole-tool allow
 *  rules, as before the rules column existed. */
export function setRules(id: string, rules: CcRule[]): void {
  getDb()
    .prepare('UPDATE cc_rooms SET rules = ?, allowed_tools = ? WHERE id = ?')
    .run(JSON.stringify(rules), JSON.stringify(toolsFromRules(rules).slice(0, 100)), id)
}

// ---------- messages ----------

const THUMB_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/

/** Attachment chips of a user message (content JSON key "attachments"; no schema change needed). */
const parseAttachments = (v: unknown): CcAttachmentInfo[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out = v
    .filter((a) => a && typeof a === 'object' && typeof a.name === 'string')
    .slice(0, 20)
    .map((a) => ({
      name: String(a.name).slice(0, 200),
      kind: a.kind === 'image' ? ('image' as const) : a.kind === 'video' ? ('video' as const) : ('text' as const),
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
      ...(a.kind === 'image' && typeof a.preview === 'string' && THUMB_RE.test(a.preview) && a.preview.length <= 800_000
        ? { preview: a.preview as string }
        : {})
    }))
  return out.length ? out : undefined
}

/** Stored form of a drawn picture (content JSON key "images", assistant rows): the path never leaves main. */
export interface StoredGenImage {
  path: string
  name: string
  size: number
  /** a finished file Codex linked in its answer (path = our copy): where the original is, for [폴더] */
  orig?: string
}

const parseGenImages = (v: unknown): StoredGenImage[] => {
  if (!Array.isArray(v)) return []
  return v
    .filter((a) => a && typeof a === 'object' && typeof a.path === 'string' && typeof a.name === 'string')
    .slice(0, 20)
    .map((a) => ({
      path: String(a.path),
      name: String(a.name).slice(0, 200),
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
      ...(typeof a.orig === 'string' && a.orig ? { orig: String(a.orig) } : {})
    }))
}

/** Picture `index` of an assistant message in this room (null = none, or the room is in the trash). */
export function genImageOf(roomId: string, messageId: number, index: number): StoredGenImage | null {
  if (!Number.isInteger(messageId) || !Number.isInteger(index) || index < 0 || !getRoom(roomId)) return null
  const r = getDb()
    .prepare("SELECT content FROM cc_messages WHERE id = ? AND room_id = ? AND role = 'assistant'")
    .get(messageId, roomId) as { content: string } | undefined
  if (!r) return null
  try {
    return parseGenImages(JSON.parse(r.content).images)[index] ?? null
  } catch {
    return null
  }
}

/** Every picture path already shown in this room (so a picture is never posted twice). */
export function postedGenImagePaths(roomId: string): Set<string> {
  const rows = getDb()
    .prepare("SELECT content FROM cc_messages WHERE room_id = ? AND role = 'assistant' AND content LIKE '%\"images\"%'")
    .all(roomId) as { content: string }[]
  const out = new Set<string>()
  for (const r of rows) {
    try {
      for (const g of parseGenImages(JSON.parse(r.content).images)) out.add(g.path.toLowerCase())
    } catch {
      /* corrupt row */
    }
  }
  return out
}

/** "copy|original" (lowercase) of finished files already shown in this room: the same picture saved to a new place
 *  is a new card, the same place with the same content is not. */
export function postedLinkedPairs(roomId: string): Set<string> {
  const rows = getDb()
    .prepare("SELECT content FROM cc_messages WHERE room_id = ? AND role = 'assistant' AND content LIKE '%\"orig\"%'")
    .all(roomId) as { content: string }[]
  const out = new Set<string>()
  for (const r of rows) {
    try {
      for (const g of parseGenImages(JSON.parse(r.content).images)) if (g.orig) out.add(`${g.path}|${g.orig}`.toLowerCase())
    } catch {
      /* corrupt row */
    }
  }
  return out
}

/** Picture paths shown in any room. Throws when they cannot be read (the caller must then delete nothing). */
export function allGenImagePaths(): Set<string> {
  const rows = getDb().prepare("SELECT content FROM cc_messages WHERE role = 'assistant' AND content LIKE '%codex-images%'").all() as {
    content: string
  }[]
  const out = new Set<string>()
  for (const r of rows) for (const g of parseGenImages((JSON.parse(r.content) as { images?: unknown }).images)) out.add(g.path)
  return out
}

const toMessage = (r: MessageRow): CcMessage => {
  let c: {
    text?: unknown
    tool?: CcToolInfo
    log?: CcRunLog
    attachments?: unknown
    images?: unknown
    scheduled?: unknown
    link?: unknown
    midRun?: unknown
    undoId?: unknown
    review?: unknown
    reviewFix?: unknown
    unityCheck?: unknown
    keepAlive?: unknown
  } = {}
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
    ...(r.role === 'assistant' && c.images ? imagesInfo(parseGenImages(c.images)) : {}),
    ...(r.role === 'user' && c.scheduled === true ? { scheduled: true } : {}),
    ...(r.role === 'user' && (c.midRun === 'steer' || c.midRun === 'deny') ? { midRun: c.midRun } : {}),
    ...(r.role === 'system' ? linkOf(c.link) : {}),
    ...(r.role === 'system' && typeof c.undoId === 'string' && ID_RE.test(c.undoId) ? { undoId: c.undoId } : {}),
    ...(r.role === 'system' && c.review ? reviewOf(c.review) : {}),
    ...(r.role === 'user' && c.reviewFix === true ? { reviewFix: true } : {}),
    ...(r.role === 'system' && c.unityCheck ? unityCheckOf(c.unityCheck) : {}),
    ...(r.role === 'user' && c.keepAlive === true ? { keepAlive: true } : {}),
    createdAt: r.created_at
  }
}

const linkOf = (v: unknown): { link?: CcRoomLink } => {
  if (!v || typeof v !== 'object') return {}
  const o = v as Record<string, unknown>
  if (typeof o.roomId !== 'string' || !ID_RE.test(o.roomId) || !CC_ENGINES.includes(o.engine as CcEngine)) return {}
  return {
    link: {
      roomId: o.roomId,
      engine: o.engine as CcEngine,
      dir: o.dir === 'from' ? 'from' : 'to',
      name: typeof o.name === 'string' ? o.name.slice(0, 60) : ''
    }
  }
}

const reviewOf = (v: unknown): { review?: CcReviewInfo } => {
  const review = cleanReviewInfo(v)
  return review ? { review } : {}
}

const unityCheckOf = (v: unknown): { unityCheck?: CcUnityCheckInfo } => {
  const unityCheck = cleanUnityCheck(v)
  return unityCheck ? { unityCheck } : {}
}

const imagesInfo = (list: StoredGenImage[]): { images?: CcMessage['images'] } =>
  list.length ? { images: list.map((g) => ({ name: g.name, size: g.size })) } : {}

export interface MessageExtra {
  /** assistant: pictures the AI drew */
  images?: StoredGenImage[]
  scheduled?: boolean
  link?: CcRoomLink
  /** user message sent while a run was in progress */
  midRun?: 'steer' | 'deny'
  /** system line of a revert that can still be undone (cc:revertUndo) */
  undoId?: string
  /** system: 자동 교차 검토 card */
  review?: CcReviewInfo
  /** user: sent by [반영해 줘] of a review card */
  reviewFix?: boolean
  /** system: Unity 컴파일 오류 card (./unityCheck.ts) */
  unityCheck?: CcUnityCheckInfo
  /** user: keep-alive message of 캐시 만료 전 안내 (./cacheWarn.ts) */
  keepAlive?: boolean
}

export function listMessages(roomId: string): CcMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM (SELECT * FROM cc_messages WHERE room_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
    .all(roomId, MAX_MESSAGES) as MessageRow[]
  return rows.map(toMessage)
}

/** The newest messages people read (no tool lines, no run logs), oldest first: 폰에서 방 쓰기 (./phoneRooms.ts). */
export function recentChat(roomId: string, limit: number): CcMessage[] {
  const rows = getDb()
    .prepare("SELECT * FROM (SELECT * FROM cc_messages WHERE room_id = ? AND role IN ('user', 'assistant', 'system', 'error') ORDER BY id DESC LIMIT ?) ORDER BY id")
    .all(roomId, limit) as MessageRow[]
  return rows.map(toMessage)
}

export function addMessage(
  roomId: string,
  role: CcRole,
  text: string,
  tool?: CcToolInfo,
  attachments?: CcAttachmentInfo[],
  extra: MessageExtra = {}
): CcMessage {
  const now = Date.now()
  const att = attachments?.length ? attachments : undefined
  const ex: MessageExtra = {
    ...(extra.images?.length && role === 'assistant' ? { images: extra.images } : {}),
    ...(extra.scheduled && role === 'user' ? { scheduled: true } : {}),
    ...(extra.link && role === 'system' ? { link: extra.link } : {}),
    ...(extra.midRun && role === 'user' ? { midRun: extra.midRun } : {}),
    ...(extra.undoId && role === 'system' ? { undoId: extra.undoId } : {}),
    ...(extra.review && role === 'system' ? { review: extra.review } : {}),
    ...(extra.reviewFix && role === 'user' ? { reviewFix: true } : {}),
    ...(extra.unityCheck && role === 'system' ? { unityCheck: extra.unityCheck } : {}),
    ...(extra.keepAlive && role === 'user' ? { keepAlive: true } : {})
  }
  const content = JSON.stringify({ text, ...(tool ? { tool } : {}), ...(att ? { attachments: att } : {}), ...ex })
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
    ...ex,
    ...(ex.images ? imagesInfo(ex.images) : {}),
    createdAt: now
  }
}

/** The revert this system line reports can no longer be undone: drop its undoId. Returns the updated message. */
export function clearUndo(messageId: number): CcMessage | null {
  const r = getDb().prepare('SELECT * FROM cc_messages WHERE id = ?').get(messageId) as MessageRow | undefined
  if (!r) return null
  try {
    const c = JSON.parse(r.content) as Record<string, unknown>
    if (c.undoId === undefined) return null
    delete c.undoId
    getDb().prepare('UPDATE cc_messages SET content = ? WHERE id = ?').run(JSON.stringify(c), messageId)
    return toMessage({ ...r, content: JSON.stringify(c) })
  } catch {
    return null
  }
}

/** One message of a room (null = none / other room). */
export function getMessage(roomId: string, messageId: number): CcMessage | null {
  if (!Number.isInteger(messageId) || messageId <= 0) return null
  const r = getDb().prepare('SELECT * FROM cc_messages WHERE id = ? AND room_id = ?').get(messageId, roomId) as MessageRow | undefined
  return r ? toMessage(r) : null
}

/** 자동 교차 검토 card: remember what the user did with it. Returns the updated message (null = not a review card). */
export function setReviewState(roomId: string, messageId: number, state: 'applied' | 'dismissed'): CcMessage | null {
  const r = getDb()
    .prepare("SELECT * FROM cc_messages WHERE id = ? AND room_id = ? AND role = 'system'")
    .get(messageId, roomId) as MessageRow | undefined
  if (!r) return null
  try {
    const c = JSON.parse(r.content) as Record<string, unknown>
    if (!c.review || typeof c.review !== 'object') return null
    c.review = { ...(c.review as Record<string, unknown>), state }
    const content = JSON.stringify(c)
    getDb().prepare('UPDATE cc_messages SET content = ? WHERE id = ?').run(content, messageId)
    return toMessage({ ...r, content })
  } catch {
    return null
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
}

/**
 * A run log's costUsd is what the CLI reports (total_cost_usd), and that is the running total of the whole
 * conversation, not of the one run: adding the logs up counts earlier runs again and again. One run's cost is
 * the rise since the room's previous log. A new conversation restarts the total from 0: known when the two logs
 * name different sessions (logs carry sessionId from 0.8.4 on), else guessed from a value below the previous one.
 */
export interface CostPoint {
  cost: number
  sid?: string | null
}
export function costDelta(prev: CostPoint | undefined, cur: CostPoint): number {
  if (!prev) return cur.cost
  if (prev.sid && cur.sid && prev.sid !== cur.sid) return cur.cost
  return cur.cost >= prev.cost ? cur.cost - prev.cost : cur.cost
}

/** how far back to look for a room's previous costed log (stopped runs without a result have no cost) */
const PREV_SCAN = 200

/** the room's newest log with a cost, among logs with id < beforeId (walks the (room_id, id) index backwards) */
function prevCostPoint(roomId: string, beforeId = Number.MAX_SAFE_INTEGER): CostPoint | undefined {
  const it = getDb()
    .prepare(
      `SELECT CASE WHEN json_valid(content) THEN json_extract(content, '$.log.costUsd') END AS cost,
              CASE WHEN json_valid(content) THEN json_extract(content, '$.log.sessionId') END AS sid
         FROM cc_messages WHERE room_id = ? AND id < ? AND role = 'log'
        ORDER BY id DESC LIMIT ${PREV_SCAN}`
    )
    .iterate(roomId, beforeId) as IterableIterator<{ cost: unknown; sid: unknown }>
  for (const r of it) {
    if (typeof r.cost === 'number' && r.cost > 0) {
      const p: CostPoint = { cost: r.cost, sid: typeof r.sid === 'string' ? r.sid : null }
      it.return?.()
      return p
    }
  }
  return undefined
}

/** room id -> summed per-run cost (USD) of the Claude rooms' runs logged in [since, until).
 *  Reads only the logs in the range (time index) plus one earlier costed log per room, not the whole history. */
export function runCosts(since: number, until = Number.MAX_SAFE_INTEGER): Map<string, number> {
  const rows = getDb()
    .prepare(
      `SELECT m.id AS id, m.room_id AS room_id, json_extract(m.content, '$.log.costUsd') AS cost,
              json_extract(m.content, '$.log.sessionId') AS sid
         FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.role = 'log' AND r.engine = 'claude' AND m.created_at >= ? AND m.created_at < ? AND json_valid(m.content)
          AND json_type(m.content, '$.log.costUsd') IN ('integer', 'real')
        ORDER BY m.room_id, m.id`
    )
    .all(since, until) as { id: number; room_id: string; cost: number; sid: unknown }[]
  const out = new Map<string, number>()
  let room = ''
  let prev: CostPoint | undefined
  for (const r of rows) {
    if (r.room_id !== room) {
      room = r.room_id
      prev = since > 0 ? prevCostPoint(room, r.id) : undefined
    }
    if (!(r.cost > 0)) continue // a stopped run without a result: the total did not move
    const cur: CostPoint = { cost: r.cost, sid: typeof r.sid === 'string' ? r.sid : null }
    out.set(room, (out.get(room) ?? 0) + costDelta(prev, cur))
    prev = cur
  }
  return out
}

/** cost (USD) of the run that just reported `total` as the running total of conversation `sessionId`
 *  (its log is not saved yet) */
export function runCostNow(roomId: string, total: number, sessionId?: string | null): number {
  try {
    return costDelta(prevCostPoint(roomId), { cost: total, sid: sessionId ?? null })
  } catch {
    return total
  }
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
              COUNT(*) AS runs
         FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.role = 'log' AND m.created_at >= ? AND r.engine = ? AND json_valid(m.content)
        GROUP BY m.room_id`
    )
    .all(since ?? 0, engine) as UsageRow[]
  const costs = engine === 'claude' ? runCosts(since ?? 0) : new Map<string, number>()
  const total: CcUsageTotals = { in: 0, out: 0, runs: 0, costUsd: 0 }
  const byRoom: Record<string, CcUsageTotals> = {}
  for (const r of rows) {
    const t: CcUsageTotals = {
      in: Math.max(0, Math.round(r.tin ?? 0)),
      out: Math.max(0, Math.round(r.tout ?? 0)),
      runs: r.runs,
      costUsd: costs.get(r.room_id) ?? 0
    }
    byRoom[r.room_id] = t
    total.in += t.in
    total.out += t.out
    total.runs += t.runs
    total.costUsd += t.costUsd
  }
  return { total, byRoom }
}

// ---------- search (cc:search) ----------

const SEARCH_MAX = 50
/** characters of context before / after the match */
const CTX_BEFORE = 30
const CTX_AFTER = 70

export function checkQuery(v: unknown): string {
  const q = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!q || q.length > 200) throw new Error('검색어는 1~200자로 입력해 주세요.')
  return q
}

/**
 * user/assistant messages of one engine's rooms containing `q` (case-insensitive substring), newest first.
 * 3+ characters: trigram FTS index (0009_cc_changes.sql). Shorter (e.g. two Korean syllables): scan of the same
 * index table (trigram needs 3 characters).
 */
export function searchMessages(engine: CcEngine, q: string): CcSearchHit[] {
  const base = `SELECT m.id AS id, m.room_id AS room_id, m.role AS role, m.created_at AS created_at,
                       cc_msg_fts.text AS text, r.name AS room_name
                  FROM cc_msg_fts
                  JOIN cc_messages m ON m.id = cc_msg_fts.rowid
                  JOIN cc_rooms r ON r.id = m.room_id
                 WHERE r.engine = ? AND r.team_id IS NULL AND r.deleted_at IS NULL AND m.role IN ('user', 'assistant') AND `
  const tail = ' ORDER BY m.id DESC LIMIT ?'
  const rows = (
    [...q].length >= 3
      ? getDb()
          .prepare(`${base} cc_msg_fts MATCH ?${tail}`)
          .all(engine, `"${q.replace(/"/g, '""')}"`, SEARCH_MAX)
      : getDb()
          .prepare(`${base} instr(lower(cc_msg_fts.text), lower(?)) > 0${tail}`)
          .all(engine, q, SEARCH_MAX)
  ) as { id: number; room_id: string; role: string; created_at: number; text: string; room_name: string }[]
  return rows.map((r) => {
    const flat = String(r.text ?? '').replace(/\s+/g, ' ')
    const found = flat.toLowerCase().indexOf(q.toLowerCase())
    const at = Math.max(0, found)
    const len = found < 0 ? 0 : q.length
    const from = Math.max(0, at - CTX_BEFORE)
    const to = Math.min(flat.length, at + len + CTX_AFTER)
    return {
      messageId: r.id,
      roomId: r.room_id,
      roomName: r.room_name,
      role: r.role === 'user' ? 'user' : 'assistant',
      createdAt: r.created_at,
      before: (from > 0 ? '…' : '') + flat.slice(from, at),
      match: flat.slice(at, at + len),
      after: flat.slice(at + len, to) + (to < flat.length ? '…' : '')
    }
  })
}

/** Messages of a room newer than afterId, oldest first (AI 회의: the replies of one run). */
export function messagesAfter(roomId: string, afterId: number): CcMessage[] {
  const rows = getDb()
    .prepare('SELECT * FROM cc_messages WHERE room_id = ? AND id > ? ORDER BY id LIMIT 2000')
    .all(roomId, afterId) as MessageRow[]
  return rows.map(toMessage)
}

/** Every message of a room, oldest first (export; no MAX_MESSAGES cap). */
export function allMessages(roomId: string): CcMessage[] {
  const rows = getDb().prepare('SELECT * FROM cc_messages WHERE room_id = ? ORDER BY id').all(roomId) as MessageRow[]
  return rows.map(toMessage)
}

export function updateToolMessage(msg: CcMessage, tool: CcToolInfo): CcMessage {
  getDb()
    .prepare('UPDATE cc_messages SET content = ? WHERE id = ?')
    .run(JSON.stringify({ text: msg.text, tool }), msg.id)
  return { ...msg, tool }
}

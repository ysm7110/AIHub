// [cc/templates] 방 만들기 템플릿: pure helpers (no Electron, no database) so they can be tested without the app.
// Folder checks and the model check are passed in. File / IPC side: ./templates.ts
import {
  AGY_PERMISSIONS,
  CC_ENGINES,
  CC_PERMISSIONS,
  CC_REVIEW_MODES,
  CC_TEMPLATE_NAME_MAX,
  CODEX_PERMISSIONS,
  type CcDelegate,
  type CcEffort,
  type CcEngine,
  type CcHelper,
  type CcModel,
  type CcPermission,
  type CcReviewMode,
  type CcRoomTemplate,
  type CcRoomTemplateInput
} from '../../shared/ipc'
import { cleanHelpers } from '../codex/collabCore'

export interface TemplateDeps {
  isDir: (p: string) => boolean
  /** the room check of model + exact model + effort (throws with the reason when not allowed) */
  model: (engine: CcEngine, o: Record<string, unknown>) => { model: CcModel; modelSlug: string; effort: CcEffort }
}

const ID_RE = /^[A-Za-z0-9-]{1,40}$/
const ENGINE_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

const permsOf = (e: CcEngine): CcPermission[] => (e === 'codex' ? CODEX_PERMISSIONS : e === 'antigravity' ? AGY_PERMISSIONS : CC_PERMISSIONS)

/** A template name: one line, control characters removed, 1..CC_TEMPLATE_NAME_MAX ('' = unusable). */
export function cleanName(v: unknown): string {
  // eslint-disable-next-line no-control-regex
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : ''
  return s.slice(0, CC_TEMPLATE_NAME_MAX)
}

/** Work folder: absolute Windows / POSIX path, no control characters, at most 1024 chars ('' = none). */
function cleanCwd(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  // eslint-disable-next-line no-control-regex
  if (!s || s.length > 1024 || /[\u0000-\u001f"<>|?*]/.test(s)) return ''
  return /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('/') ? s : ''
}

const bool = (v: unknown): boolean => v === true

/**
 * One template as read from the file (strict = false: a bad field is dropped with a note) or as sent by the
 * settings screen (strict = true: a bad field is an error). id: the id to give it.
 * Returns null (+ a note) when the template cannot be used at all (no name, unknown engine).
 */
export function cleanTemplate(
  raw: unknown,
  id: string,
  deps: TemplateDeps,
  strict = false
): { t: CcRoomTemplate | null; notes: string[] } {
  const notes: string[] = []
  const fail = (msg: string): { t: null; notes: string[] } => {
    if (strict) throw new Error(msg)
    return { t: null, notes: [msg] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('형식이 맞지 않는 템플릿 하나를 건너뛰었어요.')
  const o = raw as Record<string, unknown>
  const name = cleanName(o.name)
  if (!name) return fail('이름이 없는 템플릿 하나를 건너뛰었어요.')
  const engine = (o.engine === undefined ? 'claude' : o.engine) as CcEngine
  if (!CC_ENGINES.includes(engine)) return fail(`'${name}' 템플릿: 알 수 없는 AI 라서 건너뛰었어요.`)
  const bad = (msg: string): void => {
    if (strict) throw new Error(msg)
    notes.push(`'${name}' 템플릿: ${msg}`)
  }
  // work folder: one that does not exist (any more) is left empty, the person picks it when making the room.
  // 도우미 were chosen for THAT folder: they are dropped with it (another folder never inherits them)
  let cwd = cleanCwd(o.cwd)
  let folderLost = false
  if (o.cwd !== undefined && o.cwd !== '' && !cwd) {
    bad('작업 폴더 경로가 올바르지 않아 비워 뒀어요.')
    folderLost = true
  } else if (cwd && !deps.isDir(cwd)) {
    bad(`작업 폴더(${cwd})가 없어 비워 뒀어요. 방을 만들 때 골라 주세요.`)
    cwd = ''
    folderLost = true
  }
  // model + exact model + effort: the same check as making a room; not allowed = the AI's default
  let m: { model: CcModel; modelSlug: string; effort: CcEffort } = { model: 'default', modelSlug: '', effort: 'default' }
  try {
    m = deps.model(engine, { model: o.model ?? 'default', modelSlug: o.modelSlug, effort: o.effort })
  } catch (e) {
    bad(`모델 설정을 쓸 수 없어 기본 모델로 바꿨어요 (${String((e as Error).message).slice(0, 80)}).`)
  }
  const perms = permsOf(engine)
  let permission = o.permission as CcPermission
  if (!perms.includes(permission)) {
    if (o.permission !== undefined) bad(`${ENGINE_NAME[engine]} 에서 쓸 수 없는 권한 단계라 기본값으로 바꿨어요.`)
    permission = engine === 'claude' ? 'ask' : 'read'
  }
  const claude = engine === 'claude'
  const both = engine === 'claude' || engine === 'codex'
  let reviewMode = (o.reviewMode ?? 'auto') as CcReviewMode
  if (!CC_REVIEW_MODES.includes(reviewMode)) {
    bad('자동 검토 설정 값을 몰라서 "전체 설정 따르기"로 바꿨어요.')
    reviewMode = 'auto'
  }
  // 도우미: only names this engine may call (never wider than what the file says); 수정 맡기기 only with 'edit'
  // a list that is not an array (a text "codex,antigravity" …) = none at all
  let helpers: CcHelper[] = []
  if (o.helpers !== undefined) {
    if (!Array.isArray(o.helpers)) bad('도우미 목록 형식이 맞지 않아 도우미를 껐어요.')
    else {
      helpers = cleanHelpers(engine, o.helpers)
      if (o.helpers.length !== helpers.length) bad('고를 수 없는 도우미는 뺐어요.')
    }
  }
  if (folderLost && helpers.length) {
    bad('작업 폴더가 없어져 도우미도 껐어요. 새 폴더에서 다시 골라 주세요.')
    helpers = []
  }
  let delegate: CcDelegate = 'advice'
  if (o.delegate !== undefined && o.delegate !== 'advice' && !(folderLost && o.delegate === 'edit')) {
    if (o.delegate === 'edit' && permission === 'edit' && helpers.some((h) => h !== 'antigravity')) delegate = 'edit'
    else bad('수정 맡기기는 작업 폴더 수정 허용 + Claude·Codex 도우미일 때만 쓸 수 있어 의견만으로 바꿨어요.')
  }
  if (o.quotaNote !== undefined && typeof o.quotaNote !== 'boolean') bad('잔여량 안내 값을 몰라서 껐어요.')
  const t: CcRoomTemplate = {
    id,
    name,
    engine,
    cwd,
    model: m.model,
    modelSlug: m.modelSlug,
    effort: m.effort,
    permission,
    planFirst: claude && permission !== 'read' && bool(o.planFirst),
    concise: claude && bool(o.concise),
    trimOutput: claude && bool(o.trimOutput),
    unityHint: both && bool(o.unityHint),
    reviewMode: both ? reviewMode : 'auto',
    helpers,
    delegate,
    quotaNote: claude && o.quotaNote === true
  }
  return { t, notes }
}

/** Ids of the raw list: the file's own id when usable and unique, else tpl-<n>. Same list -> same ids. */
export function idsOf(list: unknown[]): string[] {
  const seen = new Set<string>()
  return list.map((raw, i) => {
    const own = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).id : undefined
    let id = typeof own === 'string' && ID_RE.test(own) && !seen.has(own) ? own : `tpl-${i + 1}`
    let n = 1
    while (seen.has(id)) id = `tpl-${i + 1}-${++n}`
    seen.add(id)
    return id
  })
}

/** A new id not in `used`. */
export function newId(used: Iterable<string>, rand: () => string): string {
  const set = new Set(used)
  for (;;) {
    const id = `tpl-${rand()}`
    if (!set.has(id)) return id
  }
}

/** The stored form of a checked template (what goes into the JSON file). */
export function storedForm(id: string, t: CcRoomTemplateInput): Record<string, unknown> {
  return {
    id,
    name: t.name,
    engine: t.engine,
    cwd: t.cwd,
    model: t.model,
    modelSlug: t.modelSlug,
    effort: t.effort,
    permission: t.permission,
    planFirst: t.planFirst,
    concise: t.concise,
    trimOutput: t.trimOutput,
    unityHint: t.unityHint,
    reviewMode: t.reviewMode,
    helpers: t.helpers ?? [],
    delegate: t.delegate ?? 'advice',
    quotaNote: !!t.quotaNote
  }
}

/**
 * 처음 켤 때 한 번 옮기기 (../codex/collabCore.ts registrationMatches): Claude templates of the raw file list made
 * before 도우미 existed (no "helpers" field at all) get what `moved` says for their permission. A template that has the
 * field, even an empty list someone chose, is never touched. Returns the new list and how many changed.
 */
export function withMovedHelpers(
  list: unknown[],
  moved: (permission: CcPermission) => { helpers: CcHelper[]; delegate: CcDelegate }
): { list: unknown[]; n: number } {
  let n = 0
  const out = list.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const o = raw as Record<string, unknown>
    if ((o.engine ?? 'claude') !== 'claude') return raw
    if (Object.prototype.hasOwnProperty.call(o, 'helpers')) return raw
    const permission = (CC_PERMISSIONS.includes(o.permission as CcPermission) ? o.permission : 'ask') as CcPermission
    if (permission === 'read') return raw // a 읽기만 room refused MCP calls before: never wider
    const m = moved(permission)
    n++
    return { ...o, helpers: m.helpers, delegate: m.delegate }
  })
  return { list: out, n }
}

/** The templates array of a file's JSON (a bare array is accepted too). null = not usable. */
export function listOf(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json
  if (json && typeof json === 'object' && Array.isArray((json as Record<string, unknown>).templates)) {
    return (json as { templates: unknown[] }).templates
  }
  return null
}

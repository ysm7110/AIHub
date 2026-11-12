// [cc] Korean labels for engines, models, permission levels and progress-log steps.
import type { CcEffort, CcEngine, CcModel, CcPermission, CcRoom, CcSectionScope } from '../../shared/ipc'

export const ENGINE_NAME: Record<CcEngine, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity'
}
/** localStorage key prefix per engine: Claude keeps its original 'cc.' keys, Codex 'codex.', Antigravity 'agy.',
 *  AI 회의 'team.' */
export const enginePrefix = (engine: CcSectionScope): string =>
  engine === 'codex' ? 'codex' : engine === 'antigravity' ? 'agy' : engine === 'team' ? 'team' : 'cc'
/** speaker name tag in the chat */
export const ENGINE_SPEAKER: Record<CcEngine, { name: string; avatar: string }> = {
  claude: { name: 'Claude', avatar: '✳' },
  codex: { name: 'Codex', avatar: '◎' },
  antigravity: { name: 'Antigravity', avatar: '▲' }
}

export const MODEL_LABEL: Record<CcModel, string> = {
  default: '기본 (Claude Code 설정)',
  opus: 'Opus (가장 똑똑함)',
  sonnet: 'Sonnet (균형)',
  haiku: 'Haiku (빠르고 가벼움)',
  custom: '직접 입력 (전체 모델 ID)'
}

export const MODEL_SHORT: Record<CcModel, string> = {
  default: '기본',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  custom: '직접 입력'
}

export const PERM_LABEL: Record<CcPermission, string> = {
  read: '읽기만',
  ask: '매번 묻기',
  edit: '파일 수정 자동 허용'
}

export const PERM_HELP: Record<CcPermission, string> = {
  read: '파일을 읽고 찾기만 해요. 파일 수정이나 명령 실행은 모두 막아요.',
  ask: '파일 수정·명령 실행 전에 매번 허락을 물어요. (추천)',
  edit: '파일 수정은 묻지 않고 바로 해요. 명령 실행 같은 다른 작업은 물어봐요.'
}

/** Codex rooms: read = read-only sandbox, edit = workspace-write sandbox */
const CODEX_PERM_LABEL: Partial<Record<CcPermission, string>> = { read: '읽기만', edit: '수정 허용' }
/** longer wording for the room dialog */
const CODEX_PERM_OPTION: Partial<Record<CcPermission, string>> = { read: '읽기만', edit: '작업 폴더 수정 허용' }
const CODEX_PERM_HELP: Partial<Record<CcPermission, string>> = {
  read: '파일을 읽고 찾기만 해요. 파일 수정은 Codex 안전장치(읽기 전용)가 막아요. (추천)',
  edit: '작업 폴더 안에서 파일 수정과 명령 실행을 묻지 않고 해요. 폴더 밖은 막아요.'
}

/** Antigravity rooms: read = no extra flag (approval-needing actions soft-denied), edit = --mode accept-edits */
const AGY_PERM_LABEL: Partial<Record<CcPermission, string>> = { read: '읽기 위주', edit: '수정 허용' }
const AGY_PERM_OPTION: Partial<Record<CcPermission, string>> = { read: '읽기 위주', edit: '파일 수정 자동 허용' }
const AGY_PERM_HELP: Partial<Record<CcPermission, string>> = {
  read: '앱에서는 승인 버튼을 띄울 수 없어서, 허락이 필요한 작업(파일 수정 등)은 자동으로 거절돼요. (추천)',
  edit: '파일 수정은 묻지 않고 해요(--mode accept-edits). 그 밖에 허락이 필요한 작업은 자동으로 거절돼요.'
}

const pick = (
  engine: CcEngine,
  p: CcPermission,
  codex: Partial<Record<CcPermission, string>>,
  agy: Partial<Record<CcPermission, string>>,
  base: Record<CcPermission, string>
): string => (engine === 'codex' ? codex[p] : engine === 'antigravity' ? agy[p] : undefined) ?? base[p]

/** short label (header chip, room tooltip) */
export const permLabel = (engine: CcEngine, p: CcPermission): string =>
  pick(engine, p, CODEX_PERM_LABEL, AGY_PERM_LABEL, PERM_LABEL)
/** label for the room dialog option */
export const permOption = (engine: CcEngine, p: CcPermission): string =>
  pick(engine, p, CODEX_PERM_OPTION, AGY_PERM_OPTION, PERM_LABEL)
export const permHelp = (engine: CcEngine, p: CcPermission): string =>
  pick(engine, p, CODEX_PERM_HELP, AGY_PERM_HELP, PERM_HELP)

const CLI_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'agy' }

export const EFFORT_LABEL: Record<CcEffort, string> = {
  default: '기본',
  minimal: '최소 (가장 빠름)',
  low: '낮음 (빠르고 가벼움)',
  medium: '보통',
  high: '높음 (꼼꼼하지만 느림)',
  xhigh: '매우 높음',
  max: '최대 (가장 느리고 사용량 많음)'
}

export const EFFORT_SHORT: Record<CcEffort, string> = {
  default: '기본',
  minimal: '최소',
  low: '낮음',
  medium: '보통',
  high: '높음',
  xhigh: '매우 높음',
  max: '최대'
}

/** select option label: 'default' names the CLI whose setting is used */
export const effortOption = (engine: CcEngine, e: CcEffort): string =>
  e === 'default' ? `기본 (${CLI_NAME[engine]} 설정)` : EFFORT_LABEL[e]

/** short model name for chips: alias / typed id / 기본 */
export function modelShort(room: Pick<CcRoom, 'engine' | 'model' | 'modelSlug'>): string {
  if (room.engine === 'claude') return room.model === 'custom' ? room.modelSlug : MODEL_SHORT[room.model]
  return room.modelSlug || '기본 모델'
}

// ---------- progress log (진행 로그) ----------

/** tool name -> [log verb, status-line "~ing" form] */
const TOOL_WORDS: Record<string, [string, string]> = {
  Read: ['읽기', '파일 읽는 중'],
  Write: ['파일 쓰기', '파일 쓰는 중'],
  Edit: ['수정', '파일 고치는 중'],
  MultiEdit: ['수정', '파일 고치는 중'],
  NotebookEdit: ['수정', '노트북 고치는 중'],
  Bash: ['명령 실행', '명령 실행 중'],
  PowerShell: ['명령 실행', '명령 실행 중'],
  Grep: ['검색', '검색하는 중'],
  Glob: ['검색', '파일 찾는 중'],
  LS: ['검색', '폴더 보는 중'],
  WebFetch: ['웹 확인', '웹 확인하는 중'],
  WebSearch: ['웹 확인', '웹 검색하는 중'],
  Task: ['하위 작업', '하위 작업 중'],
  Agent: ['하위 작업', '하위 작업 중'],
  TodoWrite: ['할 일 정리', '할 일 정리하는 중'],
  // Codex items (src/main/codex/runner.ts)
  command: ['명령 실행', '명령 실행 중'],
  file_change: ['파일 수정', '파일 고치는 중'],
  web_search: ['웹 확인', '웹 확인하는 중'],
  todo_list: ['할 일 정리', '할 일 정리하는 중'],
  mcp: ['도구 사용', '도구 쓰는 중'],
  notice: ['알림', '알림 확인 중']
}

export const toolVerb = (name = ''): string => TOOL_WORDS[name]?.[0] ?? (name || '도구')
export const toolDoing = (name = ''): string => TOOL_WORDS[name]?.[1] ?? `${name || '도구'} 실행 중`

/** 830 -> "0.8초", 12400 -> "12초", 75000 -> "1분 15초" */
export function fmtDuration(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}초`
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}

/** run-relative timestamp: "+0.0s", "+12.3s", "+1:05" */
export function fmtAt(ms: number): string {
  if (ms < 60_000) return `+${(ms / 1000).toFixed(1)}s`
  const s = Math.floor(ms / 1000)
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** elapsed clock for the status line: "0:07", "12:30" */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

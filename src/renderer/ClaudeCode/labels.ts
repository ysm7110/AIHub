// [cc] Korean labels for engines, models, permission levels and progress-log steps.
import type { CcEffort, CcEngine, CcPermission, CcSectionScope } from '../../shared/ipc'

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

// Model names (with versions) come from the model catalog: see ./models.ts (modelChip / modelTag / modelTip).

/** The CLIs describe their models in English; known sentences are shown in Korean, anything else as it is. */
const MODEL_DESC_KO: Record<string, string> = {
  'Best for everyday, complex tasks': '일상적이고 복잡한 작업에 적합',
  'Most capable for your hardest and longest-running tasks': '가장 어렵고 오래 걸리는 작업용, 가장 강력',
  'Efficient for routine tasks': '일상 작업에 효율적',
  'Fastest for quick answers': '빠른 답변용',
  'For complex work and everyday tasks': '복잡한 작업과 일상 작업용',
  'For your toughest challenges': '가장 어려운 문제용',
  'Most efficient for simpler tasks': '간단한 작업에 가장 효율적',
  'Fast and affordable model for easier tasks.': '쉬운 작업에 맞는 빠르고 저렴한 모델',
  'Older balanced model for straightforward work.': '단순한 작업에 맞는 이전 세대 균형형 모델',
  'Older fast and efficient model.': '이전 세대의 빠르고 효율적인 모델'
}
export const modelDescKo = (d: string): string => MODEL_DESC_KO[d.trim()] ?? d

/** group title in the model picker */
export const familyLabel = (f: string | undefined): string =>
  !f ? '기타' : f === 'gpt' ? 'GPT' : f[0].toUpperCase() + f.slice(1)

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

// ---------- 방 설정 창의 접힌 줄 (RoomDialog.tsx) ----------

export const FOLD_OPEN = '펼치기'
export const FOLD_CLOSE = '접기'
export const rulesFoldLabel = (n: number): string => (n > 0 ? `승인 규칙 ${n}개` : '승인 규칙 없음')
export const RULES_FOLD_TIP = '도구를 쓸 때 허용할지, 물어볼지, 거절할지 정해 둔 규칙이에요. 눌러서 보고 고쳐요'
export const weightFoldLabel = (tokens: number): string => `지침 파일 약 ${tokens.toLocaleString()} 토큰 (추정)`
export const weightFoldOver = (warnTokens: number): string => `기준 ${warnTokens.toLocaleString()} 넘음`
export const WEIGHT_FOLD_TIP = '요청마다 함께 읽히는 지침 파일(CLAUDE.md·메모리)의 크기예요. 눌러서 파일 목록을 봐요'

// ---------- 답변 아래 빠른 버튼 줄 끝의 비용 (QuickActions.tsx) ----------

export const answerCostText = (usd: number): string => `추정 비용 $${usd.toFixed(4)}`
export const ANSWER_COST_TIP = '이 답변을 만드는 데 든 추정 비용이에요. 구독으로 쓰면 실제 청구액이 아니라 참고용이에요'

// ---------- 입력창 위 한도 안내 줄의 "다른 AI로 넘기기" (LimitAdvisor.tsx) ----------

export const handoffLimitText = (engine: CcEngine, pct: number): string => `${ENGINE_NAME[engine]} 한도가 ${pct}%예요.`
export const HANDOFF_ERROR_TEXT = '사용량 한도에 닿아 실행이 멈춘 것 같아요.'
export const handoffAsk = (to: CcEngine): string => `이 대화를 ${ENGINE_NAME[to]}로 넘길까요?`
export const handoffBtn = (to: CcEngine): string => `${ENGINE_NAME[to]}로 넘기기`
export const HANDOFF_BTN_TIP = '지금까지의 대화를 요약해서 그 AI의 새 방 입력창에 넣어요. 보내기 전에 고칠 수 있고, 이 방은 그대로 남아요'
export const HANDOFF_BUSY = '맥락 정리 중…'
export const HANDOFF_PICK = '넘길 AI 고르기'
export const HANDOFF_FAIL = '넘기지 못했어요.'
export const HANDOFF_CLOSE_TIP = '한도가 초기화될 때까지 이 방에서는 다시 묻지 않아요'

// ---------- 방 머리의 "대화 N%" 칩 (ContextMeter.tsx) ----------

export const CTX_CHIP_COMPACT = '정리하기'
export const CTX_CHIP_FRESH = '새 방으로'
export const ctxChipTip = (canCompact: boolean): string =>
  canCompact ? '눌러서 대화를 정리해요' : '눌러서 요약해 새 방으로 이어가요 (이 AI 는 대화를 스스로 정리하는 기능이 없어요)'
export const CTX_CHIP_HEAVY_TIP = '대화가 커서 보낼 때마다 다시 읽는 양이 많아요. 정리하면 줄어요.'

const CLI_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'agy' }

export const EFFORT_LABEL: Record<CcEffort, string> = {
  default: '기본',
  minimal: '최소 (가장 빠름)',
  low: '낮음 (빠르고 가벼움)',
  medium: '보통',
  high: '높음 (꼼꼼하지만 느림)',
  xhigh: '매우 높음',
  max: '최대 (가장 느리고 사용량 많음)',
  ultra: '울트라 (최대보다 더, 일부 모델만)'
}

export const EFFORT_SHORT: Record<CcEffort, string> = {
  default: '기본',
  minimal: '최소',
  low: '낮음',
  medium: '보통',
  high: '높음',
  xhigh: '매우 높음',
  max: '최대',
  ultra: '울트라'
}

/** select option label: 'default' names the CLI whose setting is used */
export const effortOption = (engine: CcEngine, e: CcEffort): string =>
  e === 'default' ? `기본 (${CLI_NAME[engine]} 설정)` : EFFORT_LABEL[e]

/** "11월 12일 오후 3:10" (model list: 마지막 확인) */
export const fmtWhen = (ms: number): string =>
  new Date(ms).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })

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
  TaskCreate: ['할 일 추가', '할 일 적는 중'],
  TaskUpdate: ['할 일 표시', '할 일 표시하는 중'],
  TaskList: ['할 일 확인', '할 일 확인하는 중'],
  TaskGet: ['할 일 확인', '할 일 확인하는 중'],
  ToolSearch: ['도구 찾기', '쓸 도구 찾는 중'],
  AskUserQuestion: ['질문', '질문하는 중'],
  ExitPlanMode: ['계획 확인', '계획 보여 주는 중'],
  EnterPlanMode: ['계획 세우기', '계획 세우는 중'],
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

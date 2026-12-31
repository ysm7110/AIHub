// [cc] 폰에서 방 쓰기, the rules (no Electron, no files, tested by scripts/phone-rooms.test.mjs; used by ./phoneRooms.ts and
// ./runner.ts). Plan: docs/plans/2026-12-30-phone-rooms.md §2, §6. When in doubt: the stricter answer.
import { dirname, isAbsolute, join, parse } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { CcEngine, CcMessage, CcPermissionDiff, CcPermissionRequest, CcRoom } from '../../shared/ipc'
import { PHONE_TEXT_MAX, type PhoneCard, type PhoneMessage } from '../../shared/phoneApi'
import { planText, planWhole, questionsWhole, type AskCard } from './ask'
import { diffFactsOf } from './explain'

/** what the phone shows (Korean) */
export const PHONE_SAYS = {
  notHere: '이 방은 폰에서 쓸 수 없어요.',
  closed: '허락 없이 바꾸는 방이라 폰에서는 보기·중지·거절만 돼요. PC 설정에서 켤 수 있어요.',
  busy: 'PC 에서 진행 중이에요. 끝난 뒤에 보내 주세요.',
  gone: '이미 처리됐어요.',
  empty: '보낼 내용을 입력해 주세요.',
  long: `한 번에 ${PHONE_TEXT_MAX.toLocaleString('ko-KR')}자까지 보낼 수 있어요.`,
  slash: '/ 로 시작하는 줄이 있으면 폰에서 보낼 수 없어요.',
  login: '그 사이 로그인이나 PC 설정이 바뀌어 처리하지 않았어요. 다시 확인해 주세요.',
  bad: '잘못된 요청이에요.',
  failed: '처리하지 못했어요. PC 에서 확인해 주세요.',
  external: '외부 도구 카드는 PC 에서만 허락할 수 있어요.',
  pcRun: 'PC 에서 시작한 작업이라 폰에서는 거절만 돼요.',
  rest: '긴 내용을 다 불러오지 않아 허락하지 않았어요. 폰 화면을 새로 고친 뒤 끝까지 읽어 주세요.',
  cut: '카드에 다 담기지 않은 내용이 있어 폰에서는 거절만 돼요.',
  changed: '작업을 시작한 뒤 방의 폴더나 권한, 도우미 같은 설정이 바뀌어 폰에서는 거절만 돼요.',
  gate: '승인 카드를 거치지 않는 연결이라 거절했어요.',
  pcCard: '(PC 에서 볼 수 있는 카드예요)',
  error: '오류로 멈췄어요. 자세한 내용은 PC 에서 보세요.',
  note: '안내가 있어요. 자세한 내용은 PC 에서 보세요.',
  more: '…(길어서 여기까지만 보여 줘요)'
} as const

/** the grey line under a message in the PC's room */
export const phoneSentLine = (engine: CcEngine): string =>
  engine === 'claude'
    ? '폰에서 보낸 글이에요. 이 작업에서는 Claude 설정에서 허용한 명령·훅·개인 스킬·직접 등록한 MCP 를 쓰지 않아요.'
    : '폰에서 보낸 글이에요.'
/** … when its login ended before the AI was really started */
export const PHONE_NOT_SENT = '폰 로그인이나 PC 설정이 그 사이 바뀌어, 폰에서 보낸 위 글은 AI 에게 보내지 않았어요.'

// ---------- which rooms change something without asking ----------

/** Do these Codex config files (the person's and the project's) bring any tool server or plugin that is on? Not certain = yes.
 *  agentsOff = this run is started with aihub-agents switched off, whoever's file it stands in: every room run and every Codex
 *  helper is (../codex/collabCore.ts mergeCodexConfig), 자동 검토 is not. Only the plain entry: a profile may win over that switch. */
export function codexHasServers(tomls: readonly string[], unreadable: boolean, agentsOff: boolean): boolean {
  if (unreadable) return true
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const on = (v: unknown, but = ''): boolean =>
    v !== undefined && (!isObj(v) || Object.entries(v).some(([name, s]) => name !== but && !(isObj(s) && s.enabled === false)))
  const brings = (o: Record<string, unknown>, but = ''): boolean =>
    on(o.mcp_servers, but) || on(o.plugins) || on(o.apps) || (isObj(o.features) && (o.features.apps === true || o.features.plugins === true))
  try {
    return tomls.some((t) => {
      const doc: unknown = parseToml(t.replace(/^\uFEFF/, ''))
      if (!isObj(doc)) return true
      const profiles = doc.profiles === undefined ? {} : doc.profiles
      return brings(doc, agentsOff ? 'aihub-agents' : '') || !isObj(profiles) || Object.values(profiles).some((p) => !isObj(p) || brings(p))
    })
  } catch {
    return true
  }
}

/** Every change in this room is asked first, or it cannot change anything. Everything unknown = no.
 *  codexServers = codexHasServers() for the room's folder: a Codex helper runs with the same servers. */
export function asksFirst(
  room: Pick<CcRoom, 'engine' | 'permission' | 'rules' | 'allowedTools' | 'delegate' | 'helpers'>,
  codexServers: () => boolean
): boolean {
  try {
    // a Claude helper reads the person's Claude settings: their hooks run commands, their rules allow tools
    if (room.engine !== 'claude' && room.helpers?.includes('claude')) return false
    if (room.delegate !== undefined && room.delegate !== 'advice') return false
    if ((room.engine === 'codex' || room.helpers?.includes('codex')) && codexServers()) return false
    if (room.permission === 'read') return room.engine === 'claude' || room.engine === 'codex' || room.engine === 'antigravity'
    return room.engine === 'claude' && room.permission === 'ask' && !room.allowedTools.length && room.rules.every((r) => r.action === 'ask' || r.action === 'deny')
  } catch {
    return false
  }
}

// ---------- a message from the phone ----------

/** '' = it can be sent */
export function textProblem(text: string): string {
  if (!text.trim()) return PHONE_SAYS.empty
  if (text.length > PHONE_TEXT_MAX) return PHONE_SAYS.long
  // at the start of any line, also the full-width one
  return /(?:^|[\r\n\u0085\u2028\u2029])[\s\p{Cc}\p{Cf}]*[/\uff0f]/u.test(text) ? PHONE_SAYS.slash : ''
}

/** "@path" pulls the file into the message without a card, "@ path" does not (the wide forms of @ are treated alike). An
 *  address (a@b.c) stays. */
export const spaceAt = (text: string): string => text.replace(/(?<![A-Za-z0-9])[@\uff20\ufe6b](?![ \t\r\n]|$)/g, '$& ')

/** given to the CLI as the reason of a card (the PC's card shows it) */
export const PHONE_ASK = '폰에서 보낸 작업이라 매번 물어봐요.'
/** the to-do list, and looking up what a tool is called: nothing outside the conversation */
const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch'])
/** looking at files: which argument says where */
const READ_PATH: Record<string, string> = { Read: 'file_path', Glob: 'path', Grep: 'path', LS: 'path' }
const EDIT_PATH: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }

/**
 * Claude, phone run: must this call be asked whatever else would let it through (an allow rule, a 읽기만 room's free tools)?
 * Free: the to-do list, reading inside the work folder and, with edits = 파일 수정 자동 허용, changing files inside it.
 * inside = is this path really in the work folder, links followed? Not certain = no.
 */
export function phoneMustAsk(tool: string, input: Record<string, unknown>, edits: boolean, inside: (path: string) => boolean): boolean {
  if (TODO_TOOLS.has(tool)) return false
  const read = Object.hasOwn(READ_PATH, tool)
  const key = read ? READ_PATH[tool] : edits && Object.hasOwn(EDIT_PATH, tool) ? EDIT_PATH[tool] : undefined
  if (!key) return true
  const path = input[key]
  // Glob / Grep without a folder: the work folder. A pattern can lead out of it by itself.
  const wholeFolder = path === undefined && (tool === 'Glob' || tool === 'Grep')
  if (!wholeFolder && (typeof path !== 'string' || !path || path !== path.trim() || /^~|\0/.test(path) || !inside(path))) return true
  const { pattern } = input
  return tool === 'Glob' && (typeof pattern !== 'string' || /(?:^|[{,])\s*[~/\\]|\.\.|:/.test(pattern) || isAbsolute(pattern.trim()))
}

// ---------- CLAUDE.md before the message ----------

export interface Instruction {
  /** the folder it belongs to. A link may stand for that whole folder, not for anything from there down to the file */
  dir: string
  path: string
}
const LEAD_FILE_MAX = 20_000
/** of the finished text, with everything around the files */
export const LEAD_MAX = 40_000
const LEAD_HEAD = '사용자가 폰에서 보낸 요청이에요. 아래는 이 폴더에서 늘 따르는 지침 파일이에요("@ 경로"는 파일을 붙이지 않은 표시이니, 필요하면 읽으세요).'
const LEAD_CUT = '\n…(길어서 뒤는 뺐어요. 필요하면 파일을 읽으세요)'

/** The files Claude Code itself would read for this folder, the nearest first, the person's own right after the folder's. */
export function instructionPaths(cwd: string, home: string): Instruction[] {
  const at = (dir: string): Instruction[] => [join(dir, 'CLAUDE.local.md'), join(dir, 'CLAUDE.md'), join(dir, '.claude', 'CLAUDE.md')].map((path) => ({ dir, path }))
  const out = [...at(cwd), { dir: home, path: join(home, 'CLAUDE.md') }]
  const root = parse(cwd).root
  for (let dir = cwd, i = 0; dir !== root && dirname(dir) !== dir && i < 64; i++) {
    dir = dirname(dir)
    out.push(...at(dir))
  }
  const seen = new Set<string>()
  return out.filter(({ path }) => !seen.has(path.toLowerCase()) && !!seen.add(path.toLowerCase()))
}

/** '' = there is nothing to say. The nearest files get the room there is; they stand last, like in Claude Code. */
export function phoneLead(files: readonly (Instruction & { text: string })[]): string {
  let left = LEAD_MAX - LEAD_HEAD.length
  const parts: string[] = []
  for (const f of files) {
    const text = spaceAt(f.text.replace(/^\uFEFF/, '').trim())
    if (!text) continue
    const [open, close] = [`\n\n<instructions file="${spaceAt(f.path)}">\n`, '\n</instructions>']
    const max = Math.min(LEAD_FILE_MAX, left - open.length - close.length)
    if (max <= LEAD_CUT.length) break
    const part = `${open}${text.length > max ? text.slice(0, max - LEAD_CUT.length) + LEAD_CUT : text}${close}`
    left -= part.length
    parts.unshift(part)
  }
  return parts.length ? LEAD_HEAD + parts.join('') : ''
}

// ---------- cards ----------

export interface CardFacts {
  /** everything the answer is about can be seen on the phone */
  whole: boolean
  /** what the call asks for beside that, in words */
  notes: string[]
  /** absent = the − / + view says it */
  detail?: string
  /** the view with nothing left out, when the PC's card had to cut it */
  diff?: CcPermissionDiff
}

/** letters a phone can be shown of one call. A longer one is refused only: nobody reads that on a phone */
export const FULL_MAX = 200_000
/** a card with more than this is not sent along every few seconds: its beginning, and the rest once (PhoneCard.long) */
const INLINE_MAX = 6000
const START_MAX = 1500
const hunksSize = (hunks: string[][]): number => hunks.reduce((n, h) => h.reduce((m, l) => m + l.length + 1, n), 0)
/** Characters that draw nothing or turn the reading direction: what is read could be something else than what runs. */
// eslint-disable-next-line no-control-regex
const ODD_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]|\r(?!\n)/u
const odd = (v: unknown): boolean =>
  typeof v === 'string' ? ODD_RE.test(v) : !!v && typeof v === 'object' && Object.entries(v).some(([k, x]) => ODD_RE.test(k) || odd(x))

/** Everything else that draws nothing, or only looks like a space. In a text the page writes such a letter out as [U+200D] and a note counts them
 *  (the same could be typed as letters); a command or another call with one is refused only */
const UNSEEN_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\u2800\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/gu
const unseen = (v: unknown): number =>
  typeof v === 'string' ? (v.match(UNSEEN_RE)?.length ?? 0) : v && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + unseen(x), 0) : 0
/** a real one next to the same thing typed as letters: which is which could not be told */
const mixedUp = (v: unknown): boolean => unseen(v) > 0 && JSON.stringify(v).includes('[U+')
/** In a path nothing may hide at all: two names that look the same are two files */
const ODD_PATH_RE = /[\p{Default_Ignorable_Code_Point}\p{C}\p{Zl}\p{Zp}\u2800]|[^\S ]/u

/** what the phone's card says of each tool; a call with anything else in it is not whole */
const FIELDS: Record<string, readonly string[]> = {
  Bash: ['command', 'description', 'timeout', 'run_in_background'],
  PowerShell: ['command', 'description', 'timeout', 'run_in_background'],
  Write: ['file_path', 'content'],
  Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  MultiEdit: ['file_path', 'edits']
}
const EDIT_FIELDS = ['old_string', 'new_string', 'replace_all']
const onlyThese = (o: object, keys: readonly string[]): boolean => Object.entries(o).every(([k, v]) => keys.includes(k) || v === undefined || v === null || v === false)

/** A tool card, compared with the very call it stands for. request = the card as the PC shows it. */
export function toolFacts(tool: string, input: Record<string, unknown>, request: Pick<CcPermissionRequest, 'detail' | 'diff'>): CardFacts {
  const notes: string[] = []
  const fields = FIELDS[tool]
  if (!fields) {
    const all = JSON.stringify(input, null, 2)
    // (a notebook's cell: what it replaces or deletes is not in the call)
    return { whole: tool !== 'NotebookEdit' && all.length <= FULL_MAX && !odd(input) && !unseen(input), notes, detail: all.slice(0, FULL_MAX) }
  }
  const clean = onlyThese(input, fields) && !odd(input) && !mixedUp(input)
  const hidden = unseen(input)
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (input.run_in_background === true) notes.push('답변이 끝난 뒤에도 뒤에서 계속 도는 명령이에요.')
    if (typeof input.timeout === 'number') notes.push(`${input.timeout / 1000}초 안에 끝나지 않으면 멈춰요.`)
    const { command } = input
    const fits = typeof command === 'string' && command.length <= FULL_MAX
    return { whole: clean && !hidden && fits && !!command.trim(), notes, detail: fits ? command : request.detail }
  }
  const edits = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? (input.edits as unknown[]) : []) : [input]
  const nth = (i: number): string => (edits.length > 1 ? `${i + 1}번째 수정: ` : '')
  edits.forEach((e, i) => {
    if (e && (e as { replace_all?: unknown }).replace_all === true) notes.push(`${nth(i)}같은 글이 있는 곳을 모두 바꿔요.`)
  })
  const known = tool !== 'MultiEdit' || edits.every((e) => !!e && typeof e === 'object' && onlyThese(e, EDIT_FIELDS))
  const facts = request.diff ? diffFactsOf(request.diff) : null
  facts?.endings.forEach((e, i) => e && notes.push(`${nth(i)}줄바꿈: ${e}`))
  if (hidden) notes.push(`눈에 안 보이는 글자가 ${hidden}개 있어요. [U+…] 로 보여 드려요.`)
  if (facts?.noLastNewline) notes.push('파일 끝에 줄바꿈이 없어요.')
  if (facts?.crlf) notes.push('줄바꿈이 Windows 방식(CRLF)이에요.')
  if (facts?.from) notes.push(`${facts.from}번째 줄부터 글이 바뀌어요.`)
  if (facts?.mixed || typeof input.file_path !== 'string' || ODD_PATH_RE.test(input.file_path)) return { whole: false, notes }
  if (facts?.whole) return { whole: clean && known, notes }
  // cut on the PC's card (it has the file one click away): the phone gets every line
  if (request.diff && facts?.full && hunksSize(facts.full) <= FULL_MAX) {
    const { path, created } = request.diff
    return { whole: clean && known, notes, diff: { path, ...(created ? { created } : {}), hunks: facts.full } }
  }
  return { whole: false, notes, ...(request.diff ? {} : { detail: request.detail }) }
}

export const questionFacts = (raw: unknown, card: AskCard): CardFacts => ({ whole: questionsWhole(raw, card) && !odd(raw) && !mixedUp(raw), notes: [] })

export function planFacts(input: Record<string, unknown>): CardFacts {
  // older programs: commands the plan wants to be allowed with it
  const asks = Array.isArray(input.allowedPrompts) ? input.allowedPrompts : []
  return {
    whole: planWhole(input) && !odd(planText(input)) && !odd(asks) && !mixedUp([planText(input), asks]),
    notes: asks.length ? [`계획이 함께 부탁한 것: ${JSON.stringify(asks)}`] : []
  }
}

/** the first lines, about START_MAX letters */
function startOf(hunks: string[][]): string[][] {
  const out: string[] = []
  let left = START_MAX
  for (const l of hunks[0] ?? []) {
    if (left <= 0) break
    out.push(l.slice(0, left))
    left -= l.length + 1
  }
  return [out]
}

const TOOL_KO: Record<string, string> = { Bash: '명령 실행(Bash)', PowerShell: '명령 실행(PowerShell)', Write: '파일 쓰기', Edit: '파일 수정', MultiEdit: '파일 수정', NotebookEdit: '노트북 수정', WebFetch: '웹 페이지 읽기', WebSearch: '웹 검색', Task: '하위 작업', Agent: '하위 작업' }

/** closed = the room changes things without asking and the PC's switch is off · mine = the run may be answered from a phone ·
 *  changed = the room's folder, permission or helpers are not the run's any more · outside = a command of an outside program that is always asked ·
 *  all = also the rest of a long one */
export function phoneCard(
  request: CcPermissionRequest,
  facts: CardFacts | null,
  may: { closed: boolean; mine: boolean; changed?: boolean; outside?: boolean },
  all = false
): PhoneCard {
  const kind = request.kind ?? 'tool'
  const external = kind === 'external' || !!may.outside || request.toolName.startsWith('mcp__')
  const whole = !!facts?.whole && kind !== 'external'
  const why = external ? PHONE_SAYS.external : may.closed ? PHONE_SAYS.closed : !may.mine ? PHONE_SAYS.pcRun : may.changed ? PHONE_SAYS.changed : !whole ? PHONE_SAYS.cut : ''
  const tool = TOOL_KO[request.toolName] ?? request.toolName
  const title = kind === 'tool' ? [tool, request.summary].filter(Boolean).join(' · ') : request.summary
  const { detail } = facts ?? {}
  const diff = facts?.diff ?? request.diff
  const long = kind === 'tool' && !all && (detail !== undefined ? detail.length : diff ? hunksSize(diff.hunks) : 0) > INLINE_MAX
  return {
    requestId: request.requestId,
    kind,
    title,
    ...(kind === 'tool' && detail !== undefined ? { detail: long ? detail.slice(0, START_MAX) : detail } : {}),
    ...(kind === 'tool' && diff && detail === undefined ? { diff: long ? { ...diff, hunks: startOf(diff.hunks) } : diff } : {}),
    ...(long ? { long } : {}),
    ...(request.plan !== undefined ? { plan: request.plan } : {}),
    ...(request.questions ? { questions: request.questions } : {}),
    cautions: [...(request.explain ?? []).filter((n) => n.caution).map((n) => n.text), ...(facts?.notes ?? [])],
    whole,
    canAllow: !why,
    ...(why ? { why } : {})
  }
}

// ---------- the conversation ----------

const MESSAGE_MAX = 20_000

/** the last part of a folder's path */
export const folderName = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).pop() ?? ''

/** An answer as plain text: drawings and pictures are only counted, everything else (also HTML) stays as it was written. */
export function plainText(text: string): { text: string; hidden: number } {
  let hidden = 0
  const gone = (): string => (hidden++, '')
  const out = text
    .replace(/^[ \t]*(`{3,}|~{3,})[ \t]*(?:mermaid|aihub-chart)\b[^\n]*\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|$(?![\s\S]))/gm, gone)
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, gone)
    .replace(/data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+/gi, gone)
    .trim()
  return { text: out.length > MESSAGE_MAX ? `${out.slice(0, MESSAGE_MAX)}\n${PHONE_SAYS.more}` : out, hidden }
}

/** the app's lines that are the same words every time */
const PLAIN_NOTES: ReadonlySet<string> = new Set([phoneSentLine('claude'), phoneSentLine('codex'), PHONE_NOT_SENT, '중지했어요.'])

/** Only these few fields ever leave the PC. null = nothing to show */
export function phoneMessage(m: CcMessage): PhoneMessage | null {
  if (m.role === 'tool' || m.role === 'log') return null
  // the app's own lines may hold whole paths and what a program printed: a phone gets one of these fixed ones
  if (m.role !== 'user' && m.role !== 'assistant') {
    const text = m.role === 'error' ? PHONE_SAYS.error : m.review || m.unityCheck ? PHONE_SAYS.pcCard : PLAIN_NOTES.has(m.text) ? m.text : PHONE_SAYS.note
    return { id: m.id, kind: 'note', text, at: m.createdAt }
  }
  const { text, hidden } = plainText(m.text)
  const mine = m.role === 'user' ? (m.attachments ?? []) : []
  const files = mine.map((a) => ({ name: a.name.replace(/[\p{Cc}\p{Cf}]+/gu, '').slice(0, 100), kind: a.kind }))
  const all = hidden + (m.attachments?.length ?? 0) - files.length + (m.images?.length ?? 0)
  if (!text && !all && !files.length) return null
  return { id: m.id, kind: m.role === 'user' ? 'me' : 'ai', text, at: m.createdAt, ...(files.length ? { files } : {}), ...(all ? { hidden: all } : {}) }
}

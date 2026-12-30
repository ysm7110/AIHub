// [cc] 질문 카드 (AskUserQuestion) and 계획 카드 (ExitPlanMode): checking what the CLI sends and what the user
// answers. No Electron imports. Shapes follow the installed SDK (sdk-tools.d.ts AskUserQuestionInput /
// AskUserQuestionOutput): 1-4 questions, 2-4 options each, answers = { [question text]: answer }, a multi-select
// answer is its labels joined with ", ".
import { CC_PLAN_TEXT_MAX, CC_QUESTION_ANSWER_MAX, type CcPermission, type CcQuestion } from '../../shared/ipc'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const one = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export interface AskCard {
  /** what the card shows */
  questions: CcQuestion[]
  /** the CLI's own question texts, same order: the answers go back under these exact keys */
  keys: string[]
}

/** The questions of an AskUserQuestion call, or null when they are not what the SDK defines. */
export function cleanQuestions(raw: unknown): AskCard | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) return null
  const questions: CcQuestion[] = []
  const keys: string[] = []
  for (const v of raw) {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const key = str(o.question)
    const question = one(key, 600)
    if (!question || keys.includes(key) || questions.some((q) => q.question === question)) return null
    if (!Array.isArray(o.options) || o.options.length < 2 || o.options.length > 4) return null
    const options: CcQuestion['options'] = []
    for (const ov of o.options) {
      const oo = (ov && typeof ov === 'object' ? ov : {}) as Record<string, unknown>
      const label = one(str(oo.label), 120)
      if (!label || options.some((x) => x.label === label)) return null
      options.push({ label, description: one(str(oo.description), 400) })
    }
    questions.push({ question, header: one(str(o.header), 40), multiSelect: o.multiSelect === true, options })
    keys.push(key)
  }
  return { questions, keys }
}

/**
 * The user's answers from the card (keyed by the question text the card showed) -> answers for the CLI (keyed by
 * its own question text). A string result = why they cannot be used (Korean).
 */
export function checkAnswers(card: AskCard, raw: unknown): Record<string, string> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '잘못된 답이에요.'
  const given = raw as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const [i, q] of card.questions.entries()) {
    const v = given[q.question]
    const text = typeof v === 'string' ? v.trim() : ''
    if (!text) return '아직 답하지 않은 질문이 있어요.'
    if (text.length > CC_QUESTION_ANSWER_MAX) return `답은 ${CC_QUESTION_ANSWER_MAX}자까지 적을 수 있어요.`
    out[card.keys[i]] = text
  }
  return out
}

/** Does the card show every word of the questions as they were asked? (for a phone, which may only answer what it sees whole) */
export function questionsWhole(raw: unknown, card: AskCard): boolean {
  const same = (v: unknown, shown: string): boolean => (v === undefined ? '' : typeof v === 'string' ? one(v, Infinity) : null) === shown
  const only = (o: object, keys: string[]): boolean => Object.entries(o).every(([k, v]) => keys.includes(k) || v === undefined || v === null || v === '')
  if (!Array.isArray(raw) || raw.length !== card.questions.length) return false
  return card.questions.every((q, i) => {
    const o = raw[i] as Record<string, unknown>
    const opts = o.options as Record<string, unknown>[]
    return (
      only(o, ['question', 'header', 'multiSelect', 'options']) &&
      same(o.question, q.question) &&
      same(o.header, q.header) &&
      opts.length === q.options.length &&
      // (an option's "preview" is not on the card)
      q.options.every((s, j) => only(opts[j], ['label', 'description']) && same(opts[j].label, s.label) && same(opts[j].description, s.description))
    )
  })
}

/** Is the whole plan on the card? (false also when there was none) */
export const planWhole = (input: Record<string, unknown>): boolean => {
  const plan = str(input.plan).trim()
  return !!plan && planText(input) === plan
}

/** The plan of an ExitPlanMode call as shown on the card. */
export function planText(input: Record<string, unknown>): string {
  const plan = str(input.plan).trim()
  if (!plan) return '(계획 내용을 받지 못했어요. 계획을 글로 다시 보여 달라고 말해 주세요.)'
  return plan.length > CC_PLAN_TEXT_MAX ? `${plan.slice(0, CC_PLAN_TEXT_MAX)}\n\n…(계획이 길어서 여기까지만 보여 줘요)` : plan
}

/**
 * Permission mode a run goes on in after its plan was approved: the room's own level, never more.
 * edit = 파일 수정 자동 허용, everything else = every step is asked (a 읽기만 room keeps its write tools switched off).
 */
export function modeAfterPlan(permission: CcPermission): 'default' | 'acceptEdits' {
  return permission === 'edit' ? 'acceptEdits' : 'default'
}

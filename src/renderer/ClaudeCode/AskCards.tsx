// [cc] Cards where Claude waits for the person in the room (not a tool approval):
//  - QuestionCard: Claude asks (AskUserQuestion: 1-4 questions, 2-4 choices each, several choices when the
//    question allows it, or the user's own words). The answers go back through cc:answerQuestion.
//  - PlanCard (계획 먼저 받기): Claude shows its plan and has changed nothing yet. [이대로 진행] lets the run go on
//    under the room's own permission level (not "allow everything"); [고칠 점 말하기] sends the user's words
//    and Claude makes a new plan.
// Both are answered here only: notifications and the mini window just lead to the room.
import { useState } from 'react'
import { CircleHelp, ListChecks, MessageSquare, Play } from 'lucide-react'
import { CC_QUESTION_ANSWER_MAX, type CcPermissionRequest, type CcQuestion } from '../../shared/ipc'
import { Ic } from './icons'
import { MarkdownText } from './Messages'

type Result = { ok: boolean; error?: string }
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

interface Pick {
  /** chosen option labels (one for a single-choice question) */
  labels: string[]
  /** 직접 입력 is switched on */
  own: boolean
  text: string
}
const emptyPick = (): Pick => ({ labels: [], own: false, text: '' })

/** One answer string, as the SDK defines it: the label, several labels joined with ", ", or the user's own words. */
function answerOf(q: CcQuestion, p: Pick): string {
  const own = p.own ? p.text.trim() : ''
  if (!q.multiSelect) return own || p.labels[0] || ''
  return [...p.labels, own].filter(Boolean).join(', ')
}

interface QuestionProps {
  req: CcPermissionRequest
  onAnswer: (answers: Record<string, string>) => Promise<Result>
  /** 답하지 않고 넘기기 */
  onSkip: () => void
}

export function QuestionCard({ req, onAnswer, onSkip }: QuestionProps): React.JSX.Element {
  const questions = req.questions ?? []
  const [picks, setPicks] = useState<Pick[]>(() => questions.map(emptyPick))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (i: number, fn: (p: Pick) => Pick): void => setPicks((all) => all.map((p, k) => (k === i ? fn(p) : p)))
  const answers = questions.map((q, i) => answerOf(q, picks[i] ?? emptyPick()))
  const ready = questions.length > 0 && answers.every(Boolean)

  const choose = (i: number, q: CcQuestion, label: string): void =>
    set(i, (p) =>
      q.multiSelect
        ? { ...p, labels: p.labels.includes(label) ? p.labels.filter((l) => l !== label) : [...p.labels, label] }
        : { ...p, labels: [label], own: false }
    )
  const submit = async (): Promise<void> => {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await onAnswer(Object.fromEntries(questions.map((q, i) => [q.question, answers[i]])))
      if (!r.ok) setError(r.error ?? '답을 보내지 못했어요.')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cc-perm-card cc-ask-card" role="group" aria-label="Claude 의 질문">
      <div className="cc-perm-title">
        <Ic icon={CircleHelp} className="lead" />
        Claude 가 물어봐요. 답을 고르면 이어서 진행해요
      </div>
      {questions.map((q, i) => {
        const p = picks[i] ?? emptyPick()
        return (
          <div key={i} className="cc-ask-q" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
            <div className="cc-ask-text">
              {q.header && <span className="cc-ask-head">{q.header}</span>}
              {q.question}
              {q.multiSelect && <small> (여러 개 고를 수 있어요)</small>}
            </div>
            <div className="cc-ask-opts">
              {q.options.map((o) => {
                const on = p.labels.includes(o.label) && (q.multiSelect || !p.own)
                return (
                  <button
                    key={o.label}
                    className={`cc-ask-opt${on ? ' on' : ''}`}
                    role={q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={on}
                    disabled={busy}
                    onClick={() => choose(i, q, o.label)}
                  >
                    <b>{o.label}</b>
                    {o.description && <small>{o.description}</small>}
                  </button>
                )
              })}
              <button
                className={`cc-ask-opt${p.own ? ' on' : ''}`}
                role={q.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={p.own}
                disabled={busy}
                onClick={() => set(i, (x) => ({ ...x, own: !x.own, labels: q.multiSelect || x.own ? x.labels : [] }))}
              >
                <b>직접 입력</b>
                <small>고를 것이 없으면 내 말로 적어요</small>
              </button>
            </div>
            {p.own && (
              <input
                className="cx-input cc-ask-own"
                value={p.text}
                maxLength={CC_QUESTION_ANSWER_MAX}
                placeholder="여기에 답을 적어 주세요"
                aria-label="직접 입력한 답"
                autoFocus
                disabled={busy}
                onChange={(e) => set(i, (x) => ({ ...x, text: e.target.value }))}
                onKeyDown={(e) => {
                  // Korean IME: Enter while composing only finishes the syllable
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void submit()
                  }
                }}
              />
            )}
          </div>
        )
      })}
      {error && <div className="cc-revert-err">{error}</div>}
      <div className="cc-perm-actions">
        <button className="cx-btn primary" disabled={!ready || busy} onClick={() => void submit()}>
          {busy ? '보내는 중…' : questions.length > 1 ? '이 답들로 보내기' : '이 답으로 보내기'}
        </button>
        <button
          className="cx-btn"
          disabled={busy}
          title="답하지 않고 넘겨요. Claude 가 가장 무난한 쪽으로 정해서 진행하고, 무엇을 가정했는지 알려 줘요"
          onClick={onSkip}
        >
          답하지 않고 넘기기
        </button>
      </div>
      <div className="cc-perm-hint">
        <Ic icon={MessageSquare} className="lead" />
        아래 입력창에 메시지를 보내도 돼요. 그 메시지가 답으로 전해져요.
      </div>
    </div>
  )
}

interface PlanProps {
  req: CcPermissionRequest
  /** what [이대로 진행] leads to, e.g. "매번 묻기" (the room's own permission level) */
  levelLabel: string
  onProceed: () => void
  /** send what should be changed; Claude makes a new plan */
  onRevise: (text: string) => Promise<Result>
  onRefuse: () => void
  /** 계획 검토 (Codex) shown in the card; fill = put a text into the 고칠 점 box (the person sends it) */
  review?: (fill: (text: string) => void) => React.ReactNode
}

export function PlanCard({ req, levelLabel, onProceed, onRevise, onRefuse, review }: PlanProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revise = async (): Promise<void> => {
    const t = text.trim()
    if (!t || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await onRevise(t)
      if (!r.ok) setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-perm-card cc-plan-card" role="group" aria-label="Claude 의 계획">
      <div className="cc-perm-title">
        <Ic icon={ListChecks} className="lead" />
        Claude 가 계획을 세웠어요. 아직 아무것도 바꾸지 않았어요
      </div>
      <div className="cc-plan-body">
        <MarkdownText text={req.plan ?? ''} streaming={false} />
      </div>
      {review?.((t) => {
        // keep what the person already wrote: the review text goes after it (not twice)
        setText((cur) => (cur.includes(t) ? cur : cur.trim() ? `${cur.trim()}\n\n${t}` : t))
        setOpen(true)
      })}
      <div className="cc-perm-actions">
        <button className="cx-btn primary" disabled={busy} onClick={onProceed}>
          <Ic icon={Play} />
          이대로 진행
        </button>
        <button className={`cx-btn${open ? ' on' : ''}`} disabled={busy} onClick={() => setOpen((v) => !v)}>
          고칠 점 말하기
        </button>
        <button
          className="cx-btn"
          disabled={busy}
          title="이 계획대로 하지 않아요. Claude 는 파일을 바꾸지 않고, 무엇을 바꾸면 좋을지 다시 물어봐요"
          onClick={onRefuse}
        >
          진행하지 않기
        </button>
      </div>
      {open && (
        <div className="cc-plan-revise">
          <textarea
            className="cx-input"
            rows={text.length > 200 ? 8 : 3}
            value={text}
            autoFocus
            placeholder="계획에서 바꾸고 싶은 점을 적어 주세요 (Enter 보내기 · Shift+Enter 줄바꿈)"
            aria-label="계획에서 고칠 점"
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void revise()
              }
            }}
          />
          <button className="cx-btn primary" disabled={busy || !text.trim()} onClick={() => void revise()}>
            {busy ? '보내는 중…' : '계획 고쳐 달라고 보내기'}
          </button>
        </div>
      )}
      {error && <div className="cc-revert-err">{error}</div>}
      <div className="cc-perm-hint">
        [이대로 진행]은 "전부 허용"이 아니에요. 진행한 뒤에도 이 방의 권한 단계({levelLabel})와 승인 규칙대로, 필요한
        곳에서는 승인 카드로 다시 물어봐요.
      </div>
    </div>
  )
}

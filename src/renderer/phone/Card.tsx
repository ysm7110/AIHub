// [phone] One card: what is asked, readable to the last letter, and the answer.
//  - [이번만 허락] / [계획 진행] wake up only after everything was on the screen (at once when it all fits).
//  - A long card arrives with its beginning only; the rest is fetched once, and nothing can be allowed before it is here.
//  - Long lines wrap: nothing may hide to the right of the screen. Invisible characters are written out.
//  - The parent gives this component a key made of the whole card, so another card is a new component. Its buttons
//    sleep for a moment, so a tap meant for the card before does not land on it.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CcQuestion } from '../../shared/ipc/cc'
import type { PhoneAnswerReq, PhoneCard } from '../../shared/phoneApi'
import { call } from './api'
import { fill, showHidden } from './core'
import { picksOf, setPicks, type Pick } from './memory'
import text from './text.json'

const t = text.card
const SLEEP_MS = 800
const ANSWER_MAX = 2000
const NO_PICK: Pick = { labels: [], own: false, text: '' }

/** The very letters, with tabs and spaces at the end of a line made visible */
function Exact({ value }: { value: string }): React.JSX.Element {
  return (
    <>
      {showHidden(value)
        .split(/(\t+|(?<! ) +(?=\r?\n|$))/)
        .map((s, i) => (i % 2 ? <span key={i} className="gap">{s}</span> : s))}
    </>
  )
}

/** Same shape as the PC's card: one label, several joined with ", ", or the person's own words */
function answerOf(q: CcQuestion, p: Pick): string {
  const own = p.own ? p.text.trim() : ''
  if (p.own && !own) return '' // 직접 쓰기 is on and still empty: not an answer yet
  if (!q.multiSelect) return own || p.labels[0] || ''
  return [...p.labels, own].filter(Boolean).join(', ')
}

interface Props {
  id: string
  card: PhoneCard
  /** where all of a long card is: ?id=…&run=…&request=… */
  query: string
  count: number
  /** an answer is on its way or unresolved */
  busy: boolean
  onAnswer: (a: { decision: PhoneAnswerReq['decision']; answers?: PhoneAnswerReq['answers']; seal?: string }, done: string) => void
}

export function Card({ id, card, query, count, busy, onAnswer }: Props): React.JSX.Element {
  const body = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const [awake, setAwake] = useState(false)
  const [all, setAll] = useState<PhoneCard | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  const { long } = card
  const ready = !long || !!all
  const isReady = useRef(ready)
  isReady.current = ready
  useEffect(() => {
    if (!long) return
    const stop = new AbortController()
    setFailed(false)
    call<PhoneCard>('GET /api/card', { query, signal: stop.signal }).then(
      (c) => !stop.signal.aborted && setAll(c),
      () => !stop.signal.aborted && setFailed(true)
    )
    return () => stop.abort()
  }, [long, query, tries])
  const { detail, diff } = all ?? card
  const look = (): void => {
    const b = body.current
    if (b && isReady.current && b.clientHeight > 0 && b.scrollTop + b.clientHeight >= b.scrollHeight - 4) setSeen(true)
  }
  useLayoutEffect(() => {
    look()
    const o = new ResizeObserver(look)
    o.observe(body.current!)
    o.observe(inner.current!)
    return () => o.disconnect()
  }, [ready])
  useEffect(() => {
    const timer = setTimeout(() => setAwake(true), SLEEP_MS)
    return () => clearTimeout(timer)
  }, [])

  const question = card.kind === 'question'
  const may = card.canAllow && card.whole
  const questions = card.questions ?? []
  const saved = picksOf(id)
  // only choices that are really on this card
  const picks = questions.map((q, i) => {
    const p = saved[i] ?? NO_PICK
    return { ...p, labels: p.labels.filter((l) => q.options.some((o) => o.label === l)) }
  })
  const answers = questions.map((q, i) => answerOf(q, picks[i]))
  const answered = questions.length > 0 && answers.every(Boolean)
  const change = (i: number, p: Pick): void => setPicks(id, picks.map((x, k) => (k === i ? p : x)))
  const choose = (i: number, q: CcQuestion, label: string): void => {
    const p = picks[i]
    if (!q.multiSelect) change(i, { ...p, labels: [label], own: false })
    else change(i, { ...p, labels: p.labels.includes(label) ? p.labels.filter((l) => l !== label) : [...p.labels, label] })
  }

  const still = busy || !awake
  const allow = (): void =>
    question
      ? onAnswer({ decision: 'allow', answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]])) }, text.op.done.answer)
      : onAnswer({ decision: 'allow', ...(all?.seal ? { seal: all.seal } : {}) }, text.op.done.allow)

  return (
    <section className="card" aria-label={t[card.kind]}>
      <header>
        <span className="card-head">
          <CardIcon kind={card.kind} />
          <b>{t[card.kind]}</b>
        </span>
        {count > 1 && <small>{fill(t.count, count)}</small>}
      </header>
      <div className="card-body" ref={body} onScroll={look} tabIndex={0}>
        <div ref={inner}>
          {/* a question and a plan say it themselves below */}
          {card.title && !question && card.kind !== 'plan' && <p className="card-title">{showHidden(card.title)}</p>}
          {card.cautions.map((c, i) => (
            <p key={i} className="caution">
              {showHidden(c)}
            </p>
          ))}
          {detail && <pre className="code wrap"><Exact value={detail} /></pre>}
          {diff && (
            <div className="diff">
              <p>
                {diff.created && <span className="mark">{t.created}</span>} {showHidden(diff.path)}
              </p>
              {diff.hunks.map((h, i) => (
                <Fragment key={i}>
                  {diff.hunks.length > 1 && <p className="dim">{fill(t.nth, i + 1)}</p>}
                  <pre className="code wrap">
                    {h.map((line, k) => (
                      <span key={k} className={line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : ''}>
                        {line[0] ?? ' '}<Exact value={line.slice(1)} />
                      </span>
                    ))}
                  </pre>
                </Fragment>
              ))}
            </div>
          )}
          {card.plan && <div className="plan">{showHidden(card.plan)}</div>}
          {questions.map((q, i) => {
            const p = picks[i]
            const role = q.multiSelect ? 'checkbox' : 'radio'
            return (
              <div key={i} className="question" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
                <p>
                  {q.header && <span className="mark">{q.header}</span>} {showHidden(q.question)}
                  {q.multiSelect && <small> ({t.multi})</small>}
                </p>
                {q.options.map((o) => {
                  const on = p.labels.includes(o.label) && (q.multiSelect || !p.own)
                  return (
                    <button key={o.label} className={`option ${role}`} role={role} aria-checked={on} disabled={still || !may} onClick={() => choose(i, q, o.label)}>
                      <span>
                        <b>{showHidden(o.label)}</b>
                        {o.description && <small>{showHidden(o.description)}</small>}
                      </span>
                    </button>
                  )
                })}
                <button className={`option ${role}`} role={role} aria-checked={p.own} disabled={still || !may} onClick={() => change(i, { ...p, own: q.multiSelect ? !p.own : true, labels: q.multiSelect ? p.labels : [] })}>
                  <b>{t.own}</b>
                </button>
                {p.own && (
                  <textarea
                    className="field"
                    rows={2}
                    maxLength={ANSWER_MAX}
                    value={p.text}
                    readOnly={busy}
                    placeholder={t.ownPlaceholder}
                    aria-label={t.own}
                    onChange={(e) => change(i, { ...p, text: e.target.value })}
                  />
                )}
              </div>
            )
          })}
          {!ready && (
            <p className={failed ? 'bad' : 'dim'} role="status">
              {failed ? t.loadFailed : t.loading}
            </p>
          )}
          {!ready && failed && (
            <button className="btn" onClick={() => setTries(tries + 1)}>
              {text.retry}
            </button>
          )}
          {!card.whole && <p className="caution">{t.cut}</p>}
        </div>
      </div>
      <footer>
        {!may ? (
          <p className="dim">{card.why || t.noAllow}</p>
        ) : (
          !question && ready && !seen && <p className="hint">{t.scroll}</p>
        )}
        <div className="row">
          <button className="btn deny" disabled={still} onClick={() => onAnswer({ decision: 'deny' }, text.op.done.deny)}>
            {question ? t.skip : card.kind === 'plan' ? t.noProceed : t.deny}
          </button>
          {may && (
            <button className="btn primary" disabled={still || (question ? !answered : !seen)} onClick={allow}>
              {question ? t.answer : card.kind === 'plan' ? t.proceed : t.allow}
            </button>
          )}
        </div>
      </footer>
    </section>
  )
}

/** What kind of card this is, before its title. */
function CardIcon({ kind }: { kind: PhoneCard['kind'] }): React.JSX.Element {
  return (
    <svg className="card-ico" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === 'tool' && (
        <>
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <path d="m5 6.5 2 1.75L5 10M8.5 10H11" />
        </>
      )}
      {kind === 'question' && (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="M6.2 6.2a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.5h.01" />
        </>
      )}
      {kind === 'plan' && (
        <>
          <rect x="3" y="2" width="10" height="12" rx="1.8" />
          <path d="M5.5 5.5h5M5.5 8.5h5M5.5 11.5h3" />
        </>
      )}
      {kind === 'external' && <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9v3a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 3 12V6a1.5 1.5 0 0 1 1.5-1.5H7" />}
    </svg>
  )
}

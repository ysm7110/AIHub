// [phone] 방 하나: recent messages, the answer being written, the open card, the input, [중지].
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PHONE_FILES_MAX, PHONE_TEXT_MAX, type PhoneMessage, type PhoneRoom, type PhoneRoomView } from '../../shared/phoneApi'
import { barOf, call, codeOf, messageOf } from './api'
import { Card } from './Card'
import { fill, mergeMessages } from './core'
import { FileChips, SentFiles } from './FileChips'
import { filesOf, pickFiles } from './files'
import { again, confirmAndGo, draftOf, giveUp, noticeOf, opOf, setDraft, setNotice, start, useMemory, type Op } from './memory'
import { Plain, Rich } from './Plain'
import { StateLabel } from './Rooms'
import text from './text.json'
import { usePoll } from './usePoll'

const t = text.room
const NEAR_PX = 60
const INPUT_MAX_PX = 140
const NOTICE_MS = 4000
/** letters left from which the count is shown */
const LEFT_SHOWN = 500

/** one per tap */
const newOnceId = (): string => crypto.randomUUID()

interface Props {
  first: PhoneRoom
  reread: React.RefObject<() => void>
  onSignedOut: () => void
}

export function Room({ first, reread, onSignedOut }: Props): React.JSX.Element {
  useMemory()
  const id = first.id
  const [view, setView] = useState<PhoneRoomView | null>(null)
  const [messages, setMessages] = useState<PhoneMessage[]>([])
  const [problem, setProblem] = useState<{ gone: boolean; message: string } | null>(null)
  const poll = usePoll(
    (signal) => call<PhoneRoomView>('GET /api/room', { query: `?id=${encodeURIComponent(id)}`, signal }),
    (v) => {
      setView(v)
      setMessages((old) => mergeMessages(old, v))
      setProblem(null)
    },
    (e) => {
      const code = codeOf(e)
      if (code === 'login') onSignedOut()
      else setProblem({ gone: code !== 'offline' && code !== 'failed', message: view ? barOf(e) : messageOf(e) })
    }
  )
  reread.current = poll

  const room = view?.room ?? first
  const op = opOf(id)
  const stopOp = opOf(id, true)
  const notice = noticeOf(id)
  useEffect(() => {
    if (!notice || notice.bad) return
    const timer = setTimeout(() => setNotice(id), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [id, notice])

  // ---- which card: the one being read stays until it is gone, whatever else arrives
  const runId = view?.runId ?? ''
  const cards = view?.cards ?? []
  const reading = useRef({ request: '', key: '' })
  const card = cards.find((c) => c.requestId === reading.current.request) ?? cards[0]
  const cardKey = card ? JSON.stringify([runId, card.requestId, card.kind, card.title, card.detail, card.diff, card.plan, card.questions, card.cautions, card.long, card.whole, card.canAllow, card.why]) : ''
  const [swapped, setSwapped] = useState({ key: '', text: '' })
  const answeredHere = useRef('')
  useEffect(() => {
    const before = reading.current
    if (before.key === cardKey) return
    const request = card?.requestId ?? ''
    reading.current = { request, key: cardKey }
    const tell = before.key && cardKey && answeredHere.current !== before.request
    setSwapped(tell ? { key: cardKey, text: before.request === request ? text.card.edited : text.card.changed } : { key: '', text: '' })
  }, [card, cardKey])

  // ---- scrolling: follow the end only while the person is at the end
  const list = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const box = useRef('')
  const [away, setAway] = useState(false)
  const [fresh, setFresh] = useState(false)
  const toEnd = (): void => {
    const l = list.current
    if (l) l.scrollTop = l.scrollHeight
  }
  const sizeOf = (l: HTMLElement): string => `${l.clientHeight} ${l.scrollHeight}`
  const onScroll = (): void => {
    const l = list.current!
    // the height just changed: the observer below puts the text right first, this was not the person scrolling away
    if (atEnd.current && box.current !== sizeOf(l)) return
    atEnd.current = l.scrollHeight - l.scrollTop - l.clientHeight < NEAR_PX
    setAway(!atEnd.current)
    if (atEnd.current) setFresh(false)
  }
  const last = messages[messages.length - 1]?.id
  const live = view?.live ?? ''
  useLayoutEffect(() => {
    if (atEnd.current) toEnd()
    else setFresh(true)
  }, [last, live])
  const loaded = !!view
  useLayoutEffect(() => {
    if (!loaded) return
    // the keyboard, a card or a long word changed the height
    const o = new ResizeObserver(() => {
      if (atEnd.current) toEnd()
      if (list.current) box.current = sizeOf(list.current)
    })
    o.observe(list.current!)
    o.observe(inner.current!)
    return () => o.disconnect()
  }, [loaded])

  // ---- input
  const draft = draftOf(id)
  const files = filesOf(id)
  // one that is on its way or failed is never left out silently
  const filesOk = files.every((f) => f.state === 'ready')
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, INPUT_MAX_PX)}px`
  }, [draft, loaded, card])
  const send = (): void => {
    const body = draft.trim()
    if ((!body && !files.length) || !filesOk || op || !view?.canSend) return
    atEnd.current = true
    start({ kind: 'send', req: { onceId: newOnceId(), roomId: id, text: body, ...(files.length ? { files: files.map((f) => f.id) } : {}) } })
  }

  const head = (
    <header className="head">
      <button className="btn quiet back" aria-label={t.back} onClick={() => history.back()}>
        <span aria-hidden="true" />
      </button>
      <div className="head-name">
        <h1 className="cut">{room.name}</h1>
        <p>
          <StateLabel state={room.state} />
          <span className="cut">
            {text.engine[room.engine]} · {room.folder}
          </span>
        </p>
      </div>
      {view?.runId && (
        <button
          className="btn stop"
          disabled={!!stopOp || room.state === 'stopping'}
          onClick={() => start({ kind: 'stop', req: { onceId: newOnceId(), roomId: id, runId } })}
        >
          {stopOp?.phase === 'going' ? t.stopSending : room.state === 'stopping' ? text.state.stopping : t.stop}
        </button>
      )}
    </header>
  )
  if (!view || problem?.gone)
    return (
      <main className="screen">
        {head}
        <div className="fill center">
          <p className={problem ? '' : 'dim'} role="status">
            {problem ? problem.message || t.gone : text.loading}
          </p>
          {problem && (
            <button className="btn" onClick={problem.gone ? () => history.back() : poll}>
              {problem.gone ? t.back : text.retry}
            </button>
          )}
        </div>
      </main>
    )

  const left = PHONE_TEXT_MAX - draft.length
  return (
    <main className={`screen${card ? ' with-card' : ''}`}>
      {head}
      {problem && (
        <p className="bar bad" role="alert">
          {problem.message}
        </p>
      )}
      <div className="talk">
        <div className="messages" ref={list} onScroll={onScroll}>
          <div ref={inner}>
            {view.more && <p className="note">{t.more}</p>}
            {!messages.length && !live && <p className="note">{t.empty}</p>}
            {messages.map((m) => (
              <Message key={m.id} m={m} who={text.engine[room.engine]} />
            ))}
            {live && (
              <article className="msg ai">
                <h2>
                  {text.engine[room.engine]} <span className="state working">{t.live}</span>
                </h2>
                <Rich value={live} />
              </article>
            )}
          </div>
        </div>
        {away && (
          <button
            className={`btn down${fresh ? ' primary' : ''}`}
            onClick={() => {
              atEnd.current = true
              toEnd()
            }}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />
            </svg>
            {fresh ? t.downNew : t.down}
          </button>
        )}
      </div>
      {notice && (
        <div className={`bar${notice.bad ? ' bad' : ''}`} role={notice.bad ? 'alert' : 'status'}>
          <p>{notice.text}</p>
          {notice.bad && (
            <button className="btn" onClick={() => setNotice(id)}>
              {text.close}
            </button>
          )}
        </div>
      )}
      {stopOp && <OpBar op={stopOp} />}
      {op && <OpBar op={op} />}
      {card ? (
        <>
          {swapped.key === cardKey && (
            <p className="bar" role="status">
              {swapped.text}
            </p>
          )}
          <Card
            key={cardKey}
            id={`${runId} ${card.requestId}`}
            card={card}
            query={`?${new URLSearchParams({ id, run: runId, request: card.requestId })}`}
            count={cards.length}
            busy={!!op}
            onAnswer={(a, done) => {
              answeredHere.current = card.requestId
              start({ kind: 'answer', done, req: { onceId: newOnceId(), roomId: id, runId, requestId: card.requestId, kind: card.kind, ...a } })
            }}
          />
        </>
      ) : room.open ? (
        <div className="composer">
          {!view.canSend && !op && <p className="dim">{view.whyNot || t.cantSend}</p>}
          {left < LEFT_SHOWN && <p className="dim">{fill(t.left, Math.max(0, left))}</p>}
          <div className="composer-box">
            {files.length > 0 && <FileChips files={files} still={!!op} />}
            <div className="composer-row">
              <button type="button" className="btn quiet attach" aria-label={text.files.attach} disabled={!!op || files.length >= PHONE_FILES_MAX} onClick={() => pickFiles(id)}>
                <svg viewBox="0 0 22 22" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15.8 7.6 8.9 14.5a2.1 2.1 0 0 1-3-3l7.7-7.7a3.6 3.6 0 1 1 5.1 5.1l-8.1 8.1a5.1 5.1 0 0 1-7.2-7.2l7.2-7.2" />
                </svg>
              </button>
              <textarea
                ref={input}
                className="field"
                rows={1}
                value={draft}
                maxLength={PHONE_TEXT_MAX}
                readOnly={!!op}
                placeholder={t.input}
                aria-label={t.input}
                onChange={(e) => setDraft(id, e.target.value)}
              />
              <button className="btn primary" disabled={(!draft.trim() && !files.length) || !filesOk || !!op || !view.canSend} onClick={send}>
                {t.send}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <p className="composer dim">{view.whyNot || t.closed}</p>
      )}
    </main>
  )
}

function Message({ m, who }: { m: PhoneMessage; who: string }): React.JSX.Element {
  const hidden = m.hidden ? <p className="dim">{fill(t.hidden, m.hidden)}</p> : null
  if (m.kind === 'note')
    return (
      <div className="note">
        <Plain value={m.text} />
        {hidden}
      </div>
    )
  return (
    <article className={`msg ${m.kind}`}>
      <h2 className={m.kind === 'me' ? 'unseen' : ''}>{m.kind === 'me' ? t.me : who}</h2>
      {m.files && <SentFiles files={m.files} />}
      {m.text && (m.kind === 'me' ? <Plain value={m.text} /> : <Rich value={m.text} />)}
      {hidden}
    </article>
  )
}

/** Something the person asked for that is not finished: on its way, or waiting for them. */
function OpBar({ op }: { op: Op }): React.JSX.Element {
  const o = text.op
  if (op.phase === 'going' || op.phase === 'confirming')
    return (
      <p className="bar" role="status">
        {op.phase === 'going' ? o.going[op.kind] : text.login.busy}
      </p>
    )
  return (
    <div className="bar ask" role="alert">
      <p>{o[op.phase]}</p>
      {op.problem && <p className="bad">{op.problem}</p>}
      <div className="row">
        <button className="btn" onClick={() => giveUp(op)}>
          {o.cancel}
        </button>
        <button className="btn primary" onClick={() => (op.phase === 'fresh' ? void confirmAndGo(op) : again(op))}>
          {op.phase === 'fresh' ? o.confirm : o.again}
        </button>
      </div>
    </div>
  )
}

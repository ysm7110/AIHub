// [cc] One room's chat: header, message list (auto-scroll), input with send/stop.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CcDecision, CcMessage, CcRoom } from '../../shared/ipc'
import { EFFORT_SHORT, ENGINE_NAME, ENGINE_SPEAKER, MODEL_SHORT, permHelp, permLabel } from './labels'
import { MarkdownText, MessageItem, PermissionCard } from './Messages'
import { LiveRunLog, RunLogBlock } from './RunLog'
import { EMPTY_CHAT, openRoom, type RoomChat } from './store'

interface Props {
  room: CcRoom
  chat: RoomChat | undefined
  listOpen: boolean
  onToggleList: () => void
  onEdit: () => void
  /** full-width column instead of the readable centered one */
  wide: boolean
  onToggleWide: () => void
}

const NEAR_BOTTOM_PX = 80

type Speaker = 'me' | 'claude'

/** Who a message belongs to. Tool rows and logs belong to Claude's turn; system/error rows have no speaker. */
function speakerOf(role: CcMessage['role']): Speaker | null {
  if (role === 'user') return 'me'
  if (role === 'assistant' || role === 'tool' || role === 'log') return 'claude'
  return null
}

/** Name tag shown when the speaker changes (styles: .cc-speaker in claude-code.css). */
function SpeakerLabel({ who, room }: { who: Speaker; room: CcRoom }): React.JSX.Element {
  if (who === 'me') return <div className="cc-speaker cc-speaker-me">나</div>
  const sp = ENGINE_SPEAKER[room.engine]
  const sub =
    room.engine === 'codex'
      ? room.effort !== 'default' && `추론 ${EFFORT_SHORT[room.effort]}`
      : room.model !== 'default' && MODEL_SHORT[room.model]
  return (
    <div className={`cc-speaker cc-speaker-claude${room.engine === 'codex' ? ' cc-speaker-codex' : ''}`}>
      <span className="cc-speaker-avatar" aria-hidden>
        {sp.avatar}
      </span>
      {sp.name}
      {sub && <small>{sub}</small>}
    </div>
  )
}

/**
 * Tool lines are folded into the turn's progress log: a turn (user message .. next user message)
 * that has a log (persisted, or the live one while running) hides its separate tool lines.
 * Older turns from before the log existed keep their tool lines.
 */
function visibleMessages(messages: CcMessage[], running: boolean): CcMessage[] {
  const turnOf: number[] = []
  const withLog = new Set<number>()
  let turn = -1
  for (const m of messages) {
    if (m.role === 'user') turn++
    turnOf.push(turn)
    if (m.role === 'log') withLog.add(turn)
  }
  if (running) withLog.add(turn)
  return messages.filter((m, i) => m.role !== 'tool' || !withLog.has(turnOf[i]))
}

export function ChatView({
  room,
  chat = EMPTY_CHAT,
  listOpen,
  onToggleList,
  onEdit,
  wide,
  onToggleWide
}: Props): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    void openRoom(room.id)
    setError('')
    stick.current = true
    inputRef.current?.focus()
  }, [room.id])

  // Follow new output only while the user is already at the bottom
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat.messages, chat.live, chat.pending, chat.running, chat.log])

  const shown = useMemo(() => visibleMessages(chat.messages, chat.running), [chat.messages, chat.running])
  // Name tag only when the speaker changes (render-time walk over `shown`)
  let lastSpeaker: Speaker | null = null

  const onScroll = (): void => {
    const el = listRef.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
  }

  const send = async (): Promise<void> => {
    const t = text.trim()
    if (!t || chat.running) return
    setError('')
    stick.current = true
    try {
      const r = await window.hub.invoke('cc:send', {
        roomId: room.id,
        text: t
      })
      if (r.ok) setText('')
      else setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    }
  }

  const stop = (): void => void window.hub.invoke('cc:stop', { roomId: room.id })
  const answer = (requestId: string, decision: CcDecision): void =>
    void window.hub.invoke('cc:answerPermission', {
      roomId: room.id,
      requestId,
      decision
    })

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Korean IME: Enter while composing only finishes the syllable
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    void send()
  }

  return (
    <div className={`cc-chat${wide ? ' wide' : ''}`}>
      <div className="cc-head">
        <button className="cc-icon" title={listOpen ? '방 목록 접기' : '방 목록 펴기'} onClick={onToggleList}>
          {listOpen ? '⟨' : '☰'}
        </button>
        <div className="cc-head-main">
          <div className="cc-head-name">{room.name}</div>
          <div className="cc-head-sub" title={room.cwd}>
            📁 {room.cwd}
          </div>
        </div>
        {room.engine === 'codex' ? (
          <span className="cc-chip" title="추론 강도">
            추론 {EFFORT_SHORT[room.effort]}
          </span>
        ) : (
          <span className="cc-chip">{MODEL_SHORT[room.model]}</span>
        )}
        <span className={`cc-chip perm-${room.permission}`} title={permHelp(room.engine, room.permission)}>
          {permLabel(room.engine, room.permission)}
        </span>
        <button
          className={`cc-icon${wide ? ' on' : ''}`}
          title={wide ? '좁게 보기' : '넓게 보기'}
          onClick={onToggleWide}
        >
          ⇔
        </button>
        <button className="cc-icon" title="방 설정" onClick={onEdit}>
          ⚙
        </button>
      </div>

      <div className="cc-list" ref={listRef} onScroll={onScroll}>
        <div className="cc-col cc-col-list">
          {!chat.loaded && <div className="cc-empty">불러오는 중…</div>}
          {chat.loaded && chat.messages.length === 0 && !chat.running && (
            <div className="cc-empty">
              무엇을 도와드릴까요?
              <small>{ENGINE_NAME[room.engine]} 가 이 방의 작업 폴더에서 일해요.</small>
            </div>
          )}
          {shown.map((m) => {
            const item =
              m.role === 'log' ? m.log ? <RunLogBlock key={m.id} log={m.log} /> : null : <MessageItem key={m.id} m={m} />
            const who = speakerOf(m.role)
            if (!who || who === lastSpeaker) return item
            lastSpeaker = who
            return (
              <Fragment key={m.id}>
                <SpeakerLabel who={who} room={room} />
                {item}
              </Fragment>
            )
          })}
          {chat.running && lastSpeaker !== 'claude' && <SpeakerLabel who="claude" room={room} />}
          {chat.live && (
            <div className="cc-msg cc-assistant streaming">
              <MarkdownText text={chat.live} />
            </div>
          )}
          {chat.pending.map((p) => (
            <PermissionCard key={p.requestId} req={p} onAnswer={(d) => answer(p.requestId, d)} />
          ))}
          {chat.running && (
            <LiveRunLog entries={chat.log} startedAt={chat.runStartedAt} pending={chat.pending} live={chat.live} />
          )}
        </div>
      </div>

      <div className="cc-input">
        <div className="cc-col">
          {error && <div className="cc-input-error">{error}</div>}
          <div className="cc-input-row">
            <textarea
              ref={inputRef}
              value={text}
              rows={3}
              placeholder="메시지를 입력하세요 (Enter 보내기 · Shift+Enter 줄바꿈)"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
            />
            {chat.running ? (
              <button className="cx-btn danger cc-send" onClick={stop}>
                중지
              </button>
            ) : (
              <button className="cx-btn primary cc-send" disabled={!text.trim()} onClick={() => void send()}>
                보내기
              </button>
            )}
          </div>
          {chat.lastCostUsd !== undefined && (
            <div className="cc-cost" title="구독 사용 시 실제 청구액이 아니라 참고용 추정치예요">
              지난 답변 추정 비용 ${chat.lastCostUsd.toFixed(4)}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

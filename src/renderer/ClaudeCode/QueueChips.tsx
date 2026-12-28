// [cc] "대기 중" chips at the bottom of the chat: messages sent with 끝나면 보내기 (queue). Main keeps the list and
// sends them in order when the run ends well; after an error / stop it waits for [지금 보내기].
import { useEffect, useRef, useState } from 'react'
import { Hourglass, Paperclip, Pencil, X } from 'lucide-react'
import { Ic } from './icons'
import attachConfig from './attach.config.json'
import type { CcQueueHold, CcQueuedMessage } from '../../shared/ipc'

const attachText = attachConfig.text

interface Props {
  roomId: string
  items: CcQueuedMessage[]
  hold: CcQueueHold | null
  running: boolean
}

function QueueChip({ roomId, q, n }: { roomId: string; q: CcQueuedMessage; n: number }): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(q.text)
  const [error, setError] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) setText(q.text)
  }, [q.text, editing])
  useEffect(() => {
    if (editing) {
      const el = ref.current
      el?.focus()
      el?.setSelectionRange(el.value.length, el.value.length)
    }
  }, [editing])

  const save = async (): Promise<void> => {
    try {
      const r = await window.hub.invoke('cc:queueEdit', { roomId, id: q.id, text: text.trim() })
      if (r.ok) {
        setEditing(false)
        setError('')
      } else setError(r.error ?? '고치지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    }
  }
  const remove = (): void => void window.hub.invoke('cc:queueRemove', { roomId, id: q.id }).catch(() => undefined)

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return // Korean IME
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setEditing(false)
      setError('')
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void save()
    }
  }

  return (
    <div className={`cc-queue-chip${editing ? ' editing' : ''}`}>
      <span className="cc-queue-n">{n}</span>
      {editing ? (
        <div className="cc-queue-edit">
          <textarea ref={ref} value={text} rows={2} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
          {error && <div className="cc-input-error">{error}</div>}
          <div className="cc-queue-edit-actions">
            <span>Enter 저장 · Esc 취소</span>
            <button className="cx-btn" onClick={() => setEditing(false)}>
              취소
            </button>
            <button className="cx-btn primary" onClick={() => void save()}>
              저장
            </button>
          </div>
        </div>
      ) : (
        <>
          <span className="cc-queue-text" title="눌러서 고치기" onClick={() => setEditing(true)}>
            {q.text || <i>(첨부만)</i>}
          </span>
          {q.attachments?.length ? (
            <span className="cc-queue-att" title={q.attachments.map((a) => a.name).join('\n')}>
              <Ic icon={Paperclip} size="xs" />
              {q.attachments.length}
            </span>
          ) : null}
          {q.lostAttachments ? (
            <span className="cc-queue-lost" title={q.lostVideo ? attachText.queueLostVideo : attachText.queueLost}>
              첨부 {q.lostAttachments}개 빠짐
            </span>
          ) : null}
          <button className="cc-att-x" title="고치기" aria-label="고치기" onClick={() => setEditing(true)}>
            <Ic icon={Pencil} size="xs" />
          </button>
          <button className="cc-att-x" title="보내지 않고 빼기" aria-label="보내지 않고 빼기" onClick={remove}>
            <Ic icon={X} size="xs" />
          </button>
        </>
      )}
    </div>
  )
}

export function QueueChips({ roomId, items, hold, running }: Props): React.JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setError(''), [items.length, running])
  if (!items.length) return null
  const sendNow = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.hub.invoke('cc:queueSendNow', { roomId })
      setError(r.ok ? '' : r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setBusy(false)
    }
  }
  // restored after an app restart: on hold whatever the room is doing (only [지금 보내기] sends them)
  const kept = hold?.reason === 'interrupted'
  /** the first one cannot be sent (its video went with the restart): taking it out is the only way on */
  const stuck = !!items[0].lostVideo
  const paused = !!hold && (!running || kept)
  return (
    <div className={`cc-queue${paused ? ' paused' : ''}`} aria-label="대기 중인 메시지">
      <div className="cc-queue-head">
        <Ic icon={Hourglass} />
        <span>대기 중 {items.length}개</span>
        <small>
          {paused
            ? stuck
              ? ` · ${attachText.queueStuck}`
              : kept
              ? ' · 앱이 꺼졌다 켜져서 자동으로 보내지 않아요. 보내려면 [지금 보내기]를 눌러 주세요'
              : hold?.reason === 'stopped'
              ? ' · 실행을 중지해서 자동으로 보내지 않았어요'
              : hold?.note
                ? ` · 자동으로 보내지 못했어요 (${hold.note})`
                : ' · 지난 실행이 오류로 끝나서 자동으로 보내지 않았어요'
            : running
              ? ' · 지금 실행이 잘 끝나면 순서대로 보내요'
              : ' · 곧 보내요'}
        </small>
        {paused && !stuck && (
          <button
            className="cx-btn primary cc-queue-now"
            disabled={busy || running}
            title={running ? '지금 실행이 끝난 뒤에 누를 수 있어요' : undefined}
            onClick={() => void sendNow()}
          >
            지금 보내기
          </button>
        )}
      </div>
      {error && <div className="cc-input-error">{error}</div>}
      {items.map((q, i) => (
        <QueueChip key={q.id} roomId={roomId} q={q} n={i + 1} />
      ))}
    </div>
  )
}

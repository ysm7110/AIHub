// [cc] 대화 용량: header meter ("대화 62%"), 정리하기 / 새 방으로 이어가기 panel, and the "거의 찼어요" line above
// the input. Numbers come with the room row (CcRoom.context, measured in main at the end of each run).
// Claude Code rooms: 정리하기 runs the CLI's own /compact (cc:compact). Other engines have no such command, so they
// offer "요약해서 새 방으로 이어가기" (cc:handoff with same = true). Popups are plain DOM inside the chat pane (like
// the model chip), so no useOverlay is needed.
import { useEffect, useRef, useState } from 'react'
import {
  CC_COMPACT_ENGINES,
  CC_COMPACT_NOTE_MAX,
  CC_CONTEXT_DANGER_PCT,
  CC_CONTEXT_WARN_PCT,
  type CcContext,
  type CcRoom
} from '../../shared/ipc'
import { startHandoff } from './Handoff'
import { X } from 'lucide-react'
import { Ic } from './icons'

const fmtTok = (n: number): string => (n >= 10000 ? `${(n / 10000).toFixed(1)}만` : n.toLocaleString())
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

const levelOf = (c: CcContext | null | undefined): '' | 'warn' | 'danger' =>
  !c || c.pct === null ? '' : c.pct >= CC_CONTEXT_DANGER_PCT ? 'danger' : c.pct >= CC_CONTEXT_WARN_PCT ? 'warn' : ''

const COMPACT_HELP = '앞 대화를 요약으로 바꿔 공간을 비워요. 세부 내용은 일부 사라질 수 있어요.'
const FRESH_HELP =
  '지금까지의 대화를 요약해서 같은 설정의 새 방으로 이어가요. 이 방은 그대로 남고, 요약은 새 방 입력창에 들어가요 (보내기 전에 고칠 수 있어요).'

interface PanelProps {
  room: CcRoom
  running: boolean
  /** only the "새 방으로 이어가기" part (also what engines without a compact command get) */
  freshOnly?: boolean
  onClose: () => void
}

/** Confirmation + options of 정리하기 / 새 방으로 이어가기 (used by the header popover and the line above the input). */
export function CompactPanel({ room, running, freshOnly, onClose }: PanelProps): React.JSX.Element {
  const canCompact = CC_COMPACT_ENGINES.includes(room.engine) && !freshOnly
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'' | 'compact' | 'fresh'>('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    []
  )

  const compact = async (): Promise<void> => {
    if (busy || running) return
    setBusy('compact')
    setError('')
    try {
      const r = await window.hub.invoke('cc:compact', { roomId: room.id, instructions: note.trim() || undefined })
      if (!alive.current) return
      if (r.ok) onClose()
      else setError(r.error ?? '정리를 시작하지 못했어요.')
    } catch (e) {
      if (alive.current) setError(errText(e))
    } finally {
      if (alive.current) setBusy('')
    }
  }
  const fresh = async (): Promise<void> => {
    if (busy || running) return
    setBusy('fresh')
    setError('')
    const r = await startHandoff(room, room.engine, true)
    if (!alive.current) return
    setBusy('')
    if (r.ok) onClose()
    else setError(r.error ?? '새 방을 만들지 못했어요.')
  }

  return (
    <div className="cc-ctxpanel">
      <b>{canCompact ? '대화 정리하기' : '요약해서 새 방으로 이어가기'}</b>
      <p>{canCompact ? COMPACT_HELP : FRESH_HELP}</p>
      {!canCompact && !freshOnly && <p className="dim">이 AI 는 대화를 스스로 정리하는 기능이 없어서, 새 방으로 이어가는 방법을 써요.</p>}
      {canCompact && (
        <label className="cc-ctxpanel-note">
          <span>무엇을 꼭 기억할지 (선택)</span>
          <input
            className="cx-input"
            value={note}
            maxLength={CC_COMPACT_NOTE_MAX}
            placeholder="예: 정해 둔 파일 이름과 남은 할 일"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              // Korean IME: Enter while composing only finishes the syllable
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                void compact()
              }
            }}
          />
        </label>
      )}
      {running && <p className="dim">답변이 끝난 뒤에 할 수 있어요.</p>}
      {error && <p className="cc-ctxpanel-err">{error}</p>}
      <div className="cc-ctxpanel-foot">
        {canCompact && (
          <button className="cx-btn" disabled={!!busy || running} title={FRESH_HELP} onClick={() => void fresh()}>
            {busy === 'fresh' ? '요약하는 중…' : '대신 새 방으로 이어가기'}
          </button>
        )}
        <span className="cc-ctxpanel-gap" />
        <button className="cx-btn" disabled={busy === 'fresh'} onClick={onClose}>
          취소
        </button>
        {canCompact ? (
          <button className="cx-btn primary" disabled={!!busy || running} onClick={() => void compact()}>
            정리하기
          </button>
        ) : (
          <button className="cx-btn primary" disabled={!!busy || running} onClick={() => void fresh()}>
            {busy === 'fresh' ? '요약하는 중…' : '새 방으로 이어가기'}
          </button>
        )}
      </div>
    </div>
  )
}

/** Header: bar + "대화 62%" and the 정리하기 button with its popover. Nothing while there is no conversation yet. */
export function ContextMeter({ room, running }: { room: CcRoom; running: boolean }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => setOpen(false), [room.id])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  const c = room.context ?? null
  // Antigravity reports no usable numbers: nothing is shown for it
  if (!c && (!room.sessionId || room.engine === 'antigravity')) return null
  const canCompact = CC_COMPACT_ENGINES.includes(room.engine)
  const level = levelOf(c)
  const label = !c ? '' : c.pct !== null ? `대화 ${c.pct}%` : `대화 ${c.approx ? '약 ' : ''}${fmtTok(c.usedTokens)} 토큰`
  const tip = !c
    ? ''
    : [
        c.windowTokens
          ? `사용 ${c.usedTokens.toLocaleString()} 토큰 / 모델 한도 ${c.windowTokens.toLocaleString()} 토큰`
          : `사용 ${c.approx ? '약 ' : ''}${c.usedTokens.toLocaleString()} 토큰 (이 모델의 한도는 알 수 없어요)`,
        '가득 차면 AI가 앞부분을 잊거나 자동으로 정리해요.',
        c.approx ? '정확한 값을 읽지 못해 어림한 숫자예요.' : '',
        running ? '답변이 끝나면 다시 계산해요.' : ''
      ]
        .filter(Boolean)
        .join('\n')
  const action = canCompact ? '정리하기' : '새 방으로'
  return (
    <div className="cc-ctx" ref={box}>
      {c && (
        <span
          className={`cc-ctx-meter ${level}`}
          title={tip}
          role="meter"
          aria-label="대화 용량"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={c.pct ?? undefined}
          aria-valuetext={label}
        >
          {c.pct !== null && (
            <span className="cc-ctx-bar" aria-hidden>
              <i style={{ width: `${Math.max(2, c.pct)}%` }} />
            </span>
          )}
          {label}
        </span>
      )}
      <button
        className={`cc-chip cc-chip-btn cc-ctx-btn${open ? ' on' : ''}`}
        disabled={running}
        title={
          running
            ? '답변이 끝난 뒤에 할 수 있어요'
            : canCompact
              ? `대화 정리하기: ${COMPACT_HELP}`
              : '요약해서 새 방으로 이어가기 (이 AI 는 대화를 스스로 정리하는 기능이 없어요)'
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {action}
      </button>
      {open && (
        <div className="cc-ctxpop" role="dialog" aria-label={canCompact ? '대화 정리하기' : '요약해서 새 방으로 이어가기'}>
          <CompactPanel room={room} running={running} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

const dismissKey = (roomId: string): string => `cc.ctx.dismiss.${roomId}`
const readDismiss = (roomId: string): boolean => {
  try {
    return localStorage.getItem(dismissKey(roomId)) === '1'
  } catch {
    return false
  }
}

/** One line above the input once the conversation is 90% full: 정리하기 / 새 방으로 이어가기 / 닫기 (per room; comes
 *  back after the conversation dropped below 90% and filled up again). */
export function ContextHint({ room, running }: { room: CcRoom; running: boolean }): React.JSX.Element | null {
  const pct = room.context?.pct ?? null
  const hot = pct !== null && pct >= CC_CONTEXT_DANGER_PCT
  const [dismissed, setDismissed] = useState(() => readDismiss(room.id))
  const [panel, setPanel] = useState<'' | 'compact' | 'fresh'>('')
  useEffect(() => {
    setDismissed(readDismiss(room.id))
    setPanel('')
  }, [room.id])
  // below the line again (after a 정리): forget the dismissal so the next time shows
  useEffect(() => {
    if (hot || pct === null) return
    try {
      localStorage.removeItem(dismissKey(room.id))
    } catch {
      /* ignore */
    }
    setDismissed(false)
    setPanel('')
  }, [hot, pct, room.id])
  if (!hot || dismissed) return null
  const canCompact = CC_COMPACT_ENGINES.includes(room.engine)
  const dismiss = (): void => {
    try {
      localStorage.setItem(dismissKey(room.id), '1')
    } catch {
      /* ignore */
    }
    setDismissed(true)
  }
  return (
    <div className="cc-ctxhint" role="status">
      <div className="cc-ctxhint-row">
        <span className="cc-ctxhint-text" title="가득 차면 AI가 앞부분을 잊거나 자동으로 정리해요.">
          대화가 거의 찼어요 ({pct}%)
        </span>
        {canCompact && (
          <button className={`cx-btn${panel === 'compact' ? ' on' : ''}`} disabled={running} onClick={() => setPanel(panel === 'compact' ? '' : 'compact')}>
            정리하기
          </button>
        )}
        <button className={`cx-btn${panel === 'fresh' ? ' on' : ''}`} disabled={running} onClick={() => setPanel(panel === 'fresh' ? '' : 'fresh')}>
          새 방으로 이어가기
        </button>
        <button className="cc-ctxhint-x" title="이 방에서는 대화를 정리할 때까지 다시 안 보여요" aria-label="닫기" onClick={dismiss}>
          <Ic icon={X} size="xs" />
        </button>
      </div>
      {panel && <CompactPanel room={room} running={running} freshOnly={panel === 'fresh'} onClose={() => setPanel('')} />}
    </div>
  )
}

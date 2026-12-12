// [cc] 대화 용량: header chip ("대화 62%", press it for the 정리하기 / 새 방으로 이어가기 panel), and the "거의 찼어요"
// line above the input. Numbers come with the room row (CcRoom.context, measured in main at the end of each run).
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
import { useCacheWarnShown } from './CacheWarn'
import { startHandoff } from './Handoff'
import { CTX_CHIP_COMPACT, CTX_CHIP_FRESH, CTX_CHIP_HEAVY_TIP, ctxChipTip } from './labels'
import { useSaverHints } from './TokenSaver'
import { X } from 'lucide-react'
import { Ic } from './icons'

const fmtTok = (n: number): string => (n >= 10000 ? `${(n / 10000).toFixed(1)}만` : n.toLocaleString())
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

const levelOf = (c: CcContext | null | undefined): '' | 'warn' | 'danger' =>
  !c || c.pct === null ? '' : c.pct >= CC_CONTEXT_DANGER_PCT ? 'danger' : c.pct >= CC_CONTEXT_WARN_PCT ? 'warn' : ''

/** How much the header chip (and the dot on "⋯") should stand out: the % levels, and 'warn' as well once the
 *  conversation holds config absoluteWarnTokens (token-saver) whatever the % (every send re-reads all of it). */
export function useCtxLevel(room: CcRoom): '' | 'warn' | 'danger' {
  const cfg = useSaverHints()
  const c = room.context ?? null
  const byPct = levelOf(c)
  if (byPct) return byPct
  return c && cfg && c.usedTokens >= cfg.absoluteWarnTokens ? 'warn' : ''
}

const COMPACT_HELP = '앞 대화를 요약해 대화 공간을 비워요. 이미 쓴 요금제 사용량은 돌아오지 않고, 세부 내용은 일부 사라질 수 있어요.'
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

/** Header chip: bar + "대화 62%". Pressing it opens 정리하기 / 새 방으로 이어가기. It takes the warning colour (and
 *  names the action) once the conversation needs tidying. Nothing while there is no conversation yet. */
export function ContextMeter({ room, running }: { room: CcRoom; running: boolean }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const level = useCtxLevel(room)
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
  const action = canCompact ? CTX_CHIP_COMPACT : CTX_CHIP_FRESH
  const label = !c ? action : c.pct !== null ? `대화 ${c.pct}%` : `대화 ${c.approx ? '약 ' : ''}${fmtTok(c.usedTokens)} 토큰`
  const tip = [
    ...(c
      ? [
          c.windowTokens
            ? `사용 ${c.usedTokens.toLocaleString()} 토큰 / 모델 한도 ${c.windowTokens.toLocaleString()} 토큰`
            : `사용 ${c.approx ? '약 ' : ''}${c.usedTokens.toLocaleString()} 토큰 (이 모델의 한도는 알 수 없어요)`,
          '가득 차면 AI가 앞부분을 잊거나 자동으로 정리해요.',
          level && levelOf(c) === '' ? CTX_CHIP_HEAVY_TIP : '',
          c.approx ? '정확한 값을 읽지 못해 어림한 숫자예요.' : '',
          running ? '답변이 끝나면 다시 계산해요.' : ''
        ]
      : []),
    ctxChipTip(canCompact)
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <div className="cc-ctx" ref={box}>
      <button
        className={`cc-chip cc-chip-btn cc-ctx-meter${level ? ` ${level}` : ''}${open ? ' on' : ''}`}
        title={tip}
        aria-label={c ? `${label} · ${action}` : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {c && c.pct !== null && (
          <span className="cc-ctx-bar" aria-hidden>
            <i style={{ width: `${Math.max(2, c.pct)}%` }} />
          </span>
        )}
        {label}
        {c && level && <span className="cc-chip-long"> · {action}</span>}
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
/** 다시 읽기 안내 "이 방에선 그만 보기" (comes back once the conversation got smaller than the line, e.g. after 정리) */
const heavyKey = (roomId: string): string => `cc.ctx.heavyOff.${roomId}`
const readFlag = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}
const writeFlag = (key: string, on: boolean): void => {
  try {
    if (on) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

const HEAVY_HELP =
  '메시지를 보낼 때마다 AI가 지금까지의 대화 전체를 다시 읽어요. 캐시 덕에 싸게 읽지만, 대화가 길면 쌓여서 사용량이 커져요. ' +
  '정리하거나 요약해서 새 방으로 이어가면 줄어요.'
/** "12만", "12.3만" */
const fmtMan = (n: number): string => `${+(n / 10000).toFixed(1)}만`

/** One line above the input:
 *  - the conversation is 90% full: 정리하기 / 새 방으로 이어가기 / 닫기 (per room; comes back after the conversation
 *    dropped below 90% and filled up again);
 *  - 다시 읽기 안내: the conversation holds at least config absoluteWarnTokens (token-saver), whatever the % (a 1M
 *    window is only 19% full at 190k tokens, yet every send re-reads all of it). Same buttons; "이 방에선 그만 보기"
 *    keeps it away until the conversation got smaller than the line again, × only for now.
 *    Left out while the 캐시 만료 strip above the chat is up (it says the same "다시 읽어요"); the 90% warning stays. */
export function ContextHint({ room, running }: { room: CcRoom; running: boolean }): React.JSX.Element | null {
  const cfg = useSaverHints()
  const cacheStrip = useCacheWarnShown(room)
  const pct = room.context?.pct ?? null
  const used = room.context?.usedTokens ?? null
  const limit = cfg?.absoluteWarnTokens ?? null
  const hot = pct !== null && pct >= CC_CONTEXT_DANGER_PCT
  const heavy = used !== null && limit !== null && used >= limit
  const [dismissed, setDismissed] = useState(() => readFlag(dismissKey(room.id)))
  const [heavyOff, setHeavyOff] = useState(() => readFlag(heavyKey(room.id)))
  /** × on the 다시 읽기 안내 alone: hidden until the room is opened again */
  const [heavyClosed, setHeavyClosed] = useState(false)
  const [panel, setPanel] = useState<'' | 'compact' | 'fresh'>('')
  useEffect(() => {
    setDismissed(readFlag(dismissKey(room.id)))
    setHeavyOff(readFlag(heavyKey(room.id)))
    setHeavyClosed(false)
    setPanel('')
  }, [room.id])
  // below the line again (after a 정리): forget the dismissal so the next time shows
  useEffect(() => {
    if (hot || pct === null) return
    writeFlag(dismissKey(room.id), false)
    setDismissed(false)
    if (!heavy) setPanel('')
  }, [hot, heavy, pct, room.id])
  useEffect(() => {
    if (heavy || used === null || limit === null) return
    writeFlag(heavyKey(room.id), false)
    setHeavyOff(false)
    setHeavyClosed(false)
    if (!hot) setPanel('')
  }, [heavy, hot, used, limit, room.id])
  const showHot = hot && !dismissed
  const showHeavy = heavy && !heavyOff && !heavyClosed && !cacheStrip
  if (!showHot && !showHeavy) return null
  const canCompact = CC_COMPACT_ENGINES.includes(room.engine)
  const reread = used !== null ? `보낼 때마다 약 ${fmtMan(used)} 토큰을 다시 읽어요` : ''
  const close = (): void => {
    if (showHot) {
      writeFlag(dismissKey(room.id), true)
      setDismissed(true)
    }
    // also while the 캐시 strip hides the 다시 읽기 part: it must not pop up right after the strip is gone
    if (heavy) setHeavyClosed(true)
  }
  const stopHeavy = (): void => {
    writeFlag(heavyKey(room.id), true)
    setHeavyOff(true)
  }
  return (
    <div className="cc-ctxhint" role="status">
      <div className="cc-ctxhint-row">
        {showHot ? (
          <span className="cc-ctxhint-text" title={`가득 차면 AI가 앞부분을 잊거나 자동으로 정리해요.${heavy && !cacheStrip ? `\n${HEAVY_HELP}` : ''}`}>
            대화가 거의 찼어요 ({pct}%){heavy && !cacheStrip ? ` · ${reread}` : ''}
          </span>
        ) : (
          <span className="cc-ctxhint-text" title={HEAVY_HELP}>
            {reread}
          </span>
        )}
        {canCompact && (
          <button className={`cx-btn${panel === 'compact' ? ' on' : ''}`} disabled={running} onClick={() => setPanel(panel === 'compact' ? '' : 'compact')}>
            정리하기
          </button>
        )}
        {/* 좁은 칸에서는 .cc-long 부분이 빠져 "새 방으로" · "그만 보기" 로 줄어요 (claude-code.css) */}
        <button
          className={`cx-btn${panel === 'fresh' ? ' on' : ''}`}
          disabled={running}
          title="요약해서 새 방으로 이어가기"
          onClick={() => setPanel(panel === 'fresh' ? '' : 'fresh')}
        >
          새 방으로<span className="cc-long"> 이어가기</span>
        </button>
        {!showHot && (
          <button className="cx-btn" title="이 방에서는 대화가 줄어들 때까지 이 안내를 다시 안 보여요" onClick={stopHeavy}>
            <span className="cc-long">이 방에선 </span>그만 보기
          </button>
        )}
        <button
          className="cc-ctxhint-x"
          title={showHot ? '이 방에서는 대화를 정리할 때까지 다시 안 보여요' : '지금만 닫기 (방을 다시 열면 또 보여요)'}
          aria-label="닫기"
          onClick={close}
        >
          <Ic icon={X} size="xs" />
        </button>
      </div>
      {panel && <CompactPanel room={room} running={running} freshOnly={panel === 'fresh'} onClose={() => setPanel('')} />}
    </div>
  )
}

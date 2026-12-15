// [cc] 답변 아래 버튼 줄: [복사] [⋯]. [⋯] 안에 더 쉽게 / 더 짧게 / 예시 추가 / 그림으로 / 이어서.
// The list comes from main (cc:quickActions: config/quick-actions.default.json + quick-actions.user.json).
// A click sends the button's prompt as a normal message of the room (cc:send); while a run is in progress it
// waits in the room's queue ("끝나면 보내기"). Always shown under the room's last answer; on older ones a floating
// row on hover / keyboard focus, at the right end so it does not cover the 진행 로그 line's words (claude-code.css
// .cc-ans:not(.last) .cc-qa).
// The menu looks and behaves like the room list's [⋯] (ListMenu.tsx): .cc-menu drawn on document.body, kept inside
// the pane, useOverlay(open) because it can reach over another pane's web view. Keys: Enter / Space / ↓ open it,
// ↑ ↓ Home End move, Esc closes and gives the focus back to the button.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { CcEngine, CcMessage, CcQuickAction } from '../../shared/ipc'
import { Copy, Ellipsis, ScanSearch } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import { confirmClaudeReview } from './Review'
import { ANSWER_COST_TIP, ANSWER_MORE_LABEL, ANSWER_MORE_TIP, answerCostText } from './labels'

/** re-read at most this often (picks up edits of quick-actions.user.json without a restart) */
const RELOAD_MS = 30_000
let all: CcQuickAction[] = []
let loadedAt = 0
let loading = false
const subs = new Set<() => void>()
const subscribe = (fn: () => void): (() => void) => {
  subs.add(fn)
  return () => subs.delete(fn)
}

function load(): void {
  if (loading || (loadedAt && Date.now() - loadedAt < RELOAD_MS)) return
  loading = true
  void window.hub
    .invoke('cc:quickActions')
    .then((list) => {
      all = Array.isArray(list) ? list : []
    })
    .catch(() => undefined) // keeps the last good list
    .finally(() => {
      loading = false
      loadedAt = Date.now()
      subs.forEach((f) => f())
    })
}

/** Buttons for one engine's rooms. key = anything that changes when a (re)load is welcome (the room id). */
export function useQuickActions(engine: CcEngine, key: string): CcQuickAction[] {
  const list = useSyncExternalStore(subscribe, () => all)
  useEffect(load, [key])
  return useMemo(() => list.filter((a) => !a.engines || a.engines.includes(engine)), [list, engine])
}

/** "…" start of an answer, for pointing at an older answer in the sent text */
function snippet(md: string): string {
  const t = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
const GAP = 4
const EDGE = 2
/** the least height a menu that has to scroll keeps */
const MIN_SCROLL_H = 60

/**
 * Where the [⋯] menu goes (pure: no DOM). Left edges in line with the button, pushed back inside the pane so it is
 * never cut on the left or right (split screen). Under the button when it fits, else above it; when neither side is
 * tall enough it takes the taller side and scrolls inside (maxHeight).
 */
export function placeMenu(btn: Box, w: number, h: number, pane: Box): { left: number; top: number; maxHeight?: number } {
  const left = Math.max(pane.left + EDGE, Math.min(btn.left, pane.right - w - EDGE))
  const below = pane.bottom - EDGE - (btn.bottom + GAP)
  const above = btn.top - GAP - (pane.top + EDGE)
  if (h <= below) return { left, top: btn.bottom + GAP }
  if (h <= above) return { left, top: btn.top - GAP - h }
  if (below >= above) return { left, top: btn.bottom + GAP, maxHeight: Math.max(MIN_SCROLL_H, below) }
  const maxHeight = Math.max(MIN_SCROLL_H, above)
  return { left, top: btn.top - GAP - maxHeight, maxHeight }
}

interface Props {
  roomId: string
  m: CcMessage
  actions: CcQuickAction[]
  allowClaudeReview?: boolean
  /** the room's newest answer ("방금 답" in the prompts means this one) */
  last: boolean
  running: boolean
  /** estimated cost of the run that made this answer (Claude rooms, the newest answer only): small dim text at the
   *  end of the row; undefined = nothing */
  costUsd?: number
  /** called right before a send (scroll to the bottom) */
  onSend: () => void
}

export const AnswerActions = memo(function AnswerActions({ roomId, m, actions, allowClaudeReview, last, running, costUsd, onSend }: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const flash = (text: string, err = false): void => {
    setNote({ text, err })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNote(null), err ? 5000 : 1800)
  }

  const shown = last ? actions : actions.filter((a) => !a.lastOnly)
  const canReview = allowClaudeReview && !running && m.id > 0 && !!m.text.trim()
  const hasMenu = shown.length > 0 || !!canReview

  // ----- [⋯] menu -----
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight?: number; maxWidth: number } | null>(null)
  useOverlay(open && hasMenu)
  // nothing left to offer (the answer stopped being the newest one): do not leave an empty menu open
  useEffect(() => {
    if (!hasMenu) setOpen(false)
  }, [hasMenu])
  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setPos(null)
    if (refocus) btnRef.current?.focus()
  }, [])
  useLayoutEffect(() => {
    const btn = btnRef.current
    const el = menuRef.current
    if (!open || !btn || !el) return
    const p = (btn.closest('.cc-pane') ?? document.body).getBoundingClientRect()
    // the part of the pane that is on the screen
    const pane: Box = {
      left: Math.max(0, p.left),
      top: Math.max(0, p.top),
      right: Math.min(window.innerWidth, p.right),
      bottom: Math.min(window.innerHeight, p.bottom)
    }
    const maxWidth = Math.max(0, pane.right - pane.left - EDGE * 2)
    setPos({ ...placeMenu(btn.getBoundingClientRect(), Math.min(el.offsetWidth, maxWidth), el.offsetHeight, pane), maxWidth })
  }, [open, canReview])
  // once it is placed (visible): the first item gets the focus, so ↑ ↓ start from it
  const placed = pos !== null
  useEffect(() => {
    if (placed) menuRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [placed])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      const t = e.target as Node
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return
      close(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      close(true)
    }
    const away = (): void => close(false)
    // the chat scrolled under the menu (a new answer came in): it would no longer sit at its button
    const scroll = (e: Event): void => {
      if (!menuRef.current?.contains(e.target as Node)) close(false)
    }
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', away)
    window.addEventListener('resize', away)
    window.addEventListener('scroll', scroll, true)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [open, close])
  const onMenuKey = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    let next = -1
    if (e.key === 'ArrowDown') next = (i + 1) % items.length
    else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else if (e.key === 'Tab') {
      // the menu is not in the tab order: the focus goes back to the button and the key's own move goes on from there
      close(true)
      return
    } else return
    e.preventDefault()
    items[next]?.focus()
  }

  /** what is really sent: the prompt, pointing at this answer when it is not the newest one */
  const textOf = (a: CcQuickAction): string => {
    if (last) return a.prompt
    const s = snippet(m.text)
    return s ? `[앞에서 한 답 "${s}" 에 대해] ${a.prompt}` : a.prompt
  }
  const run = async (a: CcQuickAction | 'claude-review'): Promise<void> => {
    if (busy) return
    // A configured quick action can only send a normal prompt. Only the built-in item sets the review flag.
    if (a === 'claude-review' && (!canReview || !confirmClaudeReview('선택한 답변의 원문 전체(링크 주소 포함)와 검토 요청'))) return
    setBusy(true)
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', a === 'claude-review'
        ? {
            roomId,
            text: '선택한 Codex 답변을 독립적으로 검토하고, 놓친 위험이나 개선할 점을 근거와 함께 알려 주세요.',
            claudeReviewOnce: true,
            reviewMessageId: m.id
          }
        : { roomId, text: textOf(a), ...(running ? { mode: 'queue' as const } : {}) }
      )
      if (!r.ok) flash(r.error ?? '보내지 못했어요.', true)
      else if (r.how === 'queued') flash('지금 실행이 끝나면 보내요')
    } catch (e) {
      flash(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''), true)
    } finally {
      setBusy(false)
    }
  }
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(m.text)
      flash('복사했어요')
    } catch {
      flash('복사하지 못했어요.', true)
    }
  }

  return (
    <div className={`cc-qa${open ? ' open' : ''}`} role="group" aria-label="이 답변으로 이어서 하기">
      <button className="cc-qa-chip cc-qa-copy" title="이 답변을 원래 글(마크다운) 그대로 복사해요" onClick={() => void copy()}>
        <Ic icon={Copy} size="xs" />
        복사
      </button>
      {hasMenu && (
        <button
          ref={btnRef}
          className={`cc-qa-chip cc-qa-more${open ? ' on' : ''}`}
          title={ANSWER_MORE_TIP}
          aria-label={ANSWER_MORE_LABEL}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => (open ? close(false) : setOpen(true))}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open && !e.nativeEvent.isComposing) {
              e.preventDefault()
              setOpen(true)
            }
          }}
        >
          <Ic icon={Ellipsis} size="xs" />
        </button>
      )}
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="cc-menu cc-qa-menu"
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              maxWidth: pos?.maxWidth,
              maxHeight: pos?.maxHeight,
              visibility: pos ? 'visible' : 'hidden'
            }}
            role="menu"
            aria-label={ANSWER_MORE_LABEL}
            onKeyDown={onMenuKey}
            onContextMenu={(e) => e.preventDefault()}
          >
            {shown.map((a) => (
              <button
                key={a.id}
                className="cc-menu-item"
                role="menuitem"
                title={`${textOf(a)}${running ? '\n(지금 실행이 끝나면 보내요)' : ''}`}
                onClick={() => {
                  // close first (focus back on the button), then send
                  close(true)
                  void run(a)
                }}
              >
                <span className="cc-menu-check" aria-hidden>
                  {a.icon}
                </span>
                <span className="cc-menu-label">{a.label}</span>
              </button>
            ))}
            {canReview && (
              <button
                className="cc-menu-item"
                role="menuitem"
                title="이 답변만 Claude에게 검토받고 이 방에서 Codex가 정리해요. 문서는 입력창에서 /claude-review 명령으로 검토할 수 있어요."
                disabled={busy}
                onClick={() => {
                  close(true)
                  void run('claude-review')
                }}
              >
                <span className="cc-menu-check" aria-hidden><Ic icon={ScanSearch} /></span>
                <span className="cc-menu-label">Claude 검토</span>
              </button>
            )}
          </div>,
          document.body
        )}
      {note && (
        <span className={`cc-qa-note${note.err ? ' err' : ''}`} role="status">
          {note.text}
        </span>
      )}
      {/* takes only what is left of the line and goes away first when the row is tight (claude-code.css .cc-qa-cost) */}
      {costUsd !== undefined && (
        <span className="cc-qa-cost">
          <span title={ANSWER_COST_TIP}>{answerCostText(costUsd)}</span>
        </span>
      )}
    </div>
  )
})

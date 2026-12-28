// [cc] "⋯" of the room list head: 보기 방식 (radio) / 새 섹션 / 예약 모두 보기 / 휴지통. It replaces the row that used to sit
// under the search box, so the list is one row longer. RoomList.tsx owns the state and draws this button into the
// list head (a slot element of index.tsx / Team.tsx) through a portal.
// The menu looks like the list's right-click menus (.cc-menu) and is drawn on document.body, kept inside the pane
// (list width 150~420). It can reach over the chat or another pane's web view: useOverlay(open).
// Keys: ↑ ↓ Home End move, Esc closes; closing gives the focus back to the button.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlarmClock, Check, Ellipsis, Plus, Trash2 } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import {
  LIST_MORE_LABEL,
  LIST_MORE_NEW_SECTION,
  LIST_MORE_NEW_SECTION_OFF_TIP,
  LIST_MORE_NEW_SECTION_TIP,
  LIST_MORE_SCHEDULES,
  LIST_MORE_TIP,
  LIST_MORE_TIP_NO_SCHEDULES,
  LIST_MORE_VIEW,
  listMoreSchedulesTip,
  ROOM_VIEW_LABEL,
  type RoomView
} from './labels'

interface Props {
  views: readonly RoomView[]
  view: RoomView
  onView: (v: RoomView) => void
  onNewSection: () => void
  /** true while the list is replaced by search results (the name box would not be seen) */
  newSectionOff: boolean
  /** absent = no schedules here (AI 회의 tab) */
  onSchedules?: () => void
  scheduleCount: number
  /** absent = no 휴지통 here (AI 회의 tab) */
  onTrash?: () => void
  trashCount?: number
  trashLabel?: string
}

const GAP = 4
const EDGE = 2

export function ListMoreMenu({
  views,
  view,
  onView,
  onNewSection,
  newSectionOff,
  onSchedules,
  scheduleCount,
  onTrash,
  trashCount = 0,
  trashLabel
}: Props): React.JSX.Element {
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useOverlay(open)

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setPos(null)
    if (refocus) btnRef.current?.focus()
  }, [])

  // under the button, right edges in line, never outside the pane
  useLayoutEffect(() => {
    const btn = btnRef.current
    const el = menuRef.current
    if (!open || !btn || !el) return
    const b = btn.getBoundingClientRect()
    const pane = (btn.closest('.cc-pane') ?? document.body).getBoundingClientRect()
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(pane.left + EDGE, Math.min(b.right - w, pane.right - w - EDGE))
    const top = Math.max(pane.top + EDGE, Math.min(b.bottom + GAP, pane.bottom - h - EDGE))
    setPos({ left, top })
  }, [open])

  // once it is placed (visible): the chosen view gets the focus, so ↑ ↓ start from it
  const placed = pos !== null
  useEffect(() => {
    const el = menuRef.current
    if (!placed || !el) return
    ;(el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>('button:not(:disabled)'))?.focus()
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
      close(true)
    }
    const away = (): void => close(false)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', away)
    window.addEventListener('resize', away)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('resize', away)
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
      // the menu is not in the pane's tab order: Tab leaves it. The focus goes back to the button first and the
      // key's own move is kept, so one Tab / Shift+Tab lands on the control next to the button.
      close(true)
      return
    } else return
    e.preventDefault()
    items[next]?.focus()
  }

  /** close first (focus back on the button), then act: a name box or a dialog opened by the action takes the focus */
  const pick = (act: () => void): void => {
    close(true)
    act()
  }

  return (
    <>
      <button
        ref={btnRef}
        className={`cc-icon cc-list-more${open ? ' on' : ''}`}
        title={onSchedules ? LIST_MORE_TIP : LIST_MORE_TIP_NO_SCHEDULES}
        aria-label={LIST_MORE_LABEL}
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
        <Ic icon={Ellipsis} size="md" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="cc-menu cc-list-menu"
            style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
            role="menu"
            aria-label={LIST_MORE_LABEL}
            onKeyDown={onMenuKey}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="cc-menu-cap" id="cc-list-menu-view">
              {LIST_MORE_VIEW}
            </div>
            <div role="group" aria-labelledby="cc-list-menu-view">
              {views.map((v) => (
                <button
                  key={v}
                  className={`cc-menu-item${v === view ? ' on' : ''}`}
                  role="menuitemradio"
                  aria-checked={v === view}
                  onClick={() => pick(() => onView(v))}
                >
                  <span className="cc-menu-check">{v === view && <Ic icon={Check} size="xs" />}</span>
                  <span className="cc-menu-label">{ROOM_VIEW_LABEL[v]}</span>
                </button>
              ))}
            </div>
            <div className="cc-menu-sep" role="separator" />
            <button
              className="cc-menu-item"
              role="menuitem"
              disabled={newSectionOff}
              title={newSectionOff ? LIST_MORE_NEW_SECTION_OFF_TIP : LIST_MORE_NEW_SECTION_TIP}
              onClick={() => pick(onNewSection)}
            >
              <span className="cc-menu-check">
                <Ic icon={Plus} size="xs" />
              </span>
              <span className="cc-menu-label">{LIST_MORE_NEW_SECTION}</span>
            </button>
            {onSchedules && (
              <button
                className="cc-menu-item"
                role="menuitem"
                title={listMoreSchedulesTip(scheduleCount)}
                onClick={() => pick(onSchedules)}
              >
                <span className="cc-menu-check">
                  <Ic icon={AlarmClock} size="xs" />
                </span>
                <span className="cc-menu-label">{LIST_MORE_SCHEDULES}</span>
                {scheduleCount > 0 && <span className="cc-menu-arrow">{scheduleCount}</span>}
              </button>
            )}
            {onTrash && (
              <button className="cc-menu-item" role="menuitem" onClick={() => pick(onTrash)}>
                <span className="cc-menu-check">
                  <Ic icon={Trash2} size="xs" />
                </span>
                <span className="cc-menu-label">{trashLabel}</span>
                {trashCount > 0 && <span className="cc-menu-arrow">{trashCount}</span>}
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  )
}

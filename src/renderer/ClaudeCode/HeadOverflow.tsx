// [cc] Room header chips that adapt to the header's real width (not the window: works with any app zoom / split).
// The menu button is [옵션 ▾]: it names the options that are on (short labels: how many).
// Every render the chips in the row are measured with full and short labels (.cc-chip-long hidden by
// ".cc-head.compact"); headFit.ts planHead decides: as is → short labels → the least important chips (priority in
// narrow.config.json) move to a "⋯" menu under the header. The menu is drawn over the chat: useOverlay(true).
// Chips listed in narrow.config.json head.alwaysMenu are in that menu at any width (so "⋯" is there whenever one of
// them is among the items).
// Chips moved to the menu are remounted there (their own popovers keep working inside the menu).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { planHead, sameFit, type FitResult } from './headFit'
import { Ic } from './icons'
import cfg from './narrow.config.json'

export interface HeadItem {
  /** key in narrow.config.json head.priority (unknown keys = least important) */
  key: string
  node: React.ReactNode
}

interface Props {
  /** the .cc-head element (measured: its width, the name, the other buttons) */
  headRef: RefObject<HTMLDivElement | null>
  items: HeadItem[]
  /** dot on "⋯" while the 대화 용량 chip is in the menu */
  level?: '' | 'warn' | 'danger'
  /** changes when another room is shown (closes the menu) */
  roomId: string
  /** width kept for the name place when something else is drawn there (the find box, ChatFind.tsx) */
  mainMin?: number
  /** names of the options inside the menu that are on now (답변 방식을 바꾸는 것만) */
  onNames?: string[]
}

const PRIO: Record<string, number> = cfg.head.priority
const prioOf = (key: string): number => PRIO[key] ?? 99
const ALWAYS_MENU: string[] = cfg.head.alwaysMenu
/** a chip never measured yet (it started in the menu): assumed width until it comes back and is measured */
const GUESS_FULL = 110
const GUESS_COMPACT = 90
/** the [옵션] button before it is measured */
const MORE_W = 62

export function HeadOverflow({ headRef, items, level = '', roomId, mainMin, onNames = [] }: Props): React.JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const widths = useRef(new Map<string, { full: number; compact: number }>())
  const [fit, setFit] = useState<FitResult>({ compact: false, hidden: [] })
  const [tick, setTick] = useState(0)
  const [open, setOpen] = useState(false)
  useOverlay(open)

  // header / row size changed (window, split, zoom, sidebar drag, fonts): measure again
  useEffect(() => {
    const head = headRef.current
    const row = rowRef.current
    if (!head || !row || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setTick((t) => t + 1))
    ro.observe(head)
    ro.observe(row)
    return () => ro.disconnect()
  }, [headRef])

  useLayoutEffect(() => {
    const head = headRef.current
    const row = rowRef.current
    if (!head || !row || head.clientWidth === 0) return // hidden tab: keep the last answer
    // measure the chips in the row in both label modes (class flip, no paint in between)
    const wasCompact = head.classList.contains('compact')
    const els = [...row.children] as HTMLElement[]
    head.classList.remove('compact')
    const full = els.map((el) => el.offsetWidth)
    const moreFull = moreRef.current?.offsetWidth || MORE_W
    head.classList.add('compact')
    const short = els.map((el) => el.offsetWidth)
    const moreShort = moreRef.current?.offsetWidth || MORE_W
    if (!wasCompact) head.classList.remove('compact')
    els.forEach((el, i) => {
      const k = el.dataset.key
      if (k) widths.current.set(k, { full: full[i], compact: short[i] })
    })

    const cs = getComputedStyle(head)
    const gap = parseFloat(cs.columnGap) || 6
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    let others = 0
    let count = 0
    for (const c of [...head.children] as HTMLElement[]) {
      if (c === row || c === moreRef.current || c.classList.contains('cc-head-main')) continue
      if (getComputedStyle(c).position === 'absolute' || c.offsetWidth === 0) continue
      others += c.offsetWidth
      count++
    }
    const name = head.querySelector<HTMLElement>('.cc-head-name')
    const nameMin = mainMin ?? Math.max(72, Math.min(name?.scrollWidth ?? 0, cfg.head.nameMinPx))
    // items in the line: the others + name + row (+ ⋯)
    const avail = head.clientWidth - pad - others - nameMin - gap * (count + 1) - cfg.head.spareMinPx
    const availWithMore = avail - moreShort - gap
    const next = planHead(
      items.map((it) => {
        const w = widths.current.get(it.key)
        return { key: it.key, prio: prioOf(it.key), full: w?.full ?? GUESS_FULL, compact: w?.compact ?? GUESS_COMPACT }
      }),
      avail,
      availWithMore,
      gap,
      ALWAYS_MENU,
      Math.max(0, moreFull - moreShort),
      cfg.head.alwaysRow
    )
    if (!sameFit(next, fit)) setFit(next)
  })

  // menu: closes on another room, a click outside it, Esc, or when nothing is left in it
  useEffect(() => setOpen(false), [roomId])
  // the name place changed (the find box opened from this menu or closed): the menu has done its job
  useEffect(() => setOpen(false), [mainMin])
  useEffect(() => {
    if (!fit.hidden.length) setOpen(false)
  }, [fit.hidden.length])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      if (!moreRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      // a chip's own popover inside the menu closes first
      if (e.key !== 'Escape' || e.isComposing || moreRef.current?.querySelector('.cc-modelpop, .cc-ctxpop')) return
      setOpen(false)
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  // keep the compact class in step with React (the measuring above flips it directly)
  useLayoutEffect(() => {
    headRef.current?.classList.toggle('compact', fit.compact)
  })

  const hidden = new Set(fit.hidden)
  const inRow = items.filter((it) => !hidden.has(it.key))
  const inMenu = items.filter((it) => hidden.has(it.key))
  const ctxHidden = hidden.has('ctx')
  // room left under the header (a low pane, 격자 4분할): the menu scrolls inside it
  const head = headRef.current
  const menuMax = Math.max(120, (head?.parentElement?.clientHeight ?? 600) - (head?.offsetHeight ?? 46) - 12)
  void tick // re-render on resize; the measuring effect does the rest

  return (
    <>
      <div className="cc-hrow" ref={rowRef}>
        {inRow.map((it) => (
          <div key={it.key} className="cc-hitem" data-key={it.key}>
            {it.node}
          </div>
        ))}
      </div>
      {inMenu.length > 0 && (
        <div className="cc-hmore" ref={moreRef}>
          <button
            className={`cc-chip cc-chip-btn cc-hmore-btn${open || onNames.length ? ' on' : ''}${ctxHidden && level ? ` ${level}` : ''}`}
            title={cfg.head.menuTip + (onNames.length ? `\n켜짐: ${onNames.join(', ')}` : '')}
            aria-label={cfg.head.menuLabel + (onNames.length ? ` (켜짐: ${onNames.join(', ')})` : '')}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <Ic icon={SlidersHorizontal} size="xs" />
            {onNames.length > 0 && <span className="cc-chip-long">{`${cfg.head.menuLabel}: ${onNames.join(' · ')}`}</span>}
            <span className={onNames.length ? 'cc-opt-short' : undefined}>
              {cfg.head.menuLabel}
              {onNames.length ? ` ${onNames.length}` : ''}
            </span>
            <Ic icon={ChevronDown} size="xs" />
          </button>
          {open && (
            <div
              className="cc-hmenu"
              role="menu"
              aria-label={cfg.head.menuLabel}
              style={{ '--cc-hmenu-max': `${menuMax}px` } as React.CSSProperties}
              onClick={() => {
                // a chip that opened a full window (결과물 …) must not leave this menu open behind it. A window drawn
                // inside the menu (승인 규칙, Unity) lives in the chip itself, so the menu has to stay for those.
                requestAnimationFrame(() => {
                  const outside = [...document.querySelectorAll('.cx-backdrop')].some((el) => !moreRef.current?.contains(el))
                  if (outside) setOpen(false)
                })
              }}
            >
              {inMenu.map((it) => (
                <div key={it.key} className="cc-hitem" data-key={it.key}>
                  {it.node}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
}

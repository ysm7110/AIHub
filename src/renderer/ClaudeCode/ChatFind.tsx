// [cc] "이 방에서 찾기" (Ctrl+F / [⋯] 메뉴): drawn in the room header in place of the room name (ChatView.tsx).
// Finds in the text drawn in this pane's chat list (messages, answers incl. code, errors, notes, the answer being
// written, opened logs; nothing inside a closed <details>), counts "n/전체", steps with Enter / Shift+Enter and
// paints the hits with the CSS Custom Highlight API (no DOM change; ::highlight(cc-find) in claude-code.css).
// Without that API (feature check) it still counts and scrolls, just without paint. No main / DB call.
// Pure parts (matching, order, wrap, first pick): ./chatFindCore.ts. Words and numbers: ./find.config.json.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Ic } from './icons'
import { capInOrder, countLabel, findInRuns, isImeKey, normQuery, pickInitial, placeholderFor, reselect, stepIndex } from './chatFindCore'
import cfg from './find.config.json'

export const FIND_CFG = cfg

// ---------- highlight registry ----------
// One pair of highlight names for the whole window (::highlight() names are fixed in CSS), shared by every split
// pane: each pane adds / removes only its own ranges, so panes never clear each other's paint.

interface Paint {
  all: Highlight
  now: Highlight
}
let paintReg: Paint | null | undefined
function paintRegistry(): Paint | null {
  if (paintReg !== undefined) return paintReg
  try {
    if (typeof Highlight !== 'function' || typeof CSS === 'undefined' || !('highlights' in CSS) || !CSS.highlights) {
      return (paintReg = null)
    }
    const all = new Highlight()
    const now = new Highlight()
    now.priority = 1 // drawn over the other hits
    CSS.highlights.set('cc-find', all)
    CSS.highlights.set('cc-find-now', now)
    paintReg = { all, now }
  } catch {
    paintReg = null
  }
  return paintReg
}

// ---------- reading the chat list ----------

/** what is searched (outermost match only) and what is not */
const ROOTS = '.cc-msg, [data-mid], .cc-log, .cc-tool, [data-run-changes]'
/** never searched: the live progress (steps + a clock ticking every second, RunLog.tsx LiveRunLog) */
const OUT = '.cc-live, [hidden]'
const BLOCK = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, summary, div, tr'
const SKIP = 'button, svg, style, script, textarea, input, select, [hidden], [aria-hidden="true"], .cc-sched-tag'

/** inside a folded <details> (its summary too): not searched until it is opened */
function folded(el: Element, root: Element): boolean {
  for (let e: Element | null = el; e; e = e.parentElement) {
    if (e instanceof HTMLDetailsElement && !e.open) return true
    if (e === root) break
  }
  return false
}

/** searched blocks of the list, in screen (DOM) order */
function rootsOf(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(ROOTS)].filter((el) => !el.parentElement?.closest(ROOTS) && !el.closest(OUT))
}

/** the searched block an element is in (null: a change there does not matter, e.g. the ticking clock) */
function rootOf(el: Element | null, list: HTMLElement): Element | null {
  let r = el?.closest(ROOTS) ?? null
  if (!r || !list.contains(r) || r.closest(OUT)) return null
  for (let up = r.parentElement?.closest(ROOTS); up && list.contains(up); up = up.parentElement?.closest(ROOTS)) r = up
  return r
}

/** a message / log / answer block came or went */
const bringsRoots = (nodes: NodeList): boolean =>
  [...nodes].some((n) => n instanceof Element && (n.matches(ROOTS) || !!n.querySelector(ROOTS)))

/** stable name of a block: its message id, the run of a changed-files block, the answer being written, else its place */
function rootKeyOf(root: HTMLElement, i: number): string {
  if (root.classList.contains('streaming')) return 'live'
  return root.dataset.mid ?? (root.dataset.runChanges ? `c${root.dataset.runChanges}` : `n${i}`)
}

/** hits in one block (at most `limit`) */
function searchRoot(root: HTMLElement, query: string, limit: number): Range[] {
  const runs: string[][] = []
  const runNodes: Text[][] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const p = n.parentElement
      if (!p || !n.nodeValue || p.closest(SKIP) || folded(p, root)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    }
  })
  let block: Element | null = null
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    let b = n.parentElement!.closest(BLOCK)
    if (!b || !root.contains(b)) b = root
    if (b !== block || !runs.length) {
      block = b
      runs.push([])
      runNodes.push([])
    }
    runs[runs.length - 1].push(n.nodeValue ?? '')
    runNodes[runNodes.length - 1].push(n)
  }
  const ranges: Range[] = []
  for (const h of findInRuns(runs, query, limit).hits) {
    const nodes = runNodes[h.run]
    try {
      const r = document.createRange()
      r.setStart(nodes[h.startPiece], h.startOffset)
      r.setEnd(nodes[h.endPiece], h.endOffset)
      ranges.push(r)
    } catch {
      /* the text changed under us: counted again on the next change */
    }
  }
  return ranges
}

// ---------- the box ----------

interface Props {
  roomName: string
  listRef: RefObject<HTMLDivElement | null>
  /** ChatView's "follow the newest output": stopped while a hit is chosen */
  stick: { current: boolean }
  /** ChatView's onScroll ignores scrolls made by this box until this time (performance.now()) */
  scrollPin: { current: number }
  /** text to start with (picked chat text on Ctrl+F); `tick` changes on every Ctrl+F (focus + select again) */
  seed: { text: string; tick: number }
  onClose: () => void
}

export function ChatFind({ roomName, listRef, stick, scrollPin, seed, onClose }: Props): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(seed.text)
  const [query, setQuery] = useState(seed.text)
  const [composing, setComposing] = useState(false)
  const [view, setView] = useState({ index: -1, total: 0, over: false })
  /** hits per block (only changed blocks are searched again) */
  const cache = useRef(new Map<Element, Range[]>())
  const hits = useRef<{ ranges: Range[]; keys: string[] }>({ ranges: [], keys: [] })
  const index = useRef(-1)
  const key = useRef<string | null>(null)
  /** this pane's ranges in the shared highlights */
  const painted = useRef<{ all: Set<Range>; now: Range | null }>({ all: new Set(), now: null })

  /** the shared highlights get only what changed */
  const paint = useCallback((): void => {
    const reg = paintRegistry()
    if (!reg) return
    const next = new Set(hits.current.ranges)
    for (const r of painted.current.all) if (!next.has(r)) reg.all.delete(r)
    for (const r of next) if (!painted.current.all.has(r)) reg.all.add(r)
    const now = index.current >= 0 ? (hits.current.ranges[index.current] ?? null) : null
    if (painted.current.now !== now) {
      if (painted.current.now) reg.now.delete(painted.current.now)
      if (now) reg.now.add(now)
    }
    painted.current = { all: next, now }
  }, [])

  const publish = useCallback((over: boolean): void => {
    key.current = index.current >= 0 ? (hits.current.keys[index.current] ?? null) : null
    setView({ index: index.current, total: hits.current.ranges.length, over })
    paint()
  }, [paint])

  /** count again in screen order; blocks not in `dirty` (and seen before) keep their hits. Returns "more than max". */
  const gather = useCallback(
    (dirty: Set<Element> | 'all'): boolean => {
      const list = listRef.current
      if (!list || !normQuery(query)) {
        cache.current = new Map()
        hits.current = { ranges: [], keys: [] }
        return false
      }
      const roots = rootsOf(list)
      const next = new Map<Element, Range[]>()
      const per = roots.map((root) => {
        const old = dirty === 'all' || dirty.has(root) ? undefined : cache.current.get(root)
        const r = old ?? searchRoot(root, query, cfg.max + 1)
        next.set(root, r)
        return r
      })
      cache.current = next
      const { take, over } = capInOrder(
        per.map((r) => r.length),
        cfg.max
      )
      const ranges: Range[] = []
      const keys: string[] = []
      roots.forEach((root, i) => {
        const rk = rootKeyOf(root, i)
        for (let k = 0; k < take[i]; k++) {
          ranges.push(per[i][k])
          keys.push(`${rk}:${k}`)
        }
      })
      hits.current = { ranges, keys }
      return over
    },
    [listRef, query]
  )

  /** the view-based first pick: the lowest hit on screen, else the nearest above it */
  const firstPick = useCallback((): number => {
    const list = listRef.current
    if (!list) return -1
    return pickInitial(
      hits.current.ranges.map((r) => r.getBoundingClientRect().top),
      list.getBoundingClientRect().bottom
    )
  }, [listRef])

  /** scroll the list so the hit is in the middle (only on the person's request); the follow-the-bottom stops */
  const scrollTo = (r: Range | undefined, onlyIfHidden: boolean): void => {
    const list = listRef.current
    if (!r || !list) return
    stick.current = false // also when it is on screen already: new output must not push it away
    const rect = r.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (onlyIfHidden && rect.top >= box.top && rect.bottom <= box.bottom) return
    scrollPin.current = performance.now() + 300 // this scroll is the box's, not the person's (ChatView onScroll)
    list.scrollTop += rect.top - box.top - (list.clientHeight - rect.height) / 2
  }

  // a new search: count everything, choose the hit on screen (or the nearest above it) and show it
  useLayoutEffect(() => {
    const over = gather('all')
    index.current = firstPick()
    key.current = null
    publish(over)
    scrollTo(hits.current.ranges[index.current], true)
  }, [query])

  // the chat changed (new message, answer being written, markdown drawn late, a log opened / folded): count again
  // only the blocks that changed, keep the chosen hit, never scroll. Changes outside the searched blocks (the
  // ticking progress clock, cards, buttons) are ignored.
  useEffect(() => {
    const list = listRef.current
    if (!list || typeof MutationObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | undefined
    let dirty = new Set<Element>()
    const mo = new MutationObserver((records) => {
      let hit = false
      for (const rec of records) {
        const el = rec.target instanceof Element ? rec.target : rec.target.parentElement
        const root = rootOf(el, list)
        if (root) {
          dirty.add(root)
          hit = true
        } else if (rec.type === 'childList' && (bringsRoots(rec.addedNodes) || bringsRoots(rec.removedNodes))) {
          hit = true
        }
      }
      if (!hit || timer) return
      timer = setTimeout(() => {
        timer = undefined
        const d = dirty
        dirty = new Set()
        const over = gather(d)
        index.current = reselect(key.current, index.current, hits.current.keys, firstPick)
        publish(over)
      }, cfg.waitMs)
    })
    mo.observe(list, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open'] })
    return () => {
      mo.disconnect()
      if (timer) clearTimeout(timer)
    }
  }, [listRef, gather, firstPick, publish])

  // typed text is searched after a short wait, never in the middle of a Korean composition
  useEffect(() => {
    if (composing) return
    const t = setTimeout(() => setQuery(value), cfg.waitMs)
    return () => clearTimeout(t)
  }, [value, composing])

  // Ctrl+F again (or with newly picked text): focus and select the box
  useEffect(() => {
    if (seed.text) setValue(seed.text)
    const el = input.current
    if (el) {
      el.focus()
      el.select()
    }
  }, [seed])

  // closing: this pane's paint goes away (other panes keep theirs)
  useEffect(
    () => () => {
      const reg = paintRegistry()
      if (!reg) return
      for (const r of painted.current.all) reg.all.delete(r)
      if (painted.current.now) reg.now.delete(painted.current.now)
    },
    []
  )

  const go = (dir: 1 | -1): void => {
    const ranges = hits.current.ranges
    index.current = stepIndex(index.current, ranges.length, dir)
    publish(view.over)
    scrollTo(ranges[index.current], false)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isImeKey(e.nativeEvent)) return // the key belongs to the Korean composition
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (normQuery(value) !== normQuery(query)) setQuery(value) // not searched yet: search first
      else go(e.shiftKey ? -1 : 1)
    }
  }

  const label = countLabel(view.index, view.total, view.over, cfg.max, query, cfg.text)
  const none = !!normQuery(query) && view.total === 0
  const keep = (e: React.MouseEvent): void => e.preventDefault() // the box keeps the focus (Enter goes on working)

  return (
    <div className="cc-head-main cc-find" role="search">
      <input
        ref={input}
        className="cc-find-input"
        value={value}
        maxLength={cfg.selectionMax}
        placeholder={placeholderFor(cfg.text.placeholder, roomName, cfg.roomNameMax)}
        aria-label={cfg.text.label}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={(e) => {
          setComposing(false)
          setValue(e.currentTarget.value)
        }}
        onKeyDown={onKeyDown}
      />
      <span className={`cc-find-count${none ? ' none' : ''}`} aria-live="polite">
        {label}
      </span>
      <button
        className="cc-icon cc-find-prev"
        title={cfg.text.prev}
        aria-label={cfg.text.prev}
        disabled={view.total === 0}
        onMouseDown={keep}
        onClick={() => go(-1)}
      >
        <Ic icon={ChevronUp} size="md" />
      </button>
      <button
        className="cc-icon cc-find-next"
        title={cfg.text.next}
        aria-label={cfg.text.next}
        disabled={view.total === 0}
        onMouseDown={keep}
        onClick={() => go(1)}
      >
        <Ic icon={ChevronDown} size="md" />
      </button>
      <button className="cc-icon cc-find-x" title={cfg.text.close} aria-label={cfg.text.close} onClick={onClose}>
        <Ic icon={X} size="md" />
      </button>
    </div>
  )
}

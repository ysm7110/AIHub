// [cc] 작업실: a side panel (right of the chat) that shows what every AI of every room is doing right now.
// Design: docs/mockups/workroom.html "✔ 합의안". Top to bottom: the head ("방 · AI" + what it does now), one line
// "모든 방 [내 답 필요 N건 ▾] [문제 N건 ▾] AI N명 작업 중" (a button unfolds that list), then one folding box per
// room with its AI tree (the AI that leads the room, the sub-agents and helpers it handed work to). The same tree is
// drawn downwards in a narrow panel (.vert) and sideways in a wide one (.org).
// Read-only: nothing is approved or answered here, a click only goes to the room. The rooms and trees are made in
// main (cc:workroom, from memory; no model call); this file draws them and asks again when a room event arrives (at
// most a few times per second) or every few seconds. What the screen decides (head line, folding, "N분째") is in
// src/shared/workroomView.ts. States are shown with icon + Korean word + colour together. Only three things move:
// the "일하는 중" icon turns slowly, a card glows for a moment when its state just changed, and a branch line turns
// green for a moment when work was just handed over (workroom.css; all off with prefers-reduced-motion).
import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { CcEngine, CcWorkroom, CcWrNode, CcWrOutside, CcWrRoom, CcWrState, CcWrTodo, CcWrUi } from '../../shared/ipc'
import { agoText, fill, foldOf, josa, panelFit, pickHead, progressView, roomOpen, roomResting, treeWide } from '../../shared/workroomView'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import { enginePrefix } from './labels'
import { goToRoom } from './nav'
import { requestJump } from './store'
import './workroom.css'

// ---------- icons (inline line icons, as in docs/mockups/workroom.html) ----------

/** svg inner parts: p = path d, c = circle [cx, cy, r], r = rect [x, y, w, h, rx] */
interface Shape {
  p?: string[]
  c?: [number, number, number][]
  r?: [number, number, number, number, number][]
  /** thicker strokes (the three dots of 대기 중) */
  bold?: boolean
}
const SHAPES = {
  // states
  work: { p: ['M21 12a9 9 0 1 1-6.2-8.6'] },
  wait: { p: ['M4 4h16v12H10l-6 5z', 'M9.8 8.5a2.2 2.2 0 1 1 3.4 1.8c-.7.5-1.2.9-1.2 1.6M12 13.9v.1'] },
  error: { p: ['M12 3l10 18H2z', 'M12 10v5M12 17.9v.1'] },
  ready: { p: ['M6 12v.1M12 12v.1M18 12v.1'], bold: true },
  done: { c: [[12, 12, 9]], p: ['M8 12.5l3 3 5-6'] },
  // panel
  chev: { p: ['M9 6l6 6-6 6'] },
  folder: { p: ['M3 7h6l2 2h10v10H3z'] },
  todo: { p: ['M4 7l2 2 3-3M13 7h7M4 16l2 2 3-3M13 16h7'] },
  outside: { p: ['M14 4h6v6M20 4l-9 9', 'M18 14v6H4V6h6'] },
  // AI marks when resources/ai-*.png cannot be used
  aiClaude: { p: ['M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4'] },
  aiCodex: { p: ['M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z', 'M12 9v6'] },
  aiAntigravity: { p: ['M4 20L12 4l8 16', 'M8.5 14h7'] },
  // agent icons a person may register (config/workroom.default.json agentIcons)
  compass: { c: [[12, 12, 9]], p: ['M15.5 8.5l-2 5-5 2 2-5z'] },
  palette: { p: ['M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-2 0-1.4 1-2 2.4-2H18a3 3 0 0 0 3-3c0-5-4-9-9-9z', 'M7.5 11.5v.1M10 7.5v.1M14.5 7.5v.1'] },
  bars: { p: ['M5 20V11M12 20V4M19 20v-6'] },
  search: { c: [[11, 11, 6]], p: ['M16 16l4 4'] },
  bot: { r: [[5, 8, 14, 10, 2]], p: ['M12 8V5M9.5 12.5v1M14.5 12.5v1'] },
  window: { r: [[3, 5, 18, 14, 2]], p: ['M3 9h18'] },
  globe: { c: [[12, 12, 9]], p: ['M3 12h18', 'M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'] },
  chat: { p: ['M4 5h16v11H10l-5 4v-4H4z'] },
  code: { p: ['M9 8l-4 4 4 4M15 8l4 4-4 4'] },
  list: { p: ['M8 7h12M8 12h12M8 17h12M4 7v.1M4 12v.1M4 17v.1'] },
  wrench: { p: ['M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.500-5.500a4 4 0 0 0 5-5l-2.500 2.500-2.500-2.500z'] },
  box: { p: ['M4 8l8-4 8 4v8l-8 4-8-4z', 'M4 8l8 4 8-4M12 12v8'] },
  coin: { c: [[12, 12, 9]], p: ['M14.500 9.500c-.500-1-1.500-1.500-2.500-1.500-1.500 0-2.500.800-2.500 2s1 1.700 2.500 2 2.500.800 2.500 2-1 2-2.500 2c-1 0-2-.500-2.500-1.500M12 6.500V8M12 16v1.500'] }
} satisfies Record<string, Shape>
type IconName = keyof typeof SHAPES

function WrIcon({ name }: { name: IconName }): React.JSX.Element {
  const s: Shape = SHAPES[name]
  return (
    <svg className={`wr-i${s.bold ? ' bold' : ''}`} viewBox="0 0 24 24" aria-hidden>
      {s.c?.map((c) => <circle key={c.join()} cx={c[0]} cy={c[1]} r={c[2]} />)}
      {s.r?.map((r) => <rect key={r.join()} x={r[0]} y={r[1]} width={r[2]} height={r[3]} rx={r[4]} />)}
      {s.p?.map((d) => <path key={d} d={d} />)}
    </svg>
  )
}

// ---------- AI marks ----------

// resources/ai-claude.png, ai-codex.png, ai-antigravity.png: picked up at build time when the files exist (Vite
// copies them into the renderer bundle, so the packaged app needs nothing else). A missing or unreadable file falls
// back to the inline line marks above.
const AI_FILES = import.meta.glob('../../../resources/ai-*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const AI_IMG: Partial<Record<CcEngine, string>> = {}
for (const [path, url] of Object.entries(AI_FILES)) {
  const m = /ai-(claude|codex|antigravity)\.png$/.exec(path)
  if (m && typeof url === 'string') AI_IMG[m[1] as CcEngine] = url
}
const AI_SVG: Record<CcEngine, IconName> = { claude: 'aiClaude', codex: 'aiCodex', antigravity: 'aiAntigravity' }
/** pictures that failed to load in this session */
const brokenImg = new Set<string>()

function Avatar({ node, t }: { node: Pick<CcWrNode, 'engine' | 'icon'>; t: T }): React.JSX.Element {
  const src = AI_IMG[node.engine]
  const [, redraw] = useState(0)
  if (node.icon && node.icon in SHAPES) {
    return (
      <span className="wr-av">
        <WrIcon name={node.icon as IconName} />
      </span>
    )
  }
  const name = t(`name.${node.engine}`)
  if (src && !brokenImg.has(src)) {
    return (
      <span className="wr-av img" title={name}>
        <img
          src={src}
          alt={name}
          draggable={false}
          onError={() => {
            brokenImg.add(src)
            redraw((n) => n + 1)
          }}
        />
      </span>
    )
  }
  return (
    <span className={`wr-av ai-${node.engine}`} title={name}>
      <WrIcon name={AI_SVG[node.engine]} />
    </span>
  )
}

// ---------- settings the panel needs before main answered ----------

const FALLBACK_PANEL: CcWrUi['panel'] = { defaultWidth: 360, minWidth: 300, maxWidth: 1100, chatMinWidth: 420, wideAt: 560 }
/** panel sizes of the last answer (config/workroom.default.json + the person's workroom.user.json) */
let lastPanel: CcWrUi['panel'] = FALLBACK_PANEL

const load = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const save = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* ignore */
  }
}

const WIDTH_KEY = 'cc.workroom.width'
const openKey = (e: CcEngine, pane: number): string => `${enginePrefix(e)}.pane.${pane}.workroom`

// ---------- open / width / "does it fit next to the chat" ----------

export interface WorkroomPanelState {
  /** draw the panel now */
  shown: boolean
  /** drawn over the chat (the pane is too narrow to keep the chat readable next to it) */
  overlay: boolean
  /** width it is drawn with (the wanted width, made smaller so the chat keeps its least width) */
  width: number
  /** widest it may be dragged to now */
  maxNow: number
  setWidth: (w: number) => void
  toggle: () => void
  close: () => void
}

/**
 * Remembered per engine tab and pane (default: closed); the width is shared by all of them.
 * paneWidth = the pane's width, sideWidth = the room list's width when it is drawn next to the chat (else 0).
 * The panel gets narrower (down to panel.minWidth) so the chat keeps panel.chatMinWidth. When even that does not fit,
 * the panel is folded whatever the saved choice is and the button opens it OVER the chat instead (closed by a click
 * outside, Esc or going to a room), like the room list in a very narrow pane (useSidebar.ts).
 */
export function useWorkroomPanel(engine: CcEngine, pane: number, paneWidth: number, sideWidth: number): WorkroomPanelState {
  const [saved, setSaved] = useState(() => load(openKey(engine, pane)) === '1')
  const [peek, setPeek] = useState(false)
  const [want, setWant] = useState(() => {
    const v = Number(load(WIDTH_KEY))
    return v > 0 ? v : lastPanel.defaultWidth
  })
  useEffect(() => setSaved(load(openKey(engine, pane)) === '1'), [engine, pane])

  const fit = panelFit(paneWidth, sideWidth, want, lastPanel)
  const fits = fit.fits
  useEffect(() => {
    if (fits) setPeek(false)
  }, [fits])
  useEffect(() => {
    if (!peek) return
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.cx-backdrop, .cc-menu')) return
      setPeek(false)
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [peek])

  const setWidth = useCallback((w: number) => {
    const c = Math.round(Math.max(lastPanel.minWidth, Math.min(lastPanel.maxWidth, w)))
    setWant(c)
    save(WIDTH_KEY, String(c))
  }, [])
  const toggle = useCallback(() => {
    if (!fits) return setPeek((v) => !v)
    setSaved((v) => {
      save(openKey(engine, pane), v ? '0' : '1')
      return !v
    })
  }, [fits, engine, pane])
  const close = useCallback(() => {
    if (!fits) return setPeek(false)
    save(openKey(engine, pane), '0')
    setSaved(false)
  }, [fits, engine, pane])

  const maxNow = paneWidth > 0 && fits ? Math.min(lastPanel.maxWidth, paneWidth - sideWidth - lastPanel.chatMinWidth) : lastPanel.maxWidth
  return { shown: fits ? saved : peek, overlay: !fits && peek, width: fit.width, maxNow, setWidth, toggle, close }
}

/** Width of an element (0 until measured / while its tab is hidden). */
export function useElWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      const v = Math.round(entry.contentRect.width)
      if (v > 0) setW(v)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, w]
}

// ---------- data ----------

const REFRESH_MIN_MS = 400
/** how long a branch line stays green after work was handed over / a card glows after its state changed */
const FLOW_MS = 2500
const JUST_MS = 1500
/** "N분째" is counted again this often */
const TICK_MS = 15_000

interface Data {
  snap: CcWorkroom | null
  failed: boolean
  outside: CcWrOutside[]
  allIdle: boolean
  setAllIdle: (v: boolean) => void
}

function useWorkroomData(keep: string | null): Data {
  const [snap, setSnap] = useState<CcWorkroom | null>(null)
  const [failed, setFailed] = useState(false)
  const [outside, setOutside] = useState<CcWrOutside[]>([])
  const [allIdle, setAllIdle] = useState(false)
  const reqRef = useRef({ allIdle, keep })
  reqRef.current = { allIdle, keep }
  const pollMs = (snap?.ui.pollSeconds ?? 4) * 1000
  const outsideOn = snap?.ui.outside.enabled ?? false
  const outsideMs = (snap?.ui.outside.pollSeconds ?? 30) * 1000

  const ask = useRef<() => void>(() => undefined)
  useEffect(() => {
    let alive = true
    let busy = false
    let again = false
    let last = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = (): void => {
      if (!alive || document.visibilityState === 'hidden') return
      if (busy) {
        again = true
        return
      }
      busy = true
      last = Date.now()
      const { allIdle: all, keep: k } = reqRef.current
      window.hub
        .invoke('cc:workroom', { allIdle: all, ...(k ? { keep: k } : {}) })
        .then(
          (s) => {
            if (!alive) return
            if (s?.ui?.panel) lastPanel = s.ui.panel
            setSnap(s)
            setFailed(false)
          },
          () => alive && setFailed(true)
        )
        .finally(() => {
          busy = false
          if (again) {
            again = false
            soon()
          }
        })
    }
    /** ask again, but not more often than every REFRESH_MIN_MS */
    const soon = (): void => {
      if (timer || !alive) return
      timer = setTimeout(
        () => {
          timer = null
          run()
        },
        Math.max(0, REFRESH_MIN_MS - (Date.now() - last))
      )
    }
    ask.current = soon
    run()
    // every room event except streamed answer text may change the picture (also rooms not open in any pane)
    const off = window.hub.on('cc:event', (ev) => {
      if (ev.type !== 'delta') soon()
    })
    const poll = setInterval(soon, pollMs)
    document.addEventListener('visibilitychange', soon)
    return () => {
      alive = false
      off()
      clearInterval(poll)
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', soon)
    }
  }, [pollMs])

  useEffect(() => ask.current(), [allIdle, keep])

  // 앱 밖 실행: main reads the 자동 실행 보기 list (file sizes and times), so this one is asked rarely
  useEffect(() => {
    if (!outsideOn) return setOutside([])
    let alive = true
    const run = (): void => {
      if (document.visibilityState === 'hidden') return
      window.hub.invoke('cc:workroomOutside').then(
        (rows) => alive && setOutside(Array.isArray(rows) ? rows : []),
        () => undefined
      )
    }
    run()
    const t = setInterval(run, outsideMs)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [outsideOn, outsideMs])

  return { snap, failed, outside, allIdle, setAllIdle }
}

/** The two short lights: flow = work was just handed to that AI (its branch line), just = its state just changed
 *  (its card). Keys are "<room id>/<node id>". The first picture only sets the baseline. */
function useLights(snap: CcWorkroom | null): { flow: Set<string>; just: Set<string> } {
  const seen = useRef<Map<string, CcWrState> | null>(null)
  const [flow, setFlow] = useState<Set<string>>(() => new Set())
  const [just, setJust] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    if (!snap) return
    const now = new Map<string, CcWrState>()
    const handed: string[] = []
    const changed: string[] = []
    for (const r of snap.rooms) {
      const walk = (n: CcWrNode): void => {
        const key = `${r.roomId}/${n.id}`
        now.set(key, n.state)
        const was = seen.current?.get(key)
        if (seen.current && was !== n.state) {
          if (was !== undefined) changed.push(key)
          if (n.kind !== 'main' && n.state === 'work') handed.push(key)
        }
        n.children.forEach(walk)
      }
      walk(r.root)
    }
    seen.current = now
    const light = (keys: string[], set: typeof setFlow, ms: number): ReturnType<typeof setTimeout> | null => {
      if (!keys.length) return null
      set((cur) => new Set([...cur, ...keys]))
      return setTimeout(() => {
        set((cur) => {
          const next = new Set(cur)
          for (const k of keys) next.delete(k)
          return next
        })
      }, ms)
    }
    // the timers are left to run out on purpose: a newer picture must not keep an older light on for ever
    light(handed, setFlow, FLOW_MS)
    light(changed, setJust, JUST_MS)
  }, [snap])
  return { flow, just }
}

// ---------- drawing ----------

type T = (key: string, vars?: Record<string, string | number>) => string

interface TreeCtx {
  room: CcWrRoom
  t: T
  now: number
  foldAt: number
  flow: Set<string>
  just: Set<string>
  unfold: Record<string, boolean>
  onFold: (key: string, open: boolean) => void
  onGo: (room: CcWrRoom) => void
  /** hover text of the cards (default: "누르면 그 방으로 가요") */
  cardTitle?: string
}

function Card({ node, parent, ctx }: { node: CcWrNode; parent: CcWrNode | null; ctx: TreeCtx }): React.JSX.Element {
  const { t, room } = ctx
  const ago = agoText(node, ctx.now, t)
  const prog = node.progress ? progressView(node.progress, t) : null
  const go = (): void => ctx.onGo(room)
  return (
    <div
      className={`wr-card st-${node.state}${ctx.just.has(`${room.roomId}/${node.id}`) ? ' just' : ''}`}
      role="button"
      tabIndex={0}
      title={ctx.cardTitle ?? t('cardTitle')}
      onClick={go}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          go()
        }
      }}
    >
      <div className="wr-ch">
        <Avatar node={node} t={t} />
        <span className="wr-nm">
          <b title={node.name}>{node.name}</b>
          {!parent && <span className="wr-tag">{t('mainTag')}</span>}
        </span>
        <span className="wr-st">
          <WrIcon name={node.state} />
          {t(`state.${node.state}`)}
        </span>
      </div>
      {parent && <div className="wr-by">{t('by', { name: parent.name, josa: josa(parent.name) })}</div>}
      {node.task && (
        <div className="wr-task" title={node.task}>
          {t('task', { task: node.task })}
        </div>
      )}
      <div className="wr-msg">
        {node.text}
        {ago.text && <span className={`wr-ago${ago.quiet ? ' quiet' : ''}`}>{ago.text}</span>}
      </div>
      {prog && (
        <div className={`wr-prog${prog.all ? ' all' : ''}`}>
          <WrIcon name="todo" />
          <span>{prog.text}</span>
          {!prog.all && (
            <span className="wr-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={prog.pct}>
              <i style={{ width: `${prog.pct}%` }} />
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function Branch({ node, parent, ctx }: { node: CcWrNode; parent: CcWrNode | null; ctx: TreeCtx }): React.JSX.Element {
  const key = `${ctx.room.roomId}/${node.id}`
  const fold = foldOf(node, ctx.foldAt)
  const folded = fold.can && !ctx.unfold[key]
  return (
    <li className={ctx.flow.has(key) ? 'flow' : undefined}>
      <i className="wr-ah" aria-hidden />
      <Card node={node} parent={parent} ctx={ctx} />
      {node.children.length > 0 && (
        <ul className={folded ? 'allfold' : undefined}>
          {!folded && node.children.map((c) => <Branch key={c.id} node={c} parent={node} ctx={ctx} />)}
          {fold.can && (
            <li className="wr-foldli">
              <button className="wr-foldb" aria-expanded={!folded} onClick={() => ctx.onFold(key, folded)}>
                {folded ? ctx.t('foldClosed', { n: fold.count }) : ctx.t('foldOpen')}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

/** "일하는 중 2 · 내 답을 기다림 1" (없으면 "모두 쉼") */
function Counts({ room, t }: { room: CcWrRoom; t: T }): React.JSX.Element {
  const shown = (['work', 'wait', 'error'] as CcWrState[]).filter((s) => room.counts[s] > 0)
  if (!shown.length) return <span className="wr-cnt st-ready">{t('allIdle')}</span>
  return (
    <>
      {shown.map((s, i) => (
        <span key={s} className={`wr-cnt st-${s}`}>
          {i > 0 && <span className="wr-sep"> · </span>}
          {t(`state.${s}`)} {room.counts[s]}
        </span>
      ))}
    </>
  )
}

interface PanelProps {
  panel: WorkroomPanelState
  /** the room this pane shows now (the head line prefers its work; its box is open and tagged "보는 중") */
  selRoomId: string | null
  /** open 자동 실행 보기 (앱 밖 실행 rows) */
  onOpenWatch: () => void
}

export function WorkroomPanel({ panel, selRoomId, onOpenWatch }: PanelProps): React.JSX.Element {
  const { snap, failed, outside, allIdle, setAllIdle } = useWorkroomData(selRoomId)
  const { flow, just } = useLights(snap)
  /** rooms the person folded / unfolded by hand */
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  /** "끝난 AI N명" lines the person unfolded */
  const [unfold, setUnfold] = useState<Record<string, boolean>>({})
  /** which list is unfolded under the buttons */
  const [listOpen, setListOpen] = useState<'wait' | 'error' | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])
  const text = snap?.ui.text
  const t: T = (key, vars) => fill(text?.[key] ?? '', vars)

  // wide panel: the branches spread sideways
  const [bodyRef, bodyW] = useElWidth()
  const wideAt = snap?.ui.panel.wideAt ?? FALLBACK_PANEL.wideAt

  // the head keeps the work it shows until that ends or the looked-at room changes (workroomView.ts pickHead)
  const headMemo = useRef<{ key: string | null; sel: string | null }>({ key: null, sel: null })
  const head = snap ? pickHead(headMemo.current.key, headMemo.current.sel, snap.rooms, selRoomId) : null
  if (snap) headMemo.current = { key: head?.key ?? null, sel: selRoomId }

  const nWait = snap?.waits.length ?? 0
  const nErr = snap?.problems.length ?? 0
  const openList = listOpen === 'wait' ? (nWait ? 'wait' : null) : listOpen === 'error' ? (nErr ? 'error' : null) : null
  const listRows: CcWrTodo[] = !snap || !openList ? [] : openList === 'wait' ? snap.waits : snap.problems

  const go = (roomId: string, engine: CcEngine): void => {
    // its "문제 생김" note is cleared once the person goes to look
    void window.hub.invoke('cc:workroomSeen', { roomId }).catch(() => undefined)
    goToRoom(roomId, engine)
    // the cards, the live progress and an error are at the end of the room's chat (messageId < 0 = newest)
    requestJump(roomId, -1)
    if (panel.overlay) panel.close()
  }
  const goRoom = (r: CcWrRoom): void => go(r.roomId, r.engine)

  // ---- width: drag the left edge ----
  const [drag, setDrag] = useState<{ x: number; w: number; el: HTMLElement } | null>(null)
  const dragW = useRef<number | null>(null)
  useOverlay(!!drag)
  const { setWidth, maxNow } = panel
  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent): void => {
      const v = Math.round(Math.max(lastPanel.minWidth, Math.min(maxNow, drag.w - (e.clientX - drag.x))))
      dragW.current = v
      drag.el.style.setProperty('--wr-w', `${v}px`)
    }
    const up = (): void => {
      if (dragW.current !== null) setWidth(dragW.current)
      dragW.current = null
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('blur', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('blur', up)
    }
  }, [drag, setWidth, maxNow])

  const title = t('title') || '작업실'
  return (
    <aside className={`cc-workroom${panel.overlay ? ' over' : ''}`} style={{ ['--wr-w' as string]: `${panel.width}px` }} aria-label={title}>
      {!panel.overlay && (
        <div
          className={`wr-resize${drag ? ' on' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="작업실 폭"
          aria-valuemin={lastPanel.minWidth}
          aria-valuemax={maxNow}
          aria-valuenow={panel.width}
          tabIndex={0}
          title={t('resize') || '끌어서 작업실 폭 바꾸기'}
          onPointerDown={(e) => {
            const el = e.currentTarget.parentElement
            if (e.button !== 0 || !el) return
            e.preventDefault()
            setDrag({ x: e.clientX, w: el.getBoundingClientRect().width, el })
          }}
          onDoubleClick={() => setWidth(lastPanel.defaultWidth)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              setWidth(panel.width + (e.key === 'ArrowLeft' ? 20 : -20))
            }
          }}
        />
      )}
      <div className="wr-head">
        <b>{title}</b>
        <button className="cc-icon" title={t('close') || '작업실 닫기'} aria-label={t('close') || '작업실 닫기'} onClick={panel.close}>
          <Ic icon={X} size="md" />
        </button>
      </div>
      <div className="wr-body" ref={bodyRef}>
        {!snap ? (
          <p className="wr-none">{failed ? '작업실 정보를 못 읽었어요. 잠시 뒤 다시 확인해요.' : '확인 중…'}</p>
        ) : (
          <>
            {failed && <p className="wr-none">{t('loadFail')}</p>}

            {/* 1. 머리: 방 · AI + 지금 하는 일  2. 모든 방 [내 답 필요] [문제] AI N명 작업 중 */}
            <div className="wr-now">
              <div aria-live="polite">
                {head ? (
                  <>
                    <div className="wr-who">
                      <Avatar node={head.node} t={t} />
                      <span className="wr-who-room">{head.roomName}</span>
                      <span aria-hidden>·</span>
                      <b>{head.node.name}</b>
                    </div>
                    <div className="wr-do">{head.node.text}</div>
                  </>
                ) : (
                  <div className="wr-do none">{t('nowNone')}</div>
                )}
              </div>
              <div className="wr-nrow">
                <span className="wr-dim">{t('allRooms')}</span>
                {nWait > 0 && (
                  <button
                    className={`wr-fbtn st-wait${openList === 'wait' ? ' open' : ''}`}
                    aria-expanded={openList === 'wait'}
                    onClick={() => setListOpen(openList === 'wait' ? null : 'wait')}
                  >
                    {t('needBtn', { n: nWait })}
                    <WrIcon name="chev" />
                  </button>
                )}
                {nErr > 0 && (
                  <button
                    className={`wr-fbtn st-error${openList === 'error' ? ' open' : ''}`}
                    aria-expanded={openList === 'error'}
                    onClick={() => setListOpen(openList === 'error' ? null : 'error')}
                  >
                    {t('problemBtn', { n: nErr })}
                    <WrIcon name="chev" />
                  </button>
                )}
                {nWait + nErr === 0 && <span>{t('nothing')}</span>}
                <span className="wr-dim">{t('working', { n: snap.working })}</span>
              </div>
            </div>

            {/* 펼친 목록: 보기만 (승인·답변은 방 안 카드에서). 행 전체가 그 방으로 가는 버튼 */}
            {openList && listRows.length > 0 && (
              <div className={`wr-tl st-${openList}`}>
                <h4 title={t('listHelp')}>{t(openList === 'wait' ? 'needBtn' : 'problemBtn', { n: listRows.length })}</h4>
                {listRows.map((m) => (
                  <button key={m.id} className="wr-trow" title={t('listHelp')} onClick={() => go(m.roomId, m.engine)}>
                    <span className="wr-tb">
                      <small>
                        {m.roomName} · {m.who}
                      </small>
                      <span>{m.text}</span>
                    </span>
                    <span className="wr-go" aria-hidden>
                      ›
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* 3. 방마다 접고 펴는 상자 + AI 가지 */}
            {snap.rooms.length === 0 && <p className="wr-none">{t('roomsNone')}</p>}
            {snap.rooms.map((r) => {
              const open = roomOpen(r, selRoomId, folds[r.roomId])
              // sideways only when this room's tree fits next to each other (else the downward tree reads better)
              const wide = treeWide(r.root, bodyW, wideAt, snap.ui.foldAt)
              const ctx: TreeCtx = {
                room: r,
                t,
                now,
                foldAt: snap.ui.foldAt,
                flow,
                just,
                unfold,
                onFold: (key, v) => setUnfold((u) => ({ ...u, [key]: v })),
                onGo: goRoom
              }
              return (
                <section key={r.roomId} className={`wr-room st-${r.state}${open ? ' open' : ''}${roomResting(r) ? ' rest' : ''}`}>
                  <button className="wr-room-head" aria-expanded={open} onClick={() => setFolds((f) => ({ ...f, [r.roomId]: !open }))}>
                    <span className="wr-caret" aria-hidden>
                      <WrIcon name="chev" />
                    </span>
                    <WrIcon name="folder" />
                    <b title={r.name}>{r.name}</b>
                    {r.roomId === selRoomId && <span className="wr-tag">{t('viewing')}</span>}
                    <span className="wr-rc">
                      <Counts room={r} t={t} />
                    </span>
                  </button>
                  {open && (
                    <>
                      {wide && r.root.children.length > 0 && <div className="wr-legend">{t('legend')}</div>}
                      <ul className={`wr-t2 ${wide ? 'org' : 'vert'}`}>
                        <Branch node={r.root} parent={null} ctx={ctx} />
                      </ul>
                      {!!r.moreAgents && <p className="wr-help">{t('moreAgents', { n: r.moreAgents })}</p>}
                    </>
                  )}
                </section>
              )
            })}
            {(snap.hiddenIdle > 0 || allIdle) && (
              <button className="wr-more" onClick={() => setAllIdle(!allIdle)}>
                {allIdle ? t('lessIdle') : t('moreIdle', { n: snap.hiddenIdle })}
              </button>
            )}

            {/* 앱 밖 실행 (자동 실행 보기 목록: 돌고 있다는 것만) */}
            {outside.length > 0 && (
              <section className="wr-room open st-work">
                <div className="wr-room-head static">
                  <WrIcon name="outside" />
                  <b>{t('outsideTitle')}</b>
                </div>
                <div className="wr-out">
                  {/* the same tree a room shows: its own Claude + the sub-agents it started; a click opens 자동 실행 보기 */}
                  {outside.map((o) => {
                    const ctx: TreeCtx = {
                      room: o.tree,
                      t,
                      now,
                      foldAt: snap.ui.foldAt,
                      flow,
                      just,
                      unfold,
                      onFold: (key, v) => setUnfold((u) => ({ ...u, [key]: v })),
                      onGo: onOpenWatch,
                      cardTitle: [o.folder, t('outsideOpen')].filter(Boolean).join('\n')
                    }
                    return (
                      <div key={o.key}>
                        <ul className="wr-t2 vert">
                          <Branch node={o.tree.root} parent={null} ctx={ctx} />
                        </ul>
                        {!!o.tree.moreAgents && <p className="wr-help">{t('moreAgents', { n: o.tree.moreAgents })}</p>}
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

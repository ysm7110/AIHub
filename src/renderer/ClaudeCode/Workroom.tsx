// [cc] 작업실: a view that takes the chat's whole place in a pane (the room list stays) and shows what every AI of
// every room is doing right now. Opened by the [작업실] chip of the room header or the icon in the room list head;
// closed by the same buttons, [닫기], Esc, or by going to a room from it (a card, a row of the chip's list).
// Top to bottom: the head line ("방 · AI" + what it does now), one line "모든 방 · AI N명 작업 중", then one folding
// box per room with its AI tree (the AI that leads the room, the sub-agents and helpers it handed work to). The
// boxes stand in 1..3 columns (as many as fit); in a box the tree is drawn sideways (.org) when it fits, else
// downwards (.vert). The counts of "내 답 필요 · 문제" are only in the chip (WrAlert.tsx), here in the view's head.
// Read-only: nothing is approved or answered here, a click only goes to the room. The picture is made in main
// (cc:workroom, from memory; no model call) and shared with the chip and the room list through wrStore.ts. What the
// screen decides (head line, folding, columns, "N분째") is in src/shared/workroomView.ts. States are shown with
// icon + Korean word + colour together. Only three things move: the "일하는 중" icon turns slowly, a card glows for
// a moment when its state just changed, and a branch line turns green for a moment when work was just handed over
// (workroom.css; all off with prefers-reduced-motion). Whether it is open is not remembered (the app starts with
// the chat).
import { useEffect, useRef, useState } from 'react'
import { PanelLeft, PanelLeftClose, X } from 'lucide-react'
import type { CcEngine, CcWorkroom, CcWrNode, CcWrOutside, CcWrRoom, CcWrState } from '../../shared/ipc'
import { agoText, allCalm, doneText, fill, foldOf, gridFit, josa, lastAnswerLine, lineMax, pickHead, progressView, restKind, roomOpen, roomResting, shownRooms, taskView, treeWide } from '../../shared/workroomView'
import { Ic } from './icons'
import { goToRoom } from './nav'
import { requestJump, useCc } from './store'
import { WrAlertChip } from './WrAlert'
import { Avatar, WrIcon, type T } from './wrParts'
import { markRoomSeen, useWorkroomSnap, useWorkroomViewOpen } from './wrStore'
import './workroom.css'

// the side panel this view replaced kept its width and "open" flag: drop them once
try {
  localStorage.removeItem('cc.workroom.width')
  for (const p of ['cc', 'codex', 'agy']) for (let i = 0; i < 8; i++) localStorage.removeItem(`${p}.pane.${i}.workroom`)
} catch {
  /* ignore */
}

const FALLBACK_VIEW = { wideAt: 560, colMinWidth: 340, maxCols: 3 }

/** Width of an element's content box (0 until measured / while its tab is hidden). */
function useElWidth(): [(el: HTMLElement | null) => void, number] {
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

/** how long a branch line stays green after work was handed over / a card glows after its state changed */
const FLOW_MS = 2500
const JUST_MS = 1500
/** "N분째" is counted again this often */
const TICK_MS = 15_000

/** 앱 밖 실행: main reads the 자동 실행 보기 list (file sizes and times), so it is asked rarely and only while a
 *  작업실 view is open */
function useOutside(on: boolean, seconds: number): CcWrOutside[] {
  const [outside, setOutside] = useState<CcWrOutside[]>([])
  useEffect(() => {
    if (!on) return setOutside([])
    let alive = true
    const run = (): void => {
      if (document.visibilityState === 'hidden') return
      window.hub.invoke('cc:workroomOutside').then(
        (rows) => alive && setOutside(Array.isArray(rows) ? rows : []),
        () => undefined
      )
    }
    run()
    const t = setInterval(run, seconds * 1000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [on, seconds])
  return outside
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

interface TreeCtx {
  room: CcWrRoom
  t: T
  /** the wording map itself (workroomView.ts doneText tells the "맡은 일을 끝냈어요" card by it) */
  text: Record<string, string>
  /** cut first line of the room's last answer ('' = none / its chat is not loaded): added to the finished card */
  doneLine: string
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

/** A line that may be cut with "…" (one line, or two with a line clamp): the whole text becomes its tooltip only
 *  while it is cut. Not cut = no tooltip of its own, so the card's "누르면 … 가요" shows there as everywhere else. */
const tipIfCut =
  (full: string) =>
  (e: React.MouseEvent<HTMLElement>): void => {
    const el = e.currentTarget
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) el.title = full
    else el.removeAttribute('title')
  }

function Card({ node, parent, ctx }: { node: CcWrNode; parent: CcWrNode | null; ctx: TreeCtx }): React.JSX.Element {
  const { t, room } = ctx
  const ago = agoText(node, ctx.now, t)
  const prog = node.progress ? progressView(node.progress, t) : null
  const go = (): void => ctx.onGo(room)
  const msg = doneText(node, ctx.doneLine, ctx.text)
  const task = taskView(node, t)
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
      {/* 맡긴 일: one line; what was sent while it ran is only in the tooltip */}
      {task.line && (
        <div className="wr-task" title={task.tip}>
          {task.line}
        </div>
      )}
      {/* 지금 하는 일: two lines at most on every card (the whole of it in the tooltip when cut); "N분째" stands
          next to the words, not inside them, so the cut never takes it away */}
      <div className="wr-msg">
        <span className="wr-txt" onMouseEnter={tipIfCut(msg)}>
          {msg}
        </span>
        {ago.text && <span className={`wr-ago${ago.quiet ? ' quiet' : ''}`}>{ago.text}</span>}
      </div>
      {prog && (
        <div className={`wr-prog${prog.all ? ' all' : ''}`}>
          <WrIcon name="todo" />
          <span className="wr-ptxt" onMouseEnter={tipIfCut(prog.text)}>
            {prog.text}
          </span>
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

/** "일하는 중 2 · 내 답을 기다림 1" (없으면 "모두 쉼"; 지난 일이 이미 본 오류로 끝난 방은 "지난 일은 오류로 끝남") */
function Counts({ room, t, text }: { room: CcWrRoom; t: T; text: Record<string, string> }): React.JSX.Element {
  const shown = (['work', 'wait', 'error'] as CcWrState[]).filter((s) => room.counts[s] > 0)
  if (!shown.length) {
    // same colour as every resting room (대기 중): said as it is, without asking for attention again
    const failed = restKind(room, text) === 'failed'
    return <span className="wr-cnt st-ready">{(failed && t('allIdleFailed')) || t('allIdle')}</span>
  }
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

interface ViewProps {
  /** the engine tab this pane belongs to */
  engine: CcEngine
  /** the room this pane shows when the view is closed (the head line prefers its work; its box is always
   *  listed and tagged "보는 중") */
  selRoomId: string | null
  /** the room list next to the view is open / its button (same as in the chat's header) */
  listOpen: boolean
  onToggleList: () => void
  /** close the view: back to the chat ([닫기], Esc, and after going to a room) */
  onClose: () => void
  /** open 자동 실행 보기 (앱 밖 실행 rows) */
  onOpenWatch: () => void
}

export function WorkroomView({ engine, selRoomId, listOpen, onToggleList, onClose, onOpenWatch }: ViewProps): React.JSX.Element {
  const { snap, failed } = useWorkroomSnap()
  useWorkroomViewOpen()
  const outside = useOutside(snap?.ui.outside.enabled ?? false, snap?.ui.outside.pollSeconds ?? 30)
  const { flow, just } = useLights(snap)
  /** [쉬는 방 N개 보기] of this view */
  const [allIdle, setAllIdle] = useState(false)
  /** rooms the person folded / unfolded by hand */
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  /** "끝난 AI N명" lines the person unfolded */
  const [unfold, setUnfold] = useState<Record<string, boolean>>({})
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])
  const text = snap?.ui.text
  const t: T = (key, vars) => fill(text?.[key] ?? '', vars)
  // the chats this app session has loaded: a finished room's card gets the first line of its last answer from
  // them (nothing is asked from main or from an AI for it)
  const chats = useCc().chats
  const doneLineOf = (roomId: string): string => {
    const c = chats[roomId]
    return c?.loaded && !c.running ? lastAnswerLine(c.messages, lineMax(text ?? {})) : ''
  }

  // Esc closes the view; not while Korean is being composed, a dialog / menu / the chip's list is open, a text box
  // has the focus (search, section name: they use Esc themselves), or the focus is in another pane
  const rootRef = useRef<HTMLElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (document.querySelector('.cx-backdrop, .usage-backdrop, .cc-menu, .cc-hmenu, .wr-alert-pop')) return
      const el = rootRef.current
      if (!el || el.clientWidth === 0) return // this tab is hidden
      const act = document.activeElement
      if (act instanceof HTMLInputElement || act instanceof HTMLTextAreaElement || act instanceof HTMLSelectElement) return
      if (act && act !== document.body && !el.closest('.cc-pane')?.contains(act)) return
      e.preventDefault()
      closeRef.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  // room boxes: 1..3 columns, as many as fit; the tree of a box goes sideways only when it fits in the box
  const [bodyRef, bodyW] = useElWidth()
  const view = snap?.ui.view ?? FALLBACK_VIEW
  const { rooms, hiddenIdle } = snap ? shownRooms(snap, allIdle, selRoomId) : { rooms: [], hiddenIdle: 0 }
  // AIs working in runs outside the app (their own column; not part of snap.working)
  const outWork = outside.reduce((n, o) => n + o.tree.counts.work, 0)
  const grid = gridFit(bodyW, rooms.length + (outside.length ? 1 : 0), view)

  // the head keeps the work it shows until that ends or the looked-at room changes (workroomView.ts pickHead)
  const headMemo = useRef<{ key: string | null; sel: string | null }>({ key: null, sel: null })
  const head = snap ? pickHead(headMemo.current.key, headMemo.current.sel, snap.rooms, selRoomId) : null
  if (snap) headMemo.current = { key: head?.key ?? null, sel: selRoomId }

  const nTodo = (snap?.waits.length ?? 0) + (snap?.problems.length ?? 0)
  /** nobody works anywhere and nothing is left for the person: the head is one plain line */
  const calm = !!snap && !head && allCalm(snap, outWork)

  /** a card: this pane's view always closes and the room's chat shows (in its own tab when it is another engine's) */
  const goRoom = (r: CcWrRoom): void => {
    // its "문제 생김" note is cleared once the person goes to look
    markRoomSeen(r.roomId)
    goToRoom(r.roomId, r.engine)
    // the cards, the live progress and an error are at the end of the room's chat (messageId < 0 = newest)
    requestJump(r.roomId, -1)
    onClose()
  }

  const title = t('title') || '작업실'
  const closeTip = t('closeTip') || '작업실을 닫고 대화로 돌아가요 (Esc)'
  return (
    <section className="cc-workroom" aria-label={title} tabIndex={-1} ref={rootRef}>
      <div className="wr-head">
        <button
          className="cc-icon"
          title={`${listOpen ? '방 목록 접기' : '방 목록 펴기'} (Ctrl+B)`}
          aria-label={listOpen ? '방 목록 접기' : '방 목록 펴기'}
          aria-keyshortcuts="Control+B"
          onClick={onToggleList}
        >
          <Ic icon={listOpen ? PanelLeftClose : PanelLeft} size="md" />
        </button>
        <b className="wr-title">{title}</b>
        <WrAlertChip engine={engine} onGo={onClose} />
        <button className="cc-chip cc-chip-btn wr-close" title={closeTip} aria-label={t('close') || '작업실 닫기'} onClick={onClose}>
          <Ic icon={X} size="xs" />
          {t('closeBtn') || '닫기'}
        </button>
      </div>
      <div className="wr-body" ref={bodyRef}>
        {!snap ? (
          <p className="wr-none">{failed ? '작업실 정보를 못 읽었어요. 잠시 뒤 다시 확인해요.' : '확인 중…'}</p>
        ) : (
          <>
            {failed && <p className="wr-none">{t('loadFail')}</p>}

            {/* 1. 머리: 방 · AI + 지금 하는 일  2. 모든 방 · AI N명 작업 중 (건수는 머리 줄의 칩 한 곳에만) */}
            {calm ? (
              // 일하는 AI 도, 확인할 일도 없을 때: 보통 글자 한 줄
              <p className="wr-calm" aria-live="polite">
                {t('allCalm') || t('nowNone')}
              </p>
            ) : (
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
                  <div className="wr-do none">{(outWork > 0 && t('nowNoneOutside')) || t('nowNone')}</div>
                )}
              </div>
              <div className="wr-nrow">
                <span className="wr-dim">{t('allRooms')}</span>
                {/* 앱 밖 실행 칸에서 일하는 AI 는 따로 적는다 (카드는 '일하는 중'인데 0명이라고만 나오지 않게) */}
                <span>
                  {t('working', { n: snap.working })}
                  {outWork > 0 && ` · ${t('workingOutside', { n: outWork })}`}
                </span>
                {nTodo === 0 && <span className="wr-dim">{t('nothing')}</span>}
              </div>
            </div>
            )}

            {/* 3. 방마다 접고 펴는 상자 + AI 가지 (여러 열) */}
            {snap.rooms.length === 0 && <p className="wr-none">{t('roomsNone')}</p>}
            <div className="wr-grid" data-cols={grid.cols} style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` }}>
              {rooms.map((r) => {
                const open = roomOpen(r, folds[r.roomId])
                // sideways only when this room's tree fits next to each other (else the downward tree reads better)
                const wide = treeWide(r.root, grid.inner, view.wideAt, snap.ui.foldAt)
                const ctx: TreeCtx = {
                  room: r,
                  t,
                  text: snap.ui.text,
                  doneLine: open ? doneLineOf(r.roomId) : '',
                  now,
                  foldAt: snap.ui.foldAt,
                  flow,
                  just,
                  unfold,
                  onFold: (key, v) => setUnfold((u) => ({ ...u, [key]: v })),
                  onGo: goRoom
                }
                return (
                  <section
                    key={r.roomId}
                    data-room={r.roomId}
                    className={`wr-room st-${r.state}${open ? ' open' : ''}${roomResting(r) ? ' rest' : ''}`}
                  >
                    <button className="wr-room-head" aria-expanded={open} onClick={() => setFolds((f) => ({ ...f, [r.roomId]: !open }))}>
                      <span className="wr-caret" aria-hidden>
                        <WrIcon name="chev" />
                      </span>
                      <WrIcon name="folder" />
                      <b title={r.name}>{r.name}</b>
                      {r.roomId === selRoomId && <span className="wr-tag">{t('viewing')}</span>}
                      <span className="wr-rc">
                        <Counts room={r} t={t} text={snap.ui.text} />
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

              {/* 앱 밖 실행 (자동 실행 보기 목록: 돌고 있다는 것만) */}
              {outside.length > 0 && (
                <section className="wr-room wr-outside open st-work">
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
                        text: snap.ui.text,
                        doneLine: '',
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
            </div>
            {(hiddenIdle > 0 || allIdle) && (
              <button className="wr-more" aria-pressed={allIdle} onClick={() => setAllIdle(!allIdle)}>
                {allIdle ? t('lessIdle') : t('moreIdle', { n: hiddenIdle })}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  )
}

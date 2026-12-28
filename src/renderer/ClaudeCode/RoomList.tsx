// [cc] Room sidebar list with groups: user sections (DB, cc_sections), or automatic groups by work folder / last
// activity date. Rooms move between sections by drag & drop (own MIME type, never 'Files') or the right-click menu.
// Also used by the AI 회의 tab (engine 'team'): meetings are passed as room-shaped rows (Team.tsx teamAsRoom) and the
// engine-only menu items (handoff, schedules) are hidden.
// Engine tabs: each row shows the room's state from the shared 작업실 picture (wrStore.ts; the same source as the
// 작업실 view and the "내 답 필요 · 문제" chip): icon + colour, with a short word for "답 필요", "문제" and "끝남"
// (ended a moment ago, not looked at yet: gone once the room is opened or after recentDoneMinutes); working is
// the icon alone, the rest is in the tooltip. The order of the rooms never changes because of it. [할 일 있는 방만]
// above the list shows only those three kinds of rooms (also the ones in folded groups); it switches itself off
// when no such room is left. The AI 회의 tab keeps its activity dots and has no such button.
// A row has no token count (it is in the tooltip); the tooltip of a finished room also has the first line of its
// last answer when this app session has that room's chat (workroomView.ts lastAnswerLine; no AI is asked).
// 보기 방식 / 새 섹션 / 예약 모두 보기 are in the "⋯" menu of the list head (ListMenu.tsx), drawn into the head's slot
// element (menuSlot) through a portal: the state stays here, the list has no row of its own for them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { actClass, STATE_LABEL, useActivity } from '../Activity/useActivity'
import { emitApp } from '../layout/appBus'
import type { ActivityState, CcEngine, CcRoom, CcSection, CcSectionScope, CcUsageTotals } from '../../shared/ipc'
import { CC_SECTION_NAME_MAX } from '../../shared/ipc'
import { enginePrefix, ENGINE_NAME, permLabel, type RoomView } from './labels'
import { ListMoreMenu } from './ListMenu'
import { modelTip, useModelCatalogs } from './models'
import { startHandoff, useHandoffTargets } from './Handoff'
import { fmtWhen, nextOfRoom, ruleText } from './Schedules'
import { setSectionCollapsed, useCc } from './store'
import { exact, fmtTok, periodStart } from './usage'
import { AlarmClock, Check, ChevronDown, ChevronRight, Ellipsis, Plus, TriangleAlert } from 'lucide-react'
import { groupMark, lastAnswerLine, lineMax, markTodo, todoFilterOn, type WrListMark } from '../../shared/workroomView'
import { Ic } from './icons'
import { WrIcon } from './wrParts'
import { useWrMarks, useWrText } from './wrStore'

type View = RoomView
const VIEWS: View[] = ['sections', 'folder', 'date']

const viewKey = (e: CcSectionScope): string => `${enginePrefix(e)}.rooms.view`
/** folded automatic groups (and "섹션 없음") per engine + view: JSON array of group keys */
const foldKey = (e: CcSectionScope, v: View): string => `${enginePrefix(e)}.rooms.fold.${v}`
/** dataTransfer type of a dragged room (per engine, so another tab's room is never accepted) */
const dragMime = (e: CcSectionScope): string => `application/x-aihub-cc-room-${e}`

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
const loadFold = (e: CcSectionScope, v: View): Set<string> => {
  try {
    const a = JSON.parse(load(foldKey(e, v)) ?? '[]')
    return new Set(Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string').slice(0, 500) : [])
  } catch {
    return new Set()
  }
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const parentName = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 2] : ''
}
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

interface Group {
  key: string
  title: string
  tip: string
  rooms: CcRoom[]
  /** user section (sections view) */
  section?: CcSection
}

const NONE_KEY = '__none'

function folderGroups(rooms: CcRoom[]): Group[] {
  const map = new Map<string, Group>()
  for (const r of rooms) {
    const key = r.cwd.replace(/[\\/]+$/, '').toLowerCase()
    let g = map.get(key)
    if (!g) {
      g = { key, title: baseName(r.cwd) || r.cwd, tip: r.cwd, rooms: [] }
      map.set(key, g)
    }
    g.rooms.push(r)
  }
  const list = [...map.values()] // rooms are newest first, so groups are too
  const count = new Map<string, number>()
  for (const g of list) count.set(g.title.toLowerCase(), (count.get(g.title.toLowerCase()) ?? 0) + 1)
  for (const g of list) {
    const p = parentName(g.tip)
    if ((count.get(g.title.toLowerCase()) ?? 0) > 1 && p) g.title = `${g.title} (${p})`
  }
  return list
}

function dateGroups(rooms: CcRoom[]): Group[] {
  const now = new Date()
  const today = periodStart('today', now)!
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()
  const week = periodStart('week', now)!
  const month = periodStart('month', now)!
  const buckets: Group[] = [
    { key: 'today', title: '오늘', tip: '마지막 활동이 오늘인 방', rooms: [] },
    { key: 'yesterday', title: '어제', tip: '마지막 활동이 어제인 방', rooms: [] },
    { key: 'week', title: '이번 주', tip: '이번 주 (월요일부터)', rooms: [] },
    { key: 'month', title: '이번 달', tip: '이번 달 (1일부터)', rooms: [] },
    { key: 'older', title: '그 이전', tip: '이번 달보다 전', rooms: [] }
  ]
  for (const r of rooms) {
    const t = r.updatedAt
    const i = t >= today ? 0 : t >= yesterday ? 1 : t >= week ? 2 : t >= month ? 3 : 4
    buckets[i].rooms.push(r)
  }
  return buckets.filter((b) => b.rooms.length)
}

// ---------- popup menu (fixed, kept inside the pane so web views of other panes never cover it) ----------

interface MenuProps {
  x: number
  y: number
  bounds: DOMRect
  onClose: () => void
  children: React.ReactNode
}

function PopMenu({ x, y, bounds, onClose, children }: MenuProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y, flip: false, ready: false })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(bounds.left + 2, Math.min(x, bounds.right - w - 2))
    const top = Math.max(bounds.top + 2, Math.min(y, bounds.bottom - h - 2))
    setPos({ left, top, flip: left + w * 2 > bounds.right, ready: true })
  }, [x, y, bounds])
  useEffect(() => {
    const down = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])
  return createPortal(
    <div
      ref={ref}
      className={`cc-menu${pos.flip ? ' flip' : ''}`}
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    document.body
  )
}

type Menu =
  | { kind: 'room'; x: number; y: number; bounds: DOMRect; room: CcRoom }
  | { kind: 'section'; x: number; y: number; bounds: DOMRect; section: CcSection }

/** inline name box: 'new' = new section (optionally moving a room into it), otherwise a section id to rename */
interface Editing {
  key: string
  value: string
  moveRoomId?: string
}

interface Props {
  /** engine tab, or 'team' (AI 회의 meetings as room-shaped rows) */
  engine: CcSectionScope
  /** this engine's rooms, newest activity first */
  rooms: CcRoom[]
  roomsLoaded: boolean
  currentId: string | null
  /** all-time tokens per room */
  allByRoom: Record<string, CcUsageTotals>
  /** true while the conversation search shows results instead */
  hidden: boolean
  onOpen: (id: string) => void
  onEdit: (room: CcRoom) => void
  /** schedule manager: a room's schedules, or null = every room (not used by the team tab) */
  onSchedules: (room: CcRoom | null) => void
  /** 휴지통 of the "⋯" menu (absent in the team tab) */
  onTrash?: () => void
  trashCount?: number
  trashLabel?: string
  /** tooltip of a row (absent = folder + permission) */
  tipOf?: (room: CcRoom) => string
  /** element in the list head where the "⋯" menu button is drawn (null until the head is mounted) */
  menuSlot: HTMLElement | null
}

/** "다른 AI로 이어가기 ▸" items (installed engines other than the room's own) */
function HandoffItems({ room, onPick }: { room: CcRoom; onPick: (e: CcEngine) => void }): React.JSX.Element {
  const targets = useHandoffTargets(room)
  if (!targets.length) return <div className="cc-menu-item dim">설치된 다른 AI가 없어요</div>
  return (
    <>
      {targets.map((e) => (
        <button key={e} className="cc-menu-item" role="menuitem" onClick={() => onPick(e)}>
          <span className="cc-menu-check" />
          <span className="cc-menu-label">{ENGINE_NAME[e]}로 이어가기</span>
        </button>
      ))}
    </>
  )
}

export function RoomList({
  engine,
  rooms,
  roomsLoaded,
  currentId,
  allByRoom,
  hidden,
  onOpen,
  onEdit,
  onSchedules,
  onTrash,
  trashCount,
  trashLabel,
  tipOf,
  menuSlot
}: Props): React.JSX.Element {
  const cc = useCc()
  const team = engine === 'team'
  useModelCatalogs(engine === 'team' ? [] : [engine]) // exact model names in the room tooltips
  const activity = useActivity()
  // engine tabs: the shared 작업실 picture (the AI 회의 tab has no rooms in it)
  const allMarks = useWrMarks()
  const wt = useWrText()
  const markOf = (r: CcRoom): WrListMark | undefined => (team ? undefined : allMarks[r.id])
  const todoCount = team ? 0 : rooms.reduce((n, r) => n + Number(markTodo(allMarks[r.id])), 0)
  /** [할 일 있는 방만]: not remembered; off by itself when no room has anything to do */
  const [todoWanted, setTodoWanted] = useState(false)
  useEffect(() => {
    if (todoWanted && todoCount === 0) setTodoWanted(false)
  }, [todoWanted, todoCount])
  const todoOnly = todoFilterOn(todoWanted, todoCount)
  const MARK_WORD: Record<NonNullable<WrListMark['mark']>, string> = {
    wait: wt('state.wait', '내 답을 기다림'),
    error: wt('state.error', '문제 생김'),
    work: wt('state.work', '일하는 중'),
    done: `${wt('list.recentDone', '방금 끝남')} · ${wt('state.done', '완료')}`
  }
  const markEl = (mark: WrListMark['mark'], withWord: boolean): React.JSX.Element | null =>
    mark ? (
      <span className={`cc-room-mark st-${mark}`} data-mark={mark} role="img" aria-label={MARK_WORD[mark]}>
        <WrIcon name={mark} />
        {withWord && mark === 'wait' && <span>{wt('list.wait', '답 필요')}</span>}
        {withWord && mark === 'error' && <span>{wt('list.error', '문제')}</span>}
        {withWord && mark === 'done' && <span>{wt('list.done', '끝남')}</span>}
      </span>
    ) : null
  const sections = useMemo(() => cc.sections.filter((s) => s.engine === engine), [cc.sections, engine])
  const [view, setViewState] = useState<View>(() => {
    const v = load(viewKey(engine)) as View | null
    return v && VIEWS.includes(v) ? v : 'sections'
  })
  const [fold, setFold] = useState<Set<string>>(() => loadFold(engine, view))
  const [menu, setMenu] = useState<Menu | null>(null)
  const [sub, setSub] = useState<'section' | 'handoff' | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [dropKey, setDropKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; tip?: string; error?: boolean } | null>(null)
  const committing = useRef(false)
  /** latest editing value (the input's blur handler may run after Escape / unmount with an old closure) */
  const editingRef = useRef<Editing | null>(null)
  editingRef.current = editing
  const stopEditing = (): void => {
    editingRef.current = null
    setEditing(null)
  }
  const mime = dragMime(engine)

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [notice])

  const setView = (v: View): void => {
    save(viewKey(engine), v)
    setViewState(v)
    setFold(loadFold(engine, v))
    setEditing(null)
  }

  const closeMenu = useCallback(() => {
    setMenu(null)
    setSub(null)
  }, [])

  const paneBounds = (el: Element): DOMRect =>
    (el.closest('.cc-pane') ?? document.body).getBoundingClientRect()

  // ---- groups ----
  const groups: Group[] | null = useMemo(() => {
    if (view === 'folder') return folderGroups(rooms)
    if (view === 'date') return dateGroups(rooms)
    if (!sections.length) return null // no sections yet: plain list as before
    const inSection = new Map<string, CcRoom[]>(sections.map((s) => [s.id, []]))
    const none: CcRoom[] = []
    for (const r of rooms) ((r.sectionId && inSection.get(r.sectionId)) || none).push(r)
    return [
      ...sections.map((s) => ({ key: s.id, title: s.name, tip: s.name, rooms: inSection.get(s.id)!, section: s })),
      { key: NONE_KEY, title: '섹션 없음', tip: '어느 섹션에도 넣지 않은 방', rooms: none }
    ]
  }, [view, rooms, sections])

  const isCollapsed = (g: Group): boolean => (g.section ? g.section.collapsed : fold.has(g.key))
  const toggle = (g: Group): void => {
    if (g.section) return setSectionCollapsed(g.section.id, !g.section.collapsed)
    setFold((prev) => {
      const next = new Set(prev)
      if (next.has(g.key)) next.delete(g.key)
      else next.add(g.key)
      save(foldKey(engine, view), JSON.stringify([...next]))
      return next
    })
  }

  const stateOf = (r: CcRoom): ActivityState | undefined => activity.targets.find((t) => t.roomId === r.id)?.state
  /** strongest state of a group's rooms: approval > working > done (done only when folded) */
  const groupState = (g: Group, collapsed: boolean): ActivityState | undefined => {
    let working = false
    let done = false
    for (const r of g.rooms) {
      const s = stateOf(r)
      if (s === 'approval') return 'approval'
      if (s === 'working' || r.running) working = true
      if (s === 'done') done = true
    }
    return working ? 'working' : collapsed && done ? 'done' : undefined
  }

  // ---- actions ----
  const fail = (e: unknown): void => setNotice({ text: errText(e), error: true })

  const moveRoom = async (roomId: string, sectionId: string | null): Promise<void> => {
    const r = rooms.find((x) => x.id === roomId)
    if (!r || r.sectionId === sectionId) return
    try {
      if (team) await window.hub.invoke('cc:teamMove', { teamId: roomId, sectionId })
      else await window.hub.invoke('cc:moveRoom', { roomId, sectionId })
    } catch (e) {
      fail(e)
    }
  }

  const startNew = (moveRoomId?: string): void => {
    if (view !== 'sections') setView('sections')
    setEditing({ key: 'new', value: '', moveRoomId })
  }

  const commit = async (): Promise<void> => {
    const editing = editingRef.current
    if (!editing || committing.current) return
    const name = editing.value.trim()
    if (!name) return stopEditing()
    committing.current = true
    try {
      if (editing.key === 'new') {
        const s = await window.hub.invoke('cc:saveSection', { engine, name })
        if (editing.moveRoomId) {
          if (team) await window.hub.invoke('cc:teamMove', { teamId: editing.moveRoomId, sectionId: s.id })
          else await window.hub.invoke('cc:moveRoom', { roomId: editing.moveRoomId, sectionId: s.id })
        }
      } else {
        const prev = sections.find((s) => s.id === editing.key)
        if (prev && prev.name !== name) await window.hub.invoke('cc:saveSection', { id: prev.id, engine, name })
      }
      stopEditing()
    } catch (e) {
      fail(e)
    } finally {
      committing.current = false
    }
  }

  const nameBox = (placeholder: string): React.JSX.Element => (
    <input
      className="cc-group-input"
      autoFocus
      value={editing?.value ?? ''}
      maxLength={CC_SECTION_NAME_MAX}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setEditing((ed) => (ed ? { ...ed, value: e.target.value } : ed))}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return // Korean IME still composing
          e.preventDefault()
          void commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          stopEditing()
        }
      }}
      onBlur={() => void commit()}
    />
  )

  const removeSection = async (s: CcSection): Promise<void> => {
    const n = rooms.filter((r) => r.sectionId === s.id).length
    const msg = `'${s.name}' 섹션을 삭제할까요?\n${
      n ? `안의 방 ${n}개는 '섹션 없음'으로 옮겨져요. ` : ''
    }(방과 대화 기록은 지워지지 않아요)`
    if (!window.confirm(msg)) return
    try {
      await window.hub.invoke('cc:deleteSection', { id: s.id })
    } catch (e) {
      fail(e)
    }
  }

  const shiftSection = async (s: CcSection, by: -1 | 1): Promise<void> => {
    const ids = sections.map((x) => x.id)
    const i = ids.indexOf(s.id)
    const j = i + by
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    try {
      await window.hub.invoke('cc:reorderSections', { engine, ids })
    } catch (e) {
      fail(e)
    }
  }

  const handOver = async (r: CcRoom, target: CcEngine): Promise<void> => {
    setNotice({ text: `${ENGINE_NAME[target]}로 넘길 맥락을 정리하는 중…` })
    const res = await startHandoff(r, target)
    if (res.ok) setNotice({ text: `${ENGINE_NAME[target]} 방을 만들었어요. 입력창의 맥락을 확인하고 보내 주세요.` })
    else setNotice({ text: res.error ?? '넘기지 못했어요.', error: true })
  }

  const exportMd = async (r: CcRoom): Promise<void> => {
    try {
      const res = team
        ? await window.hub.invoke('cc:teamExport', { teamId: r.id })
        : await window.hub.invoke('cc:exportRoom', { roomId: r.id })
      if (res.ok && res.path) setNotice({ text: `Markdown으로 저장했어요: ${baseName(res.path)}`, tip: res.path })
      else if (!res.cancelled) setNotice({ text: res.error ?? '내보내지 못했어요.', error: true })
    } catch (e) {
      fail(e)
    }
  }

  // ---- drag & drop (rooms only; files dropped here are ignored) ----
  const canDrag = view === 'sections' && sections.length > 0
  const isRoomDrag = (e: React.DragEvent): boolean => [...e.dataTransfer.types].includes(mime)
  const dropProps = (g: Group): React.HTMLAttributes<HTMLDivElement> =>
    view !== 'sections'
      ? {}
      : {
          onDragOver: (e) => {
            if (!isRoomDrag(e)) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dropKey !== g.key) setDropKey(g.key)
          },
          onDragLeave: (e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey((k) => (k === g.key ? null : k))
          },
          onDrop: (e) => {
            if (!isRoomDrag(e)) return
            e.preventDefault()
            setDropKey(null)
            const id = e.dataTransfer.getData(mime)
            if (id) void moveRoom(id, g.section?.id ?? null)
          }
        }

  // ---- rendering ----
  const roomRow = (r: CcRoom): React.JSX.Element => {
    const wm = markOf(r)
    const act = team ? stateOf(r) : undefined
    // ended with an error: red dot + "오류로 멈춤" instead of the green "답변 완료"
    const failed = act === 'done' && !!activity.targets.find((t) => t.roomId === r.id)?.failed
    const actLabel = wm ? (wm.mark ? MARK_WORD[wm.mark] : wt(`state.${wm.state}`, '')) : failed ? '오류로 멈춤' : act ? STATE_LABEL[act] : ''
    const todo = markTodo(wm)
    const u = allByRoom[r.id]
    const tok = u ? u.in + u.out : 0
    const sec = r.sectionId ? sections.find((s) => s.id === r.sectionId) : undefined
    const sch = nextOfRoom(cc.schedules, r.id)
    // a room whose work is finished: the first line of its last answer (only when its chat was loaded in this app
    // session; else the tooltip stays as it was)
    const chat = wm?.state === 'done' && !r.running ? cc.chats[r.id] : undefined
    const line = chat?.loaded && !chat.running ? lastAnswerLine(chat.messages, lineMax({ 'done.lineMax': wt('done.lineMax', '') })) : ''
    return (
      <button
        key={r.id}
        className={`cc-room${r.id === currentId ? ' on' : ''}`}
        title={`${r.name}\n${tipOf ? tipOf(r) : `${r.cwd}\n모델:${modelTip(r)}\n권한: ${permLabel(r.engine, r.permission)}`}${sec ?`\n섹션: ${sec.name}` : ''}${
          actLabel ? `\n${actLabel}` : ''
        }${line ? `\n${wt('list.lastLine', '마지막 답: 「{line}」', { line })}` : ''}${u && tok > 0 ? `\n누적 토큰: ${exact(tok)} (입력 ${fmtTok(u.in)} · 출력 ${fmtTok(u.out)}, ${u.runs}회)` : ''}`}
        draggable={canDrag}
        onDragStart={(e) => {
          if (!canDrag) return
          e.dataTransfer.setData(mime, r.id)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragEnd={() => setDropKey(null)}
        onClick={() => onOpen(r.id)}
        onDoubleClick={() => onEdit(r)}
        onContextMenu={(e) => {
          e.preventDefault()
          setSub(null)
          setMenu({ kind: 'room', x: e.clientX, y: e.clientY, bounds: paneBounds(e.currentTarget), room: r })
        }}
      >
        {team && (r.running || act === 'done') && (
          <span className={`cc-dot${actClass(act, failed)}`} aria-label={actLabel || '답변 중'} />
        )}
        {!todo && markEl(wm?.mark ?? null, false)}
        <span className="cc-room-name">{r.name}</span>
        {todo && markEl(wm?.mark ?? null, true)}
        {r.interrupted && !r.running && (
          <span className="cc-room-cut" title="지난번 작업이 앱이 꺼지면서 중간에 멈췄어요. 방을 열면 이어서 할 수 있어요.">
            <Ic icon={TriangleAlert} size="xs" />
          </span>
        )}
        {sch && (
          <span
            className="cc-room-sch"
            title={`예약 실행: ${ruleText(sch.rule)}
다음 실행: ${fmtWhen(sch.nextRunAt)}`}
            onClick={(e) => {
              e.stopPropagation()
              onSchedules(r)
            }}
          >
            <Ic icon={AlarmClock} size="xs" />
          </span>
        )}
        {/* no token count on the row: it is in the tooltip (누적 토큰) */}
      </button>
    )
  }

  const groupBlock = (g: Group): React.JSX.Element => {
    // [할 일 있는 방만]: folded groups show their rooms too
    const collapsed = !todoOnly && isCollapsed(g)
    const st = team ? groupState(g, collapsed) : undefined
    const gm = team ? null : groupMark(g.rooms.map(markOf), collapsed)
    const renaming = !!g.section && editing?.key === g.section.id
    const hasOn = collapsed && g.rooms.some((r) => r.id === currentId)
    const openSectionMenu = (e: React.MouseEvent, el: Element): void => {
      if (!g.section) return
      e.preventDefault()
      e.stopPropagation()
      setMenu({ kind: 'section', x: e.clientX, y: e.clientY, bounds: paneBounds(el), section: g.section })
    }
    return (
      <div key={g.key} className={`cc-group${dropKey === g.key ? ' drop' : ''}`} {...dropProps(g)}>
        <div
          className={`cc-group-head${hasOn ? ' has-on' : ''}`}
          role="button"
          tabIndex={0}
          aria-expanded={!collapsed}
          title={`${g.tip}${st ? `\n${STATE_LABEL[st]}` : gm ? `\n${MARK_WORD[gm]}` : ''}`}
          onClick={() => !renaming && toggle(g)}
          onKeyDown={(e) => {
            if (renaming) return
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              toggle(g)
            }
          }}
          onContextMenu={(e) => (g.section ? openSectionMenu(e, e.currentTarget) : e.preventDefault())}
          onDoubleClick={(e) => {
            if (!g.section) return
            e.stopPropagation()
            setEditing({ key: g.section.id, value: g.section.name })
          }}
        >
          <span className="cc-group-caret">
            <Ic icon={collapsed ? ChevronRight : ChevronDown} size="xs" />
          </span>
          {renaming ? nameBox('섹션 이름') : <span className="cc-group-name">{g.title}</span>}
          {st && <span className={`cc-dot${actClass(st)}`} aria-label={STATE_LABEL[st]} />}
          {markEl(gm, false)}
          <span className="cc-group-count">{g.rooms.length}</span>
          {g.section && !renaming && (
            <button
              className="cc-group-more"
              title="섹션 메뉴"
              aria-label="섹션 메뉴"
              onClick={(e) => openSectionMenu(e, e.currentTarget)}
            >
              <Ic icon={Ellipsis} />
            </button>
          )}
        </div>
        {!collapsed &&
          (g.rooms.length ? (
            g.rooms.map(roomRow)
          ) : (
            <div className="cc-group-empty">{view === 'sections' ? '방을 여기로 끌어 놓으세요' : '비어 있어요'}</div>
          ))}
      </div>
    )
  }

  // [할 일 있는 방만]: only rooms that wait for the person, have a problem or just ended (not looked at yet), in
  // their usual order and groups
  const shownRoomsList = todoOnly ? rooms.filter((r) => markTodo(allMarks[r.id])) : rooms
  const shownGroups =
    groups && todoOnly
      ? groups.map((g) => ({ ...g, rooms: g.rooms.filter((r) => markTodo(allMarks[r.id])) })).filter((g) => g.rooms.length)
      : groups

  const menuEl = menu && (
    <PopMenu x={menu.x} y={menu.y} bounds={menu.bounds} onClose={closeMenu}>
      {menu.kind === 'room' ? (
        <>
          <button
            className="cc-menu-item"
            role="menuitem"
            onClick={() => {
              closeMenu()
              onEdit(menu.room)
            }}
          >
            {team ? '회의방 설정…' : '방 설정…'}
          </button>
          <div
            className={`cc-menu-sub${sub === 'section' ? ' open' : ''}`}
            onMouseEnter={() => setSub('section')}
            onMouseLeave={() => setSub(null)}
          >
            <button className="cc-menu-item" role="menuitem" aria-haspopup="menu" onClick={() => setSub('section')}>
              <span>섹션으로 이동</span>
              <span className="cc-menu-arrow">
                <Ic icon={ChevronRight} size="xs" />
              </span>
            </button>
            {sub === 'section' && (
              <div className="cc-menu sub" role="menu">
                {[{ id: null as string | null, name: '섹션 없음' }, ...sections].map((s) => (
                  <button
                    key={s.id ?? NONE_KEY}
                    className={`cc-menu-item${menu.room.sectionId === s.id ? ' on' : ''}`}
                    role="menuitemradio"
                    aria-checked={menu.room.sectionId === s.id}
                    title={s.name}
                    onClick={() => {
                      closeMenu()
                      void moveRoom(menu.room.id, s.id)
                    }}
                  >
                    <span className="cc-menu-check">{menu.room.sectionId === s.id && <Ic icon={Check} size="xs" />}</span>
                    <span className="cc-menu-label">{s.name}</span>
                  </button>
                ))}
                <div className="cc-menu-sep" />
                <button
                  className="cc-menu-item"
                  role="menuitem"
                  onClick={() => {
                    closeMenu()
                    startNew(menu.room.id)
                  }}
                >
                  <span className="cc-menu-check">
                    <Ic icon={Plus} size="xs" />
                  </span>
                  <span className="cc-menu-label">새 섹션 만들어 넣기</span>
                </button>
              </div>
            )}
          </div>
          {!team && (<>
          <div
            className={`cc-menu-sub${sub === 'handoff' ? ' open' : ''}`}
            onMouseEnter={() => setSub('handoff')}
            onMouseLeave={() => setSub(null)}
          >
            <button className="cc-menu-item" role="menuitem" aria-haspopup="menu" onClick={() => setSub('handoff')}>
              <span>다른 AI로 이어가기</span>
              <span className="cc-menu-arrow">
                <Ic icon={ChevronRight} size="xs" />
              </span>
            </button>
            {sub === 'handoff' && (
              <div className="cc-menu sub" role="menu">
                <HandoffItems
                  room={menu.room}
                  onPick={(e) => {
                    closeMenu()
                    void handOver(menu.room, e)
                  }}
                />
              </div>
            )}
          </div>
          <button
            className="cc-menu-item"
            role="menuitem"
            title="정해진 시각에 이 방으로 메시지를 보내요"
            onClick={() => {
              closeMenu()
              onSchedules(menu.room)
            }}
          >
            예약 실행…
          </button>
          </>)}
          <button
            className="cc-menu-item"
            role="menuitem"
            title={`터미널 탭에서 ${menu.room.cwd} 폴더로 새 터미널을 열어요`}
            onClick={() => {
              closeMenu()
              emitApp('terminal:open', { cwd: menu.room.cwd })
            }}
          >
            이 폴더에서 터미널 열기
          </button>
          <div className="cc-menu-sep" />
          <button
            className="cc-menu-item"
            role="menuitem"
            title={team ? '이 회의의 대화를 참가자 이름과 함께 .md 파일로 저장해요' : '이 방의 대화를 .md 파일로 저장해요'}
            onClick={() => {
              closeMenu()
              void exportMd(menu.room)
            }}
          >
            Markdown으로 내보내기
          </button>
        </>
      ) : (
        (() => {
          const s = menu.section
          const i = sections.findIndex((x) => x.id === s.id)
          return (
            <>
              <button
                className="cc-menu-item"
                role="menuitem"
                onClick={() => {
                  closeMenu()
                  setEditing({ key: s.id, value: s.name })
                }}
              >
                이름 바꾸기
              </button>
              <button
                className="cc-menu-item"
                role="menuitem"
                disabled={i <= 0}
                onClick={() => {
                  closeMenu()
                  void shiftSection(s, -1)
                }}
              >
                위로 올리기
              </button>
              <button
                className="cc-menu-item"
                role="menuitem"
                disabled={i < 0 || i >= sections.length - 1}
                onClick={() => {
                  closeMenu()
                  void shiftSection(s, 1)
                }}
              >
                아래로 내리기
              </button>
              <div className="cc-menu-sep" />
              <button
                className="cc-menu-item danger"
                role="menuitem"
                onClick={() => {
                  closeMenu()
                  void removeSection(s)
                }}
              >
                섹션 삭제…
              </button>
            </>
          )
        })()
      )}
    </PopMenu>
  )

  return (
    <>
      {menuSlot &&
        createPortal(
          <ListMoreMenu
            views={VIEWS}
            view={view}
            onView={setView}
            onNewSection={() => startNew()}
            newSectionOff={hidden}
            onSchedules={team ? undefined : () => onSchedules(null)}
            scheduleCount={team ? 0 : cc.schedules.length}
            onTrash={onTrash}
            trashCount={trashCount}
            trashLabel={trashLabel}
          />,
          menuSlot
        )}
      {!team && (
        <div className="cc-todo-row" hidden={hidden}>
          <button
            className={`cc-todo-only${todoOnly ? ' on' : ''}`}
            aria-pressed={todoOnly}
            disabled={todoCount === 0}
            title={
              todoCount === 0
                ? wt('list.todoNone', '지금은 내 답이 필요하거나, 문제가 생겼거나, 방금 끝난 방이 없어요.')
                : wt('list.todoOnlyTip', '내 답이 필요한 방, 문제가 생긴 방, 방금 끝나서 아직 안 본 방만 보여요. 다시 누르면 모든 방이 보여요.')
            }
            onClick={() => setTodoWanted(!todoOnly)}
          >
            <WrIcon name="todo" />
            <span>{wt('list.todoOnly', '할 일 있는 방만')}</span>
          </button>
        </div>
      )}
      <div className={`cc-rooms-list${todoOnly ? ' todo-only' : ''}`} hidden={hidden}>
        {editing?.key === 'new' && (
          <div className="cc-group-head new">
            <span className="cc-group-caret">
              <Ic icon={ChevronDown} size="xs" />
            </span>
            {nameBox('새 섹션 이름')}
          </div>
        )}
        {shownGroups ? shownGroups.map(groupBlock) : shownRoomsList.map(roomRow)}
        {roomsLoaded && rooms.length === 0 && (
          <div className="cc-rooms-empty">{team ? '아직 회의방이 없어요' : '아직 방이 없어요'}</div>
        )}
      </div>
      {notice && (
        <div className={`cc-rooms-notice${notice.error ? ' error' : ''}`} title={notice.tip ?? notice.text} role="status">
          {notice.text}
        </div>
      )}
      {menuEl}
    </>
  )
}

// [cc] Claude Code / Codex / Antigravity tab content (rendered inside a split pane by SplitView, engine from the tab kind).
// Rooms on the left (collapsible, only this engine's rooms), chat on the right. Each pane picks its own room;
// rooms and chat data are shared through ./store.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { setPaneRoom } from '../Activity/seen'
import { onApp, useAppEvent } from '../layout/appBus'
import type { CcEngine, CcRoom } from '../../shared/ipc'
import { ChatView } from './ChatView'
import { CompareHost } from './Compare'
import { enginePrefix as prefix, ENGINE_NAME, trashText } from './labels'
import { McpDialog } from './Mcp'
import { RoomDialog } from './RoomDialog'
import { RoomList } from './RoomList'
import { ScheduleDialog } from './Schedules'
import { NotFound } from './NotFound'
import { SERVICE_OF } from './nav'
import { SearchBox } from './Search'
import { ensureStatus, holdStatus, requestJump, retryStatus, roomMissing, useCc, type StatusCheck } from './store'
import { TrashDialog, useTrash } from './Trash'
import { UsageCard } from './UsageCard'
import { WatchDialog } from './Watch'
import { WorkroomView } from './Workroom'
import { WrAlertChip } from './WrAlert'
import { markRoomSeen, refreshWorkroom, useWorkroomLooking } from './wrStore'
import { Eye, Plug, Plus, Workflow } from 'lucide-react'
import { Ic } from './icons'
import { useSidebar } from './useSidebar'
import { SideResize, useSideWidth } from './SideResize'
import { USAGE_PERIODS, useUsage, type UsagePeriod } from './usage'
import './claude-code.css'

/** per-pane UI memory; Claude keeps its original 'cc.' keys, Codex uses 'codex.', Antigravity 'agy.' (labels.ts) */
const roomKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.room`
const listKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.list`
const wideKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.wide`
/** room list width (drag the list's right edge), per engine tab */
const sideWidthKey = (e: CcEngine): string => `${prefix(e)}.rooms.width`
/** token usage card (always open, pinned to the sidebar bottom): chosen period per engine (shared by every pane) */
const usagePeriodKey = (e: CcEngine): string => `${prefix(e)}.usage.period`
const load = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
// the usage card no longer folds: drop the old flags once
try {
  for (const p of ['cc', 'codex', 'agy']) localStorage.removeItem(`${p}.usage.folded`)
} catch {
  /* ignore */
}
const save = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* ignore */
  }
}

/** [activity] Room requested by a jump (mini window / toast / shortcut) before this pane mounted, per tab */
const pendingRoom = new Map<string, string>()
const ANY = '*'
onApp('cc:openRoom', ({ roomId, serviceId }) => {
  pendingRoom.set(serviceId ?? ANY, roomId)
})
const takePending = (serviceId: string, engine: CcEngine): string | null => {
  const r = pendingRoom.get(serviceId) ?? pendingRoom.get(ANY) ?? null
  pendingRoom.delete(serviceId)
  pendingRoom.delete(ANY)
  return r && roomMissing(engine, r) ? null : r // gone (휴지통): the room this pane remembers stays
}

type Dialog = { mode: 'create' } | { mode: 'edit'; room: CcRoom; tab?: 'more' } | null

interface PaneProps {
  paneIndex?: number
  /** which CLI this pane drives (from the tab's kind) */
  engine?: CcEngine
  /** this tab's service id (activity jumps target a tab) */
  serviceId?: string
}

export function ClaudeCodePane({
  paneIndex = 0,
  engine = 'claude',
  serviceId = SERVICE_OF[engine]
}: PaneProps): React.JSX.Element {
  const cc = useCc()
  const status = cc.status[engine]
  const engineName = ENGINE_NAME[engine]
  const [roomId, setRoomId] = useState<string | null>(() => takePending(serviceId, engine) ?? load(roomKey(engine, paneIndex)))
  useAppEvent('cc:openRoom', ({ roomId: id, serviceId: sid }) => {
    if (sid && sid !== serviceId) return // a jump to the other CLI tab
    pendingRoom.delete(sid ?? ANY)
    if (roomMissing(engine, id)) return // an old notice of a room now in 휴지통: keep what is shown
    setRoomId(id)
    setWrOpen(false) // a jump to a room shows that room's chat
  })
  /** 작업실 (Workroom.tsx) takes the chat's place in this pane; not remembered (the app starts with the chat) */
  const [wrOpen, setWrOpen] = useState(false)
  const [listOpen, setListOpen] = useState(() => load(listKey(engine, paneIndex)) !== '0')
  const [wide, setWide] = useState(() => load(wideKey(engine, paneIndex)) === '1')
  const [dialog, setDialog] = useState<Dialog>(null)
  /** schedule manager: undefined = closed, null = every room */
  const [schedFor, setSchedFor] = useState<CcRoom | null | undefined>(undefined)
  /** 휴지통 of this engine: count in the list's [⋯] menu, the window, the wording of [휴지통으로] */
  const trash = useTrash(engine)
  const [trashOpen, setTrashOpen] = useState(false)
  const [search, setSearch] = useState('')
  /** 도구 창 (연결·양쪽 비교·점검·업데이트; Antigravity pane has no 연결 tab) */
  const [mcpOpen, setMcpOpen] = useState(false)
  /** 자동 실행 보기 (outside runs of Claude Code, read-only): the button is in Claude Code panes; 작업실 opens it from any pane */
  const [watchOpen, setWatchOpen] = useState(false)
  /** list head element where RoomList draws its "⋯" menu button */
  const [moreSlot, setMoreSlot] = useState<HTMLElement | null>(null)
  const [period, setPeriod] = useState<UsagePeriod>(() => {
    const v = load(usagePeriodKey(engine)) as UsagePeriod | null
    return v && USAGE_PERIODS.includes(v) ? v : 'today'
  })
  const usage = useUsage(engine, period, cc.usageTick)

  // fetch the CLI status and keep retrying while this pane is mounted (store.ts)
  useEffect(() => holdStatus(engine), [engine])
  // self-heal after every render: e.g. a dev hot update replaced the store, or an answer was lost
  useEffect(() => {
    if (!status) ensureStatus(engine)
  })

  const rooms = useMemo(() => cc.rooms.filter((r) => r.engine === engine), [cc.rooms, engine])
  const room = rooms.find((r) => r.id === roomId) ?? null

  // Fall back to the most recent room when the remembered one is gone
  useEffect(() => {
    if (cc.roomsLoaded && !room && rooms[0]) setRoomId(rooms[0].id)
  }, [cc.roomsLoaded, room, rooms])

  useEffect(() => {
    if (roomId) save(roomKey(engine, paneIndex), roomId)
  }, [roomId, paneIndex, engine])

  // [activity] report the open room so "답변 완료" clears once it is seen
  const openRoomId = room?.id ?? null
  useEffect(() => {
    // not while the 작업실 covers the chat: the answer was not seen yet
    setPaneRoom(paneIndex, wrOpen ? null : openRoomId)
    return () => setPaneRoom(paneIndex, null)
  }, [paneIndex, openRoomId, wrOpen])

  const toggleList = (): void =>
    setListOpen((v) => {
      save(listKey(engine, paneIndex), v ? '0' : '1')
      return !v
    })

  const toggleWide = (): void =>
    setWide((v) => {
      save(wideKey(engine, paneIndex), v ? '0' : '1')
      return !v
    })

  // very narrow pane (4칸 분할): the list is folded for display only and opens over the chat (useSidebar.ts)
  const side = useSidebar(listOpen, toggleList)
  const [sideW, setSideW] = useSideWidth(sideWidthKey(engine))

  // Ctrl+B: fold / unfold the room list of the pane that has the focus (Korean IME: e.code, not e.key)
  const paneEl = useRef<HTMLElement | null>(null)
  const sideToggle = useRef(side.toggle)
  sideToggle.current = side.toggle
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.isComposing || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.code !== 'KeyB') return
      if (!paneEl.current?.contains(document.activeElement)) return
      if (document.querySelector('.cx-backdrop')) return // a dialog is open
      e.preventDefault()
      sideToggle.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // Ctrl+F: 이 방에서 찾기 in the pane that has the focus (or picked text) — ChatView / ChatFind.tsx. Fixed key, like
  // Ctrl+B. Not over a dialog or the 작업실; a web tab / terminal with the focus is outside this pane.
  const [findReq, setFindReq] = useState(0)
  const findBlocked = useRef(true)
  findBlocked.current = wrOpen || !room
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.isComposing || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.code !== 'KeyF') return
      const pane = paneEl.current
      const active = document.activeElement
      const here =
        !!pane &&
        (pane.contains(active) || ((!active || active === document.body) && pane.contains(window.getSelection()?.anchorNode ?? null)))
      if (!here || findBlocked.current || e.defaultPrevented || document.querySelector('.cx-backdrop')) return
      // a popup open in this pane (모델 선택, 대화 정리, [⋯] 메뉴) keeps its keys; the chat input box does not count
      if (pane.querySelector('.cc-modelpop, .cc-ctxpop, .cc-hmenu')) return
      e.preventDefault()
      setFindReq((n) => n + 1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const sidePaneRef = side.paneRef // a stable state setter (useSidebar.ts)
  const paneRef = useCallback(
    (el: HTMLElement | null): void => {
      paneEl.current = el
      sidePaneRef(el)
    },
    [sidePaneRef]
  )
  const pickRoom = (id: string): void => {
    setRoomId(id)
    setWrOpen(false) // a room picked in the list shows its chat
    markRoomSeen(id) // its "문제" mark of a failed last run is cleared once the person goes to look
    side.close()
  }
  const toggleWorkroom = (): void => {
    setWrOpen((v) => !v)
    side.close()
  }
  const closeWorkroom = useCallback(() => setWrOpen(false), [])
  // 작업실 picture (wrStore.ts): the room whose chat this pane shows now counts as looked at (not while the 작업실
  // covers it or this tab is hidden)
  const lookRef = useRef<string | null>(null)
  lookRef.current = wrOpen ? null : openRoomId
  const looking = useCallback((): string | null => (paneEl.current && paneEl.current.clientWidth > 0 ? lookRef.current : null), [])
  useWorkroomLooking(looking)
  useEffect(() => refreshWorkroom(), [wrOpen, openRoomId])

  const pickPeriod = (p: UsagePeriod): void => {
    save(usagePeriodKey(engine), p)
    setPeriod(p)
  }

  // Only before the first answer: once a status arrived, re-checks never bring this screen back
  if (!status) return <Checking engine={engine} name={engineName} check={cc.statusCheck[engine]} />
  if (!status.found) return <NotFound status={status} engine={engine} />

  return (
    <div className={`cc-pane${side.narrow ? ' narrow' : ''}`} ref={paneRef}>
      {side.overlay && <div className="cc-rooms-scrim" aria-hidden onMouseDown={side.close} />}
      {side.open && (
        <aside className="cc-rooms" style={{ ['--cc-rooms-w' as string]: `${sideW}px` }}>
          {!side.narrow && <SideResize width={sideW} onWidth={setSideW} />}
          <div className="cc-rooms-head">
            <span>방</span>
            <span className="cc-rooms-head-actions">
              <button
                className="cc-icon cc-mcp-open"
                title="도구: 바깥 도구(MCP) 연결, 양쪽 비교, 프로그램 점검·업데이트"
                onClick={() => setMcpOpen(true)}
              >
                <Ic icon={Plug} size="xs" />
                도구
              </button>
              {engine === 'claude' && (
                <button
                  className="cc-icon"
                  title="자동 실행 보기: 앱 바깥(PowerShell 등)에서 돌고 있는 Claude Code 의 대화를 읽기 전용으로 봐요"
                  aria-label="자동 실행 보기"
                  onClick={() => setWatchOpen(true)}
                >
                  <Ic icon={Eye} size="xs" />
                </button>
              )}
              <button className="cc-icon cc-new-room" title="새 방 만들기" aria-label="새 방 만들기" onClick={() => setDialog({ mode: 'create' })}>
                <Ic icon={Plus} />
                <span>새 방</span>
              </button>
              {/* [⋯] 목록 메뉴(보기 방식 · 새 섹션 · 예약 모두 보기): RoomList 가 여기에 그려요 (ListMenu.tsx) */}
              <span className="cc-rooms-more-slot" ref={setMoreSlot} />
            </span>
          </div>
          <SearchBox
            engine={engine}
            query={search}
            onQuery={setSearch}
            onPick={(h) => {
              pickRoom(h.roomId)
              requestJump(h.roomId, h.messageId)
            }}
          />
          <RoomList
            key={engine}
            engine={engine}
            rooms={rooms}
            roomsLoaded={cc.roomsLoaded}
            currentId={room?.id ?? null}
            allByRoom={usage.allByRoom}
            hidden={!!search.trim()}
            onOpen={pickRoom}
            onEdit={(r) => setDialog({ mode: 'edit', room: r })}
            onSchedules={setSchedFor}
            onTrash={() => setTrashOpen(true)}
            trashCount={trash.list?.rooms.length ?? 0}
            trashLabel={trashText(trash.list, 'menu')}
            menuSlot={moreSlot}
          />
          <UsageCard engine={engine} data={usage} period={period} onPeriod={pickPeriod} room={room} />
        </aside>
      )}

      {wrOpen && (
        <WorkroomView
          engine={engine}
          selRoomId={room?.id ?? null}
          listOpen={side.open}
          onToggleList={side.toggle}
          onClose={closeWorkroom}
          onOpenWatch={() => setWatchOpen(true)}
        />
      )}
      {room ? (
        <ChatView
          room={room}
          chat={cc.chats[room.id]}
          listOpen={side.open}
          onToggleList={side.toggle}
          wide={wide}
          onToggleWide={toggleWide}
          onEdit={(tab) => setDialog({ mode: 'edit', room, tab })}
          covered={wrOpen}
          workroomOpen={wrOpen}
          onToggleWorkroom={toggleWorkroom}
          findReq={findReq}
        />
      ) : (
        !wrOpen && (
          <div className="cc-center cc-noroom">
            {/* no room header here: the chip and the 작업실 button sit in the corner */}
            <div className="cc-noroom-tools">
              <WrAlertChip engine={engine} />
              <button
                className="cc-chip cc-chip-btn cc-wr-chip"
                title="작업실: 대화 자리에 모든 방의 AI 가 지금 무엇을 하는지 보여 줘요"
                aria-pressed={false}
                onClick={toggleWorkroom}
              >
                <Ic icon={Workflow} size="xs" />
                작업실
              </button>
            </div>
            <div className="cc-welcome">
              <h3>{engineName}</h3>
              <p>
                내 컴퓨터의 {engineName} 를 여기서 채팅으로 써요.
                <br />
                먼저 <b>방</b>을 만들어 일할 폴더를 정해 주세요.
              </p>
              <button className="cx-btn primary" onClick={() => setDialog({ mode: 'create' })}>
                <Ic icon={Plus} />새 방 만들기
              </button>
              {status.version && (
                <small>
                  {engineName} {status.version}
                </small>
              )}
            </div>
          </div>
        )
      )}

      {schedFor !== undefined && (
        <ScheduleDialog
          room={schedFor ? (cc.rooms.find((r) => r.id === schedFor.id) ?? null) : null}
          onClose={() => setSchedFor(undefined)}
        />
      )}
      {trashOpen && <TrashDialog engine={engine} trash={trash} onClose={() => setTrashOpen(false)} />}
      <CompareHost />
      {watchOpen && <WatchDialog onClose={() => setWatchOpen(false)} />}
      {mcpOpen && <McpDialog key={engine} engine={engine} room={room} onClose={() => setMcpOpen(false)} />}
      {dialog && (
        <RoomDialog
          key={dialog.mode === 'edit' ? dialog.room.id : 'new'}
          engine={engine}
          room={dialog.mode === 'edit' ? dialog.room : undefined}
          startTab={dialog.mode === 'edit' ? dialog.tab : undefined}
          trash={trash}
          onClose={() => setDialog(null)}
          onSaved={(r) => {
            setDialog(null)
            setRoomId(r.id)
          }}
          // The room leaves the shared list by its own event, and the fallback effect above then picks the next room.
          // Not setRoomId(null) here: it could land right after that pick and leave the "방을 만들어" screen.
          onDeleted={() => setDialog(null)}
        />
      )}
    </div>
  )
}

/** "확인 중…" (first status not here yet). After 5 s: a [다시 확인] button and the last error, small. */
function Checking({ engine, name, check }: { engine: CcEngine; name: string; check: StatusCheck }): React.JSX.Element {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(t)
  }, [])
  return (
    <div className="cc-pane cc-center">
      <div className="cc-checking">
        <div>{name} 확인 중…</div>
        {slow && (
          <>
            <button className="cx-btn" onClick={() => retryStatus(engine)}>
              다시 확인
            </button>
            {check.error && <small className="cc-checking-error">마지막 오류: {check.error}</small>}
          </>
        )}
      </div>
    </div>
  )
}

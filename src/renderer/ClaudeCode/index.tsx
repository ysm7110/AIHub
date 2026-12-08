// [cc] Claude Code / Codex / Antigravity tab content (rendered inside a split pane by SplitView, engine from the tab kind).
// Rooms on the left (collapsible, only this engine's rooms), chat on the right. Each pane picks its own room;
// rooms and chat data are shared through ./store.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { setPaneRoom } from '../Activity/seen'
import { onApp, useAppEvent } from '../layout/appBus'
import type { CcEngine, CcRoom } from '../../shared/ipc'
import { ChatView } from './ChatView'
import { CompareHost } from './Compare'
import { enginePrefix as prefix, ENGINE_NAME } from './labels'
import { McpDialog } from './Mcp'
import { RoomDialog } from './RoomDialog'
import { RoomList } from './RoomList'
import { ScheduleDialog } from './Schedules'
import { NotFound } from './NotFound'
import { SERVICE_OF } from './nav'
import { SearchBox } from './Search'
import { ensureStatus, holdStatus, requestJump, retryStatus, useCc, type StatusCheck } from './store'
import { UsageCard } from './UsageCard'
import { WatchDialog } from './Watch'
import { useElWidth, useWorkroomPanel, WorkroomPanel } from './Workroom'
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
const takePending = (serviceId: string): string | null => {
  const r = pendingRoom.get(serviceId) ?? pendingRoom.get(ANY) ?? null
  pendingRoom.delete(serviceId)
  pendingRoom.delete(ANY)
  return r
}

type Dialog = { mode: 'create' } | { mode: 'edit'; room: CcRoom } | null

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
  const [roomId, setRoomId] = useState<string | null>(() => takePending(serviceId) ?? load(roomKey(engine, paneIndex)))
  useAppEvent('cc:openRoom', ({ roomId: id, serviceId: sid }) => {
    if (sid && sid !== serviceId) return // a jump to the other CLI tab
    pendingRoom.delete(sid ?? ANY)
    setRoomId(id)
  })
  const [listOpen, setListOpen] = useState(() => load(listKey(engine, paneIndex)) !== '0')
  const [wide, setWide] = useState(() => load(wideKey(engine, paneIndex)) === '1')
  const [dialog, setDialog] = useState<Dialog>(null)
  /** schedule manager: undefined = closed, null = every room */
  const [schedFor, setSchedFor] = useState<CcRoom | null | undefined>(undefined)
  const [search, setSearch] = useState('')
  /** MCP 연결 관리 창 (Claude Code / Codex panes only) */
  const [mcpOpen, setMcpOpen] = useState(false)
  /** 자동 실행 보기 (outside runs of Claude Code, read-only): the button is in Claude Code panes; 작업실 opens it from any pane */
  const [watchOpen, setWatchOpen] = useState(false)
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
    setPaneRoom(paneIndex, openRoomId)
    return () => setPaneRoom(paneIndex, null)
  }, [paneIndex, openRoomId])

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
  const sidePaneRef = side.paneRef // a stable state setter (useSidebar.ts)
  // 작업실 옆 칸 (Workroom.tsx): next to the chat while the chat stays wide enough, else opened over it
  const [paneWidthRef, paneW] = useElWidth()
  const wr = useWorkroomPanel(engine, paneIndex, paneW, side.open && !side.narrow ? sideW : 0)
  const paneRef = useCallback(
    (el: HTMLElement | null): void => {
      paneEl.current = el
      sidePaneRef(el)
      paneWidthRef(el)
    },
    [sidePaneRef, paneWidthRef]
  )
  const pickRoom = (id: string): void => {
    setRoomId(id)
    side.close()
  }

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
              {engine !== 'antigravity' && (
                <button
                  className="cc-icon cc-mcp-open"
                  title="AI가 쓸 바깥 도구(MCP) 연결을 보고, 추가하고, 지워요"
                  onClick={() => setMcpOpen(true)}
                >
                  <Ic icon={Plug} size="xs" />
                  연결(MCP)
                </button>
              )}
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
              <button
                className={`cc-icon${wr.shown ? ' on' : ''}`}
                title={wr.shown ? '작업실 닫기' : '작업실 열기: 모든 방의 AI 가 지금 무엇을 하는지 봐요'}
                aria-label={wr.shown ? '작업실 닫기' : '작업실 열기'}
                aria-pressed={wr.shown}
                onClick={wr.toggle}
              >
                <Ic icon={Workflow} size="xs" />
              </button>
              <button className="cc-icon" title="새 방 만들기" aria-label="새 방 만들기" onClick={() => setDialog({ mode: 'create' })}>
                <Ic icon={Plus} size="md" />
              </button>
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
          />
          <UsageCard engine={engine} data={usage} period={period} onPeriod={pickPeriod} room={room} />
        </aside>
      )}

      {room ? (
        <ChatView
          room={room}
          chat={cc.chats[room.id]}
          listOpen={side.open}
          onToggleList={side.toggle}
          wide={wide}
          onToggleWide={toggleWide}
          onEdit={() => setDialog({ mode: 'edit', room })}
          workroomOpen={wr.shown}
          onToggleWorkroom={wr.toggle}
        />
      ) : (
        <div className="cc-center">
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
      )}

      {wr.overlay && <div className="cc-rooms-scrim" aria-hidden onMouseDown={wr.close} />}
      {wr.shown && <WorkroomPanel panel={wr} selRoomId={room?.id ?? null} onOpenWatch={() => setWatchOpen(true)} />}

      {schedFor !== undefined && (
        <ScheduleDialog
          room={schedFor ? (cc.rooms.find((r) => r.id === schedFor.id) ?? null) : null}
          onClose={() => setSchedFor(undefined)}
        />
      )}
      <CompareHost />
      {watchOpen && <WatchDialog onClose={() => setWatchOpen(false)} />}
      {mcpOpen && engine !== 'antigravity' && <McpDialog engine={engine} room={room} onClose={() => setMcpOpen(false)} />}
      {dialog && (
        <RoomDialog
          engine={engine}
          room={dialog.mode === 'edit' ? dialog.room : undefined}
          onClose={() => setDialog(null)}
          onSaved={(r) => {
            setDialog(null)
            setRoomId(r.id)
          }}
          onDeleted={() => {
            setDialog(null)
            setRoomId(null)
          }}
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

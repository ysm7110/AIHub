// [cc] Claude Code / Codex / Antigravity tab content (rendered inside a split pane by SplitView, engine from the tab kind).
// Rooms on the left (collapsible, only this engine's rooms), chat on the right. Each pane picks its own room;
// rooms and chat data are shared through ./store.
import { useEffect, useMemo, useState } from 'react'
import { setPaneRoom } from '../Activity/seen'
import { actClass, STATE_LABEL, useActivity } from '../Activity/useActivity'
import { onApp, useAppEvent } from '../layout/appBus'
import type { CcEngine, CcRoom } from '../../shared/ipc'
import { ChatView } from './ChatView'
import { ENGINE_NAME, permLabel } from './labels'
import { RoomDialog } from './RoomDialog'
import { NotFound } from './NotFound'
import { ensureStatus, useCc } from './store'
import { UsageCard } from './UsageCard'
import { exact, fmtTok, USAGE_PERIODS, useUsage, type UsagePeriod } from './usage'
import './claude-code.css'

/** per-pane UI memory; Claude keeps its original 'cc.' keys, Codex uses 'codex.', Antigravity 'agy.' */
const prefix = (engine: CcEngine): string => (engine === 'codex' ? 'codex' : engine === 'antigravity' ? 'agy' : 'cc')
/** default tab (service) id per engine, as in config/services.default.json */
const SERVICE_OF: Record<CcEngine, string> = { claude: 'claude-code', codex: 'codex', antigravity: 'antigravity' }
const roomKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.room`
const listKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.list`
const wideKey = (e: CcEngine, pane: number): string => `${prefix(e)}.pane.${pane}.wide`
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
  const activity = useActivity()
  useAppEvent('cc:openRoom', ({ roomId: id, serviceId: sid }) => {
    if (sid && sid !== serviceId) return // a jump to the other CLI tab
    pendingRoom.delete(sid ?? ANY)
    setRoomId(id)
  })
  const [listOpen, setListOpen] = useState(() => load(listKey(engine, paneIndex)) !== '0')
  const [wide, setWide] = useState(() => load(wideKey(engine, paneIndex)) === '1')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [period, setPeriod] = useState<UsagePeriod>(() => {
    const v = load(usagePeriodKey(engine)) as UsagePeriod | null
    return v && USAGE_PERIODS.includes(v) ? v : 'today'
  })
  const usage = useUsage(engine, period, cc.usageTick)

  useEffect(() => ensureStatus(engine), [engine])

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

  const pickPeriod = (p: UsagePeriod): void => {
    save(usagePeriodKey(engine), p)
    setPeriod(p)
  }

  if (!status) return <div className="cc-pane cc-center">{engineName} 확인 중…</div>
  if (!status.found) return <NotFound status={status} engine={engine} />

  return (
    <div className="cc-pane">
      {listOpen && (
        <aside className="cc-rooms">
          <div className="cc-rooms-head">
            <span>방</span>
            <button className="cc-icon" title="새 방 만들기" onClick={() => setDialog({ mode: 'create' })}>
              ＋
            </button>
          </div>
          <div className="cc-rooms-list">
            {rooms.map((r) => {
              const act = activity.targets.find((t) => t.roomId === r.id)?.state
              const u = usage.allByRoom[r.id]
              const tok = u ? u.in + u.out : 0
              return (
                <button
                  key={r.id}
                  className={`cc-room${r.id === room?.id ? ' on' : ''}`}
                  title={`${r.cwd}\n권한: ${permLabel(r.engine, r.permission)}${act ? `\n${STATE_LABEL[act]}` : ''}${
                    u && tok > 0 ? `\n누적 토큰: ${exact(tok)} (입력 ${fmtTok(u.in)} · 출력 ${fmtTok(u.out)}, ${u.runs}회)` : ''
                  }`}
                  onClick={() => setRoomId(r.id)}
                  onDoubleClick={() => setDialog({ mode: 'edit', room: r })}
                >
                  {(r.running || act === 'done') && (
                    <span className={`cc-dot${actClass(act)}`} aria-label={act ? STATE_LABEL[act] : '답변 중'} />
                  )}
                  <span className="cc-room-name">{r.name}</span>
                  {u && tok > 0 && <span className="cc-room-tok">{fmtTok(tok)}</span>}
                </button>
              )
            })}
            {cc.roomsLoaded && rooms.length === 0 && <div className="cc-rooms-empty">아직 방이 없어요</div>}
          </div>
          <UsageCard engine={engine} data={usage} period={period} onPeriod={pickPeriod} room={room} />
        </aside>
      )}

      {room ? (
        <ChatView
          room={room}
          chat={cc.chats[room.id]}
          listOpen={listOpen}
          onToggleList={toggleList}
          wide={wide}
          onToggleWide={toggleWide}
          onEdit={() => setDialog({ mode: 'edit', room })}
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
              ＋ 새 방 만들기
            </button>
            {status.version && (
              <small>
                {engineName} {status.version}
              </small>
            )}
          </div>
        </div>
      )}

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

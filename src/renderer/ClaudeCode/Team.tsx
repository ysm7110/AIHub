// [cc] "AI 회의" tab content (kind 'team', drawn by SplitView): meeting rooms on the left (the engine tabs' room list,
// search and usage card, reused), the meeting chat on the right.
import { useEffect, useMemo, useState } from 'react'
import { CC_ENGINES, type CcEngine, type CcRoom, type CcTeam, type CcTeamUsage, type CcUsageTotals } from '../../shared/ipc'
import { setPaneRoom } from '../Activity/seen'
import { useAppEvent } from '../layout/appBus'
import { useLimits } from '../StatusBar'
import { ENGINE_SPEAKER } from './labels'
import { Plus } from 'lucide-react'
import { Ic } from './icons'
import { useSidebar } from './useSidebar'
import { modelChip, useModelCatalogs } from './models'
import { RoomList } from './RoomList'
import { SearchBox } from './Search'
import { requestJump } from './store'
import { TeamChat } from './TeamChat'
import { TEAM_MODE_LABEL, TeamDialog } from './TeamDialog'
import { useTeams } from './teamStore'
import { exact, fmtKrw, fmtTok, fmtUsd, PERIOD_LONG, PERIOD_SHORT, periodStart, USAGE_PERIODS, useHideCost, ZERO, type UsagePeriod } from './usage'
import './claude-code.css'
import './team.css'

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

/** a meeting as a room-shaped row for the shared RoomList */
export const teamAsRoom = (t: CcTeam): CcRoom => ({
  id: t.id,
  engine: t.members[0]?.engine ?? 'claude',
  name: t.name,
  cwd: t.cwd,
  model: 'default',
  permission: 'read',
  effort: 'default',
  modelSlug: '',
  lastModel: '',
  allowedTools: [],
  rules: [],
  sessionId: null,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  sectionId: t.sectionId,
  compareGroupId: null,
  teamId: null,
  running: t.running
})

/** seen keys for participant rooms (approval cards of a meeting count as seen while it is open) */
const MEMBER_SEEN_BASE = 1000

type Dialog = { mode: 'create' } | { mode: 'edit'; team: CcTeam } | null

export function TeamPane({ paneIndex = 0, serviceId = 'team' }: { paneIndex?: number; serviceId?: string }): React.JSX.Element {
  const ts = useTeams()
  // participant model names in the meeting tooltips (only the engines that take part somewhere)
  useModelCatalogs([...new Set(ts.teams.flatMap((t) => t.members.map((m) => m.engine)))].sort())
  const [teamId, setTeamId] = useState<string | null>(() => load(`team.pane.${paneIndex}.room`))
  const [listOpen, setListOpen] = useState(() => load(`team.pane.${paneIndex}.list`) !== '0')
  const [wide, setWide] = useState(() => load(`team.pane.${paneIndex}.wide`) === '1')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [search, setSearch] = useState('')
  /** list head element where RoomList draws its "⋯" menu button */
  const [moreSlot, setMoreSlot] = useState<HTMLElement | null>(null)
  const [period, setPeriod] = useState<UsagePeriod>(() => {
    const v = load('team.usage.period') as UsagePeriod | null
    return v && USAGE_PERIODS.includes(v) ? v : 'today'
  })
  const usage = useTeamUsage(period, ts.usageTick)
  const team = ts.teams.find((t) => t.id === teamId) ?? null

  // activity jump (mini window / toast): a meeting id, or one of its participant rooms (approval card)
  useAppEvent('cc:openRoom', ({ roomId, serviceId: sid }) => {
    if (sid !== serviceId) return
    const t = ts.teams.find((x) => x.id === roomId || x.members.some((m) => m.roomId === roomId))
    if (t) setTeamId(t.id)
  })

  useEffect(() => {
    if (ts.loaded && !team && ts.teams[0]) setTeamId(ts.teams[0].id)
  }, [ts.loaded, team, ts.teams])
  useEffect(() => {
    if (teamId) save(`team.pane.${paneIndex}.room`, teamId)
  }, [teamId, paneIndex])

  // [activity] the open meeting (and its participant rooms) count as seen
  const seenKey = team ? [team.id, ...team.members.map((m) => m.roomId)].join('|') : ''
  useEffect(() => {
    const ids = seenKey ? seenKey.split('|') : []
    setPaneRoom(paneIndex, ids[0] ?? null)
    ids.slice(1).forEach((id, i) => setPaneRoom(MEMBER_SEEN_BASE + paneIndex * 10 + i, id))
    return () => {
      setPaneRoom(paneIndex, null)
      for (let i = 0; i < CC_ENGINES.length; i++) setPaneRoom(MEMBER_SEEN_BASE + paneIndex * 10 + i, null)
    }
  }, [paneIndex, seenKey])

  const rooms = useMemo(() => ts.teams.map(teamAsRoom), [ts.teams])
  const toggleList = (): void =>
    setListOpen((v) => {
      save(`team.pane.${paneIndex}.list`, v ? '0' : '1')
      return !v
    })
  const toggleWide = (): void =>
    setWide((v) => {
      save(`team.pane.${paneIndex}.wide`, v ? '0' : '1')
      return !v
    })

  // very narrow pane (4칸 분할): the list is folded for display only and opens over the chat (useSidebar.ts)
  const side = useSidebar(listOpen, toggleList)
  const pickTeam = (id: string): void => {
    setTeamId(id)
    side.close()
  }

  return (
    <div className={`cc-pane team-pane${side.narrow ? ' narrow' : ''}`} ref={side.paneRef}>
      {side.overlay && <div className="cc-rooms-scrim" aria-hidden onMouseDown={side.close} />}
      {side.open && (
        <aside className="cc-rooms">
          <div className="cc-rooms-head">
            <span>회의방</span>
            <span className="cc-rooms-head-actions">
              <button className="cc-icon" title="새 회의방 만들기" aria-label="새 회의방 만들기" onClick={() => setDialog({ mode: 'create' })}>
                <Ic icon={Plus} size="md" />
              </button>
              {/* [⋯] 목록 메뉴(보기 방식 · 새 섹션): RoomList 가 여기에 그려요 (ListMenu.tsx) */}
              <span className="cc-rooms-more-slot" ref={setMoreSlot} />
            </span>
          </div>
          <SearchBox
            engine="team"
            query={search}
            onQuery={setSearch}
            onPick={(h) => {
              pickTeam(h.roomId)
              requestJump(h.roomId, h.messageId)
            }}
          />
          <RoomList
            key="team"
            engine="team"
            rooms={rooms}
            roomsLoaded={ts.loaded}
            currentId={team?.id ?? null}
            allByRoom={usage.allByTeam}
            hidden={!!search.trim()}
            onOpen={pickTeam}
            onEdit={(r) => {
              const t = ts.teams.find((x) => x.id === r.id)
              if (t) setDialog({ mode: 'edit', team: t })
            }}
            onSchedules={() => undefined}
            menuSlot={moreSlot}
            tipOf={(r) => {
              const t = ts.teams.find((x) => x.id === r.id)
              return t
                ? `${t.cwd}\n${TEAM_MODE_LABEL[t.mode]} · 참가자: ${t.members.map((m) => `${ENGINE_SPEAKER[m.engine].name} (${modelChip(m)})`).join(', ')}`
                : r.cwd
            }}
          />
          <TeamUsageCard
            data={usage}
            period={period}
            onPeriod={(p) => {
              save('team.usage.period', p)
              setPeriod(p)
            }}
            team={team}
          />
        </aside>
      )}
      {team ? (
        <TeamChat
          team={team}
          listOpen={side.open}
          onToggleList={side.toggle}
          wide={wide}
          onToggleWide={toggleWide}
          onEdit={() => setDialog({ mode: 'edit', team })}
        />
      ) : (
        <div className="cc-center">
          <div className="cc-welcome">
            <h3>AI 회의</h3>
            <p>
              Claude Code, Codex, Antigravity 가 한 방에서 서로 이야기해요.
              <br />
              먼저 <b>회의방</b>을 만들어 참가자와 진행 방식을 정해 주세요.
            </p>
            <button className="cx-btn primary" onClick={() => setDialog({ mode: 'create' })}>
              <Ic icon={Plus} />새 회의방 만들기
            </button>
            <small>참가자는 이 PC에 설치된 CLI 중에서 2~3개를 골라요.</small>
          </div>
        </div>
      )}
      {dialog && (
        <TeamDialog
          team={dialog.mode === 'edit' ? (ts.teams.find((t) => t.id === dialog.team.id) ?? dialog.team) : undefined}
          onClose={() => setDialog(null)}
          onSaved={(t) => {
            setDialog(null)
            setTeamId(t.id)
          }}
          onDeleted={() => {
            setDialog(null)
            setTeamId(null)
          }}
        />
      )}
    </div>
  )
}

// ---------- usage card: every meeting together, split by participant ----------

interface TeamUsageData {
  loaded: boolean
  period: CcTeamUsage
  allByTeam: Record<string, CcUsageTotals>
  allByTeamEngine: CcTeamUsage['byTeamEngine']
}
const EMPTY: CcTeamUsage = { total: ZERO, byEngine: {}, byTeam: {}, byTeamEngine: {}, usdToKrw: 0 }

function useTeamUsage(period: UsagePeriod, tick: number): TeamUsageData {
  const [data, setData] = useState<TeamUsageData>({ loaded: false, period: EMPTY, allByTeam: {}, allByTeamEngine: {} })
  const [clock, setClock] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setClock((c) => c + 1), 5 * 60_000)
    return () => window.clearInterval(t)
  }, [])
  useEffect(() => {
    let alive = true
    const since = periodStart(period)
    const all = window.hub.invoke('cc:teamUsage', {})
    const sel = since === undefined ? all : window.hub.invoke('cc:teamUsage', { since })
    Promise.all([all, sel])
      .then(([a, s]) => alive && setData({ loaded: true, period: s, allByTeam: a.byTeam, allByTeamEngine: a.byTeamEngine }))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [period, tick, clock])
  return data
}

function TeamUsageCard({
  data,
  period,
  onPeriod,
  team
}: {
  data: TeamUsageData
  period: UsagePeriod
  onPeriod: (p: UsagePeriod) => void
  team: CcTeam | null
}): React.JSX.Element {
  const limits = useLimits()
  // the only dollars here are Claude Code's estimate: shown only when Claude is sure to be billed per use
  const hideCost = useHideCost('claude')
  const t = data.period.total
  const sum = t.in + t.out
  const rate = data.period.usdToKrw
  const pctOf = (e: CcEngine): number | null => {
    if (e === 'antigravity') return null
    const src = limits[e]
    return src?.windows.length ? Math.round(Math.max(...src.windows.map((w) => w.usedPct))) : null
  }
  const mine = team ? data.period.byTeam[team.id] : undefined
  const mineBy = team ? data.period.byTeamEngine[team.id] ?? {} : {}
  return (
    <section className="cc-usage team-usage" aria-label="토큰 사용량">
      <div className="cc-usage-body">
        <div className="cc-usage-title">AI 회의 토큰 사용량</div>
        <div className="cc-usage-seg" role="tablist" aria-label="기간">
          {USAGE_PERIODS.map((p) => (
            <button key={p} role="tab" aria-selected={p === period} className={p === period ? 'on' : ''} title={PERIOD_LONG[p]} onClick={() => onPeriod(p)}>
              {PERIOD_SHORT[p]}
            </button>
          ))}
        </div>
        <div className="cc-usage-total">
          <b title={exact(sum)}>합계 {fmtTok(sum)}</b>
          <span title={`${PERIOD_LONG[period]} 발언 ${t.runs}회`}>{t.runs}회</span>
        </div>
        <div className="team-usage-rows">
          {CC_ENGINES.map((e) => {
            const u = data.period.byEngine[e] ?? ZERO
            const pct = pctOf(e)
            return (
              <div key={e} className={`team-usage-row team-${e}`} title={`${ENGINE_SPEAKER[e].name}\n입력 ${exact(u.in)}\n출력 ${exact(u.out)}\n${u.runs}회`}>
                <span className={`team-avatar team-${e}`} aria-hidden>
                  {ENGINE_SPEAKER[e].avatar}
                </span>
                <span className="team-usage-name">{ENGINE_SPEAKER[e].name}</span>
                <span className="team-usage-v">{fmtTok(u.in + u.out)}</span>
                {pct !== null && (
                  <span className={`team-usage-lim${pct >= 95 ? ' over' : pct >= 80 ? ' warn' : ''}`} title="사용량 한도 (가장 높은 창)">
                    한도 {pct}%
                  </span>
                )}
              </div>
            )
          })}
        </div>
        {!hideCost && t.costUsd > 0 && (
          <div className="cc-usage-cost" title="Claude Code 가 알려 준 추정 비용 (참고용)">
            추정 {fmtUsd(t.costUsd)}
            {rate > 0 && <span> ≈ {fmtKrw(t.costUsd, rate)}</span>}
          </div>
        )}
        {team && (
          <div
            className="cc-usage-room"
            title={`${team.name}\n${team.members
              .map((m) => `${ENGINE_SPEAKER[m.engine].name}: ${exact((mineBy[m.engine]?.in ?? 0) + (mineBy[m.engine]?.out ?? 0))}`)
              .join('\n')}`}
          >
            이 회의방: {fmtTok((mine?.in ?? 0) + (mine?.out ?? 0))} (
            {team.members.map((m) => `${ENGINE_SPEAKER[m.engine].name} ${fmtTok((mineBy[m.engine]?.in ?? 0) + (mineBy[m.engine]?.out ?? 0))}`).join(' · ')})
          </div>
        )}
        {!data.loaded && <div className="cc-usage-room">불러오는 중…</div>}
      </div>
    </section>
  )
}

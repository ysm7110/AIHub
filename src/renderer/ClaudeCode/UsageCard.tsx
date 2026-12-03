// [cc] "사용량 한도" (LimitsSection) + "토큰 사용량" card pinned to the bottom of the room sidebar (always open): this tab's (engine's) usage only,
// by period. The chosen period is remembered per engine in localStorage (index.tsx).
import { useEffect, useState } from 'react'
import type { CcEngine, CcRoom } from '../../shared/ipc'
import { Daily, localDay } from './Daily'
import { LimitsSection } from './LimitsSection'
import { BookOpen, CalendarDays, X } from 'lucide-react'
import { Ledger } from './Ledger'
import { Ic } from './icons'
import {
  exact,
  fmtKrw,
  fmtTok,
  fmtUsd,
  PERIOD_LONG,
  PERIOD_SHORT,
  USAGE_PERIODS,
  ZERO,
  type UsageData,
  type UsagePeriod
} from './usage'

interface Props {
  engine: CcEngine
  data: UsageData
  period: UsagePeriod
  onPeriod: (p: UsagePeriod) => void
  /** selected room (shown as "이 방: …" for the chosen period) */
  room: CcRoom | null
}

export function UsageCard({ engine, data, period, onPeriod, room }: Props): React.JSX.Element {
  const rooms = data.period.total
  // Claude: conversations run outside the rooms (autopilot loops, the terminal) are added to the numbers shown
  const outside = data.period.outside
  const t = outside ? { ...rooms, in: rooms.in + outside.in, out: rooms.out + outside.out } : rooms
  const sum = t.in + t.out
  const inPct = sum > 0 ? (t.in / sum) * 100 : 0
  const showCost = engine === 'claude'
  const rate = data.usdToKrw
  const mine = room ? (data.period.byRoom[room.id] ?? ZERO) : null
  const [daily, setDaily] = useState<string | null>(null) // open 오늘 한 일 (date to show)
  const [hint, setHint] = useState(false)
  const [ledger, setLedger] = useState(false)
  // once per new day: a one-line hint when yesterday had activity (no popup, no notification)
  useEffect(() => {
    const today = localDay(new Date())
    const seen = localStorage.getItem('cc.daily.hint')
    if (seen === today) return
    const y = new Date()
    y.setDate(y.getDate() - 1)
    window.hub
      .invoke('cc:dailyDays', {})
      .then((days) => setHint(days.some((d) => d.date === localDay(y) && d.runs > 0)))
      .catch(() => undefined)
  }, [])
  const dismissHint = (): void => {
    localStorage.setItem('cc.daily.hint', localDay(new Date()))
    setHint(false)
  }

  return (
    <section className="cc-usage" aria-label="토큰 사용량">
      <LimitsSection engine={engine} />
      <div className="cc-usage-body">
        <div className="cc-usage-title">토큰 사용량</div>
        <div className="cc-usage-seg" role="tablist" aria-label="기간">
          {USAGE_PERIODS.map((p) => (
            <button
              key={p}
              role="tab"
              aria-selected={p === period}
              className={p === period ? 'on' : ''}
              title={PERIOD_LONG[p]}
              onClick={() => onPeriod(p)}
            >
              {PERIOD_SHORT[p]}
            </button>
          ))}
        </div>

        <div className="cc-usage-grid">
          <span className="cc-usage-k">
            <i className="cc-usage-sw in" aria-hidden />
            입력
          </span>
          <span className="cc-usage-v" title={exact(t.in)}>
            {fmtTok(t.in)}
          </span>
          <span className="cc-usage-k">
            <i className="cc-usage-sw out" aria-hidden />
            출력
          </span>
          <span className="cc-usage-v" title={exact(t.out)}>
            {fmtTok(t.out)}
          </span>
        </div>

        <div
          className="cc-usage-bar"
          title={sum > 0 ? `입력 ${Math.round(inPct)}% · 출력 ${100 - Math.round(inPct)}%` : '아직 기록이 없어요'}
        >
          {sum > 0 && (
            <>
              <span className="in" style={{ width: `${inPct}%` }} />
              <span className="out" style={{ width: `${100 - inPct}%` }} />
            </>
          )}
        </div>

        <div className="cc-usage-total">
          <b title={exact(sum)}>합계 {fmtTok(sum)}</b>
          <span title={`${PERIOD_LONG[period]} 실행 ${t.runs.toLocaleString('ko-KR')}회`}>{t.runs}회</span>
        </div>

        {showCost && (
          <div
            className="cc-usage-cost"
            title={`Claude Code 가 알려 준 추정 비용이에요 (실제 청구액과 다를 수 있어요).${outside && outside.sessions > 0 ? '\n앱 밖 실행은 비용을 알 수 없어 빠져 있어요.' : ''}\n$${t.costUsd.toFixed(6)}${
              rate > 0 ? `\n환율 1$ = ${rate.toLocaleString('ko-KR')}원` : ''
            }`}
          >
            추정 {fmtUsd(t.costUsd)}
            {rate > 0 && <span> ≈ {fmtKrw(t.costUsd, rate)}</span>}
          </div>
        )}

        {outside && outside.sessions > 0 && (
          <div
            className="cc-usage-room"
            title={`AI Hub 방이 아닌 곳에서 돌린 Claude Code 예요 (자동 실행 스크립트, 터미널 등).
입력 ${exact(outside.in)}
출력 ${exact(outside.out)}
대화 ${outside.sessions.toLocaleString('ko-KR')}개
위 합계에 들어 있어요. 실행 횟수와 추정 비용에는 들어 있지 않아요. 최대 1분 늦게 반영돼요.`}
          >
            그중 앱 밖 실행: 입력 {fmtTok(outside.in)} · 출력 {fmtTok(outside.out)}
          </div>
        )}
        {mine && (
          <div
            className="cc-usage-room"
            title={`${room?.name}\n입력 ${exact(mine.in)}\n출력 ${exact(mine.out)}\n${mine.runs}회`}
          >
            이 방: 입력 {fmtTok(mine.in)} · 출력 {fmtTok(mine.out)}
          </div>
        )}
        {!data.loaded && <div className="cc-usage-room">불러오는 중…</div>}
        {hint && (
          <div className="cc-daily-hint">
            <button
              className="cc-daily-hint-go"
              onClick={() => {
                const y = new Date()
                y.setDate(y.getDate() - 1)
                dismissHint()
                setDaily(localDay(y))
              }}
            >
              어제 한 일 보기
            </button>
            <button className="cc-daily-hint-x" aria-label="닫기" title="닫기" onClick={dismissHint}>
              <Ic icon={X} size="xs" />
            </button>
          </div>
        )}
        <button className="cx-btn cc-daily-open" onClick={() => setDaily(localDay(new Date()))}>
          <Ic icon={CalendarDays} />
          오늘 한 일
        </button>
        {showCost && (
          <button className="cx-btn cc-daily-open" title="토큰이 어디에 쓰였는지 보기 (Claude 만)" onClick={() => setLedger(true)}>
            <Ic icon={BookOpen} />
            가계부
          </button>
        )}
      </div>
      {ledger && <Ledger onClose={() => setLedger(false)} />}
      {daily && <Daily initialDate={daily} onClose={() => setDaily(null)} />}
    </section>
  )
}

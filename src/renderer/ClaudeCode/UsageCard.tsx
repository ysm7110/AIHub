// [cc] "사용량 한도" (LimitsSection) + "토큰 사용량" card pinned to the bottom of the room sidebar (always open): this tab's (engine's) usage only,
// by period. The chosen period is remembered per engine in localStorage (index.tsx).
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { CcEngine, CcRoom } from '../../shared/ipc'
import { Daily, localDay } from './Daily'
import { LimitsSection } from './LimitsSection'
import { BookOpen, CalendarDays, ChevronDown, ChevronRight, X } from 'lucide-react'
import { Ledger } from './Ledger'
import { Ic } from './icons'
import { enginePrefix } from './labels'
import cfg from './narrow.config.json'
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

/** "$300", "$12.4", "$0.31" (the folded line; the exact value is in the tooltip) */
const shortUsd = (v: number): string => (v >= 100 ? `$${Math.round(v)}` : v >= 10 ? `$${v.toFixed(1)}` : fmtUsd(v))
/** "6.4억", "1836만", else as the card shows it */
const shortTok = (n: number): string =>
  n >= 1e8 ? `${+(n / 1e8).toFixed(n >= 1e9 ? 0 : 1)}억` : n >= 1e7 ? `${Math.round(n / 1e4)}만` : fmtTok(n)

/**
 * 토큰 사용량 펼침/접힘. A low sidebar (height < narrow.config.json tokenOpenMinHeight, measured on the sidebar
 * itself) starts folded, a tall one open; the user's choice is remembered separately for low and tall sidebars,
 * so folding it on the laptop does not fold it on the big monitor.
 */
function useTokenFold(engine: CcEngine, box: RefObject<HTMLElement | null>): { open: boolean; toggle: () => void } {
  const [tall, setTall] = useState<boolean | null>(null)
  const key = (t: boolean): string => `${enginePrefix(engine)}.usage.tokOpen.${t ? 'tall' : 'short'}`
  const read = (t: boolean): boolean => {
    try {
      const v = localStorage.getItem(key(t))
      return v === null ? t : v === '1'
    } catch {
      return t
    }
  }
  const [, bump] = useState(0)
  const side = box.current?.closest<HTMLElement>('.cc-rooms') ?? null
  useEffect(() => {
    const el = box.current?.closest<HTMLElement>('.cc-rooms')
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => {
      const h = e.contentRect.height
      if (h > 0) setTall(h >= cfg.sidebar.tokenOpenMinHeight) // 0 = hidden tab: keep the last answer
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [box, side])
  // first paint before the measurement: guess from the window (corrected right after)
  const t = tall ?? window.innerHeight >= cfg.sidebar.tokenOpenMinHeight + 120
  const open = read(t)
  const toggle = useCallback(() => {
    try {
      localStorage.setItem(key(t), open ? '0' : '1')
    } catch {
      /* ignore */
    }
    bump((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, open, engine])
  return { open, toggle }
}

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
  // … and so are the helper agents (subagents) started in the rooms: a run log only has the main conversation's tokens
  const helpers = outside?.helpers
  const outCost = outside?.costUsd ?? 0
  const t = outside
    ? {
        ...rooms,
        in: rooms.in + outside.in + (helpers?.in ?? 0),
        out: rooms.out + outside.out + (helpers?.out ?? 0),
        costUsd: rooms.costUsd + outCost
      }
    : rooms
  const sum = t.in + t.out
  const inPct = sum > 0 ? (t.in / sum) * 100 : 0
  const showCost = engine === 'claude'
  const rate = data.usdToKrw
  const mine = room ? (data.period.byRoom[room.id] ?? ZERO) : null
  const [daily, setDaily] = useState<string | null>(null) // open 오늘 한 일 (date to show)
  const [hint, setHint] = useState(false)
  const [ledger, setLedger] = useState(false)
  const boxRef = useRef<HTMLElement>(null)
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

  const openYesterday = (): void => {
    const y = new Date()
    y.setDate(y.getDate() - 1)
    dismissHint()
    setDaily(localDay(y))
  }
  const fold = useTokenFold(engine, boxRef)
  const costTip = `API 요금으로 따진 추정 비용이에요 (구독으로 쓰면 실제 청구액과 달라요).
방: ${fmtUsd(rooms.costUsd)} (Claude Code 가 알려 준 값, 보조 Agent 포함)${
    outside && outside.sessions > 0 ? `\n앱 밖 실행: ${fmtUsd(outCost)} (토큰 수 × 요금표로 계산)` : ''
  }${rate > 0 ? `\n환율 1$ = ${rate.toLocaleString('ko-KR')}원` : ''}`

  if (!fold.open) {
    // 접힌 토큰 사용량: 한 줄 (누르면 펼침) + 오늘 한 일 · 가계부 아이콘. 한도(위)는 항상 그대로 보여요.
    return (
      <section className="cc-usage folded" aria-label="토큰 사용량" ref={boxRef}>
        <LimitsSection engine={engine} />
        <div className="cc-usage-fold">
          <button
            className="cc-usage-foldbtn"
            aria-expanded={false}
            title={`토큰 사용량 펼치기\n${PERIOD_LONG[period]}: 입력 ${exact(t.in)} · 출력 ${exact(t.out)} · ${t.runs}회${
              showCost ? `\n${costTip}` : ''
            }`}
            onClick={fold.toggle}
          >
            <Ic icon={ChevronRight} size="xs" />
            <span className="cc-usage-foldtext">
              토큰 {PERIOD_SHORT[period]} <b>{data.loaded ? shortTok(sum) : '…'}</b>
              {showCost && data.loaded && <> · {shortUsd(t.costUsd)}</>}
            </span>
          </button>
          <button
            className={`cc-icon cc-usage-foldicon${hint ? ' dot' : ''}`}
            title={hint ? '어제 한 일 보기' : '오늘 한 일'}
            aria-label={hint ? '어제 한 일 보기' : '오늘 한 일'}
            onClick={() => (hint ? openYesterday() : setDaily(localDay(new Date())))}
          >
            <Ic icon={CalendarDays} size="xs" />
          </button>
          {showCost && (
            <button
              className="cc-icon cc-usage-foldicon"
              title="가계부: 토큰이 어디에 쓰였는지 보기 (Claude 만)"
              aria-label="가계부"
              onClick={() => setLedger(true)}
            >
              <Ic icon={BookOpen} size="xs" />
            </button>
          )}
        </div>
        {ledger && <Ledger onClose={() => setLedger(false)} />}
        {daily && <Daily initialDate={daily} onClose={() => setDaily(null)} />}
      </section>
    )
  }

  return (
    <section className="cc-usage" aria-label="토큰 사용량" ref={boxRef}>
      <LimitsSection engine={engine} />
      <div className="cc-usage-body">
        <button className="cc-usage-title cc-usage-titlebtn" aria-expanded title="토큰 사용량 한 줄로 접기" onClick={fold.toggle}>
          <Ic icon={ChevronDown} size="xs" />
          토큰 사용량
        </button>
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
          <div className="cc-usage-cost" title={costTip}>
            추정 {fmtUsd(t.costUsd)}
            {rate > 0 && <span> ≈ {fmtKrw(t.costUsd, rate)}</span>}
          </div>
        )}

        {outside && outside.sessions > 0 && (
          <div
            className="cc-usage-room"
            title={`AI Hub 방이 아닌 곳에서 돌린 Claude Code 예요 (자동 실행 스크립트, 터미널, Claude 앱 등).
입력 ${exact(outside.in)}
출력 ${exact(outside.out)}
대화 ${outside.sessions.toLocaleString('ko-KR')}개
추정 비용 ${fmtUsd(outCost)} (토큰 수 × 요금표)
위 합계와 추정 비용에 들어 있어요. 실행 횟수에는 들어 있지 않아요. 최대 1분 늦게 반영돼요.`}
          >
            <span>그중 앱 밖 실행</span>
            <span>
              입력 {fmtTok(outside.in)} · 출력 {fmtTok(outside.out)}
            </span>
          </div>
        )}
        {helpers && helpers.in + helpers.out > 0 && (
          <div
            className="cc-usage-room"
            title={`방에서 일하다가 부른 보조 Agent(도우미)가 쓴 토큰이에요.
입력 ${exact(helpers.in)}
출력 ${exact(helpers.out)}
위 합계에 들어 있어요. 방별 숫자("이 방")에는 들어 있지 않아요. 최대 1분 늦게 반영돼요.`}
          >
            <span>그중 보조 Agent</span>
            <span>
              입력 {fmtTok(helpers.in)} · 출력 {fmtTok(helpers.out)}
            </span>
          </div>
        )}
        {mine && (
          <div
            className="cc-usage-room"
            title={`${room?.name}\n입력 ${exact(mine.in)}\n출력 ${exact(mine.out)}\n${mine.runs}회`}
          >
            <span>이 방</span>
            <span>
              입력 {fmtTok(mine.in)} · 출력 {fmtTok(mine.out)}
            </span>
          </div>
        )}
        {!data.loaded && <div className="cc-usage-room">불러오는 중…</div>}
        {hint && (
          <div className="cc-daily-hint">
            <button className="cc-daily-hint-go" onClick={openYesterday}>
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

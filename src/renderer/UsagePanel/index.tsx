// [usage] Usage detail panel: Claude snapshot + daily bar chart (7/30 days). Draws over the pane area.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { TriangleAlert } from 'lucide-react'
import type { LimitSource, LimitWindow, UsageHistoryRow, UsageLimits, UsageStatus } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { AGY_GROUP_NAME, AGY_GROUPS, CLAUDE_LOGIN_TIP, fmtRemain, fmtResetAbs, fmtTime, fmtTokens } from '../StatusBar/format'
import './UsagePanel.css'

const COLORS = ['#7c6cf2', '#4fb68a', '#e8a93a', '#ef6b73', '#4aa3df', '#b07cd8']

function Meter({ label, pct, alertPct }: { label: string; pct: number; alertPct: number }): React.JSX.Element {
  const cls = pct >= 100 ? 'full' : pct >= alertPct ? 'warn' : ''
  return (
    <div className="usage-meter">
      <span>{label}</span>
      <div className="track">
        <div className={`fill ${cls}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <span>{Math.round(pct)}%</span>
    </div>
  )
}

function dayList(days: number): string[] {
  const out: string[] = []
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - (days - 1))
  for (let i = 0; i < days; i++) {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    out.push(`${y}-${m}-${dd}`)
    d.setDate(d.getDate() + 1)
  }
  return out
}

function Chart({
  days,
  rows,
  services,
  metric,
  colorOf
}: {
  days: number
  rows: UsageHistoryRow[]
  services: Pick<UsageStatus, 'serviceId' | 'name'>[]
  metric: 'messages' | 'tokens'
  /** one fixed colour per service, the same in the legend and for every period */
  colorOf: (serviceId: string) => string
}): React.JSX.Element {
  const dates = useMemo(() => dayList(days), [days])
  const W = 680
  const H = 180
  const padL = 40
  const padB = 18
  const padT = 8
  const innerW = W - padL
  const innerH = H - padB - padT
  const value = (date: string, id: string): number => {
    const r = rows.find((x) => x.date === date && x.serviceId === id)
    return r ? r[metric] : 0
  }
  const max = Math.max(1, ...dates.map((d) => services.reduce((a, s) => a + value(d, s.serviceId), 0)))
  const slot = innerW / dates.length
  const bw = Math.max(2, slot * 0.7)
  return (
    <svg className="usage-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={padL} x2={W} y1={padT + innerH * (1 - f)} y2={padT + innerH * (1 - f)} />
          <text x={padL - 4} y={padT + innerH * (1 - f) + 3} textAnchor="end">
            {metric === 'tokens' ? `≈${fmtTokens(Math.round(max * f))}` : Math.round(max * f)}
          </text>
        </g>
      ))}
      {dates.map((d, i) => {
        let y = padT + innerH
        const x = padL + i * slot + (slot - bw) / 2
        return (
          <g key={d}>
            {services.map((s) => {
              const v = value(d, s.serviceId)
              if (!v) return null
              const h = (v / max) * innerH
              y -= h
              return (
                <rect key={s.serviceId} x={x} y={y} width={bw} height={h} fill={colorOf(s.serviceId)}>
                  <title>{`${d} ${s.name}: ${metric === 'tokens' ? '≈' + fmtTokens(v) : v + '회'}`}</title>
                </rect>
              )
            })}
            {(days === 7 || i % 5 === 0) && (
              <text x={x + bw / 2} y={H - 4} textAnchor="middle">
                {d.slice(5)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

function LimitRows({ windows, alertPct }: { windows: LimitWindow[]; alertPct: number }): React.JSX.Element {
  return (
    <div className="usage-rows">
      {windows.map((w) => (
        <div key={w.key}>
          <Meter label={w.label} pct={w.usedPct} alertPct={alertPct} />
          <div className="usage-note">
            {w.resetsAt
              ? `초기화: ${fmtResetAbs(w.resetsAt)} · 남은 시간 ${fmtRemain(w.resetsAt)}`
              : w.group && w.usedPct === 0 // Antigravity gives no reset time to a group nobody used yet
                ? '아직 쓰지 않았어요'
                : `초기화: ${fmtResetAbs(w.resetsAt)}`}
          </div>
        </div>
      ))}
    </div>
  )
}

function LimitSection({ name, src, alertPct }: { name: string; src: LimitSource; alertPct: number }): React.JSX.Element {
  // Antigravity: two model groups, each with its own limits
  const groups = AGY_GROUPS.map((g) => ({ g, windows: src.windows.filter((w) => w.group === g) })).filter((x) => x.windows.length)
  return (
    <div className="usage-snap">
      <div className="usage-note">
        {name}
        {src.plan ? ` (${src.plan})` : ''}
        {src.windows.length
          ? ` · 마지막 확인 ${fmtTime(src.updatedAt)}${src.stale ? ` · 이후 읽기 실패${src.error ? `: ${src.error}` : ''}` : ''}`
          : ` · 한도를 읽지 못했어요${src.error ? `: ${src.error}` : ''}`}
      </div>
      {groups.length ? (
        groups.map(({ g, windows }) => (
          <div key={g} className="usage-group">
            <div className="usage-group-name">{AGY_GROUP_NAME[g]} 모델</div>
            <LimitRows windows={windows} alertPct={alertPct} />
          </div>
        ))
      ) : (
        <LimitRows windows={src.windows} alertPct={alertPct} />
      )}
    </div>
  )
}

export function UsagePanel({
  statuses,
  limits,
  onClose
}: {
  statuses: UsageStatus[]
  limits?: UsageLimits
  onClose: () => void
}): React.JSX.Element {
  useOverlay(true)
  const [days, setDays] = useState<7 | 30>(7)
  const [metric, setMetric] = useState<'messages' | 'tokens'>('messages')
  const [rows, setRows] = useState<UsageHistoryRow[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let alive = true
    void window.hub.invoke('usage:getHistory', { days }).then((r) => {
      if (!alive) return
      setRows(r.rows)
      setNames(r.names ?? {})
    })
    return () => {
      alive = false
    }
  }, [days, statuses])

  // Is there anything at all in the longest period? Decides whether the 일별 사용 block (with its 7일/30일 buttons) is shown,
  // so records older than a week stay reachable for a tab that is no longer counted.
  const [hasOld, setHasOld] = useState(false)
  useEffect(() => {
    let alive = true
    void window.hub
      .invoke('usage:getHistory', { days: 30 })
      .then((r) => alive && setHasOld(r.rows.some((x) => x.messages > 0 || x.tokens > 0)))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [statuses])

  const refreshLimits = useCallback(async () => {
    setBusy(true)
    setMsg('')
    try {
      const r = await window.hub.invoke('usage:limitsRefresh')
      if (r.throttled) setMsg(`${Math.ceil(r.nextInMs / 1000)}초 뒤에 다시 새로고침할 수 있습니다.`)
    } finally {
      setBusy(false)
    }
  }, [])

  const alertPct = statuses[0]?.alertPct ?? 80
  const planLimitsMissing = statuses.some((s) => s.mode === 'plan-limits') && !limits?.claude?.windows.length
  // tabs the app does not count (it puts nothing into their pages) are left out; the chart keeps one that still has
  // rows in the chosen period, so older days stay readable until they age out
  const counted = statuses.filter((s) => s.counted)
  const used = (id: string): boolean => rows.some((r) => r.serviceId === id && (r.messages > 0 || r.tokens > 0))
  // records of a tab that is not in the status list (opened in the browser now, or deleted) are still shown
  const strays = [...new Set(rows.map((r) => r.serviceId))]
    .filter((id) => !statuses.some((s) => s.serviceId === id) && used(id))
    .sort()
    .map((id) => ({ serviceId: id, name: names[id] ?? id }))
  const charted: Pick<UsageStatus, 'serviceId' | 'name'>[] = [...statuses.filter((s) => s.counted || used(s.serviceId)), ...strays]
  // colour by the place in the full list, not in the filtered one: a service keeps its colour when the period changes
  const colorOf = (id: string): string => {
    const i = statuses.findIndex((s) => s.serviceId === id)
    if (i >= 0) return COLORS[i % COLORS.length]
    // not in the list: a colour from the id itself, so it does not depend on the period either
    let h = 0
    for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    return COLORS[(statuses.length + h) % COLORS.length]
  }
  // antigravity is there only while it is switched on (also when its numbers could not be read: the reason is shown)
  const hasLimits = !!(limits?.claude?.windows.length || limits?.codex?.windows.length || limits?.antigravity)
  const showDaily = counted.length > 0 || hasOld

  return createPortal(
    <div className="usage-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="usage-panel" role="dialog" aria-label="사용량">
        <div className="head">
          <h2>사용량</h2>
          <span className="sp" />
          <button className="btn" onClick={onClose}>
            닫기
          </button>
        </div>
        {msg && <div className="usage-note">{msg}</div>}

        {statuses.some((s) => s.injectError) && (
          <>
            <h3 className="usage-h-warn">
              <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
              사이트 스크립트 오류
            </h3>
            <div className="usage-snap">
              {statuses
                .filter((s) => s.injectError)
                .map((s) => (
                  <div key={s.serviceId} className="usage-warn">
                    <div className="usage-warn-line">
                      <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
                      <span>
                        {s.name}: {s.injectError}
                      </span>
                    </div>
                    <div className="usage-note">
                      해결: 설정 → 사이트 커스텀 편집기에서 {s.name}의 CSS/JS를 확인하세요. 저장하거나 페이지를 다시 불러와 오류 없이 적용되면 이 표시는 자동으로 사라집니다.
                    </div>
                  </div>
                ))}
            </div>
          </>
        )}

        {limits && hasLimits ? (
          <>
            <div className="head">
              <h3>요금제 한도 (공식 수치)</h3>
              <span className="sp" />
              <button className="btn" disabled={busy} onClick={() => void refreshLimits()}>
                {busy ? '읽는 중...' : '지금 새로고침'}
              </button>
            </div>
            {limits.claude?.windows.length ? <LimitSection name="Claude" src={limits.claude} alertPct={alertPct} /> : null}
            {limits.codex?.windows.length ? <LimitSection name="Codex" src={limits.codex} alertPct={alertPct} /> : null}
            {limits.antigravity ? <LimitSection name="Antigravity" src={limits.antigravity} alertPct={alertPct} /> : null}
          </>
        ) : null}

        {planLimitsMissing && (
          <>
            <h3>Claude 요금제 한도</h3>
            <div className="usage-snap">
              <div className="usage-note" title={CLAUDE_LOGIN_TIP}>
                Claude Code 로그인 필요 - {CLAUDE_LOGIN_TIP}
              </div>
            </div>
          </>
        )}

        {counted.length > 0 && (
          <>
            <h3>오늘 메시지 수 (앱 집계)</h3>
            <div className="usage-snap">
              {counted.map((s) => (
                  <div key={s.serviceId} className="usage-note">
                    {s.name}: {s.todayMessages ?? 0}회{s.status === 'limit' ? ' · 한도 도달' : ''}
                  </div>
                ))}
            </div>
          </>
        )}

        {showDaily && (
          <>
        <h3>일별 사용 (앱 집계, ≈ 추정)</h3>
        <div className="head">
          <div className="seg">
            <button className={days === 7 ? 'on' : ''} onClick={() => setDays(7)}>
              7일
            </button>
            <button className={days === 30 ? 'on' : ''} onClick={() => setDays(30)}>
              30일
            </button>
          </div>
          <div className="seg">
            <button className={metric === 'messages' ? 'on' : ''} onClick={() => setMetric('messages')}>
              횟수
            </button>
            <button className={metric === 'tokens' ? 'on' : ''} onClick={() => setMetric('tokens')}>
              ≈토큰
            </button>
          </div>
        </div>
        {charted.length > 0 ? (
          <>
            <div className="usage-legend">
              {charted.map((s) => (
                <span key={s.serviceId}>
                  <i style={{ background: colorOf(s.serviceId) }} />
                  {s.name}
                </span>
              ))}
            </div>
            <Chart days={days} rows={rows} services={charted} metric={metric} colorOf={colorOf} />
          </>
        ) : (
          <div className="usage-note">이 기간에는 기록이 없어요.</div>
        )}
        <div className="usage-note">
          토큰은 보낸 질문/받은 답변 텍스트로 계산한 근사치입니다. API 탭의 정확한 토큰/요금은 활성화 시 합산됩니다.
        </div>
          </>
        )}

        {!hasLimits && !planLimitsMissing && !showDaily && <div className="usage-note">아직 보여 줄 사용량이 없어요.</div>}
      </div>
    </div>,
    document.body
  )
}

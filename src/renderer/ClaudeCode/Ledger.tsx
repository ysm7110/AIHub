// [cc] 토큰 가계부 panel: where the Claude Code tokens went (read from ~/.claude/projects by main, Claude only).
// Cost bars are RELATIVE cost (tokens x weights from config/ledger.default.json), not money.
import { useEffect, useState } from 'react'
import type { LedgerResult } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import { BookOpen, X } from 'lucide-react'
import './ledger.css'

const PERIODS: Array<{ d: 1 | 7 | 30; label: string }> = [
  { d: 1, label: '오늘' },
  { d: 7, label: '7일' },
  { d: 30, label: '30일' }
]
const pct = (v: number): string => `${(v * 100).toFixed(v > 0 && v < 0.01 ? 1 : 0)}%`
const fmtTok = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString('ko-KR')

const PARTS = [
  { key: 'cacheRead', label: '다시 읽기', cls: 'read', tip: '이어 말할 때마다 앞 대화를 다시 읽는 토큰 (싸지만 양이 많아요)' },
  { key: 'cacheWrite', label: '쓰기', cls: 'write', tip: '대화·파일 내용을 처음 저장하는 토큰' },
  { key: 'input', label: '입력', cls: 'in', tip: '저장되지 않고 바로 읽은 새 입력' },
  { key: 'output', label: '출력', cls: 'out', tip: 'Claude 가 쓴 답' }
] as const

function hint(r: LedgerResult): string {
  if (!r.totals.calls) return '이 기간에는 기록이 없어요.'
  if (r.share.cacheRead >= 0.5) return '다시 읽기 비중이 높아요. 대화가 길어졌다면 새 방으로 이어가기/정리를 써 보세요.'
  if (r.share.output >= 0.4) return '출력 비중이 높아요. 답이 길다면 "간단히"라고 요청해 보세요.'
  if (r.share.cacheWrite >= 0.4) return '쓰기 비중이 높아요. 큰 파일을 자주 새로 읽고 있지 않은지 살펴보세요.'
  return '한쪽으로 치우친 곳은 없어요.'
}

const fmtM = (n: number): string => `${(n / 1_000_000).toFixed(1)}M`

function Daily({ d }: { d: LedgerResult['daily'] }): React.JSX.Element {
  if (d.lineKind === 'none')
    return <p className="cc-ledger-sub">오늘 {fmtM(d.today)} · 비교할 지난 기록이 아직 없어요. 목표를 정하려면 ledger.user.json 에 dailyBudget 을 적으세요.</p>
  const ratio = d.line > 0 ? d.today / d.line : 0
  const level = ratio >= 1 ? 'over' : ratio >= 0.8 ? 'near' : ''
  const kind = d.lineKind === 'budget' ? '오늘 목표' : '지난 7일 하루 평균'
  return (
    <div className="cc-ledger-daily" title="상대 비용이에요. 실제 요금이 아니에요">
      <div className="cc-ledger-budget" role="img" aria-label={`${kind} 대비 ${Math.round(ratio * 100)}%`}>
        <i className={level} style={{ width: `${Math.min(ratio, 1) * 100}%` }} />
      </div>
      <span className={level}>
        오늘 {fmtM(d.today)} / {kind} {fmtM(d.line)} ({Math.round(ratio * 100)}%)
        {ratio >= 1 ? ' · 넘었어요. 새 방으로 이어가기를 써 보세요' : ''}
      </span>
    </div>
  )
}

export function Ledger({ onClose }: { onClose: () => void }): React.JSX.Element {
  useOverlay(true)
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const [data, setData] = useState<LedgerResult | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setData(null)
    setErr(null)
    window.hub
      .invoke('usage:ledger', { days })
      .then((r) => alive && setData(r))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [days])

  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog cc-ledger" role="dialog" aria-label="토큰 가계부">
        <div className="cx-head">
          <h2>
            <Ic icon={BookOpen} size="md" className="lead" />
            토큰 가계부
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-ledger-body">
          <div className="cc-ledger-top">
            <div className="cc-usage-seg" role="tablist" aria-label="기간">
              {PERIODS.map((p) => (
                <button key={p.d} role="tab" aria-selected={p.d === days} className={p.d === days ? 'on' : ''} onClick={() => setDays(p.d)}>
                  {p.label}
                </button>
              ))}
            </div>
            <span className="cc-ledger-note">Claude 만 집계 (Codex 제외)</span>
          </div>
          {err && <div className="cc-ledger-empty">읽지 못했어요: {err}</div>}
          {!err && !data && <div className="cc-ledger-empty">계산하는 중… (처음에는 조금 걸려요)</div>}
          {data && (
            <>
              <section>
                <h3>비용 비중 <small>(상대 비용이에요. 실제 요금이 아니에요)</small></h3>
                <div className="cc-ledger-bar" role="img" aria-label="비용 비중">
                  {PARTS.map((p) => (
                    <span key={p.key} className={p.cls} style={{ width: `${data.share[p.key] * 100}%` }} title={`${p.label} ${pct(data.share[p.key])}`} />
                  ))}
                </div>
                <div className="cc-ledger-legend">
                  {PARTS.map((p) => (
                    <span key={p.key} title={p.tip}>
                      <i className={`cc-ledger-sw ${p.cls}`} aria-hidden />
                      {p.label} {pct(data.share[p.key])} <small>({fmtTok(data.totals[p.key])})</small>
                    </span>
                  ))}
                </div>
                <p className="cc-ledger-hint">{hint(data)}</p>
                <p className="cc-ledger-sub" title="이어 말할 때 앞 대화를 싸게 읽은 비율이에요. 낮으면 모델·지침 파일을 중간에 바꿨거나 오래 쉬어서 캐시가 초기화된 거예요">
                  캐시 적중 {data.cacheHit === null ? '-' : pct(data.cacheHit)}
                </p>
                <Daily d={data.daily} />
                <p className="cc-ledger-sub">API 호출 {data.totals.calls.toLocaleString('ko-KR')}회 · 파일 {data.files}개</p>
              </section>
              <section>
                <h3>방 TOP 5</h3>
                {data.rooms.length === 0 && <div className="cc-ledger-empty">기록이 없어요.</div>}
                {data.rooms.map((r) => (
                  <div className="cc-ledger-row" key={r.sessionId} title={`${r.name}\n프로젝트 ${r.project}`}>
                    <span className="nm">
                      {r.name}
                      <small> {r.project}</small>
                    </span>
                    <span className="bar">
                      <i style={{ width: `${Math.max(r.costShare * 100, 1)}%` }} />
                    </span>
                    <span className="v">{pct(r.costShare)}</span>
                    <span className="v dim" title={`호출 수 / 캐시 적중률 (⚠ 는 50% 미만: 캐시가 자주 초기화됐어요)
호출당 평균 다시 읽기 ${fmtTok(r.avgCacheRead)} 토큰`}>
                      {r.calls}회 · 적중 {pct(r.cacheHit)}{r.calls >= 5 && r.cacheHit < 0.5 ? ' ⚠' : ''}
                    </span>
                  </div>
                ))}
              </section>
              <section>
                <h3>도구 결과 비중 <small>(글자 수 기준)</small></h3>
                {data.tools.length === 0 && <div className="cc-ledger-empty">기록이 없어요.</div>}
                {data.tools.map((t) => (
                  <div className="cc-ledger-row" key={t.tool}>
                    <span className="nm">{t.tool}</span>
                    <span className="bar">
                      <i style={{ width: `${Math.max(t.share * 100, 1)}%` }} />
                    </span>
                    <span className="v">{pct(t.share)}</span>
                    <span className="v dim">{t.count}회</span>
                  </div>
                ))}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

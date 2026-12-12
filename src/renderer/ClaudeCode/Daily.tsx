// [cc] "오늘 한 일": one day's work across the CLI tabs (local data only). Opened from the usage card.
// Numbers come from main (cc:dailySummary); charts are generated Markdown shown by the same rich renderer as chat.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CcDailyDay, CcDailyEngine, CcDailySummary } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { ENGINE_NAME } from './labels'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Folder, Square, TriangleAlert, X } from 'lucide-react'
import { Ic } from './icons'
import { MarkdownText } from './Messages'
import { goToRoom } from './nav'
import { useHideCost } from './usage'

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토']
const pad = (n: number): string => String(n).padStart(2, '0')
export const localDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseDay = (s: string): Date => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
const shiftDay = (s: string, n: number): string => {
  const d = parseDay(s)
  d.setDate(d.getDate() + n)
  return localDay(d)
}
const dayLabel = (s: string): string => {
  const d = parseDay(s)
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY[d.getDay()]})`
}
const fmtNum = (n: number): string => n.toLocaleString('ko-KR')
const fmtTok = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : fmtNum(n)
const fmtDur = (ms: number): string => {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}초`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}분 ${s % 60}초` : `${Math.floor(m / 60)}시간 ${m % 60}분`
}
const hm = (t: number): string => `${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}`
const KIND = { A: '추가', M: '수정', D: '삭제', T: '변경' } as const
const OUT = { ok: Check, error: X, stopped: Square } as const

const CHIPS: { id: CcDailyEngine | undefined; label: string }[] = [
  { id: undefined, label: '전체' },
  { id: 'claude', label: ENGINE_NAME.claude },
  { id: 'codex', label: ENGINE_NAME.codex },
  { id: 'antigravity', label: ENGINE_NAME.antigravity },
  { id: 'team', label: 'AI 회의' }
]

/** Mermaid text for the two small charts; '' when there is not enough data (fewer than 2 runs). */
export function chartsMarkdown(s: CcDailySummary): string {
  if (s.totals.runs < 2) return ''
  const out: string[] = []
  const hours = s.byHour.map((h, i) => (h.runs > 0 ? i : -1)).filter((i) => i >= 0)
  if (hours.length) {
    const from = hours[0]
    const to = Math.max(hours[hours.length - 1], from + 1)
    const xs: string[] = []
    const ys: number[] = []
    for (let h = from; h <= Math.min(to, 23); h++) {
      xs.push(`"${h}시"`)
      ys.push(s.byHour[h].runs)
    }
    const max = Math.max(...ys, 1)
    out.push(
      '```mermaid',
      'xychart-beta',
      '    title "시간대별 실행 수"',
      `    x-axis [${xs.join(', ')}]`,
      `    y-axis "실행" 0 --> ${max + 1}`,
      `    bar [${ys.join(', ')}]`,
      '```',
      ''
    )
  }
  const models = s.byModel.filter((m) => m.tokens > 0)
  if (models.length >= 2) {
    out.push('```mermaid', 'pie showData title 모델별 토큰 비율')
    for (const m of models.slice(0, 8))
      out.push(`    "${m.label.replace(/\s*\(.*\)\s*$/, '').replace(/["\\]/g, '') || '알 수 없음'}" : ${m.tokens}`)
    out.push('```', '')
  }
  return out.join('\n')
}

interface Props {
  onClose: () => void
  /** day to open first (default today) */
  initialDate?: string
  initialEngine?: CcDailyEngine
}

export function Daily({ onClose, initialDate, initialEngine }: Props): React.JSX.Element {
  useOverlay(true)
  const today = localDay(new Date())
  const [date, setDate] = useState(initialDate ?? today)
  const [engine, setEngine] = useState<CcDailyEngine | undefined>(initialEngine)
  const [data, setData] = useState<CcDailySummary | null>(null)
  const [days, setDays] = useState<CcDailyDay[]>([])
  const hideCost = useHideCost('claude') // the "추정 비용" tile is Claude's; dollars only when API billing is certain
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let live = true
    setError('')
    window.hub
      .invoke('cc:dailySummary', { date, engine })
      .then((r) => live && setData(r))
      .catch((e) => live && setError(String((e as Error)?.message ?? e).replace(/^.*Error: /, '')))
    return () => {
      live = false
    }
  }, [date, engine])

  useEffect(() => {
    let live = true
    window.hub
      .invoke('cc:dailyDays', { engine })
      .then((r) => live && setDays(r))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine])

  const flash = useCallback((t: string) => {
    setNote(t)
    window.setTimeout(() => setNote(''), 3000)
  }, [])

  const copy = async (): Promise<void> => {
    if (!data) return
    try {
      await navigator.clipboard.writeText(data.markdown)
      flash('복사했어요.')
    } catch {
      flash('복사하지 못했어요.')
    }
  }
  const save = async (): Promise<void> => {
    try {
      const r = await window.hub.invoke('cc:dailySave', { date, engine })
      if (r.ok) flash(`저장했어요: ${r.path}`)
      else if (!r.cancelled) flash(r.error ?? '저장하지 못했어요.')
    } catch (e) {
      flash(String((e as Error)?.message ?? e))
    }
  }

  const charts = useMemo(() => (data ? chartsMarkdown(data) : ''), [data])
  const t = data?.totals
  const empty = !!t && !t.runs && !t.questions && !t.scheduled
  const title = date === today ? '오늘 한 일' : '한 일'

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog cc-daily" role="dialog" aria-label="오늘 한 일">
        <div className="cx-head">
          <h2>
            <Ic icon={CalendarDays} size="md" className="lead" />
            {title} · {dayLabel(date)}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-daily-nav">
          <button className="cx-btn" title="전날" aria-label="전날" onClick={() => setDate(shiftDay(date, -1))}>
            <Ic icon={ChevronLeft} />
          </button>
          <button className="cx-btn" title="다음 날" aria-label="다음 날" disabled={date >= today} onClick={() => setDate(shiftDay(date, 1))}>
            <Ic icon={ChevronRight} />
          </button>
          <button className="cx-btn" disabled={date === today} onClick={() => setDate(today)}>
            오늘
          </button>
          <select
            className="cx-input cc-daily-days"
            aria-label="기록이 있는 날"
            value=""
            onChange={(e) => e.target.value && setDate(e.target.value)}
          >
            <option value="">기록 있는 날…</option>
            {days.map((d) => (
              <option key={d.date} value={d.date}>
                {dayLabel(d.date)} · 실행 {d.runs}
              </option>
            ))}
          </select>
          <span style={{ flex: 1 }} />
          {CHIPS.map((c) => (
            <button
              key={c.label}
              className={`cc-daily-chip${engine === c.id ? ' on' : ''}`}
              aria-pressed={engine === c.id}
              onClick={() => setEngine(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="cc-dialog-body cc-daily-body">
          {error && <p className="cx-hint">{error}</p>}
          {!data && !error && <p className="cx-hint">불러오는 중…</p>}
          {empty && <p className="cc-daily-empty">이 날은 기록이 없어요.</p>}
          {data && t && !empty && (
            <>
              <div className="cc-daily-tiles">
                <Tile k="질문" v={`${fmtNum(t.questions)}개`} sub={t.scheduled ? `예약 ${t.scheduled}` : undefined} />
                <Tile
                  k="작업 시간"
                  v={fmtDur(t.ms)}
                  sub={`실행 ${t.runs}번 · 완료 ${t.ok}${t.error ? ` · 오류 ${t.error}` : ''}${t.stopped ? ` · 중지 ${t.stopped}` : ''}`}
                />
                <Tile k="바뀐 파일" v={`${fmtNum(t.files)}개`} sub={t.reverted ? `되돌림 ${t.reverted}번` : undefined} />
                <Tile
                  k="토큰"
                  v={fmtTok(t.tokensIn + t.tokensOut)}
                  title={`입력 ${fmtNum(t.tokensIn)} · 출력 ${fmtNum(t.tokensOut)}`}
                  sub={`입력 ${fmtTok(t.tokensIn)} · 출력 ${fmtTok(t.tokensOut)}`}
                />
                {!hideCost && t.costUsd > 0 && (
                  <Tile k="추정 비용" v={`$${t.costUsd.toFixed(2)}`} sub="Claude · 참고용" title="CLI가 알려 준 추정값이에요. 실제 청구액과 다를 수 있어요." />
                )}
                {t.approvalsAsked > 0 && (
                  <Tile k="승인 요청" v={`${t.approvalsAsked}번`} sub={`허용 ${t.approvalsAllowed} · 거절 ${t.approvalsDenied}`} />
                )}
              </div>
              {data.truncated && <p className="cx-hint">기록이 많아 앞쪽 5,000개만 계산했어요.</p>}

              {charts && (
                <div className="cc-daily-charts">
                  <MarkdownText text={charts} streaming={false} />
                </div>
              )}

              <h3 className="cc-daily-h">방별 정리</h3>
              <div className="cc-daily-rooms">
                {data.rooms.map((r) => (
                  <button
                    key={r.roomId}
                    className="cc-daily-room"
                    title={`${r.cwd}\n클릭하면 이 방으로 가요`}
                    onClick={() => {
                      goToRoom(r.roomId, r.engine)
                      onClose()
                    }}
                  >
                    <div className="cc-daily-room-top">
                      <b>{r.name}</b>
                      <span className="cc-daily-tag">{r.team ? 'AI 회의' : ENGINE_NAME[r.engine]}</span>
                      <span className="cc-daily-folder" title={r.cwd}>
                        <Ic icon={Folder} size="xs" className="lead" />
                        {r.folder}
                      </span>
                    </div>
                    <div className="cc-daily-room-stats">
                      질문 {r.questions} · 실행 {r.runs}
                      {r.error ? ` (오류 ${r.error})` : ''} · {fmtDur(r.ms)} · 토큰 {fmtTok(r.tokensIn + r.tokensOut)}
                      {r.models.length ? ` · ${r.models.join(', ')}` : ''}
                    </div>
                    {r.startedWith && (
                      <div className="cc-daily-line">
                        <i>시작한 일</i> {r.startedWith}
                      </div>
                    )}
                    {r.lastStatus && (
                      <div className="cc-daily-line">
                        <i>마지막 상태</i> {r.lastStatus}
                      </div>
                    )}
                    {r.filesTotal > 0 && (
                      <div className="cc-daily-files">
                        {r.files.map((f) => (
                          <code key={f.path} title={`${KIND[f.status] ?? '변경'} · ${f.path}`}>
                            {KIND[f.status] ?? '변경'} {f.path.split('/').pop()}
                          </code>
                        ))}
                        {r.filesTotal > r.files.length && <span>외 {r.filesTotal - r.files.length}개</span>}
                      </div>
                    )}
                    {r.errors.map((e) => (
                      <div key={e} className="cc-daily-err">
                        <Ic icon={TriangleAlert} size="xs" className="lead" />
                        {e}
                      </div>
                    ))}
                  </button>
                ))}
              </div>

              {data.timeline.length > 0 && (
                <>
                  <h3 className="cc-daily-h">시간순</h3>
                  <ul className="cc-daily-tl">
                    {data.timeline.map((r, i) => (
                      <li key={`${r.at}-${i}`}>
                        <span className="cc-daily-time">{hm(r.at)}</span>
                        <span className="cc-daily-tl-room" title={r.roomName}>
                          {r.roomName}
                        </span>
                        <span className="cc-daily-tl-label" title={r.label}>
                          {r.label || '-'}
                        </span>
                        <span className="cc-daily-dur">{fmtDur(r.ms)}</span>
                        <span className={`cc-daily-out ${r.outcome}`} title={r.outcome === 'ok' ? '완료' : r.outcome === 'stopped' ? '중지' : '오류'}>
                          <Ic icon={OUT[r.outcome]} size="xs" />
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
        <div className="cc-dialog-foot cc-daily-foot">
          <button className="cx-btn" disabled={!data || empty} onClick={() => void copy()}>
            복사
          </button>
          <button className="cx-btn" disabled={!data || empty} onClick={() => void save()}>
            파일로 저장
          </button>
          <span className="cc-daily-note">{note || '작업 폴더 경로와 질문 첫 줄이 포함돼요'}</span>
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}

function Tile({ k, v, sub, title }: { k: string; v: string; sub?: string; title?: string }): React.JSX.Element {
  return (
    <div className="cc-daily-tile" title={title}>
      <span>{k}</span>
      <b>{v}</b>
      {sub && <small>{sub}</small>}
    </div>
  )
}

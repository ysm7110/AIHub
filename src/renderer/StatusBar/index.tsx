// [usage] Status bar: one compact cell per visible service. Click opens the UsagePanel.
import { useCallback, useEffect, useState } from 'react'
import type { LimitSource, UsageLimits, UsageStatus } from '../../shared/ipc'
import { useAppEvent } from '../layout/appBus'
import { UsagePanel } from '../UsagePanel'
import { cellText, cellWindows, fmtRemain, fmtTime, limitClass, limitTooltip, limitTop } from './format'
import './StatusBar.css'

export function useUsageStatuses(): UsageStatus[] {
  const [list, setList] = useState<UsageStatus[]>([])
  const [visibleIds, setVisibleIds] = useState<string[] | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.hub.invoke('shell:getState').then((s) => alive && setVisibleIds(s.services.map((x) => x.id)))
    }
    load()
    const off = window.hub.on('shell:servicesChanged', load)
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.hub.invoke('usage:getStatus').then((s) => alive && setList(s))
    const off = window.hub.on('usage:update', setList)
    // refresh periodically so relative times ("N분 뒤") and day rollover stay current
    const t = window.setInterval(() => {
      void window.hub.invoke('usage:getStatus').then((s) => alive && setList(s))
    }, 60_000)
    return () => {
      alive = false
      off()
      window.clearInterval(t)
    }
  }, [])

  return visibleIds ? list.filter((s) => visibleIds.includes(s.serviceId)) : list
}

export function useLimits(): UsageLimits {
  const [limits, setLimits] = useState<UsageLimits>({})
  useEffect(() => {
    let alive = true
    void window.hub.invoke('usage:limits').then((l) => alive && setLimits(l))
    const off = window.hub.on('usage:limitsUpdate', setLimits)
    return () => {
      alive = false
      off()
    }
  }, [])
  return limits
}

const hasLimits = (s?: LimitSource): s is LimitSource => !!s && s.windows.length > 0

function LimitCell({
  name,
  src,
  alertPct,
  onClick
}: {
  name: string
  src: LimitSource
  alertPct: number
  onClick: () => void
}): React.JSX.Element {
  const wins = cellWindows(src)
  return (
    <button className={`usage-cell lim-cell ${limitClass(limitTop(src), alertPct)}`} title={limitTooltip(name, src)} onClick={onClick}>
      <span className="name">{name}</span>
      {wins.map((w) => {
        const cls = limitClass(w.usedPct, alertPct)
        // Only windows that need attention show when they reset ("55분 후")
        const eta = cls && w.resetsAt ? fmtRemain(w.resetsAt) : ''
        return (
          <span key={w.key} className={`lim ${cls}`}>
            <span className="lim-label">{w.label}</span>
            <span className="mini" aria-hidden>
              <i style={{ width: `${Math.min(100, w.usedPct)}%` }} />
            </span>
            <span className="pct">{Math.round(w.usedPct)}%</span>
            {eta && <span className="eta">{eta} 후</span>}
          </span>
        )
      })}
      {src.stale && <span className="stale" title="마지막 확인 이후 읽기에 실패했어요">⟳</span>}
    </button>
  )
}

/** All counted web services in one dim cell on the right: "오늘 ChatGPT 3 · Gemini 0". */
function WebCountCell({ list, onClick }: { list: UsageStatus[]; onClick: () => void }): React.JSX.Element | null {
  if (!list.length) return null
  const anyLimit = list.some((s) => s.status === 'limit')
  const title = list.map((s) => `${s.name}: ${cellText(s)}`).concat('앱에서 집계한 추정치 · 클릭: 사용량 상세').join('\n')
  return (
    <button className={`usage-cell web-cell${anyLimit ? ' limit' : ''}`} title={title} onClick={onClick}>
      <span className="today">오늘</span>
      {list.map((s, i) => (
        <span key={s.serviceId} className={`web${s.status === 'limit' ? ' hit' : ''}`}>
          {i > 0 && <span className="sep">·</span>}
          {s.injectError && <span className="warn-ico">⚠</span>}
          {s.name} <b>{s.todayMessages ?? 0}</b>
          {s.status === 'limit' && ' 한도'}
        </span>
      ))}
    </button>
  )
}

function tooltip(s: UsageStatus): string {
  const lines: string[] = []
  if (s.mode === 'official-page') {
    if (s.status === 'unknown') {
      lines.push(`확인 불가${s.hint ? ` - ${s.hint}` : ''}`)
      lines.push(`마지막 성공: ${fmtTime(s.lastOkAt)}`)
    } else {
      lines.push(`공식 수치 (마지막 확인 ${fmtTime(s.lastOkAt)})`)
      if (s.resetText) lines.push(s.resetText)
    }
  } else {
    lines.push('앱에서 집계한 추정치 (≈)')
  }
  if (s.injectError) lines.push(`⚠ ${s.injectError}`)
  lines.push('클릭: 사용량 상세')
  return lines.join('\n')
}

export function StatusBar(): React.JSX.Element {
  const statuses = useUsageStatuses()
  const limits = useLimits()
  const [open, setOpen] = useState(false)
  const alertPct = statuses[0]?.alertPct ?? 80

  const openPanel = useCallback(() => setOpen(true), [])
  useAppEvent('panel:open', (p) => {
    if (p.panel === 'usage') setOpen(true)
  })

  // Re-render every minute so "55분 후" countdowns stay current
  const [, setTick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 60_000)
    return () => window.clearInterval(t)
  }, [])

  const official = statuses.filter((s) => s.mode === 'official-page')
  const counted = statuses.filter((s) => s.mode !== 'official-page')

  return (
    <div className="usage-bar">
      {statuses.length === 0 && <span className="usage-empty">사용량 정보 없음</span>}
      {official.map((s) => {
        // Claude Code login limits replace the claude.ai page reading while they are fresh
        if (s.serviceId === 'claude' && hasLimits(limits.claude) && (!limits.claude.stale || s.status === 'unknown')) {
          return <LimitCell key={s.serviceId} name={s.name} src={limits.claude} alertPct={alertPct} onClick={openPanel} />
        }
        const top = Math.max(s.sessionPct ?? 0, s.weeklyPct ?? 0)
        const cls = s.status === 'limit' || top >= 100 ? 'limit' : top >= s.alertPct ? 'warn' : s.status === 'unknown' ? 'err' : ''
        return (
          <button key={s.serviceId} className={`usage-cell ${cls}`} title={tooltip(s)} onClick={openPanel}>
            {s.injectError && <span className="warn-ico">⚠</span>}
            <span className="name">{s.name}</span>
            <span className="val">{cellText(s)}</span>
          </button>
        )
      })}
      {hasLimits(limits.codex) && <LimitCell name="Codex" src={limits.codex} alertPct={alertPct} onClick={openPanel} />}
      <span className="usage-spacer" />
      <WebCountCell list={counted} onClick={openPanel} />
      {open && <UsagePanel statuses={statuses} limits={limits} onClose={() => setOpen(false)} />}
    </div>
  )
}

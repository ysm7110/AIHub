// [activity] Floating mini status window content (loaded with #mini). Lists AIs that are working,
// finished, or waiting for approval. Row click = jump to it in the main window.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react'
import type { ActivityTarget } from '../../shared/ipc'
import { applyTheme } from '../Settings/theme'
import { STATE_LABEL, useActivity } from './useActivity'
import './mini.css'

const ICON = {
  working: <LoaderCircle className="spin" size={16} strokeWidth={1.75} aria-hidden />,
  done: <CircleCheck size={16} strokeWidth={1.75} aria-hidden />,
  approval: <CircleAlert size={16} strokeWidth={1.75} aria-hidden />,
  idle: null
} as const

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}:${String(s % 60).padStart(2, '0')}`
}

function sub(t: ActivityTarget, now: number): string {
  if (t.state === 'working' && t.stalled) return `오래 멈춘 듯해요 · 시작 후 ${elapsed(now - t.since)} · 눌러서 확인`
  if (t.state === 'working') return `${STATE_LABEL.working} · ${elapsed(now - t.since)}`
  if (t.state === 'approval' && t.approval?.kind === 'question') return '질문에 답해 주세요 · 눌러서 방으로 가기'
  if (t.state === 'approval' && t.approval?.kind === 'plan') return '계획을 확인해 주세요 · 눌러서 방으로 가기'
  if (t.state === 'approval' && t.approval?.kind === 'external') return '외부 도구 승인을 기다려요 · 눌러서 방으로 가기'
  if (t.state === 'approval' && t.approval) return `${t.approval.toolName}: ${t.approval.summary}`
  if (t.state === 'done' && t.failed) return '오류로 멈춤 · 눌러서 확인'
  return `${STATE_LABEL[t.state]} · 눌러서 보기`
}

export function MiniStatus(): React.JSX.Element {
  const { targets } = useActivity()
  const [now, setNow] = useState(() => Date.now())
  const ref = useRef<HTMLDivElement>(null)
  const anyWorking = targets.some((t) => t.state === 'working')

  useEffect(() => {
    document.documentElement.classList.add('mini-root')
    void window.hub.invoke('custom:getSettings').then((s) => applyTheme(s.theme))
  }, [])

  useEffect(() => {
    if (!anyWorking) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyWorking])

  // Main sizes the window to the card
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => void window.hub.invoke('activity:miniResize', { height: el.offsetHeight + 2 }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const approve = (t: ActivityTarget, decision: 'allow' | 'deny') => (e: React.MouseEvent) => {
    e.stopPropagation()
    if (t.roomId && t.approval) void window.hub.invoke('activity:approve', { roomId: t.roomId, requestId: t.approval.requestId, decision })
  }

  return (
    <div className="mini" ref={ref}>
      <div className="mini-head">
        <span className="mini-title">AI Hub</span>
        <button className="mini-x" title="숨기기 (새 소식이 오면 다시 나타나요)" aria-label="숨기기" onClick={() => void window.hub.invoke('activity:miniDismiss')}>
          <X size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {targets.map((t) => (
        <div
          key={t.key}
          className={`mini-row st-${t.stalled ? 'approval' : t.state === 'done' && t.failed ? 'failed' : t.state}`}
          role="button"
          tabIndex={0}
          title="눌러서 바로 가기"
          onClick={() => void window.hub.invoke('activity:jump', { key: t.key })}
        >
          <span className="mini-ic">{t.stalled || (t.state === 'done' && t.failed) ? ICON.approval : ICON[t.state]}</span>
          <div className="mini-main">
            <div className="mini-label">
              {t.label}
              {t.roomId && <span className="mini-tag">{t.key.startsWith('team:') ? 'AI 회의' : t.key.startsWith('codex:') ? 'Codex' : t.key.startsWith('antigravity:') ? 'Antigravity' : 'Claude Code'}</span>}
            </div>
            <div className="mini-sub">{sub(t, now)}</div>
          </div>
          {t.state === 'approval' && t.roomId && t.approval && (t.approval.kind ?? 'tool') === 'tool' && (
            <div className="mini-act">
              <button className="ok" onClick={approve(t, 'allow')}>
                허용
              </button>
              <button className="no" onClick={approve(t, 'deny')}>
                거절
              </button>
            </div>
          )}
        </div>
      ))}
      {targets.length === 0 && <div className="mini-empty">지금은 쉬는 중이에요</div>}
    </div>
  )
}

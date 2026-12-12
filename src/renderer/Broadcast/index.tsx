// [webview] 한 번에 보내기 bar. Owner: webview-integrator
// Normal-flow layout between split view and status bar. Toggle: appBus 'broadcast:toggle',
// prefill + open: 'broadcast:insert'. Sends one user action to the selected services.
import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleCheck, CircleX, X } from 'lucide-react'
import { isCliKind, isExternalMode, type BroadcastResult, type ServiceInfo } from '../../shared/ipc'
import { useAppEvent } from '../layout/appBus'
import './broadcast.css'

const REASONS: Record<string, string> = {
  'input-not-found': '입력창 못 찾음 → 선택자 확인 필요',
  'insert-failed': '입력 실패 → 선택자 확인 필요',
  'send-not-confirmed': '전송 확인 안 됨 → 전송 버튼 선택자 확인 필요',
  'view-not-loaded': '화면이 아직 로드되지 않음',
  'unknown-service': '알 수 없는 서비스'
}

export function BroadcastBar(): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [services, setServices] = useState<ServiceInfo[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState(false)
  const [results, setResults] = useState<BroadcastResult[] | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const known = useRef<Set<string>>(new Set())

  useEffect(() => {
    const load = (): void => {
      void window.hub.invoke('shell:getState').then((st) => {
        // Broadcast targets websites only (not the in-app Claude Code / Codex tabs)
        const s = { services: st.services.filter((x) => !isCliKind(x.kind) && !isExternalMode(x) && x.broadcast !== false) }
        setServices(s.services)
        // Newly seen services start checked; removed ones drop out
        setSelected((prev) => {
          const next = new Set<string>()
          for (const sv of s.services) {
            if (!known.current.has(sv.id) || prev.has(sv.id)) next.add(sv.id)
          }
          known.current = new Set(s.services.map((x) => x.id))
          return next
        })
      })
    }
    load()
    return window.hub.on('shell:servicesChanged', load)
  }, [])

  useAppEvent('broadcast:toggle', ({ open: o }) => setOpen((v) => (o === undefined ? !v : o)))
  useAppEvent('broadcast:insert', ({ text: t }) => {
    setText(t)
    setResults(null)
    setOpen(true)
  })

  useEffect(() => {
    if (open) area.current?.focus()
  }, [open])

  const send = useCallback(async () => {
    const targets = services.filter((s) => selected.has(s.id)).map((s) => s.id)
    if (!text.trim() || !targets.length || sending) return
    setSending(true)
    setResults(null)
    try {
      const res = await window.hub.invoke('views:broadcast', { text, targets })
      setResults(res)
      if (res.length && res.every((r) => r.ok)) setText('')
    } catch (e) {
      setResults(targets.map((id) => ({ id, ok: false, reason: (e as Error).message })))
    } finally {
      setSending(false)
    }
  }, [services, selected, text, sending])

  if (!open) return null

  const nameOf = (id: string): string => services.find((s) => s.id === id)?.name ?? id
  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="bc-bar">
      <div className="bc-row">
        <textarea
          ref={area}
          className="bc-input"
          rows={3}
          value={text}
          placeholder="모든 선택한 AI에 같은 질문을 보냅니다 (Ctrl+Enter 전송)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.ctrlKey) {
              e.preventDefault()
              void send()
            } else if (e.key === 'Escape') {
              setOpen(false)
            }
          }}
        />
        <div className="bc-side">
          <div className="bc-targets">
            {services.length === 0 && (
              <span className="bc-empty">보낼 수 있는 탭이 없어요. 기본 웹 탭에는 앱이 글을 넣지 않아요.</span>
            )}
            {services.map((s) => (
              <label key={s.id} className="bc-target">
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                {s.name}
              </label>
            ))}
          </div>
          <div className="bc-actions">
            <button className="bc-send" disabled={sending || !text.trim() || selected.size === 0} onClick={() => void send()}>
              {sending ? '보내는 중…' : '보내기'}
            </button>
            <button className="bc-close" title="닫기 (Esc)" aria-label="닫기" onClick={() => setOpen(false)}>
              <X size={14} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        </div>
      </div>
      {results && (
        <div className="bc-results">
          {results.map((r) => (
            <span key={r.id} className={r.ok ? 'bc-chip bc-ok' : 'bc-chip bc-fail'}>
              {r.ok ? <CircleCheck size={14} strokeWidth={1.75} aria-hidden /> : <CircleX size={14} strokeWidth={1.75} aria-hidden />}
              {nameOf(r.id)}
              {!r.ok && r.reason ? `(${REASONS[r.reason] ?? r.reason})` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

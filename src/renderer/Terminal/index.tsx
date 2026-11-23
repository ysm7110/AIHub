// [terminal] Terminal pane: session tabs ([+] new, ▾ shell, × close, double-click rename) + xterm screen.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, Plus, RotateCw, TriangleAlert, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import { useOverlay } from '../layout/overlay'
import {
  attach,
  closeSession,
  detach,
  fitActive,
  MAX_SESSIONS,
  focusActive,
  getSnapshot,
  openSession,
  renameSession,
  restartSession,
  selectSession,
  subscribe
} from './store'

export function TerminalPane(): React.JSX.Element {
  const snap = useSyncExternalStore(subscribe, getSnapshot)
  const token = useRef({}).current
  const hostRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  useOverlay(menu) // the ▾ list may reach over a neighbouring pane's web view

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    attach(token, el)
    const ro = new ResizeObserver(() => fitActive())
    ro.observe(el)
    return () => {
      ro.disconnect()
      detach(token)
    }
  }, [token])

  const mine = snap.owner === token
  const full = snap.tabs.length >= MAX_SESSIONS
  const commit = (): void => {
    if (editing) renameSession(editing, draft)
    setEditing(null)
    focusActive()
  }

  return (
    <div className="term-pane" onMouseDown={() => mine && !menu && setTimeout(focusActive, 0)}>
      <div className="term-tabs">
        {snap.tabs.map((t) => (
          <div
            key={t.key}
            className={`term-tab${t.key === snap.activeKey ? ' active' : ''}${t.exited ? ' exited' : ''}`}
            onMouseDown={() => selectSession(t.key)}
            onDoubleClick={() => {
              setDraft(t.title)
              setEditing(t.key)
            }}
            title={[t.title, t.cwd, t.note].filter(Boolean).join('\n')}
          >
            {editing === t.key ? (
              <input
                className="term-rename"
                autoFocus
                value={draft}
                maxLength={40}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') commit()
                  else if (e.key === 'Escape') {
                    setEditing(null)
                    focusActive()
                  }
                }}
                onFocus={(e) => e.currentTarget.select()}
              />
            ) : (
              <span className="term-title">
                {t.note && <TriangleAlert className="term-warn" size={12} strokeWidth={1.75} aria-hidden />}
                {t.title}
              </span>
            )}
            <button
              className="term-x"
              aria-label={`${t.title} 닫기`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => closeSession(t.key)}
            >
              <X size={14} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        ))}
        <div className="term-add">
          <button
            className="term-btn"
            title="지금 터미널 다시 시작 (같은 셸·같은 폴더, 실행 중인 명령은 끝나요)"
            aria-label="터미널 다시 시작"
            disabled={!snap.activeKey}
            onClick={() => {
              void restartSession(snap.activeKey)
            }}
          >
            <RotateCw size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button className="term-btn" title={full ? `터미널은 최대 ${MAX_SESSIONS}개까지예요` : '새 터미널'} aria-label="새 터미널" disabled={full} onClick={() => openSession()}>
            <Plus size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button
            className="term-btn term-caret"
            title="셸 고르기"
            disabled={full}
            aria-label="셸 고르기"
            onClick={() => setMenu((v) => !v)}
          >
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
          </button>
          {menu && (
            <>
              <div className="term-menu-back" onMouseDown={() => setMenu(false)} />
              <div className="term-menu">
                {snap.shells.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => {
                      setMenu(false)
                      openSession({ shell: s.id })
                    }}
                  >
                    {s.label}
                  </button>
                ))}
                {snap.shells.length === 0 && <span className="term-menu-empty">셸을 찾는 중…</span>}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="term-body">
        <div className="term-host" ref={hostRef} />
        {!mine && snap.owner !== null && (
          <div className="term-taken">
            <span>터미널이 다른 칸에서 열려 있어요.</span>
            <button className="btn" onClick={() => hostRef.current && attach(token, hostRef.current)}>
              이 칸으로 가져오기
            </button>
          </div>
        )}
        {snap.tabs.length === 0 && mine && (
          <div className="term-empty">
            <button className="btn" onClick={() => openSession()}>
              새 터미널 열기
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

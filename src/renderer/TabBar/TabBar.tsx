// [shell] Service tabs + split controls + layout presets.
import { useEffect, useRef, useState } from 'react'
import { isExternalMode, type LayoutState, type SplitDirection } from '../../shared/ipc'
import { actClass, STATE_LABEL, useActivity } from '../Activity/useActivity'
import { emitApp } from '../layout/appBus'
import { useOverlay } from '../layout/overlay'
import { useUsageStatuses } from '../StatusBar'
import type { ShellModel } from '../layout/useShellState'

interface Props {
  shell: ShellModel
  /** Extra buttons from the customization area, drawn at the right end */
  toolbar?: React.ReactNode
}

const COUNTS: LayoutState['count'][] = [1, 2, 3, 4]
const DIRS: { dir: SplitDirection; label: string; title: string }[] = [
  { dir: 'row', label: '⇆', title: '가로로 나란히' },
  { dir: 'column', label: '⇅', title: '세로로 쌓기' },
  { dir: 'grid', label: '▦', title: '격자 (4분할)' }
]

export function TabBar({ shell, toolbar }: Props): React.JSX.Element {
  const { services, layout } = shell
  const shown = layout.panes.slice(0, layout.count)
  const activeId = layout.panes[layout.count === 1 ? 0 : layout.focused]
  const activity = useActivity()
  const injectErrors: Record<string, string> = {}
  for (const u of useUsageStatuses()) if (u.injectError) injectErrors[u.serviceId] = u.injectError

  return (
    <header className="tabbar">
      <nav className="tabs">
        {services.map((s) => (
          <button
            key={s.id}
            className={`tab${shown.includes(s.id) ? ' visible' : ''}${s.id === activeId ? ' active' : ''}`}
            onClick={() =>
              isExternalMode(s)
                ? void window.hub.invoke('views:openExternal', { serviceId: s.id })
                : shell.selectTab(s.id)
            }
            title={`${isExternalMode(s) ? '기본 브라우저에서 열기' : layout.count > 1 ? '선택된 칸(보라색 테두리)에 표시' : s.url}${activity.services[s.id] ? `\n${STATE_LABEL[activity.services[s.id]]}` : ''}`}
          >
            <span className={`dot${actClass(activity.services[s.id])}`} />
            {s.name}
            {injectErrors[s.id] && (
              <span
                className="tab-warn"
                role="button"
                tabIndex={0}
                title={`${injectErrors[s.id]}\n클릭: 사용량 상세`}
                onClick={(e) => {
                  e.stopPropagation()
                  emitApp('panel:open', { panel: 'usage' })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    emitApp('panel:open', { panel: 'usage' })
                  }
                }}
              >
                ⚠
              </span>
            )}
            {isExternalMode(s) && <span className="ext-mark"> ↗</span>}
          </button>
        ))}
      </nav>

      <div className="split-controls">
        <div className="seg" role="group" aria-label="분할 개수">
          {COUNTS.map((n) => (
            <button
              key={n}
              className={layout.count === n ? 'on' : ''}
              title={n === 1 ? '분할 없음' : `${n}분할`}
              onClick={() => shell.setMode(n, layout.direction)}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="분할 방향">
          {DIRS.map((d) => (
            <button
              key={d.dir}
              className={layout.count > 1 && layout.direction === d.dir ? 'on' : ''}
              title={d.title}
              disabled={layout.count === 1 || (d.dir === 'grid' && layout.count !== 4)}
              onClick={() => shell.setMode(layout.count, d.dir)}
            >
              {d.label}
            </button>
          ))}
        </div>
        <PresetMenu shell={shell} />
      </div>
      {toolbar}
    </header>
  )
}

function PresetMenu({ shell }: { shell: ShellModel }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useOverlay(open)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const save = async (): Promise<void> => {
    if (!name.trim()) return
    await shell.savePreset(name.trim())
    setName('')
  }

  const names = Object.keys(shell.presets)

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="btn" onClick={() => setOpen((o) => !o)} title="레이아웃 프리셋">
        프리셋 ▾
      </button>
      {open && (
        <div className="popover">
          <div className="row">
            <input
              autoFocus
              value={name}
              placeholder="현재 배치 이름"
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void save()}
            />
            <button className="btn" onClick={() => void save()}>
              저장
            </button>
          </div>
          {names.length === 0 ? (
            <div className="empty">저장된 프리셋이 없습니다.</div>
          ) : (
            <ul>
              {names.map((n) => (
                <li key={n}>
                  <button
                    className="apply"
                    onClick={() => {
                      shell.applyPreset(n)
                      setOpen(false)
                    }}
                  >
                    {n}
                  </button>
                  <button className="del" title="삭제" onClick={() => void shell.deletePreset(n)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

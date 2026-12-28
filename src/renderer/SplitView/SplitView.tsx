// [shell] Draws pane frames + draggable dividers, and reports each pane's web-view rectangle
// to the main process (views:setLayout). The websites themselves are native WebContentsViews
// placed on top of the pane bodies by the webview area.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ccEngineOfKind, isCliKind, isExternalMode, isTeamKind, isTerminalKind, type ViewLayoutItem } from '../../shared/ipc'
import type { ShellModel } from '../layout/useShellState'
import { ClaudeCodePane } from '../ClaudeCode'
import { TerminalPane } from '../Terminal'
import { TeamPane } from '../ClaudeCode/Team'
import { useZoomFactor } from '../layout/zoom'
import { computeLayout, dragRatios, paneHeaderHeight, type Divider } from '../layout/layoutMath'

interface Props {
  shell: ShellModel
  overlayOpen: boolean
}

interface DragState {
  divider: Divider
  startX: number
  startY: number
  startRatios: number[]
}

export function SplitView({ shell, overlayOpen }: Props): React.JSX.Element {
  const { layout, services } = shell
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [drag, setDrag] = useState<DragState | null>(null)
  const zoom = useZoomFactor()

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize({ width: Math.floor(width), height: Math.floor(height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { panes, dividers } = computeLayout(size.width, size.height, layout)
  // In-app tabs (Claude Code, Codex) are React content, not native web views
  const kindOf = (id: string): string | undefined => services.find((s) => s.id === id)?.kind
  const isInApp = (id: string): boolean => isCliKind(kindOf(id))
  const isTerminal = (id: string): boolean => isTerminalKind(kindOf(id))
  // AI 회의 (kind 'team') is in-app too, but not an engine: checked before the engine chat panes
  const isTeam = (id: string): boolean => isTeamKind(kindOf(id))
  const isExternal = (id: string): boolean => isExternalMode(services.find((s) => s.id === id))

  // Tell main where each web view goes (window coordinates of each pane body).
  useEffect(() => {
    const el = containerRef.current
    if (!el || size.width === 0) return
    const origin = el.getBoundingClientRect()
    const items: ViewLayoutItem[] = []
    panes.forEach((p, i) => {
      const serviceId = layout.panes[i]
      if (!serviceId || isInApp(serviceId) || isExternal(serviceId)) return
      const header = paneHeaderHeight(layout.count, serviceId)
      // +1 / -2: stay inside the 1px pane border
      // CSS px -> window px: the app UI may be zoomed (앱 배율), native views are placed in window px
      items.push({
        serviceId,
        bounds: {
          x: Math.round((origin.left + p.x + 1) * zoom),
          y: Math.round((origin.top + p.y + header + 1) * zoom),
          width: Math.max(0, Math.round((p.width - 2) * zoom)),
          height: Math.max(0, Math.round((p.height - header - 2) * zoom))
        }
      })
    })
    void window.hub.invoke('views:setLayout', { visible: !drag && !overlayOpen, items })
    // panes is derived from size + layout
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, layout, drag, overlayOpen, services, zoom])

  const onPointerDown = (e: React.PointerEvent, divider: Divider): void => {
    e.preventDefault()
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    setDrag({ divider, startX: e.clientX, startY: e.clientY, startRatios: layout.ratios })
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    if (!drag) return
    const delta = drag.divider.axis === 'x' ? e.clientX - drag.startX : e.clientY - drag.startY
    shell.setRatios(dragRatios(drag.startRatios, layout, drag.divider, delta, size.width, size.height), false)
  }

  const onPointerUp = (): void => {
    if (!drag) return
    setDrag(null)
    shell.setRatios(layout.ratios, true) // save once at the end of the drag
  }

  const nameOf = (id: string): string => services.find((s) => s.id === id)?.name ?? ''

  return (
    <main className="split" ref={containerRef}>
      {panes.map((p, i) => {
        const id = layout.panes[i] ?? ''
        return (
          <section
            key={i}
            className={`pane${layout.count > 1 && layout.focused === i ? ' focused' : ''}`}
            style={{ left: p.x, top: p.y, width: p.width, height: p.height }}
            onMouseDown={() => layout.focused !== i && shell.focusPane(i)}
            // the typing cursor may land in a pane without a click (a new pane's input box takes it, Tab key):
            // the purple border follows it, so "선택된 칸" is always the one being typed in
            onFocusCapture={() => layout.count > 1 && layout.focused !== i && shell.focusPane(i)}
          >
            {paneHeaderHeight(layout.count, id) > 0 && (
              <div className="pane-header">
                {layout.count > 1 && <span className="num">{i + 1}</span>}
                <select
                  value={id}
                  onChange={(e) => shell.setPaneService(i, e.target.value)}
                  aria-label={`${i + 1}번 칸 서비스`}
                >
                  {!id && <option value="">서비스 선택</option>}
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className={`pane-body${isTerminal(id) ? ' term-host-pane' : isInApp(id) ? ' cc-host' : ''}`}>
              {isTerminal(id) ? (
                <TerminalPane key={id} />
              ) : isTeam(id) ? (
                <TeamPane key={id} paneIndex={i} serviceId={id} />
              ) : isInApp(id) ? (
                // key: switching a pane between Claude Code and Codex must not carry the room over
                <ClaudeCodePane
                  key={id}
                  paneIndex={i}
                  serviceId={id}
                  engine={ccEngineOfKind(kindOf(id))}
                />
              ) : isExternal(id) ? (
                <div className="ext-card">
                  <strong>{nameOf(id)}</strong>
                  <span>기본 브라우저에서 열리는 서비스예요.</span>
                  <button className="btn" onClick={() => void window.hub.invoke('views:openExternal', { serviceId: id })}>
                    브라우저에서 열기
                  </button>
                  <span className="ext-hint">앱 안에서 쓰려면 설정 &gt; 서비스에서 바꿀 수 있어요</span>
                </div>
              ) : id ? (
                <>
                  <strong>{nameOf(id)}</strong>
                  <span>불러오는 중…</span>
                </>
              ) : (
                <span>위 목록에서 서비스를 고르세요</span>
              )}
            </div>
          </section>
        )
      })}

      {dividers.map((d) => (
        <div
          key={`${d.axis}${d.index}`}
          className={`divider ${d.axis}${drag?.divider.index === d.index && drag.divider.axis === d.axis ? ' dragging' : ''}`}
          style={{ left: d.rect.x, top: d.rect.y, width: d.rect.width, height: d.rect.height }}
          onPointerDown={(e) => onPointerDown(e, d)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
      ))}
    </main>
  )
}

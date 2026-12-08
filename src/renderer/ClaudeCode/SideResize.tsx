// [cc] Room sidebar width: drag its right edge (min..max in narrow.config.json, remembered per engine tab),
// double-click = default, ←/→ on the focused edge = 10px. While dragging only the sidebar's --cc-rooms-w is changed
// (no React re-render of the chat); the width is saved on release. Web views of other panes are hidden meanwhile
// (useOverlay) so they cannot swallow the mouse.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useOverlay } from '../layout/overlay'
import cfg from './narrow.config.json'

const S = cfg.sidebar
export const clampSide = (w: number): number => Math.round(Math.max(S.minWidth, Math.min(S.maxWidth, w)))

export function useSideWidth(key: string): [number, (w: number) => void] {
  const read = (): number => {
    try {
      const v = Number(localStorage.getItem(key))
      return v > 0 ? clampSide(v) : S.defaultWidth
    } catch {
      return S.defaultWidth
    }
  }
  const [w, setW] = useState(read)
  // another engine tab in the same pane component: its own width
  useEffect(() => setW(read()), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback(
    (v: number) => {
      const c = clampSide(v)
      setW(c)
      try {
        localStorage.setItem(key, String(c))
      } catch {
        /* ignore */
      }
    },
    [key]
  )
  return [w, set]
}

export function SideResize({ width, onWidth }: { width: number; onWidth: (w: number) => void }): React.JSX.Element {
  const [drag, setDrag] = useState<{ x: number; w: number; side: HTMLElement } | null>(null)
  const last = useRef<number | null>(null)
  useOverlay(!!drag)

  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent): void => {
      const v = clampSide(drag.w + e.clientX - drag.x)
      last.current = v
      drag.side.style.setProperty('--cc-rooms-w', `${v}px`)
    }
    const up = (): void => {
      if (last.current !== null) onWidth(last.current)
      last.current = null
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('blur', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('blur', up)
    }
  }, [drag, onWidth])

  return (
    <div
      className={`cc-side-resize${drag ? ' on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="방 목록 폭"
      aria-valuemin={S.minWidth}
      aria-valuemax={S.maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      title="끌어서 방 목록 폭 바꾸기 (두 번 누르면 기본 폭)"
      onPointerDown={(e) => {
        const side = e.currentTarget.parentElement
        if (e.button !== 0 || !side) return
        e.preventDefault()
        setDrag({ x: e.clientX, w: side.getBoundingClientRect().width, side })
      }}
      onDoubleClick={() => onWidth(S.defaultWidth)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          onWidth(width + (e.key === 'ArrowLeft' ? -10 : 10))
        }
      }}
    />
  )
}

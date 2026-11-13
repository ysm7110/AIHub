// [quick] Region select overlay (#capture): frozen screenshot of one display, drag a rectangle.
// Esc / right click = cancel, Enter / double click = whole screen.
import { useEffect, useRef, useState } from 'react'
import './quick.css'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const norm = (a: { x: number; y: number }, b: { x: number; y: number }): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y)
})

export function CaptureOverlay(): React.JSX.Element {
  const [shot, setShot] = useState<{ image: string; width: number } | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const done = useRef(false)

  useEffect(() => {
    document.documentElement.classList.add('capture-root')
    void window.hub.invoke('quick:captureInit').then((r) => {
      if (r) setShot({ image: r.image, width: r.width })
      else void window.hub.invoke('quick:captureDone', {})
    })
  }, [])

  const finish = (arg: { rect?: { x: number; y: number; width: number; height: number }; whole?: boolean }): void => {
    if (done.current) return
    done.current = true
    void window.hub.invoke('quick:captureDone', arg)
  }
  const cancel = (): void => finish({})
  const whole = (): void => finish({ whole: true })

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancel()
      else if (e.key === 'Enter') whole()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const scale = shot ? shot.width / window.innerWidth : 1

  return (
    <div
      className="cap"
      onMouseDown={(e) => {
        if (e.button !== 0) return
        start.current = { x: e.clientX, y: e.clientY }
        setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 })
      }}
      onMouseMove={(e) => {
        if (start.current) setRect(norm(start.current, { x: e.clientX, y: e.clientY }))
      }}
      onMouseUp={(e) => {
        if (e.button !== 0 || !start.current) return
        const r = norm(start.current, { x: e.clientX, y: e.clientY })
        start.current = null
        if (r.w >= 6 && r.h >= 6) finish({ rect: { x: r.x, y: r.y, width: r.w, height: r.h } })
        else setRect(null)
      }}
      onDoubleClick={whole}
      onContextMenu={(e) => {
        e.preventDefault()
        cancel()
      }}
    >
      {shot && <img className="cap-img" src={shot.image} alt="" draggable={false} />}
      {!rect && <div className="cap-dim" />}
      {rect && (
        <div className="cap-sel" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <span className={`cap-size${rect.y < 28 ? ' inside' : ''}`}>
            {Math.round(rect.w * scale)} × {Math.round(rect.h * scale)}
          </span>
        </div>
      )}
      {!rect && <div className="cap-help">끌어서 영역을 고르세요 · Enter / 더블클릭: 전체 화면 · Esc / 오른쪽 클릭: 취소</div>}
    </div>
  )
}

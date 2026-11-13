// [custom] Shared modal over the pane area. Hides web views while mounted (useOverlay).
import { useEffect } from 'react'
import { X } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import './settings.css'

interface Props {
  title: string
  onClose: () => void
  children: React.ReactNode
  wide?: boolean
  /** extra header controls */
  actions?: React.ReactNode
}

export function Modal({ title, onClose, children, wide, actions }: Props): React.JSX.Element {
  useOverlay(true)
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`cx-modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="cx-head">
          <h2>{title}</h2>
          <div className="cx-head-actions">{actions}</div>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <X size={16} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        <div className="cx-body">{children}</div>
      </div>
    </div>
  )
}

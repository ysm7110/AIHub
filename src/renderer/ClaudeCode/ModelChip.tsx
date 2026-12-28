// [cc] Header chip "모델 · 추론 강도": click to change both at once (saved to the room, used from the next message).
// The popover is plain DOM inside the chat pane (like the slash popup), so no useOverlay is needed.
import { useEffect, useRef, useState } from 'react'
import type { CcRoom } from '../../shared/ipc'
import { EFFORT_SHORT } from './labels'
import { ChevronDown } from 'lucide-react'
import { Ic } from './icons'
import { modelChip, modelTip, useModelCatalogs } from './models'
import { modelInput, ModelFields, modelProblem, type ModelValue } from './ModelFields'

const valueOf = (r: CcRoom): ModelValue => ({ model: r.model, modelSlug: r.modelSlug, effort: r.effort })

export function ModelChip({ room }: { room: CcRoom }): React.JSX.Element {
  useModelCatalogs([room.engine]) // exact model names; re-render when the list arrives
  const [open, setOpen] = useState(false)
  const [v, setV] = useState<ModelValue>(() => valueOf(room))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) {
      setV(valueOf(room))
      setError('')
    }
    // reopen = start from the saved values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, room.id])

  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  const save = async (): Promise<void> => {
    if (modelProblem(room.engine, v)) return
    setBusy(true)
    setError('')
    try {
      await window.hub.invoke('cc:setRoomModel', { roomId: room.id, ...modelInput(room.engine, v) })
      setOpen(false)
    } catch (e) {
      setError(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  // the "· 추론 …" part is dropped first when the header is narrow (.cc-chip-long, HeadOverflow.tsx)
  const label = (
    <>
      {modelChip(room)}
      {room.effort !== 'default' && <span className="cc-chip-long"> · 추론 {EFFORT_SHORT[room.effort]}</span>}
    </>
  )
  return (
    <div className="cc-modelchip" ref={box}>
      <button
        className={`cc-chip cc-chip-btn${open ? ' on' : ''}`}
        title={`모델: ${modelTip(room)}${
          room.lastModel ? '\n(마지막 실행에서 실제로 쓴 모델 기준)' : ''
        }\n눌러서 모델·추론 강도 바꾸기 (다음 메시지부터 적용)`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="cc-chip-text">{label}</span>
        <Ic icon={ChevronDown} size="xs" />
      </button>
      {open && (
        <div className="cc-modelpop" role="dialog" aria-label="모델과 추론 강도">
          <ModelFields engine={room.engine} value={v} onChange={setV} compact idSuffix="-chip" />
          {error && <p className="cx-warn">{error}</p>}
          <div className="cc-modelpop-foot">
            <small>다음 메시지부터 적용돼요.</small>
            <button className="cx-btn" onClick={() => setOpen(false)}>
              취소
            </button>
            <button
              className="cx-btn primary"
              disabled={busy || !!modelProblem(room.engine, v)}
              onClick={() => void save()}
            >
              저장
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

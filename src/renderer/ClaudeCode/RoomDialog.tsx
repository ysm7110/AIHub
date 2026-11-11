// [cc] Create / edit a room: name, work folder, model (Claude) or reasoning effort (Codex), permission level.
import { useEffect, useState } from 'react'
import {
  CC_MODELS,
  CC_PERMISSIONS,
  CODEX_EFFORTS,
  CODEX_PERMISSIONS,
  type CcEffort,
  type CcEngine,
  type CcModel,
  type CcPermission,
  type CcRoom
} from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { EFFORT_LABEL, ENGINE_NAME, MODEL_LABEL, permHelp, permOption } from './labels'
import '../Settings/settings.css'

interface Props {
  /** engine for a new room (an existing room keeps its own) */
  engine?: CcEngine
  room?: CcRoom
  onClose: () => void
  onSaved: (room: CcRoom) => void
  onDeleted?: (id: string) => void
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? ''

export function RoomDialog({ engine: newEngine = 'claude', room, onClose, onSaved, onDeleted }: Props): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const engine: CcEngine = room?.engine ?? newEngine
  const codex = engine === 'codex'
  const perms = codex ? CODEX_PERMISSIONS : CC_PERMISSIONS
  const [name, setName] = useState(room?.name ?? '')
  const [cwd, setCwd] = useState(room?.cwd ?? '')
  const [model, setModel] = useState<CcModel>(room?.model ?? 'default')
  const [effort, setEffort] = useState<CcEffort>(room?.effort ?? 'default')
  const [permission, setPermission] = useState<CcPermission>(room?.permission ?? (codex ? 'read' : 'ask'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const pick = async (): Promise<void> => {
    const p = await window.hub.invoke('cc:pickFolder', { defaultPath: cwd || undefined })
    if (!p) return
    setCwd(p)
    if (!name.trim()) setName(baseName(p))
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const input = codex
        ? { name: name.trim(), cwd, model: 'default' as const, permission, engine, effort }
        : { name: name.trim(), cwd, model, permission, engine }
      const saved = room
        ? await window.hub.invoke('cc:updateRoom', { id: room.id, ...input })
        : await window.hub.invoke('cc:createRoom', input)
      onSaved(saved)
    } catch (e) {
      // ipc errors arrive as "Error invoking remote method 'cc:x': Error: <message>"
      setError(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!room) return
    if (!window.confirm(`'${room.name}' 방과 대화 기록을 삭제할까요?\n(작업 폴더의 파일은 지워지지 않아요)`)) return
    await window.hub.invoke('cc:deleteRoom', { id: room.id })
    onDeleted?.(room.id)
  }

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog" role="dialog" aria-label={room ? '방 설정' : '새 방 만들기'}>
        <div className="cx-head">
          <h2>
            {room ? '방 설정' : '새 방 만들기'} · {ENGINE_NAME[engine]}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="cc-dialog-body">
          <label className="cc-field">
            <span>방 이름</span>
            <input
              className="cx-input"
              value={name}
              maxLength={60}
              placeholder="예: 내 블로그 프로젝트"
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <div className="cc-field">
            <span>작업 폴더 ({codex ? 'Codex' : 'Claude'} 가 이 폴더 안에서 일해요)</span>
            <div className="cc-folder-row">
              <input className="cx-input" value={cwd} readOnly placeholder="폴더를 골라 주세요" title={cwd} />
              <button className="cx-btn" onClick={() => void pick()}>
                폴더 고르기…
              </button>
            </div>
            {room && cwd !== room.cwd && <p className="cx-hint">폴더를 바꾸면 이 방의 대화는 새로 시작돼요.</p>}
          </div>

          {codex ? (
            <>
              <label className="cc-field">
                <span>모델</span>
                <select className="cx-select" value="default" disabled>
                  <option value="default">기본 (Codex 설정)</option>
                </select>
              </label>
              <label className="cc-field">
                <span>추론 강도 (높을수록 꼼꼼하지만 느리고 사용량이 늘어요)</span>
                <select className="cx-select" value={effort} onChange={(e) => setEffort(e.target.value as CcEffort)}>
                  {CODEX_EFFORTS.map((f) => (
                    <option key={f} value={f}>
                      {EFFORT_LABEL[f]}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <label className="cc-field">
              <span>모델</span>
              <select className="cx-select" value={model} onChange={(e) => setModel(e.target.value as CcModel)}>
                {CC_MODELS.map((m) => (
                  <option key={m} value={m}>
                    {MODEL_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="cc-field">
            <span>권한 단계</span>
            {perms.map((p) => (
              <label key={p} className={`cc-perm-opt${permission === p ? ' on' : ''}`}>
                <input type="radio" name="cc-perm" checked={permission === p} onChange={() => setPermission(p)} />
                <span>
                  <b>{permOption(engine, p)}</b>
                  <small>{permHelp(engine, p)}</small>
                  {codex && p === 'edit' && (
                    <small className="cc-perm-note">
                      Windows에서는 Codex 안전장치가 준비되지 않으면 읽기 전용으로 동작할 수 있어요.
                    </small>
                  )}
                </span>
              </label>
            ))}
          </div>

          {error && <p className="cx-warn">{error}</p>}
        </div>
        <div className="cc-dialog-foot">
          {room && (
            <button className="cx-btn danger" onClick={() => void remove()}>
              방 삭제
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            취소
          </button>
          <button className="cx-btn primary" disabled={busy || !name.trim() || !cwd} onClick={() => void save()}>
            {room ? '저장' : '만들기'}
          </button>
        </div>
      </div>
    </div>
  )
}

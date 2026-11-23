// [cc/unity] Unity 작업 후 자동 확인 on screen: the compile error card in the chat ([AI 에게 고쳐 달라고 하기] /
// [무시]) and the on / off switch in the room dialog. Main decides everything (src/main/claudeCode/unityCheck.ts);
// this side only ever sends ids.
import { useEffect, useState } from 'react'
import type { CcMessage, CcRoom, CcUnityCheckSettings } from '../../shared/ipc'
import { ChevronDown, ChevronRight, Send, TriangleAlert, X } from 'lucide-react'
import { Ic } from './icons'
import './extras.css'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

export function UnityCheckCard({ m }: { m: CcMessage }): React.JSX.Element | null {
  const c = m.unityCheck
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  if (!c) return null
  const apply = async (): Promise<void> => {
    setBusy(true)
    setNote('')
    try {
      const r = await window.hub.invoke('cc:unityCheckApply', { roomId: m.roomId, messageId: m.id })
      if (!r.ok) setNote(r.error ?? '보내지 못했어요.')
      else if (r.how === 'queued') setNote('지금 작업이 끝나면 이어서 보낼게요.')
    } catch (e) {
      setNote(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const dismiss = (): void => {
    void window.hub.invoke('cc:unityCheckDismiss', { roomId: m.roomId, messageId: m.id }).catch((e) => setNote(errText(e)))
  }
  const shown = open ? c.errors : c.errors.slice(0, 5)
  return (
    <div className={`cx-ucheck${c.state ? ` ${c.state}` : ''}`} data-mid={m.id} role="group" aria-label="Unity 컴파일 오류">
      <div className="cx-ucheck-head">
        <Ic icon={TriangleAlert} className="lead" />
        <b>Unity 컴파일 오류 {c.count}개</b>
        <small>AI 작업이 끝난 뒤 Unity 에디터에서 확인했어요</small>
      </div>
      {shown.length ? (
        <ul className="cx-ucheck-list">
          {shown.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <div className="cx-ucheck-empty">오류 목록은 받지 못했어요. Unity 의 Console 창에서 확인해 주세요.</div>
      )}
      {c.errors.length > 5 && (
        <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
          <Ic icon={open ? ChevronDown : ChevronRight} size="xs" />
          {open ? '접기' : `${c.errors.length - 5}개 더 보기`}
        </button>
      )}
      {c.errors.length > 0 && c.count > c.errors.length && (
        <div className="cx-ucheck-empty">그 밖에 {c.count - c.errors.length}개는 Unity 의 Console 창에서 볼 수 있어요.</div>
      )}
      {c.state === 'applied' ? (
        <div className="cx-ucheck-state">AI 에게 고쳐 달라고 보냈어요.</div>
      ) : c.state === 'dismissed' ? (
        <div className="cx-ucheck-state">무시했어요.</div>
      ) : (
        <div className="cx-ucheck-actions">
          <button
            className="cx-btn primary"
            disabled={busy}
            title="이 오류 목록을 담은 메시지를 이 방에 보내서 고치게 해요 (작업 중이면 끝난 뒤에 보내요). 문구는 unity.user.json 의 fixPrompt 로 바꿀 수 있어요"
            onClick={() => void apply()}
          >
            <Ic icon={Send} size="xs" />
            AI 에게 고쳐 달라고 하기
          </button>
          <button className="cx-btn" disabled={busy} onClick={dismiss}>
            <Ic icon={X} size="xs" />
            무시
          </button>
        </div>
      )}
      {note && <div className="cx-ucheck-note">{note}</div>}
    </div>
  )
}

/** Room dialog (Unity project rooms only): the 자동 확인 switch (shared by every Unity room; saved at once). */
export function UnityCheckOption({ room }: { room: CcRoom }): React.JSX.Element | null {
  const [isUnity, setIsUnity] = useState(false)
  const [s, setS] = useState<CcUnityCheckSettings | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    if (room.engine !== 'claude' && room.engine !== 'codex') return
    void window.hub
      .invoke('cc:unityDetect', { roomId: room.id })
      .then((d) => {
        if (!alive || !d.isUnity) return
        setIsUnity(true)
        return window.hub.invoke('cc:unityCheckSettings', { roomId: room.id }).then((v) => alive && setS(v))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [room.id, room.engine, room.cwd])
  if (!isUnity) return null
  const save = (req: { autoCheck?: boolean; roomOn?: boolean }): void => {
    setError('')
    window.hub.invoke('cc:unityCheckSettings', { ...req, roomId: room.id }).then(setS, (e) => setError(errText(e)))
  }
  return (
    <div className="cc-field">
      <span>Unity</span>
      <label className={`cc-perm-opt${s?.autoCheck ? ' on' : ''}`}>
        <input type="checkbox" checked={!!s?.autoCheck} disabled={!s} onChange={(e) => save({ autoCheck: e.target.checked })} />
        <span>
          <b>작업 후 Unity 컴파일 자동 확인 (모든 Unity 방)</b>
          <small>
            AI 가 스크립트(.cs 등)를 바꾸고 작업이 잘 끝나면, 앱이 Unity 에디터에 다시 컴파일하게 해서 오류가 있는지 확인해요 (최대{' '}
            {s?.maxWaitSec ?? 90}초 기다려요). 오류가 있으면 대화에 카드로 알려 줘요. Unity CLI 가 설치돼 있고 에디터가 켜져 있을 때만
            확인해요. AI 사용량은 쓰지 않아요.
          </small>
        </span>
      </label>
      {s?.autoCheck && (
        <label className={`cc-perm-opt${!s.roomOff ? ' on' : ''}`}>
          <input type="checkbox" checked={!s.roomOff} onChange={(e) => save({ roomOn: e.target.checked })} />
          <span>
            <b>이 방에서도 확인</b>
            <small>끄면 이 방만 확인하지 않아요. 다른 Unity 방은 그대로예요.</small>
          </span>
        </label>
      )}
      {s?.optionsFile && <small className="cx-hint">기다리는 시간 등은 {s.optionsFile} 에서 고칠 수 있어요.</small>}
      {error && <p className="cx-warn">{error}</p>}
    </div>
  )
}

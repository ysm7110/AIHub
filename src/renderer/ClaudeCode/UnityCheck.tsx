// [cc/unity] Unity 작업 후 자동 확인 on screen: the compile error card in the chat ([AI 에게 고쳐 달라고 하기] /
// [무시]) and the room's own on / off switch in the room dialog. Main decides everything (src/main/claudeCode/unityCheck.ts);
// this side only ever sends ids.
import { useEffect, useRef, useState } from 'react'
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

export interface UnityRoomCheck {
  /** null until read, and for rooms whose folder is not a Unity project */
  s: CcUnityCheckSettings | null
  error: string
  saveRoomOn: (on: boolean) => void
}

/** Room dialog (Unity project rooms only): the app-wide 자동 확인 switch (read only here; it is changed in the app
 *  settings, CommonSettings.tsx) and whether this room is left out. reread changes when the app settings were closed. */
export function useUnityRoomCheck(room: CcRoom | undefined, reread: number): UnityRoomCheck {
  const [s, setS] = useState<CcUnityCheckSettings | null>(null)
  const [error, setError] = useState('')
  const id = room && !room.teamId && (room.engine === 'claude' || room.engine === 'codex') ? room.id : undefined
  // every question to main gets a number; only the answer to the newest one is used (a late answer for another
  // room / folder, or an older read arriving after a save, is dropped)
  const seq = useRef(0)
  const cwd = room?.cwd
  // another room or folder: what was read for the old one does not apply
  const key = `${id ?? ''}|${cwd ?? ''}`
  const shownKey = useRef(key)
  useEffect(() => {
    const n = ++seq.current
    if (shownKey.current !== key) {
      shownKey.current = key
      setS(null)
      setError('')
    }
    if (!id) {
      setS(null)
      return
    }
    void window.hub
      .invoke('cc:unityDetect', { roomId: id })
      .then((d) => {
        if (n !== seq.current) return
        if (!d.isUnity) return setS(null)
        return window.hub.invoke('cc:unityCheckSettings', { roomId: id }).then((v) => {
          if (n === seq.current) setS(v)
        })
      })
      .catch(() => undefined)
  }, [id, key, reread])
  const saveRoomOn = (on: boolean): void => {
    if (!id) return
    const n = ++seq.current
    setError('')
    window.hub.invoke('cc:unityCheckSettings', { roomOn: on, roomId: id }).then(
      (v) => {
        if (n === seq.current) setS(v)
      },
      (e) => {
        if (n === seq.current) setError(errText(e))
      }
    )
  }
  return { s, error, saveRoomOn }
}

/** Room dialog: "이 방에서도 확인" (saved at once). Nothing while the app-wide switch is off. */
export function UnityRoomCheckOption({ check }: { check: UnityRoomCheck }): React.JSX.Element | null {
  const { s, error, saveRoomOn } = check
  if (!s?.autoCheck) return null
  return (
    <div className="cc-field">
      <span>Unity</span>
      <label className={`cc-perm-opt${!s.roomOff ? ' on' : ''}`}>
        <input type="checkbox" checked={!s.roomOff} onChange={(e) => saveRoomOn(e.target.checked)} />
        <span>
          <b>이 방에서도 작업 후 Unity 컴파일 확인</b>
          <small>끄면 이 방만 확인하지 않아요. 다른 Unity 방은 그대로예요.</small>
        </span>
      </label>
      {error && <p className="cx-warn">{error}</p>}
    </div>
  )
}

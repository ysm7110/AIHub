// [cc/ext] Where the external programs are seen: the first tab of [도구] (one line per program, [관리] opens its window) and the one
// chip in the room header (Unity, Blender or both). Only states here: everything is switched in Unity.tsx / Blender.tsx.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CcRoom, ExtListRow, ExtServerId } from '../../shared/ipc'
import { Boxes } from 'lucide-react'
import { BlenderDialog, useBlenderChip } from './Blender'
import { extWhy } from './extParts'
import { bothLights, type ExtWord } from './extShown'
import { Ic } from './icons'
import { UnityDialog, useUnityChip } from './Unity'
import extText from '../../../config/external-tools-text.default.json'
import './ext-tools.css'

const L = extText.list
const C = extText.chip
const DOT: Record<ExtListRow['mark'], string> = { on: 'connected', off: 'disabled', problem: 'needs-login' }

/** busy = the window may not be closed now (a login or change of a directly registered connection, with its [멈추기]) */
export function ExtToolList({ room, busy, onLeave }: { room: CcRoom | null; busy: boolean; onLeave: () => void }): React.JSX.Element {
  const id = room?.id
  const [got, setGot] = useState<{ id: string; rows: ExtListRow[] } | null>(null)
  const [error, setError] = useState('')
  const [manage, setManage] = useState<ExtServerId | null>(null)
  const seq = useRef(0)
  const read = useCallback(async (): Promise<void> => {
    if (!id) return
    const n = ++seq.current
    try {
      const rows = await window.hub.invoke('cc:extList', { roomId: id })
      if (n !== seq.current) return
      setGot({ id, rows })
      setError('')
    } catch (e) {
      if (n === seq.current) setError(extWhy(e))
    }
  }, [id])
  // several changes often come at once
  useEffect(() => {
    void read()
    let timer = 0
    const soon = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void read(), 150)
    }
    const offs = [window.hub.on('cc:extChanged', (ev) => ev.roomId === id && soon()), window.hub.on('cc:blenderChanged', soon)]
    return () => {
      seq.current++
      window.clearTimeout(timer)
      for (const off of offs) off()
    }
  }, [read, id, room?.cwd, room?.permission])
  const close = (): void => {
    setManage(null)
    void read()
  }

  if (!room) return <p className="cx-hint">{L.noRoom}</p>
  const rows = got?.id === id ? got?.rows : null
  return (
    <div className="cc-ext-list">
      {!rows && !error && <p className="cx-hint">{L.loading}</p>}
      {error && (
        <div className="cc-unity-row" role="alert">
          <p className="cx-warn">{error}</p>
          <button className="cx-btn" onClick={() => void read()}>
            {L.again}
          </button>
        </div>
      )}
      {rows?.map((r) => (
        <div key={r.serverId} className="cc-mcp-row">
          <span className={`cc-mcp-dot ${DOT[r.mark]}`} aria-hidden />
          <b>{r.name}</b>
          <span className={`cc-ext-text ${r.mark}`} title={r.text}>
            {r.text}
          </span>
          {/* no such folder: there is nothing to manage */}
          {r.view.cannot?.reason !== 'no-project' && (
            <button className="cx-btn" aria-label={`${r.name} ${L.manage}`} onClick={() => setManage(r.serverId)}>
              {L.manage}
            </button>
          )}
        </div>
      ))}
      {manage === 'unity' && <UnityDialog room={room} onClose={close} onLeave={onLeave} leaveBusy={busy} />}
      {manage === 'blender' && <BlenderDialog room={room} onClose={close} />}
    </div>
  )
}

/** Header chip: Unity in a Unity project, Blender only in a room that uses it. One chip for both, which opens the list. */
export function ExtChip({ room, onOpen }: { room: CcRoom; onOpen: (what: ExtServerId | 'list') => void }): React.JSX.Element | null {
  const unity = useUnityChip(room)
  const blender = useBlenderChip(room)
  if (!unity && !blender) return null
  const both = !!unity && !!blender
  const light = both ? bothLights(unity.light, blender.light) : (unity ?? blender)?.light
  // 좁은 머리줄: 평소의 '매번 승인'만 줄인다. 낮은 권한과 묻지 않고 바뀌는 '일부 자동'은 늘 보인다
  const said = (name: string, word: ExtWord): React.ReactNode =>
    both ? `${name}${word && word !== 'ask' ? ` ${C[word]}` : ''}` : <>{name}{word && <span className={word === 'ask' ? 'cc-chip-long' : undefined}> · {C[word]}</span>}</>
  const label = [unity && `Unity${unity.word && ` ${C[unity.word]}`}`, blender && `Blender${blender.word && ` ${C[blender.word]}`}`].filter(Boolean).join(', ')
  return (
    <button
      className={`cc-chip cc-chip-btn cc-chip-unity${light ? ` ${light}` : ''}`}
      title={[unity?.title, blender?.title, both && C.both].filter(Boolean).join('\n\n')}
      aria-label={label}
      onClick={() => onOpen(both ? 'list' : unity ? 'unity' : 'blender')}
    >
      <Ic icon={Boxes} size="xs" />
      {unity && said('Unity', unity.word)}
      {both && ' · '}
      {blender && said('Blender', blender.word)}
    </button>
  )
}

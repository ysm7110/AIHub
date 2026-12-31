// [phone] 방 목록. Rooms waiting for an answer come first.
import { useState } from 'react'
import type { PhoneRoom } from '../../shared/phoneApi'
import { barOf, call, codeOf, messageOf } from './api'
import { fill, sortRooms } from './core'
import text from './text.json'
import { usePoll } from './usePoll'

const t = text.rooms

export function StateLabel({ state }: { state: PhoneRoom['state'] }): React.JSX.Element {
  return <span className={`state ${state}`}>{text.state[state]}</span>
}

function ago(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000)
  if (min < 1) return text.ago.now
  if (min < 60) return fill(text.ago.min, min)
  if (min < 24 * 60) return fill(text.ago.hour, Math.floor(min / 60))
  return fill(text.ago.day, Math.floor(min / 1440))
}

interface Props {
  reread: React.RefObject<() => void>
  onSignedOut: () => void
  onLogout: () => void
  onOpen: (r: PhoneRoom) => void
}

export function Rooms({ reread, onSignedOut, onLogout, onOpen }: Props): React.JSX.Element {
  const [rooms, setRooms] = useState<PhoneRoom[] | null>(null)
  const [problem, setProblem] = useState('')
  const again = usePoll(
    (signal) => call<PhoneRoom[]>('GET /api/rooms', { signal }),
    (d) => {
      setRooms(sortRooms(d))
      setProblem('')
    },
    (e) => {
      if (codeOf(e) === 'login') onSignedOut()
      else setProblem(rooms ? barOf(e) : messageOf(e))
    }
  )
  reread.current = again

  return (
    <main className="screen">
      <header className="head">
        <h1>{t.title}</h1>
        <button className="btn quiet" onClick={onLogout}>
          {t.logout}
        </button>
      </header>
      {rooms && problem && (
        <p className="bar bad" role="alert">
          {problem}
        </p>
      )}
      {!rooms ? (
        <div className="fill center">
          <p className={problem ? '' : 'dim'} role="status">
            {problem || text.loading}
          </p>
          {problem && (
            <button className="btn" onClick={again}>
              {text.retry}
            </button>
          )}
        </div>
      ) : rooms.length === 0 ? (
        <div className="fill center">
          <p className="dim">{t.empty}</p>
        </div>
      ) : (
        <ul className="fill rooms">
          {rooms.map((r) => (
            <li key={r.id}>
              <button className={`room${r.state === 'waiting' ? ' waiting' : ''}`} onClick={() => onOpen(r)}>
                <span className="room-top">
                  <b>{r.name}</b>
                  <StateLabel state={r.state} />
                </span>
                <span className="room-sub">
                  <span className="engine">{text.engine[r.engine]}</span>
                  <span className="cut">{r.folder}</span>
                  <span>{ago(r.updatedAt)}</span>
                </span>
                {(r.unasked || !r.open) && (
                  <span className="marks">
                    {r.unasked && <span className="mark warn">{t.unasked}</span>}
                    {!r.open && <span className="mark">{t.closed}</span>}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}

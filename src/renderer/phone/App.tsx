// [phone] Which screen is on: loading / 들어가기 / 방 목록 / 방 하나. One at a time. Rooms and Room keep what they read in
// their own state, so leaving them (login over, silence, logging out) also throws it away.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PhoneRoom, PhoneState } from '../../shared/phoneApi'
import { call, getState, loginOver, messageOf, onState, silentMs } from './api'
import { Login } from './Login'
import { clearAll, setOnSettled } from './memory'
import { Room } from './Room'
import { Rooms } from './Rooms'
import text from './text.json'
import { usePoll } from './usePoll'

type Screen =
  | { at: 'loading' }
  | { at: 'failed'; message: string }
  | { at: 'login'; ended: boolean; hasDevices: boolean }
  | { at: 'in' }
  /** the PC was silent for SILENT_MS: nothing of the rooms is shown until it answers */
  | { at: 'covered' }
  | { at: 'leaving'; failed: boolean }

const SILENT_MS = 5 * 60_000
const CHECK_MS = 1000
const LOGOUT_TRIES = 3

export function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>({ at: 'loading' })
  const [room, setRoom] = useState<PhoneRoom | null>(null)
  /** the open screen puts "read now" in here */
  const reread = useRef(() => {})

  const load = useCallback(async () => {
    setScreen({ at: 'loading' })
    try {
      const s = await getState()
      setScreen(s.loggedIn ? { at: 'in' } : { at: 'login', ended: false, hasDevices: s.hasDevices })
    } catch (e) {
      setScreen({ at: 'failed', message: messageOf(e) })
    }
  }, [])

  const signedOut = useCallback(() => {
    setScreen((x) => (x.at === 'in' || x.at === 'covered' ? { at: 'login', ended: true, hasDevices: true } : x))
    // watch() below brings the rooms back when only the token was old. [끊기] on the PC may have removed this phone.
    getState()
      .then((s) => setScreen((x) => (x.at === 'login' && x.ended ? { ...x, hasDevices: s.hasDevices } : x)))
      .catch(() => {})
  }, [])

  useEffect(() => {
    // Every state counts, whoever asked for it: logged out = the rooms go at once, in again = back to them.
    const watch = (s: PhoneState): void =>
      setScreen((x) => {
        if (s.loggedIn) return x.at === 'login' && x.ended ? { at: 'in' } : x
        return x.at === 'in' || x.at === 'covered' ? { at: 'login', ended: true, hasDevices: s.hasDevices } : x
      })
    onState(watch)
    void load()
    setOnSettled((out) => {
      if (out) return signedOut()
      reread.current()
    })
    // the phone's own "back" goes from a room to the list. Nothing about the room is put into the browser's history.
    if (history.state) history.replaceState(null, '')
    const back = (): void => setRoom(null)
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [load, signedOut])

  // A phone that slept runs no timer: looked at again the moment the page is back, before it is drawn.
  useEffect(() => {
    if (screen.at !== 'in') return
    const check = (): void => {
      if (loginOver()) signedOut()
      else if (silentMs() > SILENT_MS) setScreen({ at: 'covered' })
    }
    const timer = setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [screen.at, signedOut])

  /** Logged out only when the PC says so. A 'login' refusal may just mean an old token (confirmed again in another tab). */
  const logout = async (): Promise<void> => {
    setScreen({ at: 'leaving', failed: false })
    for (let i = 0; i < LOGOUT_TRIES; i++) {
      try {
        await call('POST /api/logout')
      } catch {
        try {
          if ((await getState()).loggedIn) continue
        } catch {
          break
        }
      }
      clearAll()
      setRoom(null)
      return setScreen({ at: 'login', ended: false, hasDevices: true })
    }
    setScreen({ at: 'leaving', failed: true })
  }

  if (screen.at === 'login')
    return <Login key={String(screen.hasDevices)} ended={screen.ended} hasDevices={screen.hasDevices} onIn={() => setScreen({ at: 'in' })} />
  if (screen.at === 'in')
    return room ? (
      <Room key={room.id} first={room} reread={reread} onSignedOut={signedOut} />
    ) : (
      <Rooms
        reread={reread}
        onSignedOut={signedOut}
        onLogout={() => void logout()}
        onOpen={(r) => {
          history.pushState({ room: true }, '')
          setRoom(r)
        }}
      />
    )
  if (screen.at === 'covered')
    return (
      <Covered
        onState={(s) => setScreen(s.loggedIn ? { at: 'in' } : { at: 'login', ended: true, hasDevices: s.hasDevices })}
      />
    )
  if (screen.at === 'leaving')
    return (
      <main className="screen center">
        <p role={screen.failed ? 'alert' : 'status'}>{screen.failed ? text.logout.failed : text.logout.going}</p>
        {screen.failed && (
          <>
            <button className="btn primary" onClick={() => void logout()}>
              {text.logout.again}
            </button>
            <button className="btn quiet" onClick={() => void load()}>
              {text.logout.back}
            </button>
          </>
        )}
      </main>
    )
  if (screen.at === 'failed')
    return (
      <Waiting
        first={screen.message}
        onState={(s) => setScreen(s.loggedIn ? { at: 'in' } : { at: 'login', ended: false, hasDevices: s.hasDevices })}
      />
    )
  return (
    <main className="screen center">
      <p className="dim" role="status">
        {text.loading}
      </p>
    </main>
  )
}

/** The page could not start yet: asks again by itself. */
function Waiting({ first, onState }: { first: string; onState: (s: PhoneState) => void }): React.JSX.Element {
  const [problem, setProblem] = useState(first)
  const again = usePoll(getState, onState, (e) => setProblem(messageOf(e)))
  return (
    <main className="screen center">
      <p role="alert">{problem}</p>
      <button className="btn primary" onClick={again}>
        {text.retry}
      </button>
    </main>
  )
}

function Covered({ onState }: { onState: (s: PhoneState) => void }): React.JSX.Element {
  const [problem, setProblem] = useState('')
  usePoll(getState, onState, (e) => setProblem(messageOf(e)))
  return (
    <main className="screen center">
      <p role="status">{text.covered}</p>
      {problem && (
        <p className="bad" role="alert">
          {problem}
        </p>
      )}
    </main>
  )
}

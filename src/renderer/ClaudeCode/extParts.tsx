// [cc/ext] What the windows of the external programs share (Unity.tsx, Blender.tsx): the room's state (cc:extState / cc:extChanged),
// saving one setting at a time, "이 방에서", the AIs' permissions, "최근 기록" and the two buttons that take everything away at once.
// The rules are in main; which state is shown: ./extShown.ts; words: config/external-tools-text.default.json.
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import { EXT_AIS } from '../../shared/ipc'
import type { CcRoom, ExtAi, ExtCallView, ExtLevel, ExtRoomUse, ExtRoomView, ExtServerId, ExtTestResult } from '../../shared/ipc'
import { codexDirectNote, levelsUpTo, newerView, roomUse, roomUses, testMark, testOver } from './extShown'
import extText from '../../../config/external-tools-text.default.json'

const B = extText.blender
type Shared = Pick<typeof extText, 'window' | 'room' | 'project' | 'stop' | 'calls'>
/** the words of a program's window: Blender has its own only where they differ */
export const EXT_WORDS: Record<ExtServerId, Shared> = {
  unity: extText,
  blender: {
    window: { ...extText.window, ...B.window },
    room: { ...extText.room, ...B.room },
    project: { ...extText.project, ...B.project },
    stop: { ...extText.stop, ...B.stop },
    calls: { ...extText.calls, ...B.calls }
  }
}
/** the run that is going on may do less than the room (ExtRoomView.runAccess) */
export const runText = (serverId: ExtServerId, level: ExtLevel): string => {
  const R = EXT_WORDS[serverId].room
  return { none: R.runNone, read: R.runRead, ask: R.runAsk, auto: '' }[level]
}

const FAILED = extText.window.failed
/** main's reason when it is a Korean sentence, else one plain line (a missing channel answers in English) */
export const extWhy = (e: unknown, plain = FAILED): string => {
  const why = String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
  return /[가-힣]/.test(why) ? why : plain
}

/** main's cause and what to do: one line each */
export const lines = (text: string): React.ReactNode => text.split('\n').map((l, i) => (i ? [<br key={i} />, l] : l))

// ---------- the room's state ----------

/** every place on the screen that shows a room: an answer the window got is for its chip too (not every change has an event) */
const shownIn = new Set<(roomId: string, view: ExtRoomView) => void>()

interface ExtRoom {
  view: ExtRoomView | null
  error: string
  reload: () => void
  run: (f: () => Promise<ExtRoomView>) => Promise<string>
}

/** What a room may do with a program: read once, then kept up to date by cc:extChanged. run() = something that sets a value: its
 *  answer is drawn, and '' or why it failed comes back (shown by the caller at the place that was pressed). */
export function useExtRoom(room: CcRoom, serverId: ExtServerId, enabled: boolean): ExtRoom {
  const { id, cwd } = room
  const at = `${id}|${cwd}`
  const [s, setS] = useState<{ at: string; view: ExtRoomView | null; error: string }>({ at: '', view: null, error: '' })
  /** what is on the screen for this room and folder: an answer that is older, or for another folder, is dropped (./extShown.ts) */
  const newest = useRef<ExtRoomView | null>(null)
  const shownAt = useRef(at)
  shownAt.current = at
  const run = useCallback(
    async (f: () => Promise<ExtRoomView>): Promise<string> => {
      try {
        const view = await f()
        for (const show of shownIn) show(id, view)
        return ''
      } catch (e) {
        return extWhy(e)
      }
    },
    [id]
  )
  const reload = useCallback((): void => {
    const had = newest.current
    void run(() => window.hub.invoke('cc:extState', { roomId: id, serverId })).then((error) => {
      // not when something newer came in meanwhile
      if (error && shownAt.current === at && newest.current === had) setS((o) => ({ at, view: o.at === at ? o.view : null, error }))
    })
  }, [at, id, serverId, run])
  useEffect(() => {
    newest.current = null
    if (!enabled) return
    const show = (roomId: string, view: ExtRoomView): void => {
      if (!newerView(serverId, { id, cwd }, newest.current, roomId, view)) return
      newest.current = view
      setS({ at, view, error: '' })
    }
    const off = window.hub.on('cc:extChanged', (ev) => show(ev.roomId, ev.view))
    shownIn.add(show)
    return () => {
      off()
      shownIn.delete(show)
    }
  }, [enabled, at, id, cwd, serverId])
  // the room's permission and folder decide what it may do: read again when they change
  useEffect(() => {
    if (enabled) reload()
  }, [enabled, reload, room.permission])
  const mine = enabled && s.at === at
  return { view: mine ? s.view : null, error: mine ? s.error : '', reload, run }
}

// ---------- a window: keyboard, saving, taking away ----------

/** The keyboard starts in the window and goes back to where it was. Esc = only this window, also when it lies over another one. */
export function useExtWindow(onEsc: () => void): React.RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.focus({ preventScroll: true })
    return () => before?.focus?.({ preventScroll: true })
  }, [])
  const esc = useRef(onEsc)
  esc.current = onEsc
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      esc.current()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  return box
}

/** The two buttons that take everything away at once. Each has a lane of its own and is there from the first moment: they wait
 *  for nothing, not for the state, not for each other and not for a setting that is being saved. */
type Stop = 'block' | 'pause'
type Setting = 'room' | 'new' | 'autoNew' | 'file' | ExtAi
/** what is being saved: where it was pressed, and the value that is shown there meanwhile */
interface Saving {
  at: Setting
  value: string
}
export interface ExtSettings {
  room: CcRoom
  serverId: ExtServerId
  ext: ExtRoomView | null
  error: string
  reload: () => void
  saving: Saving | null
  /** a press is dropped now */
  waiting: boolean
  save: (what: Saving, f: (req: { roomId: string; serverId: ExtServerId; target: string }) => Promise<ExtRoomView>) => void
  stops: Record<Stop, boolean>
  stop: (at: Stop, on: boolean, clicks: number) => void
  /** why the last press at this place changed nothing */
  noteAt: (at: Setting | Stop) => React.JSX.Element | null
  testing: boolean
  tested: ExtTestResult | null
  test: () => void
  /** something newer is said at the place of the test's result */
  clearTested: () => void
}

export function useExtSettings(room: CcRoom, serverId: ExtServerId): ExtSettings {
  const { view: ext, error, reload, run } = useExtRoom(room, serverId, true)
  /** one setting at a time */
  const [saving, setSaving] = useState<Saving | null>(null)
  const [stops, setStops] = useState<Record<Stop, boolean>>({ block: false, pause: false })
  const lane = useRef({ set: false, block: false, pause: false })
  const [notes, setNotes] = useState<{ at: Setting | Stop; text: string }[]>([])
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState<(ExtTestResult & { mark: string }) | null>(null)
  // the program went away, another file was opened, the room was closed …
  useEffect(() => {
    if (tested && testOver(tested.ok, tested.mark, ext)) setTested(null)
  }, [tested, ext])
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const req = { roomId: room.id, serverId }

  const failedAt = async (at: Setting | Stop, f: () => Promise<ExtRoomView>): Promise<void> => {
    setTested(null)
    // that the other stop button failed stays to be read
    setNotes((o) => o.filter((n) => n.at !== at && (n.at === 'block' || n.at === 'pause')))
    const text = await run(f)
    if (!text || !alive.current) return
    setNotes((o) => [...o.filter((n) => n.at !== at), { at, text }])
    reload() // the screen shows what really is set
  }
  const save = async (what: Saving, f: Parameters<ExtSettings['save']>[1]): Promise<void> => {
    if (!ext || lane.current.set || lane.current.block || lane.current.pause) return
    lane.current.set = true
    setSaving(what)
    await failedAt(what.at, () => f({ ...req, target: ext.target }))
    lane.current.set = false
    if (alive.current) setSaving(null)
  }
  /** on = take away. Lifting needs the state (the button only says so then), and a second click of a double click never lifts */
  const stop = async (at: Stop, on: boolean, clicks: number): Promise<void> => {
    if (lane.current[at] || (!on && clicks > 1)) return
    lane.current[at] = true
    setStops((o) => ({ ...o, [at]: true }))
    await failedAt(at, () => (at === 'block' ? window.hub.invoke('cc:extSetBlocked', { ...req, blocked: on }) : window.hub.invoke('cc:extSetPaused', { ...req, paused: on })))
    lane.current[at] = false
    if (alive.current) setStops((o) => ({ ...o, [at]: false }))
  }
  const test = async (): Promise<void> => {
    const mark = testMark(ext)
    setTesting(true)
    setTested(null)
    let r: ExtTestResult
    try {
      r = await window.hub.invoke('cc:extTest', req)
    } catch (e) {
      r = { ok: false, tools: 0, text: extWhy(e) }
    }
    if (!alive.current) return
    setTested({ ...r, mark })
    setTesting(false)
  }
  const noteAt = (at: Setting | Stop): React.JSX.Element | null => {
    const note = notes.find((n) => n.at === at)
    return note ? (
      <p className="cx-warn" role="alert">
        {lines(note.text)}
      </p>
    ) : null
  }
  return {
    room, serverId, ext, error, reload, saving, stops, noteAt, testing, tested,
    waiting: !!saving || stops.block || stops.pause,
    save: (what, f) => void save(what, f),
    stop: (at, on, clicks) => void stop(at, on, clicks),
    test: () => void test(),
    clearTested: () => setTested(null)
  }
}

export function ExtTestButton({ s, disabled }: { s: ExtSettings; disabled?: boolean }): React.JSX.Element {
  const T = extText.window
  return (
    <button className="cx-btn" disabled={!s.ext || !!s.ext.cannot || s.testing || s.waiting || disabled} onClick={s.test}>
      {s.testing ? T.testing : T.test}
    </button>
  )
}
export function ExtResult({ r }: { r: { ok: boolean; text: string } }): React.JSX.Element {
  return (
    <div className={`cc-unity-result${r.ok ? ' ok' : ' bad'}`} role="status">
      <p>{lines(r.text)}</p>
    </div>
  )
}

// ---------- "이 방에서" ----------

export function ExtRoomSet({ s, children }: { s: ExtSettings; children?: React.ReactNode }): React.JSX.Element {
  const { room, ext, saving, waiting, noteAt } = s
  const { window: T, room: R, project: P } = EXT_WORDS[s.serverId]
  const ids = useId()
  const project = ext?.project
  const use = roomUse(room.engine, ext)
  const marked = saving?.at === 'room' ? saving.value : use
  const useText = (use: ExtRoomUse): string => {
    const level = room.engine === 'antigravity' ? undefined : project?.ai[room.engine]
    return use === 'project' && level ? R.projectNow.replace('{level}', P.levels[level]) : R[use]
  }
  const now = !ext ? '' : ext.access !== 'none' ? (ext.files && !ext.files.picked ? 'no' : 'may') : (ext.cannot && ext.on) || use === '' ? 'bad' : 'no'
  return (
    <section className="cc-unity-step cc-unity-set" role="radiogroup" aria-labelledby={`${ids}-room`} aria-busy={waiting}>
      <div className="cc-unity-title">
        <b id={`${ids}-room`}>{R.title}</b>
        <small>{R.next}</small>
      </div>
      <div className="cc-unity-uses">
        {roomUses(room.engine, ext).map((use) => {
          const off = !ext || (!!ext.cannot && !ext.on && use !== 'off')
          return (
            <label key={use} className={off ? 'off' : ''}>
              <input
                type="radio"
                name={`${ids}-use`}
                checked={marked === use}
                disabled={off}
                // while something is saved a press is dropped (save()); a disabled radio would lose the keyboard focus
                aria-disabled={off || waiting}
                aria-describedby={`${ids}-now`}
                onChange={() => s.save({ at: 'room', value: use }, (req) => window.hub.invoke('cc:extSetRoom', { ...req, use }))}
              />
              {useText(use)}
            </label>
          )
        })}
      </div>
      <div id={`${ids}-now`} className={`cc-unity-now ${now}`} role="status">
        {!ext && <p>{s.error ? lines(s.error) : T.loading}</p>}
        {ext && <p>{lines(ext.accessText)}</p>}
        {ext?.runAccess && <p>{runText(s.serverId, ext.runAccess)}</p>}
        {ext?.paused && ext.why !== 'paused' && <p>{R.alsoPaused}</p>}
        {ext?.lockedBy && <p>{T.lockedBy.replace('{room}', () => ext.lockedBy)}</p>}
        {ext?.helperBusy && <p>{lines(ext.helperBusy)}</p>}
      </div>
      {ext && s.error && <p className="cx-warn">{lines(s.error)}</p>}
      {ext?.cannot && ext.cannot.text !== ext.accessText && <p className="cx-warn">{lines(ext.cannot.text)}</p>}
      {noteAt('room')}
      {/* its own place is gone with the project */}
      {ext && !project && EXT_AIS.map((ai) => <Fragment key={ai}>{noteAt(ai)}</Fragment>)}
      {ext && !project && noteAt('new')}
      {ext && !project && noteAt('autoNew')}
      {children}
    </section>
  )
}

// ---------- the AIs' permissions, new rooms ----------

const AI_NAME: Record<ExtAi, string> = { claude: 'Claude', codex: 'Codex' }

export function ExtAiSet({ s }: { s: ExtSettings }): React.JSX.Element | null {
  const { ext, saving, waiting, noteAt } = s
  const P = EXT_WORDS[s.serverId].project
  const ids = useId()
  const project = ext?.project
  if (!ext || !project) return null
  return (
    <section className="cc-unity-step cc-unity-set" role="group" aria-labelledby={`${ids}-ai`} aria-busy={waiting}>
      <b id={`${ids}-ai`}>{P.title}</b>
      <div className="cc-unity-ais">
        {EXT_AIS.map((ai) => (
          <div key={ai} className="cc-unity-ai">
            <label htmlFor={`${ids}-${ai}`}>{AI_NAME[ai]}</label>
            <select
              id={`${ids}-${ai}`}
              className="cx-select"
              value={saving?.at === ai ? saving.value : project.ai[ai]}
              aria-disabled={waiting}
              aria-describedby={`${ids}-${ai}-note`}
              onChange={(e) => {
                const level = e.target.value as ExtLevel
                s.save({ at: ai, value: level }, (req) => window.hub.invoke('cc:extSetAi', { ...req, ai, level }))
              }}
            >
              {levelsUpTo(ext.max).map((level) => (
                <option key={level} value={level}>
                  {P.levels[level]}
                </option>
              ))}
            </select>
            <small id={`${ids}-${ai}-note`}>{project.rooms[ai] ? P.rooms.replace('{n}', String(project.rooms[ai])) : P.noRooms}</small>
            {noteAt(ai)}
          </div>
        ))}
        {EXT_AIS.some((ai) => project.ai[ai] === 'auto') && (
          <div className="cc-unity-ai">
            <p className="cx-hint">{P.autoNote}</p>
          </div>
        )}
        {s.serverId === 'blender' ? (
          <div className="cc-unity-ai">
            <p className="cx-hint">{extText.limit}</p>
          </div>
        ) : (
          codexDirectNote(s.room.engine, ext) && (
            <div className="cc-unity-ai">
              <p className="cx-warn">{P.codexDirect}</p>
            </div>
          )
        )}
        <div className="cc-unity-ai">
          <span>Antigravity</span>
          <small className="wide">{P.antigravity}</small>
        </div>
      </div>
      <div className="cc-unity-new">
        <label>
          <input
            type="checkbox"
            checked={saving?.at === 'new' ? saving.value === 'on' : project.newRooms.on}
            aria-disabled={waiting}
            aria-describedby={`${ids}-new`}
            onChange={(e) => {
              const on = e.target.checked
              s.save({ at: 'new', value: on ? 'on' : 'off' }, (req) => window.hub.invoke('cc:extSetNewRooms', { ...req, on }))
            }}
          />
          {P.newRooms}
        </label>
        <small id={`${ids}-new`}>{P.newRoomsNote}</small>
      </div>
      {project.newRooms.problem && !noteAt('new') && <p className="cx-warn">{lines(project.newRooms.problem)}</p>}
      {noteAt('new')}
      {project.autoNewRooms !== null && (
        <div className="cc-unity-new sub">
          <label>
            <input
              type="checkbox"
              checked={saving?.at === 'autoNew' ? saving.value === 'on' : project.autoNewRooms}
              aria-disabled={waiting}
              aria-describedby={`${ids}-auto-new`}
              onChange={(e) => {
                const on = e.target.checked
                s.save({ at: 'autoNew', value: on ? 'on' : 'off' }, (req) => window.hub.invoke('cc:extSetAutoNewRooms', { ...req, on }))
              }}
            />
            {P.autoNewRooms}
          </label>
          <small id={`${ids}-auto-new`}>{P.autoNewRoomsNote}</small>
        </div>
      )}
      {noteAt('autoNew')}
    </section>
  )
}

// ---------- "최근 기록" ----------

const callTime = (at: number): string => {
  const d = new Date(at)
  const time = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`
}

/** One folded line; each unfolding reads the newest calls of the project once (cc:extCalls). Mounted anew for another room or
 *  folder (the key of the window), so a late answer never reaches it. */
export function ExtCalls({ room, serverId }: { room: CcRoom; serverId: ExtServerId }): React.JSX.Element {
  const { window: T, calls: L } = EXT_WORDS[serverId]
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [calls, setCalls] = useState<ExtCallView[] | null>(null)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const body = useRef<HTMLElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const read = useCallback(async (): Promise<void> => {
    const n = ++seq.current
    setCalls(null)
    setError('')
    try {
      const got = await window.hub.invoke('cc:extCalls', { roomId: room.id, serverId })
      if (n === seq.current) setCalls(got)
    } catch (e) {
      if (n === seq.current) setError(extWhy(e, extText.calls.failed))
    }
  }, [room.id, serverId])
  const toggle = (): void => {
    if (!open) {
      setAll(false)
      void read()
    }
    setOpen(!open)
  }
  // what was unfolded may lie below the edge of the window
  useEffect(() => {
    if (open) body.current?.scrollIntoView({ block: 'nearest' })
  }, [open, calls, all])
  const rows = calls?.slice(0, all ? undefined : extText.callsFirst) ?? []
  const rest = (calls?.length ?? 0) - rows.length
  return (
    <>
      <button className="cc-unity-fold cc-unity-menufold" aria-expanded={open} onClick={toggle}>
        <b>{L.title}</b>
        <span>{L.scope}</span>
        <em>{open ? T.hide : T.show}</em>
      </button>
      {open && (
        <section ref={body} className="cc-unity-step cc-unity-menus" aria-label={L.title}>
          {!calls && !error && <p className="cx-hint">{L.reading}</p>}
          {calls && !calls.length && <p className="cx-hint">{L.empty}</p>}
          {error && (
            <>
              <p className="cx-warn" role="alert">
                {lines(error)}
              </p>
              <button className="cx-btn cx-small" onClick={() => void read()}>
                {L.again}
              </button>
            </>
          )}
          {rows.length > 0 && (
            <ul ref={list} tabIndex={-1} className="cc-unity-calls">
              {rows.map((c) => (
                <li key={c.id}>
                  <small>{[callTime(c.at), c.here ? L.here : c.room, c.ai, c.file].filter(Boolean).join(' · ')}</small>
                  <span>
                    {c.what} <b className={c.result}>{L.results[c.result]}</b>
                    {c.auto && <small> · {L.auto}</small>}
                    {c.reason && <small> {c.reason}</small>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {rest > 0 && (
            <button
              className="cx-btn cx-small"
              onClick={() => {
                list.current?.focus({ preventScroll: true }) // this button goes away
                setAll(true)
              }}
            >
              {L.more.replace('{n}', String(rest))}
            </button>
          )}
        </section>
      )}
    </>
  )
}

// ---------- the bottom of the window ----------

/** quiet = another button of the window is the one to press next */
export function ExtFoot({ s, onClose, quiet }: { s: ExtSettings; onClose: () => void; quiet?: boolean }): React.JSX.Element {
  const { ext, stops, noteAt } = s
  const S = EXT_WORDS[s.serverId].stop
  return (
    <div className="cc-dialog-foot">
      {(noteAt('block') || noteAt('pause')) && (
        <div className="cc-unity-footnote">
          {noteAt('block')}
          {noteAt('pause')}
        </div>
      )}
      {/* never disabled: while the state is not known (yet) they block and stop */}
      <button
        className={`cx-btn${ext?.blocked ? '' : ' danger'}`}
        aria-disabled={stops.block}
        title={ext?.blocked ? S.unblockNote : S.blockNote}
        onClick={(e) => s.stop('block', !ext?.blocked, e.detail)}
      >
        {ext?.blocked ? S.unblock : S.block}
      </button>
      <button
        className={`cx-btn${ext?.paused ? '' : ' danger'}`}
        aria-disabled={stops.pause}
        title={ext?.paused ? S.resumeNote : S.pauseNote}
        onClick={(e) => s.stop('pause', !ext?.paused, e.detail)}
      >
        {ext?.paused ? S.resume : S.pause}
      </button>
      <span style={{ flex: 1 }} />
      <button className={`cx-btn${quiet ? '' : ' primary'}`} onClick={onClose}>
        {S.close}
      </button>
    </div>
  )
}

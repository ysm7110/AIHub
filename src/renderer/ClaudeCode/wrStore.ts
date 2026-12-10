// [cc] 작업실 picture, shared: ONE cc:workroom snapshot for the 작업실 view (Workroom.tsx), the "내 답 필요 · 문제" chip
// (WrAlert.tsx) and the room list marks (RoomList.tsx), so the three never disagree. Asked while anything uses it:
// when a room event arrives (not more often than a few times per second; slower while no 작업실 view is open) and
// every few seconds (config pollSeconds). Read-only: nothing is answered through it.
import { useEffect, useSyncExternalStore } from 'react'
import type { CcWorkroom, CcWrTodo } from '../../shared/ipc'
import { fill, listMarks, type WrListMark } from '../../shared/workroomView'

export type WrText = (key: string, vars?: Record<string, string | number>) => string

/** what the chip and its list need (a new object only when something in it changed) */
export interface WrAlerts {
  waits: CcWrTodo[]
  problems: CcWrTodo[]
}
/** what the room list needs (a new object only when a mark changed) */
export type WrMarks = Record<string, WrListMark>

interface State {
  snap: CcWorkroom | null
  failed: boolean
  alerts: WrAlerts
  marks: WrMarks
  text: Record<string, string>
}

const NO_ALERTS: WrAlerts = { waits: [], problems: [] }
let state: State = { snap: null, failed: false, alerts: NO_ALERTS, marks: {}, text: {} }
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

/** ask again not more often than this: while a 작업실 view is open / while only the chip and the list use it */
const MIN_MS_VIEW = 400
const MIN_MS_QUIET = 1200
const DEFAULT_POLL_S = 4

/** open 작업실 views (they want quicker news) */
let views = 0
/** panes report the room whose chat is on the screen now (null = none: 작업실 open, hidden tab) */
const lookers = new Set<() => string | null>()

let users = 0
let stop: (() => void) | null = null
let soon: () => void = () => undefined

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function take(snap: CcWorkroom): void {
  const alerts: WrAlerts = { waits: snap.waits, problems: snap.problems }
  const marks = listMarks(snap)
  const text = snap.ui.text
  state = {
    snap,
    failed: false,
    alerts: same(alerts, state.alerts) ? state.alerts : alerts,
    marks: same(marks, state.marks) ? state.marks : marks,
    text: same(text, state.text) ? state.text : text
  }
  emit()
}

function start(): () => void {
  let alive = true
  let busy = false
  let again = false
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let poll: ReturnType<typeof setTimeout> | null = null

  const run = (): void => {
    if (!alive || document.visibilityState === 'hidden') return
    if (busy) {
      again = true
      return
    }
    busy = true
    last = Date.now()
    const looking = [...new Set([...lookers].map((f) => f()).filter((x): x is string => !!x))].slice(0, 16)
    window.hub
      .invoke('cc:workroom', { looking })
      .then(
        (s) => {
          if (alive && s && Array.isArray(s.rooms)) take(s)
        },
        () => {
          if (!alive || state.failed) return
          state = { ...state, failed: true }
          emit()
        }
      )
      .finally(() => {
        busy = false
        if (again) {
          again = false
          soon()
        }
      })
  }
  soon = (): void => {
    if (timer || !alive) return
    const min = views > 0 ? MIN_MS_VIEW : MIN_MS_QUIET
    timer = setTimeout(
      () => {
        timer = null
        run()
      },
      Math.max(0, min - (Date.now() - last))
    )
  }
  const tick = (): void => {
    poll = setTimeout(
      () => {
        soon()
        tick()
      },
      (state.snap?.ui.pollSeconds ?? DEFAULT_POLL_S) * 1000
    )
  }
  run()
  tick()
  // every room event except streamed answer text may change the picture (also rooms not open in any pane)
  const off = window.hub.on('cc:event', (ev) => {
    if (ev.type !== 'delta') soon()
  })
  const vis = (): void => soon()
  document.addEventListener('visibilitychange', vis)
  return () => {
    alive = false
    off()
    if (timer) clearTimeout(timer)
    if (poll) clearTimeout(poll)
    document.removeEventListener('visibilitychange', vis)
    soon = () => undefined
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  if (++users === 1) stop = start()
  return () => {
    listeners.delete(l)
    if (--users === 0) {
      stop?.()
      stop = null
    }
  }
}

/** ask for a new picture soon (after the person went to a room, changed what a pane shows, ...) */
export function refreshWorkroom(): void {
  soon()
}

/** the whole picture (a new object on every answer): for the 작업실 view only */
export function useWorkroomSnap(): { snap: CcWorkroom | null; failed: boolean } {
  const snap = useSyncExternalStore(subscribe, () => state.snap)
  const failed = useSyncExternalStore(subscribe, () => state.failed)
  return { snap, failed }
}

/** 내 답 필요 / 문제 rows of every room and engine */
export function useWrAlerts(): WrAlerts {
  return useSyncExternalStore(subscribe, () => state.alerts)
}

/** room id -> mark of the room list */
export function useWrMarks(): WrMarks {
  return useSyncExternalStore(subscribe, () => state.marks)
}

/** wording from config/workroom.default.json (+ the person's file); fallback = what to say before main answered */
export function useWrText(): (key: string, fallback: string, vars?: Record<string, string | number>) => string {
  const text = useSyncExternalStore(subscribe, () => state.text)
  return (key, fallback, vars) => fill(text[key] || fallback, vars)
}

/** While mounted, a 작업실 view is open: news is asked for more quickly. */
export function useWorkroomViewOpen(): void {
  useEffect(() => {
    views++
    soon()
    return () => {
      views--
    }
  }, [])
}

/** A pane tells which room's chat it shows now (asked on every request; null = none). */
export function useWorkroomLooking(get: () => string | null): void {
  useEffect(() => {
    lookers.add(get)
    return () => {
      lookers.delete(get)
    }
  }, [get])
}

/** The person went to a room: its "문제 생김" note of a failed last run is cleared, then the picture is asked again. */
export function markRoomSeen(roomId: string): void {
  void window.hub
    .invoke('cc:workroomSeen', { roomId })
    .catch(() => undefined)
    .then(refreshWorkroom)
}

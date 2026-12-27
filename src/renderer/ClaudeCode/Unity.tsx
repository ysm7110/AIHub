// [cc/unity] Unity 연결: a "Unity" chip in the room header (only when the room's work folder is a Unity project) and
// the panel: 연결 준비 (① Unity CLI ② com.unity.pipeline ③ 에디터 상태, folded when all is well), what this room and each AI
// of the project may do, the menus, 최근 기록, and at the bottom, always in sight, [이 방 즉시 차단] [모든 방 멈춤]
// (cc:ext*, src/shared/ipc/ext.ts; words: config/external-tools-text.default.json).
// Every command runs in main (cc:unityAction) and only after the user pressed the confirm button here; the renderer
// sends nothing but the room id and a fixed action name.
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  EXT_AIS,
  EXT_LEVELS,
  type ExtAi,
  type ExtCallView,
  type ExtLevel,
  type ExtRoomUse
} from '../../shared/ipc'
import type {
  CcRoom,
  CcUnityAction,
  CcUnityActionResult,
  CcUnityDetect,
  CcUnityStatus,
  ExtMenuRow,
  ExtMenusView,
  ExtRoomView,
  ExtTestResult
} from '../../shared/ipc'
import { Boxes, X } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { setPrefill } from './drafts'
import { codexDirectNote, newerView, roomUse, roomUses } from './extShown'
import { Ic } from './icons'
import extText from '../../../config/external-tools-text.default.json'

const T = extText.window
const R = extText.room
const P = extText.project
const S = extText.stop
const L = extText.calls
/** the run that is going on may do less than the room (ExtRoomView.runAccess) */
const RUN: Record<ExtLevel, string> = { none: R.runNone, read: R.runRead, ask: R.runAsk, auto: '' }

/** main's reason when it is a Korean sentence, else one plain line (a missing channel answers in English) */
const extWhy = (e: unknown): string => {
  const why = String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
  return /[가-힣]/.test(why) ? why : T.failed
}

/** main's cause and what to do: one line each */
const lines = (text: string): React.ReactNode => text.split('\n').map((l, i) => (i ? [<br key={i} />, l] : l))

/** every place on the screen that shows a room: an answer the window got is for its chip too (not every change has an event) */
const shownIn = new Set<(roomId: string, view: ExtRoomView) => void>()

/** What a room may do with Unity: read once, then kept up to date by cc:extChanged. run() = something that sets a value: its
 *  answer is drawn, and '' or why it failed comes back (shown by the caller at the place that was pressed). */
function useExtRoom(
  room: CcRoom,
  enabled: boolean
): { view: ExtRoomView | null; error: string; reload: () => void; run: (f: () => Promise<ExtRoomView>) => Promise<string> } {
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
    void run(() => window.hub.invoke('cc:extState', { roomId: id, serverId: 'unity' })).then((error) => {
      // not when something newer came in meanwhile
      if (error && shownAt.current === at && newest.current === had) setS((o) => ({ at, view: o.at === at ? o.view : null, error }))
    })
  }, [at, id, run])
  useEffect(() => {
    newest.current = null
    if (!enabled) return
    const show = (roomId: string, view: ExtRoomView): void => {
      if (!newerView({ id, cwd }, newest.current, roomId, view)) return
      newest.current = view
      setS({ at, view, error: '' })
    }
    const off = window.hub.on('cc:extChanged', (ev) => show(ev.roomId, ev.view))
    shownIn.add(show)
    return () => {
      off()
      shownIn.delete(show)
    }
  }, [enabled, at, id, cwd])
  // the room's permission and folder decide what it may do: read again when they change
  useEffect(() => {
    if (enabled) reload()
  }, [enabled, reload, room.permission])
  const mine = s.at === at
  return { view: mine ? s.view : null, error: mine ? s.error : '', reload, run }
}

// ---------- detection (files only; cached per room + folder) ----------

const detected = new Map<string, CcUnityDetect>()

export function useUnityDetect(room: CcRoom): CcUnityDetect | null {
  const key = `${room.id}|${room.cwd}`
  const [d, setD] = useState<CcUnityDetect | null>(detected.get(key) ?? null)
  useEffect(() => {
    if (room.engine !== 'claude' && room.engine !== 'codex') return setD(null)
    const hit = detected.get(key)
    if (hit) return setD(hit)
    setD(null)
    let alive = true
    window.hub
      .invoke('cc:unityDetect', { roomId: room.id })
      .then((r) => {
        detected.set(key, r)
        if (alive) setD(r)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [key, room.engine, room.id])
  return d
}

/** Header chip: shown only for a Unity project folder. */
/** chip light: the editor's real connection (checked on open, every minute and when the app window gets focus) */
type ChipState = CcUnityStatus['editor']['state'] | 'noCli'
const CHIP_STATE: Record<ChipState, { cls: string; text: string }> = {
  ready: { cls: ' on', text: '에디터 연결됨' },
  busy: { cls: ' warn', text: '에디터가 불러오는 중·컴파일 중' },
  pipelinePending: { cls: ' warn', text: '에디터가 연결 패키지를 불러오는 중' },
  dialog: { cls: ' warn', text: '에디터에 대화상자가 떠 있음' },
  safeMode: { cls: ' bad', text: '안전 모드 (컴파일 오류)' },
  closed: { cls: '', text: '에디터 꺼짐' },
  error: { cls: '', text: '상태 확인 실패' },
  unknown: { cls: '', text: '에디터 상태를 알 수 없음' },
  noCli: { cls: '', text: 'Unity CLI 없음 (눌러서 ① 에서 설치)' }
}

export function UnityChip({ room, onOpen }: { room: CcRoom; onOpen: () => void }): React.JSX.Element | null {
  const d = useUnityDetect(room)
  const [editor, setEditor] = useState<ChipState | null>(null)
  const isUnity = !!d?.isUnity
  const { view: ext } = useExtRoom(room, isUnity)
  useEffect(() => {
    setEditor(null) // another room: never show the previous room's light while this one is checked
    if (!isUnity) return
    let alive = true
    let busy = false
    const check = (): void => {
      if (busy || document.hidden) return
      busy = true
      window.hub
        .invoke('cc:unityStatus', { roomId: room.id, editor: true })
        .then((s) => alive && setEditor(s.cli.installed ? s.editor.state : 'noCli'))
        .catch(() => alive && setEditor('error'))
        .finally(() => {
          busy = false
        })
    }
    check()
    const t = setInterval(check, 60_000)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      clearInterval(t)
      window.removeEventListener('focus', check)
    }
  }, [isUnity, room.id])
  if (!d?.isUnity) return null
  const st = editor ? CHIP_STATE[editor] : null
  const C = extText.chip
  // what the room may really do, in a word; off = no word (the plain chip as before)
  const word = !ext || (!ext.on && !ext.blocked) ? '' : ext.access !== 'none' ? C[ext.access] : ext.why === 'blocked' || ext.why === 'paused' || ext.why === 'ai' ? C[ext.why] : C.cannot
  const use = !ext ? C.unknown : word ? ext.accessText : C.off
  const run = ext?.runAccess ? `\n${RUN[ext.runAccess]}` : ''
  const oldHint = room.unityHint && !ext?.on ? `\n${C.oldHint}` : ''
  // the green "connected" light would say the opposite of 차단됨 / 멈춤
  const light = word && ext?.access === 'none' && st?.cls === ' on' ? '' : (st?.cls ?? '')
  return (
    <button
      className={`cc-chip cc-chip-btn cc-chip-unity${light}`}
      title={`Unity${word && ` · ${word}`}\n${use}${run}${oldHint}\n에디터: ${st?.text ?? '확인 중…'}\n프로젝트: ${d.projectPath}${d.editorVersion ? ` (Unity ${d.editorVersion})` : ''}`}
      aria-label={`Unity${word && ` · ${word}`}`}
      onClick={onOpen}
    >
      <Ic icon={Boxes} size="xs" />
      Unity
      {/* 좁은 머리줄: 평소의 '매번 승인'만 줄인다. 낮은 권한과 묻지 않고 바뀌는 '일부 자동'은 늘 보인다 */}
      {word && <span className={ext?.access === 'ask' ? 'cc-chip-long' : undefined}> · {word}</span>}
    </button>
  )
}

// ---------- panel ----------

type Mark = 'ok' | 'bad' | 'wait' | 'off'
const MARK_TEXT: Record<Mark, string> = { ok: '✓', bad: '✗', wait: '…', off: '–' }

const EDITOR_TEXT: Record<CcUnityStatus['editor']['state'], { mark: Mark; text: string }> = {
  ready: { mark: 'ok', text: '연결됨. AI 가 에디터에 명령을 보낼 수 있어요.' },
  closed: { mark: 'bad', text: '에디터가 꺼져 있어요. [에디터 열기]를 누르면 이 프로젝트에 맞는 Unity 버전으로 열어요.' },
  busy: { mark: 'wait', text: '에디터가 불러오는 중이거나 컴파일 중이에요. 잠시 뒤 [다시 확인]을 눌러 주세요.' },
  dialog: { mark: 'bad', text: 'Unity 에디터에 대화상자가 떠 있어서 기다리고 있어요. 에디터 창에서 대화상자를 닫아 주세요.' },
  safeMode: { mark: 'bad', text: '안전 모드예요. 코드에 컴파일 오류가 있어서 에디터가 기능을 막아 두었어요. 오류부터 고쳐야 해요.' },
  pipelinePending: { mark: 'wait', text: '에디터가 연결 패키지(com.unity.pipeline)를 불러오는 중이에요. 잠시 뒤 다시 확인해 주세요.' },
  error: { mark: 'bad', text: '상태를 확인하지 못했어요.' },
  unknown: { mark: 'off', text: '먼저 ① Unity CLI 가 있어야 확인할 수 있어요.' }
}

const ACTION_LABEL: Record<CcUnityAction, string> = {
  installCli: 'Unity CLI 설치',
  installPipeline: '연결 패키지 설치',
  openEditor: '에디터 열기',
  setupSkill: 'AI 용 Unity 안내서(skill) 설치',
  upgradePipeline: '연결 패키지 올리기'
}

const ACTION_NOTE: Record<CcUnityAction, string> = {
  installCli: 'Unity 공식 설치 스크립트를 인터넷에서 받아 PowerShell 로 실행해요. 몇 분 걸릴 수 있어요.',
  installPipeline: '프로젝트의 Packages/manifest.json 에 com.unity.pipeline 패키지를 추가해요. 에디터를 열기 전에 하는 게 좋아요.',
  openEditor: '이 프로젝트를 맞는 버전의 Unity 에디터로 열어요. 처음 열 땐 오래 걸릴 수 있어요.',
  setupSkill: 'Unity CLI 가 AI(Claude Code / Codex)용 Unity 사용 안내서를 설치해요. 정확히 어디에 무엇을 쓰는지는 Unity CLI 가 정해요.',
  upgradePipeline:
    '프로젝트의 com.unity.pipeline 패키지를 새 버전으로 올려요. 프로젝트 파일(Packages/manifest.json 등)이 바뀌어요. 에디터가 열려 있으면 패키지를 다시 불러와요.'
}

const POLL_MS = 5000
const POLL_MAX = 24

function Step({
  n,
  mark,
  title,
  children
}: {
  n: string
  mark: Mark
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className={`cc-unity-step ${mark}`}>
      <div className="cc-unity-step-head">
        <span className={`cc-unity-mark ${mark}`} aria-label={mark}>
          {MARK_TEXT[mark]}
        </span>
        <b>
          {n} {title}
        </b>
      </div>
      <div className="cc-unity-step-body">{children}</div>
    </section>
  )
}

const M = extText.menus

/**
 * "AI 가 실행을 요청할 수 있는 메뉴": one folded line; unfolding reads the list once (cc:extMenus), a box saves at once
 * (cc:extMenuPick) and the answer's view is drawn. The picks belong to the project, not to the room.
 * Mounted anew for another room or folder (the key of the window), so a late answer never reaches it.
 */
function UnityMenus({ room, ext }: { room: CcRoom; ext: ExtRoomView | null }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<ExtMenusView | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  /** the menu whose box is being saved ('' = none) */
  const [busy, setBusy] = useState('')
  /** why the last click changed nothing, shown at that menu */
  const [note, setNote] = useState<{ path: string; text: string } | null>(null)
  /** goes up with every request: an older answer that arrives late is dropped */
  const seq = useRef(0)
  const fold = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const acted = useRef(false)
  const req = { roomId: room.id, serverId: 'unity' as const }

  const read = useCallback(async (): Promise<void> => {
    const n = ++seq.current
    setReading(true)
    setError('')
    try {
      const v = await window.hub.invoke('cc:extMenus', { roomId: room.id, serverId: 'unity' })
      if (n === seq.current) setView(v)
    } catch (e) {
      const why = extWhy(e)
      if (n === seq.current) setError(why === T.failed ? M.failed : why)
    }
    if (n === seq.current) setReading(false)
  }, [room.id])

  // read when it is unfolded, and again when what this room may do changed meanwhile
  const can = ext?.access === 'ask' || ext?.access === 'auto' ? 'change' : `${ext?.access ?? ''} ${ext?.why ?? ''}`
  const may = `${room.permission} ${can} ${ext?.cannot?.reason ?? ''}`
  useEffect(() => {
    if (open) void read()
  }, [open, may, read])

  const pick = async (m: ExtMenuRow, on: boolean): Promise<void> => {
    if (busy || !view) return
    acted.current = true
    const n = ++seq.current
    const cut = reading // taking one off does not wait for a list that is being read: it is read again afterwards
    setReading(false)
    setBusy(m.path)
    setNote(null)
    let why = ''
    try {
      const r = await window.hub.invoke('cc:extMenuPick', { ...req, path: m.path, on, list: view.list })
      if (n === seq.current) {
        setView(r.view)
        setError('')
      }
      if (!r.ok) why = r.text || M.pickFailed
    } catch (e) {
      why = extWhy(e)
      if (why === T.failed) why = M.pickFailed
    }
    if (why) setNote({ path: m.path, text: why })
    setBusy('')
    if (cut && n === seq.current) void read()
  }
  // the row or button that was pressed may be gone: the keyboard goes on from the line itself
  useEffect(() => {
    if (busy || !acted.current) return
    acted.current = false
    const at = document.activeElement
    if (!at || at === document.body || at.matches(':disabled')) fold.current?.focus({ preventScroll: true })
  }, [busy])

  // what was unfolded may lie below the edge of the window
  const none = !view
  useEffect(() => {
    if (open) body.current?.scrollIntoView({ block: 'nearest' })
  }, [open, none])
  useEffect(() => {
    if (note) said.current?.scrollIntoView({ block: 'nearest' })
  }, [note])

  const rows = view?.menus ?? []
  const count = rows.filter((m) => m.picked && m.state === 'ok').length
  const stopped = rows.filter((m) => m.picked && m.state !== 'ok').length
  const status = error ? 'unread' : view?.status
  const known = status === 'ready' || status === 'read-only'
  const summary = [
    M.scope,
    view && M.count.replace('{n}', String(count)),
    stopped > 0 && M.stopped.replace('{n}', String(stopped))
  ]
  const why = (m: ExtMenuRow): string =>
    !m.picked || m.state === 'ok' ? '' : m.state === 'changed' ? (status === 'ready' ? M.changed : M.changedOff) : M[m.state]
  const noteLost = note && !rows.some((m) => m.path === note.path)

  return (
    <>
      <button ref={fold} className="cc-unity-fold cc-unity-menufold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{M.title}</b>
        <span>{summary.filter(Boolean).join(' · ')}</span>
        <em>{open ? T.hide : T.show}</em>
      </button>
      {open && (
        <section ref={body} className="cc-unity-step cc-unity-menus" aria-label={M.title}>
          <p className="cx-hint">{M.note}</p>
          <div role="status">
            {reading || (!view && !error) ? (
              <p className="cx-hint">{M.reading}</p>
            ) : status === 'unread' ? (
              <p className="cx-warn">
                {M.unread} {lines(error || view?.text || '')}
              </p>
            ) : status === 'closed' ? (
              <p className="cx-hint">{lines(view?.text ?? '')}</p>
            ) : (
              <>
                {status === 'blocked' && <p className="cx-hint">{lines(view?.text || M.blocked)}</p>}
                {status === 'read-only' && <p className="cx-hint">{lines(view?.text || M.readOnly)}</p>}
                {known && !rows.length && <p className="cx-hint">{M.empty}</p>}
              </>
            )}
            {!reading && rows.length > 0 && (status === 'unread' || status === 'closed') && <p className="cx-hint">{M.onlyOff}</p>}
          </div>
          {noteLost && (
            <p ref={said} className="cx-warn" role="alert">
              {note.path}: {lines(note.text)}
            </p>
          )}
          {rows.length > 0 && (
            <ul className="cc-unity-menulist">
              {rows.map((m) => {
                const on = m.picked && m.state === 'ok'
                const canOn = status === 'ready' && !reading && (!m.picked || m.state === 'changed')
                // the pressed box stays enabled (it would lose the keyboard focus); pick() lets one through at a time
                const off = busy !== m.path && (!!busy || (!on && !canOn))
                return (
                  <li key={m.path}>
                    <label className={off ? 'off' : ''}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={off}
                        aria-busy={busy === m.path}
                        onChange={() => (on || canOn) && void pick(m, !on)}
                      />
                      <span>
                        {m.path}
                        <small>{busy === m.path ? M.saving : m.file}</small>
                      </span>
                    </label>
                    {m.picked && !on && (
                      <button
                        className="cx-btn cx-small"
                        aria-label={`${m.path} ${M.remove}`}
                        disabled={!!busy}
                        onClick={() => void pick(m, false)}
                      >
                        {M.remove}
                      </button>
                    )}
                    {why(m) && <p className="cx-hint">{why(m)}</p>}
                    {note?.path === m.path && (
                      <p ref={said} className="cx-warn" role="alert">
                        {lines(note.text)}
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {!!view?.more && <p className="cx-hint">{M.more.replace('{n}', String(view.more))}</p>}
          {!reading && known && !!view?.twice.length && (
            <p className="cx-hint cc-unity-twice">
              {M.twice}{' '}
              {view.twice.map((m) => M.twiceOne.replace(/\{(name|files)\}/g, (_, k) => (k === 'name' ? m.path : m.files.join(', ')))).join(', ')}
              {view.twiceMore > 0 && ` ${M.twiceMore.replace('{n}', String(view.twiceMore))}`}
            </p>
          )}
          {!reading && !busy && (status === 'unread' || status === 'closed' || (known && !rows.length)) && (
            <button
              className="cx-btn cx-small"
              onClick={() => {
                fold.current?.focus({ preventScroll: true }) // this button goes away while it reads
                void read()
              }}
            >
              {M.again}
            </button>
          )}
        </section>
      )}
    </>
  )
}

const callTime = (at: number): string => {
  const d = new Date(at)
  const time = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`
}

/** "최근 기록": one folded line; each unfolding reads the newest calls of the project once (cc:extCalls).
 *  Mounted anew for another room or folder, as UnityMenus. */
function UnityCalls({ room }: { room: CcRoom }): React.JSX.Element {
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
      const got = await window.hub.invoke('cc:extCalls', { roomId: room.id, serverId: 'unity' })
      if (n === seq.current) setCalls(got)
    } catch (e) {
      const why = extWhy(e)
      if (n === seq.current) setError(why === T.failed ? L.failed : why)
    }
  }, [room.id])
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
                  <small>
                    {callTime(c.at)} · {c.here ? L.here : c.room} · {c.ai}
                  </small>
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

const AI_NAME: Record<ExtAi, string> = { claude: 'Claude', codex: 'Codex' }

/** The two buttons that take everything away at once. Each has a lane of its own and is there from the first moment: they wait
 *  for nothing, not for the state, not for each other and not for a setting that is being saved. */
type Stop = 'block' | 'pause'
/** what is being saved: where it was pressed, and the value that is shown there meanwhile */
interface Saving {
  at: 'room' | 'new' | 'autoNew' | ExtAi
  value: string
}

interface DialogProps {
  room: CcRoom
  onClose: () => void
}

/** Another room or folder = another window: no answer, note or choice of the old one is left in it. */
export function UnityDialog(p: DialogProps): React.JSX.Element {
  return <Dialog key={`${p.room.id}|${p.room.cwd}`} {...p} />
}

function Dialog({ room, onClose }: DialogProps): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const [st, setSt] = useState<CcUnityStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [editorChecking, setEditorChecking] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<CcUnityAction | null>(null)
  const [running, setRunning] = useState<CcUnityAction | null>(null)
  const [result, setResult] = useState<{ action: CcUnityAction; r: CcUnityActionResult } | null>(null)
  const [hintBusy, setHintBusy] = useState(false)
  const [polling, setPolling] = useState(false)
  /** ①~③ need something (null = the first check still runs). Kept while checking again, so nothing jumps. */
  const [trouble, setTrouble] = useState<boolean | null>(null)
  /** the person opened / folded 연결 준비 (null = as `trouble` says) */
  const [stepsOpen, setStepsOpen] = useState<boolean | null>(null)
  const { view: ext, error: extError, reload: extReload, run: extRun } = useExtRoom(room, true)
  /** one setting at a time */
  const [saving, setSaving] = useState<Saving | null>(null)
  const [stops, setStops] = useState<Record<Stop, boolean>>({ block: false, pause: false })
  const lane = useRef({ set: false, block: false, pause: false })
  /** why the last press changed nothing, shown where it was pressed */
  const [notes, setNotes] = useState<{ at: Saving['at'] | Stop; text: string }[]>([])
  const [testing, setTesting] = useState(false)
  const ids = useId()
  const box = useRef<HTMLDivElement>(null)
  const [tested, setTested] = useState<ExtTestResult | null>(null)
  const extReq = { roomId: room.id, serverId: 'unity' as const }
  const alive = useRef(true)
  const poll = useRef<{ timer: number; n: number } | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (poll.current) window.clearTimeout(poll.current.timer)
    }
  }, [])

  // the keyboard starts in the window and goes back to where it was
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.focus({ preventScroll: true })
    return () => before?.focus?.({ preventScroll: true })
  }, [])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (confirm) setConfirm(null)
      else onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, confirm])

  /** files + CLI first (fast), then `unity status` */
  const check = useCallback(async (): Promise<CcUnityStatus | null> => {
    setChecking(true)
    setError('')
    try {
      const quick = await window.hub.invoke('cc:unityStatus', { roomId: room.id })
      if (!alive.current) return null
      setSt(quick)
      if (!quick.cli.installed) {
        setTrouble(true)
        return quick
      }
      setEditorChecking(true)
      const full = await window.hub.invoke('cc:unityStatus', { roomId: room.id, editor: true })
      if (alive.current) {
        setSt(full)
        setTrouble(!full.cli.installed || !full.pipeline.installed || full.editor.state !== 'ready')
      }
      return full
    } catch (e) {
      if (alive.current) {
        setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
        setTrouble(true)
      }
      return null
    } finally {
      if (alive.current) {
        setChecking(false)
        setEditorChecking(false)
      }
    }
  }, [room.id])

  useEffect(() => {
    void check()
  }, [check])
  // the connection failed while the window is open: ①~③ say the same (and show [에디터 열기])
  const failed = ext?.link === 'failed' ? ext.problem : ''
  useEffect(() => {
    if (failed) void check()
  }, [failed, check])

  /** after [에디터 열기]: check again every 5 s until the editor answers (at most 2 minutes) */
  const startPoll = (): void => {
    if (poll.current) window.clearTimeout(poll.current.timer)
    poll.current = { timer: 0, n: 0 }
    setPolling(true)
    const tick = async (): Promise<void> => {
      if (!alive.current || !poll.current) return
      poll.current.n++
      const s = await check()
      const st = s?.editor.state
      if (!alive.current || !poll.current) return
      if (st === 'ready' || st === 'safeMode' || st === 'dialog' || poll.current.n >= POLL_MAX) {
        poll.current = null
        setPolling(false)
        return
      }
      poll.current.timer = window.setTimeout(() => void tick(), POLL_MS)
    }
    poll.current.timer = window.setTimeout(() => void tick(), POLL_MS)
  }

  const run = async (action: CcUnityAction): Promise<void> => {
    setConfirm(null)
    setRunning(action)
    setResult(null)
    try {
      const r = await window.hub.invoke('cc:unityAction', { roomId: room.id, action })
      if (!alive.current) return
      setResult({ action, r })
      if (action === 'openEditor' && r.ok) startPoll()
      else await check()
      extReload() // an install may have made the switch usable
    } catch (e) {
      if (alive.current) setResult({ action, r: { ok: false, output: '', error: (e as Error).message } })
    } finally {
      if (alive.current) setRunning(null)
    }
  }

  const failedAt = async (at: Saving['at'] | Stop, f: () => Promise<ExtRoomView>): Promise<void> => {
    setTested(null)
    // that the other stop button failed stays to be read
    setNotes((o) => o.filter((n) => n.at !== at && (n.at === 'block' || n.at === 'pause')))
    const text = await extRun(f)
    if (!text || !alive.current) return
    setNotes((o) => [...o.filter((n) => n.at !== at), { at, text }])
    extReload() // the screen shows what really is set
  }
  const save = async (what: Saving, f: () => Promise<ExtRoomView>): Promise<void> => {
    if (lane.current.set || lane.current.block || lane.current.pause) return
    lane.current.set = true
    setSaving(what)
    await failedAt(what.at, f)
    lane.current.set = false
    if (alive.current) setSaving(null)
  }
  /** on = take away. Lifting needs the state (the button only says so then), and a second click of a double click never lifts */
  const stop = async (at: Stop, on: boolean, clicks: number): Promise<void> => {
    if (lane.current[at] || (!on && clicks > 1)) return
    lane.current[at] = true
    setStops((o) => ({ ...o, [at]: true }))
    await failedAt(at, () => (at === 'block' ? window.hub.invoke('cc:extSetBlocked', { ...extReq, blocked: on }) : window.hub.invoke('cc:extSetPaused', { ...extReq, paused: on })))
    lane.current[at] = false
    if (alive.current) setStops((o) => ({ ...o, [at]: false }))
  }
  const extTest = async (): Promise<void> => {
    setTesting(true)
    setTested(null)
    let r: ExtTestResult
    try {
      r = await window.hub.invoke('cc:extTest', extReq)
    } catch (e) {
      r = { ok: false, tools: 0, text: extWhy(e) }
    }
    if (!alive.current) return
    setTested(r)
    setTesting(false)
  }

  /** the old "AI 안내" of rooms from before can only be turned off here */
  const hintOff = async (): Promise<void> => {
    setHintBusy(true)
    try {
      await window.hub.invoke('cc:unitySetHint', { roomId: room.id, on: false })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      if (alive.current) setHintBusy(false)
    }
  }

  const askFix = (): void => {
    if (!st?.fixPrompt) return
    setPrefill(room.id, st.fixPrompt)
    onClose()
  }

  const btn = (action: CcUnityAction, label = ACTION_LABEL[action], primary = true): React.JSX.Element => (
    <button
      className={`cx-btn${primary ? ' primary' : ''}`}
      disabled={!!running || checking || !st}
      onClick={() => setConfirm(action)}
    >
      {running === action ? '진행 중…' : label}
    </button>
  )

  const resultFor = (action: CcUnityAction): React.JSX.Element | null =>
    result?.action === action ? (
      <div className={`cc-unity-result${result.r.ok ? ' ok' : ' bad'}`}>
        <p>{result.r.ok ? '끝났어요.' : result.r.error || '실패했어요.'}</p>
        {result.r.output && <pre>{result.r.output}</pre>}
      </div>
    ) : null

  const cliMark: Mark = !st ? 'wait' : st.cli.installed ? 'ok' : 'bad'
  const pipeMark: Mark = !st ? 'wait' : st.pipeline.installed ? 'ok' : 'bad'
  const ed = st?.editor
  const edInfo = ed ? EDITOR_TEXT[ed.state] : null
  const edMark: Mark = !st || editorChecking ? 'wait' : (edInfo?.mark ?? 'off')
  const readyMark: Mark = trouble === null ? 'wait' : trouble ? 'bad' : 'ok'
  const readyText =
    trouble === null
      ? T.readyChecking
      : trouble
        ? T.readyTrouble
        : [T.readyOk, st?.pipeline.outdated && T.readyUpdate].filter(Boolean).join(' · ')
  const projectName = st?.projectPath.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const open = stepsOpen ?? (!!trouble || (!!result && !result.r.ok && result.action !== 'setupSkill'))
  const aiName = room.engine === 'codex' ? 'Codex' : 'Claude'

  const waiting = !!saving || stops.block || stops.pause
  const project = ext?.project
  const use = roomUse(room.engine, ext)
  const markedUse = saving?.at === 'room' ? saving.value : use
  const useText = (use: ExtRoomUse): string => {
    const level = room.engine === 'antigravity' ? undefined : project?.ai[room.engine]
    return use === 'project' && level ? R.projectNow.replace('{level}', P.levels[level]) : R[use]
  }
  const noteAt = (at: Saving['at'] | Stop): React.JSX.Element | null => {
    const note = notes.find((n) => n.at === at)
    return note ? (
      <p className="cx-warn" role="alert">
        {lines(note.text)}
      </p>
    ) : null
  }
  const nowMark = !ext ? '' : ext.access !== 'none' ? 'may' : (ext.cannot && ext.on) || use === '' ? 'bad' : 'no'

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} className="cx-modal cc-dialog cc-unity" role="dialog" aria-modal="true" aria-label={`${T.title} · ${room.name}`}>
        <div className="cx-head">
          <h2>
            {T.title} · {room.name}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <div className="cc-unity-ready">
            <button className="cc-unity-fold" aria-expanded={open} title={st?.projectPath} onClick={() => setStepsOpen(!open)}>
              <span className={`cc-unity-mark ${readyMark}`} aria-hidden>
                {MARK_TEXT[readyMark]}
              </span>
              <b>{T.ready}</b>
              <span>{readyText}</span>
              {projectName && <span className="cc-unity-name">· {projectName}</span>}
              <em>{open ? T.hide : T.show}</em>
            </button>
            <button className="cx-btn" disabled={!ext || !!ext.cannot || testing || waiting} onClick={() => void extTest()}>
              {testing ? T.testing : T.test}
            </button>
          </div>
          {tested && (
            <div className={`cc-unity-result${tested.ok ? ' ok' : ' bad'}`} role="status">
              <p>{lines(tested.text)}</p>
            </div>
          )}
          {error && <p className="cx-warn">{error}</p>}
          {/* being opened again is no error; the same words are not shown twice (after a test, or by step ③) */}
          {ext?.problem && tested?.text !== ext.problem && !(open && edMark === 'bad') && (
            <p className={ext.link === 'reconnecting' ? 'cx-hint' : 'cx-warn'}>{lines(ext.problem)}</p>
          )}
          {open && st && (
            <p className="cx-hint cc-unity-proj">
              {T.project}: <code>{st.projectPath}</code>
              {st.editorVersion && ` · Unity ${st.editorVersion}`}
            </p>
          )}
          {open && (
            <>
              <Step n="①" mark={cliMark} title="Unity CLI 설치">
                {st?.cli.installed ? (
                  <p>설치돼 있어요{st.cli.version ? ` (${st.cli.version})` : ''}.</p>
                ) : (
                  <>
                    <p>Unity 를 명령으로 다루는 공식 프로그램이에요. 아직 이 PC 에서 찾지 못했어요.</p>
                    {btn('installCli', '설치')}
                  </>
                )}
                {resultFor('installCli')}
              </Step>

              <Step n="②" mark={pipeMark} title="연결 패키지 (com.unity.pipeline)">
                {st?.pipeline.installed ? (
                  <>
                    <p>프로젝트에 들어 있어요 ({st.pipeline.version}).</p>
                    {st.pipeline.outdated && st.cli.installed && (
                      <div className="cc-unity-row">
                        <span>새 버전 {st.pipeline.latest} 있음</span>
                        {btn('upgradePipeline', '올리기', false)}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <p>에디터가 CLI 의 명령을 받으려면 이 패키지가 프로젝트에 있어야 해요.</p>
                    {st?.cli.installed ? btn('installPipeline', '설치') : <p className="cx-hint">① 을 먼저 해 주세요.</p>}
                  </>
                )}
                {resultFor('installPipeline')}
                {resultFor('upgradePipeline')}
              </Step>

              <Step n="③" mark={edMark} title="에디터 상태">
                <p>{editorChecking ? '확인 중…' : edInfo?.text ?? '확인 중…'}</p>
                {ed && ed.state === 'error' && ed.message && <p className="cx-warn">{ed.message}</p>}
                {ed && ed.state === 'safeMode' && (
                  <>
                    <p>
                      컴파일 오류 {ed.compileErrorCount || ed.compileErrors.length}개
                      {ed.compileErrors.length === 0 && ' (목록은 받지 못했어요)'}
                    </p>
                    {ed.compileErrors.length > 0 && (
                      <ul className="cc-unity-errors">
                        {ed.compileErrors.slice(0, 8).map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                        {ed.compileErrors.length > 8 && <li>… 그 밖에 {ed.compileErrors.length - 8}개</li>}
                      </ul>
                    )}
                    {st?.fixPrompt && (
                      <button className="cx-btn" onClick={askFix} title="오류 내용을 입력창에 넣어요. 보내기는 직접 눌러요.">
                        AI 에게 고쳐 달라고 하기
                      </button>
                    )}
                  </>
                )}
                <div className="cc-unity-row">
                  {st?.cli.installed && (ed?.state === 'closed' || ed?.state === 'error') && btn('openEditor')}
                  <button className="cx-btn" disabled={checking || !!running} onClick={() => void check()}>
                    {checking ? '확인 중…' : '다시 확인'}
                  </button>
                  {polling && <span className="cx-hint">에디터가 열릴 때까지 5초마다 확인해요…</span>}
                </div>
                {resultFor('openEditor')}
              </Step>
            </>
          )}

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
                      checked={markedUse === use}
                      disabled={off}
                      // while something is saved a press is dropped (save()); a disabled radio would lose the keyboard focus
                      aria-disabled={off || waiting}
                      aria-describedby={`${ids}-now`}
                      onChange={() => ext && void save({ at: 'room', value: use }, () => window.hub.invoke('cc:extSetRoom', { ...extReq, target: ext.target, use }))}
                    />
                    {useText(use)}
                  </label>
                )
              })}
            </div>
            <div id={`${ids}-now`} className={`cc-unity-now ${nowMark}`} role="status">
              {!ext && <p>{extError ? lines(extError) : T.loading}</p>}
              {ext && <p>{lines(ext.accessText)}</p>}
              {ext?.runAccess && <p>{RUN[ext.runAccess]}</p>}
              {ext?.paused && ext.why !== 'paused' && <p>{R.alsoPaused}</p>}
              {ext?.lockedBy && <p>{T.lockedBy.replace('{room}', () => ext.lockedBy)}</p>}
              {ext?.helperBusy && <p>{lines(ext.helperBusy)}</p>}
            </div>
            {ext && extError && <p className="cx-warn">{lines(extError)}</p>}
            {ext?.cannot && ext.cannot.text !== ext.accessText && <p className="cx-warn">{lines(ext.cannot.text)}</p>}
            {noteAt('room')}
            {/* its own place is gone with the project */}
            {ext && !project && EXT_AIS.map((ai) => <Fragment key={ai}>{noteAt(ai)}</Fragment>)}
            {ext && !project && noteAt('new')}
            {ext && !project && noteAt('autoNew')}
            {ext?.access === 'read' && room.permission !== 'read' && <p className="cx-hint">{R.viaFiles}</p>}
            {room.unityHint && !ext?.on && (
              <div className="cc-unity-row">
                <span className="cx-hint">{T.oldHint}</span>
                <button className="cx-btn" disabled={hintBusy} onClick={() => void hintOff()}>
                  {T.oldHintOff}
                </button>
              </div>
            )}
          </section>

          {ext && project && (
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
                        void save({ at: ai, value: level }, () => window.hub.invoke('cc:extSetAi', { ...extReq, target: ext.target, ai, level }))
                      }}
                    >
                      {EXT_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {P.levels[level]}
                        </option>
                      ))}
                    </select>
                    <small id={`${ids}-${ai}-note`}>
                      {project.rooms[ai] ? P.rooms.replace('{n}', String(project.rooms[ai])) : P.noRooms}
                    </small>
                    {noteAt(ai)}
                  </div>
                ))}
                {EXT_AIS.some((ai) => project.ai[ai] === 'auto') && (
                  <div className="cc-unity-ai">
                    <p className="cx-hint">{P.autoNote}</p>
                  </div>
                )}
                {codexDirectNote(room.engine, ext) && (
                  <div className="cc-unity-ai">
                    <p className="cx-warn">{P.codexDirect}</p>
                  </div>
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
                      void save({ at: 'new', value: on ? 'on' : 'off' }, () => window.hub.invoke('cc:extSetNewRooms', { ...extReq, target: ext.target, on }))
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
                        void save({ at: 'autoNew', value: on ? 'on' : 'off' }, () => window.hub.invoke('cc:extSetAutoNewRooms', { ...extReq, target: ext.target, on }))
                      }}
                    />
                    {P.autoNewRooms}
                  </label>
                  <small id={`${ids}-auto-new`}>{P.autoNewRoomsNote}</small>
                </div>
              )}
              {noteAt('autoNew')}
            </section>
          )}

          <UnityMenus room={room} ext={ext} />
          <UnityCalls room={room} />

          <details className="cc-unity-more">
            <summary>더 하기 (선택): AI 용 Unity 안내서(skill) 설치</summary>
            <p className="cx-hint">{ACTION_NOTE.setupSkill} 실패해도 위 기능은 그대로 써요.</p>
            {st?.cli.installed ? btn('setupSkill', `안내서 설치 (${aiName})`, false) : <p className="cx-hint">① 을 먼저 해 주세요.</p>}
            {resultFor('setupSkill')}
          </details>
        </div>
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
            onClick={(e) => void stop('block', !ext?.blocked, e.detail)}
          >
            {ext?.blocked ? S.unblock : S.block}
          </button>
          <button
            className={`cx-btn${ext?.paused ? '' : ' danger'}`}
            aria-disabled={stops.pause}
            title={ext?.paused ? S.resumeNote : S.pauseNote}
            onClick={(e) => void stop('pause', !ext?.paused, e.detail)}
          >
            {ext?.paused ? S.resume : S.pause}
          </button>
          <span style={{ flex: 1 }} />
          <button className="cx-btn primary" onClick={onClose}>
            {S.close}
          </button>
        </div>

        {confirm && st && (
          <div className="cc-unity-confirm" role="alertdialog" aria-label={`${ACTION_LABEL[confirm]} 확인`}>
            <div className="cc-unity-confirm-box">
              <b>{ACTION_LABEL[confirm]}</b>
              <p>{ACTION_NOTE[confirm]}</p>
              <p className="cx-hint">실행할 명령:</p>
              <pre>{st.commands[confirm]}</pre>
              <div className="cc-unity-row">
                <span style={{ flex: 1 }} />
                <button className="cx-btn" onClick={() => setConfirm(null)}>
                  취소
                </button>
                <button className="cx-btn primary" onClick={() => void run(confirm)}>
                  실행
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

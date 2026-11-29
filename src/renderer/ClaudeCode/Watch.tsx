// [cc/watch] 자동 실행 보기: read-only view of Claude Code runs started outside the app (PowerShell loops etc.).
// Left: folders with a recent record. Right: status / journal files (only when set in watch.user.json) and the
// conversation of the newest run, read on while this window is open (cc:watchRead with an offset).
// Nothing here can change or stop the outside run: main only reads (src/main/claudeCode/watch.ts).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Wrench, X } from 'lucide-react'
import type { CcWatchFolder, CcWatchItem, CcWatchList, CcWatchState, CcWatchStatus } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import { MarkdownText } from './Messages'
import '../Settings/settings.css'
import './watch.css'

const STATE_LABEL: Record<CcWatchState, string> = { running: '진행 중', done: '끝남', stalled: '오래 멈춤' }
/** common names of status-file lines in plain words; any other name is shown as it is written */
const FIELD_LABEL: Record<string, string> = {
  current_tool: '지금 만드는 것',
  current_task: '지금 하는 일',
  task: '지금 하는 일',
  phase: '단계',
  step: '단계',
  status: '상태',
  next_step: '다음 할 일',
  next: '다음 할 일',
  last_test_result: '마지막 테스트',
  failed_attempts_on_current_problem: '같은 문제 실패 횟수',
  updated: '갱신'
}
/** items kept on screen (older ones are dropped while a long run goes on) */
const ITEMS_KEEP = 1500
const LIST_EVERY_MS = 10_000
const NEAR_BOTTOM_PX = 48
/** another run counts as "also active" when it wrote within this time */
const OTHER_RECENT_MS = 5 * 60_000

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return '방금'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}분 전`
  if (s < 86_400) return `${Math.round(s / 3600)}시간 전`
  return `${Math.round(s / 86_400)}일 전`
}

const clock = (at: number): string => {
  const d = new Date(at)
  const today = new Date().toDateString() === d.toDateString()
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return today ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

interface ToolRow {
  kind: 'toolrow'
  id: string
  name: string
  summary: string
  result?: CcWatchItem
}
type Row = ToolRow | (CcWatchItem & { kind: 'user' | 'assistant' | 'error' | 'note' })

/** a tool line and its result become one foldable row (the result may arrive in a later read) */
function toRows(items: CcWatchItem[]): Row[] {
  const rows: Row[] = []
  const byTool = new Map<string, ToolRow>()
  for (const it of items) {
    if (it.kind === 'tool') {
      const row: ToolRow = { kind: 'toolrow', id: it.id, name: it.tool ?? '도구', summary: it.text }
      if (it.toolId) byTool.set(it.toolId, row)
      rows.push(row)
    } else if (it.kind === 'result') {
      const row = it.toolId ? byTool.get(it.toolId) : undefined
      if (row && !row.result) row.result = it
      else rows.push({ kind: 'toolrow', id: it.id, name: '도구 결과', summary: '', result: it })
    } else rows.push(it as Row)
  }
  return rows
}

function RowView({ r }: { r: Row }): React.JSX.Element {
  switch (r.kind) {
    case 'user':
      return <div className="cc-msg cc-user wt-user">{r.text}</div>
    case 'assistant':
      return (
        <div className="cc-msg cc-assistant">
          <MarkdownText text={r.text} streaming={false} />
        </div>
      )
    case 'error':
      return <div className="cc-msg cc-error">{r.text}</div>
    case 'note':
      return <div className="cc-msg cc-system">{r.text}</div>
    default: {
      const res = r.result
      return (
        <details className={`cc-tool ${res?.isError ? 'error' : 'ok'}`}>
          <summary>
            <span className="cc-tool-icon">
              <Ic icon={Wrench} />
            </span>
            <b>{r.name}</b>
            <span className="cc-tool-sum">{r.summary}</span>
            {res?.isError && <span className="cc-tool-status">실패</span>}
            {!res && <span className="cc-tool-status wt-dim">결과 기다리는 중</span>}
          </summary>
          {res ? (
            <div className="cc-tool-result">
              {res.text || '(빈 결과)'}
              {res.cut && <span className="wt-cut"> (뒷부분은 줄였어요)</span>}
            </div>
          ) : (
            <div className="cc-tool-result dim">아직 결과가 없어요</div>
          )}
        </details>
      )
    }
  }
}

function StateDot({ state }: { state: CcWatchState }): React.JSX.Element {
  return <span className={`wt-dot ${state}`} title={STATE_LABEL[state]} aria-label={STATE_LABEL[state]} />
}

interface Head {
  sessionId: string
  state: CcWatchState
  lastAt: number
  skipped: boolean
  /** the screen moved on to a newer run by itself */
  moved: boolean
}

export function WatchDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const [list, setList] = useState<CcWatchList | null>(null)
  const [listError, setListError] = useState('')
  const [key, setKey] = useState<string | null>(null)
  /** null = follow the newest run */
  const [pick, setPick] = useState<string | null>(null)
  const [items, setItems] = useState<CcWatchItem[]>([])
  const [head, setHead] = useState<Head | null>(null)
  const [readError, setReadError] = useState('')
  /** folder keys in the order they were first seen: the list must not reshuffle each time a run writes */
  const order = useRef<string[]>([])
  const [docs, setDocs] = useState<CcWatchStatus>({})
  const [docsOpen, setDocsOpen] = useState(false) // the "지금" lines above already say the gist
  const [saving, setSaving] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const folder: CcWatchFolder | null = useMemo(() => list?.folders.find((f) => f.key === key) ?? null, [list, key])
  const pollMs = (list?.viewPollSeconds ?? 3) * 1000
  const pollRef = useRef(pollMs)
  pollRef.current = pollMs

  // ---- folder list (and the clock for "3분 전") ----
  const loadList = useCallback(async (): Promise<void> => {
    try {
      const l = await window.hub.invoke('cc:watchList')
      // first load: newest first (as sent). Later: keep each folder's place, new folders go on top.
      const known = new Set(order.current)
      order.current = [...l.folders.filter((f) => !known.has(f.key)).map((f) => f.key), ...order.current]
      const at = new Map(order.current.map((k, i) => [k, i]))
      l.folders.sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0))
      setList(l)
      setListError('')
      setKey((k) => (k && l.folders.some((f) => f.key === k) ? k : (l.folders[0]?.key ?? null)))
    } catch (e) {
      setListError(errMsg(e))
    }
    setNow(Date.now())
  }, [])

  useEffect(() => {
    void loadList()
    const t = setInterval(() => {
      if (!document.hidden) void loadList()
    }, LIST_EVERY_MS)
    return () => clearInterval(t)
  }, [loadList])

  // ---- status / journal files of the chosen folder ----
  const hasDocs = !!folder && (folder.hasStatus || folder.hasJournal)
  useEffect(() => {
    setDocs({})
    if (!key || !hasDocs) return
    let alive = true
    const load = (): void => {
      if (document.hidden) return
      window.hub.invoke('cc:watchStatus', { key }).then(
        (d) => alive && setDocs(d),
        () => undefined
      )
    }
    load()
    const t = setInterval(load, LIST_EVERY_MS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [key, hasDocs])

  // ---- conversation: read on from the last offset while open ----
  useEffect(() => {
    setItems([])
    setHead(null)
    setReadError('')
    if (!key) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let sid: string | undefined = pick ?? undefined
    let offset: number | undefined
    let moved = false
    const again = (ms: number): void => {
      if (alive) timer = setTimeout(() => void run(), ms)
    }
    const run = async (): Promise<void> => {
      if (!alive) return
      if (document.hidden) return again(pollRef.current)
      try {
        const r = await window.hub.invoke('cc:watchRead', { key, ...(sid ? { sessionId: sid } : {}), ...(offset !== undefined ? { offset } : {}) })
        if (!alive) return
        const fresh = offset === undefined || r.reset
        sid = r.sessionId
        offset = r.nextOffset
        setItems((cur) => (fresh ? r.items : r.items.length ? [...cur, ...r.items].slice(-ITEMS_KEEP) : cur))
        const wasMoved = moved
        setHead((h) => ({ sessionId: r.sessionId, state: r.state, lastAt: r.lastAt, skipped: fresh ? r.skipped : (h?.skipped ?? false), moved: wasMoved }))
        setReadError('')
        // following the newest run: once this one is read to its end AND has ended, move on to the newer one.
        // While this one is still going (two runs in one folder write in turns), stay here: jumping to whichever
        // wrote last would flip the screen back and forth. The person is told and can switch (see `other` below).
        if (pick === null && !r.more && r.latestSessionId !== r.sessionId && r.state !== 'running') {
          sid = r.latestSessionId
          offset = undefined
          moved = true
          return again(0)
        }
        again(r.more ? 0 : pollRef.current)
      } catch (e) {
        if (!alive) return
        setReadError(errMsg(e))
        if (pick === null) {
          // the run may have been removed: look for the newest one again
          sid = undefined
          offset = undefined
        }
        again(Math.max(pollRef.current, 5000))
      }
    }
    void run()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [key, pick])

  // ---- stay at the bottom while the person is looking at the bottom ----
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const toBottom = (): void => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(toBottom, [items])
  useEffect(() => {
    // text and pictures drawn late (Markdown, diagrams) change the height after the items arrived
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(toBottom)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    stick.current = true
  }, [key, pick])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const setNotify = async (on: boolean): Promise<void> => {
    if (!folder || saving) return
    setSaving(true)
    try {
      setList(await window.hub.invoke('cc:watchSetNotify', { key: folder.key, on }))
      setListError('')
    } catch (e) {
      setListError(errMsg(e))
    } finally {
      setSaving(false)
    }
  }

  const rows = useMemo(() => toRows(items), [items])
  const state = head?.state ?? folder?.state ?? 'done'
  const shownSession = head?.sessionId ?? folder?.sessionId ?? ''
  // Another run of this folder that wrote within the last few minutes, while the newest run is being followed and
  // the shown one is still going. Taken from the folder list (refreshed every 10 s) with a time window, so the
  // notice neither blinks each time a run writes nor stays for a run that stopped long ago. Whether that run has
  // ended is not known here: the wording only says when it last wrote.
  const other =
    pick === null && state === 'running' && folder
      ? folder.sessions.find((s) => s.id !== shownSession && now - s.lastAt < OTHER_RECENT_MS)
      : undefined

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog wt-dialog" role="dialog" aria-label="자동 실행 보기">
        <div className="cx-head">
          <h2>자동 실행 보기</h2>
          <span className="cx-hint wt-readonly">읽기 전용이에요. 여기서는 바깥 실행을 멈추거나 고칠 수 없어요.</span>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>

        {list && list.folders.length === 0 ? (
          <div className="wt-empty">
            <b>최근 {list.days}일 동안 Claude Code 실행 기록이 없어요.</b>
            <p>
              PowerShell 같은 곳에서 Claude Code(claude)를 실행하면, 그 대화가 여기에 저절로 나타나요. 따로 설정할 것은 없어요.
            </p>
            <small>기록을 찾는 곳: {list.root}</small>
            {listError && <p className="cx-warn">{listError}</p>}
          </div>
        ) : (
          <div className="wt-body">
            <aside className="wt-list" aria-label="폴더 목록">
              {!list && !listError && <div className="wt-dim">찾는 중…</div>}
              {listError && <p className="cx-warn">{listError}</p>}
              {list?.folders.map((f) => (
                <button
                  key={f.key}
                  className={`wt-folder${f.key === key ? ' on' : ''}`}
                  title={f.folder || f.key}
                  onClick={() => {
                    setKey(f.key)
                    setPick(null)
                  }}
                >
                  <StateDot state={f.state} />
                  <span className="wt-folder-main">
                    <span className="wt-folder-name">{f.name}</span>
                    <span className="wt-folder-sub">
                      {STATE_LABEL[f.state]} · {ago(f.lastAt, now)}
                      {f.hubRoom ? ' · AI Hub 방' : ''}
                      {f.notify ? ' · 소식 켬' : ''}
                    </span>
                  </span>
                </button>
              ))}
            </aside>

            <section className="wt-main">
              {folder ? (
                <>
                  <div className="wt-bar">
                    <StateDot state={state} />
                    <span className="wt-bar-name" title={folder.folder || folder.key}>
                      <b>{folder.name}</b>
                      <span className="wt-dim">
                        {' '}
                        {STATE_LABEL[state]} · 마지막 기록 {ago(head?.lastAt ?? folder.lastAt, now)}
                      </span>
                    </span>
                    <select
                      className="cx-input wt-session"
                      aria-label="볼 실행 고르기"
                      title="반복 실행은 회차마다 기록이 따로 생겨요"
                      value={pick ?? ''}
                      onChange={(e) => setPick(e.target.value || null)}
                    >
                      <option value="">최신 실행 따라가기</option>
                      {folder.sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {clock(s.lastAt)} 실행 ({s.id.slice(0, 8)})
                        </option>
                      ))}
                    </select>
                    <label
                      className="wt-notify"
                      title={
                        folder.folder
                          ? '실행이 한 차례 끝났을 때와 오래 멈췄을 때 알려 줘요. 앱이 켜져 있는 동안만 확인해요.'
                          : '이 기록에서 실제 폴더 경로를 찾지 못해서 켤 수 없어요.'
                      }
                    >
                      <input type="checkbox" checked={folder.notify} disabled={saving || !folder.folder} onChange={(e) => void setNotify(e.target.checked)} />
                      소식 받기
                    </label>
                  </div>
                  {folder.hubRoom && (
                    <p className="cx-hint wt-note">
                      가장 최근 실행은 AI Hub 방{folder.roomName ? `(${folder.roomName})` : ''}이 돌린 거예요. 방이 돌린 실행은 방 알림으로 알려 드려서, 소식 받기에서는
                      빼요.
                    </p>
                  )}

                  {!!docs.fields?.length && (
                    <dl className="wt-now" aria-label="지금 하는 일">
                      {docs.fields.map((f, i) => (
                        // by position: a status file may repeat a name
                        <div className="wt-now-row" key={i}>
                          <dt>{FIELD_LABEL[f.key.toLowerCase()] ?? f.key}</dt>
                          <dd title={f.value}>{f.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {hasDocs ? (
                    <details className="wt-docs" open={docsOpen} onToggle={(e) => setDocsOpen((e.target as HTMLDetailsElement).open)}>
                      <summary>상태 파일 · 기록 파일 전체 보기{docs.auto ? ' (폴더에서 저절로 찾았어요)' : ''}</summary>
                      <div className="wt-docs-grid">
                        {(['status', 'journal'] as const).map((k) => {
                          const d = docs[k]
                          if (!d) return null
                          return (
                            <div className="wt-doc" key={k}>
                              <div className="wt-doc-head">
                                <b>{k === 'status' ? '상태' : '기록'}</b>
                                <span className="wt-dim" title={d.path}>
                                  {d.path}
                                  {d.at ? ` · ${ago(d.at, now)}` : ''}
                                  {d.cut ? (k === 'status' ? ' · 앞부분만' : ' · 끝부분만') : ''}
                                </span>
                              </div>
                              {d.error ? <p className="wt-dim">{d.error}</p> : <pre className="wt-doc-text">{d.text || '(빈 파일)'}</pre>}
                            </div>
                          )
                        })}
                      </div>
                    </details>
                  ) : (
                    <details className="wt-docs wt-docs-off">
                      <summary>상태 파일 · 기록 파일도 같이 보려면</summary>
                      <p className="cx-hint">
                        아래 설정 파일의 folders 에 이 폴더와 파일 경로를 적어 주세요. 적지 않아도 대화 보기는 그대로 돼요.
                        <br />
                        <code className="wt-code">{list?.userFile}</code>
                        <br />
                        <code className="wt-code">
                          {`{ "folders": [ { "folder": ${JSON.stringify(folder.folder || 'C:\\내\\폴더')}, "status": "AUTOPILOT\\\\STATE.md", "journal": "AUTOPILOT\\\\JOURNAL.md" } ] }`}
                        </code>
                      </p>
                    </details>
                  )}
                </>
              ) : (
                <div className="wt-dim wt-pad">왼쪽에서 폴더를 골라 주세요.</div>
              )}

              <div
                className="wt-chat"
                ref={scroller}
                onScroll={(e) => {
                  const el = e.currentTarget
                  stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
                }}
              >
                <div className="wt-chat-inner" ref={inner}>
                  {folder && head?.moved && <div className="cc-msg cc-system">새 실행이 시작돼서 그쪽으로 넘어왔어요.</div>}
                  {folder && other && (
                    <div className="cc-msg cc-system">
                      이 폴더의 다른 실행({other.id.slice(0, 8)})도 {ago(other.lastAt, now)}에 기록을 남겼어요. 지금 보는 실행이 끝나면 가장 최근 실행으로
                      저절로 넘어가요.{' '}
                      <button className="cx-btn" onClick={() => setPick(other.id)}>
                        그 실행 보기
                      </button>
                    </div>
                  )}
                  {folder && head?.skipped &&<div className="cc-msg cc-system">기록이 길어서 뒷부분만 보여 드려요.</div>}
                  {rows.map((r) => (
                    <RowView key={r.id} r={r} />
                  ))}
                  {folder && head && rows.length === 0 && !readError && (
                    <div className="wt-dim wt-pad">{state === 'running' ? '아직 보여 줄 대화가 없어요. 곧 나타날 거예요.' : '이 실행에는 보여 줄 대화가 없어요.'}</div>
                  )}
                  {folder && !head && !readError && <div className="wt-dim wt-pad">읽는 중…</div>}
                  {readError && <p className="cx-warn">{readError}</p>}
                  {folder && head && state === 'running' && rows.length > 0 && (
                    <div className="wt-live">
                      <span className="cc-dot" /> 진행 중… 새 내용이 생기면 이어서 보여 드려요.
                    </div>
                  )}
                  {folder && head && state === 'stalled' && (
                    <div className="wt-live stalled">{list?.stallMinutes ?? 15}분 넘게 기록이 늘지 않았어요. 오래 걸리는 작업 중이거나 멈춘 것일 수 있어요.</div>
                  )}
                </div>
              </div>
              {shownSession && <div className="wt-foot wt-dim">실행 기록 {shownSession}</div>}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

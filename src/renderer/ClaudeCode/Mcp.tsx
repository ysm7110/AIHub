// [cc/mcp] 도구 창 (one window, three tabs): [연결] see / add / remove / log in to the MCP servers of Claude Code and
// Codex, [양쪽 비교] (McpSync.tsx), [점검·업데이트] (Health.tsx). Antigravity panes get the last two (no 연결 tab).
// A tab that was shown once stays mounted (hidden) so running updates / adds never restart on a tab change.
// Everything is done by the CLI itself in main (cc:mcp*, src/main/claudeCode/mcp.ts): this screen stores nothing,
// and an add always passes a confirmation step that shows the exact command first.
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CcMcpAddSpec,
  CcMcpEngine,
  CcMcpList,
  CcMcpOp,
  CcMcpPreset,
  CcMcpPreview,
  CcMcpResult,
  CcMcpScope,
  CcMcpServer,
  CcEngine,
  CcHelperEffort,
  CcMcpStatus,
  CcRoom,
  CcSubagentState,
  CcSubagentStatus
} from '../../shared/ipc'
import { SUBAGENT_MODEL_RE, SUBAGENT_ROLE_MAX, SUBAGENT_ROLE_PRESETS } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { Plus, X } from 'lucide-react'
import { Ic } from './icons'
import { ENGINE_NAME } from './labels'
import { useHelperCatalogs } from './models'
import { HelperModelField } from './HelperModelField'
import { HealthPanel } from './Health'
import { McpSyncPanel } from './McpSync'
import '../Settings/settings.css'
import './health.css'

const CLI: Record<CcMcpEngine, string> = { claude: 'Claude Code', codex: 'Codex' }
const KEPT_IN: Record<CcMcpEngine, string> = {
  claude: 'Claude Code 설정에 저장돼요',
  codex: 'Codex 설정에 저장돼요'
}
export type ToolsTab = 'connect' | 'sync' | 'health'
const TABS: { id: ToolsTab; label: string; title: string }[] = [
  { id: 'connect', label: '연결', title: 'AI가 쓸 바깥 도구(MCP) 연결을 보고, 추가하고, 지워요' },
  { id: 'sync', label: '양쪽 비교', title: 'Claude Code·Codex(설정에서 켰다면 Antigravity 도)의 연결을 나란히 비교하고, 빠진 쪽에도 추가해요' },
  { id: 'health', label: '점검·업데이트', title: '프로그램 설치·버전, AI 도구·Unity 업데이트, Serena 설정을 점검해요' }
]
const TOOLS_TITLE = '도구'
const OP_LABEL: Record<CcMcpOp, string> = { add: '추가', remove: '삭제', login: '로그인', logout: '로그아웃' }
const SCOPE_LABEL: Record<CcMcpScope, string> = { user: '모든 프로젝트', project: '이 프로젝트', local: '이 PC의 이 프로젝트만' }
const SCOPES: { value: CcMcpScope; label: string; hint: string }[] = [
  { value: 'user', label: '모든 프로젝트 (user)', hint: '내 PC의 어느 폴더에서든 쓸 수 있어요.' },
  { value: 'project', label: '이 프로젝트 (project, .mcp.json)', hint: '작업 폴더의 .mcp.json 에 적혀서, 폴더를 함께 쓰는 사람도 같이 써요.' },
  { value: 'local', label: '이 PC의 이 프로젝트만 (local)', hint: '이 작업 폴더에서만, 나만 써요.' }
]
type Kind = 'http' | 'stdio' | 'sse'
const KINDS: { value: Kind; label: string }[] = [
  { value: 'http', label: '웹 주소 (HTTP)' },
  { value: 'stdio', label: '내 PC 프로그램 (stdio)' },
  { value: 'sse', label: 'SSE' }
]
const TRANSPORT_LABEL: Record<string, string> = { http: 'HTTP', sse: 'SSE', stdio: '내 PC 프로그램', ws: 'WebSocket', unknown: '' }
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

interface Pair {
  k: string
  v: string
}

interface Busy {
  op: CcMcpOp
  name: string
}

export function McpDialog({
  engine,
  room,
  onClose,
  initialTab
}: {
  /** the pane the button was pressed in (Antigravity: no 연결 tab, it has no MCP list of its own to manage here) */
  engine: CcEngine
  /** the pane's open room: its work folder is "이 프로젝트" */
  room: CcRoom | null
  onClose: () => void
  /** which tab opens first (default: 연결, or 점검·업데이트 in an Antigravity pane) */
  initialTab?: ToolsTab
}): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const connectOn = engine !== 'antigravity'
  const tabs = connectOn ? TABS : TABS.filter((t) => t.id !== 'connect')
  const [tab, setTab] = useState<ToolsTab>(initialTab && tabs.some((t) => t.id === initialTab) ? initialTab : tabs[0].id)
  const [visited, setVisited] = useState<ToolsTab[]>([tab])
  const [syncRev, setSyncRev] = useState(0)
  // an MCP add / remove is running in the 양쪽 비교 tab
  const [syncBusy, setSyncBusy] = useState(false)
  const syncBusyRef = useRef(syncBusy)
  syncBusyRef.current = syncBusy
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const pickTab = (t: ToolsTab): void => {
    setTab(t)
    setVisited((v) => (v.includes(t) ? v : [...v, t]))
  }
  const onTabKey = (e: React.KeyboardEvent): void => {
    const i = tabs.findIndex((t) => t.id === tab)
    let n = -1
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = tabs.length - 1
    if (n < 0) return
    e.preventDefault()
    pickTab(tabs[n].id)
    tabRefs.current[tabs[n].id]?.focus()
  }
  const [eng, setEng] = useState<CcMcpEngine>(engine === 'codex' ? 'codex' : 'claude')
  const [data, setData] = useState<CcMcpList | null>(null)
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [detail, setDetail] = useState<{ name: string; text: string; loading: boolean } | null>(null)
  const [removing, setRemoving] = useState<CcMcpServer | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const roomId = room?.id
  const engRef = useRef(eng)
  engRef.current = eng
  const busyRef = useRef(busy)
  busyRef.current = busy

  const load = useCallback(
    async (refresh: boolean): Promise<void> => {
      if (!connectOn) return
      const want = eng
      setLoading(true)
      try {
        const r = await window.hub.invoke('cc:mcpList', { engine: want, roomId, refresh })
        if (engRef.current === want) setData(r)
      } catch (e) {
        if (engRef.current === want) setData({ engine: want, servers: [], fetchedAt: Date.now(), cwd: '', projectCwd: null, error: errMsg(e) })
      } finally {
        if (engRef.current === want) setLoading(false)
      }
    },
    [eng, roomId, connectOn]
  )

  useEffect(() => {
    setData(null)
    setDetail(null)
    setRemoving(null)
    setAdding(false)
    setError('')
    void load(false)
  }, [load])

  // output lines of the running add / remove / login / logout
  useEffect(
    () =>
      window.hub.on('cc:mcpEvent', (ev) => {
        const b = busyRef.current
        if (!b || ev.engine !== engRef.current || ev.op !== b.op) return
        setLog((l) => [...l.slice(-199), ev.text])
      }),
    []
  )

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || busyRef.current || syncBusyRef.current) return
      // a small window on top that is really shown (one inside a hidden tab doesn't count): Esc closes that one
      // only, by the same rule as a click beside it (so a window that is busy stays)
      const over = [...document.querySelectorAll('.cc-mcp-over')].filter((el) => el.getClientRects().length > 0)
      if (over.length) {
        over[over.length - 1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        return
      }
      onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  /** Run one action, show its output while it runs, then read the list again. */
  const act = async (op: CcMcpOp, name: string, run: () => Promise<CcMcpResult>): Promise<boolean> => {
    if (busyRef.current) return false
    setBusy({ op, name })
    setLog([])
    setError('')
    setNotice('')
    let ok = false
    try {
      const r = await run()
      ok = r.ok
      if (r.cancelled) setNotice(`${OP_LABEL[op]}을(를) 멈췄어요.`)
      else if (!r.ok) setError(r.error || `${OP_LABEL[op]}에 실패했어요.`)
      else setNotice(`${name} ${OP_LABEL[op]} 완료. 실행 중인 대화에는 다음 메시지부터 적용돼요.`)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(null)
    }
    void load(true)
    setSyncRev((n) => n + 1) // the 양쪽 비교 table reads again
    return ok
  }

  const showDetail = async (s: CcMcpServer): Promise<void> => {
    setDetail({ name: s.name, text: '', loading: true })
    try {
      const r = await window.hub.invoke('cc:mcpGet', { engine: eng, name: s.name, roomId })
      setDetail({ name: s.name, text: r.output || r.error || '(내용 없음)', loading: false })
    } catch (e) {
      setDetail({ name: s.name, text: errMsg(e), loading: false })
    }
  }

  const servers = data?.servers ?? []
  // closing the window (Esc, backdrop, 닫기) waits for an MCP change in either tab
  const isBusy = !!busy || syncBusy

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !isBusy && onClose()}>
      <div className="cx-modal cc-dialog cc-mcp cc-tools" role="dialog" aria-label={TOOLS_TITLE}>
        <div className="cx-head">
          <h2>{TOOLS_TITLE}</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" disabled={isBusy} onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-tools-tabs" role="tablist" aria-label="도구 창 구역" onKeyDown={onTabKey}>
          {tabs.map((t) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el
              }}
              id={`cc-tools-tab-${t.id}`}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={t.id === 'connect' || visited.includes(t.id) ? `cc-tools-panel-${t.id}` : undefined}
              // 연결 and 양쪽 비교 both write the MCP settings: no leaving a tab while it is changing them
              disabled={tab !== t.id && (!!busy || syncBusy)}
              tabIndex={tab === t.id ? 0 : -1}
              className={tab === t.id ? 'on' : ''}
              title={t.title}
              onClick={() => pickTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {connectOn && (
        <div className="cc-dialog-body" id="cc-tools-panel-connect" role="tabpanel" aria-labelledby="cc-tools-tab-connect" hidden={tab !== 'connect'}>
          <p className="cc-mcp-intro">
            MCP는 AI가 쓸 수 있는 바깥 도구(예: GitHub, 브라우저, 데이터베이스)를 연결하는 방법이에요. 여기서 추가한 연결은
            터미널의 Claude Code/Codex와도 함께 쓰여요.
          </p>

          <SubagentCard disabled={isBusy} onChanged={() => void load(true)} />

          <div className="cc-mcp-bar">
            <div className="cx-seg" role="tablist" aria-label="어느 프로그램의 연결인지">
              {(['claude', 'codex'] as CcMcpEngine[]).map((e) => (
                <button key={e} role="tab" aria-selected={eng === e} className={eng === e ? 'on' : ''} disabled={isBusy} onClick={() => setEng(e)}>
                  {CLI[e]}
                </button>
              ))}
            </div>
            <span style={{ flex: 1 }} />
            <button className="cx-btn" disabled={loading || isBusy} title="연결 상태를 다시 확인해요" onClick={() => void load(true)}>
              {loading ? '확인 중…' : '새로 고침'}
            </button>
            <button className="cx-btn primary" disabled={isBusy} onClick={() => setAdding((v) => !v)}>
              {adding ? (
                '추가 닫기'
              ) : (
                <>
                  <Ic icon={Plus} />
                  연결 추가
                </>
              )}
            </button>
          </div>

          {busy && (
            <div className="cc-mcp-job" role="status">
              <div className="cc-mcp-job-head">
                <span>
                  {busy.name} {OP_LABEL[busy.op]} 중…
                  {busy.op === 'login' && ' 브라우저 창이 열리면 거기서 로그인을 마쳐 주세요. (최대 2분)'}
                </span>
                <button className="cx-btn" onClick={() => void window.hub.invoke('cc:mcpCancel', { engine: eng })}>
                  멈추기
                </button>
              </div>
              {log.length > 0 && <pre className="cc-mcp-out">{log.join('\n')}</pre>}
            </div>
          )}
          {!busy && notice && <p className="cc-mcp-notice">{notice}</p>}
          {!busy && error && <p className="cx-warn">{error}</p>}
          {!busy && (error || notice) && log.length > 0 && (
            <details className="cc-mcp-more">
              <summary>프로그램이 알려 준 내용 보기</summary>
              <pre className="cc-mcp-out">{log.join('\n')}</pre>
            </details>
          )}

          {adding && (
            <AddForm
              key={eng}
              engine={eng}
              room={room}
              busy={isBusy}
              onAdd={async (spec) => {
                const ok = await act('add', spec.name, () => window.hub.invoke('cc:mcpAdd', spec))
                if (ok) setAdding(false)
                return ok
              }}
            />
          )}

          <div className="cc-mcp-list" aria-busy={loading}>
            {!data && loading && (
              <p className="cx-hint">
                {CLI[eng]} 에 연결 목록을 물어보는 중이에요… {eng === 'claude' && '(연결마다 상태를 확인해서 조금 걸릴 수 있어요)'}
              </p>
            )}
            {data?.error && <p className="cx-warn">{data.error}</p>}
            {data && !data.error && servers.length === 0 && (
              <p className="cx-hint">아직 연결이 없어요. [연결 추가]로 첫 연결을 만들어 보세요.</p>
            )}
            {servers.map((s) => (
              <div key={s.name} className="cc-mcp-row">
                <span className={`cc-mcp-dot ${s.status}`} title={s.statusText} />
                <div className="cc-mcp-main">
                  <div className="cc-mcp-name">
                    <b>{s.name}</b>
                    {TRANSPORT_LABEL[s.transport] && <span className="cc-mcp-tag">{TRANSPORT_LABEL[s.transport]}</span>}
                    {s.scope && <span className="cc-mcp-tag">{SCOPE_LABEL[s.scope]}</span>}
                    {s.builtin && <span className="cc-mcp-tag">기본 제공</span>}
                    <span className={`cc-mcp-status ${s.status}`}>{s.statusText}</span>
                  </div>
                  <div className="cc-mcp-target" title={s.target}>
                    {s.target || '(주소 없음)'}
                  </div>
                </div>
                <div className="cc-mcp-actions">
                  {s.canLogin && wantsLogin(s) && (
                    <button
                      className="cx-btn"
                      disabled={isBusy}
                      onClick={() => void act('login', s.name, () => window.hub.invoke('cc:mcpLogin', { engine: eng, name: s.name, roomId }))}
                    >
                      로그인
                    </button>
                  )}
                  {s.canLogin && wantsLogout(s) && (
                    <button
                      className="cx-btn"
                      disabled={isBusy}
                      title="저장된 로그인 정보를 지워요"
                      onClick={() => void act('logout', s.name, () => window.hub.invoke('cc:mcpLogout', { engine: eng, name: s.name, roomId }))}
                    >
                      로그아웃
                    </button>
                  )}
                  <button className="cx-btn" disabled={isBusy} onClick={() => void showDetail(s)}>
                    자세히
                  </button>
                  {!s.builtin && (
                    <button className="cx-btn danger" disabled={isBusy} onClick={() => setRemoving(s)}>
                      삭제
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <p className="cx-hint">
            비밀 값(토큰, 환경 변수 값)은 이 앱에 저장하지 않아요. {KEPT_IN[eng]}. 화면에는 ••••로 가려서 보여요.
            <br />
            방에서 AI가 연결의 도구를 쓰려고 하면 승인 카드에 <code>mcp__연결이름__도구이름</code> 으로 보여요. 자주 쓰는 도구는 방
            설정의 <b>승인 규칙</b>에서 허용·거절을 미리 정할 수 있어요.
            {eng === 'claude' && data?.projectCwd && (
              <>
                <br />
                지금 보는 목록의 프로젝트 폴더: <code>{data.projectCwd}</code>
              </>
            )}
          </p>
        </div>
        )}
        {visited.includes('sync') && (
          <div className="cc-dialog-body" id="cc-tools-panel-sync" role="tabpanel" aria-labelledby="cc-tools-tab-sync" hidden={tab !== 'sync'}>
            <McpSyncPanel reloadKey={syncRev} onChanged={() => void load(true)} onBusy={setSyncBusy} />
          </div>
        )}
        {visited.includes('health') && (
          <div className="cc-dialog-body" id="cc-tools-panel-health" role="tabpanel" aria-labelledby="cc-tools-tab-health" hidden={tab !== 'health'}>
            <HealthPanel onLeave={onClose} />
          </div>
        )}
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn primary" disabled={isBusy} onClick={onClose}>
            닫기
          </button>
        </div>
      </div>

      {detail && (
        <div className="cx-backdrop cc-mcp-over" onMouseDown={(e) => e.target === e.currentTarget && setDetail(null)}>
          <div className="cx-modal cc-dialog cc-mcp-sub" role="dialog" aria-label="연결 정보">
            <div className="cx-head">
              <h2>{detail.name}</h2>
              <button className="cx-x" aria-label="닫기" title="닫기" onClick={() => setDetail(null)}>
                <Ic icon={X} size="md" />
              </button>
            </div>
            <div className="cc-dialog-body">
              {detail.loading ? <p className="cx-hint">확인 중…</p> : <pre className="cc-mcp-out tall">{detail.text}</pre>}
              <p className="cx-hint">비밀 값은 ••••로 가려져 있어요.</p>
            </div>
          </div>
        </div>
      )}

      {removing && (
        <div className="cx-backdrop cc-mcp-over" onMouseDown={(e) => e.target === e.currentTarget && setRemoving(null)}>
          <div className="cx-modal cc-dialog cc-mcp-sub" role="alertdialog" aria-label="연결 삭제">
            <div className="cx-head">
              <h2>이 연결을 지울까요?</h2>
            </div>
            <div className="cc-dialog-body">
              <dl className="cc-mcp-dl">
                <dt>프로그램</dt>
                <dd>{CLI[eng]}</dd>
                <dt>이름</dt>
                <dd>{removing.name}</dd>
                <dt>주소 / 명령</dt>
                <dd>{removing.target || '-'}</dd>
                {eng === 'claude' && (
                  <>
                    <dt>범위</dt>
                    <dd>{removing.scope ? SCOPE_LABEL[removing.scope] : '저장된 곳에서 지워요'}</dd>
                  </>
                )}
              </dl>
              <p className="cx-hint">
                {CLI[eng]} 설정에서 이 연결이 지워져요. 터미널의 {CLI[eng]} 에서도 함께 사라져요.
                {removing.scope === 'project' && ' 작업 폴더의 .mcp.json 파일이 바뀌어요.'}
              </p>
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" onClick={() => setRemoving(null)}>
                취소
              </button>
              <button
                className="cx-btn danger"
                onClick={() => {
                  const s = removing
                  setRemoving(null)
                  void act('remove', s.name, () =>
                    window.hub.invoke('cc:mcpRemove', { engine: eng, name: s.name, scope: s.scope, roomId })
                  )
                }}
              >
                지우기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const LOGIN_WHEN: CcMcpStatus[] = ['needs-login', 'failed', 'unknown']
const wantsLogin = (s: CcMcpServer): boolean => !s.loggedIn && LOGIN_WHEN.includes(s.status)
const wantsLogout = (s: CcMcpServer): boolean => !s.builtin && (s.loggedIn === true || (s.engine === 'claude' && s.status === 'connected'))

// ---------- 연결 추가 ----------

// ---------- 서로 도우미로 쓰기 (cc:subagent*, src/main/claudeCode/subagents.ts) ----------

const SUB_STATE: Record<CcSubagentState, { text: string; dot: CcMcpStatus }> = {
  ok: { text: '연결됨', dot: 'connected' },
  missing: { text: '연결 안 됨', dot: 'disabled' },
  stale: { text: '다시 연결 필요 (앱 위치가 바뀌었어요)', dot: 'needs-login' },
  unknown: { text: '확인 못 함', dot: 'unknown' }
}

/** The Antigravity helper line: usable only when Antigravity is on, the helper switch is on, agy is found and at
 *  least one of Claude / Codex has the helper connection (ask_antigravity is offered through it). */
function agyRowState(st: CcSubagentStatus): { text: string; dot: CcMcpStatus; detail?: string } {
  if (!st.antigravityOn) return { text: '꺼짐', dot: 'disabled', detail: '설정 > 서비스 > Antigravity 에서 켤 수 있어요.' }
  const a = st.antigravity
  if (!a?.found) return { text: 'agy 를 못 찾음', dot: 'failed', detail: a?.error || 'Antigravity CLI(agy)가 설치돼 있는지 확인해 주세요.' }
  const ver = a.version ? ` · agy ${a.version}` : ''
  if (!st.antigravityHelper) return { text: `도우미 꺼짐${ver}`, dot: 'disabled', detail: '아래 체크 칸을 켜면 쓸 수 있어요.' }
  const via = st.targets.filter((t) => t.state === 'ok').map((t) => CLI[t.engine])
  if (!via.length) {
    // "can't tell" (list failed) is not the same as "not connected"
    if (st.targets.every((t) => t.state === 'unknown')) {
      return { text: `확인 못 함${ver}`, dot: 'unknown', detail: 'Claude Code·Codex 쪽 도우미 연결 상태를 읽지 못했어요. [상태 확인]을 다시 눌러 보세요.' }
    }
    return { text: `준비됨${ver}`, dot: 'needs-login', detail: '위에서 Claude Code 나 Codex 를 먼저 연결해야 불러 쓸 수 있어요.' }
  }
  const where = `${via.join('·')} 에서 부를 수 있어요.`
  const t = a.test
  // green only after a real answer: being installed + wired up doesn't prove the Antigravity login works
  if (t?.ok) return { text: `연결됨${ver}`, dot: 'connected', detail: `${where} ${t.text}` }
  if (t) return { text: `시험 실패${ver}`, dot: 'failed', detail: t.text }
  return { text: `설정됨 · 로그인 미확인${ver}`, dot: 'pending', detail: `${where} [연결 시험]으로 로그인까지 확인할 수 있어요.` }
}

/** Model defaults belong to the helper being called and apply across rooms. */
function HelperModels({
  st,
  disabled,
  onPick
}: {
  st: CcSubagentStatus
  disabled: boolean
  onPick: (helper: CcEngine, model: string, effort: CcHelperEffort) => Promise<boolean>
}): React.JSX.Element {
  const catalogs = useHelperCatalogs()
  const [agy, setAgy] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const showAgy = st.antigravityOn && st.antigravityHelper
  const loadAgy = async (): Promise<void> => {
    setLoading(true)
    setNote('')
    try {
      const result = await window.hub.invoke('cc:models', { engine: 'antigravity' })
      const list = result.models.filter((id) => SUBAGENT_MODEL_RE.test(id))
      setAgy(list)
      setNote(result.error || (list.length ? '' : '선택할 수 있는 Antigravity 모델이 없어요.'))
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="cc-sub-roles">
      <b>도우미 기본 모델과 추론 강도</b>
      <div className="cc-sub-models">
        {(['claude', 'codex'] as const).map((h) => (
          <HelperModelField
            key={h}
            helper={h}
            model={st.models[h]}
            effort={st.efforts[h]}
            catalog={catalogs[h]}
            disabled={disabled}
            onSave={(model, effort) => onPick(h, model, effort)}
          />
        ))}
      </div>
      {showAgy && (
        <div className="cc-sub-role-head">
          <label>
            Antigravity
            <select
              className="cx-select"
              aria-label="Antigravity 도우미 기본 모델"
              value={st.models.antigravity}
              disabled={disabled}
              onChange={(e) => void onPick('antigravity', e.target.value, 'default')}
            >
              <option value="">기본값 (도우미 설정 따름)</option>
              {st.models.antigravity && !agy.includes(st.models.antigravity) && (
                <option value={st.models.antigravity}>{st.models.antigravity} (저장된 값)</option>
              )}
              {agy.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
          <button className="cx-btn" disabled={disabled || loading} onClick={() => void loadAgy()}>
            {loading ? '불러오는 중…' : 'Antigravity 모델 목록 불러오기'}
          </button>
          {note && <span className="cx-warn">{note}</span>}
        </div>
      )}
      <p className="cx-hint">
        선택하면 바로 저장되고 모든 방에서 다음 호출부터 적용돼요. 모델 ID를 직접 입력할 때는 저장을 눌러 주세요.
        자동 검토는 모델을 따로 정하지 않으면 도우미 모델을 쓰고, 추론 강도는 별도로 설정해요.
      </p>
    </div>
  )
}

/** One helper's 용도: quick picks + free text, saved with the button (not on every key). */
function RoleField({
  label,
  value,
  disabled,
  onSave
}: {
  label: string
  value: string
  disabled: boolean
  onSave: (role: string) => Promise<void>
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(value), [value])
  const save = async (text: string): Promise<void> => {
    setSaving(true)
    try {
      await onSave(text.trim())
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="cc-sub-role">
      <div className="cc-sub-role-head">
        <span>{label}</span>
        <span style={{ flex: 1 }} />
        {SUBAGENT_ROLE_PRESETS.map((p) => (
          <button key={p.label} className="cx-btn" disabled={disabled || saving} title={p.text} onClick={() => setDraft(p.text)}>
            {p.label}
          </button>
        ))}
      </div>
      <textarea
        className="cx-input cc-sub-role-text"
        rows={2}
        value={draft}
        maxLength={SUBAGENT_ROLE_MAX}
        disabled={disabled || saving}
        placeholder="예: 코드 리뷰어. 바뀐 코드의 버그와 보안 문제를 찾아 짧게 알려준다. (비우면 일반 도우미)"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="cc-sub-role-head">
        <span style={{ flex: 1 }} />
        {value && (
          <button className="cx-btn" disabled={disabled || saving} onClick={() => void save('')}>
            비우기
          </button>
        )}
        <button className="cx-btn primary" disabled={disabled || saving || draft.trim() === value} onClick={() => void save(draft)}>
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
    </div>
  )
}

function SubagentCard({ disabled, onChanged }: { disabled: boolean; onChanged: () => void }): React.JSX.Element {
  const [st, setSt] = useState<CcSubagentStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<CcMcpEngine | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async (refresh: boolean): Promise<void> => {
    setLoading(true)
    try {
      setSt(await window.hub.invoke('cc:subagentStatus', { refresh }))
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  const [agyBusy, setAgyBusy] = useState(false)
  const setAgy = async (on: boolean): Promise<void> => {
    if (agyBusy) return
    setAgyBusy(true)
    setMsg(null)
    try {
      setSt(await window.hub.invoke('cc:subagentSetAgy', { on }))
      setMsg({
        ok: true,
        text: on
          ? 'Antigravity 도우미를 켰어요. 새로 시작하는 대화부터 ask_antigravity 를 쓸 수 있어요(먼저 위에서 연결돼 있어야 해요).'
          : 'Antigravity 도우미를 껐어요. 바로 부를 수 없게 돼요.'
      })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setAgyBusy(false)
    }
  }

  const [agyTesting, setAgyTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const blocked = disabled || loading || !!busy || agyBusy || agyTesting || saving
  const saveModel = async (helper: CcEngine, model: string, effort: CcHelperEffort): Promise<boolean> => {
    setSaving(true)
    setMsg(null)
    try {
      const next = await window.hub.invoke('cc:subagentSetModel', { helper, model, effort })
      setSt(next)
      const reset = next.efforts[helper] !== effort ||
        (st && st.models[helper] !== model && st.efforts[helper] !== 'default' && effort === 'default')
      const info = reset ? ' 새 모델이 지원하지 않는 추론 강도는 기본값으로 바꿨어요.' : ''
      setMsg({ ok: true, text: `${ENGINE_NAME[helper]} 도우미 설정을 저장했어요.${info}` })
      return true
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
      return false
    } finally {
      setSaving(false)
    }
  }
  const testAgy = async (): Promise<void> => {
    if (agyTesting) return
    setAgyTesting(true)
    setMsg(null)
    try {
      setSt(await window.hub.invoke('cc:subagentTestAgy', undefined))
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setAgyTesting(false)
    }
  }

  const run = async (engine: CcMcpEngine, connect: boolean): Promise<void> => {
    if (busy) return
    setBusy(engine)
    setMsg(null)
    try {
      const r = await window.hub.invoke(connect ? 'cc:subagentConnect' : 'cc:subagentDisconnect', { engine })
      if (r.ok) {
        const extra = r.output && /설정|60초/.test(r.output) ? ` ${r.output.split('\n').pop() ?? ''}` : ''
        setMsg({
          ok: true,
          text: connect
            ? `${CLI[engine]} 에 연결했어요. 새로 시작하는 대화부터 쓸 수 있어요.${extra}`
            : `${CLI[engine]} 에서 해제했어요.`
        })
      } else setMsg({ ok: false, text: r.error || (connect ? '연결하지 못했어요.' : '해제하지 못했어요.') })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(null)
    }
    await load(true)
    onChanged()
  }

  return (
    <div className="cc-mcp-sub">
      <div className="cc-mcp-name">
        <b>서로 도우미로 쓰기</b>
        <span style={{ flex: 1 }} />
        <button className="cx-btn" disabled={blocked} onClick={() => void load(true)}>
          {loading ? '확인 중…' : '상태 확인'}
        </button>
      </div>
      <p className="cx-hint">
        한 AI가 일하다가 다른 AI에게 물어볼 수 있게 해요. 예) Claude 에게 &quot;Codex 한테 이 코드 검토 받아줘&quot;라고 말하면 Claude 가
        Codex 를 불러 답을 받아 와요.
      </p>
      {(['claude', 'codex'] as CcMcpEngine[]).map((e) => {
        const t = st?.targets.find((x) => x.engine === e)
        const state = t ? SUB_STATE[t.state] : null
        const on = t?.state === 'ok' || t?.state === 'stale'
        return (
          <div key={e} className="cc-mcp-row">
            <span className={`cc-mcp-dot ${state?.dot ?? 'unknown'}`} title={state?.text} />
            <div className="cc-mcp-main">
              <div className="cc-mcp-name">
                <b>{CLI[e]}</b>
                <span className="cc-mcp-tag">도우미: {(t?.helpers ?? (e === 'claude' ? ['Codex'] : ['Claude Code'])).join(', ')}</span>
                {state && <span className={`cc-mcp-status ${state.dot}`}>{state.text}</span>}
              </div>
              {t?.error && <div className="cc-mcp-target">{t.error}</div>}
            </div>
            <div className="cc-mcp-actions">
              <button
                className="cx-btn primary"
                disabled={blocked || !st || t?.cliFound === false || t?.state === 'ok'}
                onClick={() => void run(e, true)}
              >
                {busy === e ? '처리 중…' : t?.state === 'stale' ? '다시 연결' : t?.state === 'ok' ? '연결됨' : '연결'}
              </button>
              {on && (
                <button className="cx-btn" disabled={blocked} onClick={() => void run(e, false)}>
                  해제
                </button>
              )}
            </div>
          </div>
        )
      })}
      {st && (() => {
        const a = agyRowState(st)
        return (
          <div className="cc-mcp-row">
            <span className={`cc-mcp-dot ${a.dot}`} title={a.text} />
            <div className="cc-mcp-main">
              <div className="cc-mcp-name">
                <b>Antigravity</b>
                <span className="cc-mcp-tag">Claude·Codex 가 부르는 도우미 (읽기 전용)</span>
                <span className={`cc-mcp-status ${a.dot}`}>{a.text}</span>
              </div>
              {a.detail && <div className="cc-mcp-target">{a.detail}</div>}
            </div>
            {st.antigravityOn && st.antigravity?.found && (
              <div className="cc-mcp-actions">
                <button
                  className="cx-btn"
                  disabled={blocked}
                  title="아주 짧은 읽기 전용 질문을 한 번 보내 봐요 (Antigravity 이용 한도를 조금 써요)"
                  onClick={() => void testAgy()}
                >
                  {agyTesting ? '시험 중…' : '연결 시험'}
                </button>
              </div>
            )}
          </div>
        )
      })()}
      {st && (
        <label className={`cc-perm-opt cc-saver-opt${st.antigravityOn && st.antigravityHelper ? ' on' : ''}`}>
          <input
            type="checkbox"
            checked={st.antigravityOn && st.antigravityHelper}
            disabled={blocked || (!st.antigravityOn && !st.antigravityHelper)}
            onChange={(e) => void setAgy(e.target.checked)}
          />
          <span>
            <b>Antigravity(Google) 도우미도 쓰기 · 읽기 전용</b>
            <small>
              {st.antigravityOn
                ? 'Claude·Codex 가 Antigravity 에게 일을 통째로 맡기고 마지막 답만 받아요. 매번 새로 실행하고(이전 질문을 기억하지 않음), 읽기 전용이라 파일은 읽지만 고치거나 명령을 실행하지 않아요. 내 Antigravity 이용 한도를 써요.'
                : '먼저 설정 화면에서 Antigravity 를 켜야 쓸 수 있어요. 꺼져 있으면 도우미 목록에서도 빠져요.'}
            </small>
          </span>
        </label>
      )}
      {msg && <p role="status" className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</p>}
      {st && <HelperModels st={st} disabled={blocked} onPick={saveModel} />}
      {st && (
        <div className="cc-sub-roles">
          <b>도우미 용도</b>
          <p className="cx-hint">
            각 도우미를 무엇에 쓸지 적어 두면, 부르는 AI 가 그런 일에 도우미를 쓰고 도우미도 그 역할로 답해요. 비워 두면 일반
            도우미예요. 역할은 다음 질문부터, &quot;언제 부를지&quot; 판단은 새로 시작하는 대화부터 바뀌어요.
          </p>
          {(['codex', 'claude'] as CcMcpEngine[]).map((h) => (
            <RoleField
              key={h}
              label={`${CLI[h]} 의 용도 (${CLI[h === 'codex' ? 'claude' : 'codex']} 가 부를 때)`}
              value={st.roles[h]}
              disabled={blocked}
              onSave={async (role) => {
                setSaving(true)
                try {
                  setSt(await window.hub.invoke('cc:subagentSetRole', { helper: h, role }))
                  setMsg({ ok: true, text: `${CLI[h]} 의 용도를 ${role ? '저장' : '비우기'}했어요.` })
                } catch (e) {
                  setMsg({ ok: false, text: errMsg(e) })
                } finally {
                  setSaving(false)
                }
              }}
            />
          ))}
        </div>
      )}
      {st && (
        <p className="cx-hint">
          {st.allowEdits ? '도우미가 파일을 고칠 수 있어요.' : '도우미는 읽기만 해요(파일을 고치지 않아요).'} 한 번에 최대 {st.timeoutMin}분까지
          기다려요.{' '}
          도우미를 부를 때마다 승인 카드가 떠요(Codex 는 Codex 의 승인 방식을 따라요). 바꾸려면 <code>{st.optionsFile}</code> 에{' '}
          <code>{'{"allowEdits": true, "timeoutMin": 15}'}</code> 처럼 적으세요.
        </p>
      )}
    </div>
  )
}

function PairRows({
  rows,
  onChange,
  keyHint,
  valueHint,
  addLabel,
  disabled
}: {
  rows: Pair[]
  onChange: (rows: Pair[]) => void
  keyHint: string
  valueHint: string
  addLabel: string
  disabled: boolean
}): React.JSX.Element {
  const set = (i: number, patch: Partial<Pair>): void => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <div className="cc-mcp-pairs">
      {rows.map((r, i) => (
        <div key={i} className="cc-mcp-pair">
          <input
            className="cx-input"
            placeholder={keyHint}
            value={r.k}
            disabled={disabled}
            spellCheck={false}
            onChange={(e) => set(i, { k: e.target.value })}
          />
          {/* secret: typed as a password, never shown again */}
          <input
            className="cx-input"
            type="password"
            autoComplete="new-password"
            placeholder={valueHint}
            value={r.v}
            disabled={disabled}
            onChange={(e) => set(i, { v: e.target.value })}
          />
          <button className="cc-icon" title="이 줄 지우기" aria-label="이 줄 지우기" disabled={disabled} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <Ic icon={X} size="md" />
          </button>
        </div>
      ))}
      <button className="cx-btn cc-mcp-addrow" disabled={disabled || rows.length >= 16} onClick={() => onChange([...rows, { k: '', v: '' }])}>
        <Ic icon={Plus} />
        {addLabel}
      </button>
    </div>
  )
}

function AddForm({
  engine,
  room,
  busy,
  onAdd
}: {
  engine: CcMcpEngine
  room: CcRoom | null
  busy: boolean
  onAdd: (spec: CcMcpAddSpec) => Promise<boolean>
}): React.JSX.Element {
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Kind>('http')
  const [url, setUrl] = useState('')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [env, setEnv] = useState<Pair[]>([])
  const [headers, setHeaders] = useState<Pair[]>([])
  const [bearerEnv, setBearerEnv] = useState('')
  const [scope, setScope] = useState<CcMcpScope>('user')
  const [json, setJson] = useState('')
  const [presets, setPresets] = useState<CcMcpPreset[]>([])
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<{ spec: CcMcpAddSpec; preview: CcMcpPreview } | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    let alive = true
    window.hub
      .invoke('cc:mcpPresets')
      .then((p) => alive && setPresets(p))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const claude = engine === 'claude'
  const kinds = claude ? KINDS : KINDS.filter((k) => k.value !== 'sse')
  const shownPresets = presets.filter((p) => claude || p.transport !== 'sse')

  /** shortcuts only fill in the form; nothing is added until the user confirms */
  const prefill = (p: CcMcpPreset): void => {
    setMode('form')
    setName(p.name)
    setKind(p.transport)
    setError('')
    if (p.transport === 'stdio') {
      setCommand(p.target)
      setArgsText(p.args.join('\n'))
      setUrl('')
    } else {
      setUrl(p.target)
      setCommand('')
      setArgsText('')
    }
  }

  const buildSpec = (): CcMcpAddSpec => {
    const base = { engine, roomId: room?.id, name: name.trim() }
    if (mode === 'json') {
      // docs often show { "mcpServers": { "<name>": { ... } } }: take the one server inside
      let text = json.trim()
      let n = base.name
      try {
        const o = JSON.parse(text) as { mcpServers?: Record<string, unknown> }
        const inner = o && typeof o === 'object' && o.mcpServers && typeof o.mcpServers === 'object' ? Object.entries(o.mcpServers) : []
        if (inner.length === 1) {
          text = JSON.stringify(inner[0][1])
          if (!n) n = inner[0][0]
        } else if (inner.length > 1) throw new Error('연결이 여러 개 들어 있어요. 하나씩 붙여 넣어 주세요.')
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('연결이')) throw e
        /* not JSON: main explains */
      }
      if (n !== base.name) setName(n)
      return { ...base, name: n, scope, json: text }
    }
    const pairs = (rows: Pair[], sep: string): string[] =>
      rows.filter((r) => r.k.trim() || r.v).map((r) => `${r.k.trim()}${sep}${r.v}`)
    if (kind === 'stdio') {
      return {
        ...base,
        transport: 'stdio',
        command: command.trim(),
        args: argsText.split(/\r?\n/).filter((a) => a.length > 0),
        env: pairs(env, '='),
        ...(claude ? { scope } : {})
      }
    }
    return {
      ...base,
      transport: kind,
      url: url.trim(),
      ...(claude ? { headers: pairs(headers, ': '), scope } : bearerEnv.trim() ? { bearerEnv: bearerEnv.trim() } : {})
    }
  }

  /** Step 1: main validates and returns the exact command; nothing runs yet. */
  const review = async (): Promise<void> => {
    setError('')
    setChecking(true)
    try {
      const spec = buildSpec()
      const preview = await window.hub.invoke('cc:mcpPreview', spec)
      setConfirm({ spec, preview })
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setChecking(false)
    }
  }

  const needRoom = claude && scope !== 'user' && !room
  const nameOk = NAME_RE.test(name.trim())
  const ready =
    !needRoom &&
    (mode === 'json' ? !!json.trim() && (nameOk || !name.trim()) : nameOk && (kind === 'stdio' ? !!command.trim() : !!url.trim()))

  return (
    <div className="cc-mcp-add">
      <div className="cc-mcp-add-head">
        <b>연결 추가 · {CLI[engine]}</b>
        {claude && (
          <div className="cx-seg">
            <button className={mode === 'form' ? 'on' : ''} onClick={() => setMode('form')}>
              칸 채우기
            </button>
            <button className={mode === 'json' ? 'on' : ''} onClick={() => setMode('json')}>
              JSON으로 추가
            </button>
          </div>
        )}
      </div>

      {mode === 'form' && shownPresets.length > 0 && (
        <div className="cc-mcp-presets">
          <span className="cx-hint">자주 쓰는 연결 (누르면 아래 칸만 채워요):</span>
          {shownPresets.map((p) => (
            <button key={p.id} className="cx-btn" title={`${p.description}\n${p.target}${p.install ? `\n준비: ${p.install}` : ''}${p.docs ? `\n안내: ${p.docs}` : ''}`} onClick={() => prefill(p)}>
              {p.label}
            </button>
          ))}
        </div>
      )}

      <label className="cc-field">
        <span>이름 (영문, 숫자, - _ . )</span>
        <input className="cx-input" value={name} maxLength={64} spellCheck={false} placeholder="예: sentry" onChange={(e) => setName(e.target.value)} />
      </label>

      {mode === 'json' ? (
        <label className="cc-field">
          <span>연결 JSON (문서에 나온 것을 그대로 붙여 넣기)</span>
          <textarea
            className="cx-input cc-mcp-json"
            value={json}
            spellCheck={false}
            placeholder={'{ "type": "http", "url": "https://..." }\n또는\n{ "command": "npx", "args": ["-y", "..."] }'}
            onChange={(e) => setJson(e.target.value)}
          />
        </label>
      ) : (
        <>
          <div className="cc-field">
            <span>종류</span>
            <div className="cx-seg">
              {kinds.map((k) => (
                <button key={k.value} className={kind === k.value ? 'on' : ''} onClick={() => setKind(k.value)}>
                  {k.label}
                </button>
              ))}
            </div>
          </div>
          {kind === 'stdio' ? (
            <>
              <label className="cc-field">
                <span>실행할 프로그램</span>
                <input className="cx-input" value={command} spellCheck={false} placeholder="예: npx" onChange={(e) => setCommand(e.target.value)} />
              </label>
              <label className="cc-field">
                <span>인수 (한 줄에 하나씩)</span>
                <textarea
                  className="cx-input cc-mcp-args"
                  value={argsText}
                  spellCheck={false}
                  placeholder={'-y\n패키지이름'}
                  onChange={(e) => setArgsText(e.target.value)}
                />
              </label>
              <div className="cc-field">
                <span>환경 변수 (API 키 같은 값)</span>
                <PairRows rows={env} onChange={setEnv} keyHint="이름 (예: API_KEY)" valueHint="값" addLabel="환경 변수" disabled={busy} />
              </div>
              <p className="cx-warn">이 연결은 내 PC에서 프로그램을 실행해요. 믿을 수 있는 것만 추가하세요.</p>
              {claude && (
                <p className="cx-hint">
                  Windows 에서 npx 로 시작하는 연결이 '연결 실패'로 나오면, 프로그램에 <code>cmd</code> 를 적고 인수 첫 두 줄에{' '}
                  <code>/c</code> 와 <code>npx</code> 를 적어 보세요.
                </p>
              )}
            </>
          ) : (
            <>
              <label className="cc-field">
                <span>주소 (https://…)</span>
                <input className="cx-input" value={url} spellCheck={false} placeholder="예: https://mcp.sentry.dev/mcp" onChange={(e) => setUrl(e.target.value)} />
              </label>
              {claude ? (
                <div className="cc-field">
                  <span>헤더 (토큰이 필요할 때만)</span>
                  <PairRows rows={headers} onChange={setHeaders} keyHint="이름 (예: Authorization)" valueHint="값 (예: Bearer …)" addLabel="헤더" disabled={busy} />
                </div>
              ) : (
                <label className="cc-field">
                  <span>토큰이 들어 있는 환경 변수 이름 (필요할 때만)</span>
                  <input className="cx-input" value={bearerEnv} spellCheck={false} placeholder="예: GITHUB_TOKEN" onChange={(e) => setBearerEnv(e.target.value)} />
                </label>
              )}
            </>
          )}
        </>
      )}

      {claude ? (
        <div className="cc-field">
          <span>범위 (어디서 쓸지)</span>
          {SCOPES.map((s) => {
            const off = s.value !== 'user' && !room
            return (
              <label key={s.value} className={`cc-perm-opt${scope === s.value ? ' on' : ''}${off ? ' off' : ''}`}>
                <input type="radio" name="cc-mcp-scope" checked={scope === s.value} disabled={off} onChange={() => setScope(s.value)} />
                <span>
                  {s.label}
                  <small>
                    {s.hint}
                    {s.value !== 'user' && (room ? ` 폴더: ${room.cwd}` : ' (방을 연 상태에서만 고를 수 있어요)')}
                  </small>
                </span>
              </label>
            )
          })}
        </div>
      ) : (
        <p className="cx-hint">Codex 연결은 내 PC의 모든 프로젝트에서 쓰여요.</p>
      )}

      {error && <p className="cx-warn">{error}</p>}
      <div className="cc-mcp-add-foot">
        <span className="cx-hint">비밀 값은 앱이 아니라 {KEPT_IN[engine].replace('돼요', '되고')}, 다음 화면에서 실행할 명령을 먼저 보여 드려요.</span>
        <button className="cx-btn primary" disabled={!ready || busy || checking} onClick={() => void review()}>
          {checking ? '확인 중…' : '다음: 확인하기'}
        </button>
      </div>

      {confirm && (
        <div className="cx-backdrop cc-mcp-over" onMouseDown={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="cx-modal cc-dialog cc-mcp-sub" role="alertdialog" aria-label="연결 추가 확인">
            <div className="cx-head">
              <h2>이대로 추가할까요?</h2>
            </div>
            <div className="cc-dialog-body">
              <p className="cx-hint">아래 명령을 {CLI[engine]} 에 그대로 실행해요. (비밀 값은 ••••로 가렸어요)</p>
              <pre className="cc-mcp-out">{confirm.preview.command}</pre>
              <dl className="cc-mcp-dl">
                <dt>실행 폴더</dt>
                <dd>{confirm.preview.cwd}</dd>
                <dt>저장되는 곳</dt>
                <dd>{confirm.preview.savedTo}</dd>
              </dl>
              {confirm.preview.stdio && (
                <p className="cx-warn cc-mcp-strong">이 연결은 내 PC에서 프로그램을 실행해요. 믿을 수 있는 것만 추가하세요.</p>
              )}
              {confirm.preview.missing && (
                <p className="cx-warn cc-mcp-strong" role="alert">
                  이 PC에서 '{confirm.preview.missing.command}' 프로그램을 찾지 못했어요. 먼저 설치해야 연결돼요.{' '}
                  {confirm.preview.missing.hint || '설치한 뒤 AI Hub 를 완전히 껐다 켜고 다시 추가해 주세요.'} 지금 추가할 수는 있지만, 설치하기 전에는
                  연결이 바로 끊겨요.
                </p>
              )}
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" onClick={() => setConfirm(null)}>
                취소
              </button>
              <button
                className="cx-btn primary"
                disabled={busy}
                onClick={() => {
                  const spec = confirm.spec
                  setConfirm(null)
                  void onAdd(spec)
                }}
              >
                추가하기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

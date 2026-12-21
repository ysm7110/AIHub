// [cc/toolUpdate] 도구 창 > 점검·업데이트 > AI 도구 업데이트 (Claude Code, Codex, Antigravity): versions, [지금 확인] /
// [지금 업데이트], automatic switches, and 최근 업데이트 소식 cards (summary + [원문 보기]). ToolNewsHost (mounted
// once in AppLayout) opens the same news in a window when a news toast is clicked (cc:toolNewsOpen).
// Main decides every command and URL (cc:toolUpd*, cc:toolNews*); this file only sends ids and switches.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { ToolNews, ToolSdkPlan, ToolSdkUpgrade, ToolUpdId, ToolUpdRecent, ToolUpdTool, ToolUpdView } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { goToRoom } from './nav'
import { upsertRoom, useCc } from './store'
import './health.css'

// loaded only when a summary is shown (the renderer is heavy; ToolNewsHost is mounted at app start)
const RichMarkdown = lazy(() => import('./rich/RichMarkdown').then((m) => ({ default: m.RichMarkdown })))

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

const when = (ms: number | null): string => (ms ? new Date(ms).toLocaleString() : '-')

function useToolView(): {
  v: ToolUpdView | null
  setV: (v: ToolUpdView) => void
  load: () => Promise<void>
  alive: React.MutableRefObject<boolean>
  loadErr: string
} {
  const [v, setV] = useState<ToolUpdView | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const alive = useRef(true)
  const load = useCallback(async (): Promise<void> => {
    try {
      const r = await window.hub.invoke('cc:toolUpdState')
      if (alive.current) setV(r)
    } catch (e) {
      if (alive.current) setLoadErr(errMsg(e))
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])
  return { v, setV, load, alive, loadErr }
}

// ---------- news ----------

function NewsCard({ n, onChange, open }: { n: ToolNews; onChange: (v: ToolUpdView) => void; open?: boolean }): React.JSX.Element {
  const [raw, setRaw] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const redo = async (): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      onChange(await window.hub.invoke('cc:toolNewsSummarize', { id: n.id }))
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  const showRaw = raw || (!n.summary && !!n.notes)
  return (
    <details className="tu-news" open={open}>
      <summary>
        <b>{n.label}</b> {n.from ? `${n.from} → ` : ''}
        {n.to} <span className="hc-note">· {new Date(n.at).toLocaleString()} · {n.byApp ? '앱이 올림' : '바뀐 것을 발견'}</span>
      </summary>
      <div className="tu-news-body">
        {n.versions.length > 1 && <div className="hc-note">포함된 버전: {n.versions.join(', ')}</div>}
        {n.summary && !raw && (
          <div className="tu-summary">
            <Suspense fallback={<div className="tu-plain">{n.summary}</div>}>
              <RichMarkdown text={n.summary} />
            </Suspense>
            <div className="hc-note">작은 AI 가 원문을 요약한 거예요. 정확한 내용은 [원문 보기]로 확인하세요.</div>
          </div>
        )}
        {n.summaryNote && <div className="hc-note">{n.summaryNote}</div>}
        {n.tool === 'antigravity' && <div className="hc-note">Antigravity 가 업데이트됐어요. 변경 내역은 Google 안내를 확인해 주세요.</div>}
        {showRaw && n.notes && <pre className="cc-mcp-out hc-notes">{n.notes}</pre>}
        {err && <div className="cx-warn">{err}</div>}
        <div className="tu-news-actions">
          {n.summary && n.notes && (
            <button className="cx-btn" onClick={() => setRaw((x) => !x)}>
              {raw ? '요약 보기' : '원문 보기'}
            </button>
          )}
          {/* an Antigravity news made before `agy changelog` was read has no notes yet: main reads them on this click */}
          {!n.summary && (n.notes || n.tool === 'antigravity') && (
            <button className="cx-btn" disabled={busy} title="작은 모델(haiku)로 쉬운 한국어 요약을 만들어요 (Claude 사용량을 조금 써요)" onClick={() => void redo()}>
              {busy ? '요약하는 중…' : '쉬운 말로 요약'}
            </button>
          )}
          {n.notesUrl && <span className="hc-note">출처: {n.notesUrl}</span>}
        </div>
      </div>
    </details>
  )
}

function NewsList({ news, onChange, openId }: { news: ToolNews[]; onChange: (v: ToolUpdView) => void; openId?: string }): React.JSX.Element {
  if (!news.length) return <p className="hc-note">아직 업데이트 소식이 없어요. 도구가 새 버전으로 바뀌면 여기에 쉬운 말 요약이 생겨요.</p>
  return (
    <div className="hc-list">
      {news.map((n, i) => (
        <NewsCard key={n.id} n={n} onChange={onChange} open={openId ? n.id === openId : i === 0} />
      ))}
    </div>
  )
}

// ---------- 도구 점검 section ----------

function statusText(t: ToolUpdTool): string {
  if (t.disabled) return '설정에서 꺼져 있어요'
  if (!t.found) return t.current ? `지금 ${t.current} (이번엔 못 찾음)` : '이 PC 에 없거나 아직 확인하지 않았어요'
  if (!t.current) return '버전을 읽지 못했어요'
  return `지금 ${t.current}${t.updateAvailable ? ` · 새 버전 ${t.latest} 있음` : t.latest ? ' · 최신' : ''}`
}

function resultText(t: ToolUpdTool): string {
  const r = t.lastResult
  if (!r) return ''
  const day = new Date(r.at).toLocaleString()
  if (r.kind === 'rollback') return r.ok ? `${t.label} ${r.from} → ${r.to} 로 되돌림 (${day})` : `${t.label} 되돌리기 실패 (${day}): ${r.error}`
  return r.ok ? `${t.label} ${r.from || '?'} → ${r.to} 업데이트함 (${day})` : `${t.label} 업데이트 실패 (${day}): ${r.error}`
}

type Confirm = { kind: 'install' | 'rollback'; tool: ToolUpdTool }

/** the confirm box of [지금 업데이트] / [이전 버전으로 되돌리기] (shared by 도구 점검, the news window and the error card) */
export function ToolConfirm({ c, onCancel, onRun }: { c: Confirm; onCancel: () => void; onRun: () => void }): React.JSX.Element {
  const t = c.tool
  useOverlay(true) // drawn over the whole app (also from a chat error card)
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onCancel()
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [onCancel])
  const install = c.kind === 'install'
  return (
    <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="확인">
        <div className="cx-head">
          <h2>{install ? `${t.label} 를 ${t.latest} 로 올릴까요?` : `${t.label} 를 이전 버전 ${t.rollbackTo} 로 되돌릴까요?`}</h2>
        </div>
        <div className="cc-dialog-body">
          {install && (
            <p className="cx-hint">
              {t.latestAge ? `이 버전은 ${t.latestAge} 됐어요. ` : ''}직접 누르면 기다리지 않고 바로 최신을 설치해요.
              {t.targetNote ? ` (자동 업데이트였다면: ${t.targetNote})` : ''}
            </p>
          )}
          {!install && (
            <p className="cx-hint">
              되돌린 버전({t.current})은 자동 업데이트가 다시 깔지 않고, 더 새 버전이 나오면 그때 올려요.
              {t.id === 'claude' && !t.autoNote && ' Claude Code 자체 자동 업데이트가 켜져 있으면 Claude Code 가 스스로 다시 올릴 수 있어요.'}
            </p>
          )}
          <p className="cx-hint">
            하는 동안(보통 1~2분) Claude Code·Codex 방의 새 작업은 잠시 기다려요. 터미널에서 {t.label} 를 켜 두었다면 닫는 게 안전해요.
          </p>
          <p className="cx-hint">실행할 명령:</p>
          <pre className="cc-mcp-out">{install ? t.command : t.rollbackCommand}</pre>
        </div>
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onCancel}>
            취소
          </button>
          <button className="cx-btn primary" onClick={onRun}>
            실행
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------- [SDK 올리기] (0.8.8) ----------
// Only 'claude' | 'codex' is sent: main picks the folder, the versions and the request (config sdkUpgrade.prompt),
// makes / reuses the Claude room and starts the run there. This side then shows that room.

function SdkConfirm({ p, onCancel, onRun }: { p: ToolSdkPlan; onCancel: () => void; onRun: () => void }): React.JSX.Element {
  useOverlay(true) // drawn over the whole app
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onCancel()
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [onCancel])
  return (
    <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="SDK 올리기 확인">
        <div className="cx-head">
          <h2>{p.label} 연결 부품(SDK)을 올릴까요?</h2>
        </div>
        <div className="cc-dialog-body">
          <p className="cx-hint">
            <b>{p.sdkPackage}</b> {p.from || '(지금 버전 모름)'} → <b>{p.to}</b> (설치된 {p.label} {p.cliVersion}
            {p.sdkCcVersion ? `, 이 SDK 는 Claude Code ${p.sdkCcVersion} 용` : ''})
          </p>
          <p className="cx-hint">
            '{p.roomName}' Claude 방{p.roomExists ? '' : '(새로 만듦)'}에서 진행돼요. 작업 폴더: {p.dir}
          </p>
          <p className="cx-hint">
            방의 AI 가 브랜치 확인(main 이면 {p.branch} 만들기) → SDK 설치 → 타입 검사·짧은 동작 확인 → 커밋 → 설치 파일 만들기 순서로 하고, 문제가
            생기면 멈춰서 알려 줘요. 파일을 바꾸거나 명령을 실행할 때마다 방에 승인 카드가 떠요.
          </p>
          <p className="cx-hint">Claude 사용량(토큰)을 조금 써요. 설치 파일을 만드는 데 몇 분 걸려요.</p>
        </div>
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onCancel}>
            취소
          </button>
          <button className="cx-btn primary" onClick={onRun}>
            방에서 시작
          </button>
        </div>
      </div>
    </div>
  )
}

/** under the sdkWarn line: [SDK 올리기] / [소스 폴더 지정] / why not */
function SdkUpgradeRow({
  tool,
  sdk,
  onView,
  onLeave
}: {
  tool: 'claude' | 'codex'
  sdk: ToolSdkUpgrade
  onView: (v: ToolUpdView) => void
  onLeave?: () => void
}): React.JSX.Element {
  const cc = useCc()
  const [busy, setBusy] = useState<'' | 'plan' | 'start' | 'folder'>('')
  const [plan, setPlan] = useState<ToolSdkPlan | null>(null)
  const [err, setErr] = useState('')
  const [startedId, setStartedId] = useState('')
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    []
  )
  const cancel = useCallback(() => setPlan(null), [])
  const roomId = startedId || sdk.roomId
  const live = roomId ? cc.rooms.find((r) => r.id === roomId) : undefined
  const running = live ? live.running : sdk.running

  const openPlan = async (): Promise<void> => {
    setBusy('plan')
    setErr('')
    try {
      const p = await window.hub.invoke('cc:toolUpdSdkPlan', { tool })
      if (alive.current) setPlan(p)
    } catch (e) {
      if (alive.current) setErr(errMsg(e))
    } finally {
      if (alive.current) setBusy('')
    }
  }
  const start = async (): Promise<void> => {
    setPlan(null)
    setBusy('start')
    setErr('')
    try {
      const { room } = await window.hub.invoke('cc:toolUpdSdkStart', { tool })
      upsertRoom(room)
      if (alive.current) setStartedId(room.id)
      goToRoom(room.id, 'claude')
      onLeave?.()
    } catch (e) {
      if (alive.current) setErr(errMsg(e))
    } finally {
      if (alive.current) setBusy('')
    }
  }
  const pickFolder = async (): Promise<void> => {
    setBusy('folder')
    setErr('')
    try {
      const v = await window.hub.invoke('cc:toolUpdSdkPickFolder')
      if (alive.current) onView(v)
    } catch (e) {
      if (alive.current) setErr(errMsg(e))
    } finally {
      if (alive.current) setBusy('')
    }
  }

  return (
    <div className="tu-news-actions">
      {sdk.ok ? (
        <>
          <span className="hc-note">
            {running ? `'${sdk.roomName}' 방에서 진행 중이에요.` : `[SDK 올리기]를 누르면 '${sdk.roomName}' Claude 방에서 올리고, 진행이 그 방에 보여요.`}
          </span>
          {roomId && running && (
            <button className="cx-btn" onClick={() => (goToRoom(roomId, 'claude'), onLeave?.())}>
              방 보기
            </button>
          )}
          <button className="cx-btn primary" disabled={!!busy || running} onClick={() => void openPlan()}>
            {running ? '진행 중' : busy === 'plan' ? '확인 중…' : busy === 'start' ? '시작하는 중…' : 'SDK 올리기'}
          </button>
        </>
      ) : (
        <>
          <span className="hc-note">{sdk.note}</span>
          {sdk.packaged && (
            <button className="cx-btn" disabled={!!busy} onClick={() => void pickFolder()}>
              {busy === 'folder' ? '고르는 중…' : sdk.needFolder ? '소스 폴더 지정' : '소스 폴더 다시 지정'}
            </button>
          )}
        </>
      )}
      {sdk.ok && sdk.packaged && <span className="hc-note">소스 폴더: {sdk.dir}</span>}
      {err && <div className="cx-warn">{err}</div>}
      {plan && <SdkConfirm p={plan} onCancel={cancel} onRun={() => void start()} />}
    </div>
  )
}

export function ToolUpdateSection({ onLeave }: { onLeave?: () => void } = {}): React.JSX.Element {
  const { v, setV, load, alive, loadErr } = useToolView()
  const [busy, setBusy] = useState<'' | 'check' | 'install' | 'rollback' | 'settings'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string; tool?: ToolUpdId } | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const cancel = useCallback(() => setConfirm(null), [])

  const anyRunning = !!v && v.tools.some((t) => t.running)
  // a scheduled check / update may be going on while the window is open: look again until it ends
  useEffect(() => {
    if (!anyRunning || busy) return
    const t = window.setTimeout(() => void load(), 2000)
    return () => window.clearTimeout(t)
  }, [v, anyRunning, busy, load])

  const call = async (kind: 'check' | 'install' | 'rollback' | 'settings', fn: () => Promise<ToolUpdView>, okText?: string, tool?: ToolUpdId): Promise<void> => {
    setBusy(kind)
    setMsg(null)
    try {
      const r = await fn()
      if (!alive.current) return
      setV(r)
      if (okText) setMsg({ ok: true, text: okText, tool })
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e), tool })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  if (!v) return <p className="cx-hint">{loadErr || 'AI 도구 업데이트 정보를 읽는 중이에요…'}</p>

  const running = !!busy || anyRunning
  const setAuto = (id: ToolUpdId, auto: boolean): void => void call('settings', () => window.hub.invoke('cc:toolUpdSettings', { tool: id, auto }))

  return (
    <div className="hc-list">
      <div className="hc-bar">
        <span className="hc-note">
          {v.enabled ? `${v.intervalHours}시간마다 확인해요. 마지막 확인 뒤 다음 확인: ${when(v.nextCheckAt)}` : '자동 확인이 꺼져 있어요 (설정 파일 enabled).'}
        </span>
        <span style={{ flex: 1 }} />
        <button className="cx-btn" disabled={running} onClick={() => void call('check', () => window.hub.invoke('cc:toolUpdCheck'))}>
          {busy === 'check' || v.tools.some((t) => t.running === 'check') ? '확인 중…' : '지금 확인'}
        </button>
      </div>
      {v.tools.map((t) => {
        const line = resultText(t)
        return (
          <div key={t.id} className="cc-mcp-row">
            <span className={`cc-mcp-dot ${!t.found ? 'unknown' : t.updateAvailable || t.sdkWarn ? 'needs-login' : 'connected'}`} />
            <div className="cc-mcp-main">
              <div className="cc-mcp-name">
                <b>{t.label}</b>
                <span className="cc-mcp-status">{statusText(t)}</span>
              </div>
              {!t.disabled && (
                <label className="cc-unity-toggle">
                  <input type="checkbox" checked={t.auto} disabled={running} onChange={(e) => setAuto(t.id, e.target.checked)} />
                  {t.id === 'antigravity'
                    ? '버전이 바뀌면 소식 알려주기'
                    : '자동 업데이트'}{' '}
                  {t.auto && t.autoNote && t.id !== 'antigravity' ? '· 지금은 새 버전 알림만' : t.auto ? '켜짐' : '꺼짐'}
                </label>
              )}
              {t.id !== 'antigravity' && t.found && (
                <div className="hc-note">
                  {t.canInstall
                    ? t.auto && t.autoNote
                      ? t.autoNote
                      : t.auto
                        ? `새 버전이 있으면 ${t.label} 를 쓰는 작업이 없을 때 알아서 올려요.`
                        : '새 버전이 있으면 여기에 알려만 줘요. [지금 업데이트]를 눌러야 올려요.'
                    : t.installNote}
                  {t.channel && ` (채널: ${t.channel})`}
                </div>
              )}
              {t.autoNote && t.auto && !t.canInstall && <div className="hc-note">{t.autoNote}</div>}
              {t.id === 'antigravity' && !t.disabled && (
                <div className="hc-note">{t.canInstall ? '새 버전이 있어도 앱이 저절로 올리지 않아요. [지금 업데이트]를 눌러야 올려요.' : t.installNote}</div>
              )}
              <div className="hc-note">마지막 확인: {when(t.lastCheckAt)}</div>
              {t.running === 'install' && <div className="cc-mcp-notice">업데이트하는 중이에요… 끝날 때까지 새 작업은 잠시 기다려요.</div>}
              {t.running === 'rollback' && <div className="cc-mcp-notice">되돌리는 중이에요… 끝날 때까지 새 작업은 잠시 기다려요.</div>}
              {t.checkError && <div className="cx-warn">{t.checkError}</div>}
              {t.updateAvailable && t.targetNote && <div className="hc-note">새 버전 {t.latest}: {t.targetNote}</div>}
              {t.waiting && <div className="hc-note">기다리는 중: {t.waiting} 끝나면 올려요.</div>}
              {t.updateAvailable && t.failedToday && t.canInstall && (
                <div className="cx-warn">오늘 업데이트가 실패해서 오늘은 다시 시도하지 않아요. [지금 업데이트]로 직접 해 볼 수 있어요.</div>
              )}
              {msg?.tool === t.id && <div className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</div>}
              {line && <div className={t.lastResult?.ok ? 'cc-mcp-notice' : 'cx-warn'}>{line}</div>}
              {t.rollbackNote && <div className="hc-note">{t.rollbackNote}</div>}
              {t.sdkWarn && <div className="cx-warn">{t.sdkWarn}</div>}
              {t.sdkWarn && t.id !== 'antigravity' && <SdkUpgradeRow tool={t.id} sdk={v.sdkUpgrade} onView={setV} onLeave={onLeave} />}
            </div>
            <div className="cc-mcp-actions">
              {t.updateAvailable && t.canInstall && t.command && (
                <button className="cx-btn primary" disabled={running} onClick={() => setConfirm({ kind: 'install', tool: t })}>
                  {t.running === 'install' || busy === 'install' ? '업데이트 중…' : '지금 업데이트'}
                </button>
              )}
              {t.rollbackTo && (
                <button className="cx-btn" disabled={running} title={`업데이트 전 버전 ${t.rollbackTo} 로 돌아가요`} onClick={() => setConfirm({ kind: 'rollback', tool: t })}>
                  {t.running === 'rollback' || busy === 'rollback' ? '되돌리는 중…' : '이전 버전으로 되돌리기'}
                </button>
              )}
            </div>
          </div>
        )
      })}
      {msg && !msg.tool && <div className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</div>}

      <h4 className="tu-h">최근 업데이트 소식</h4>
      <label className="cc-unity-toggle">
        <input
          type="checkbox"
          checked={v.summarize}
          disabled={running}
          onChange={(e) => {
            const summarize = e.target.checked
            void call('settings', () => window.hub.invoke('cc:toolUpdSettings', { summarize }))
          }}
        />
        쉬운 한국어 요약 {v.summarize ? '켜짐' : '꺼짐'} <span className="hc-note">(작은 모델 {v.summaryModel} 로 요약, Claude 사용량을 조금 써요)</span>
      </label>
      <NewsList news={v.news} onChange={setV} />
      <div className="hc-note">설정 파일: {v.optionsFile}</div>

      {confirm && (
        <ToolConfirm
          c={confirm}
          onCancel={cancel}
          onRun={() => {
            const { kind, tool } = confirm
            setConfirm(null)
            if (kind === 'install') void call('install', () => window.hub.invoke('cc:toolUpdInstall', { tool: tool.id }), undefined, tool.id)
            else void call('rollback', () => window.hub.invoke('cc:toolUpdRollback', { tool: tool.id }), `${tool.label} 를 ${tool.rollbackTo} 로 되돌렸어요.`, tool.id)
          }}
        />
      )}
    </div>
  )
}

// ---------- window opened from a news toast ----------

function NewsWindow({ openId, onClose }: { openId: string; onClose: () => void }): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const { v, setV, loadErr, alive } = useToolView()
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const cancel = useCallback(() => setConfirm(null), [])
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.hc-over2')) onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  const rollback = async (t: ToolUpdTool): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.hub.invoke('cc:toolUpdRollback', { tool: t.id })
      if (alive.current) {
        setV(r)
        setMsg({ ok: true, text: `${t.label} 를 ${t.rollbackTo} 로 되돌렸어요.` })
      }
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e) })
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const pending = v?.tools.filter((t) => t.updateAvailable) ?? []
  const backs = v?.tools.filter((t) => t.rollbackTo) ?? []
  const sdk = v?.tools.filter((t) => t.sdkWarn) ?? []
  return (
    <div className="cx-backdrop cc-mcp-over" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog hc-dialog" role="dialog" aria-label="AI 도구 업데이트 소식">
        <div className="cx-head">
          <h2>AI 도구 업데이트 소식</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="cc-dialog-body">
          {!v && <p className="cx-hint">{loadErr || '읽는 중이에요…'}</p>}
          {pending.map((t) => (
            <p key={t.id} className="cc-mcp-notice">
              {t.label} 새 버전 {t.latest} 있음 (지금 {t.current}
              {t.latestAge ? `, ${t.latestAge}` : ''}). {t.canInstall ? t.targetNote || '[도구] → [점검·업데이트]에서 [지금 업데이트]로 올릴 수 있어요.' : t.installNote}
            </p>
          ))}
          {backs.map((t) => (
            <div key={t.id} className="tu-news-actions">
              <span className="hc-note">
                {t.label} 업데이트 뒤 문제가 있으면 이전 버전 {t.rollbackTo} 로 돌아갈 수 있어요.
              </span>
              <button className="cx-btn" disabled={busy || !!t.running} onClick={() => setConfirm({ kind: 'rollback', tool: t })}>
                {busy ? '되돌리는 중…' : '이전 버전으로 되돌리기'}
              </button>
            </div>
          ))}
          {v &&
            sdk.map((t) => (
              <div key={t.id}>
                <p className="cx-warn">{t.sdkWarn}</p>
                {t.id !== 'antigravity' && <SdkUpgradeRow tool={t.id} sdk={v.sdkUpgrade} onView={setV} onLeave={onClose} />}
              </div>
            ))}
          {msg && <p className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</p>}
          {v && <NewsList news={v.news} onChange={setV} openId={openId || undefined} />}
          <p className="hc-note">버전 확인·자동 업데이트 켜고 끄기는 방 목록 위의 [도구] → [점검·업데이트]에서 해요.</p>
        </div>
      </div>
      {confirm && (
        <ToolConfirm
          c={confirm}
          onCancel={cancel}
          onRun={() => {
            const t = confirm.tool
            setConfirm(null)
            void rollback(t)
          }}
        />
      )}
    </div>
  )
}

/** mounted once (AppLayout): a news toast click opens the news window */
export function ToolNewsHost(): React.JSX.Element | null {
  const [open, setOpen] = useState<{ id: string } | null>(null)
  useEffect(() => window.hub.on('cc:toolNewsOpen', ({ id }) => setOpen({ id: typeof id === 'string' ? id : '' })), [])
  const close = useCallback(() => setOpen(null), [])
  return open ? <NewsWindow key={open.id} openId={open.id} onClose={close} /> : null
}

// ---------- error card: "최근 업데이트 후 생긴 문제일 수 있어요" ----------

/** under the newest error of a Claude Code / Codex room: shown only when main says its tool was updated shortly
 *  before (cc:toolUpdRecent). [되돌리기] goes through the same confirm box. */
export function RecentUpdateHint({ roomId, at }: { roomId: string; at: number }): React.JSX.Element | null {
  const [info, setInfo] = useState<ToolUpdRecent | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const cancel = useCallback(() => setConfirm(null), [])
  useEffect(() => {
    let live = true
    window.hub
      .invoke('cc:toolUpdRecent', { roomId, at })
      .then((r) => live && setInfo(r))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [roomId, at])
  if (!info) return null
  const open = async (): Promise<void> => {
    // the confirm box needs the tool's commands: read them fresh
    try {
      const v = await window.hub.invoke('cc:toolUpdState')
      const t = v.tools.find((x) => x.id === info.tool && x.rollbackTo)
      if (t) setConfirm({ kind: 'rollback', tool: t })
      else setMsg({ ok: false, text: '지금은 되돌릴 수 없어요. [도구] → [점검·업데이트]에서 확인해 주세요.' })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    }
  }
  const run = async (): Promise<void> => {
    setConfirm(null)
    setBusy(true)
    setMsg(null)
    try {
      await window.hub.invoke('cc:toolUpdRollback', { tool: info.tool })
      setMsg({ ok: true, text: `${info.label} 를 ${info.rollbackTo} 로 되돌렸어요. 다시 보내 보세요.` })
      setInfo({ ...info, rollbackTo: '' })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-err-cause tu-recent">
      <span>
        최근 {info.label} 업데이트({info.from ? `${info.from} → ` : ''}
        {info.to}, {new Date(info.at).toLocaleString()}) 후 생긴 문제일 수 있어요.
        {!info.rollbackTo && !msg?.ok && ' [도구] → [점검·업데이트]에서 확인해 주세요.'}
      </span>
      {info.rollbackTo && (
        <button className="cx-btn" disabled={busy} onClick={() => void open()}>
          {busy ? '되돌리는 중…' : `${info.rollbackTo} 로 되돌리기`}
        </button>
      )}
      {msg && <div className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</div>}
      {confirm && <ToolConfirm c={confirm} onCancel={cancel} onRun={() => void run()} />}
    </div>
  )
}

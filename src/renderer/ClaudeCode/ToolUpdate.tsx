// [cc/toolUpdate] 도구 점검 > AI 도구 업데이트 (Claude Code, Codex, Antigravity): versions, [지금 확인] /
// [지금 업데이트], automatic switches, and 최근 업데이트 소식 cards (summary + [원문 보기]). ToolNewsHost (mounted
// once in AppLayout) opens the same news in a window when a news toast is clicked (cc:toolNewsOpen).
// Main decides every command and URL (cc:toolUpd*, cc:toolNews*); this file only sends ids and switches.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { ToolNews, ToolUpdId, ToolUpdTool, ToolUpdView } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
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
        {n.tool === 'antigravity' && <div className="hc-note">Antigravity 가 스스로 업데이트했어요. 변경 내역은 Google 안내를 확인해 주세요.</div>}
        {showRaw && n.notes && <pre className="cc-mcp-out hc-notes">{n.notes}</pre>}
        {err && <div className="cx-warn">{err}</div>}
        <div className="tu-news-actions">
          {n.summary && n.notes && (
            <button className="cx-btn" onClick={() => setRaw((x) => !x)}>
              {raw ? '요약 보기' : '원문 보기'}
            </button>
          )}
          {!n.summary && n.notes && (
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
  if (t.id === 'antigravity') return `지금 ${t.current}`
  return `지금 ${t.current}${t.updateAvailable ? ` · 새 버전 ${t.latest} 있음` : t.latest ? ' · 최신' : ''}`
}

function resultText(t: ToolUpdTool): string {
  const r = t.lastResult
  if (!r) return ''
  const day = new Date(r.at).toLocaleString()
  return r.ok ? `${t.label} ${r.from || '?'} → ${r.to} 업데이트함 (${day})` : `${t.label} 업데이트 실패 (${day}): ${r.error}`
}

export function ToolUpdateSection(): React.JSX.Element {
  const { v, setV, load, alive, loadErr } = useToolView()
  const [busy, setBusy] = useState<'' | 'check' | 'install' | 'settings'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirm, setConfirm] = useState<ToolUpdTool | null>(null)

  const anyRunning = !!v && v.tools.some((t) => t.running)
  // a scheduled check / update may be going on while the window is open: look again until it ends
  useEffect(() => {
    if (!anyRunning || busy) return
    const t = window.setTimeout(() => void load(), 2000)
    return () => window.clearTimeout(t)
  }, [v, anyRunning, busy, load])

  useEffect(() => {
    if (!confirm) return
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setConfirm(null)
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [confirm])

  const call = async (kind: 'check' | 'install' | 'settings', fn: () => Promise<ToolUpdView>, okText?: string): Promise<void> => {
    setBusy(kind)
    setMsg(null)
    try {
      const r = await fn()
      if (!alive.current) return
      setV(r)
      if (okText) setMsg({ ok: true, text: okText })
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e) })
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
            <span className={`cc-mcp-dot ${!t.found ? 'unknown' : t.updateAvailable ? 'needs-login' : 'connected'}`} />
            <div className="cc-mcp-main">
              <div className="cc-mcp-name">
                <b>{t.label}</b>
                <span className="cc-mcp-status">{statusText(t)}</span>
              </div>
              {!t.disabled && (
                <label className="cc-unity-toggle">
                  <input type="checkbox" checked={t.auto} disabled={running} onChange={(e) => setAuto(t.id, e.target.checked)} />
                  {t.id === 'antigravity' ? '버전이 바뀌면 소식 알려주기' : '자동 업데이트'} {t.auto ? '켜짐' : '꺼짐'}
                </label>
              )}
              {t.id !== 'antigravity' && t.found && (
                <div className="hc-note">
                  {t.canInstall
                    ? t.auto
                      ? `새 버전이 있으면 ${t.label} 를 쓰는 작업이 없을 때 알아서 올려요.`
                      : '새 버전이 있으면 여기에 알려만 줘요. [지금 업데이트]를 눌러야 올려요.'
                    : t.installNote}
                </div>
              )}
              {t.id === 'antigravity' && !t.disabled && <div className="hc-note">{t.installNote}</div>}
              <div className="hc-note">마지막 확인: {when(t.lastCheckAt)}</div>
              {t.running === 'install' && <div className="cc-mcp-notice">업데이트하는 중이에요… 끝날 때까지 새 작업은 잠시 기다려요.</div>}
              {t.checkError && <div className="cx-warn">{t.checkError}</div>}
              {t.waiting && <div className="hc-note">기다리는 중: {t.waiting} 끝나면 올려요.</div>}
              {t.updateAvailable && t.failedToday && t.canInstall && (
                <div className="cx-warn">오늘 업데이트가 실패해서 오늘은 다시 시도하지 않아요. [지금 업데이트]로 직접 해 볼 수 있어요.</div>
              )}
              {line && <div className={t.lastResult?.ok ? 'cc-mcp-notice' : 'cx-warn'}>{line}</div>}
            </div>
            <div className="cc-mcp-actions">
              {t.updateAvailable && t.canInstall && (
                <button className="cx-btn primary" disabled={running} onClick={() => setConfirm(t)}>
                  {t.running === 'install' || busy === 'install' ? '업데이트 중…' : '지금 업데이트'}
                </button>
              )}
            </div>
          </div>
        )
      })}
      {msg && <div className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</div>}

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
        <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="확인">
            <div className="cx-head">
              <h2>
                {confirm.label} 를 {confirm.latest} 로 올릴까요?
              </h2>
            </div>
            <div className="cc-dialog-body">
              <p className="cx-hint">
                업데이트하는 동안(보통 1~2분) Claude Code·Codex 방의 새 작업은 잠시 기다려요. 터미널에서 {confirm.label} 를 켜 두었다면 닫는 게 안전해요.
              </p>
              <p className="cx-hint">실행할 명령:</p>
              <pre className="cc-mcp-out">{confirm.command}</pre>
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" onClick={() => setConfirm(null)}>
                취소
              </button>
              <button
                className="cx-btn primary"
                onClick={() => {
                  const id = confirm.id
                  setConfirm(null)
                  void call('install', () => window.hub.invoke('cc:toolUpdInstall', { tool: id }))
                }}
              >
                실행
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------- window opened from a news toast ----------

function NewsWindow({ openId, onClose }: { openId: string; onClose: () => void }): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const { v, setV, loadErr } = useToolView()
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  const pending = v?.tools.filter((t) => t.updateAvailable) ?? []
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
              {t.label} 새 버전 {t.latest} 있음 (지금 {t.current}). {t.canInstall ? '도구 점검 화면에서 [지금 업데이트]로 올릴 수 있어요.' : t.installNote}
            </p>
          ))}
          {v && <NewsList news={v.news} onChange={setV} openId={openId || undefined} />}
          <p className="hc-note">버전 확인·자동 업데이트 켜고 끄기는 Claude Code 탭의 [연결(MCP)] → [도구 점검]에서 해요.</p>
        </div>
      </div>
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

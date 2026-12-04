// [cc/health] 도구 점검: one window that shows whether the tools around Claude Code / Codex really work.
// Programs (installed? version?), MCP on both sides (McpSyncPanel), and Serena projects whose language_servers is
// empty (Serena then looks "connected" but does nothing). Main does all the work (cc:health*, ./health.ts);
// nothing repeats by itself: [다시 점검] reads everything again.
import { useCallback, useEffect, useState } from 'react'
import type { HealthSerena, HealthSerenaFixPreview, HealthSerenaProject, HealthSerenaRun, HealthTools } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { X } from 'lucide-react'
import { Ic } from './icons'
import { McpSyncPanel } from './McpSync'
import { UnityUpdateSection } from './UnityUpdate'
import { ToolUpdateSection } from './ToolUpdate'
import './health.css'

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

const SERENA_STATE: Record<HealthSerenaProject['state'], { text: string; dot: string }> = {
  ok: { text: '정상', dot: 'connected' },
  empty: { text: '언어가 비어 있어요 (Serena 가 코드를 못 찾아요)', dot: 'failed' },
  noKey: { text: 'language_servers 줄이 없어요', dot: 'failed' },
  noFile: { text: '.serena\\project.yml 이 없어요 (이 폴더에서 아직 Serena 를 안 썼어요)', dot: 'unknown' },
  noFolder: { text: '폴더가 없어요', dot: 'unknown' },
  unreadable: { text: 'project.yml 을 읽지 못했어요', dot: 'needs-login' }
}

function ToolsSection({ data, loading }: { data: HealthTools | null; loading: boolean }): React.JSX.Element {
  if (!data) return <p className="cx-hint">{loading ? '프로그램을 찾는 중이에요…' : '아직 점검하지 않았어요.'}</p>
  return (
    <div className="hc-list">
      {data.tools.map((t) => (
        <div key={t.id} className="cc-mcp-row">
          <span className={`cc-mcp-dot ${t.found ? 'connected' : t.disabled ? 'disabled' : 'failed'}`} />
          <div className="cc-mcp-main">
            <div className="cc-mcp-name">
              <b>{t.label}</b>
              <span className={`cc-mcp-status ${t.found ? '' : 'failed'}`}>
                {t.found ? `설치됨${t.version ? ` · ${t.version}` : ''}` : t.disabled ? '꺼짐' : '찾지 못함'}
              </span>
            </div>
            {t.path && (
              <div className="cc-mcp-target" title={t.path}>
                {t.path}
              </div>
            )}
            {t.note && <div className="hc-note">{t.note}</div>}
            {!t.found && !t.disabled && t.hint && <div className="hc-note">{t.hint}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

function SerenaSection({ data, loading, onReload }: { data: HealthSerena | null; loading: boolean; onReload: () => void }): React.JSX.Element {
  const [fix, setFix] = useState<HealthSerenaFixPreview | null>(null)
  const [fixing, setFixing] = useState(false)
  const [running, setRunning] = useState<number | null>(null)
  const [results, setResults] = useState<Record<string, HealthSerenaRun>>({})
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const askFix = async (p: HealthSerenaProject): Promise<void> => {
    setMsg(null)
    try {
      setFix(await window.hub.invoke('cc:healthSerenaFixPreview', { index: p.index }))
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    }
  }

  const doFix = async (f: HealthSerenaFixPreview): Promise<void> => {
    setFixing(true)
    try {
      const r = await window.hub.invoke('cc:healthSerenaFix', { index: f.index, after: f.after })
      setMsg({ ok: r.ok, text: r.message })
      if (r.ok) onReload()
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setFixing(false)
      setFix(null)
    }
  }

  const runCheck = async (p: HealthSerenaProject): Promise<void> => {
    if (running !== null) return
    setRunning(p.index)
    try {
      const r = await window.hub.invoke('cc:healthSerenaRun', { index: p.index })
      setResults((m) => ({ ...m, [p.path]: r }))
    } catch (e) {
      setResults((m) => ({ ...m, [p.path]: { ok: false, summary: errMsg(e), lines: [] } }))
    } finally {
      setRunning(null)
    }
  }

  if (!data) return <p className="cx-hint">{loading ? 'Serena 설정을 읽는 중이에요…' : '아직 점검하지 않았어요.'}</p>
  return (
    <div className="hc-list">
      {!data.found && <p className="cx-hint">Serena 설정 파일이 없어요({data.configFile}). Serena 를 쓰지 않는다면 괜찮아요.</p>}
      {data.found && data.projects.length === 0 && <p className="cx-hint">Serena 에 등록된 프로젝트가 없어요.</p>}
      {data.projects.map((p) => {
        const st = SERENA_STATE[p.state]
        const bad = p.state === 'empty' || p.state === 'noKey'
        const res = results[p.path]
        return (
          <div key={`${p.index}|${p.path}`} className="cc-mcp-row hc-proj">
            <span className={`cc-mcp-dot ${st.dot}`} />
            <div className="cc-mcp-main">
              <div className="cc-mcp-name">
                <b>{p.name}</b>
                <span className={`cc-mcp-status ${bad ? 'failed' : ''}`}>{st.text}</span>
                {p.languages.length > 0 && <span className="cc-mcp-tag">{p.languages.join(', ')}</span>}
              </div>
              <div className="cc-mcp-target" title={p.path}>
                {p.path}
              </div>
              {bad && (
                <div className="hc-note">
                  {p.suggested.length
                    ? `폴더 내용으로 보면 ${p.suggested.join(', ')} 같아요. (${p.reasons.join(' / ')})`
                    : '폴더 내용으로 언어를 짐작하지 못했어요. project.yml 을 직접 고쳐 주세요.'}
                </div>
              )}
              {res && (
                <div className={res.ok ? 'cc-mcp-notice' : 'cx-warn'}>
                  {res.summary}
                  {res.lines.length > 0 && (
                    <details className="cc-mcp-more">
                      <summary>자세히</summary>
                      <pre className="cc-mcp-out">{res.lines.join('\n')}</pre>
                    </details>
                  )}
                </div>
              )}
            </div>
            <div className="cc-mcp-actions">
              {bad && p.suggested.length > 0 && (
                <button className="cx-btn primary" onClick={() => void askFix(p)}>
                  고치기
                </button>
              )}
              {p.state === 'ok' && (
                <button className="cx-btn" disabled={running !== null} title="serena project health-check 를 실행해요 (최대 몇 분)" onClick={() => void runCheck(p)}>
                  {running === p.index ? '점검 중…' : 'Serena 점검 실행'}
                </button>
              )}
            </div>
          </div>
        )
      })}
      {msg && <p className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</p>}

      {fix && (
        <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && !fixing && setFix(null)}>
          <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="Serena 설정 고치기">
            <div className="cx-head">
              <h2>이 한 줄을 바꿀까요?</h2>
            </div>
            <div className="cc-dialog-body">
              <dl className="cc-mcp-dl">
                <dt>파일</dt>
                <dd>{fix.file}</dd>
                <dt>줄</dt>
                <dd>{fix.before ? `${fix.lineNo}번째 줄` : '맨 끝에 한 줄 추가'}</dd>
              </dl>
              {fix.before && <pre className="cc-mcp-out hc-before">- {fix.before}</pre>}
              <pre className="cc-mcp-out hc-after">+ {fix.after}</pre>
              <p className="cx-hint">이유: {fix.reasons.join(' / ')}</p>
              <p className="cx-hint">
                파일의 다른 줄은 그대로 둬요. 첫 번째 언어가 기본 언어예요. 바꾼 뒤에는 Serena 를 쓰는 대화를 새로 시작해야 적용돼요. 언어 서버를 처음
                쓰면 Serena 가 받는 데 시간이 걸릴 수 있어요.
              </p>
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" disabled={fixing} onClick={() => setFix(null)}>
                취소
              </button>
              <button className="cx-btn primary" disabled={fixing} onClick={() => void doFix(fix)}>
                {fixing ? '바꾸는 중…' : '바꾸기'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function HealthDialog({
  onClose,
  onChanged,
  onLeave
}: {
  onClose: () => void
  onChanged?: () => void
  /** [SDK 올리기] moved to a room: close this window and the one under it */
  onLeave?: () => void
}): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const [tools, setTools] = useState<HealthTools | null>(null)
  const [serena, setSerena] = useState<HealthSerena | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [mcpKey, setMcpKey] = useState(0)

  const loadSerena = useCallback(async (): Promise<void> => {
    try {
      setSerena(await window.hub.invoke('cc:healthSerena'))
    } catch (e) {
      setError(errMsg(e))
    }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      await Promise.all([
        window.hub
          .invoke('cc:healthTools')
          .then(setTools)
          .catch((e) => setError(errMsg(e))),
        loadSerena()
      ])
    } finally {
      setLoading(false)
    }
  }, [loadSerena])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.hc-over2')) return
      onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <div className="cx-backdrop cc-mcp-over" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog hc-dialog" role="dialog" aria-label="도구 점검">
        <div className="cx-head">
          <h2>도구 점검</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <div className="hc-bar">
            <span className="cx-hint">
              설치만 되고 실제로는 안 움직이는 도구가 없는지 한 번에 봐요. 저절로 다시 점검하지 않아요.
              {tools && ` (점검: ${new Date(tools.checkedAt).toLocaleTimeString()})`}
            </span>
            <span style={{ flex: 1 }} />
            <button
              className="cx-btn primary"
              disabled={loading}
              onClick={() => {
                void load()
                setMcpKey((k) => k + 1)
              }}
            >
              {loading ? '점검 중…' : '다시 점검'}
            </button>
          </div>
          {error && <p className="cx-warn">{error}</p>}

          <h3 className="hc-h">프로그램</h3>
          <ToolsSection data={tools} loading={loading} />

          <h3 className="hc-h">AI 도구 업데이트</h3>
          <ToolUpdateSection key={`tools-${mcpKey}`} onLeave={onLeave ?? onClose} />

          <h3 className="hc-h">Unity 도구 업데이트</h3>
          <UnityUpdateSection key={`unity-${mcpKey}`} />

          <h3 className="hc-h">MCP 연결 (Claude Code ↔ Codex)</h3>
          <McpSyncPanel key={mcpKey} fresh={mcpKey > 0} onChanged={onChanged} />

          <h3 className="hc-h">Serena 프로젝트</h3>
          <p className="cx-hint">
            Serena 가 &apos;연결됨&apos;이어도 프로젝트의 language_servers 가 비어 있으면 코드를 찾지 못해요. 비었으면 [고치기]로 한 줄만 고칠 수
            있어요.
          </p>
          <SerenaSection data={serena} loading={loading} onReload={() => void loadSerena()} />
        </div>
      </div>
    </div>
  )
}

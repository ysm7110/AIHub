// [cc/mcp] MCP 양쪽 맞추기: Claude Code / Codex MCP lists side by side (by name). A server only one side has gets
// [반대쪽에도 추가]: main builds the add from the source CLI's own config (the renderer sends only { to, name }),
// shows the exact command first, and runs it only after [추가하기]. Secrets are never copied.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CcMcpEngine, McpSyncCompare, McpSyncPreview, McpSyncRow, McpSyncSide } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { X } from 'lucide-react'
import { Ic } from './icons'
import './health.css'

const CLI: Record<CcMcpEngine, string> = { claude: 'Claude Code', codex: 'Codex' }

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

function Cell({ s }: { s?: McpSyncSide }): React.JSX.Element {
  if (!s) return <span className="hc-none">없음</span>
  return (
    <span className="hc-cell" title={s.target}>
      <span className={`cc-mcp-dot ${s.status}`} />
      <span className={`cc-mcp-status ${s.status}`}>{s.statusText}</span>
    </span>
  )
}

/** The compare table (used in 도구 점검 and in its own window from the MCP screen). */
export function McpSyncPanel({ onChanged, fresh = false }: { onChanged?: () => void; fresh?: boolean }): React.JSX.Element {
  const [data, setData] = useState<McpSyncCompare | null>(null)
  const [loading, setLoading] = useState(false)
  const [confirm, setConfirm] = useState<McpSyncPreview | null>(null)
  const [preparing, setPreparing] = useState('')
  const [busy, setBusy] = useState<{ to: CcMcpEngine; name: string } | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy

  const load = useCallback(async (refresh: boolean): Promise<void> => {
    setLoading(true)
    try {
      setData(await window.hub.invoke('cc:mcpSyncCompare', { refresh }))
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(fresh)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load])

  useEffect(
    () =>
      window.hub.on('cc:mcpEvent', (ev) => {
        const b = busyRef.current
        if (!b || ev.engine !== b.to || ev.op !== 'add') return
        setLog((l) => [...l.slice(-199), ev.text])
      }),
    []
  )

  const ask = async (row: McpSyncRow): Promise<void> => {
    if (!row.copyTo || busy || preparing) return
    setMsg(null)
    setPreparing(row.name)
    try {
      setConfirm(await window.hub.invoke('cc:mcpSyncPreview', { to: row.copyTo, name: row.name }))
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setPreparing('')
    }
  }

  const apply = async (p: McpSyncPreview): Promise<void> => {
    setConfirm(null)
    setBusy({ to: p.to, name: p.name })
    setLog([])
    setMsg(null)
    try {
      const r = await window.hub.invoke('cc:mcpSyncApply', { to: p.to, name: p.name })
      if (r.ok) {
        const left = p.secretsLeft.length ? ` 직접 넣어야 하는 값: ${p.secretsLeft.join(', ')}` : ''
        setMsg({ ok: true, text: `${p.name} 을(를) ${CLI[p.to]} 에도 추가했어요. 새로 시작하는 대화부터 쓸 수 있어요.${left}` })
        onChanged?.()
      } else setMsg({ ok: false, text: r.error || '추가하지 못했어요.' })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(null)
    }
    await load(true)
  }

  const rows = data?.rows ?? []
  const onlyOne = rows.filter((r) => r.kind === 'claudeOnly' || r.kind === 'codexOnly').length

  return (
    <div className="hc-sync">
      <div className="hc-bar">
        <span className="cx-hint">
          {data
            ? onlyOne
              ? `한쪽에만 있는 연결이 ${onlyOne}개 있어요.`
              : '두 프로그램의 연결이 같아요.'
            : '두 프로그램에 연결 목록을 물어보는 중이에요… (Claude 는 연결마다 상태를 확인해서 조금 걸려요)'}
        </span>
        <span style={{ flex: 1 }} />
        <button className="cx-btn" disabled={loading || !!busy} onClick={() => void load(true)}>
          {loading ? '확인 중…' : '새로 고침'}
        </button>
      </div>
      {data?.claudeError && <p className="cx-warn">Claude Code: {data.claudeError}</p>}
      {data?.codexError && <p className="cx-warn">Codex: {data.codexError}</p>}
      {rows.length > 0 && (
        <table className="hc-table">
          <thead>
            <tr>
              <th>이름</th>
              <th>Claude Code</th>
              <th>Codex</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className={r.kind === 'app' || r.kind === 'builtin' ? 'dim' : ''}>
                <td>
                  <b>{r.name}</b>
                  {r.kind === 'app' && <span className="cc-mcp-tag">앱이 관리</span>}
                  {r.kind === 'builtin' && <span className="cc-mcp-tag">기본 제공</span>}
                  {r.note && <div className="hc-note">{r.note}</div>}
                </td>
                <td>
                  <Cell s={r.claude} />
                </td>
                <td>
                  <Cell s={r.codex} />
                </td>
                <td className="hc-act">
                  {r.copyTo && (
                    <button className="cx-btn" disabled={!!busy || !!preparing} onClick={() => void ask(r)}>
                      {preparing === r.name ? '확인 중…' : `${CLI[r.copyTo]} 에도 추가`}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && rows.length === 0 && !data.claudeError && !data.codexError && <p className="cx-hint">두 프로그램 모두 연결이 없어요.</p>}
      {busy && (
        <div className="cc-mcp-job" role="status">
          <div className="cc-mcp-job-head">
            <span>
              {busy.name} 을(를) {CLI[busy.to]} 에 추가하는 중…
            </span>
            <button className="cx-btn" onClick={() => void window.hub.invoke('cc:mcpCancel', { engine: busy.to })}>
              멈추기
            </button>
          </div>
          {log.length > 0 && <pre className="cc-mcp-out">{log.join('\n')}</pre>}
        </div>
      )}
      {msg && <p className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</p>}
      <p className="cx-hint">
        이름이 같으면 같은 연결로 봐요. 이 비교는 &apos;모든 프로젝트&apos;용 연결만 봐요(Claude 의 이 프로젝트 전용 연결은 빼요). 토큰 같은 비밀 값은
        옮기지 않아요.
      </p>

      {confirm && (
        <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="반대쪽에도 추가 확인">
            <div className="cx-head">
              <h2>
                {confirm.name} 을(를) {CLI[confirm.to]} 에도 추가할까요?
              </h2>
              <button className="cx-x" aria-label="닫기" title="닫기" onClick={() => setConfirm(null)}>
                <Ic icon={X} size="md" />
              </button>
            </div>
            <div className="cc-dialog-body">
              <p className="cx-hint">아래 명령을 {CLI[confirm.to]} 에 그대로 실행해요. (비밀 값은 ••••로 가렸어요)</p>
              <pre className="cc-mcp-out">{confirm.preview.command}</pre>
              <dl className="cc-mcp-dl">
                <dt>실행 폴더</dt>
                <dd>{confirm.preview.cwd}</dd>
                <dt>저장되는 곳</dt>
                <dd>{confirm.preview.savedTo}</dd>
              </dl>
              {confirm.notes.map((n) => (
                <p key={n} className="cx-hint">
                  {n}
                </p>
              ))}
              {confirm.secretsLeft.length > 0 && (
                <p className="cx-warn">
                  옮기지 않은 비밀 값: <b>{confirm.secretsLeft.join(', ')}</b>. 추가한 뒤 [연결 추가]에서 직접 넣어야 해요.
                </p>
              )}
              {confirm.preview.stdio && <p className="cx-warn cc-mcp-strong">이 연결은 내 PC에서 프로그램을 실행해요. 믿을 수 있는 것만 추가하세요.</p>}
              {confirm.preview.missing && (
                <p className="cx-warn cc-mcp-strong" role="alert">
                  이 PC에서 &apos;{confirm.preview.missing.command}&apos; 프로그램을 찾지 못했어요.{' '}
                  {confirm.preview.missing.hint || '설치한 뒤 AI Hub 를 완전히 껐다 켜고 다시 추가해 주세요.'}
                </p>
              )}
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" onClick={() => setConfirm(null)}>
                취소
              </button>
              <button className="cx-btn primary" disabled={!!busy} onClick={() => void apply(confirm)}>
                추가하기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Own window, opened from the MCP screen. */
export function McpSyncDialog({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }): React.JSX.Element {
  useOverlay(true)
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
      <div className="cx-modal cc-dialog hc-dialog" role="dialog" aria-label="MCP 양쪽 맞추기">
        <div className="cx-head">
          <h2>양쪽 비교 (Claude Code ↔ Codex)</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <McpSyncPanel onChanged={onChanged} />
        </div>
      </div>
    </div>
  )
}

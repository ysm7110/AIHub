// [cc/unity] 도구 점검 > Unity 도구 업데이트: Unity CLI·스킬 자동 업데이트 switch, [지금 확인] / [지금 업데이트],
// last result with [릴리스 노트] / [되돌리기], and Unity projects whose connection package (com.unity.pipeline) is
// older than the newest ([올리기] after a confirm box). Main decides every command (cc:unityUpd*, cc:unityAction).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UnityUpdProject, UnityUpdView } from '../../shared/ipc'

const errMsg = (e: unknown): string =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')

const when = (ms: number | null): string => (ms ? new Date(ms).toLocaleString() : '-')

type Confirm = { kind: 'install' } | { kind: 'rollback' } | { kind: 'upgrade'; project: UnityUpdProject }

export function UnityUpdateSection(): React.JSX.Element {
  const [v, setV] = useState<UnityUpdView | null>(null)
  const [busy, setBusy] = useState<'' | 'check' | 'install' | 'rollback' | 'upgrade' | 'settings'>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [notes, setNotes] = useState<{ version: string; text: string } | null>(null)
  const [notesBusy, setNotesBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [upPath, setUpPath] = useState('')
  const [upgradeOut, setUpgradeOut] = useState<Record<string, { ok: boolean; text: string; output: string }>>({})
  const alive = useRef(true)

  const load = useCallback(async (): Promise<void> => {
    try {
      const r = await window.hub.invoke('cc:unityUpdState')
      if (alive.current) setV(r)
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e) })
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  // a scheduled check / update may be going on while the window is open: look again until it ends
  useEffect(() => {
    if (!v?.running || busy) return
    const t = window.setTimeout(() => void load(), 2000)
    return () => window.clearTimeout(t)
  }, [v, busy, load])

  useEffect(() => {
    if (!confirm && !notes) return
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setConfirm(null)
      setNotes(null)
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [confirm, notes])

  const call = async (
    kind: 'check' | 'install' | 'rollback' | 'settings',
    fn: () => Promise<UnityUpdView>,
    okText?: (r: UnityUpdView) => string
  ): Promise<void> => {
    setBusy(kind)
    setMsg(null)
    try {
      const r = await fn()
      if (!alive.current) return
      setV(r)
      const t = okText?.(r)
      if (t) setMsg({ ok: true, text: t })
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const showNotes = async (): Promise<void> => {
    setNotesBusy(true)
    setMsg(null)
    try {
      const r = await window.hub.invoke('cc:unityUpdChangelog')
      if (alive.current) setNotes(r)
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: errMsg(e) })
    } finally {
      if (alive.current) setNotesBusy(false)
    }
  }

  const upgrade = async (p: UnityUpdProject): Promise<void> => {
    setBusy('upgrade')
    setUpPath(p.projectPath)
    try {
      const r = await window.hub.invoke('cc:unityAction', { roomId: p.roomId, action: 'upgradePipeline' })
      if (alive.current) setUpgradeOut((m) => ({ ...m, [p.projectPath]: { ok: r.ok, text: r.ok ? '올렸어요. 장면을 저장하고 Unity 를 껐다 켜면 새 버전이 적용돼요.' : r.error || '실패했어요.', output: r.output } }))
    } catch (e) {
      if (alive.current) setUpgradeOut((m) => ({ ...m, [p.projectPath]: { ok: false, text: errMsg(e), output: '' } }))
    } finally {
      if (alive.current) setBusy('')
      void load()
    }
  }

  const doConfirm = (c: Confirm): void => {
    setConfirm(null)
    if (c.kind === 'install') void call('install', () => window.hub.invoke('cc:unityUpdInstall'))
    else if (c.kind === 'rollback') void call('rollback', () => window.hub.invoke('cc:unityUpdRollback'))
    else void upgrade(c.project)
  }

  if (!v) return <p className="cx-hint">Unity 업데이트 정보를 읽는 중이에요…</p>

  const running = busy || v.running
  const lr = v.lastResult
  const lastLine = lr ? resultText(lr) : ''
  const outdated = v.projects.filter((p) => p.outdated)

  return (
    <div className="hc-list">
      <div className="cc-mcp-row">
        <span className={`cc-mcp-dot ${!v.cliFound ? 'unknown' : v.updateAvailable ? 'needs-login' : 'connected'}`} />
        <div className="cc-mcp-main">
          <div className="cc-mcp-name">
            <b>Unity CLI·스킬</b>
            <span className="cc-mcp-status">
              {!v.cliFound
                ? 'Unity CLI 가 없어요'
                : v.current
                  ? `지금 ${v.current}${v.updateAvailable ? ` · 새 버전 ${v.latest}${v.latestIsBeta ? ' (베타)' : ''} 있음` : v.latest ? ' · 최신' : ''}`
                  : '아직 확인하지 않았어요'}
            </span>
          </div>
          <label className="cc-unity-toggle">
            <input
              type="checkbox"
              checked={v.auto}
              disabled={!!running}
              onChange={(e) => {
                const auto = e.target.checked
                void call('settings', () => window.hub.invoke('cc:unityUpdSettings', { auto }))
              }}
            />
            Unity CLI·스킬 자동 업데이트 {v.auto ? '켜짐' : '꺼짐'}
          </label>
          <div className="hc-note">
            {v.auto
              ? `${v.intervalHours}시간마다 새 버전을 확인하고, Unity 를 쓰는 작업이 없을 때 알아서 올려요. 올린 뒤 AI 용 Unity 스킬도 맞춰요(직접 고친 스킬은 그대로 둬요).`
              : '새 버전이 있으면 여기에 알려만 줘요. [지금 업데이트]를 눌러야 올려요.'}
            {!v.cliFound && ' 이 PC 에는 Unity CLI 가 없어서 아무것도 하지 않아요. (설치는 Unity 방의 Unity 연결 패널 ① 에서)'}
          </div>
          <div className="hc-note">
            마지막 확인: {when(v.lastCheckAt)}
            {v.auto && v.nextCheckAt ? ` · 다음 확인: ${when(v.nextCheckAt)}` : ''}
          </div>
          {v.running === 'install' && <div className="cc-mcp-notice">업데이트하는 중이에요…</div>}
          {v.checkError && <div className="cx-warn">확인하지 못했어요: {v.checkError}</div>}
          {v.waiting && <div className="hc-note">기다리는 중: {v.waiting} 끝나면 올려요.</div>}
          {v.updateAvailable && v.failedToday && (
            <div className="cx-warn">오늘 업데이트가 실패해서 오늘은 다시 시도하지 않아요. [지금 업데이트]로 직접 해 볼 수 있어요.</div>
          )}
          {v.updateAvailable && v.skipVersion && v.auto && (
            <div className="hc-note">되돌린 버전({v.skipVersion})이라 자동으로 다시 올리지 않아요. [지금 업데이트]로 올릴 수 있어요.</div>
          )}
          {lastLine && <div className={lr?.ok ? 'cc-mcp-notice' : 'cx-warn'}>{lastLine}</div>}
          {lr && lr.skillErrors.length > 0 && <div className="cx-warn">스킬 맞추기 실패: {lr.skillErrors.join(' / ')}</div>}
          {msg && <div className={msg.ok ? 'cc-mcp-notice' : 'cx-warn'}>{msg.text}</div>}
        </div>
        <div className="cc-mcp-actions">
          <button className="cx-btn" disabled={!!running} onClick={() => void call('check', () => window.hub.invoke('cc:unityUpdCheck'))}>
            {busy === 'check' || v.running === 'check' ? '확인 중…' : '지금 확인'}
          </button>
          {v.cliFound && v.updateAvailable && (
            <button className="cx-btn primary" disabled={!!running} onClick={() => setConfirm({ kind: 'install' })}>
              {busy === 'install' || v.running === 'install' ? '업데이트 중…' : '지금 업데이트'}
            </button>
          )}
          {v.cliFound && (v.updateAvailable || (lr?.kind === 'update' && lr.ok)) && (
            <button className="cx-btn" disabled={notesBusy} onClick={() => void showNotes()}>
              {notesBusy ? '받는 중…' : '릴리스 노트'}
            </button>
          )}
          {v.cliFound && lr?.kind === 'update' && lr.ok && (
            <button className="cx-btn" disabled={!!running} title="바로 전 버전으로 되돌려요" onClick={() => setConfirm({ kind: 'rollback' })}>
              {busy === 'rollback' ? '되돌리는 중…' : '되돌리기'}
            </button>
          )}
        </div>
      </div>

      {v.projects.length > 0 && (
        <>
          <div className="hc-note">
            Unity 프로젝트 연결 패키지(com.unity.pipeline){v.pipelineLatest ? ` · 최신 ${v.pipelineLatest}` : ''}. 프로젝트 파일이 바뀌므로 자동으로
            올리지 않아요.
          </div>
          {v.projects.map((p) => {
            const out = upgradeOut[p.projectPath]
            return (
              <div key={p.projectPath} className="cc-mcp-row hc-proj">
                <span className={`cc-mcp-dot ${p.outdated ? 'needs-login' : p.version ? 'connected' : 'unknown'}`} />
                <div className="cc-mcp-main">
                  <div className="cc-mcp-name">
                    <b>{p.roomName}</b>
                    <span className="cc-mcp-status">
                      {!p.version ? '연결 패키지 없음' : p.outdated ? `${p.version} · 새 버전 ${v.pipelineLatest} 있음` : `${p.version} · 최신`}
                    </span>
                  </div>
                  <div className="cc-mcp-target" title={p.projectPath}>
                    {p.projectPath}
                  </div>
                  {out && (
                    <div className={out.ok ? 'cc-mcp-notice' : 'cx-warn'}>
                      {out.text}
                      {out.output && (
                        <details className="cc-mcp-more">
                          <summary>자세히</summary>
                          <pre className="cc-mcp-out">{out.output}</pre>
                        </details>
                      )}
                    </div>
                  )}
                </div>
                <div className="cc-mcp-actions">
                  {p.outdated && v.cliFound && (
                    <button className="cx-btn" disabled={!!running} onClick={() => setConfirm({ kind: 'upgrade', project: p })}>
                      {busy === 'upgrade' && upPath === p.projectPath ? '올리는 중…' : '올리기'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          {outdated.length === 0 && v.pipelineLatest && <div className="hc-note">모든 프로젝트가 최신이에요.</div>}
        </>
      )}

      {confirm && (
        <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="cx-modal cc-dialog hc-sub" role="alertdialog" aria-label="확인">
            <div className="cx-head">
              <h2>
                {confirm.kind === 'install'
                  ? `Unity CLI 를 ${v.latest} 로 올릴까요?`
                  : confirm.kind === 'rollback'
                    ? 'Unity CLI 를 바로 전 버전으로 되돌릴까요?'
                    : `${confirm.project.roomName} 의 연결 패키지를 올릴까요?`}
              </h2>
            </div>
            <div className="cc-dialog-body">
              <p className="cx-hint">
                {confirm.kind === 'install'
                  ? 'Unity CLI 를 새 버전으로 바꾸고, AI 용 Unity 스킬도 맞춰요. 직접 고친 스킬은 그대로 둬요. 이전 버전은 보관돼서 [되돌리기]로 돌아갈 수 있어요.'
                  : confirm.kind === 'rollback'
                    ? '보관해 둔 이전 Unity CLI 로 바꿔요. 스킬은 그대로 둬요. 되돌린 버전은 자동 업데이트가 다시 올리지 않아요.'
                    : '프로젝트의 Packages/manifest.json 이 바뀌어요. git 을 쓴다면 먼저 커밋해 두면 좋아요. 에디터가 열려 있으면 패키지를 다시 불러와요.'}
              </p>
              <p className="cx-hint">실행할 명령:</p>
              <pre className="cc-mcp-out">
                {confirm.kind === 'install' ? v.commands.install : confirm.kind === 'rollback' ? v.commands.rollback : confirm.project.command}
              </pre>
              {confirm.kind === 'install' && (
                <p className="cx-hint">스킬 맞추기: 스킬이 설치된 AI 마다 unity skill sync &lt;AI 이름&gt;</p>
              )}
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn" onClick={() => setConfirm(null)}>
                취소
              </button>
              <button className="cx-btn primary" onClick={() => doConfirm(confirm)}>
                실행
              </button>
            </div>
          </div>
        </div>
      )}

      {notes && (
        <div className="cx-backdrop cc-mcp-over hc-over2" onMouseDown={(e) => e.target === e.currentTarget && setNotes(null)}>
          <div className="cx-modal cc-dialog hc-sub" role="dialog" aria-label="릴리스 노트">
            <div className="cx-head">
              <h2>Unity CLI {notes.version} 릴리스 노트</h2>
            </div>
            <div className="cc-dialog-body">
              <p className="cx-hint">Unity 가 보낸 원문(영어)이에요.</p>
              <pre className="cc-mcp-out hc-notes">{notes.text}</pre>
            </div>
            <div className="cc-dialog-foot">
              <span style={{ flex: 1 }} />
              <button className="cx-btn primary" onClick={() => setNotes(null)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function resultText(r: NonNullable<UnityUpdView['lastResult']>): string {
  const day = new Date(r.at).toLocaleString()
  if (r.kind === 'rollback') return r.ok ? `Unity CLI ${r.from} → ${r.to} 로 되돌림 (${day})` : `되돌리지 못했어요 (${day}): ${r.error}`
  if (!r.ok) return `Unity CLI 업데이트 실패 (${day}): ${r.error}`
  const skills = r.skillClients.length ? (r.skillsChanged ? ` · 스킬 ${r.skillsChanged}개 바뀜` : ' · 스킬은 이미 최신') : ''
  return `Unity CLI ${r.from || '?'} → ${r.to} 업데이트함${skills} (${day})`
}

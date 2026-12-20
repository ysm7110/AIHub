// [cc] Shown when the CLI (claude.exe / codex.exe / agy) cannot be found: install help + manual path setting.
import { useEffect, useState } from 'react'
import type {
  CcAgyInfo,
  CcAgyInstallMode,
  CcAgyInstallPhase,
  CcAgyInstallState,
  CcEngine,
  CcStatus
} from '../../shared/ipc'
import { refreshStatus, setStatus } from './store'

function ClaudeSteps(): React.JSX.Element {
  return (
    <>
      <h3>Claude Code 를 찾지 못했어요</h3>
      <p>이 탭은 내 컴퓨터에 설치된 Claude Code 프로그램(claude.exe)을 사용해요.</p>
      <ol>
        <li>
          PowerShell 을 열고 아래 명령으로 설치해요.
          <pre>irm https://claude.ai/install.ps1 | iex</pre>
        </li>
        <li>
          설치가 끝나면 PowerShell 에서 <code>claude</code> 를 한 번 실행해 로그인해요.
        </li>
        <li>아래 [다시 찾기] 를 누르세요.</li>
      </ol>
      <p className="cc-dim">
        이미 설치했다면 claude.exe 의 전체 경로를 직접 넣어도 돼요. (보통
        <code>C:\Users\내이름\.local\bin\claude.exe</code>)
      </p>
    </>
  )
}

/** PowerShell blocks npm's .ps1 shims by default, so always show the .cmd forms. */
function CodexSteps(): React.JSX.Element {
  return (
    <>
      <h3>Codex 를 찾지 못했어요</h3>
      <p>이 탭은 내 컴퓨터에 설치된 OpenAI Codex 프로그램(codex.exe)을 사용해요. (Node.js 가 필요해요)</p>
      <ol>
        <li>
          PowerShell 을 열고 아래 명령으로 설치해요.
          <pre>npm.cmd install -g @openai/codex</pre>
        </li>
        <li>
          설치가 끝나면 아래 명령으로 ChatGPT 계정에 로그인해요.
          <pre>codex.cmd login</pre>
        </li>
        <li>아래 [다시 찾기] 를 누르세요.</li>
      </ol>
      <p className="cc-dim">
        이미 설치했다면 codex.exe 의 전체 경로를 직접 넣어도 돼요. (codex.cmd 는 안 돼요. 보통
        <code>
          %APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe
        </code>
        )
      </p>
    </>
  )
}

/** Antigravity CLI (agy). Install / sign-in run only when the person presses a button here (or [설치하고 켜기] in
 *  Settings after the terms): main opens ONE visible PowerShell window (src/main/antigravity/install.ts). This
 *  screen only shows main's state line; every text comes from config/antigravity.default.json (cc:agyEnabled). */
function useAgyInstall(on: boolean): {
  info: CcAgyInfo | null
  install: CcAgyInstallState | null
  take: (s: CcAgyInstallState) => void
} {
  const [info, setInfo] = useState<CcAgyInfo | null>(null)
  const [install, setInstall] = useState<CcAgyInstallState | null>(null)
  // an invoke reply may come after a newer event: keep the newest
  const take = (s: CcAgyInstallState): void => setInstall((cur) => (cur && cur.at > s.at ? cur : s))
  useEffect(() => {
    if (!on) return
    let alive = true
    void window.hub
      .invoke('cc:agyEnabled')
      .then((r) => {
        if (!alive) return
        setInfo(r)
        take(r.install)
        // the window ended (agy found) while this pane was not shown: ask the status again now
        if (r.install.phase === 'done') void refreshStatus('antigravity').catch(() => undefined)
      })
      .catch(() => undefined)
    // state line only; a 'done' event re-asks the status in the store (subscribed once there, also while unmounted)
    const off = window.hub.on('cc:agyInstallEvent', take)
    return () => {
      alive = false
      off()
    }
  }, [on])
  return { info, install, take }
}

function AgyState({ info, install }: { info: CcAgyInfo; install: CcAgyInstallState | null }): React.JSX.Element {
  const phase = install?.phase ?? 'idle'
  const t = info.text
  const line =
    phase === 'idle'
      ? t['state.notFound']
      : install?.message ||
        (phase === 'checking'
          ? t['state.checking']
          : phase === 'open'
            ? t[install?.mode === 'login' ? 'state.openLogin' : 'state.open']
            : phase === 'failed'
              ? t['fail.notFound']
              : t['state.done'])
  const tone = phase === 'open' ? 'wait' : phase === 'failed' ? 'error' : ''
  return (
    <>
      <h3>Antigravity 를 찾지 못했어요</h3>
      {line && (
        <p className={`cc-agy-state${tone ? ` ${tone}` : ''}`} role="status">
          {line}
        </p>
      )}
    </>
  )
}

/** One row: the step for this phase first, then [다시 찾기] (the common part). [로그인 창 열기] only after a failure. */
function AgyButtons(p: {
  text: Record<string, string>
  phase: CcAgyInstallPhase
  busy: boolean
  onInstall: () => void
  onLogin: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = p.text
  const wait = p.busy || p.phase === 'checking'
  const install = p.phase === 'failed' ? t['button.reopen'] : p.phase === 'open' ? '' : t['button.openInstall']
  return (
    <div className="cc-row-gap">
      {install && p.phase !== 'checking' && (
        <button className="cx-btn primary" disabled={wait} onClick={p.onInstall}>
          {install}
        </button>
      )}
      {p.phase === 'failed' && t['button.login'] && (
        <button className="cx-btn" disabled={wait} onClick={p.onLogin}>
          {t['button.login']}
        </button>
      )}
      <button className={`cx-btn${p.phase === 'open' ? ' primary' : ''}`} disabled={wait} onClick={p.onRetry}>
        {t['button.recheck'] || '다시 찾기'}
      </button>
    </div>
  )
}

export function NotFound({ status, engine = 'claude' }: { status: CcStatus; engine?: CcEngine }): React.JSX.Element {
  const [path, setPath] = useState(status.configuredPath)
  const [msg, setMsg] = useState(status.error ?? '')
  const [busy, setBusy] = useState(false)
  const isAgy = engine === 'antigravity' && !status.disabled
  const agy = useAgyInstall(isAgy)
  const agyPhase = agy.install?.phase ?? 'idle'

  const startAgy = async (mode: CcAgyInstallMode): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const r = await window.hub.invoke('cc:agyInstall', { mode })
      agy.take(r.state)
      if (!r.ok && r.error) setMsg(r.error)
    } catch (e) {
      setMsg(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const apply = async (p: string): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const s = await window.hub.invoke('cc:setExePath', { path: p.trim(), engine })
      setStatus(engine, s)
      if (!s.found) setMsg(s.error ?? '아직 찾지 못했어요.')
    } catch (e) {
      setMsg(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const retry = async (): Promise<void> => {
    if (status.configuredPath) return apply(status.configuredPath)
    try {
      const s = await refreshStatus(engine)
      if (!s.found) setMsg('아직 찾지 못했어요.')
    } catch (e) {
      setMsg(`확인하지 못했어요: ${String((e as Error)?.message ?? e)}`)
    }
  }

  if (status.disabled) {
    // Antigravity switched off (normally its tab is hidden then): nothing to look for
    return (
      <div className="cc-pane cc-center">
        <div className="cc-welcome cc-notfound">
          <p>{status.error}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="cc-pane cc-center">
      <div className="cc-welcome cc-notfound">
        {engine === 'codex' ? (
          <CodexSteps />
        ) : engine === 'antigravity' ? (
          agy.info ? (
            <AgyState info={agy.info} install={agy.install} />
          ) : (
            <h3>Antigravity 를 찾지 못했어요</h3>
          )
        ) : (
          <ClaudeSteps />
        )}
        <div className="cc-folder-row">
          <input
            className="cx-input"
            value={path}
            placeholder="비워 두면 자동으로 찾아요"
            onChange={(e) => setPath(e.target.value)}
          />
          <button className="cx-btn" disabled={busy} onClick={() => void apply(path)}>
            경로 저장
          </button>
        </div>
        {isAgy && agy.info ? (
          <AgyButtons
            text={agy.info.text}
            phase={agyPhase}
            busy={busy}
            onInstall={() => void startAgy('install')}
            onLogin={() => void startAgy('login')}
            onRetry={() => void retry()}
          />
        ) : (
          <div className="cc-row-gap">
            <button className="cx-btn primary" disabled={busy} onClick={() => void retry()}>
              다시 찾기
            </button>
          </div>
        )}
        {msg && <p className="cx-warn">{msg}</p>}
      </div>
    </div>
  )
}

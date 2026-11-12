// [cc] Shown when the CLI (claude.exe / codex.exe / agy) cannot be found: install help + manual path setting.
import { useState } from 'react'
import type { CcEngine, CcStatus } from '../../shared/ipc'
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

/** Antigravity CLI (agy). Install / login are done by the user in a terminal; the app never runs them. */
function AgySteps(): React.JSX.Element {
  return (
    <>
      <h3>Antigravity 를 찾지 못했어요</h3>
      <p>이 탭은 내 컴퓨터에 설치된 Google Antigravity CLI 프로그램(agy)을 사용해요.</p>
      <ol>
        <li>
          PowerShell 을 열고 아래 명령으로 설치해요.
          <pre>irm https://antigravity.google/cli/install.ps1 | iex</pre>
        </li>
        <li>
          설치가 끝나면 터미널에서 <code>agy</code> 를 한 번 실행해 로그인하세요. (브라우저가 열려요. 로그인이 끝나면
          터미널은 닫아도 돼요)
        </li>
        <li>아래 [다시 찾기] 를 누르세요.</li>
      </ol>
      <p className="cc-dim">
        이미 설치했다면 agy.exe 의 전체 경로를 직접 넣어도 돼요. (보통
        <code>%LOCALAPPDATA%\agy\bin\agy.exe</code>)
      </p>
    </>
  )
}

export function NotFound({ status, engine = 'claude' }: { status: CcStatus; engine?: CcEngine }): React.JSX.Element {
  const [path, setPath] = useState(status.configuredPath)
  const [msg, setMsg] = useState(status.error ?? '')
  const [busy, setBusy] = useState(false)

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
        {engine === 'codex' ? <CodexSteps /> : engine === 'antigravity' ? <AgySteps /> : <ClaudeSteps />}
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
        <div className="cc-row-gap">
          <button className="cx-btn primary" disabled={busy} onClick={() => void retry()}>
            다시 찾기
          </button>
        </div>
        {msg && <p className="cx-warn">{msg}</p>}
      </div>
    </div>
  )
}

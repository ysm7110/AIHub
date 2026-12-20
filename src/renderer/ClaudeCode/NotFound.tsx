// [cc] Shown when the CLI (claude.exe / codex.exe / agy) cannot be found: one state line + the step button + manual
// path + [다시 찾기]. Same shape for the three programs. Install / sign-in run only when the person presses a button
// here (or in Settings > 서비스): main opens ONE visible PowerShell window (src/main/cliSetup/setup.ts). This screen
// sends only { tool, mode } and shows main's state line; every text comes from config/cli-setup.default.json.
import { useEffect, useRef, useState } from 'react'
import type { CcCliMode, CcCliSetupState, CcCliTool, CcEngine, CcStatus } from '../../shared/ipc'
import { refreshStatus, setStatus } from './store'

const errLine = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

/** main's state for this tool + the texts; also which tool holds the one window (busy). */
function useCliSetup(tool: CcCliTool, on: boolean): {
  text: Record<string, string> | null
  state: CcCliSetupState | null
  busy: CcCliTool | null
  take: (s: CcCliSetupState) => void
  reload: (refresh: boolean) => void
} {
  const [text, setText] = useState<Record<string, string> | null>(null)
  const [state, setState] = useState<CcCliSetupState | null>(null)
  const [busy, setBusy] = useState<CcCliTool | null>(null)
  // an invoke reply may come after a newer event: keep the newest
  const take = (s: CcCliSetupState): void => setState((cur) => (cur && cur.at > s.at ? cur : s))
  const alive = useRef(true)

  const reload = (refresh: boolean): void => {
    void window.hub
      .invoke('cc:cliSetupInfo', refresh ? { refresh: true, tool } : undefined)
      .then((r) => {
        if (!alive.current) return
        setText(r.text)
        const s = r.tools[tool]
        setBusy(s.busy)
        take(s)
        // main already found the program while this pane said "not found": ask the status again now
        if (!refresh && (s.status === 'ready' || s.status === 'loginNeeded' || s.status === 'loginUnknown'))
          void refreshStatus(tool).catch(() => undefined)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    if (!on) return
    alive.current = true
    reload(false)
    // state line only; re-asking the status after the window closes is done in the store (subscribed once there)
    const off = window.hub.on('cc:cliSetupEvent', (s) => {
      // one window for all three: every state carries who holds it now (main)
      setBusy(s.busy)
      if (s.tool === tool) take(s)
    })
    return () => {
      alive.current = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, tool])
  return { text, state, busy, take, reload }
}

/** The step button for main's state (null = no button, the state line says what to do). */
function stepButton(s: CcCliSetupState): { key: string; mode: CcCliMode | 'fixPath' } | null {
  if (s.status === 'missing') return { key: 'button.openInstall', mode: 'install' }
  if (s.status !== 'failed') return null // checking / open / off / ready...: the line only
  switch (s.reason) {
    case 'notFound':
    case 'spawn':
      return { key: 'button.reopen', mode: s.mode ?? 'install' }
    case 'needInstall':
      return { key: 'button.install', mode: 'install' }
    case 'badPath':
      return { key: 'button.fixPath', mode: 'fixPath' }
    default:
      // lookup / otherUnknown: [다시 찾기] (always there) is the step; otherInstall: the line only
      return null
  }
}

const fill = (t: string, name: string): string => t.replace(/\{name\}/g, name).replace(/\{error\}/g, '').trim()

export function NotFound({ status, engine = 'claude' }: { status: CcStatus; engine?: CcEngine }): React.JSX.Element {
  const [path, setPath] = useState(status.configuredPath)
  const [msg, setMsg] = useState(status.error ?? '')
  const [busy, setBusy] = useState(false)
  const pathRef = useRef<HTMLInputElement>(null)
  const cli = useCliSetup(engine, !status.disabled)

  const start = async (mode: CcCliMode): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const r = await window.hub.invoke('cc:cliSetup', { tool: engine, mode })
      cli.take(r.state)
      if (!r.ok && r.error && r.error !== r.state.message) setMsg(r.error)
    } catch (e) {
      setMsg(errLine(e))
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
      cli.reload(true) // main's state line for the new path (an old [경로 고치기] goes away)
      if (!s.found) setMsg(s.error ?? cli.text?.['notFound.stillMissing'] ?? '')
    } catch (e) {
      setMsg(errLine(e))
    } finally {
      setBusy(false)
    }
  }

  const retry = async (): Promise<void> => {
    // main's state line too (an old failure / "already open" line goes away)
    cli.reload(true)
    if (status.configuredPath) return apply(status.configuredPath)
    try {
      const s = await refreshStatus(engine)
      if (!s.found) setMsg(cli.text?.['notFound.stillMissing'] ?? '')
    } catch (e) {
      setMsg(`${cli.text?.['notFound.checkFailed'] ?? ''} ${String((e as Error)?.message ?? e)}`.trim())
    }
  }

  if (status.disabled) {
    // Antigravity switched off (normally its tab is hidden then): nothing to look for; turning on is in Settings
    return (
      <div className="cc-pane cc-center">
        <div className="cc-welcome cc-notfound">
          <p>{status.error}</p>
        </div>
      </div>
    )
  }

  const t = cli.text ?? {}
  const name = t[`name.${engine}`] ?? engine
  const s = cli.state
  const line = s ? s.message || (s.status === 'checking' ? fill(t['state.checking'] ?? '', name) : '') : ''
  const tone = s?.status === 'open' ? 'wait' : s?.status === 'failed' ? 'error' : ''
  const step = s ? stepButton(s) : null
  const stepLabel = step ? t[step.key] : ''
  const windowBusy = busy || cli.busy !== null
  const recheckFirst = !step || !stepLabel

  return (
    <div className="cc-pane cc-center">
      <div className="cc-welcome cc-notfound">
        <h3>{name}</h3>
        {line && (
          <p className={`cc-agy-state${tone ? ` ${tone}` : ''}`} role="status">
            {line}
          </p>
        )}
        {step && stepLabel && (
          <div className="cc-row-gap">
            <button
              className="cx-btn primary"
              disabled={step.mode === 'fixPath' ? busy : windowBusy}
              onClick={() => {
                if (step.mode === 'fixPath') {
                  pathRef.current?.focus()
                  pathRef.current?.select()
                } else void start(step.mode)
              }}
            >
              {stepLabel}
            </button>
          </div>
        )}
        <div className="cc-folder-row">
          <input
            ref={pathRef}
            className="cx-input"
            value={path}
            placeholder={t['notFound.pathPlaceholder'] ?? ''}
            onChange={(e) => setPath(e.target.value)}
          />
          <button className="cx-btn" disabled={busy} onClick={() => void apply(path)}>
            {t['button.savePath']}
          </button>
        </div>
        <div className="cc-row-gap">
          <button className={`cx-btn${recheckFirst ? ' primary' : ''}`} disabled={busy} onClick={() => void retry()}>
            {t['button.recheck']}
          </button>
        </div>
        {msg && <p className="cx-warn">{msg}</p>}
      </div>
    </div>
  )
}

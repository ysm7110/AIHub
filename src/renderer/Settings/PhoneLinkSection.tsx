// [phoneLink] Settings > 알림·휴대폰 > "폰에서 방 쓰기". Shows main's state (src/main/phoneLink) and asks it to act.
// Words: config/phone-link.default.json. The register number lives only in this component's state.
import { useCallback, useEffect, useRef, useState } from 'react'
import { EyeOff, QrCode, TriangleAlert } from 'lucide-react'
import qrcode from 'qrcode-generator'
import type { PhoneDevice, PhoneLinkDone, PhoneLinkStatus } from '../../shared/ipc'
import { Fold } from '../ClaudeCode/CommonSettings'
import words from '../../../config/phone-link.default.json'

const T = words.text
const SHOWN_DEVICES = 3

/** Drawn locally as SVG: the text never leaves this window. */
export function QrSvg({ text, label }: { text: string; label: string }): React.JSX.Element {
  const q = qrcode(0, 'M')
  q.addData(text)
  q.make()
  const n = q.getModuleCount()
  const m = 3
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + m} ${y + m}h1v1h-1z`
  return (
    <svg viewBox={`0 0 ${n + m * 2} ${n + m * 2}`} width={200} height={200} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

const when = (at: number): string =>
  new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

interface Props {
  /** held by the parent so that this QR and the ntfy QR are never open together */
  qrOpen: boolean
  onQr: (open: boolean) => void
}

export function PhoneLinkSection({ qrOpen, onQr }: Props): React.JSX.Element | null {
  const [st, setSt] = useState<PhoneLinkStatus | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [plan, setPlan] = useState<{ address: string; account: string } | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      const s = await window.hub.invoke('activity:phoneLinkStatus')
      setSt(s)
      setReadFailed(false)
    } catch {
      setReadFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
    return window.hub.on('activity:phoneLinkChanged', (s) => {
      setSt(s)
      setReadFailed(false)
    })
  }, [load])

  // an old address/account question and an open QR do not survive a state change
  const state = st?.state
  useEffect(() => {
    setPlan(null)
    if (state !== 'open') onQr(false)
  }, [state]) // eslint-disable-line react-hooks/exhaustive-deps

  /** one action at a time; a refusal or a missing handler becomes one line */
  const act = async (fn: () => Promise<PhoneLinkDone>): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      const r = await fn()
      if (!r.ok) setErr(r.error)
      await load()
    } catch {
      setErr(T.actionFailed)
    } finally {
      setBusy(false)
    }
  }

  const look = (): Promise<void> =>
    act(async () => {
      const r = await window.hub.invoke('activity:phoneLinkLook')
      if (!r.ok) return r
      setPlan({ address: r.address, account: r.account })
      return { ok: true }
    })

  const turnOn = (p: { address: string; account: string }): Promise<void> => {
    setPlan(null)
    return act(() => window.hub.invoke('activity:phoneLinkOn', p))
  }
  const turnOff = (): Promise<void> => act(() => window.hub.invoke('activity:phoneLinkOff'))

  const connectButton = (label: string): React.JSX.Element => (
    <button className="cx-btn primary" disabled={busy || !!plan} onClick={() => void look()}>
      {busy && !plan ? T.looking : label}
    </button>
  )
  const offButton = (
    <button className="cx-btn danger" disabled={busy} onClick={() => void turnOff()}>
      {T.off}
    </button>
  )

  const kick = (d: PhoneDevice): void => {
    const q = T.kickConfirm.replace('{name}', d.name) + (d.synced ? `\n\n${T.kickConfirmSynced}` : '')
    if (window.confirm(q)) void act(() => window.hub.invoke('activity:phoneLinkKick', { id: d.id }))
  }
  const setUnasked = (on: boolean): void => {
    if (on && !window.confirm(T.unaskedConfirm)) return
    void act(() => window.hub.invoke('activity:phoneLinkUnasked', { on }))
  }

  // nothing until the first answer, so a build without this feature (team) never flashes it
  if ((!st && !readFailed) || (st && !st.available)) return null

  return (
    <div className="cx-pl">
      <h3>{T.title}</h3>
      <p className="cx-hint">{T.intro}</p>

      {readFailed && (
        <div className="cx-row">
          <span className="grow cx-warn" role="alert">
            {T.readFailed}
          </span>
          <button className="cx-btn cx-small" onClick={() => void load()}>
            {T.reload}
          </button>
        </div>
      )}

      {st && (
        <>
          {st.state === 'off' && (
            <>
              {st.why && <p className="cx-hint cx-pl-break">{st.why}</p>}
              <div className="cx-actions">{connectButton(T.connect)}</div>
            </>
          )}

          {st.state === 'opening' && (
            <div className="cx-row">
              <span className="grow" role="status">
                {T.opening}
                {st.why && <p className="cx-hint">{st.why}</p>}
              </span>
              {offButton}
            </div>
          )}

          {st.state === 'failed' && (
            <div className="cx-row">
              <span className="grow cx-pl-break" role="alert">
                <span className="cx-pl-bad">
                  <TriangleAlert size={14} strokeWidth={1.75} aria-hidden /> {T.failed}
                </span>
                {st.why && <p className="cx-hint">{st.why}</p>}
              </span>
              {connectButton(T.reconnect)}
              {offButton}
            </div>
          )}

          {plan && (
            <div className="cx-form" role="group" aria-label={T.confirmTitle}>
              <strong>{T.confirmTitle}</strong>
              <dl className="cx-pl-plan">
                <dt>{T.confirmAddress}</dt>
                <dd>{plan.address}</dd>
                <dt>{T.confirmAccount}</dt>
                <dd>{plan.account}</dd>
              </dl>
              <span className="cx-hint">{T.confirmNote}</span>
              <div className="cx-actions">
                <button className="cx-btn primary" disabled={busy} onClick={() => void turnOn(plan)}>
                  {T.confirmYes}
                </button>
                <button className="cx-btn" onClick={() => setPlan(null)}>
                  {T.cancel}
                </button>
              </div>
            </div>
          )}

          {st.state === 'open' && (
            <>
              <div className="cx-row">
                <span className="grow cx-pl-break">
                  <span className="cx-pl-good">{T.open}</span> {st.address}
                  {st.why && <p className="cx-hint">{st.why}</p>}
                </span>
                <button className="cx-btn cx-small" disabled={!st.address} aria-expanded={qrOpen} onClick={() => onQr(!qrOpen)}>
                  {qrOpen ? <EyeOff size={14} strokeWidth={1.75} aria-hidden /> : <QrCode size={14} strokeWidth={1.75} aria-hidden />}
                  {qrOpen ? T.qrHide : T.qrShow}
                </button>
              </div>
              {qrOpen && st.address && (
                <div className="cx-pl-qr">
                  <QrSvg text={st.address} label={T.qrLabel} />
                  <p className="cx-hint">{T.qrNote}</p>
                </div>
              )}
              <RegisterCode status={st} />
            </>
          )}

          {/* while off too, so a lost phone can be removed without opening the entrance */}
          {(st.state === 'open' || st.state === 'failed' || (st.state === 'off' && st.devices.length > 0)) && (
            <Devices devices={st.devices} busy={busy} onKick={kick} />
          )}

          {st.state === 'open' && (
            <>
              <div className="cx-row">
                <label className="cx-check grow">
                  <input type="checkbox" checked={st.unasked} disabled={busy} onChange={(e) => setUnasked(e.target.checked)} />
                  <span>
                    {T.unasked}
                    <p className="cx-hint">{T.unaskedHint}</p>
                  </span>
                </label>
              </div>
              <div className="cx-pl-end">{offButton}</div>
            </>
          )}

          {err && err !== st.why && (
            <p className="cx-warn cx-pl-break" role="alert">
              {err}
            </p>
          )}

          {(st.state === 'off' || st.state === 'failed') && <Steps id="cx-pl-prep" label={T.prepLabel} tip={T.prepTip} items={words.prep} />}
          {st.state !== 'off' && <Steps id="cx-pl-leave" label={T.leaveLabel} tip={T.leaveTip} items={words.leave} />}
        </>
      )}
    </div>
  )
}

function Steps({ id, label, tip, items }: { id: string; label: string; tip: string; items: string[] }): React.JSX.Element {
  return (
    <Fold id={id} label={label} tip={tip}>
      <ol className="cx-hint cx-pl-steps">
        {items.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </Fold>
  )
}

/** [등록 번호 만들기]: the number is kept only here and dropped when it runs out, is used, or the screen closes. */
function RegisterCode({ status }: { status: PhoneLinkStatus }): React.JSX.Element {
  const [code, setCode] = useState<{ code: string; until: number } | null>(null)
  const [now, setNow] = useState(Date.now)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (!code) return
    const tick = (): void => {
      const t = Date.now()
      if (t >= code.until) setCode(null)
      else setNow(t)
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [code])

  // a later status that no longer names this number = used, given up or replaced.
  // Runs on a new status only: the one held when the number arrives may be older than the number.
  useEffect(() => {
    setCode((c) => (c && status.codeUntil !== c.until ? null : c))
  }, [status])

  const make = async (): Promise<void> => {
    setBusy(true)
    setErr('')
    setCode(null)
    try {
      const r = await window.hub.invoke('activity:phoneLinkCode')
      if (!alive.current) return
      if (r.ok) {
        setNow(Date.now())
        setCode({ code: r.code, until: r.until })
      } else setErr(r.error)
    } catch {
      if (alive.current) setErr(T.actionFailed)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return (
    <>
      <div className="cx-row">
        <span className="grow cx-hint">{T.codeHint}</span>
        <button className="cx-btn" disabled={busy} onClick={() => void make()}>
          {code ? T.codeRemake : T.codeMake}
        </button>
      </div>
      {code && (
        <div className="cx-pl-code">
          <strong>{code.code}</strong>
          <span className="cx-hint">{T.codeLeft.replace('{time}', clock(code.until - now))}</span>
        </div>
      )}
      {err && (
        <p className="cx-warn cx-pl-break" role="alert">
          {err}
        </p>
      )}
    </>
  )
}

function Devices({ devices, busy, onKick }: { devices: PhoneDevice[]; busy: boolean; onKick: (d: PhoneDevice) => void }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const rest = devices.length - SHOWN_DEVICES
  return (
    <>
      <p className="cx-pl-sub">{T.devices}</p>
      {devices.length === 0 && <p className="cx-hint">{T.noDevices}</p>}
      {(all ? devices : devices.slice(0, SHOWN_DEVICES)).map((d) => (
        <div className="cx-row" key={d.id}>
          <span className="grow cx-pl-break">
            {d.name}
            <p className="cx-hint">
              {d.lastUsedAt ? T.lastUsed.replace('{time}', when(d.lastUsedAt)) : T.neverUsed}
              {d.synced ? ` · ${T.synced}` : ''}
            </p>
          </span>
          <button className="cx-btn cx-small danger" disabled={busy} onClick={() => onKick(d)}>
            {T.kick}
          </button>
        </div>
      ))}
      {rest > 0 && (
        <button className="cx-btn cx-small cx-pl-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? T.less : T.more.replace('{count}', String(rest))}
        </button>
      )}
    </>
  )
}

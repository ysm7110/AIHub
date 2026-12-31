// [phone] 들어가기: one button on a phone that is registered. The first time: 번호 -> 기기 이름 -> 본인 확인.
import { useState } from 'react'
import type { PhoneAuthStart, PhoneState } from '../../shared/phoneApi'
import { canConfirm, codeOf, confirmMe, finishRegister, makeKey, messageOf, startRegister } from './api'
import { fill } from './core'
import text from './text.json'

const t = text.login
const NAME_MAX = 40

const defaultName = (): string =>
  /iPhone|iPad/.test(navigator.userAgent) ? t.nameDefault.iphone : /Android/.test(navigator.userAgent) ? t.nameDefault.android : t.nameDefault.other

interface Props {
  ended: boolean
  hasDevices: boolean
  onIn: () => void
}

export function Login({ ended, hasDevices, onIn }: Props): React.JSX.Element {
  const [step, setStep] = useState<'enter' | 'code' | 'name'>(hasDevices ? 'enter' : 'code')
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaultName)
  const [begun, setBegun] = useState<PhoneAuthStart | null>(null)
  const [key, setKey] = useState<unknown>(null)
  /** a registration was sent: it may have worked although no answer came */
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [bad, setBad] = useState(canConfirm() ? '' : t.unsupported)

  const attempt = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setBad('')
    setNote('')
    try {
      await work()
    } catch (e) {
      setBad(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const entered = (s: PhoneState): void => {
    if (s.loggedIn) return onIn()
    setStep('enter')
    setNote(t.registered)
  }
  const goto = (s: typeof step): void => {
    setStep(s)
    setBad(canConfirm() ? '' : t.unsupported)
    setNote('')
    setBegun(null)
    setKey(null)
  }

  const enter = (): Promise<void> =>
    attempt(async () => {
      const s = await confirmMe()
      if (s.loggedIn) onIn()
      else setBad(text.failed)
    })
  const next = (): Promise<void> =>
    attempt(async () => {
      setBegun(await startRegister(code.replace(/[\s-]/g, '')))
      setKey(null)
      setStep('name')
    })
  const register = (): Promise<void> =>
    attempt(async () => {
      if (!begun) return
      let response = key
      if (!response) {
        response = await makeKey(begun)
        setKey(response)
      }
      setSent(true)
      try {
        entered(await finishRegister({ id: begun.id, response, name: name.trim() }))
      } catch (e) {
        // refused: that number is used up. No answer: the same button tries the same key again.
        if (codeOf(e) !== 'offline') {
          setStep('code')
          setCode('')
          setKey(null)
          setBegun(null)
        }
        throw e
      }
    })

  const submit = (work: () => Promise<void>) => (e: React.FormEvent) => {
    e.preventDefault()
    void work()
  }
  // Korean IME: Enter while composing only finishes the syllable
  const noIme = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault()
  }
  const wait = !canConfirm() || busy

  return (
    <main className="screen center login">
      <p className="login-mark">
        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
          <path d="M12 6 6 17M12 6l6 11M6 17h12" />
          <circle cx="12" cy="6" r="3.5" />
          <circle cx="6" cy="17" r="3.5" />
          <circle cx="18" cy="17" r="3.5" />
        </svg>
        {text.app}
      </p>
      <div className="login-card">
        {step !== 'enter' && <p className="login-step">{fill(t.step, step === 'code' ? 1 : 2)}</p>}
        <h1>{step === 'enter' ? t.title : t.codeTitle}</h1>
        {step === 'enter' && (
          <>
            <p className="dim">{ended ? t.ended : t.enterHint}</p>
            <button className="btn primary wide" disabled={wait} onClick={() => void enter()}>
              {busy ? t.busy : t.enter}
            </button>
          </>
        )}
        {step === 'code' && (
          <form onSubmit={submit(next)}>
            <label htmlFor="code">{t.code}</label>
            <input
              id="code"
              className="field code-field"
              value={code}
              inputMode="numeric"
              autoComplete="off"
              maxLength={20}
              aria-describedby="code-hint"
              onChange={(e) => setCode(e.target.value)}
            />
            <p id="code-hint" className="dim">
              {t.codeHint}
            </p>
            <button className="btn primary wide" disabled={wait || !code.trim()}>
              {busy ? t.busy : t.next}
            </button>
          </form>
        )}
        {step === 'name' && (
          <form onSubmit={submit(register)}>
            <label htmlFor="name">{t.name}</label>
            <input
              id="name"
              className="field"
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              aria-describedby="name-hint"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={noIme}
            />
            <p id="name-hint" className="dim">
              {t.nameHint}
            </p>
            <button className="btn primary wide" disabled={wait || !name.trim()}>
              {busy ? t.busy : t.register}
            </button>
          </form>
        )}
      </div>
      {note && <p role="status">{note}</p>}
      {bad && (
        <p className="bad" role="alert">
          {bad}
        </p>
      )}
      {step === 'enter' && (
        <button className="btn quiet" disabled={busy} onClick={() => goto('code')}>
          {t.toRegister}
        </button>
      )}
      {step === 'code' && (hasDevices || sent) && (
        <button className="btn quiet" disabled={busy} onClick={() => goto('enter')}>
          {t.toEnter}
        </button>
      )}
      {step === 'name' && (
        <button className="btn quiet" disabled={busy} onClick={() => goto('code')}>
          {t.back}
        </button>
      )}
    </main>
  )
}

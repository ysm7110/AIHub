// [cc/blender] The Blender window: 연결 준비 (one next step at a time: get Blender, install the add-on, connect with the number that
// Blender made), "쓸 파일", what this room and each AI may do, 최근 기록, and at the bottom the same buttons as the Unity window
// (./extParts.tsx). Changing is opened in the line of a connected Blender: six digits, compared by the person on both screens. Opened from [도구] → 외부 도구 and, in a room that uses Blender, from the header chip (./ExtTools.tsx).
// The connect number is good for whoever has it: it is never put into state, a log or a message, only handed to main, and the field
// is emptied before that (cc:blenderConnect). The digits are kept only while they are shown: gone with the window or with the state.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { BlenderDone, BlenderSetupView, CcRoom } from '../../shared/ipc'
import { X } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { EXT_WORDS, ExtAiSet, ExtCalls, ExtFoot, ExtResult, ExtRoomSet, ExtTestButton, extWhy, lines, runText, useExtRoom, useExtSettings, useExtWindow, type ExtSettings } from './extParts'
import { blenderStep, connectedMark, extWord } from './extShown'
import { Ic } from './icons'
import type { ExtChipPart } from './Unity'
import blenderText from '../../../config/blender.default.json'
import extText from '../../../config/external-tools-text.default.json'
import './ext-tools.css'

const T = EXT_WORDS.blender.window
const W = extText.setup
const F = extText.files
const E = blenderText.edit

/** null = this room does not use Blender: nothing is shown */
export function useBlenderChip(room: CcRoom): ExtChipPart | null {
  const { view: ext } = useExtRoom(room, 'blender', room.engine !== 'antigravity')
  if (!ext?.on) return null
  const C = extText.chip
  const word = extWord(ext)
  const file = ext.files?.list.find((f) => f.id === ext.files?.picked)
  return {
    word,
    light: word === 'waiting' || word === 'cannot' ? 'warn' : ext.access === 'none' ? '' : 'on',
    title: [
      `Blender${word && ` · ${C[word]}`}`,
      word === 'waiting' ? ext.files?.text : ext.accessText,
      ext.runAccess && runText('blender', ext.runAccess),
      file && `${C.file}: ${file.name || F.unsaved}`
    ].filter(Boolean).join('\n')
  }
}

type Doing = 'install' | 'connect' | 'page' | 'disconnect' | 'edit' | 'same' | 'cancel'
type Connected = BlenderSetupView['connected'][number]
/** the numbers are being compared: nothing else of this connection works meanwhile */
const comparing = (b: Connected): boolean => b.edit === 'checking' || b.edit === 'waiting'

interface DialogProps {
  room: CcRoom
  onClose: () => void
}

/** Another room or folder = another window: no answer, note or choice of the old one is left in it. */
export function BlenderDialog(p: DialogProps): React.JSX.Element {
  return <Dialog key={`${p.room.id}|${p.room.cwd}`} {...p} />
}

function Dialog({ room, onClose }: DialogProps): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const [setup, setSetup] = useState<BlenderSetupView | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [doing, setDoing] = useState<Doing | null>(null)
  const [said, setSaid] = useState<{ of: Doing; ok: boolean; text: string; mark: string } | null>(null)
  const [confirm, setConfirm] = useState(false)
  /** [바꾸기 준비] pressed in this window: the digits of that connection ('' = being made) */
  const [digits, setDigits] = useState<{ id: string; text: string } | null>(null)
  /** the connections as last shown, to tell when one ended while it was compared */
  const seen = useRef<Connected[]>([])
  /** the person opened / folded 연결 준비 (null = open while something is left to do) */
  const [picked, setPicked] = useState<boolean | null>(null)
  const set = useExtSettings(room, 'blender')
  const { ext, tested, reload } = set
  const box = useExtWindow(() => (confirm ? setConfirm(false) : onClose()))
  const alive = useRef(true)
  /** goes up with every question and answer: an older state that arrives late is dropped */
  const seq = useRef(0)
  const lane = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const check = useCallback(async (): Promise<void> => {
    const n = ++seq.current
    setChecking(true)
    try {
      const s = await window.hub.invoke('cc:blenderSetup')
      if (alive.current && n === seq.current) {
        setSetup(s)
        setError('')
      }
    } catch (e) {
      if (alive.current && n === seq.current) setError(extWhy(e))
    }
    if (alive.current && n === seq.current) setChecking(false)
    reload() // what is ready decides what the room may do
  }, [reload])
  useEffect(() => {
    void check()
    return window.hub.on('cc:blenderChanged', () => void check())
  }, [check])

  const act = async (of: Doing, f: () => Promise<{ ok: boolean; text: string } | BlenderDone>): Promise<void> => {
    if (lane.current || !alive.current) return
    lane.current = true
    setDoing(of)
    setSaid(null)
    set.clearTested()
    let r: { ok: boolean; text: string } | BlenderDone
    try {
      r = await f()
    } catch (e) {
      r = { ok: false, text: extWhy(e) }
    }
    lane.current = false
    if (!alive.current) return
    if ('setup' in r) {
      seq.current++
      seen.current = r.setup.connected // what became of it is said by the answer
      setChecking(false)
      setSetup(r.setup)
      setError('')
      reload()
    }
    // how the comparing goes on is said in the line of that Blender
    if (!r.ok || (of !== 'edit' && of !== 'same')) setSaid({ of, ok: r.ok, text: r.text, mark: 'setup' in r ? connectedMark(r.setup) : '' })
    setDoing(null)
  }
  const startEdit = (id: string): void => {
    if (lane.current) return
    setDigits({ id, text: '' })
    void act('edit', async () => {
      try {
        // the digits go to this window's state and nowhere else
        const { digits: text, ...r } = await window.hub.invoke('cc:blenderEditStart', { id })
        if (alive.current) setDigits(r.ok && text ? { id, text } : null)
        return r
      } catch (e) {
        if (alive.current) setDigits(null)
        throw e
      }
    })
  }
  // the button that was pressed may be gone: the keyboard goes on in the window
  useEffect(() => {
    if (!doing && !confirm && (!document.activeElement || document.activeElement === document.body)) box.current?.focus({ preventScroll: true })
  }, [doing, confirm, setup, box])

  const step = setup && blenderStep(setup)
  // another thing to do: shown open again, also when 연결 준비 was folded before
  useEffect(() => setPicked(null), [step])
  // "연결됐어요" is not true any more: that Blender went away or has another file
  useEffect(() => {
    const now = connectedMark(setup)
    setSaid((o) => (o?.of === 'connect' && o.ok && o.mark !== now ? null : o))
    // the digits are only for a connection that is compared now
    setDigits((o) => (o?.text && !setup?.connected.some((b) => b.id === o.id && b.edit === 'checking') ? null : o))
    if (!setup) return
    // 60 seconds are over, cancelled in Blender, Blender closed …
    const ended = seen.current.some((b) => comparing(b) && !setup.connected.some((n) => n.id === b.id))
    seen.current = setup.connected
    if (ended && !lane.current) setSaid({ of: 'cancel', ok: false, text: E.over, mark: '' })
  }, [setup])

  const busyWith = setup?.connected.some(comparing) ?? false
  const next = step !== 'done' ? step : !ext ? 'done' : !ext.on && !ext.cannot ? 'room' : ext.files && !ext.files.picked ? 'file' : 'done'
  // what may be changed waits only for [바꾸기 준비]
  const canOpen = next === 'done' && ext?.why === 'program' && ext.files?.list.find((f) => f.id === ext.files?.picked)?.edit === 'view'
  const readyText = step === 'done' && busyWith ? E.comparing : canOpen ? E.hint : next ? W.step[next] : error ? '' : T.readyChecking
  const open = picked ?? (step !== null && (step !== 'done' || busyWith))
  /** before Blender and the add-on are there, nothing else can be set: only the next step is shown */
  const usable = step === 'connect' || step === 'done' || !!ext?.on || !!ext?.blocked
  const mark = step === 'done' && !busyWith ? 'ok' : step ? 'wait' : 'off'
  const update = step === 'update'
  const again = (
    <button className="cx-btn" disabled={checking || !!doing} onClick={() => void check()}>
      {checking ? T.loading : W.again}
    </button>
  )
  const connect = (code: string): void => void act('connect', () => window.hub.invoke('cc:blenderConnect', { code }))

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} className="cx-modal cc-dialog cc-unity cc-blender" role="dialog" aria-modal="true" aria-label={`${T.title} · ${room.name}`}>
        <div className="cx-head">
          <h2>
            {T.title} · {room.name}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <div className="cc-unity-ready">
            <button className="cc-unity-fold" aria-expanded={open} onClick={() => setPicked(!open)}>
              <span className={`cc-unity-mark ${mark}`} aria-hidden>
                {{ ok: '✓', wait: '!', off: '…' }[mark]}
              </span>
              <b>{T.ready}</b>
              <span>{readyText}</span>
              <em>{open ? T.hide : T.show}</em>
            </button>
            {step === 'done' && <ExtTestButton s={set} disabled={!ext?.files?.picked} />}
          </div>
          {tested && <ExtResult r={tested} />}
          {error && (
            <div className="cc-unity-row" role="alert">
              <p className="cx-warn">{lines(error)}</p>
              {!open && again}
            </div>
          )}
          {open && (
            <section className="cc-unity-step cc-unity-set" aria-label={T.ready} aria-busy={!!doing}>
              {!setup && !error && <p>{T.loading}</p>}
              {step === 'get' && (
                <>
                  <p>{lines(setup?.text ?? '')}</p>
                  <div className="cc-unity-row">
                    <button className="cx-btn primary" disabled={!!doing} onClick={() => void act('page', () => window.hub.invoke('cc:blenderOpen', { what: 'page' }))}>
                      {W.page}
                    </button>
                    {again}
                  </div>
                </>
              )}
              {(step === 'install' || update) && (
                <>
                  <p>{lines((update && setup?.state !== 'addonOld' && setup?.connected[0]?.text) || setup?.text || '')}</p>
                  <div className="cc-unity-row">
                    <button className="cx-btn primary" disabled={!!doing} onClick={() => setConfirm(true)}>
                      {doing === 'install' ? W.installing : update ? W.update : W.install}
                    </button>
                    {again}
                  </div>
                  {doing === 'install' && (
                    <p className="cx-hint" role="status">
                      {W.installWait}
                    </p>
                  )}
                </>
              )}
              {step === 'connect' && <Connect busy={doing === 'connect'} onCode={connect} />}
              {!!setup?.connected.length && (
                <ul className="cc-blender-list links" aria-label={W.connected}>
                  {setup.connected.map((b) => (
                    <li key={b.id}>
                      <span>
                        {b.name} <small>{b.program}</small>
                        {b.edit === 'open' && <small className="open"> · {E.open}</small>}
                        {b.text && !update && <small className="cx-warn">{b.text}</small>}
                      </span>
                      {b.edit === 'view' && !b.text && (
                        <button className="cx-btn cx-small" disabled={!!doing} onClick={() => startEdit(b.id)}>
                          {digits?.id === b.id ? E.making : E.start}
                        </button>
                      )}
                      {comparing(b) ? (
                        <Compare
                          edit={b.edit}
                          digits={digits?.id === b.id ? digits.text : null}
                          busy={!!doing}
                          onSame={() => void act('same', () => window.hub.invoke('cc:blenderEditConfirm', { id: b.id }))}
                          onCancel={() => void act('cancel', () => window.hub.invoke('cc:blenderEditCancel', { id: b.id }))}
                        />
                      ) : (
                        <button className="cx-btn cx-small" disabled={!!doing} onClick={() => void act('disconnect', () => window.hub.invoke('cc:blenderDisconnect', { id: b.id }))}>
                          {W.disconnect}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {step === 'done' && !busyWith && (
                <>
                  <b>{W.more}</b>
                  <Connect busy={doing === 'connect'} onCode={connect} />
                </>
              )}
              {!setup && error && again}
            </section>
          )}
          {said && !tested && <ExtResult r={said} />}

          {usable && (
            <>
              <Files s={set} />
              <ExtRoomSet s={set} />
              <ExtAiSet s={set} />
              <ExtCalls room={room} serverId="blender" />
            </>
          )}
        </div>
        <ExtFoot s={set} onClose={onClose} quiet={open && step !== 'done'} />

        {confirm && (
          <div className="cc-unity-confirm" role="alertdialog" aria-label={update ? W.confirm.updateTitle : W.confirm.installTitle}>
            <div className="cc-unity-confirm-box">
              <b>{update ? W.confirm.updateTitle : W.confirm.installTitle}</b>
              <dl className="cc-blender-what">
                {W.confirm.rows.map(([name, text]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{text.replace('{program}', () => `Blender ${setup?.version ?? ''}`.trim())}</dd>
                  </div>
                ))}
              </dl>
              <p className="cc-blender-first">{W.confirm.first}</p>
              <div className="cc-unity-row">
                <span style={{ flex: 1 }} />
                <button className="cx-btn" autoFocus onClick={() => setConfirm(false)}>
                  {W.confirm.cancel}
                </button>
                <button
                  className="cx-btn primary"
                  onClick={() => {
                    setConfirm(false)
                    void act('install', () => window.hub.invoke('cc:blenderInstall'))
                  }}
                >
                  {update ? W.update : W.install}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** One Blender's digits, under its name. digits: '' = being made, null = this window does not have them (it was closed meanwhile) */
function Compare({ edit, digits, busy, onSame, onCancel }: { edit: Connected['edit']; digits: string | null; busy: boolean; onSame: () => void; onCancel: () => void }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' }) // returns a promise in this Chromium: must not become the effect's cleanup
  }, [edit, digits])
  const checking = edit === 'checking'
  return (
    <div ref={box} className="cc-blender-compare">
      {checking && !!digits && (
        <output className="cc-blender-digits" aria-label={digits.split('').join(' ')}>
          {digits.slice(0, 3)} {digits.slice(3)}
        </output>
      )}
      <p role="status">{!checking ? E.waiting : digits ? E.compare : digits === '' ? E.making : E.lost}</p>
      {(!checking || digits !== '') && (
        <div className="cc-unity-row">
          {checking && digits && (
            <button className="cx-btn primary" disabled={busy} onClick={(e) => e.detail < 2 && onSame()}>
              {E.same}
            </button>
          )}
          <button className="cx-btn" disabled={busy} onClick={onCancel}>
            {E.cancel}
          </button>
        </div>
      )}
      {(!checking || !!digits) && <p className="cx-hint">{E.cancelNote}</p>}
    </div>
  )
}

/** The three steps and the field for the number. The field keeps its value to itself: only whether it is empty is known here. */
function Connect({ busy, onCode }: { busy: boolean; onCode: (code: string) => void }): React.JSX.Element {
  const field = useRef<HTMLInputElement>(null)
  const [has, setHas] = useState(false)
  const id = useId()
  const go = (): void => {
    const el = field.current
    if (!el?.value.trim() || busy) return
    const code = el.value
    el.value = ''
    setHas(false)
    el.focus({ preventScroll: true }) // the button is off now
    onCode(code)
  }
  return (
    <>
      <ol className="cc-blender-steps">
        {W.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <div className="cc-blender-code">
        <label htmlFor={id}>{W.code}</label>
        <input
          ref={field}
          id={id}
          className="cx-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          placeholder={W.codeHint}
          aria-describedby={`${id}-note`}
          readOnly={busy}
          onChange={(e) => setHas(!!e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) go()
          }}
        />
        <button className="cx-btn primary" disabled={!has || busy} onClick={go}>
          {busy ? W.connecting : W.connect}
        </button>
      </div>
      <p id={`${id}-note`} className="cx-hint">
        {W.codeNote}
      </p>
    </>
  )
}

/** "쓸 파일": every open file of the connected Blenders. Nothing connected = nothing to choose (연결 준비 says what to do) */
function Files({ s }: { s: ExtSettings }): React.JSX.Element | null {
  const files = s.ext?.files
  const id = useId()
  if (!s.ext?.project || !files?.list.length) return null
  const marked = s.saving?.at === 'file' ? s.saving.value : files.picked
  return (
    <section className="cc-unity-step cc-unity-set" role="radiogroup" aria-labelledby={id} aria-busy={s.waiting}>
      <div className="cc-unity-title">
        <b id={id}>{F.title}</b>
        <small>{F.note}</small>
      </div>
      <ul className="cc-blender-list">
        {files.list.map((f) => (
          <li key={f.id}>
            <label className={f.usable ? '' : 'off'}>
              <input
                type="radio"
                name={id}
                checked={marked === f.id}
                disabled={!f.usable}
                aria-disabled={!f.usable || s.waiting}
                onChange={() => s.save({ at: 'file', value: f.id }, (req) => window.hub.invoke('cc:extPickFile', { ...req, file: f.id }))}
              />
              <span>
                {f.name || F.unsaved} <small>{[f.place, f.program].filter(Boolean).join(' · ')}</small>
                {f.text && f.text !== files.text && <small className="why">{f.text}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {files.text && <p className={files.picked ? 'cx-hint' : 'cx-warn'}>{lines(files.text)}</p>}
      {s.noteAt('file')}
    </section>
  )
}

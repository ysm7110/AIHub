// [cc] Chat input: attachment chips (📎 / drop / Ctrl+V), slash-command popup (/), send/stop.
// While a run is in progress the input stays usable: Enter sends with the engine's default way (Claude: 바로 끼워
// 넣기, others: 끝나면 보내기), Alt+Enter with the second one, ▾ lists every way (incl. 중지하고 보내기).
// The popups are plain DOM inside the chat pane (no useOverlay needed).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CC_ATTACH_LIMITS,
  CC_STEER_ENGINES,
  ccDefaultSendMode,
  type CcCommand,
  type CcEngine,
  type CcRoom,
  type CcSendMode
} from '../../shared/ipc'
import { ChevronDown, FileText, Hand, Image as ImageIcon, Paperclip, Scale, X } from 'lucide-react'
import { Ic } from './icons'
import { LimitAdvisor } from './LimitAdvisor'
import { ContextHint } from './ContextMeter'
import { addFiles, clearNote, clearSent, fmtSize, pickFiles, removeItem, takePrefill, useDraft } from './drafts'

interface Props {
  room: CcRoom
  running: boolean
  /** approval cards waiting (Claude): sending with 바로 끼워 넣기 refuses them with the message */
  pendingCount: number
  lastCostUsd?: number
  /** called right before a send (e.g. scroll to bottom) */
  onSend: () => void
  /** 기능 A: open the compare send dialog with this text; onSent clears the input */
  onCompare: (text: string, onSent: () => void) => void
}

/** built-in command (always listed): /compare <question> opens the compare send dialog */
const COMPARE_CMD: CcCommand = {
  name: 'compare',
  description: '같은 질문을 여러 AI에 한 번에 보내고 나란히 비교 (비교 보내기)',
  template: '/compare {{input}}'
}
const COMPARE_RE = /^\/compare(?:\s+([\s\S]*))?$/i

/** "/rev some text" -> { token: 'rev', rest: 'some text' }; null when the input isn't a command */
function parseSlash(text: string): { token: string; rest: string } | null {
  const m = /^\/([^\s/]*)(?:\s+([\s\S]*))?$/.exec(text)
  return m ? { token: m[1], rest: (m[2] ?? '').trim() } : null
}

const INPUT_RE = /\{\{\s*input\s*\}\}/g

const MODE_INFO: Record<CcSendMode, { label: string; help: string }> = {
  steer: { label: '바로 끼워 넣기', help: '지금 하는 작업에 바로 전달해 다음 단계에 반영해요' },
  queue: { label: '끝나면 보내기', help: '지금 실행이 끝나면 이어서 보내요 (대기 중 칩에서 고치거나 뺄 수 있어요)' },
  interrupt: { label: '중지하고 보내기', help: '지금 실행을 멈추고 이 메시지로 새로 시작해요' }
}

/** ways offered while running, default first; Alt+Enter = the second */
function modesOf(engine: CcEngine): CcSendMode[] {
  return CC_STEER_ENGINES.includes(engine) ? ['steer', 'queue', 'interrupt'] : ['queue', 'interrupt']
}

/** Template with {{input}} filled; caret = where to put the cursor (first placeholder when input is empty). */
function expand(cmd: CcCommand, rest: string): { text: string; caret: number } {
  const t = cmd.template
  const first = t.search(INPUT_RE) // search() ignores the g flag / lastIndex
  if (first < 0) {
    const text = rest ? `${t}\n\n${rest}` : t
    return { text, caret: text.length }
  }
  const text = t.replace(INPUT_RE, () => rest)
  return { text, caret: rest ? text.length : first }
}

function filterCommands(list: CcCommand[], token: string): CcCommand[] {
  const q = token.toLowerCase()
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(q))
  const has = list.filter((c) => !starts.includes(c) && q && c.name.toLowerCase().includes(q))
  return [...starts, ...has]
}

export function Composer({ room, running, pendingCount, lastCostUsd, onSend, onCompare }: Props): React.JSX.Element {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  const [commands, setCommands] = useState<CcCommand[]>([])
  const [sel, setSel] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const caretRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const draft = useDraft(room.id)

  useEffect(() => {
    setError('')
    inputRef.current?.focus()
  }, [room.id])

  // handoff context / prefilled text: put into the box once, never sent automatically
  useEffect(() => {
    if (draft.prefill === undefined) return
    const p = takePrefill(room.id)
    if (p === undefined) return
    setText(p)
    caretRef.current = p.length
  }, [draft.prefill, room.id])

  // ---- slash commands ----
  const slash = parseSlash(text)
  const startsSlash = text.startsWith('/')
  // (re)load the list each time the input starts with '/' (picks up commands.user.json edits)
  useEffect(() => {
    if (!startsSlash) {
      setDismissed(false)
      return
    }
    let alive = true
    void window.hub
      .invoke('cc:commands', { engine: room.engine })
      .then((c) => alive && setCommands([...c.filter((x) => x.name !== COMPARE_CMD.name), COMPARE_CMD]))
      .catch(() => alive && setCommands([]))
    return () => {
      alive = false
    }
  }, [startsSlash, room.engine])

  const matches = useMemo(() => (slash ? filterCommands(commands, slash.token) : []), [commands, slash?.token])
  const popupOpen = !!slash && !dismissed && matches.length > 0
  useEffect(() => setSel(0), [slash?.token])
  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }, [sel, popupOpen])

  useLayoutEffect(() => {
    const el = inputRef.current
    if (el && caretRef.current !== null) {
      el.focus()
      el.setSelectionRange(caretRef.current, caretRef.current)
      caretRef.current = null
    }
  }, [text])

  const pick = (cmd: CcCommand): void => {
    const r = expand(cmd, slash?.rest ?? '')
    caretRef.current = r.caret
    setText(r.text)
    setDismissed(true)
  }

  // ---- send ----
  const modes = modesOf(room.engine)
  const defMode = ccDefaultSendMode(room.engine)
  const altMode = modes[1]
  const canSend = !sending && !draft.busy && (!!text.trim() || draft.items.length > 0)
  const openCompare = (t: string): void => onCompare(t, () => setText(''))
  /** mode: only used while running (absent = engine default) */
  const send = async (mode?: CcSendMode): Promise<void> => {
    setMenuOpen(false)
    const cm = COMPARE_RE.exec(text.trim())
    if (cm) {
      openCompare((cm[1] ?? '').trim())
      return
    }
    if (!canSend) return
    const ids = draft.items.map((a) => a.id)
    const sent = text
    setError('')
    setSending(true)
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', {
        roomId: room.id,
        text: sent.trim(),
        attachments: ids.length ? ids : undefined,
        ...(running ? { mode: mode ?? defMode } : {})
      })
      if (r.ok) {
        // keep anything typed while the send was on its way
        setText((cur) => (cur === sent ? '' : cur))
        clearSent(room.id, ids)
      } else setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setSending(false)
    }
  }
  const stop = (): void => void window.hub.invoke('cc:stop', { roomId: room.id })

  // ▾ menu: close on any click outside it / when the run ends
  useEffect(() => {
    if (!menuOpen) return
    const close = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !moreRef.current?.contains(t)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuOpen])
  useEffect(() => {
    if (!running) setMenuOpen(false)
  }, [running])

  const denyHint = running && pendingCount > 0 && defMode === 'steer'
  const modeLabel = (m: CcSendMode): string =>
    m === 'steer' && pendingCount > 0 ? '거절하며 보내기' : MODE_INFO[m].label

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Korean IME: keys while composing only finish the syllable
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (popupOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        setSel((s) => (s + d + matches.length) % matches.length)
        return
      }
      if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault()
        pick(matches[Math.min(sel, matches.length - 1)])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(true)
        return
      }
    }
    if (e.key === 'Escape' && menuOpen) {
      e.preventDefault()
      e.stopPropagation()
      setMenuOpen(false)
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    // Alt+Enter while running: the second way (Claude: 끝나면 보내기, others: 중지하고 보내기)
    void send(running && e.altKey ? altMode : undefined)
  }

  // ---- attachments ----
  const full = draft.items.length >= CC_ATTACH_LIMITS.maxFiles
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...e.clipboardData.files]
    if (!files.length) return // plain text paste
    e.preventDefault()
    void addFiles(room.id, files)
  }

  return (
    <div className="cc-input">
      <div className="cc-col cc-composer">
        <LimitAdvisor room={room} text={text} hasAttach={draft.items.length > 0} onScheduled={() => setText('')} />
        <ContextHint room={room} running={running} />
        {error && <div className="cc-input-error">{error}</div>}
        {draft.note && (
          <div className="cc-input-error cc-att-note" onClick={() => clearNote(room.id)} title="눌러서 닫기">
            {draft.note}
          </div>
        )}
        {(draft.items.length > 0 || draft.busy) && (
          <div className="cc-att-list cc-att-draft">
            {draft.items.map((a) => (
              <span key={a.id} className={`cc-att-chip ${a.kind}`} title={`${a.name} · ${fmtSize(a.size)}`}>
                {a.kind === 'image' && a.preview ? (
                  <img src={a.preview} alt="" />
                ) : (
                  <span className="cc-att-icon">
                    <Ic icon={a.kind === 'image' ? ImageIcon : FileText} />
                  </span>
                )}
                <span className="cc-att-name">{a.name}</span>
                <span className="cc-att-size">{fmtSize(a.size)}</span>
                <button className="cc-att-x" title="첨부 빼기" aria-label="첨부 빼기" onClick={() => removeItem(room.id, a.id)}>
                  <Ic icon={X} size="xs" />
                </button>
              </span>
            ))}
            {draft.busy && <span className="cc-att-busy">첨부하는 중…</span>}
          </div>
        )}
        {denyHint && (
          <div className="cc-input-hint">
            <Ic icon={Hand} className="lead" />
            승인 요청이 열려 있어요. 지금 보내면 그 요청을 거절하고, 이 메시지를 이유로 Claude 에게 전해요.
          </div>
        )}
        {menuOpen && (
          <div className="cc-slash cc-send-menu" ref={menuRef} role="menu" aria-label="보내기 방식">
            {modes.map((m, i) => (
              <div
                key={m}
                role="menuitem"
                className="cc-slash-item"
                onMouseDown={(e) => {
                  e.preventDefault() // keep focus in the textarea
                  void send(m)
                }}
              >
                <b>{modeLabel(m)}</b>
                <span>{MODE_INFO[m].help}</span>
                <em>{i === 0 ? 'Enter' : i === 1 ? 'Alt+Enter' : ''}</em>
              </div>
            ))}
            <div className="cc-slash-hint">
              {CC_STEER_ENGINES.includes(room.engine)
                ? '작업 중에 보낼 방식을 골라요.'
                : '이 AI 는 실행 중에 메시지를 받을 수 없어서, 끝난 뒤에 보내거나 중지하고 보낼 수 있어요.'}
            </div>
          </div>
        )}
        {popupOpen && (
          <div className="cc-slash" ref={listRef} role="listbox" aria-label="명령어">
            {matches.map((c, i) => (
              <div
                key={c.name}
                role="option"
                aria-selected={i === sel}
                className={`cc-slash-item${i === sel ? ' on' : ''}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault() // keep focus in the textarea
                  pick(c)
                }}
              >
                <b>/{c.name}</b>
                <span>{c.description}</span>
              </div>
            ))}
            <div className="cc-slash-hint">↑↓ 고르기 · Enter/Tab 넣기 · Esc 닫기</div>
          </div>
        )}
        <div className="cc-input-row">
          <button
            className="cc-icon cc-attach"
            aria-label="파일 첨부"
            title={
              full
                ? `첨부는 ${CC_ATTACH_LIMITS.maxFiles}개까지예요`
                : '파일 첨부 (끌어다 놓기 · Ctrl+V 이미지 붙여넣기도 돼요)'
            }
            disabled={full || draft.busy}
            onClick={() => void pickFiles(room.id)}
          >
            <Ic icon={Paperclip} size="md" />
          </button>
          <textarea
            ref={inputRef}
            value={text}
            rows={3}
            placeholder={
              running
                ? `작업 중에도 보낼 수 있어요 (Enter ${MODE_INFO[defMode].label} · Alt+Enter ${MODE_INFO[altMode].label} · ▾ 다른 방식)`
                : '메시지를 입력하세요 (Enter 보내기 · Shift+Enter 줄바꿈 · / 명령어)'
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setDismissed(true)}
            onFocus={() => setDismissed(false)}
          />
          <button
            className="cx-btn cc-compare-btn"
            title="비교 보내기: 같은 질문을 여러 AI에 한 번에 보내고 나란히 비교해요 (/compare)" aria-label="비교 보내기"
            onClick={() => openCompare(text.trim().replace(COMPARE_RE, '$1').trim())}
          >
            <Ic icon={Scale} size="md" />
          </button>
          {running ? (
            <>
              <div className="cc-send-split">
                <button
                  className="cx-btn primary cc-send"
                  disabled={!canSend}
                  title={`${MODE_INFO[defMode].help} (Enter)`}
                  onClick={() => void send()}
                >
                  {modeLabel(defMode)}
                </button>
                <button
                  ref={moreRef}
                  className={`cx-btn primary cc-send-more${menuOpen ? ' on' : ''}`}
                  disabled={!canSend}
                  title="다른 보내기 방식" aria-label="다른 보내기 방식"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setMenuOpen((o) => !o)}
                >
                  <Ic icon={ChevronDown} />
                </button>
              </div>
              <button className="cx-btn danger cc-send" onClick={stop}>
                중지
              </button>
            </>
          ) : (
            <button className="cx-btn primary cc-send" disabled={!canSend} onClick={() => void send()}>
              보내기
            </button>
          )}
        </div>
        {lastCostUsd !== undefined && (
          <div className="cc-cost" title="구독 사용 시 실제 청구액이 아니라 참고용 추정치예요">
            지난 답변 추정 비용 ${lastCostUsd.toFixed(4)}
          </div>
        )}
      </div>
    </div>
  )
}

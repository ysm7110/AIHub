// [cc] Chat input: attachment chips (📎 / drop / Ctrl+V), slash-command popup (/), send/stop.
// The popup is plain DOM inside the chat pane (no useOverlay needed).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CC_ATTACH_LIMITS, type CcCommand, type CcRoom } from '../../shared/ipc'
import { addFiles, clearNote, clearSent, fmtSize, pickFiles, removeItem, useDraft } from './drafts'

interface Props {
  room: CcRoom
  running: boolean
  lastCostUsd?: number
  /** called right before a send (e.g. scroll to bottom) */
  onSend: () => void
}

/** "/rev some text" -> { token: 'rev', rest: 'some text' }; null when the input isn't a command */
function parseSlash(text: string): { token: string; rest: string } | null {
  const m = /^\/([^\s/]*)(?:\s+([\s\S]*))?$/.exec(text)
  return m ? { token: m[1], rest: (m[2] ?? '').trim() } : null
}

const INPUT_RE = /\{\{\s*input\s*\}\}/g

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

export function Composer({ room, running, lastCostUsd, onSend }: Props): React.JSX.Element {
  const [text, setText] = useState('')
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
      .then((c) => alive && setCommands(c))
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
  const canSend = !running && !draft.busy && (!!text.trim() || draft.items.length > 0)
  const send = async (): Promise<void> => {
    if (!canSend) return
    const ids = draft.items.map((a) => a.id)
    setError('')
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', {
        roomId: room.id,
        text: text.trim(),
        attachments: ids.length ? ids : undefined
      })
      if (r.ok) {
        setText('')
        clearSent(room.id, ids)
      } else setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    }
  }
  const stop = (): void => void window.hub.invoke('cc:stop', { roomId: room.id })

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
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    void send()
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
                  <span className="cc-att-icon">{a.kind === 'image' ? '🖼' : '📄'}</span>
                )}
                <span className="cc-att-name">{a.name}</span>
                <span className="cc-att-size">{fmtSize(a.size)}</span>
                <button className="cc-att-x" title="첨부 빼기" onClick={() => removeItem(room.id, a.id)}>
                  ×
                </button>
              </span>
            ))}
            {draft.busy && <span className="cc-att-busy">첨부하는 중…</span>}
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
            title={
              full
                ? `첨부는 ${CC_ATTACH_LIMITS.maxFiles}개까지예요`
                : '파일 첨부 (끌어다 놓기 · Ctrl+V 이미지 붙여넣기도 돼요)'
            }
            disabled={full || draft.busy}
            onClick={() => void pickFiles(room.id)}
          >
            📎
          </button>
          <textarea
            ref={inputRef}
            value={text}
            rows={3}
            placeholder="메시지를 입력하세요 (Enter 보내기 · Shift+Enter 줄바꿈 · / 명령어)"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setDismissed(true)}
            onFocus={() => setDismissed(false)}
          />
          {running ? (
            <button className="cx-btn danger cc-send" onClick={stop}>
              중지
            </button>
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

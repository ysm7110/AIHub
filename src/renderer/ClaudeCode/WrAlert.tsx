// [cc] "내 답 필요 2 · 문제 1" chip: the ONE place of the app that counts what waits for the person, over every room
// of every engine tab (the room this pane shows included). Numbers come from the shared 작업실 picture (wrStore.ts:
// cc:workroom waits / problems), so every pane and tab shows the same. Both 0: nothing is drawn.
// A click unfolds the list under the chip (drawn over the app: useOverlay(true); closed by a click outside, Esc, a
// window resize). A row only GOES to its room (the tab too when it is another engine's) and shows the end of that
// chat, where the card to answer is. Nothing is approved or answered here.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CcEngine, CcWrTodo } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { goToRoom } from './nav'
import { requestJump } from './store'
import { Avatar, WrIcon, type T } from './wrParts'
import { markRoomSeen, useWrAlerts, useWrText } from './wrStore'

const NAME: Record<string, string> = { 'name.claude': 'Claude', 'name.codex': 'Codex', 'name.antigravity': 'Antigravity' }
const POP_W = 340
const EDGE = 8

interface Props {
  /** the engine tab this chip is drawn in (rows of other tabs show their AI's mark) */
  engine: CcEngine
  /** the person picked a row (the pane closes its 작업실 so the room's chat shows) */
  onGo?: () => void
}

export function WrAlertChip({ engine, onGo }: Props): React.JSX.Element | null {
  const { waits, problems } = useWrAlerts()
  const tx = useWrText()
  const t: T = (key, vars) => tx(key, NAME[key] ?? '', vars)
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null)
  const total = waits.length + problems.length
  const shown = open && total > 0
  useOverlay(shown)

  useEffect(() => {
    if (!total) setOpen(false)
  }, [total])

  // under the chip, right edges in line, kept inside the window
  useLayoutEffect(() => {
    if (!shown) return setPos(null)
    const b = btnRef.current?.getBoundingClientRect()
    if (!b) return
    const w = Math.min(POP_W, window.innerWidth - EDGE * 2)
    const left = Math.max(EDGE, Math.min(b.right - w, window.innerWidth - w - EDGE))
    const top = b.bottom + 4
    setPos({ left, top, maxH: Math.max(120, window.innerHeight - top - EDGE) })
  }, [shown, total])

  useEffect(() => {
    if (!shown) return
    const down = (e: MouseEvent): void => {
      const n = e.target as Node
      if (!popRef.current?.contains(n) && !btnRef.current?.contains(n)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      setOpen(false)
      btnRef.current?.focus()
    }
    const close = (): void => setOpen(false)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [shown])

  // the list is read with the keyboard too: its first row gets the focus
  useEffect(() => {
    if (pos) popRef.current?.querySelector<HTMLElement>('.wr-trow')?.focus()
  }, [!!pos]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!total) return null

  const go = (m: CcWrTodo): void => {
    setOpen(false)
    markRoomSeen(m.roomId)
    goToRoom(m.roomId, m.engine)
    // the cards to answer, the live progress and an error are at the end of the room's chat (messageId < 0 = newest)
    requestJump(m.roomId, -1)
    onGo?.()
  }

  const rows = (list: CcWrTodo[], kind: 'wait' | 'error', head: string): React.JSX.Element | null =>
    list.length ? (
      <div className={`wr-tl st-${kind}`} role="group" aria-label={head}>
        <h4>
          <WrIcon name={kind} />
          {head}
        </h4>
        {list.map((m) => (
          <button key={m.id} className="wr-trow" data-room={m.roomId} onClick={() => go(m)}>
            {m.engine !== engine && <Avatar node={{ engine: m.engine }} t={t} />}
            <span className="wr-tb">
              <small>
                {m.roomName} · {m.who}
              </small>
              <span>{m.text}</span>
            </span>
            <span className="wr-go" aria-hidden>
              ›
            </span>
          </button>
        ))}
      </div>
    ) : null

  const need = tx('alert.need', '내 답 필요 {n}', { n: waits.length })
  const needShort = tx('alert.needShort', '답 필요 {n}', { n: waits.length })
  const problem = tx('alert.problem', '문제 {n}', { n: problems.length })
  const label = [waits.length ? need : '', problems.length ? problem : ''].filter(Boolean).join(' · ')
  return (
    <>
      <button
        ref={btnRef}
        className={`wr-alert${shown ? ' open' : ''}`}
        title={tx('alert.tip', '모든 방에서 내 답을 기다리는 일과 문제가 생긴 일이에요. 누르면 목록이 펴져요.')}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => setOpen((v) => !v)}
      >
        {waits.length > 0 && (
          <span className="wr-alert-seg st-wait" data-n={waits.length}>
            <WrIcon name="wait" />
            <span className="cc-chip-long">{need}</span>
            <span className="cc-chip-short">{needShort}</span>
          </span>
        )}
        {problems.length > 0 && (
          <span className="wr-alert-seg st-error" data-n={problems.length}>
            <WrIcon name="error" />
            {problem}
          </span>
        )}
        <WrIcon name="chev" />
      </button>
      {shown &&
        createPortal(
          <div
            ref={popRef}
            className="wr-alert-pop"
            role="dialog"
            aria-label={label}
            style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxH } : { visibility: 'hidden' }}
          >
            {rows(waits, 'wait', tx('alert.needHead', '내 답 필요 {n}건', { n: waits.length }))}
            {rows(problems, 'error', tx('alert.problemHead', '문제 {n}건', { n: problems.length }))}
            <p className="wr-help">{tx('listHelp', '누르면 그 방으로 가요. 허락과 답변은 방 안의 카드에서 해요.')}</p>
          </div>,
          document.body
        )}
    </>
  )
}

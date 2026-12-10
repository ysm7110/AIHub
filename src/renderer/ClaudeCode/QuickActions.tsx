// [cc] 답변 아래 빠른 버튼: 더 쉽게 / 더 짧게 / 예시 추가 / 그림으로 / 이어서 + 복사.
// The list comes from main (cc:quickActions: config/quick-actions.default.json + quick-actions.user.json).
// A click sends the button's prompt as a normal message of the room (cc:send); while a run is in progress it
// waits in the room's queue ("끝나면 보내기"). Always shown under the room's last answer, on hover under older ones.
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CcEngine, CcMessage, CcQuickAction } from '../../shared/ipc'
import { Copy } from 'lucide-react'
import { Ic } from './icons'
import { ANSWER_COST_TIP, answerCostText } from './labels'

/** re-read at most this often (picks up edits of quick-actions.user.json without a restart) */
const RELOAD_MS = 30_000
let all: CcQuickAction[] = []
let loadedAt = 0
let loading = false
const subs = new Set<() => void>()
const subscribe = (fn: () => void): (() => void) => {
  subs.add(fn)
  return () => subs.delete(fn)
}

function load(): void {
  if (loading || (loadedAt && Date.now() - loadedAt < RELOAD_MS)) return
  loading = true
  void window.hub
    .invoke('cc:quickActions')
    .then((list) => {
      all = Array.isArray(list) ? list : []
    })
    .catch(() => undefined) // keeps the last good list
    .finally(() => {
      loading = false
      loadedAt = Date.now()
      subs.forEach((f) => f())
    })
}

/** Buttons for one engine's rooms. key = anything that changes when a (re)load is welcome (the room id). */
export function useQuickActions(engine: CcEngine, key: string): CcQuickAction[] {
  const list = useSyncExternalStore(subscribe, () => all)
  useEffect(load, [key])
  return useMemo(() => list.filter((a) => !a.engines || a.engines.includes(engine)), [list, engine])
}

/** "…" start of an answer, for pointing at an older answer in the sent text */
function snippet(md: string): string {
  const t = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

interface Props {
  roomId: string
  m: CcMessage
  actions: CcQuickAction[]
  /** the room's newest answer ("방금 답" in the prompts means this one) */
  last: boolean
  running: boolean
  /** estimated cost of the run that made this answer (Claude rooms, the newest answer only): small dim text at the
   *  end of the row; undefined = nothing */
  costUsd?: number
  /** called right before a send (scroll to the bottom) */
  onSend: () => void
}

export const AnswerActions = memo(function AnswerActions({ roomId, m, actions, last, running, costUsd, onSend }: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const flash = (text: string, err = false): void => {
    setNote({ text, err })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNote(null), err ? 5000 : 1800)
  }

  const shown = last ? actions : actions.filter((a) => !a.lastOnly)
  /** what is really sent: the prompt, pointing at this answer when it is not the newest one */
  const textOf = (a: CcQuickAction): string => {
    if (last) return a.prompt
    const s = snippet(m.text)
    return s ? `[앞에서 한 답 "${s}" 에 대해] ${a.prompt}` : a.prompt
  }
  const run = async (a: CcQuickAction): Promise<void> => {
    if (busy) return
    setBusy(true)
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', {
        roomId,
        text: textOf(a),
        // a run is in progress: wait for it instead of cutting in
        ...(running ? { mode: 'queue' as const } : {})
      })
      if (!r.ok) flash(r.error ?? '보내지 못했어요.', true)
      else if (r.how === 'queued') flash('지금 실행이 끝나면 보내요')
    } catch (e) {
      flash(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''), true)
    } finally {
      setBusy(false)
    }
  }
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(m.text)
      flash('복사했어요')
    } catch {
      flash('복사하지 못했어요.', true)
    }
  }

  return (
    <div className="cc-qa" role="group" aria-label="이 답변으로 이어서 하기">
      {shown.map((a) => (
        <button
          key={a.id}
          className="cc-qa-chip"
          disabled={busy}
          title={`${textOf(a)}${running ? '\n(지금 실행이 끝나면 보내요)' : ''}`}
          onClick={() => void run(a)}
        >
          {a.icon && <span aria-hidden>{a.icon}</span>}
          {a.label}
        </button>
      ))}
      <button className="cc-qa-chip cc-qa-copy" title="이 답변을 원래 글(마크다운) 그대로 복사해요" onClick={() => void copy()}>
        <Ic icon={Copy} size="xs" />
        복사
      </button>
      {note && (
        <span className={`cc-qa-note${note.err ? ' err' : ''}`} role="status">
          {note.text}
        </span>
      )}
      {/* takes only what is left of the line and goes away first when the row is tight (claude-code.css .cc-qa-cost) */}
      {costUsd !== undefined && (
        <span className="cc-qa-cost">
          <span title={ANSWER_COST_TIP}>{answerCostText(costUsd)}</span>
        </span>
      )}
    </div>
  )
})

// [cc] 기능 B: "한도가 N%예요. 이 대화를 Codex로 넘길까요?" strip above the chat, and the shared handoff action
// (also used by the room menu "다른 AI로 이어가기 ▸"). Limits come from the usage area (useLimits, read only).
// Closing the strip keeps it closed for this room until the limit window resets.
import { useEffect, useMemo, useState } from 'react'
import { ccEnginesOn, type CcEffort, type CcEngine, type CcMessage, type CcRoom } from '../../shared/ipc'
import { useLimits } from '../StatusBar'
import { limitTop } from '../StatusBar/format'
import { setPrefill } from './drafts'
import { ENGINE_NAME } from './labels'
import { ChevronDown } from 'lucide-react'
import { Ic } from './icons'
import { useAlertPct } from './LimitsSection'
import { goToRoom } from './nav'
import { refreshStatus, upsertRoom, useCc } from './store'

const LIMIT_ERR_RE =
  /(usage|rate|session|weekly)[ _-]?limit|limit (reached|exceeded)|hit your limit|한도|quota|too many requests|\b429\b/i
const dismissKey = (roomId: string): string => `cc.handoff.dismiss.${roomId}`
const FALLBACK_SNOOZE_MS = 5 * 3_600_000

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

/** Make the target room, fill its input box with the context and open it (nothing is sent). */
export async function startHandoff(
  room: CcRoom,
  target: CcEngine,
  /** target may be the room's own engine ("요약해서 새 방으로 이어가기", ContextMeter.tsx) */
  same = false,
  /** same only: the new room's model / effort (모델 제안), and text added under "이어서 할 일" */
  opts: { model?: string; effort?: CcEffort; extra?: string } = {}
): Promise<{ ok: boolean; error?: string; by?: string }> {
  try {
    const r = await window.hub.invoke('cc:handoff', {
      roomId: room.id,
      target,
      ...(same ? { same: true } : {}),
      ...(opts.model !== undefined ? { model: opts.model, effort: opts.effort } : {})
    })
    setPrefill(r.room.id, opts.extra ? `${r.draft.replace(/\s+$/, '')}\n${opts.extra}` : r.draft)
    upsertRoom(r.room) // the target pane must find the room when it mounts
    goToRoom(r.room.id, target)
    return { ok: true, by: r.summaryBy }
  } catch (e) {
    return { ok: false, error: errText(e) }
  }
}

/** Engines this room can be handed to (installed, not its own). */
export function useHandoffTargets(room: CcRoom): CcEngine[] {
  const cc = useCc()
  // Antigravity is a target only while it is switched on in Settings
  const engines = ccEnginesOn(cc.agyEnabled)
  useEffect(() => {
    for (const e of engines) if (!cc.status[e]) void refreshStatus(e).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cc.agyEnabled])
  return engines.filter((e) => e !== room.engine && cc.status[e]?.found)
}

/** last run ended with a limit error (error message after the last user message) */
function limitError(messages: CcMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user') return false
    if (m.role === 'error' && LIMIT_ERR_RE.test(m.text)) return true
  }
  return false
}

const readDismiss = (roomId: string): number => {
  try {
    return Number(localStorage.getItem(dismissKey(roomId))) || 0
  } catch {
    return 0
  }
}

export function HandoffBanner({
  room,
  messages,
  running
}: {
  room: CcRoom
  messages: CcMessage[]
  running: boolean
}): React.JSX.Element | null {
  const limits = useLimits()
  const alertPct = useAlertPct()
  const targets = useHandoffTargets(room)
  const [until, setUntil] = useState(() => readDismiss(room.id))
  const [target, setTarget] = useState<CcEngine | null>(null)
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    setUntil(readDismiss(room.id))
    setError('')
    setMenu(false)
  }, [room.id])

  const src = room.engine === 'antigravity' ? undefined : limits[room.engine]
  const pct = src && src.windows.length ? Math.round(limitTop(src)) : null
  const topWin = src?.windows.reduce((a, w) => (!a || w.usedPct > a.usedPct ? w : a), undefined as (typeof src.windows)[number] | undefined)
  const hitError = useMemo(() => limitError(messages), [messages])
  const now = Date.now()
  const show = !running && (hitError || (pct !== null && pct >= alertPct)) && now >= until && targets.length > 0
  if (!show) return null
  const to = target && targets.includes(target) ? target : targets[0]

  const dismiss = (): void => {
    const t = topWin?.resetsAt && topWin.resetsAt > now ? topWin.resetsAt : now + FALLBACK_SNOOZE_MS
    try {
      localStorage.setItem(dismissKey(room.id), String(t))
    } catch {
      /* ignore */
    }
    setUntil(t)
  }

  const go = async (engine: CcEngine): Promise<void> => {
    setMenu(false)
    setBusy(true)
    setError('')
    const r = await startHandoff(room, engine)
    setBusy(false)
    if (!r.ok) setError(r.error ?? '넘기지 못했어요.')
  }

  return (
    <div className="cc-handoff" role="status">
      <span className="cc-handoff-text">
        {hitError && (pct === null || pct < alertPct)
          ? '사용량 한도에 닿아 실행이 멈춘 것 같아요.'
          : `${ENGINE_NAME[room.engine]} 한도가 ${pct}%예요.`}{' '}
        이 대화를 <b>{ENGINE_NAME[to]}</b>로 넘길까요?
        {error && <em className="cc-handoff-err"> {error}</em>}
      </span>
      <span className="cc-handoff-btns">
        <button className="cx-btn primary" disabled={busy} onClick={() => void go(to)}>
          {busy ? '맥락 정리 중…' : `${ENGINE_NAME[to]}로 넘기기`}
        </button>
        {targets.length > 1 && (
          <span className="cc-handoff-pick">
            <button className="cx-btn" title="넘길 AI 고르기" aria-label="넘길 AI 고르기" disabled={busy} onClick={() => setMenu((m) => !m)}>
              <Ic icon={ChevronDown} />
            </button>
            {menu && (
              <div className="cc-handoff-menu" role="menu">
                {targets.map((e) => (
                  <button
                    key={e}
                    role="menuitem"
                    className={`cc-menu-item${e === to ? ' on' : ''}`}
                    onClick={() => {
                      setTarget(e)
                      void go(e)
                    }}
                  >
                    {ENGINE_NAME[e]}로 넘기기
                  </button>
                ))}
              </div>
            )}
          </span>
        )}
        <button className="cx-btn" disabled={busy} title="한도가 초기화될 때까지 이 방에서는 다시 묻지 않아요" onClick={dismiss}>
          닫기
        </button>
      </span>
    </div>
  )
}

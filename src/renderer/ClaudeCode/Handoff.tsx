// [cc] 기능 B: the shared handoff action (room menu "다른 AI로 이어가기 ▸", 한도 안내) and WHEN the "이 대화를 Codex로
// 넘길까요?" offer is due (useHandoffOffer). The offer itself is drawn by the one line above the input
// (LimitAdvisor.tsx). Limits come from the usage area (useLimits, read only).
// Closing keeps the offer closed for this room until the limit window resets.
import { useEffect, useMemo, useState } from 'react'
import { ccEnginesOn, type CcEffort, type CcEngine, type CcMessage, type CcRoom } from '../../shared/ipc'
import { useLimits } from '../StatusBar'
import { limitTop } from '../StatusBar/format'
import { setPrefill } from './drafts'
import { LIMIT_ERR_RE } from './errorExplain'
import { useAlertPct } from './LimitsSection'
import { goToRoom } from './nav'
import { refreshStatus, upsertRoom, useCc } from './store'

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

export interface HandoffOffer {
  /** the offer applies right now (not running, limit reached or a limit error, somewhere to hand it to) */
  due: boolean
  /** closed by the user until the limit window resets */
  snoozed: boolean
  targets: CcEngine[]
  /** highest limit % of the room's engine (null: unknown, e.g. Antigravity) */
  pct: number | null
  /** the offer is due because the last run stopped with a limit error, not because of the % */
  byError: boolean
  /** [닫기]: keep it closed until the fullest window resets (5 hours when that is unknown) */
  snooze: () => void
}

/** "한도가 찼으니 다른 AI로 넘길까요?": when it applies and whether the user closed it (per room). */
export function useHandoffOffer(room: CcRoom, messages: CcMessage[], running: boolean): HandoffOffer {
  const limits = useLimits()
  const alertPct = useAlertPct()
  const targets = useHandoffTargets(room)
  const [until, setUntil] = useState(() => readDismiss(room.id))
  useEffect(() => setUntil(readDismiss(room.id)), [room.id])

  const src = room.engine === 'antigravity' ? undefined : limits[room.engine]
  const pct = src && src.windows.length ? Math.round(limitTop(src)) : null
  const topWin = src?.windows.reduce((a, w) => (!a || w.usedPct > a.usedPct ? w : a), undefined as (typeof src.windows)[number] | undefined)
  const hitError = useMemo(() => limitError(messages), [messages])
  const now = Date.now()
  const over = pct !== null && pct >= alertPct

  const snooze = (): void => {
    const at = Date.now()
    const t = topWin?.resetsAt && topWin.resetsAt > at ? topWin.resetsAt : at + FALLBACK_SNOOZE_MS
    try {
      localStorage.setItem(dismissKey(room.id), String(t))
    } catch {
      /* ignore */
    }
    setUntil(t)
  }

  return {
    due: !running && (hitError || over) && targets.length > 0,
    snoozed: now < until,
    targets,
    pct,
    byError: hitError && !over,
    snooze
  }
}

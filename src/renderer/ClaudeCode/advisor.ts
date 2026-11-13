// [usage] 한도 도우미 (renderer side, shared by LimitsSection / LimitAdvisor / Schedules): preferences store and the
// wording of the forecast. The numbers (rate, exhaustAt) are computed in main (src/main/usage/limits.ts) and are
// ESTIMATES from recent readings, never official values.
import { useEffect, useSyncExternalStore } from 'react'
import type { LimitAdvisorPrefs, LimitWindow } from '../../shared/ipc'

let prefs: LimitAdvisorPrefs = { enabled: true, deferOff: [] }
let loaded = false
const listeners = new Set<() => void>()
const set = (p: LimitAdvisorPrefs): void => {
  prefs = p
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useAdvisorPrefs(): LimitAdvisorPrefs {
  const p = useSyncExternalStore(subscribe, () => prefs)
  useEffect(() => {
    if (loaded) return
    loaded = true
    window.hub
      .invoke('usage:advisorPrefs')
      .then(set)
      .catch(() => {
        loaded = false
      })
  }, [])
  return p
}

export const setAdvisorEnabled = (enabled: boolean): Promise<void> =>
  window.hub.invoke('usage:advisorPrefs', { enabled }).then(set)

export const setScheduleDefer = (id: string, defer: boolean): Promise<void> =>
  window.hub.invoke('usage:advisorPrefs', { schedule: { id, defer } }).then(set)

// ---------- wording ----------
export const clock = (ms: number): string => {
  const d = new Date(ms)
  const t = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}월 ${d.getDate()}일 ${t}`
}

/** 40 -> "40분", 80 -> "1시간 20분" */
export function fmtSpan(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m < 60) return `${m}분`
  const h = Math.floor(m / 60)
  const r = m % 60
  if (h >= 48) return `${Math.round(h / 24)}일`
  return r ? `${h}시간 ${r}분` : `${h}시간`
}

export const FORECAST_TIP =
  '최근 사용 속도로 계산한 추정이에요. 공식 수치가 아니고, 사용 패턴이 바뀌면 달라질 수 있어요.'

/** 40 -> "40분", 80 -> "1시간", 150 -> "3시간", 40 h -> "2일" (one short unit: the small mark on a limit row) */
export function fmtSpanShort(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m < 60) return `${m}분`
  const h = Math.round(m / 60)
  return h >= 24 ? `${Math.round(h / 24)}일` : `${h}시간`
}

/**
 * Forecast of one window: null = show nothing (not enough data). `text` goes into the row's tooltip;
 * `left` (ms until the estimated exhaustion) is set only when it comes before the reset (warn).
 */
export function forecastLine(w: LimitWindow, now = Date.now()): { text: string; warn: boolean; left?: number } | null {
  if (w.confidence !== 'ok') return null
  if (w.resetsAt !== null && w.resetsAt <= now) return null
  if (w.exhaustAt && (w.resetsAt === null || w.exhaustAt < w.resetsAt)) {
    const left = w.exhaustAt - now
    if (left <= 0) return null
    return { text: `지금 속도면 약 ${fmtSpan(left)} 뒤 소진 (${clock(w.exhaustAt)}쯤)`, warn: true, left }
  }
  if (w.resetsAt !== null) return { text: `초기화(${clock(w.resetsAt)})까지 여유 있어요`, warn: false }
  return null
}

// [activity] Shared renderer store of AI working states (one activity:update subscription per window).
import { useSyncExternalStore } from 'react'
import type { ActivitySnapshot, ActivityState } from '../../shared/ipc'
import './activity.css'

let snap: ActivitySnapshot = { targets: [], services: {} }
let started = false
const listeners = new Set<() => void>()

function start(): void {
  if (started) return
  started = true
  const set = (s: ActivitySnapshot): void => {
    snap = s
    listeners.forEach((l) => l())
  }
  window.hub.on('activity:update', set)
  void window.hub.invoke('activity:get').then(set)
}

export function useActivity(): ActivitySnapshot {
  start()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snap
  )
}

export const STATE_LABEL: Record<ActivityState, string> = {
  idle: '',
  working: '일하는 중',
  done: '답변 완료',
  approval: '승인 필요'
}

/** CSS class for a badge dot: '' when idle. */
export const actClass = (s: ActivityState | undefined, failed = false): string =>
  s && s !== 'idle' ? ` act-${s}${s === 'done' && failed ? ' act-failed' : ''}` : ''

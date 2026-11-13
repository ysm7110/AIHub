// [update] One shared store for the badge and the panel (status + log of the running update).
import { useEffect, useSyncExternalStore } from 'react'
import type { UpdateStatus } from '../../shared/ipc'

let status: UpdateStatus | null = null
let log: string[] = []
let started = false
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach((l) => l())
const LOG_MAX = 1000

function start(): void {
  if (started) return
  started = true
  window.hub.on('update:status', (s) => {
    status = s
    notify()
  })
  window.hub.on('update:log', ({ lines }) => {
    log = [...log, ...lines].slice(-LOG_MAX)
    notify()
  })
  void window.hub.invoke('update:getStatus').then((s) => {
    status = s
    notify()
  })
  void window.hub.invoke('update:getLog').then((l) => {
    log = [...l, ...log].slice(-LOG_MAX)
    notify()
  })
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useUpdateStatus(): UpdateStatus | null {
  useEffect(start, [])
  return useSyncExternalStore(subscribe, () => status)
}

export function useUpdateLog(): string[] {
  useEffect(start, [])
  return useSyncExternalStore(subscribe, () => log)
}

/** A new run clears the log in main: mirror that here. */
export function resetLogView(): void {
  log = []
  notify()
}

export const shortDate = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
}

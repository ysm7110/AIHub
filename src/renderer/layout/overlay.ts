// [shell] Any app UI drawn over the pane area (popover, modal, side panel) must call useOverlay(true)
// while visible: web views are native layers that always draw on top, so the shell hides them.
import { useEffect, useSyncExternalStore } from 'react'

let count = 0
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach((l) => l())

export function useOverlay(open: boolean): void {
  useEffect(() => {
    if (!open) return
    count++
    notify()
    return () => {
      count--
      notify()
    }
  }, [open])
}

/** Shell only: true while any overlay is open. */
export function useAnyOverlayOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => count > 0
  )
}

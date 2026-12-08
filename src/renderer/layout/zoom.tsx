// [shell] 앱 배율 in the renderer: applies the zoom main decided (per monitor), keeps the factor for view
// coordinates, and shows a short "배율 90% (이 모니터)" notice.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ZoomInfo } from '../../shared/ipc'

let factor = 1
const listeners = new Set<() => void>()
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

function apply(z: ZoomInfo): void {
  window.hub.setZoomFactor(z.factor)
  if (z.factor !== factor) {
    factor = z.factor
    listeners.forEach((l) => l())
  }
}

/** Window px per CSS px. getBoundingClientRect() values (CSS px) x this = what the main process needs for native views. */
export function useZoomFactor(): number {
  return useSyncExternalStore(subscribe, () => factor)
}

/** Mount once in AppLayout. */
export function useAppZoom(): { notice: string } {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let timer: number | undefined
    void window.hub.invoke('shell:zoomGet').then(apply)
    const off = window.hub.on('shell:zoom', (z) => {
      apply(z)
      if (!z.notify) return
      setNotice(`배율 ${z.pct}% (이 모니터)`)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setNotice(''), 1800)
    })
    // a reload / window show can reset the page zoom: ask again
    const again = window.hub.on('shell:shown', () => void window.hub.invoke('shell:zoomGet').then(apply))
    return () => {
      off()
      again()
      window.clearTimeout(timer)
    }
  }, [])
  return { notice }
}

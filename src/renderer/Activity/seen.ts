// [activity] Tells main what the user can see (visible pane services + open Claude Code rooms),
// so "답변 완료" clears once the user looks at it. Main adds its own window-focus check.
import { useEffect } from 'react'
import type { LayoutState } from '../../shared/ipc'
import { emitApp } from '../layout/appBus'

let services: string[] = []
const paneRooms = new Map<number, string>()
let timer: number | undefined

function report(): void {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    void window.hub.invoke('activity:seen', { services, ccRooms: [...new Set(paneRooms.values())] })
  }, 80)
}

/** ClaudeCodePane (Claude Code / Codex): the room open in a pane (null = none / unmounted). */
export function setPaneRoom(pane: number, roomId: string | null): void {
  if (roomId) paneRooms.set(pane, roomId)
  else paneRooms.delete(pane)
  report()
}

/** AppLayout: report visible services; route activity:focus (mini window / toast / jump shortcut) to tabs. */
export function useActivityShell(layout: LayoutState): void {
  const key = layout.panes.slice(0, layout.count).join('|')
  useEffect(() => {
    services = key.split('|').filter(Boolean)
    report()
  }, [key])

  useEffect(
    () =>
      window.hub.on('activity:focus', ({ serviceId, roomId }) => {
        emitApp('tab:selectService', { serviceId })
        if (roomId) emitApp('cc:openRoom', { roomId, serviceId })
      }),
    []
  )
}

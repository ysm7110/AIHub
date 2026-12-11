// [shell] Renderer-side event bus between areas (shortcuts -> broadcast bar, prompt library -> tab, ...).
// Add new events here (one line each).
import { useEffect, useRef } from 'react'

export interface AppEventMap {
  /** Show/hide the broadcast (한 번에 보내기) bar. open omitted = toggle */
  'broadcast:toggle': { open?: boolean }
  /** Put text into the broadcast input (prompt library) and open the bar */
  'broadcast:insert': { text: string }
  /** Select the n-th visible tab (0-based), e.g. Ctrl+1..9 */
  'tab:selectIndex': { index: number }
  /** Open an app panel. open = a folded line of that settings section to show opened ('roomCommon') */
  'panel:open': { panel: 'settings' | 'prompts' | 'customEditor' | 'usage'; section?: string; open?: string }
  /** No settings / prompts / custom editor panel is up any more (not sent when one panel replaces another, nor for
   *  'usage', which has its own host). The room dialog hides while such a panel is up and comes back on this. */
  'panel:closed': Record<string, never>
  /** Active (focused) service changed; serviceId may be '' */
  'tab:active': { serviceId: string }
  /** [activity] Show this service (focus its pane if already visible, else put it in the focused pane) */
  'tab:selectService': { serviceId: string }
  /** [activity] Open this room in the Claude Code / Codex pane showing serviceId (absent = any CLI pane) */
  'cc:openRoom': { roomId: string; serviceId?: string }
  /** [prompts] Put text into the message box of the Claude Code / Codex room that is currently shown (does not send) */
  'cc:insertText': { text: string; /** the receiving Composer sets this to true (synchronously) so the sender knows a room took it */ handled?: boolean }
  /** [terminal] Show the terminal tab and open a new session there. cwd absent = user home; shell absent = default (PowerShell) */
  'terminal:open': { cwd?: string; shell?: 'powershell' | 'cmd' | 'gitbash' }
}

type Key = keyof AppEventMap
const target = new EventTarget()

export function emitApp<K extends Key>(event: K, payload: AppEventMap[K]): void {
  target.dispatchEvent(new CustomEvent(event, { detail: payload }))
}

export function onApp<K extends Key>(event: K, fn: (p: AppEventMap[K]) => void): () => void {
  const l = (e: Event): void => fn((e as CustomEvent<AppEventMap[K]>).detail)
  target.addEventListener(event, l)
  return () => target.removeEventListener(event, l)
}

/** React hook: subscribe for the component's lifetime (latest callback is always used). */
export function useAppEvent<K extends Key>(event: K, fn: (p: AppEventMap[K]) => void): void {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => onApp(event, (p) => ref.current(p)), [event])
}

/** Last known active service id (for features like "insert into current tab"). */
let activeServiceId = ''
onApp('tab:active', ({ serviceId }) => {
  activeServiceId = serviceId
})
export const getActiveServiceId = (): string => activeServiceId

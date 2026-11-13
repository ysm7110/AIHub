// [cc] Room sidebar in a very narrow pane (e.g. 4칸 분할): display only.
// Pane width <= PANE_NARROW_PX: the sidebar is folded no matter what the saved "목록 열림" choice is (the saved
// choice is not touched, so the list comes back when the pane gets wide again). The list button then opens the
// sidebar OVER the chat; picking a room, clicking outside or Esc closes it.
// The width is measured on the pane itself (ResizeObserver), like the "@container cc-chat" rules in claude-code.css.
import { useCallback, useEffect, useState } from 'react'

export const PANE_NARROW_PX = 420

export interface Sidebar {
  /** put on the pane root (.cc-pane) */
  paneRef: (el: HTMLElement | null) => void
  /** the pane is too narrow for a sidebar next to the chat */
  narrow: boolean
  /** draw the sidebar now */
  open: boolean
  /** drawn over the chat (narrow pane): needs the click-away layer */
  overlay: boolean
  /** the list button */
  toggle: () => void
  /** a room was picked / clicked outside */
  close: () => void
}

export function useSidebar(savedOpen: boolean, toggleSaved: () => void): Sidebar {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [peek, setPeek] = useState(false)

  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      if (w > 0) setNarrow(w <= PANE_NARROW_PX) // 0 = hidden tab: keep the last answer
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])

  useEffect(() => {
    if (!narrow) setPeek(false)
  }, [narrow])

  useEffect(() => {
    if (!peek) return
    const esc = (e: KeyboardEvent): void => {
      // a dialog or a menu opened from the list handles its own Esc first
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.cx-backdrop, .cc-menu')) return
      setPeek(false)
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [peek])

  const close = useCallback(() => setPeek(false), [])
  const togglePeek = useCallback(() => setPeek((v) => !v), [])

  return {
    paneRef: setEl,
    narrow,
    open: narrow ? peek : savedOpen,
    overlay: narrow && peek,
    toggle: narrow ? togglePeek : toggleSaved,
    close
  }
}

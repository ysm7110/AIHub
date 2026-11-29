// [shell] 포커스 진단 (renderer side): tells main when a text box of the app loses focus and where the focus went.
// Only element names are sent (tag, id, first class): never what was typed. Main ignores the notes while the
// diagnosis is off (설정 > 일반), so this stays a cheap no-op then. See src/main/windows/focusDiag.ts.
import { useEffect } from 'react'

const name = (el: Element | null): string => {
  if (!el) return 'none'
  const tag = el.tagName.toLowerCase()
  const id = el.id ? `#${el.id}` : ''
  const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : ''
  return `${tag}${id}${cls}`.replace(/[^\w.#\-가-힣]/g, '').slice(0, 60)
}

const isTextBox = (el: Element | null): boolean =>
  !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || (el as HTMLElement).isContentEditable === true)

export function useFocusDiag(): void {
  useEffect(() => {
    const onOut = (e: FocusEvent): void => {
      const from = e.target as Element | null
      if (!isTextBox(from)) return
      const gone = !from?.isConnected
      // a moment later: where the focus settled (the next element is not focused yet during focusout)
      window.setTimeout(() => {
        const to = document.activeElement
        // Same element AND the page still has the keyboard = it came straight back. When the keyboard went to a
        // website view or another window, the box stays document.activeElement: that is the case being looked for.
        if (to === from && document.hasFocus()) return
        const what = `${name(from)}${gone || !from?.isConnected ? '(화면에서 사라짐)' : ''} => ${name(to)} [문서 포커스=${document.hasFocus()}]`
        void window.hub.invoke('shell:focusNote', { what }).catch(() => undefined)
      }, 60)
    }
    document.addEventListener('focusout', onOut, true)
    return () => document.removeEventListener('focusout', onOut, true)
  }, [])
}

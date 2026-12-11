// [custom] Entry points for the customization area.
// - <CustomToolbar/>: buttons at the right end of the tab bar
// - <CustomRoot/>: mounted once by the shell; owns modals, shortcut events, theme application
import { useEffect, useRef, useState } from 'react'
import { FileText, Palette, Send, Settings } from 'lucide-react'
import { CustomEditor } from '../CustomEditor'
import { emitApp, useAppEvent } from '../layout/appBus'
import { PromptLibrary } from '../PromptLibrary'
import { SettingsPanel } from './SettingsPanel'
import { applyTheme } from './theme'
import './settings.css'

type Panel = 'settings' | 'prompts' | 'customEditor'

export function CustomToolbar(): React.JSX.Element {
  const [broadcastKey, setBroadcastKey] = useState('Control+Shift+B')
  useEffect(() => {
    const load = (): void => void window.hub.invoke('custom:getSettings').then((s) => setBroadcastKey(s.shortcuts.broadcast))
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])
  const fmt = (a: string): string => a.replace(/Control/g, 'Ctrl')

  return (
    <div className="cx-tool">
      <button
        className="cx-icon-btn"
        data-testid="toolbar-broadcast"
        title={`한 번에 보내기 (${fmt(broadcastKey)})`}
        onClick={() => emitApp('broadcast:toggle', {})}
      >
        <Send size={14} strokeWidth={1.75} aria-hidden />
        <span className="cx-lbl">한 번에</span>
      </button>
      <button className="cx-icon-btn" title="프롬프트 라이브러리" aria-label="프롬프트 라이브러리" onClick={() => emitApp('panel:open', { panel: 'prompts' })}>
        <FileText size={14} strokeWidth={1.75} aria-hidden />
        <span className="cx-lbl">프롬프트</span>
      </button>
      <button className="cx-icon-btn" title="사이트 커스텀 편집기" aria-label="사이트 커스텀 편집기" onClick={() => emitApp('panel:open', { panel: 'customEditor' })}>
        <Palette size={14} strokeWidth={1.75} aria-hidden />
        <span className="cx-lbl">커스텀</span>
      </button>
      <button className="cx-icon-btn" title="설정" aria-label="설정" onClick={() => emitApp('panel:open', { panel: 'settings' })}>
        <Settings size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}

export function CustomRoot(): React.JSX.Element | null {
  const [panel, setPanel] = useState<{ id: Panel; section?: string; open?: string } | null>(null)

  // Apply the saved theme at startup
  useEffect(() => {
    void window.hub.invoke('custom:getSettings').then((s) => applyTheme(s.theme))
  }, [])

  // In-app shortcuts caught by the main process (work even when a web view has focus)
  useEffect(
    () =>
      window.hub.on('custom:shortcut', (p) => {
        if (p.action === 'broadcast') emitApp('broadcast:toggle', {})
        else emitApp('tab:selectIndex', { index: p.index })
      }),
    []
  )

  useAppEvent('panel:open', ({ panel: p, section, open }) => {
    if (p === 'settings' || p === 'prompts' || p === 'customEditor') setPanel({ id: p, section, open })
  })

  // told only when no panel is left (not when one replaces another), and from an effect: by then the closed
  // panel's own clean-up (a last save) has run
  const had = useRef(false)
  useEffect(() => {
    if (!panel && had.current) emitApp('panel:closed', {})
    had.current = !!panel
  }, [panel])

  const close = (): void => setPanel(null)
  if (!panel) return null
  if (panel.id === 'settings') return <SettingsPanel initialSection={panel.section} initialOpen={panel.open} onClose={close} />
  if (panel.id === 'prompts') return <PromptLibrary onClose={close} />
  return <CustomEditor onClose={close} />
}

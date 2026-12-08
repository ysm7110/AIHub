// [shell] Handlers for shell:* channels.
import { ShellChannels, type LayoutState, type ServiceInfo } from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { getMainWindow } from '../windows/mainWindow'
import { getZoomInfo, setZoom } from '../windows/monitor'
import { listServices } from '../services'
import { settings } from '../storage/settings'
import { handle } from './handle'

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function sanitizeLayout(l: LayoutState): LayoutState {
  const count = [1, 2, 3, 4].includes(l.count) ? l.count : 1
  const direction = l.direction === 'grid' && count === 4 ? 'grid' : l.direction === 'column' ? 'column' : 'row'
  return {
    count,
    direction,
    ratios: Array.isArray(l.ratios) ? l.ratios.filter(isNum).slice(0, 4) : [1],
    panes: Array.isArray(l.panes) ? l.panes.map(String).slice(0, 4) : [],
    focused: isNum(l.focused) ? Math.min(Math.max(0, l.focused), count - 1) : 0
  }
}

/** Visible tabs: registry order, then settings.services.order, minus settings.services.hidden.
 *  [cc] kind 'antigravity' tabs only while Antigravity is switched on (settings antigravity.enabled). */
export function visibleServices(): ServiceInfo[] {
  const { hidden = [], order = [] } = settings().get('services') ?? {}
  const agyOn = agyAllowed()
  const all = listServices().filter((s) => !hidden.includes(s.id) && (agyOn || s.kind !== 'antigravity'))
  const rank = (id: string): number => {
    const i = order.indexOf(id)
    return i === -1 ? order.length + all.findIndex((s) => s.id === id) : i
  }
  return all.sort((a, b) => rank(a.id) - rank(b.id))
}

export function registerShellIpc(): void {
  // Any area that changes services emits 'services:changed'; the tab bar reloads.
  hubEvents.on('services:changed', () => getMainWindow()?.webContents.send('shell:servicesChanged'))

  handle(ShellChannels.getState, () => {
    const s = settings()
    return {
      services: visibleServices(),
      layout: s.get('layout.current'),
      ratiosByMode: s.get('layout.ratiosByMode'),
      presets: s.get('layout.presets')
    }
  })

  handle(ShellChannels.saveLayout, ({ layout, ratiosByMode }) => {
    const s = settings()
    s.set('layout.current', sanitizeLayout(layout))
    s.set('layout.ratiosByMode', ratiosByMode ?? {})
  })

  handle(ShellChannels.savePreset, ({ name, layout }) => {
    const key = String(name).trim().slice(0, 40)
    const presets = { ...settings().get('layout.presets') }
    if (key) presets[key] = sanitizeLayout(layout)
    settings().set('layout.presets', presets)
    return presets
  })

  handle('shell:zoomGet', () => getZoomInfo())
  handle('shell:zoomSet', ({ pct }) => setZoom({ pct }))

  handle(ShellChannels.deletePreset,({ name }) => {
    const presets = { ...settings().get('layout.presets') }
    delete presets[name]
    settings().set('layout.presets', presets)
    return presets
  })
}

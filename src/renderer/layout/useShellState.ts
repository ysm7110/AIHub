// [shell] Loads/saves tabs + split layout through shell:* IPC.
import { useCallback, useEffect, useRef, useState } from 'react'
import { isExternalMode, type LayoutState, type ServiceInfo, type SplitDirection } from '../../shared/ipc'
import { emitApp, useAppEvent } from './appBus'
import { modeKey, normalizeRatios } from './layoutMath'

export interface ShellModel {
  ready: boolean
  services: ServiceInfo[]
  layout: LayoutState
  presets: Record<string, LayoutState>
  selectTab: (serviceId: string) => void
  setPaneService: (pane: number, serviceId: string) => void
  focusPane: (pane: number) => void
  setMode: (count: LayoutState['count'], direction: SplitDirection) => void
  setRatios: (ratios: number[], persist: boolean) => void
  savePreset: (name: string) => Promise<void>
  applyPreset: (name: string) => void
  deletePreset: (name: string) => Promise<void>
}

const EMPTY: LayoutState = { count: 1, direction: 'row', ratios: [1], panes: [], focused: 0 }

/** Put serviceId into slot `pane`; if it is already shown in another slot, swap them. */
function assign(panes: string[], pane: number, serviceId: string): string[] {
  const next = [...panes]
  const from = next.indexOf(serviceId)
  if (from !== -1 && from !== pane) next[from] = next[pane] ?? ''
  next[pane] = serviceId
  return next
}

/** Ensure the first `count` slots hold distinct, existing services where possible. */
function fillPanes(panes: string[], count: number, services: ServiceInfo[]): string[] {
  const ids = services.map((s) => s.id)
  const next = Array.from({ length: Math.max(4, panes.length) }, (_, i) =>
    ids.includes(panes[i]) ? panes[i] : ''
  )
  for (let i = 0; i < count; i++) {
    if (next[i] && next.indexOf(next[i]) === i) continue
    const unused = ids.find((id) => !next.slice(0, count).includes(id))
    next[i] = unused ?? ''
  }
  return next
}

export function useShellState(): ShellModel {
  const [ready, setReady] = useState(false)
  const [services, setServices] = useState<ServiceInfo[]>([])
  const [layout, setLayout] = useState<LayoutState>(EMPTY)
  const [presets, setPresets] = useState<Record<string, LayoutState>>({})
  const ratiosByMode = useRef<Record<string, number[]>>({})
  const saveTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const load = (): void => {
      void window.hub.invoke('shell:getState').then((s) => {
        ratiosByMode.current = s.ratiosByMode ?? {}
        const l = s.layout
        setServices(s.services)
        setPresets(s.presets ?? {})
        setLayout({
          ...l,
          ratios: normalizeRatios(l.count, l.direction, l.ratios),
          panes: fillPanes(l.panes, l.count, s.services)
        })
        setReady(true)
      })
    }
    load()
    return window.hub.on('shell:servicesChanged', load)
  }, [])

  // Tell other areas which service is active (focused pane)
  const activeId = layout.panes[layout.count === 1 ? 0 : layout.focused] ?? ''
  useEffect(() => emitApp('tab:active', { serviceId: activeId }), [activeId])

  const persist = useCallback((next: LayoutState) => {
    ratiosByMode.current[modeKey(next.count, next.direction)] = next.ratios
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      void window.hub.invoke('shell:saveLayout', { layout: next, ratiosByMode: ratiosByMode.current })
    }, 300)
  }, [])

  const update = useCallback(
    (fn: (l: LayoutState) => LayoutState, save = true) => {
      setLayout((prev) => {
        const next = fn(prev)
        if (save) persist(next)
        return next
      })
    },
    [persist]
  )

  const selectTab = useCallback(
    (id: string) => update((l) => ({ ...l, panes: assign(l.panes, l.count === 1 ? 0 : l.focused, id) })),
    [update]
  )

  useAppEvent('tab:selectIndex', ({ index }) => {
    const s = services[index]
    if (!s) return
    // Same as clicking the tab: external services open in the default browser, panes stay as they are
    if (isExternalMode(s)) void window.hub.invoke('views:openExternal', { serviceId: s.id })
    else selectTab(s.id)
  })

  useAppEvent('tab:selectService', ({ serviceId }) => {
    if (!services.some((s) => s.id === serviceId)) return
    const shownAt = layout.panes.slice(0, layout.count).indexOf(serviceId)
    if (shownAt === -1) selectTab(serviceId)
    else if (layout.count > 1 && layout.focused !== shownAt) update((l) => ({ ...l, focused: shownAt }))
  })

  const setPaneService = useCallback(
    (pane: number, id: string) => update((l) => ({ ...l, focused: pane, panes: assign(l.panes, pane, id) })),
    [update]
  )

  const focusPane = useCallback((pane: number) => update((l) => ({ ...l, focused: pane })), [update])

  const setMode = useCallback(
    (count: LayoutState['count'], direction: SplitDirection) =>
      update((l) => {
        const dir: SplitDirection = direction === 'grid' && count !== 4 ? 'row' : direction
        return {
          ...l,
          count,
          direction: dir,
          ratios: normalizeRatios(count, dir, ratiosByMode.current[modeKey(count, dir)]),
          panes: fillPanes(l.panes, count, services),
          focused: Math.min(l.focused, count - 1)
        }
      }),
    [update, services]
  )

  const setRatios = useCallback(
    (ratios: number[], save: boolean) => update((l) => ({ ...l, ratios }), save),
    [update]
  )

  const savePreset = useCallback(
    async (name: string) => {
      setPresets(await window.hub.invoke('shell:savePreset', { name, layout }))
    },
    [layout]
  )

  const applyPreset = useCallback(
    (name: string) => {
      const p = presets[name]
      if (!p) return
      update(() => ({
        ...p,
        ratios: normalizeRatios(p.count, p.direction, p.ratios),
        panes: fillPanes(p.panes, p.count, services)
      }))
    },
    [presets, services, update]
  )

  const deletePreset = useCallback(async (name: string) => {
    setPresets(await window.hub.invoke('shell:deletePreset', { name }))
  }, [])

  return {
    ready,
    services,
    layout,
    presets,
    selectTab,
    setPaneService,
    focusPane,
    setMode,
    setRatios,
    savePreset,
    applyPreset,
    deletePreset
  }
}

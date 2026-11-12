// [usage] Usage hooks + UsagePanelHost. The bottom status bar was removed; the panel opens via emitApp('panel:open', {panel:'usage'}).
import { useEffect, useState } from 'react'
import type { UsageLimits, UsageStatus } from '../../shared/ipc'
import { useAppEvent } from '../layout/appBus'
import { UsagePanel } from '../UsagePanel'
import './StatusBar.css'

export function useUsageStatuses(): UsageStatus[] {
  const [list, setList] = useState<UsageStatus[]>([])
  const [visibleIds, setVisibleIds] = useState<string[] | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.hub.invoke('shell:getState').then((s) => alive && setVisibleIds(s.services.map((x) => x.id)))
    }
    load()
    const off = window.hub.on('shell:servicesChanged', load)
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.hub.invoke('usage:getStatus').then((s) => alive && setList(s))
    const off = window.hub.on('usage:update', setList)
    // refresh periodically so relative times ("N분 뒤") and day rollover stay current
    const t = window.setInterval(() => {
      void window.hub.invoke('usage:getStatus').then((s) => alive && setList(s))
    }, 60_000)
    return () => {
      alive = false
      off()
      window.clearInterval(t)
    }
  }, [])

  return visibleIds ? list.filter((s) => visibleIds.includes(s.serviceId)) : list
}

export function useLimits(): UsageLimits {
  const [limits, setLimits] = useState<UsageLimits>({})
  useEffect(() => {
    let alive = true
    void window.hub.invoke('usage:limits').then((l) => alive && setLimits(l))
    const off = window.hub.on('usage:limitsUpdate', setLimits)
    return () => {
      alive = false
      off()
    }
  }, [])
  return limits
}

/** Renders nothing; opens the UsagePanel when 'panel:open' {panel:'usage'} arrives. */
export function UsagePanelHost(): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  useAppEvent('panel:open', (p) => {
    if (p.panel === 'usage') setOpen(true)
  })
  return open ? <UsagePanelLoaded onClose={() => setOpen(false)} /> : null
}

function UsagePanelLoaded({ onClose }: { onClose: () => void }): React.JSX.Element {
  const statuses = useUsageStatuses()
  const limits = useLimits()
  return <UsagePanel statuses={statuses} limits={limits} onClose={onClose} />
}

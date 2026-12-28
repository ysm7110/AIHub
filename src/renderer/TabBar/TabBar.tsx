// [shell] Service tabs + split controls + layout presets.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Columns2, Ellipsis, ExternalLink, LayoutGrid, Rows2, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { isExternalMode, type ActivityState, type LayoutState, type ServiceInfo, type SplitDirection } from '../../shared/ipc'
import { actClass, STATE_LABEL, useActivity } from '../Activity/useActivity'
import { emitApp } from '../layout/appBus'
import { useOverlay } from '../layout/overlay'
import { useUsageStatuses } from '../StatusBar'
import { fitTabs } from '../layout/tabFit'
import cfg from '../layout/tabbar.config.json'
import { TabIcon } from './tabIcons'
import type { ShellModel } from '../layout/useShellState'

/** px: gap between tabs (styles.css .tabs-wrap) and the width reserved for the [more] button */
const TAB_GAP = 2
const MORE_W = 34

interface Props {
  shell: ShellModel
  /** Extra buttons from the customization area, drawn at the right end */
  toolbar?: React.ReactNode
  /** short notice drawn in the bar (앱 배율 changes) */
  notice?: string
}

const COUNTS: LayoutState['count'][] = [1, 2, 3, 4]
const DIRS: { dir: SplitDirection; Icon: LucideIcon; title: string }[] = [
  { dir: 'row', Icon: Columns2, title: '가로로 나란히' },
  { dir: 'column', Icon: Rows2, title: '세로로 쌓기' },
  { dir: 'grid', Icon: LayoutGrid, title: '격자 (4분할)' }
]

export function TabBar({ shell, toolbar, notice }: Props): React.JSX.Element {
  const { services, layout } = shell
  const shown = layout.panes.slice(0, layout.count)
  const activeId = layout.panes[layout.count === 1 ? 0 : layout.focused]
  const activity = useActivity()
  const barRef = useRef<HTMLElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  // 줄 자체의 너비로 모양을 정한다 (창 너비가 아니라). 기준은 tabbar.config.json
  const [compact, setCompact] = useState(false)
  const [fit, setFit] = useState<boolean[] | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const bar = barRef.current
    const wrap = wrapRef.current
    const meas = measureRef.current
    if (!bar || !wrap || !meas) return
    const ro = new ResizeObserver(() => {
      setCompact(bar.clientWidth < cfg.compactBelow)
      setTick((t) => t + 1)
    })
    ro.observe(bar)
    ro.observe(wrap)
    ro.observe(meas)
    return () => ro.disconnect()
  }, [])

  const injectErrors: Record<string, string> = {}
  for (const u of useUsageStatuses()) if (u.injectError) injectErrors[u.serviceId] = u.injectError

  // 어떤 탭이 들어가는지 계산: 숨은 측정 줄(.tabs-measure)에서 자연 너비를 재서 맞춘다. 활성 탭은 항상 보인다.
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const meas = measureRef.current
    if (!wrap || !meas) return
    const widths = Array.from(meas.children).map((c) => Math.ceil(c.getBoundingClientRect().width))
    const next = fitTabs(widths, services.findIndex((s) => s.id === activeId), wrap.clientWidth, TAB_GAP, MORE_W)
    setFit((old) => (old && old.length === next.length && old.every((v, i) => v === next[i]) ? old : next))
  })
  void tick

  const isShown = (i: number): boolean => !fit || fit[i] !== false
  const hidden = services.filter((_, i) => !isShown(i))

  const pick = (s: ServiceInfo): void => {
    if (isExternalMode(s)) void window.hub.invoke('views:openExternal', { serviceId: s.id })
    else shell.selectTab(s.id)
  }

  const renderTab = (s: ServiceInfo, measure: boolean): React.JSX.Element => (
    <button
      key={s.id}
      className={`tab${shown.includes(s.id) ? ' visible' : ''}${s.id === activeId ? ' active' : ''}`}
      tabIndex={measure ? -1 : undefined}
      onClick={measure ? undefined : () => pick(s)}
      title={
        measure
          ? undefined
          : `${s.name}\n${isExternalMode(s) ? '기본 브라우저에서 열기' : layout.count > 1 ? '선택된 칸(보라색 테두리)에 표시' : s.url}${
              // red dot = the last run ended with an error (same words as the room list)
              activity.services[s.id]
                ? `\n${activity.services[s.id] === 'done' && activity.failedServices?.includes(s.id) ? '오류로 멈춤' : STATE_LABEL[activity.services[s.id]]}`
                : ''
            }`
      }
    >
      <TabIcon id={s.id} />
      <span className="tab-name">{s.name}</span>
      {activity.services[s.id] && <span className={`dot${actClass(activity.services[s.id], !!activity.failedServices?.includes(s.id))}`} />}
      {injectErrors[s.id] && (
        <span
          className="tab-warn"
          role={measure ? undefined : 'button'}
          tabIndex={measure ? undefined : 0}
          title={measure ? undefined : `${injectErrors[s.id]}\n클릭: 사용량 상세`}
          onClick={
            measure
              ? undefined
              : (e) => {
                  e.stopPropagation()
                  emitApp('panel:open', { panel: 'usage' })
                }
          }
          onKeyDown={
            measure
              ? undefined
              : (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    emitApp('panel:open', { panel: 'usage' })
                  }
                }
          }
        >
          <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
        </span>
      )}
      {isExternalMode(s) && <ExternalLink className="ext-mark" size={12} strokeWidth={1.75} aria-hidden />}
    </button>
  )

  return (
    <header className={`tabbar${compact ? ' compact' : ''}`} ref={barRef}>
      <div className="tabs-wrap" ref={wrapRef}>
        <nav className="tabs">{services.map((s, i) => (isShown(i) ? renderTab(s, false) : null))}</nav>
        {hidden.length > 0 && <MoreMenu hidden={hidden} activity={activity.services} failed={activity.failedServices} onPick={pick} />}
        <div className="tabs-measure" aria-hidden ref={measureRef}>
          {services.map((s) => renderTab(s, true))}
        </div>
      </div>

      {compact ? (
        <ViewMenu shell={shell} />
      ) : (
        <div className="split-controls">
          <CountSeg shell={shell} />
          <DirSeg shell={shell} />
          <PresetMenu shell={shell} />
        </div>
      )}
      {toolbar}
      {notice && (
        <div className="zoom-notice" role="status">
          {notice}
        </div>
      )}
    </header>
  )
}

/** Close on outside click / Escape; web views hide while open. */
function usePopover(): { open: boolean; setOpen: (v: boolean | ((o: boolean) => boolean)) => void; ref: React.RefObject<HTMLDivElement | null> } {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useOverlay(open)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])
  return { open, setOpen, ref }
}

function MoreMenu({ hidden, activity, failed, onPick }: { hidden: ServiceInfo[]; activity: Record<string, ActivityState | undefined>; failed?: string[]; onPick: (s: ServiceInfo) => void }): React.JSX.Element {
  const { open, setOpen, ref } = usePopover()
  const word = (s: ServiceInfo): string => {
    const st = activity[s.id]
    return !st ? '' : st === 'done' && failed?.includes(s.id) ? '오류로 멈춤' : STATE_LABEL[st]
  }
  // a tab in here that waits for an answer must not go unnoticed: its state shows on the button too
  const urgent =
    hidden.find((s) => activity[s.id] === 'approval') ??
    hidden.find((s) => activity[s.id] && failed?.includes(s.id)) ??
    hidden.find((s) => activity[s.id])
  const tip = `탭 ${hidden.length}개 더 보기${hidden.filter((s) => activity[s.id]).map((s) => `\n${s.name}: ${word(s)}`).join('')}`
  return (
    <div ref={ref} className="more-wrap">
      <button className="more-btn" onClick={() => setOpen((o) => !o)} title={tip} aria-label={tip} data-testid="tabs-more">
        <Ellipsis size={16} strokeWidth={1.75} aria-hidden />
        {urgent && <span className={`dot${actClass(activity[urgent.id], !!failed?.includes(urgent.id))}`} />}
      </button>
      {open && (
        <div className="popover more-pop">
          <ul>
            {hidden.map((s) => (
              <li key={s.id}>
                <button
                  className="apply"
                  onClick={() => {
                    onPick(s)
                    setOpen(false)
                  }}
                >
                  <TabIcon id={s.id} /> {s.name}
                  {activity[s.id] && (
                    <>
                      <span className={`dot${actClass(activity[s.id], !!failed?.includes(s.id))}`} />
                      <small>{word(s)}</small>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function CountSeg({ shell }: { shell: ShellModel }): React.JSX.Element {
  const { layout } = shell
  return (
    <div className="seg" role="group" aria-label="분할 개수">
      {COUNTS.map((n) => (
        <button
          key={n}
          className={layout.count === n ? 'on' : ''}
          title={n === 1 ? '분할 없음' : `${n}분할`}
          onClick={() => shell.setMode(n, layout.direction)}
        >
          {n}
        </button>
      ))}
    </div>
  )
}

function DirSeg({ shell }: { shell: ShellModel }): React.JSX.Element {
  const { layout } = shell
  return (
    <div className="seg" role="group" aria-label="분할 방향">
      {DIRS.map((d) => (
        <button
          key={d.dir}
          className={layout.count > 1 && layout.direction === d.dir ? 'on' : ''}
          title={d.title}
          aria-label={d.title}
          disabled={layout.count === 1 || (d.dir === 'grid' && layout.count !== 4)}
          onClick={() => shell.setMode(layout.count, d.dir)}
        >
          <d.Icon size={14} strokeWidth={1.75} aria-hidden />
        </button>
      ))}
    </div>
  )
}

/** 좁은 줄: 분할 개수·방향·프리셋을 [보기 ▾] 하나로 모은다. */
function ViewMenu({ shell }: { shell: ShellModel }): React.JSX.Element {
  const { open, setOpen, ref } = usePopover()
  const { layout } = shell
  return (
    <div ref={ref} className="split-controls view-menu">
      <button className="btn" onClick={() => setOpen((o) => !o)} title="분할 · 레이아웃 프리셋" data-testid="view-menu">
        <LayoutGrid size={14} strokeWidth={1.75} aria-hidden />
        <span>{layout.count === 1 ? '보기' : `${layout.count}분할`}</span>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div className="popover view-pop">
          <div className="view-row">
            <span>분할</span>
            <CountSeg shell={shell} />
          </div>
          <div className="view-row">
            <span>방향</span>
            <DirSeg shell={shell} />
          </div>
          <PresetBody shell={shell} onApplied={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

function PresetMenu({ shell }: { shell: ShellModel }): React.JSX.Element {
  const { open, setOpen, ref } = usePopover()
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="btn" onClick={() => setOpen((o) => !o)} title="레이아웃 프리셋">
        프리셋
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div className="popover">
          <PresetBody shell={shell} onApplied={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

function PresetBody({ shell, onApplied }: { shell: ShellModel; onApplied: () => void }): React.JSX.Element {
  const [name, setName] = useState('')
  const save = async (): Promise<void> => {
    if (!name.trim()) return
    await shell.savePreset(name.trim())
    setName('')
  }
  const names = Object.keys(shell.presets)
  return (
    <>
      <div className="row">
        <input
          autoFocus
          value={name}
          placeholder="현재 배치 이름"
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
        />
        <button className="btn" onClick={() => void save()}>
          저장
        </button>
      </div>
      {names.length === 0 ? (
        <div className="empty">저장된 프리셋이 없습니다.</div>
      ) : (
        <ul>
          {names.map((n) => (
            <li key={n}>
              <button
                className="apply"
                onClick={() => {
                  shell.applyPreset(n)
                  onApplied()
                }}
              >
                {n}
              </button>
              <button className="del" title="삭제" aria-label="삭제" onClick={() => void shell.deletePreset(n)}>
                <X size={14} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

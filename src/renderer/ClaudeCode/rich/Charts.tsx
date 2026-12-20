// [cc] ```aihub-chart blocks inside answers -> a bar / line / pie chart (ECharts, canvas).
// Wired in RichMarkdown.tsx through Streamdown's plugins.renderers. Safety:
//  - the AI sends only a small JSON (chartsCore.parseChart); the ECharts option is built by the app
//    (chartsCore.buildChartOption): no formatter functions, no HTML (tooltip richText), no URL / image, no toolbox
//  - JSON.parse only (no eval / new Function); ECharts is a local chunk loaded on demand (no CDN, no network)
//  - the raw block is only ever shown as React text (never innerHTML)
// Life cycle: drawn once as soon as its closing ``` is written (RichMarkdown scans the answer text), only when near
// the screen and wider than 0 px; resized with the chat column; redrawn on a theme change; disposed on unmount.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { CodeBlockCopyButton, type CustomRenderer, type CustomRendererProps } from 'streamdown'
import type { EChartsType } from 'echarts/core'
import { Download, Maximize2, X } from 'lucide-react'
import richCfg from '../../../../config/rich.default.json'
import {
  buildChartOption,
  chartBlockIndex,
  cleanChartConfig,
  cleanPalette,
  fillText,
  parseChart,
  type ChartBlock,
  type ChartLook,
  type ChartParse,
  type ChartSpec
} from './chartsCore'
import { richPortal } from './portal'

const CFG = cleanChartConfig(richCfg.chart)
const TEXT: Record<string, string> = richCfg.text
const t = (k: string): string => TEXT[k] ?? ''
export const CHART_PALETTE = cleanPalette(richCfg.palette, ['#7c6cf2', '#4fb3a5', '#e6a23c', '#ef6b73'])

/** The answer as RichMarkdown sees it: its chart blocks (in order, closed or not) and whether it is still coming. */
export const ChartBlocks = createContext<{ blocks: ChartBlock[]; live: boolean } | null>(null)

type Echarts = typeof import('./echartsSetup')
let ecLoad: Promise<Echarts> | null = null
function loadEcharts(): Promise<Echarts> {
  ecLoad ??= import('./echartsSetup').catch((e: unknown) => {
    ecLoad = null // try again next time
    throw e
  })
  return ecLoad
}

// ---------- theme: dark / light AND custom colors (Settings/theme.ts writes them as inline styles on <html>) ----------

const themeSig = (): string => {
  const r = document.documentElement
  return `${r.dataset.theme ?? ''}|${r.style.cssText}`
}
function subscribeThemeSig(l: () => void): () => void {
  const o = new MutationObserver(l)
  o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  return () => o.disconnect()
}
const useThemeSig = (): string => useSyncExternalStore(subscribeThemeSig, themeSig)

/** Theme colors from the app's CSS variables (canvas cannot read var(...) by itself). */
function readLook(): ChartLook {
  const cs = getComputedStyle(document.documentElement)
  const v = (name: string, def: string): string => cs.getPropertyValue(name).trim() || def
  return {
    text: v('--text', '#e6e6ec'),
    dim: v('--text-dim', '#9a9bab'),
    border: v('--border', '#2f303b'),
    bg: v('--bg', '#16171d'),
    font: v('--font', "'Segoe UI', 'Malgun Gothic', sans-serif"),
    palette: CHART_PALETTE
  }
}

const optionFor = (spec: ChartSpec, width: number): Record<string, unknown> =>
  buildChartOption(spec, readLook(), { width, legendBottomBelowPx: CFG.legendBottomBelowPx, unitPrefix: t('unitPrefix') })

type FailKind = 'load' | 'draw'

/**
 * Creates the chart in `el` once it is near the screen and has a width; keeps it sized to the box; disposes it
 * on cleanup or when ECharts throws. A late import never draws into a box that is gone or far off screen.
 * nearPx < 0 = always "near" (the zoom view). `theme` only re-runs the effect (new colors).
 */
function useChart(
  el: HTMLDivElement | null,
  spec: ChartSpec | null,
  onReady: (c: EChartsType | null) => void,
  onFail: (k: FailKind) => void,
  nearPx: number,
  theme: string
): void {
  const ready = useRef(onReady)
  const failed = useRef(onFail)
  ready.current = onReady
  failed.current = onFail
  useEffect(() => {
    if (!el || !spec) return
    let alive = true
    let near = nearPx < 0
    let starting = false
    let chart: EChartsType | null = null
    let narrow: boolean | null = null
    let io: IntersectionObserver | null = null
    let ro: ResizeObserver | null = null

    const stop = (): void => {
      io?.disconnect()
      ro?.disconnect()
      try {
        chart?.dispose()
      } catch {
        /* already broken */
      }
      chart = null
    }
    const fail = (k: FailKind): void => {
      stop()
      if (!alive) return
      alive = false
      ready.current(null)
      failed.current(k)
    }
    /** sets the option when the legend side changes, then fits the canvas; nothing while hidden (width 0) */
    const apply = (): void => {
      if (!chart) return
      const w = el.clientWidth
      if (w === 0) return
      try {
        const n = w < CFG.legendBottomBelowPx
        if (n !== narrow) {
          narrow = n
          chart.setOption(optionFor(spec, w), { notMerge: true })
        }
        chart.resize()
      } catch {
        fail('draw')
      }
    }
    const start = (): void => {
      if (!alive || chart || starting || !near || el.clientWidth === 0) return
      starting = true
      loadEcharts().then(
        (ec) => {
          starting = false
          // checked again: the box may be gone, hidden or scrolled far away while the chunk was loading
          if (!alive || !el.isConnected || !near || el.clientWidth === 0) return
          try {
            chart = ec.init(el, null, { renderer: 'canvas' })
          } catch {
            fail('draw')
            return
          }
          apply()
          if (alive && chart) ready.current(chart)
        },
        () => {
          starting = false
          fail('load')
        }
      )
    }
    if (nearPx >= 0) {
      io = new IntersectionObserver(
        (es) => {
          near = es.some((e) => e.isIntersecting)
          start()
        },
        { rootMargin: `${nearPx}px 0px` }
      )
      io.observe(el)
    }
    ro = new ResizeObserver(() => (chart ? apply() : start()))
    ro.observe(el)
    start()
    return () => {
      const was = alive
      alive = false
      stop()
      if (was) ready.current(null)
    }
  }, [el, spec, nearPx, theme])
}

function fileNameOf(spec: ChartSpec): string {
  const n = spec.title.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 60)
  return n || t('fileName') || 'chart'
}

/** PNG of the chart on the current theme background, through a local blob (nothing leaves the PC). */
function savePng(chart: EChartsType, spec: ChartSpec): void {
  const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: readLook().bg })
  const bin = atob(url.slice(url.indexOf(',') + 1))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const href = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
  const a = document.createElement('a')
  a.href = href
  a.download = `${fileNameOf(spec)}.png`
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 2000)
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

interface ZoomProps {
  spec: ChartSpec
  onClose: () => void
  /** the [크게 보기] button: focus goes back there when the view closes (also when it is unmounted) */
  opener: HTMLElement | null
  /** place of this chart in its answer: finds the new button after a theme switch rebuilt the answer */
  idx: number
}

function ChartZoom({ spec, onClose, opener, idx }: ZoomProps): React.JSX.Element {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [failed, setFailed] = useState<FailKind | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const noop = useCallback(() => {}, [])
  const theme = useThemeSig()
  useChart(box, spec, noop, setFailed, -1, theme)

  useEffect(() => {
    const dialog = dialogRef.current
    const answer = opener?.closest('.cc-rich') ?? null // RichMarkdown's own box: it survives a theme switch
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // richPortal() does not handle Esc: close here, before the app's own Esc handlers see the key
        e.preventDefault()
        e.stopImmediatePropagation()
        close.current()
      } else if (e.key === 'Tab' && dialog) {
        // keep Tab / Shift+Tab inside the view
        const list = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.hasAttribute('disabled'))
        e.preventDefault()
        if (!list.length) return
        const i = list.indexOf(document.activeElement as HTMLElement)
        const next = e.shiftKey ? list[i <= 0 ? list.length - 1 : i - 1] : list[i < 0 || i === list.length - 1 ? 0 : i + 1]
        next.focus()
      }
    }
    const onFocusIn = (e: FocusEvent): void => {
      if (dialog && !dialog.contains(e.target as Node)) closeRef.current?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('focusin', onFocusIn, true)
      // after the commit: the opener, or (theme switch rebuilt the answer) the same chart's new button
      requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus()
        else answer?.querySelector<HTMLElement>(`[data-chart-idx="${idx}"] .cc-chart-zoom-btn`)?.focus()
      })
    }
  }, [opener, idx])

  return createPortal(
    <div ref={dialogRef} className="cc-chart-zoom" role="dialog" aria-modal="true" aria-label={spec.title || t('label')}>
      <div className="cc-chart-zoom-head">
        <span className="cc-chart-zoom-title">{spec.title || t('label')}</span>
        <button ref={closeRef} className="cx-btn" onClick={onClose}>
          <X size={14} aria-hidden /> {t('close')}
        </button>
      </div>
      {failed ? (
        <div className="cc-chart-note">{t(failed === 'load' ? 'loadFail' : 'drawFail')}</div>
      ) : (
        <div ref={setBox} className="cc-chart-zoom-box" />
      )}
    </div>,
    richPortal()
  )
}

function ChartError({ text, code }: { text: string; code: string }): React.JSX.Element {
  return (
    <div className="cc-chart-err">
      <div className="cc-chart-note">{text}</div>
      <details>
        <summary>{t('showRaw')}</summary>
        <pre>{code}</pre>
      </details>
    </div>
  )
}

const failText = (r: Extract<ChartParse, { ok: false }>): string => fillText(t(r.reason) || t('badShape'), { n: r.n, max: r.max })

function AihubChart({ code, isIncomplete }: CustomRendererProps): React.JSX.Element {
  const answer = useContext(ChartBlocks)
  const live = answer?.live ?? false
  const idx = answer ? chartBlockIndex(answer.blocks, code) : -1
  // closed = its closing ``` is in the answer text (Streamdown's own flags cannot tell an answer that stopped mid-block)
  const closed = idx >= 0 && answer ? answer.blocks[idx].closed : !isIncomplete && !live

  // drawn once, from the text as it was when the block closed; later answer text does not rebuild it
  const frozen = useRef<string | null>(null)
  if (frozen.current === null && closed) frozen.current = code
  const done = frozen.current
  const unfinished = done === null && !live
  const parsed = useMemo(() => (done === null ? null : parseChart(done, CFG)), [done])
  const spec = parsed?.ok ? parsed.spec : null

  // the first few charts of an answer draw by themselves (place in the answer text: same text, same result)
  const order = idx >= 0 ? idx : 0
  const [expanded, setExpanded] = useState(false)
  const show = !!spec && (order < CFG.maxAutoPerAnswer || expanded)

  const theme = useThemeSig()
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [chart, setChart] = useState<EChartsType | null>(null)
  const [failed, setFailed] = useState<FailKind | null>(null)
  useChart(show && !failed ? box : null, spec, setChart, setFailed, CFG.nearPx, theme)

  const [zoom, setZoom] = useState(false)
  const zoomBtn = useRef<HTMLButtonElement>(null)
  const closeZoom = useCallback(() => setZoom(false), [])

  let body: React.JSX.Element
  if (unfinished) body = <ChartError text={t('unfinished')} code={code} />
  else if (!parsed) body = <div className="cc-chart-note">{t('preparing')}</div>
  else if (!parsed.ok) body = <ChartError text={failText(parsed)} code={done ?? code} />
  else if (failed) body = <ChartError text={t(failed === 'load' ? 'loadFail' : 'drawFail')} code={done ?? code} />
  else if (!show)
    body = (
      <div className="cc-chart-note">
        <button className="cx-btn" onClick={() => setExpanded(true)}>
          {t('expand')}
        </button>
      </div>
    )
  else
    body = (
      <div
        ref={setBox}
        className="cc-chart-box"
        role="img"
        aria-label={spec?.title || t('label')}
        style={{ height: CFG.height, maxHeight: `min(${CFG.maxHeight}px, 60vh)` }}
      />
    )

  const canDraw = !!spec && !failed
  return (
    <div className="cc-chart" data-streamdown="aihub-chart" data-chart-idx={order}>
      <div className="cc-chart-head">
        <span className="cc-chart-label">{t('label')}</span>
        <div className="cc-chart-tools">
          {canDraw && (
            <button
              className="cc-chart-btn"
              title={t('savePng')}
              aria-label={t('savePng')}
              disabled={!chart}
              onClick={() => chart && savePng(chart, spec)}
            >
              <Download size={14} aria-hidden />
            </button>
          )}
          <CodeBlockCopyButton code={done ?? code} className="cc-chart-btn" title={t('copy')} aria-label={t('copy')} />
          {canDraw && (
            <button
              ref={zoomBtn}
              className="cc-chart-btn cc-chart-zoom-btn"
              title={t('zoom')}
              aria-label={t('zoom')}
              onClick={() => setZoom(true)}
            >
              <Maximize2 size={14} aria-hidden />
            </button>
          )}
        </div>
      </div>
      {body}
      {zoom && spec && <ChartZoom spec={spec} onClose={closeZoom} opener={zoomBtn.current} idx={order} />}
    </div>
  )
}

export const chartRenderer: CustomRenderer = { language: 'aihub-chart', component: AihubChart }

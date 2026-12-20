// [cc] ```aihub-chart blocks: pure functions only (no runtime imports, so scripts/rich-charts.test.mjs can load
// this file directly). The AI never sends an ECharts option: it sends a small app-only JSON
//   {"type":"bar|line|pie","title":"…","unit":"…","labels":["…"],"series":[{"name":"…","data":[1,2]}]}
// parseChart() reads only those keys into a NEW object (unknown keys dropped, strings cleaned and capped, numbers
// finite only, __proto__ / constructor / prototype rejected, size limits), and buildChartOption() builds the whole
// ECharts option from it. Nothing from the AI ever reaches formatter / rich / link / image / html options.

export type ChartType = 'bar' | 'line' | 'pie'
export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'pie']

export interface ChartSeries {
  name: string
  /** null = no value at that label (a gap) */
  data: (number | null)[]
}

export interface ChartSpec {
  type: ChartType
  title: string
  unit: string
  labels: string[]
  series: ChartSeries[]
}

export interface ChartLimits {
  maxJsonChars: number
  maxSeries: number
  /** all series together (pie: the slices) */
  maxPoints: number
  maxTextChars: number
  maxTitleChars: number
}

export interface ChartConfig extends ChartLimits {
  height: number
  maxHeight: number
  maxAutoPerAnswer: number
  legendBottomBelowPx: number
  nearPx: number
}

export type ChartFail =
  | 'empty'
  | 'tooLong'
  | 'badJson'
  | 'badShape'
  | 'badKey'
  | 'badType'
  | 'tooBig'
  | 'tooManySeries'
  | 'noData'
  | 'pieMany'
  | 'zeroSum'

export type ChartParse =
  | { ok: true; spec: ChartSpec }
  | { ok: false; reason: ChartFail; n?: number; max?: number }

const DEFAULT_CONFIG: ChartConfig = {
  height: 280,
  maxHeight: 480,
  maxJsonChars: 20000,
  maxSeries: 8,
  maxPoints: 2000,
  maxTextChars: 60,
  maxTitleChars: 100,
  maxAutoPerAnswer: 3,
  legendBottomBelowPx: 520,
  nearPx: 400
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

/** config/rich.default.json "chart" -> numbers inside sane bounds (a broken edit falls back to the defaults). */
export function cleanChartConfig(raw: unknown): ChartConfig {
  const r = isObj(raw) ? raw : {}
  const d = DEFAULT_CONFIG
  const height = int(r.height, d.height, 120, 800)
  return {
    height,
    maxHeight: Math.max(height, int(r.maxHeight, d.maxHeight, 120, 1200)),
    maxJsonChars: int(r.maxJsonChars, d.maxJsonChars, 100, 200000),
    maxSeries: int(r.maxSeries, d.maxSeries, 1, 30),
    maxPoints: int(r.maxPoints, d.maxPoints, 1, 20000),
    maxTextChars: int(r.maxTextChars, d.maxTextChars, 4, 400),
    maxTitleChars: int(r.maxTitleChars, d.maxTitleChars, 4, 400),
    maxAutoPerAnswer: int(r.maxAutoPerAnswer, d.maxAutoPerAnswer, 0, 50),
    legendBottomBelowPx: int(r.legendBottomBelowPx, d.legendBottomBelowPx, 0, 4000),
    nearPx: int(r.nearPx, d.nearPx, 0, 4000)
  }
}

/** palette -> only #rgb / #rrggbb colors; fewer than one good color = the fallback list. */
export function cleanPalette(raw: unknown, fallback: string[]): string[] {
  const list = Array.isArray(raw) ? raw.filter((c): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) : []
  return list.length ? list.slice(0, 16) : fallback
}

/** "{n}개, 최대 {max}개" -> numbers filled in (only these two names; anything else stays as written). */
export function fillText(tpl: string, vars: { n?: number; max?: number }): string {
  return tpl.replace(/\{(n|max)\}/g, (all, k: 'n' | 'max') => (vars[k] === undefined ? all : String(vars[k])))
}

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** true when any object at any depth has a forbidden key (walked without recursion: no stack overflow). */
function hasBadKey(root: unknown): boolean {
  const stack: unknown[] = [root]
  while (stack.length) {
    const v = stack.pop()
    if (Array.isArray(v)) {
      for (const x of v) if (x && typeof x === 'object') stack.push(x)
    } else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (BAD_KEYS.has(k)) return true
        const x = (v as Record<string, unknown>)[k]
        if (x && typeof x === 'object') stack.push(x)
      }
    }
  }
  return false
}

/** Plain one-line text: control / bidi-override characters removed, spaces collapsed, length capped. */
export function cleanText(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, Math.max(1, max - 1)) + '…' : t
}

/** Names ECharts keeps as keys of plain objects (series / slice / category names): "hasOwnProperty" there breaks it. */
const PROTO_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype))

/**
 * A series / slice / category name: plain text as in cleanText, plus
 *  - `{` `}` `|` replaced (richText tooltips read them as style markup)
 *  - a name equal to an Object.prototype member ("hasOwnProperty", "__proto__") put in quotes
 */
export function cleanName(v: unknown, max: number): string {
  const t = cleanText(v, max).replace(/\{/g, '(').replace(/\}/g, ')').replace(/\|/g, '/')
  return PROTO_NAMES.has(t) ? `‘${t}’` : t
}

/** Same names made different: the 2nd "A" becomes "A (2)" (also when cutting to the length made them equal). */
export function uniqueNames(names: string[], max: number): string[] {
  const seen = new Set<string>()
  return names.map((n) => {
    let out = n
    for (let k = 2; seen.has(out); k++) {
      const tail = ` (${k})`
      out = n.slice(0, Math.max(1, max - tail.length)) + tail
    }
    seen.add(out)
    return out
  })
}

/** The block text -> a clean spec, or why it cannot be drawn. */
export function parseChart(code: string, limits: ChartLimits): ChartParse {
  const src = (code ?? '').trim()
  if (!src) return { ok: false, reason: 'empty' }
  if (src.length > limits.maxJsonChars) return { ok: false, reason: 'tooLong', n: src.length, max: limits.maxJsonChars }
  let raw: unknown
  try {
    raw = JSON.parse(src)
  } catch {
    return { ok: false, reason: 'badJson' }
  }
  if (!isObj(raw)) return { ok: false, reason: 'badShape' }
  if (hasBadKey(raw)) return { ok: false, reason: 'badKey' }

  const typeRaw = raw.type === undefined ? 'bar' : typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : ''
  const type = CHART_TYPES.find((t) => t === typeRaw)
  if (!type) return { ok: false, reason: 'badType' }

  if (!Array.isArray(raw.series) || raw.series.length === 0) return { ok: false, reason: 'badShape' }
  if (raw.series.length > limits.maxSeries) return { ok: false, reason: 'tooManySeries', n: raw.series.length, max: limits.maxSeries }
  if (type === 'pie' && raw.series.length > 1) return { ok: false, reason: 'pieMany' }
  if (raw.labels !== undefined && !Array.isArray(raw.labels)) return { ok: false, reason: 'badShape' }
  const labelsRaw = (raw.labels as unknown[] | undefined) ?? []
  if (labelsRaw.length > limits.maxPoints) return { ok: false, reason: 'tooBig', n: labelsRaw.length, max: limits.maxPoints }

  const series: ChartSeries[] = []
  for (const s of raw.series as unknown[]) {
    if (!isObj(s) || !Array.isArray(s.data)) return { ok: false, reason: 'badShape' }
    if (s.data.length > limits.maxPoints) return { ok: false, reason: 'tooBig', n: s.data.length, max: limits.maxPoints }
    const data: (number | null)[] = []
    for (const x of s.data as unknown[]) {
      if (x === null) data.push(null)
      else if (typeof x === 'number' && Number.isFinite(x)) data.push(x)
      else return { ok: false, reason: 'badShape' }
    }
    series.push({ name: cleanName(s.name, limits.maxTextChars), data })
  }

  // what is really drawn: every series padded to the longest one
  const count = Math.max(...series.map((s) => s.data.length))
  if (count === 0) return { ok: false, reason: 'badShape' }
  const points = count * series.length
  if (points > limits.maxPoints) return { ok: false, reason: 'tooBig', n: points, max: limits.maxPoints }
  if (!series.some((s) => s.data.some((v) => v !== null))) return { ok: false, reason: 'noData' }

  // labels: as many as the longest series (missing ones are numbered, extra ones dropped)
  const labels: string[] = []
  for (let i = 0; i < count; i++) labels.push(cleanName(labelsRaw[i], limits.maxTextChars) || String(i + 1))

  if (type === 'pie') {
    // a slice cannot be negative; all zero = nothing to show
    const d = series[0].data
    if (d.some((v) => v !== null && v < 0)) return { ok: false, reason: 'badShape' }
    if (d.reduce<number>((n, v) => n + (v ?? 0), 0) === 0) return { ok: false, reason: 'zeroSum' }
  } else {
    for (const s of series) while (s.data.length < count) s.data.push(null)
  }
  series.forEach((s, i) => {
    if (!s.name) s.name = series.length === 1 ? cleanName(raw.unit, limits.maxTextChars) || '값' : `묶음 ${i + 1}`
  })
  const names = uniqueNames(
    series.map((s) => s.name),
    limits.maxTextChars
  )
  series.forEach((s, i) => (s.name = names[i]))

  return {
    ok: true,
    spec: {
      type,
      title: cleanText(raw.title, limits.maxTitleChars),
      unit: cleanText(raw.unit, limits.maxTextChars),
      labels: uniqueNames(labels, limits.maxTextChars),
      series
    }
  }
}

// ---------- where the ```aihub-chart blocks are in an answer ----------

export interface ChartBlock {
  /** body text, normalized with blockKey() */
  key: string
  /** a closing fence was written (false while the AI is still writing it, or when the answer stopped there) */
  closed: boolean
}

/** Comparable form of a block body (Streamdown may strip list indentation or the last newline). */
export const blockKey = (body: string): string =>
  body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .join('\n')
    .trim()

/**
 * Every ```aihub-chart block of a markdown text in order, and whether it is closed. Other fenced blocks are
 * skipped (an aihub-chart example inside a ```markdown block is not a chart).
 */
export function findChartBlocks(markdown: string, lang = 'aihub-chart'): ChartBlock[] {
  const out: ChartBlock[] = []
  let fence: { ch: string; len: number; chart: boolean; body: string[] } | null = null
  for (const line of (markdown ?? '').split(/\r?\n/)) {
    if (!fence) {
      const m = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line)
      if (m && !(m[1][0] === '`' && line.slice(line.indexOf(m[1]) + m[1].length).includes('`')))
        fence = { ch: m[1][0], len: m[1].length, chart: m[2].toLowerCase() === lang, body: [] }
      continue
    }
    const c = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/.exec(line)
    if (c && c[1][0] === fence.ch && c[1].length >= fence.len) {
      if (fence.chart) out.push({ key: blockKey(fence.body.join('\n')), closed: true })
      fence = null
    } else fence.body.push(line.replace(/^\s*(?:>\s?)*/, ''))
  }
  if (fence?.chart) out.push({ key: blockKey(fence.body.join('\n')), closed: false })
  return out
}

/** The block Streamdown handed us (its `code`) -> its place among the answer's chart blocks; -1 = not found. */
export function chartBlockIndex(blocks: ChartBlock[], code: string): number {
  const k = blockKey(code)
  const closed = blocks.findIndex((b) => b.closed && b.key === k)
  if (closed >= 0) return closed
  // still being written: the last open block (its text grows; Streamdown's copy may lag a little)
  const last = blocks.length - 1
  return last >= 0 && !blocks[last].closed && (blocks[last].key.startsWith(k) || k.startsWith(blocks[last].key)) ? last : blocks.findIndex((b) => b.key === k)
}

/** Colors and font of the current app theme (read from the CSS variables by the caller). */
export interface ChartLook {
  text: string
  dim: string
  border: string
  bg: string
  font: string
  palette: string[]
}

export interface ChartLayout {
  /** chart width in px (decides where the legend goes) */
  width: number
  legendBottomBelowPx: number
  unitPrefix: string
}

/**
 * A complete ECharts option made only from the clean spec. No functions (formatter etc.), no HTML (tooltip in
 * richText mode), no link / image / toolbox / graphic.
 */
export function buildChartOption(spec: ChartSpec, look: ChartLook, layout: ChartLayout): Record<string, unknown> {
  const isPie = spec.type === 'pie'
  const legendItems = isPie ? spec.labels.length : spec.series.length
  const hasTitle = !!spec.title
  const sub = spec.unit ? layout.unitPrefix + spec.unit : ''
  // one series with neither title nor unit: its name is the only thing that says what the chart is
  const showLegend = legendItems > 1 || (!hasTitle && !sub)
  const narrow = layout.width < layout.legendBottomBelowPx
  const titleH = (hasTitle ? 24 : 0) + (sub ? 18 : 0)
  const legendTop = showLegend && !narrow
  const legendBottom = showLegend && narrow
  // wide: title, then the legend in its own row under it; narrow: legend at the bottom
  const legendRowTop = titleH ? titleH + 6 : 0
  const top = legendRowTop + (legendTop ? 26 : 0) + 10
  const textStyle = { color: look.text, fontFamily: look.font, fontSize: 12 }

  const option: Record<string, unknown> = {
    backgroundColor: 'transparent',
    color: look.palette,
    textStyle,
    animationDuration: 300,
    title: {
      show: hasTitle || !!sub,
      text: spec.title,
      subtext: sub,
      left: 0,
      top: 0,
      padding: [0, 0, 0, 0],
      itemGap: 4,
      textStyle: { color: look.text, fontFamily: look.font, fontSize: 14, fontWeight: 600 },
      subtextStyle: { color: look.dim, fontFamily: look.font, fontSize: 11 }
    },
    tooltip: {
      renderMode: 'richText',
      trigger: isPie ? 'item' : 'axis',
      confine: true,
      backgroundColor: look.bg,
      borderColor: look.border,
      textStyle: { color: look.text, fontFamily: look.font, fontSize: 12 }
    },
    legend: {
      show: showLegend,
      type: 'scroll',
      ...(legendBottom ? { bottom: 0, left: 'center' } : { top: legendRowTop, left: 0, right: 0 }),
      textStyle,
      pageTextStyle: { color: look.dim },
      pageIconColor: look.text,
      pageIconInactiveColor: look.border,
      itemWidth: 14,
      itemHeight: 10
    }
  }

  if (isPie) {
    const s = spec.series[0]
    option.series = [
      {
        type: 'pie',
        name: s.name,
        radius: ['0%', '62%'],
        center: ['50%', `${legendBottom ? 48 : 58}%`],
        avoidLabelOverlap: true,
        stillShowZeroSum: false,
        label: { color: look.text, fontFamily: look.font, fontSize: 12, show: spec.labels.length <= 12 },
        labelLine: { lineStyle: { color: look.dim } },
        itemStyle: { borderColor: look.bg, borderWidth: 1 },
        data: spec.labels.map((name, i) => ({ name, value: s.data[i] }))
      }
    ]
    return option
  }

  option.grid = { left: 4, right: 12, top, bottom: legendBottom ? 32 : 4, containLabel: true }
  option.xAxis = {
    type: 'category',
    data: spec.labels,
    boundaryGap: spec.type === 'bar',
    axisLabel: { color: look.text, fontFamily: look.font, hideOverlap: true },
    axisLine: { lineStyle: { color: look.dim } },
    axisTick: { lineStyle: { color: look.dim } }
  }
  option.yAxis = {
    type: 'value',
    axisLabel: { color: look.dim, fontFamily: look.font },
    splitLine: { lineStyle: { color: look.border } }
  }
  option.series = spec.series.map((s) => ({
    type: spec.type,
    name: s.name,
    data: s.data,
    ...(spec.type === 'line' ? { symbolSize: 6, connectNulls: false } : { barMaxWidth: 36 })
  }))
  return option
}

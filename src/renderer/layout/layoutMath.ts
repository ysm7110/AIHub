// [shell] Pure split-layout geometry. No React, easy to test.
import type { LayoutState, SplitDirection } from '../../shared/ipc'

export const GUTTER = 6
export const PANE_HEADER = 28
/** Height of a pane's service picker row. One pane needs none (the tab bar right above does the same), unless it is
 *  empty. The row itself and the web view's rectangle both use this, so they can't disagree. */
export const paneHeaderHeight = (count: number, serviceId: string | undefined): number =>
  count === 1 && serviceId ? 0 : PANE_HEADER
export const MIN_RATIO = 0.1

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Divider {
  /** row/column: divider between pane i and i+1. grid: 0 = vertical bar, 1 = horizontal bar */
  index: number
  /** Axis the divider moves along */
  axis: 'x' | 'y'
  rect: Rect
}

export const modeKey = (count: number, dir: SplitDirection): string =>
  count === 1 ? '1' : `${count}-${dir}`

export function equalRatios(count: number, dir: SplitDirection): number[] {
  if (dir === 'grid') return [0.5, 0.5]
  return Array.from({ length: count }, () => 1 / count)
}

/** Make sure ratios match the mode; fall back to equal split. */
export function normalizeRatios(count: number, dir: SplitDirection, ratios: number[] | undefined): number[] {
  const want = dir === 'grid' ? 2 : count
  if (!ratios || ratios.length !== want || ratios.some((r) => !(r > 0))) return equalRatios(count, dir)
  if (dir === 'grid') return ratios.map((r) => Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, r)))
  const sum = ratios.reduce((a, b) => a + b, 0)
  return ratios.map((r) => r / sum)
}

export function computeLayout(
  width: number,
  height: number,
  layout: Pick<LayoutState, 'count' | 'direction' | 'ratios'>
): { panes: Rect[]; dividers: Divider[] } {
  const { count, direction } = layout
  const ratios = normalizeRatios(count, direction, layout.ratios)
  const panes: Rect[] = []
  const dividers: Divider[] = []

  if (count === 4 && direction === 'grid') {
    const w0 = Math.round((width - GUTTER) * ratios[0])
    const h0 = Math.round((height - GUTTER) * ratios[1])
    const w1 = width - GUTTER - w0
    const h1 = height - GUTTER - h0
    panes.push(
      { x: 0, y: 0, width: w0, height: h0 },
      { x: w0 + GUTTER, y: 0, width: w1, height: h0 },
      { x: 0, y: h0 + GUTTER, width: w0, height: h1 },
      { x: w0 + GUTTER, y: h0 + GUTTER, width: w1, height: h1 }
    )
    dividers.push(
      { index: 0, axis: 'x', rect: { x: w0, y: 0, width: GUTTER, height } },
      { index: 1, axis: 'y', rect: { x: 0, y: h0, width, height: GUTTER } }
    )
    return { panes, dividers }
  }

  const horizontal = direction !== 'column' // 'row' = side by side
  const total = horizontal ? width : height
  const available = total - GUTTER * (count - 1)
  let pos = 0
  for (let i = 0; i < count; i++) {
    const size = i === count - 1 ? total - pos : Math.round(available * ratios[i])
    panes.push(
      horizontal
        ? { x: pos, y: 0, width: size, height }
        : { x: 0, y: pos, width, height: size }
    )
    pos += size
    if (i < count - 1) {
      dividers.push({
        index: i,
        axis: horizontal ? 'x' : 'y',
        rect: horizontal
          ? { x: pos, y: 0, width: GUTTER, height }
          : { x: 0, y: pos, width, height: GUTTER }
      })
      pos += GUTTER
    }
  }
  return { panes, dividers }
}

/** New ratios after dragging divider `index` by `deltaPx` from `start` ratios. */
export function dragRatios(
  start: number[],
  layout: Pick<LayoutState, 'count' | 'direction'>,
  divider: Divider,
  deltaPx: number,
  width: number,
  height: number
): number[] {
  const next = [...start]
  if (layout.direction === 'grid' && layout.count === 4) {
    const avail = (divider.axis === 'x' ? width : height) - GUTTER
    next[divider.index] = clamp(start[divider.index] + deltaPx / avail, MIN_RATIO, 1 - MIN_RATIO)
    return next
  }
  const avail = (divider.axis === 'x' ? width : height) - GUTTER * (layout.count - 1)
  const i = divider.index
  const pair = start[i] + start[i + 1]
  const a = clamp(start[i] + deltaPx / avail, MIN_RATIO, pair - MIN_RATIO)
  next[i] = a
  next[i + 1] = pair - a
  return next
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

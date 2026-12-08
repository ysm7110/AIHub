// [shell] Pure geometry for keeping the main window on a monitor. No Electron imports: tested with fake displays.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface DisplayLike {
  workArea: Rect
}

export const MIN_W = 800
export const MIN_H = 500

/** Overlap area of two rectangles (0 when apart). */
export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** The display whose work area overlaps the window most; with no overlap, the one closest to its center. */
export function pickDisplay<T extends DisplayLike>(win: Rect, displays: T[]): T {
  let best = displays[0]
  let bestArea = -1
  for (const d of displays) {
    const area = overlapArea(win, d.workArea)
    if (area > bestArea) {
      best = d
      bestArea = area
    }
  }
  if (bestArea > 0) return best
  const cx = win.x + win.width / 2
  const cy = win.y + win.height / 2
  let dist = Infinity
  for (const d of displays) {
    const a = d.workArea
    const dx = Math.max(a.x - cx, 0, cx - (a.x + a.width))
    const dy = Math.max(a.y - cy, 0, cy - (a.y + a.height))
    const m = dx * dx + dy * dy
    if (m < dist) {
      dist = m
      best = d
    }
  }
  return best
}

/** Shrink (never grow) and move `win` so it lies inside `area`. Minimum 800x500, but never bigger than the area. */
export function fitInto(win: Rect, area: Rect): Rect {
  const width = Math.min(Math.max(win.width, Math.min(MIN_W, area.width)), area.width)
  const height = Math.min(Math.max(win.height, Math.min(MIN_H, area.height)), area.height)
  const x = Math.min(Math.max(win.x, area.x), area.x + area.width - width)
  const y = Math.min(Math.max(win.y, area.y), area.y + area.height - height)
  return { x, y, width, height }
}

export const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export const isInside = (win: Rect, area: Rect): boolean =>
  win.x >= area.x && win.y >= area.y && win.x + win.width <= area.x + area.width && win.y + win.height <= area.y + area.height

/** Saved size/position -> bounds to create the window with. No saved position (or no displays) = centered on the primary display. */
export function restoreFit<T extends DisplayLike>(
  saved: { x?: number; y?: number; width: number; height: number },
  displays: T[],
  primary: T
): Rect {
  const w = Number.isFinite(saved.width) ? saved.width : 1400
  const h = Number.isFinite(saved.height) ? saved.height : 900
  const hasPos = saved.x !== undefined && saved.y !== undefined && Number.isFinite(saved.x) && Number.isFinite(saved.y)
  const list = displays.length ? displays : [primary]
  const probe: Rect = { x: hasPos ? (saved.x as number) : primary.workArea.x, y: hasPos ? (saved.y as number) : primary.workArea.y, width: w, height: h }
  // Title bar must be reachable: a saved spot with no overlap on any monitor falls back to the primary display
  const onScreen = hasPos && list.some((d) => overlapArea(probe, d.workArea) > 0)
  const target = onScreen ? pickDisplay(probe, list) : primary
  const base: Rect = onScreen ? probe : { ...probe, x: primary.workArea.x, y: primary.workArea.y }
  return fitInto(base, target.workArea)
}

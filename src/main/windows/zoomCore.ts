// [shell] Pure app-zoom rules: steps, per-monitor key, next step. No Electron imports.

/** Allowed app zoom steps (percent). 100 = default (the user likes the current text size). */
export const ZOOM_STEPS = [67, 75, 80, 90, 100, 110, 125, 150] as const
export const ZOOM_DEFAULT = 100

/**
 * Key that identifies "this monitor" in settings. Display ids change when a monitor is re-plugged,
 * so use the work area size + Windows scale factor instead (same portable monitor = same key).
 */
export function zoomKey(workArea: { width: number; height: number }, scaleFactor: number, label = ''): string {
  const sf = Math.round(scaleFactor * 100) / 100
  // the monitor's name (Electron Display.label) keeps two different monitors with the same size and scale apart
  const name = label.trim().slice(0, 60).replace(/[|]/g, '')
  return `${name ? `${name}|` : ''}${Math.round(workArea.width)}x${Math.round(workArea.height)}@${sf}`
}

/** Nearest allowed step to any number (percent); garbage -> default. */
export function snapZoom(pct: unknown): number {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return ZOOM_DEFAULT
  let best: number = ZOOM_DEFAULT
  let diff = Infinity
  for (const s of ZOOM_STEPS) {
    const d = Math.abs(s - pct)
    if (d < diff) {
      diff = d
      best = s
    }
  }
  return best
}

/** One step up (+1) or down (-1) from the current percent; stays at the ends. */
export function stepZoom(cur: number, dir: 1 | -1): number {
  const i = ZOOM_STEPS.indexOf(snapZoom(cur) as (typeof ZOOM_STEPS)[number])
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))]
}

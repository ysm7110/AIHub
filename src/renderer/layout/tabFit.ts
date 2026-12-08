// [shell] Pure helper for the tab bar: which tabs fit in the available width. No React.

/**
 * widths[i] = natural width of tab i. The active tab is always shown. When not everything fits, room for the
 * "more" button is reserved and tabs are added in order until the space is used up.
 * Returns shown[i] (true = in the bar, false = goes into the more menu).
 */
export function fitTabs(widths: number[], activeIndex: number, available: number, gap: number, moreWidth: number): boolean[] {
  const n = widths.length
  const total = widths.reduce((a, w) => a + w, 0) + gap * Math.max(0, n - 1)
  if (total <= available) return widths.map(() => true)
  const shown = widths.map(() => false)
  let room = available - moreWidth - gap
  if (activeIndex >= 0 && activeIndex < n) {
    shown[activeIndex] = true
    room -= widths[activeIndex] + gap
  }
  for (let i = 0; i < n; i++) {
    if (shown[i]) continue
    if (widths[i] + gap <= room) {
      shown[i] = true
      room -= widths[i] + gap
    } else {
      // keep order simple: once one tab does not fit, later (possibly narrower) tabs are not squeezed in ahead of it
      break
    }
  }
  return shown
}

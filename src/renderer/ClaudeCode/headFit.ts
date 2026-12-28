// [cc] Pure logic of the room header's "fit or move to ⋯" (HeadOverflow.tsx) and of the merged "이어갔어요" notes.
// No DOM, no React: tested without the app.

export interface FitItem {
  key: string
  /** smaller = more important (stays in the header longer) */
  prio: number
  /** width with full labels / short labels (0 = renders nothing) */
  full: number
  compact: number
}

export interface FitResult {
  /** short labels in the header row */
  compact: boolean
  /** keys moved to the ⋯ menu */
  hidden: string[]
}

/** width of a row of items with `gap` between the ones that render something */
export function rowWidth(widths: number[], gap: number): number {
  const shown = widths.filter((w) => w > 0)
  return shown.length ? shown.reduce((a, b) => a + b, 0) + gap * (shown.length - 1) : 0
}

/**
 * Chips named in `alwaysMenu` (narrow.config.json head.alwaysMenu) are in ⋯ however wide the header is; then the ⋯
 * button is always there, so the others get `availWithMore`. For the others:
 * 1) everything with full labels fits → as is; 2) with short labels → compact;
 * 3) otherwise short labels and the least important items go to ⋯ until the rest fits `availWithMore`
 *    (the room left once the ⋯ button itself is there).
 * `hidden` is in the order of `items`.
 */
export function planHead(
  items: FitItem[],
  avail: number,
  availWithMore: number,
  gap: number,
  alwaysMenu: readonly string[] = [],
  /** how much wider the menu button is with full labels (it names what is on) than with short ones */
  moreExtra = 0,
  /** chips that never move to the menu, however narrow the header is (head.alwaysRow) */
  alwaysRow: readonly string[] = []
): FitResult {
  const pinned = new Set(alwaysMenu)
  const rest = items.filter((i) => !pinned.has(i.key))
  const out = new Set(items.filter((i) => pinned.has(i.key)).map((i) => i.key))
  const result = (compact: boolean): FitResult => ({ compact, hidden: items.filter((i) => out.has(i.key)).map((i) => i.key) })
  const room = out.size ? availWithMore : avail
  if (rowWidth(rest.map((i) => i.full), gap) <= room - (out.size ? moreExtra : 0)) return result(false)
  if (rowWidth(rest.map((i) => i.compact), gap) <= room) return result(true)
  const keep = [...rest]
  // least important first; among equals the one further right goes first
  const order = rest
    .map((it, i) => ({ it, i }))
    .sort((a, b) => b.it.prio - a.it.prio || b.i - a.i)
    .map((x) => x.it)
  for (const it of order) {
    if (rowWidth(keep.map((i) => i.compact), gap) <= availWithMore) break
    if (alwaysRow.includes(it.key)) continue
    keep.splice(keep.indexOf(it), 1)
    if (it.compact > 0 || it.full > 0) out.add(it.key)
  }
  return result(true)
}

export const sameFit = (a: FitResult, b: FitResult): boolean =>
  a.compact === b.compact && a.hidden.length === b.hidden.length && a.hidden.every((k, i) => k === b.hidden[i])

// ---------- "→ 'X' 방으로 이어갔어요" notes ----------

interface LinkLike {
  id: number
  role: string
  link?: { roomId: string; engine: string; dir: 'from' | 'to'; name: string }
}

/**
 * Notes with a link to the same-named room (same direction and engine) that follow each other are shown once:
 * the newest one whose room still exists (else the newest). Returns the ids to hide.
 * (The same room was handed over several times in a row, e.g. the button pressed again while the summary was made;
 * the extra rooms were then deleted, leaving identical notes behind.)
 */
export function repeatedLinkIds(messages: LinkLike[], roomExists: (id: string) => boolean): Set<number> {
  const hide = new Set<number>()
  let run: LinkLike[] = []
  const flush = (): void => {
    if (run.length > 1) {
      // a link to a room that still exists is never hidden (two different rooms may share a name);
      // only notes of deleted rooms go, keeping the newest one when none of the rooms is left
      const alive = run.filter((m) => roomExists(m.link!.roomId))
      for (const m of run) if (alive.length ? !alive.includes(m) : m !== run[run.length - 1]) hide.add(m.id)
    }
    run = []
  }
  const sameAs = (a: LinkLike, b: LinkLike): boolean =>
    a.link!.dir === b.link!.dir && a.link!.engine === b.link!.engine && a.link!.name === b.link!.name
  for (const m of messages) {
    if (!m.link) {
      // only other system lines (e.g. a 정리 note) may sit between them; a real message ends the run
      if (m.role !== 'system') flush()
      continue
    }
    if (run.length && !sameAs(run[0], m)) flush()
    run.push(m)
  }
  flush()
  return hide
}

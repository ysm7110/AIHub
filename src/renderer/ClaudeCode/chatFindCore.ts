// [cc] Pure logic of "이 방에서 찾기" (Ctrl+F, ChatFind.tsx): find in the drawn text pieces, keep the chosen hit,
// step with wrap-around, first pick by the view. No DOM, no React, no runtime imports: tested without the app
// (scripts/chat-find.test.mjs).

/** One hit inside a run of text pieces (the text nodes of one paragraph): piece index + offset at both ends. */
export interface RunHit {
  run: number
  startPiece: number
  startOffset: number
  endPiece: number
  endOffset: number
}

export interface FindResult {
  hits: RunHit[]
  /** more than `max` hits exist (only `max` are returned) */
  over: boolean
}

/**
 * Lower-case per code point, remembering where every folded unit came from, so that a hit in the folded text maps
 * back to the original even when lower-casing changes the length ("İ" → "i̇").
 */
export function foldText(text: string): { folded: string; from: number[]; to: number[] } {
  let folded = ''
  const from: number[] = []
  const to: number[] = []
  let i = 0
  for (const ch of text) {
    const f = ch.toLowerCase()
    folded += f
    for (let k = 0; k < f.length; k++) {
      from.push(i)
      to.push(i + ch.length)
    }
    i += ch.length
  }
  return { folded, from, to }
}

/** what is searched: spaces at both ends dropped, lower-cased the same way as the text */
export const normQuery = (q: string): string => foldText(q.trim()).folded

/** [start, end) of every hit of the (already normalized) query in `text`, not overlapping, case-insensitive */
export function findInText(text: string, nq: string, limit = Infinity): Array<[number, number]> {
  const out: Array<[number, number]> = []
  if (!nq || !text) return out
  const { folded, from, to } = foldText(text)
  let pos = 0
  while (out.length < limit) {
    const at = folded.indexOf(nq, pos)
    if (at < 0) break
    out.push([from[at], to[at + nq.length - 1]])
    pos = at + nq.length
  }
  return out
}

/** offset in the joined text → piece index + offset inside it (an end offset sticks to the piece it ends in) */
export function locate(lengths: number[], offset: number, isEnd: boolean): [number, number] {
  let acc = 0
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]
    if (isEnd ? offset <= acc + len : offset < acc + len) return [i, offset - acc]
    acc += len
  }
  const last = Math.max(0, lengths.length - 1)
  return [last, lengths[last] ?? 0]
}

/**
 * Hits in runs of text pieces (a run = the text nodes of one paragraph, joined: "foo **bar**" is "foo " + "bar").
 * Stops after `max` hits; `over` tells there were more.
 */
export function findInRuns(runs: string[][], query: string, max: number): FindResult {
  const nq = normQuery(query)
  const hits: RunHit[] = []
  if (!nq) return { hits, over: false }
  for (let r = 0; r < runs.length; r++) {
    const pieces = runs[r]
    const lengths = pieces.map((p) => p.length)
    for (const [s, e] of findInText(pieces.join(''), nq, max + 1 - hits.length)) {
      if (hits.length >= max) return { hits, over: true }
      const [sp, so] = locate(lengths, s, false)
      const [ep, eo] = locate(lengths, e, true)
      hits.push({ run: r, startPiece: sp, startOffset: so, endPiece: ep, endOffset: eo })
    }
  }
  return { hits, over: false }
}

/** next (+1) / previous (-1) with wrap-around; -1 when there is nothing */
export function stepIndex(i: number, len: number, dir: 1 | -1): number {
  if (len <= 0) return -1
  if (i < 0 || i >= len) return dir > 0 ? 0 : len - 1
  return (i + dir + len) % len
}

/**
 * First pick: the lowest hit that is on screen, else the nearest one above the view (people start at the bottom of
 * a chat and look for older text), else the first one (all are below). `tops` = hit tops in document order.
 */
export function pickInitial(tops: number[], viewBottom: number): number {
  if (!tops.length) return -1
  // tops grow in document order: binary search for the last top above the view's bottom edge
  let lo = 0
  let hi = tops.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tops[mid] < viewBottom) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found >= 0 ? found : 0
}

/**
 * After a recount: the same hit (by key) stays chosen; gone → the one now at its place (clamped). Nothing was chosen
 * (there were no hits) and hits appeared → `firstPick()` (the view-based first pick; no scroll).
 */
export function reselect(prevKey: string | null, prevIndex: number, keys: string[], firstPick: () => number = () => -1): number {
  if (!keys.length) return -1
  if (prevKey !== null) {
    const at = keys.indexOf(prevKey)
    if (at >= 0) return at
  }
  if (prevIndex < 0) return firstPick()
  return Math.min(prevIndex, keys.length - 1)
}

/**
 * Hits per searched block (in screen order) → how many of each are kept so the total stays within `max`, and
 * whether more exist. Every block is searched for up to max + 1 hits, so exactly `max` is told apart from more.
 */
export function capInOrder(counts: number[], max: number): { take: number[]; over: boolean } {
  const take: number[] = []
  let left = max
  let over = false
  for (const c of counts) {
    const t = Math.min(c, left)
    take.push(t)
    if (c > t) over = true
    left -= t
  }
  return { take, over }
}

export interface CountText {
  none: string
  /** "{n}/{total}" */
  count: string
  /** "{n}/{max}+" */
  over: string
}

/** "3/12", "3/999+", "없어요" (0 hits), "" (nothing typed) */
export function countLabel(index: number, total: number, over: boolean, max: number, query: string, t: CountText): string {
  if (!normQuery(query)) return ''
  if (total <= 0) return t.none
  const n = String(index >= 0 ? index + 1 : 0)
  return (over ? t.over : t.count).replace('{n}', n).replace('{total}', String(total)).replace('{max}', String(max))
}

/** a key press that belongs to the Korean IME composition (ignored by the find box) */
export const isImeKey = (e: { isComposing?: boolean; keyCode?: number }): boolean => !!e.isComposing || e.keyCode === 229

/** text picked in the chat that may fill the find box: one line, not empty, cut to `maxLen` */
export function selectionQuery(sel: string, maxLen: number): string {
  const s = sel.trim()
  if (!s || /[\r\n]/.test(s)) return ''
  return s.slice(0, maxLen)
}

/** placeholder with the room name, shortened */
export function placeholderFor(template: string, roomName: string, maxLen: number): string {
  const name = [...roomName.trim()]
  const short = name.length > maxLen ? `${name.slice(0, Math.max(1, maxLen - 1)).join('')}…` : name.join('')
  return template.replace('{room}', short)
}

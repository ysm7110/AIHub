// [phone] Reading an AI answer as headings, lists, tables … (no DOM, no React). Only the look changes: every letter stays text,
// and links keep the rules of ./core.ts pieces(). Never used for a card: what is allowed there is shown exactly as it is.
import { blocks, pieces, type Piece } from './core'

export type Inline = Piece & { bold?: boolean }
export interface Item {
  depth: number
  /** the number as written, or '' for a dot */
  mark: string
  text: string
}
export type Part =
  | { kind: 'code'; text: string }
  | { kind: 'p' | 'quote'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'hr' }
  | { kind: 'list'; items: Item[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
type Open = Extract<Part, { kind: 'p' | 'quote' | 'list' }>

const DEPTH_MAX = 3
/** a bigger table stays letters: every cell costs the phone something */
const COLS_MAX = 30
const CELLS_MAX = 3000
const HEAD = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/
const ITEM = /^([ \t]*)(?:[-*+]|(\d{1,9}[.)]))[ \t]+(\S.*)$/
const QUOTE = /^ {0,3}> ?(.*)$/
const isRule = (line: string): boolean => /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.replace(/[ \t]/g, ''))
const width = (space: string): number => space.replace(/\t/g, '    ').length

/** a | b | c: a bar inside `code` or after a backslash does not divide */
export function cells(line: string): string[] {
  const out: string[] = []
  let cell = ''
  let code = false
  const s = line.trim().replace(/^\|/, '')
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cell += '|'
      i++
    } else if (s[i] === '|' && !code) {
      out.push(cell.trim())
      cell = ''
    } else {
      if (s[i] === '`') code = !code
      cell += s[i]
    }
  }
  if (cell.trim()) out.push(cell.trim())
  return out
}
function isDivider(line: string | undefined): boolean {
  if (!line?.includes('|')) return false
  const all = cells(line)
  return all.length > 0 && all.every((c) => /^:?-+:?$/.test(c))
}

export function parts(text: string): Part[] {
  const out: Part[] = []
  for (const b of blocks(text)) {
    if (b.code) out.push({ kind: 'code', text: b.text })
    else readLines(b.text.split('\n'), out)
  }
  return out
}

function readLines(all: string[], out: Part[]): void {
  /** what the next line may still belong to */
  let open: Open | null = null
  /** how far each level of the open list is moved in */
  let steps: number[] = []
  let gap = false
  for (let i = 0; i < all.length; i++) {
    const line = all[i]
    const now: Open | null = open
    if (!line.trim()) {
      if (now?.kind !== 'list') open = null
      gap = true
      continue
    }
    const after = gap
    gap = false
    const head = HEAD.exec(line)
    const item = ITEM.exec(line)
    const quote = QUOTE.exec(line)
    if (head) {
      out.push({ kind: 'h', level: head[1].length, text: head[2].trim() })
      open = null
    } else if (isRule(line)) {
      out.push({ kind: 'hr' })
      open = null
    } else if (line.includes('|') && isDivider(all[i + 1]) && cells(line).length === cells(all[i + 1]).length && cells(line).length <= COLS_MAX) {
      const names = cells(line)
      const rows: string[][] = []
      let count = names.length
      for (i += 2; i < all.length && all[i].trim() && all[i].includes('|'); i++) {
        const row = cells(all[i])
        if (row.length > COLS_MAX) break
        // a longer row keeps its extra cells: nothing of the answer is dropped
        while (row.length < names.length) row.push('')
        if ((count += row.length) > CELLS_MAX) break
        rows.push(row)
      }
      i--
      out.push({ kind: 'table', head: names, rows })
      open = null
    } else if (item) {
      const at = width(item[1])
      if (now?.kind !== 'list') steps = []
      while (steps.length && steps[steps.length - 1] > at) steps.pop()
      if (!steps.length || at > steps[steps.length - 1] + 1) steps.push(at)
      const one: Item = { depth: Math.min(steps.length - 1, DEPTH_MAX), mark: item[2] ?? '', text: item[3].trim() }
      if (now?.kind === 'list') now.items.push(one)
      else out.push((open = { kind: 'list', items: [one] }))
    } else if (quote) {
      if (now?.kind === 'quote') now.text += `\n${quote[1]}`
      else out.push((open = { kind: 'quote', text: quote[1] }))
    } else if (now?.kind === 'list' && (!after || /^(?: {2}|\t)/.test(line))) now.items[now.items.length - 1].text += `\n${line.trim()}`
    else if (now?.kind === 'p') now.text += `\n${line}`
    else out.push((open = { kind: 'p', text: line }))
  }
}

/** pieces() with **bold**. A pair works right next to Korean letters too; a ** without its partner stays two stars. */
export function inline(text: string, picture: string): Inline[] {
  type Bit = Inline & { star?: boolean }
  const bits: Bit[] = []
  for (const p of pieces(text, picture)) {
    if (p.kind !== 'text') {
      bits.push({ ...p })
      continue
    }
    p.text.split(/(?<!\*)\*\*(?!\*)/).forEach((t, i) => {
      if (i) bits.push({ kind: 'text', text: '**', star: true })
      if (t) bits.push({ kind: 'text', text: t })
    })
  }
  const solid = (b: Bit | undefined, end: boolean): boolean => !!b && !b.star && (b.kind !== 'text' || /\S/.test(end ? b.text.slice(-1) : b.text[0]))
  let from = -1
  const drop = new Set<number>()
  bits.forEach((b, i) => {
    if (!b.star) return
    if (from >= 0 && solid(bits[i - 1], true)) {
      for (let k = from + 1; k < i; k++) bits[k].bold = true
      drop.add(from).add(i)
      from = -1
    } else if (solid(bits[i + 1], false)) from = i
  })
  return bits.filter((_, i) => !drop.has(i)).map(({ kind, text: t, bold }) => (bold ? { kind, text: t, bold } : { kind, text: t }))
}

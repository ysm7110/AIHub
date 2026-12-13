// [cc/workroom] 작업실: what only the screen decides, as pure functions (no DOM, no React, no runtime imports:
// tested with plain node, scripts/workroom-core.test.mjs). The rooms and AI trees themselves are built in main
// (src/main/claudeCode/workroomCore.ts).
import type { CcEngine } from './ipc/cc'
import type { CcWorkroom, CcWrNode, CcWrRoom, CcWrState, CcWrUi } from './ipc/workroom'

/** "{name} 도우미" + { name: 'Codex' } -> "Codex 도우미" (unknown places stay as they are) */
export function fill(tpl: string, vars: Record<string, string | number> = {}): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

type Text = (key: string, vars?: Record<string, string | number>) => string

/** 이 / 가 after a name: by the last Hangul syllable's final consonant; digits by their Korean reading; Latin names
 *  by a rough rule (ending in l, m, n, ng reads with a final consonant: "Plan이", else "Claude가"). */
export function josa(name: string): '이' | '가' {
  // "다른 프로그램(자동 실행)": the word before a closing bracket group decides; quotes and dots at the end are skipped
  const whole = name
  for (let k = 0; k < 8; k++) {
    name = name.replace(/[\s"'”’.,!?]+$/, '')
    if (!/[)\]}]$/.test(name)) break
    // back to the opening bracket that pairs with the last one
    let depth = 0
    let i = name.length - 1
    for (; i >= 0; i--) {
      if (/[)\]}]/.test(name[i])) depth++
      else if (/[([{]/.test(name[i]) && --depth === 0) break
    }
    name = name.slice(0, Math.max(i, 0))
  }
  name = name || whole
  const ch = name.trim().slice(-1)
  const code = ch.charCodeAt(0)
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? '이' : '가'
  if (/[0-9]/.test(ch)) return '013678'.includes(ch) ? '이' : '가'
  return /[lmn]$|ng$/i.test(name.trim()) ? '이' : '가'
}

// ---------- 머리 줄: 지금 하는 일 ----------

export interface WrHead {
  /** "<room id>/<node id>" */
  key: string
  roomId: string
  engine: CcEngine
  roomName: string
  node: CcWrNode
}

const working = (rooms: CcWrRoom[]): WrHead[] => {
  const out: WrHead[] = []
  for (const r of rooms) {
    const walk = (n: CcWrNode): void => {
      if (n.state === 'work') out.push({ key: `${r.roomId}/${n.id}`, roomId: r.roomId, engine: r.engine, roomName: r.name, node: n })
      n.children.forEach(walk)
    }
    walk(r.root)
  }
  return out
}

/**
 * Which work the head shows. The one shown stays (its line follows what that AI does) until it ends, the looked-at
 * room changes, or the looked-at room gets work of its own while the head shows another room. Then: the newest
 * started work of the looked-at room, else the newest started work of all rooms. Never rotated by time.
 */
export function pickHead(prevKey: string | null, prevSel: string | null, rooms: CcWrRoom[], sel: string | null): WrHead | null {
  const all = working(rooms)
  const cur = prevKey ? all.find((w) => w.key === prevKey) : undefined
  const inSel = all.filter((w) => w.roomId === sel)
  if (cur && prevSel === sel && (cur.roomId === sel || !inSel.length)) return cur
  const newest = (list: WrHead[]): WrHead | null =>
    list.reduce<WrHead | null>((best, w) => (!best || (w.node.startedAt ?? 0) > (best.node.startedAt ?? 0) ? w : best), null)
  return newest(inSel) ?? newest(all)
}

// ---------- 넓은 가지 ----------

/** one card of the sideways tree + the gap next to it (workroom.css --wr-org-card + .org li padding) */
const ORG_SLOT = 276
const ORG_PAD = 40

/** how many cards the sideways tree needs next to each other (a folded "끝난 AI N명" line counts as one) */
function orgSlots(node: CcWrNode, foldAt: number): number {
  if (!node.children.length || foldOf(node, foldAt).can) return 1
  return node.children.reduce((n, c) => n + orgSlots(c, foldAt), 0)
}

/** Draw this room's tree sideways: its box is wide enough (wideAt) and the tree fits without sliding sideways. */
export function treeWide(root: CcWrNode, bodyWidth: number, wideAt: number, foldAt: number): boolean {
  return bodyWidth >= wideAt && orgSlots(root, foldAt) * ORG_SLOT + ORG_PAD <= bodyWidth
}

// ---------- 방 상자 ----------

/** nobody of the room works, waits or has a problem (its title is dimmed, "모두 쉼") */
export const roomResting = (room: CcWrRoom): boolean => !room.counts.work && !room.counts.wait && !room.counts.error

/** What the folded line of a resting room says. 'failed' = its last work ended with an error the person already went
 *  to see: no longer counted as a problem and never unfolded by itself, but not called "모두 쉼" either (the card
 *  inside says "지난 일은 오류로 끝내지 못했어요"). Told by the card's own wording: both come from the same text map. */
export const restKind = (room: CcWrRoom, text: Record<string, string>): 'failed' | 'idle' =>
  room.root.state === 'ready' && !!text['ready.failedSeen'] && room.root.text === text['ready.failedSeen'] ? 'failed' : 'idle'

/** Open at first: every room where something goes on (work, a card that waits for the person, a problem). A resting
 *  room starts as one folded line, the looked-at room too. What the person folded / unfolded stays. */
export const roomOpen = (room: CcWrRoom, manual: boolean | undefined): boolean => manual ?? !roomResting(room)

/** Nothing at all goes on: no AI works (in the app or outside it), nothing waits for the person, no problem is left.
 *  Only then the head is the one plain line "모두 쉬고 있어요". */
export const allCalm = (snap: Pick<CcWorkroom, 'working' | 'waits' | 'problems' | 'rooms'>, outsideWork: number): boolean =>
  snap.working === 0 && outsideWork === 0 && snap.waits.length === 0 && snap.problems.length === 0 && snap.rooms.every(roomResting)

/** The room boxes one 작업실 view draws: resting rooms hidden at first are left out, except the room the pane looks
 *  at (keep) and after [쉬는 방 N개 보기] (allIdle). The order of the picture is kept. */
export function shownRooms(snap: Pick<CcWorkroom, 'rooms' | 'idleHidden'>, allIdle: boolean, keep: string | null): { rooms: CcWrRoom[]; hiddenIdle: number } {
  if (allIdle) return { rooms: snap.rooms, hiddenIdle: 0 }
  const hidden = new Set(snap.idleHidden)
  const rooms = snap.rooms.filter((r) => !hidden.has(r.roomId) || r.roomId === keep)
  return { rooms, hiddenIdle: snap.rooms.length - rooms.length }
}

// ---------- 방 상자 격자 ----------

/** gap between two room boxes (workroom.css .wr-grid gap) and the box's own left + right padding and border */
const GRID_GAP = 8
const BOX_PAD = 22

/**
 * Room boxes next to each other: as many columns as fit with at least colMinWidth each, 1..maxCols, never more than
 * there are boxes. inner = the width a box has for its AI tree (what treeWide is asked with).
 */
export function gridFit(bodyWidth: number, boxes: number, v: CcWrUi['view']): { cols: number; inner: number } {
  const byWidth = Math.floor((bodyWidth + GRID_GAP) / (v.colMinWidth + GRID_GAP))
  const cols = Math.max(1, Math.min(v.maxCols, byWidth, Math.max(1, boxes)))
  const box = (bodyWidth - GRID_GAP * (cols - 1)) / cols
  return { cols, inner: Math.max(0, Math.floor(box - BOX_PAD)) }
}

// ---------- 방 목록 표시 · 알림 칩 ----------

export interface WrListMark {
  /** what the row's tooltip says */
  state: CcWrState
  /** the icon drawn on the row: 답 필요 / 문제 / 일하는 중 / 방금 끝남; null = nothing (resting) */
  mark: 'wait' | 'error' | 'work' | 'done' | null
}

/** One room's mark in the room list, from the same picture as the 작업실. A room that waits for the person says so
 *  even when one of its AIs also has a problem (the answer is what the person has to do first). */
export function listMark(room: CcWrRoom, recentDone: boolean): WrListMark {
  if (room.counts.wait > 0) return { state: 'wait', mark: 'wait' }
  if (room.counts.error > 0) return { state: 'error', mark: 'error' }
  if (room.counts.work > 0) return { state: 'work', mark: 'work' }
  return { state: room.state, mark: room.state === 'done' && recentDone ? 'done' : null }
}

/** room id -> mark, for every room of the picture */
export function listMarks(snap: Pick<CcWorkroom, 'rooms' | 'recentDone'>): Record<string, WrListMark> {
  const recent = new Set(snap.recentDone)
  const out: Record<string, WrListMark> = {}
  for (const r of snap.rooms) out[r.roomId] = listMark(r, recent.has(r.roomId))
  return out
}

/** the room has something for the person to do or to look at ([할 일 있는 방만], and the rows that carry a word):
 *  답 필요, 문제, and 방금 끝남 (ended a moment ago and not looked at yet; gone once the room is opened) */
export const markTodo = (m: WrListMark | undefined): boolean => m?.mark === 'wait' || m?.mark === 'error' || m?.mark === 'done'

/** the room is in the "내 답 필요 · 문제" chip (방금 끝남 is in the list's filter, but nothing the chip counts) */
export const markAlert = (m: WrListMark | undefined): boolean => m?.mark === 'wait' || m?.mark === 'error'

/** the strongest mark of a group of rooms (section head): 답 필요 > 문제 > 일하는 중 (> 방금 끝남 when asked) */
export function groupMark(marks: (WrListMark | undefined)[], withDone: boolean): WrListMark['mark'] {
  const has = (k: WrListMark['mark']): boolean => marks.some((m) => m?.mark === k)
  return has('wait') ? 'wait' : has('error') ? 'error' : has('work') ? 'work' : withDone && has('done') ? 'done' : null
}

/** [할 일 있는 방만] stays on only while a room has something to do (the list is never left empty by it). */
export const todoFilterOn = (wanted: boolean, todoRooms: number): boolean => wanted && todoRooms > 0

// ---------- 끝난 방 한 줄 ----------
// The first line of the room's last answer, cut short. No AI is asked for a summary (no tokens): it is only what the
// answer itself starts with, so it is always shown AFTER the verdict words ("맡은 일을 끝냈어요 · 「…」"), never
// instead of them.

const LINE_MAX_DEFAULT = 60

/** how long the cut line may be: text "done.lineMax" of config/workroom.default.json (10~120 letters) */
export function lineMax(text: Record<string, string>): number {
  const n = Number.parseInt(text['done.lineMax'] ?? '', 10)
  return Number.isFinite(n) ? Math.max(10, Math.min(120, n)) : LINE_MAX_DEFAULT
}

/** one line of Markdown as plain words ('' = nothing to read in it: a rule, a table's dash row, an image alone) */
function plainLine(line: string): string {
  let s = line.trim()
  const table = s.startsWith('|')
  if (/^([-*_=]\s*){3,}$/.test(s) || /^\|?[\s:|-]+\|?$/.test(s)) return ''
  // heading marks, quote marks, list marks ("- ", "1. ", "- [x] ")
  s = s.replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)+/, '')
  s = s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1') // an address in <> is words, not a tag
    .replace(/<\/?[a-zA-Z][^>]{0,200}>/g, ' ')
    // emphasis and code marks only: a lone * or ~ between words ("2 * 3", "2*3") is part of what the line says
    .replace(/`+|\*{2,}|~{2,}|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/(?<![\p{L}\p{N}*])\*(\S(?:[^*\n]*\S)?)\*/gu, '$1') // *기울임* ("*하나*를" too)
    .replace(/\|/g, (bar) => (table ? ' ' : bar)) // the bars of a table row; "A | B" in a sentence stays
    .replace(/\s+/g, ' ')
    .trim()
  return /[\p{L}\p{N}]/u.test(s) ? s : ''
}

/** a first line shorter than this goes on with the next one(s), at most SHORT_JOIN_LINES lines in all */
const SHORT_LINE = 12
const SHORT_JOIN_LINES = 3

/** The first line of an answer that has words in it: code blocks, empty lines and rules are passed over, the marks
 *  in front of a line (#, -, 1., >) and inside it (**, `) are taken off, a long line ends with "…". '' = none. */
export function firstLine(md: string, max: number = LINE_MAX_DEFAULT): string {
  const got: string[] = []
  let fence = ''
  for (const raw of md.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1]
    if (fence) {
      // a code block ends with the same mark (at least as long as the one that opened it)
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && /^\s*[`~]+\s*$/.test(raw)) fence = ''
      continue
    }
    if (mark) {
      fence = mark
      continue
    }
    const s = plainLine(raw)
    if (!s) continue
    // a line that says too little by itself (a heading like "요약", a lone "1") goes on with the next lines
    got.push(s)
    // a whole sentence ("수정을 마쳤습니다.") is enough however short it is
    if (got.length >= SHORT_JOIN_LINES || [...got.join(' · ')].length >= SHORT_LINE || /[.!?。…]$/.test(s)) break
  }
  const letters = [...got.join(' · ')]
  return letters.length > max ? `${letters.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…` : letters.join('')
}

interface MsgLike {
  role: string
  text: string
}
const lineMemo = new WeakMap<readonly MsgLike[], { max: number; line: string }>()

/** The cut first line of the room's last answer: the newest answer written after the person's newest message (an
 *  older answer is not the result of the last work). '' = no such answer. Remembered per message list. */
export function lastAnswerLine(messages: readonly MsgLike[], max: number = LINE_MAX_DEFAULT): string {
  const hit = lineMemo.get(messages)
  if (hit && hit.max === max) return hit.line
  let line = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user') break
    if (m.role === 'assistant') {
      line = firstLine(m.text, max)
      break
    }
  }
  lineMemo.set(messages, { max, line })
  return line
}

/** The card of a room's AI that finished its work: its verdict words + the answer's first line. Every other card
 *  (working, stopped, failed, "지난 대화가 있어요") and a room without such a line keeps its words as they are. */
export function doneText(node: Pick<CcWrNode, 'kind' | 'state' | 'text'>, line: string, text: Record<string, string>): string {
  if (!line || node.kind !== 'main' || node.state !== 'done' || !text['done.ok'] || node.text !== text['done.ok']) return node.text
  return fill(text['done.withLine'] || '{done} · 「{line}」', { done: node.text, line })
}

// ---------- 끝난 AI 접기 ----------

const allDone = (n: CcWrNode): boolean => n.state === 'done' && n.children.every(allDone)
const size = (n: CcWrNode): number => 1 + n.children.reduce((s, c) => s + size(c), 0)

/** The AIs one AI handed work to can be folded into "끝난 AI N명" when there are foldAt or more of them and every
 *  one is finished down to its own branches. count = all AIs under them. */
export function foldOf(node: CcWrNode, foldAt: number): { can: boolean; count: number } {
  const k = node.children
  const can = k.length >= foldAt && k.every(allDone)
  return { can, count: can ? k.reduce((s, c) => s + size(c), 0) : 0 }
}

// ---------- 카드 ----------

/** "방금" / "3분째" / "2시간째"; when the app's 오래 멈춤 rule holds: "8분째 소식 없음". '' for 대기 중 / 완료. */
export function agoText(node: CcWrNode, now: number, t: Text): { text: string; quiet: boolean } {
  if (node.state === 'ready' || node.state === 'done') return { text: '', quiet: false }
  const span = (from: number): string => {
    const m = Math.floor(Math.max(0, now - from) / 60_000)
    return m < 1 ? '' : m < 60 ? t('ago.min', { n: m }) : t('ago.hour', { n: Math.floor(m / 60) })
  }
  if (node.state === 'work' && node.quietSince !== undefined) {
    const s = span(node.quietSince)
    if (s) return { text: t('ago.quiet', { span: s }), quiet: true }
  }
  if (node.since === undefined) return { text: '', quiet: false }
  return { text: span(node.since) || t('ago.now'), quiet: false }
}

/** one line of plain words: line breaks and control letters become a space (what is drawn in one line / a tooltip row) */
const oneLine = (s: string | undefined): string =>
  (s ?? '')
    // control letters and every kind of line break / space (\s covers U+2028, U+2029)
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()

/** 할 일 2/5개 완료 + 40 % bar; with the item being worked on: "할 일 2/5 · 지금: 저장 버튼 고치는 중" (the line is
 *  cut with "…" by the card, the whole of it is in its tooltip); everything done: "모두 완료 ✓" without a bar.
 *  An emptied "progressNow" wording keeps the line as it was. */
export function progressView(p: { done: number; total: number; now?: string }, t: Text): { all: boolean; pct: number; text: string } {
  const total = Math.max(1, p.total)
  const done = Math.max(0, Math.min(total, p.done))
  const all = done >= total
  const now = all ? '' : oneLine(p.now)
  const text = all ? t('progressAll') : (now && t('progressNow', { done, total, now })) || t('progress', { done, total })
  return { all, pct: Math.round((done / total) * 100), text }
}

/** The 맡긴 일 line of a card: line = "맡긴 일: …" ('' = not drawn: nothing was asked, or the "task" wording was
 *  emptied), tip = its tooltip: the whole line, and what the person sent while it ran as a second row ("추가로 보낸
 *  말: …"; never drawn on the card itself). */
export function taskView(node: { task?: string; taskMore?: string }, t: Text): { line: string; tip: string } {
  const task = oneLine(node.task)
  const line = task ? t('task', { task }) : ''
  if (!line) return { line: '', tip: '' }
  const more = oneLine(node.taskMore)
  const moreLine = more ? t('taskMore', { more }) : ''
  return { line, tip: moreLine ? `${line}\n${moreLine}` : line }
}

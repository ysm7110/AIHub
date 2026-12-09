// [cc/workroom] 작업실: what only the screen decides, as pure functions (no DOM, no React, no runtime imports:
// tested with plain node, scripts/workroom-core.test.mjs). The rooms and AI trees themselves are built in main
// (src/main/claudeCode/workroomCore.ts).
import type { CcEngine } from './ipc/cc'
import type { CcWrNode, CcWrRoom, CcWrUi } from './ipc/workroom'

/** "{name} 도우미" + { name: 'Codex' } -> "Codex 도우미" (unknown places stay as they are) */
export function fill(tpl: string, vars: Record<string, string | number> = {}): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

type Text = (key: string, vars?: Record<string, string | number>) => string

/** 이 / 가 after a name: by the last Hangul syllable's final consonant; digits by their Korean reading; Latin names
 *  by a rough rule (ending in l, m, n, ng reads with a final consonant: "Plan이", else "Claude가"). */
export function josa(name: string): '이' | '가' {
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

/** Draw this room's tree sideways: the panel is wide enough (wideAt) and the tree fits without sliding sideways. */
export function treeWide(root: CcWrNode, bodyWidth: number, wideAt: number, foldAt: number): boolean {
  return bodyWidth >= wideAt && orgSlots(root, foldAt) * ORG_SLOT + ORG_PAD <= bodyWidth
}

// ---------- 방 상자 ----------

/** Open at first: the looked-at room and rooms that wait for the person. What the person folded / unfolded stays. */
export const roomOpen = (room: CcWrRoom, sel: string | null, manual: boolean | undefined): boolean =>
  manual ?? (room.roomId === sel || room.counts.wait > 0)

/** nobody of the room works, waits or has a problem (its title is dimmed, "모두 쉼") */
export const roomResting = (room: CcWrRoom): boolean => !room.counts.work && !room.counts.wait && !room.counts.error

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

/** 할 일 2/5개 완료 + 40 % bar; everything done: "모두 완료 ✓" without a bar. */
export function progressView(p: { done: number; total: number }, t: Text): { all: boolean; pct: number; text: string } {
  const total = Math.max(1, p.total)
  const done = Math.max(0, Math.min(total, p.done))
  const all = done >= total
  return { all, pct: Math.round((done / total) * 100), text: all ? t('progressAll') : t('progress', { done, total }) }
}

// ---------- 옆 칸 폭 ----------

/**
 * Width the panel gets next to the chat. paneWidth = the tab's width (0 = not measured / hidden: as wanted),
 * sideWidth = the room list's width when it is drawn next to the chat. The panel shrinks (down to minWidth) so the
 * chat keeps chatMinWidth; when even minWidth does not fit, it is not drawn next to the chat (fits = false: the
 * button opens it over the chat instead).
 */
export function panelFit(paneWidth: number, sideWidth: number, want: number, p: CcWrUi['panel']): { fits: boolean; width: number } {
  const w = Math.round(Math.max(p.minWidth, Math.min(p.maxWidth, want)))
  if (paneWidth <= 0) return { fits: true, width: w }
  const room = paneWidth - sideWidth - p.chatMinWidth
  return room >= p.minWidth ? { fits: true, width: Math.min(w, Math.floor(room)) } : { fits: false, width: w }
}

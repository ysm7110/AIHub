// [cc] Attachments waiting to be sent, per room (shared by every pane showing the room, kept across room
// switches). The renderer never reads files: it only passes paths (from preload webUtils) or pasted
// clipboard bytes to main, which validates, stages and returns names/sizes/thumbnails.
import { useSyncExternalStore } from 'react'
import { FileText, Film, Image as ImageIcon, type LucideIcon } from 'lucide-react'
import { CC_ATTACH_LIMITS, type CcAttachResult, type CcAttachment, type CcAttachmentKind } from '../../shared/ipc'

export interface Draft {
  items: CcAttachment[]
  /** last attach problem (refused files), shown above the chips */
  note: string
  busy: boolean
  /** text to put into the input box once (handoff context, compare text); the Composer takes it */
  prefill?: string
}

const EMPTY: Draft = { items: [], note: '', busy: false }
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()

const get = (roomId: string): Draft => drafts.get(roomId) ?? EMPTY
function patch(roomId: string, p: Partial<Draft>): void {
  drafts.set(roomId, { ...get(roomId), ...p })
  listeners.forEach((l) => l())
}

export function useDraft(roomId: string): Draft {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => get(roomId)
  )
}

export const draftIds = (roomId: string): string[] => get(roomId).items.map((a) => a.id)

function apply(roomId: string, results: CcAttachResult[], extraErrors: string[] = []): void {
  const items = [...get(roomId).items]
  const errors = [...extraErrors]
  for (const r of results) {
    for (const a of r.added) if (!items.some((x) => x.id === a.id)) items.push(a)
    errors.push(...r.errors)
  }
  patch(roomId, { items, note: [...new Set(errors)].join('\n'), busy: false })
}

/** room id -> how many times its draft was dropped (휴지통 / deleted): an attach that began before is no longer its own */
const dropped = new Map<string, number>()
/** true = the draft this attach began for still stands */
type Live = () => boolean

/** Files that arrived after the draft was dropped: never put into the box, and main may forget its copies. */
function discardLate(results: CcAttachResult[]): void {
  const ids = results.flatMap((r) => r.added.map((a) => a.id))
  if (ids.length) void window.hub.invoke('cc:discardAttachments', { ids }).catch(() => undefined)
}

async function guarded(roomId: string, fn: (live: Live) => Promise<void>): Promise<void> {
  if (get(roomId).busy) return
  const gen = dropped.get(roomId)
  const live: Live = () => dropped.get(roomId) === gen
  patch(roomId, { busy: true, note: '' })
  try {
    await fn(live)
  } catch (e) {
    if (!live()) return
    patch(roomId, { busy: false, note: String((e as Error).message ?? e) })
  }
}

/** 📎 button: main shows the file dialog. */
export function pickFiles(roomId: string): Promise<void> {
  return guarded(roomId, async (live) => {
    const r = await window.hub.invoke('cc:pickFiles', { roomId, keep: draftIds(roomId) })
    if (!live()) return discardLate([r])
    apply(roomId, [r])
  })
}

/** Dropped or pasted files: local files go by path, pathless images (clipboard screenshots) by bytes. */
export function addFiles(roomId: string, files: File[]): Promise<void> {
  if (!files.length) return Promise.resolve()
  return guarded(roomId, async (live) => {
    const paths: string[] = []
    const blobs: File[] = []
    const errors: string[] = []
    for (const f of files) {
      const p = window.hub.pathForFile(f)
      if (p) paths.push(p)
      else if (f.type.startsWith('image/')) blobs.push(f)
      else errors.push(`${f.name || '붙여넣은 내용'}: 파일로 첨부할 수 없어요.`)
    }
    const results: CcAttachResult[] = []
    if (paths.length) {
      results.push(await window.hub.invoke('cc:attachPaths', { roomId, keep: draftIds(roomId), paths }))
      if (!live()) return discardLate(results)
      apply(roomId, results.splice(0), [])
      patch(roomId, { busy: true })
    }
    for (const b of blobs) {
      if (b.size > CC_ATTACH_LIMITS.pasteBytes) {
        errors.push(`${b.name || '이미지'}: 이미지는 5MB까지 첨부할 수 있어요.`)
        continue
      }
      const data = await b.arrayBuffer()
      if (!live()) return discardLate(results)
      const keep = [...draftIds(roomId), ...results.flatMap((r) => r.added.map((a) => a.id))]
      results.push(await window.hub.invoke('cc:attachData', { roomId, keep, name: b.name || '붙여넣은 이미지', data }))
      if (!live()) return discardLate(results)
    }
    // keep the note from the path batch too
    const prev = get(roomId).note
    apply(roomId, results, [...(prev ? prev.split('\n') : []), ...errors])
  })
}

/** [수정] on a picture: attach it to the draft and start the request text (nothing is sent). */
export function editPicture(
  roomId: string,
  from: { messageId: number; index: number; generated: true } | { dataUrl: string; name: string }
): Promise<void> {
  return guarded(roomId, async (live) => {
    const keep = draftIds(roomId)
    let r: CcAttachResult
    if ('generated' in from) {
      r = await window.hub.invoke('cc:genImageAttach', { roomId, keep, messageId: from.messageId, index: from.index })
    } else {
      // CSP has no connect-src data:, so decode the base64 by hand
      const bin = atob(from.dataUrl.slice(from.dataUrl.indexOf(',') + 1))
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const data = bytes.buffer
      r = await window.hub.invoke('cc:attachData', { roomId, keep, name: from.name, data })
    }
    if (!live()) return discardLate([r])
    apply(roomId, [r])
    if (r.added.length) setPrefill(roomId, '이 그림을 이렇게 고쳐줘: ')
  })
}

export function removeItem(roomId: string, id: string): void {
  patch(roomId, { items: get(roomId).items.filter((a) => a.id !== id), note: '' })
  void window.hub.invoke('cc:discardAttachments', { ids: [id] })
}

/** The room was moved to 휴지통 / deleted: main threw its staged files away, so a restored room starts with none.
 *  An attach still on its way for it is ignored when it answers. */
export function dropDraft(roomId: string): void {
  dropped.set(roomId, (dropped.get(roomId) ?? 0) + 1)
  if (drafts.delete(roomId)) listeners.forEach((l) => l())
}

/** After a successful send (main already consumed the staged files). */
export function clearSent(roomId: string, ids: string[]): void {
  patch(roomId, { items: get(roomId).items.filter((a) => !ids.includes(a.id)), note: '' })
}

export function clearNote(roomId: string): void {
  if (get(roomId).note) patch(roomId, { note: '' })
}

/** icon of an attachment chip without a picture (input box and sent messages) */
export const attachIcon = (kind: CcAttachmentKind): LucideIcon =>
  kind === 'image' ? ImageIcon : kind === 'video' ? Film : FileText

export const fmtSize = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`

/** Put text into the room's input box (the Composer showing the room takes it once; nothing is sent). */
export function setPrefill(roomId: string, text: string): void {
  patch(roomId, { prefill: text })
}

export function takePrefill(roomId: string): string | undefined {
  const p = get(roomId).prefill
  if (p !== undefined) patch(roomId, { prefill: undefined })
  return p
}

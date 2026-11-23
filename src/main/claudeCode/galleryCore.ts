// [cc/gallery] 결과물 모아보기: pure helpers (no Electron, no file system) so they can be tested without the app.
// File side: ./gallery.ts
import { CC_GALLERY_SAVE_MAX, type CcGalleryItem } from '../../shared/ipc'

const DATA_RE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/
const EXT: Record<string, string> = { png: '.png', jpeg: '.jpg', gif: '.gif', webp: '.webp' }

/** A stored preview data URL -> bytes + file extension (null = not a picture data URL). */
export function decodeDataUrl(s: string): { ext: string; bytes: Buffer } | null {
  const m = DATA_RE.exec(s)
  if (!m) return null
  const bytes = Buffer.from(m[2], 'base64')
  return bytes.length ? { ext: EXT[m[1]], bytes } : null
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

/** A Windows-safe file name stem (no folder parts, no reserved names, short). */
export function safeStem(name: string, fallback = '그림'): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[A-Za-z0-9]{1,5}$/, '')
  // eslint-disable-next-line no-control-regex
  let s = stem.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').replace(/^[. ]+/, '').slice(0, 80)
  if (!s || RESERVED.test(s)) s = fallback
  return s
}

/** stem + ext not in `taken` (lower-case names): "a.png", "a (2).png", … */
export function uniqueName(stem: string, ext: string, taken: Set<string>): string {
  let name = `${stem}${ext}`
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`
  taken.add(name.toLowerCase())
  return name
}

/** cc:gallerySave items: 1..CC_GALLERY_SAVE_MAX of { messageId, index, kind }, duplicates dropped. Throws. */
export function checkItems(v: unknown): CcGalleryItem[] {
  if (!Array.isArray(v) || !v.length || v.length > CC_GALLERY_SAVE_MAX) throw new Error('저장할 그림을 골라 주세요.')
  const seen = new Set<string>()
  const out: CcGalleryItem[] = []
  for (const x of v) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const { messageId, index, kind } = o
    if (typeof messageId !== 'number' || !Number.isInteger(messageId) || messageId <= 0) throw new Error('잘못된 그림')
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 20) throw new Error('잘못된 그림')
    if (kind !== 'sent' && kind !== 'gen') throw new Error('잘못된 그림')
    const key = `${kind}:${messageId}:${index}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ messageId, index, kind })
  }
  return out
}

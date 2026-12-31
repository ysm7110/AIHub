// [phone] Pictures and text files being attached, kept in memory only. Each goes to the PC as soon as it is picked and reaches the AI
// only with a send. The file picker lives here and not in the room's screen: that one may be gone when the person comes back.
import {
  PHONE_FILES_MAX,
  PHONE_FILE_BYTES,
  PHONE_FILE_CHARS,
  type PhoneFileKind,
  type PhoneResult
} from '../../shared/phoneApi'
import { ApiError, call, codeOf, getState, messageOf, sessionNow } from './api'
import text from './text.json'

const t = text.files
/** longest side of a picture sent to the PC */
const SIDE = 2048
/** a PNG (screenshot) up to this goes as it is */
const PNG_KEEP = 1.5 * 1024 * 1024
const THUMB = 96
/** Korean letters take up to 3 bytes; the PC counts the letters */
const TEXT_BYTES = PHONE_FILE_CHARS * 3

export interface Attached {
  id: string
  roomId: string
  /** the login it was picked under. Under another one nothing goes to the PC by itself */
  session: string
  name: string
  kind: PhoneFileKind
  size: number
  state: 'up' | 'ready' | 'error'
  problem?: string
  /** false = sending it again cannot help */
  retry?: boolean
  thumb?: ImageBitmap
}

const lists = new Map<string, Attached[]>()
/** what is sent, kept for another try */
const payloads = new Map<string, string>()
let tell = (): void => {}
let warn: (roomId: string, message: string) => void = () => {}
export const onFiles = (changed: () => void, problem: typeof warn): void => {
  tell = changed
  warn = problem
}

const NONE: Attached[] = []
export const filesOf = (roomId: string): Attached[] => lists.get(roomId) ?? NONE
const find = (x: Attached): Attached | undefined => filesOf(x.roomId).find((y) => y.id === x.id)
function patch(x: Attached, more: Partial<Attached>): void {
  lists.set(x.roomId, filesOf(x.roomId).map((y) => (y.id === x.id ? { ...y, ...more } : y)))
  settled(x.roomId)
  tell()
}
/** nothing is wrong with them (any more): what was said about them is over */
function settled(roomId: string): void {
  if (filesOf(roomId).every((f) => f.state === 'ready') && filesOf(roomId).length < PHONE_FILES_MAX) warn(roomId, '')
}

export function removeFiles(roomId: string, ids: readonly string[]): void {
  for (const f of filesOf(roomId)) {
    if (!ids.includes(f.id)) continue
    payloads.delete(f.id)
    f.thumb?.close()
  }
  lists.set(roomId, filesOf(roomId).filter((f) => !ids.includes(f.id)))
  settled(roomId)
  tell()
}
export function clearFiles(): void {
  for (const id of [...lists.keys()]) removeFiles(id, filesOf(id).map((f) => f.id))
  lists.clear()
  dropPicker()
}
/** The PC has them no more (the app was started anew): each can be put there again. */
export function filesLost(roomId: string, ids: readonly string[]): void {
  for (const f of filesOf(roomId)) if (ids.includes(f.id)) patch(f, { state: 'error', problem: t.lost, retry: true })
}

// ---------- picking ----------

let picker: HTMLInputElement | null = null
function dropPicker(): void {
  if (picker) picker.value = '' // it would hold the files
  picker?.remove()
  picker = null
}
export function pickFiles(roomId: string): void {
  const session = sessionNow()
  dropPicker()
  const el = document.createElement('input')
  picker = el // held, so that it is still there when the person comes back
  el.type = 'file'
  el.multiple = true
  el.className = 'unseen'
  el.tabIndex = -1
  el.setAttribute('aria-hidden', 'true')
  el.addEventListener('change', () => {
    const picked = [...(el.files ?? [])]
    if (picker !== el) return
    dropPicker()
    // logged out or in as somebody else meanwhile: not theirs
    if (picked.length && session && (!sessionNow() || sessionNow() === session)) add(roomId, picked, session)
  })
  el.addEventListener('cancel', () => picker === el && dropPicker())
  document.body.append(el)
  el.click()
}

function add(roomId: string, picked: File[], session: string): void {
  const room = Math.max(0, PHONE_FILES_MAX - filesOf(roomId).length)
  if (picked.length > room) warn(roomId, t.tooMany)
  const fresh = picked.slice(0, room).map((file) => {
    const image = file.type.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i.test(file.name)
    const x: Attached = { id: crypto.randomUUID(), roomId, session, name: file.name || (image ? t.image : t.text), kind: image ? 'image' : 'text', size: file.size, state: 'up' }
    return { x, file }
  })
  lists.set(roomId, [...filesOf(roomId), ...fresh.map((f) => f.x)])
  tell()
  for (const { x, file } of fresh) queue(() => prepare(x, file))
}

/** one after the other: a phone has little memory, and the PC takes only a few at once */
let last: Promise<void> = Promise.resolve()
function queue(work: () => Promise<void>): void {
  last = last.then(work).catch(() => {})
}

async function prepare(x: Attached, file: File): Promise<void> {
  if (!find(x)) return
  try {
    let data: Blob = file
    if (x.kind === 'image') {
      const made = await picture(x, file)
      if (!made) return patch(x, { state: 'error', problem: t.badImage, retry: false })
      data = made
    } else if (file.size > TEXT_BYTES) {
      return patch(x, { state: 'error', problem: /^(?:text\/|$)/.test(file.type) ? t.bigText : t.onlyThese, retry: false })
    }
    if (!data.size || data.size > PHONE_FILE_BYTES) return patch(x, { state: 'error', problem: data.size ? t.big : t.empty, retry: false })
    const base64 = await toBase64(data)
    if (!find(x)) return
    payloads.set(x.id, base64)
    patch(x, { size: data.size })
  } catch {
    return patch(x, { state: 'error', problem: t.unreadable, retry: false })
  }
  await upload(x)
}

/** Drawn anew as JPEG: small enough, a kind every AI reads, and without what the camera wrote into it (place, time). null = not readable */
async function picture(x: Attached, file: File): Promise<Blob | null> {
  const full = await createImageBitmap(file).catch(() => null)
  if (!full) return null
  try {
    const { width: w, height: h } = full
    const cut = Math.min(w, h)
    const small = canvas(THUMB, THUMB)
    small.ctx.drawImage(full, (w - cut) / 2, (h - cut) / 2, cut, cut, 0, 0, THUMB, THUMB)
    const thumb = await createImageBitmap(small.el)
    if (!find(x)) {
      thumb.close()
      return null
    }
    patch(x, { thumb })
    const scale = Math.min(1, SIDE / Math.max(w, h))
    if (scale === 1 && file.type === 'image/png' && file.size <= PNG_KEEP) return file
    const [tw, th] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))]
    const big = canvas(tw, th)
    big.ctx.fillStyle = '#fff' // JPEG has no see-through
    big.ctx.fillRect(0, 0, tw, th)
    big.ctx.drawImage(full, 0, 0, tw, th)
    return await new Promise((resolve) => big.el.toBlob(resolve, 'image/jpeg', 0.88))
  } finally {
    full.close()
  }
}
function canvas(w: number, h: number): { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const el = document.createElement('canvas')
  el.width = w
  el.height = h
  const ctx = el.getContext('2d')
  if (!ctx) throw new Error('canvas')
  ctx.imageSmoothingQuality = 'high'
  return { el, ctx }
}
const toBase64 = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^[^,]*,/, ''))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(b)
  })

// ---------- to the PC ----------

async function upload(x: Attached): Promise<void> {
  const data = payloads.get(x.id)
  if (!data || !find(x)) return
  const body = { roomId: x.roomId, fileId: x.id, name: x.name.slice(0, 300), kind: x.kind, data }
  // the same number again is safe: the PC keeps the first
  for (let left = 1; ; left--) {
    const now = find(x)
    if (!now) return
    if (now.session !== sessionNow()) return patch(x, { state: 'error', problem: t.otherLogin, retry: true })
    try {
      await call<PhoneResult>('POST /api/file', { body })
      return patch(x, { state: 'ready', problem: undefined })
    } catch (e) {
      if (!find(x)) return
      const code = codeOf(e)
      if (left && (code === 'offline' || code === 'login')) {
        // 'login' may only mean an old token
        await getState().catch(() => {})
        continue
      }
      return patch(x, { state: 'error', problem: code === 'offline' ? t.offline : messageOf(e), retry: !(e instanceof ApiError && e.result && code === 'bad') })
    }
  }
}

export function retryFile(x: Attached): void {
  if (find(x)?.state !== 'error' || !payloads.has(x.id)) return
  patch(x, { state: 'up', problem: undefined, session: sessionNow() })
  queue(() => upload(x))
}

export const sizeText = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`)

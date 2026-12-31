// [cc] 폰에서 올린 사진·글 파일. Kept apart from the PC's own attachments (./attachments.ts), in a folder of its own with one folder
// per file: whoever is shown one file (Antigravity: --add-dir) sees no other. Names on the disk are the app's, never the phone's.
// A file goes when there are many newer ones, with its room, and at app start / quit. Rules: ./phoneFilesCore.ts
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, nativeImage } from 'electron'
import type { PhoneFileReq } from '../../shared/phoneApi'
import { sentThumb, type ImageMime, type PreparedAttachments } from './attachments'
import { FILE_SAYS, TEXT_TOTAL, Waiting, fileName, pictureProblem, pictureSize, readText, textPart, type Kept } from './phoneFilesCore'

interface Saved extends Kept {
  name: string
  dir: string
  path: string
  size: number
  mime?: ImageMime
}

const root = (): string => join(app.getPath('userData'), 'cc-phone-files')
const remove = (dir: string): void => {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* at the next app start */
  }
}

const waiting = new Waiting<Saved>((x) => remove(x.dir))
/** files a message took with it, oldest first. The latest stay: the AI reads them by path, also later in the conversation */
let taken: Saved[] = []
/** per room only: a room has one run at a time, so the files of a run going on are always among its latest */
const TAKEN_ROOM = 20
/** numbers of files whose message is just being sent */
const going = new Set<string>()

/** '' = it is here now. The same number again with the same content: still the first one. */
export function addPhoneFile(req: PhoneFileReq): string {
  const hash = createHash('sha256').update(req.kind).update(req.data).digest('hex')
  if (going.has(req.fileId)) return FILE_SAYS.save
  const old = waiting.get(req.fileId)
  if (old) {
    if (old.roomId !== req.roomId || old.hash !== hash) return FILE_SAYS.save
    if (existsSync(old.path)) return ''
    waiting.remove(old.id)
  }
  let data = req.data
  let mime: ImageMime | undefined
  if (req.kind === 'image') {
    const size = pictureSize(data)
    const problem = pictureProblem(size)
    if (problem || !size) return problem || FILE_SAYS.image
    // really opened once: a broken picture would make every later message of the conversation fail
    if (nativeImage.createFromBuffer(data).isEmpty()) return FILE_SAYS.image
    mime = size.type === 'png' ? 'image/png' : 'image/jpeg'
  } else {
    const r = readText(data)
    if ('problem' in r) return r.problem
    data = Buffer.from(r.text, 'utf8')
  }
  const dir = join(root(), randomUUID())
  const path = join(dir, mime === 'image/png' ? 'photo.png' : mime ? 'photo.jpg' : 'file.txt')
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(path, data, { flag: 'wx' })
  } catch {
    remove(dir)
    return FILE_SAYS.save
  }
  waiting.add({ id: req.fileId, roomId: req.roomId, hash, kind: req.kind, name: fileName(req.name, mime ? '사진' : '글 파일'), dir, path, size: data.length, mime })
  return ''
}

export interface TakenFiles {
  att: PreparedAttachments | null
  /** Must be called once it is known: false = the message was not sent, the files wait again */
  done: (sent: boolean) => void
}

/** The files of one message, read now and from here on out of the way of newer uploads. Nothing is awaited in here. string = why not */
export function takePhoneFiles(roomId: string, ids: readonly string[]): TakenFiles | string {
  if (!ids.length) return { att: null, done: () => {} }
  const list = waiting.pick(roomId, ids)
  if (!list) return FILE_SAYS.gone
  const p: PreparedAttachments = { infos: [], images: [], textBlock: '', imageNote: '', files: [] }
  const parts: string[] = []
  let chars = 0
  for (const s of list) {
    let data: Buffer
    try {
      data = readFileSync(s.path)
    } catch {
      return FILE_SAYS.gone
    }
    p.files.push({ name: s.name, path: s.path, kind: s.kind })
    if (s.mime) {
      const preview = sentThumb(data, s.mime)
      p.infos.push({ name: s.name, kind: 'image', size: s.size, ...(preview ? { preview } : {}) })
      p.images.push({ name: s.name, path: s.path, mime: s.mime, data })
      continue
    }
    p.infos.push({ name: s.name, kind: 'text', size: s.size })
    const text = data.toString('utf8')
    chars += text.length
    parts.push(textPart(s.name, text))
  }
  if (chars > TEXT_TOTAL) return FILE_SAYS.total
  p.textBlock = parts.join('\n\n')
  if (p.images.length) p.imageNote = `[첨부 이미지] ${p.images.map((i) => i.name).join(', ')}`
  waiting.take(ids)
  taken.push(...list)
  for (const id of ids) going.add(id)
  return {
    att: p,
    done: (sent) => {
      for (const id of ids) going.delete(id)
      // not among them any more = the room was deleted meanwhile, and the files with it
      const still = list.filter((x) => taken.includes(x))
      if (!sent) {
        taken = taken.filter((x) => !list.includes(x))
        for (const x of still) waiting.add(x)
        return
      }
      const mine = taken.filter((x) => x.roomId === roomId)
      const old = new Set(mine.slice(0, Math.max(0, mine.length - TAKEN_ROOM)))
      for (const x of old) remove(x.dir)
      taken = taken.filter((x) => !old.has(x))
    }
  }
}

/** Room deleted. */
export function forgetPhoneFiles(roomId: string): void {
  waiting.forget(roomId)
  for (const x of taken) if (x.roomId === roomId) remove(x.dir)
  taken = taken.filter((x) => x.roomId !== roomId)
}

/** App start / quit. */
export function clearPhoneFiles(): void {
  waiting.forget()
  taken = []
  remove(root())
}

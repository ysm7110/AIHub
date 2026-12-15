// [cc] Chat attachments. The renderer never touches fs: files come from the main file dialog, from dropped
// files (path via preload webUtils.getPathForFile, re-checked here) or from pasted clipboard bytes (saved to
// a temp file here). Each accepted file is "staged" under a main-issued id bound to one room; cc:send passes
// the ids and main reads the files again right before the run (size/type re-checked).
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, normalize } from 'node:path'
import { app, nativeImage } from 'electron'
import {
  CC_ATTACH_LIMITS,
  type CcAttachResult,
  type CcAttachment,
  type CcAttachmentInfo,
  type CcAttachmentKind
} from '../../shared/ipc'

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

interface Staged {
  id: string
  roomId: string
  name: string
  kind: CcAttachmentKind
  size: number
  path: string
  mime?: ImageMime
  /** pasted image saved by us (deleted on discard / app start / quit) */
  temp: boolean
}

/** Files read for one send. */
export interface PreparedAttachments {
  infos: CcAttachmentInfo[]
  images: { name: string; path: string; mime: ImageMime; data: Buffer }[]
  /** text files: contents (small UTF-8) or path notes, ready to append to the prompt ('' = none) */
  textBlock: string
  /** image names line for the prompt ('' = none) */
  imageNote: string
  /** every attached file with its checked local path (path-only engines: Antigravity) */
  files: { name: string; path: string; kind: CcAttachmentKind }[]
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])
const EXT_OF: Record<ImageMime, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp'
}
/** text files up to this many characters are pasted into the prompt; larger ones are sent as a path */
const INLINE_FILE_CHARS = 60_000
const INLINE_TOTAL_CHARS = 150_000
const MAX_STAGED = 200
const MAX_PATH = 1024
const PREVIEW_PX = 96
/** raw data: URL preview fallback (formats nativeImage can't decode, e.g. webp) */
const RAW_PREVIEW_BYTES = 300 * 1024
/** picture kept with a sent message so the chat shows what was sent (the file itself may be a deleted paste) */
const SENT_THUMB_PX = 360

const staged = new Map<string, Staged>()

const pasteDir = (): string => join(app.getPath('userData'), 'cc-paste')

const fmtSize = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`

/** Detect image type from magic bytes (the extension alone is not trusted). */
function sniffImage(b: Buffer): ImageMime | null {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

function readHead(path: string, n: number): Buffer {
  const fd = openSync(path, 'r')
  try {
    const b = Buffer.alloc(n)
    const got = readSync(fd, b, 0, n, 0)
    return b.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

/** Binary check: any NUL byte means "not a text file". */
const looksText = (b: Buffer): boolean => !b.includes(0)

/** Small JPEG data: URL of a sent image, stored with the message ('' = cannot decode and too big to keep raw). */
function sentThumb(data: Buffer, mime: ImageMime): string {
  try {
    let img = nativeImage.createFromBuffer(data)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      if (width > SENT_THUMB_PX || height > SENT_THUMB_PX) {
        img = width >= height ? img.resize({ width: SENT_THUMB_PX }) : img.resize({ height: SENT_THUMB_PX })
      }
      // PNG keeps transparency for small images; larger ones become JPEG to stay light in the DB
      const png = img.toPNG()
      if (png.length <= 150 * 1024) return `data:image/png;base64,${png.toString('base64')}`
      return `data:image/jpeg;base64,${img.toJPEG(82).toString('base64')}`
    }
  } catch {
    /* fall through */
  }
  return data.length <= RAW_PREVIEW_BYTES ? `data:${mime};base64,${data.toString('base64')}` : ''
}

function preview(path: string, data?: Buffer, mime?: ImageMime): string {
  try {
    let img = data ? nativeImage.createFromBuffer(data) : nativeImage.createFromPath(path)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      if (width > PREVIEW_PX || height > PREVIEW_PX) {
        img = width >= height ? img.resize({ width: PREVIEW_PX }) : img.resize({ height: PREVIEW_PX })
      }
      return img.toDataURL()
    }
  } catch {
    /* fall through */
  }
  try {
    const raw = data ?? readFileSync(path)
    if (mime && raw.length <= RAW_PREVIEW_BYTES) return `data:${mime};base64,${raw.toString('base64')}`
  } catch {
    /* no preview */
  }
  return ''
}

function evict(): void {
  while (staged.size > MAX_STAGED) {
    const first = staged.values().next().value as Staged | undefined
    if (!first) return
    drop(first)
  }
}

function drop(s: Staged): void {
  staged.delete(s.id)
  if (s.temp) {
    try {
      rmSync(s.path, { force: true })
    } catch {
      /* ignore */
    }
  }
}

function stagedCount(roomId: string): number {
  let n = 0
  for (const s of staged.values()) if (s.roomId === roomId) n++
  return n
}

/** Validate one local file and stage it. Returns an error message (Korean) when refused. */
function stagePath(roomId: string, raw: unknown): CcAttachment | string {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH || !isAbsolute(raw)) return '파일 경로가 올바르지 않아요.'
  const path = normalize(raw)
  const name = basename(path).slice(0, 200)
  let size = 0
  try {
    const st = statSync(path)
    if (!st.isFile()) return `${name}: 폴더는 첨부할 수 없어요.`
    size = st.size
  } catch {
    return `${name}: 파일을 찾을 수 없어요.`
  }
  let head: Buffer
  try {
    head = readHead(path, 8192)
  } catch {
    return `${name}: 파일을 읽을 수 없어요.`
  }
  const mime = sniffImage(head)
  if (mime) {
    if (size > CC_ATTACH_LIMITS.imageBytes) return `${name}: 이미지는 ${fmtSize(CC_ATTACH_LIMITS.imageBytes)}까지 첨부할 수 있어요.`
    const s: Staged = { id: randomUUID(), roomId, name, kind: 'image', size, path, mime, temp: false }
    staged.set(s.id, s)
    return { id: s.id, name, kind: 'image', size, preview: preview(path, undefined, mime) }
  }
  if (IMAGE_EXT.has(extname(path).toLowerCase())) return `${name}: 이미지 파일이 아니거나 손상됐어요.`
  if (!looksText(head)) return `${name}: 이미지(png·jpg·gif·webp)나 텍스트·코드 파일만 첨부할 수 있어요.`
  if (size > CC_ATTACH_LIMITS.textBytes) return `${name}: 텍스트 파일은 ${fmtSize(CC_ATTACH_LIMITS.textBytes)}까지 첨부할 수 있어요.`
  const s: Staged = { id: randomUUID(), roomId, name, kind: 'text', size, path, temp: false }
  staged.set(s.id, s)
  return { id: s.id, name, kind: 'text', size }
}

/** Forget this room's staged files the renderer no longer shows (e.g. after a reload). */
function prune(roomId: string, keep: unknown): void {
  const ids = new Set(Array.isArray(keep) ? keep.filter((k): k is string => typeof k === 'string').slice(0, 100) : [])
  for (const s of [...staged.values()]) if (s.roomId === roomId && !ids.has(s.id)) drop(s)
}

function collect(
  roomId: string,
  keep: unknown,
  items: unknown[],
  one: (v: unknown) => CcAttachment | string
): CcAttachResult {
  prune(roomId, keep)
  const out: CcAttachResult = { added: [], errors: [] }
  for (const v of items) {
    if (stagedCount(roomId) >= CC_ATTACH_LIMITS.maxFiles) {
      out.errors.push(`한 번에 ${CC_ATTACH_LIMITS.maxFiles}개까지 첨부할 수 있어요.`)
      break
    }
    const r = one(v)
    if (typeof r === 'string') out.errors.push(r)
    else out.added.push(r)
  }
  evict()
  return out
}

// ---------- public API (called from ./index.ts handlers; input already sender-checked) ----------

/** keep = chip ids the renderer currently shows for this room (others are dropped first) */
export function attachPaths(roomId: string, keep: unknown, paths: unknown): CcAttachResult {
  const list = Array.isArray(paths) ? paths.slice(0, 50) : []
  return collect(roomId, keep, list, (p) => stagePath(roomId, p))
}

/** Pasted clipboard image -> temp file (Codex needs a real path for local_image). */
export function attachData(roomId: string, keep: unknown, nameRaw: unknown, data: unknown): CcAttachResult {
  const buf =
    data instanceof ArrayBuffer
      ? Buffer.from(data)
      : ArrayBuffer.isView(data)
        ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        : null
  if (!buf || !buf.length) return { added: [], errors: ['붙여넣은 내용을 읽지 못했어요.'] }
  if (buf.length > CC_ATTACH_LIMITS.pasteBytes)
    return { added: [], errors: [`이미지는 ${fmtSize(CC_ATTACH_LIMITS.imageBytes)}까지 첨부할 수 있어요.`] }
  const mime = sniffImage(buf)
  if (!mime) return { added: [], errors: ['붙여넣은 내용이 png·jpg·gif·webp 이미지가 아니에요.'] }
  const base =
    (typeof nameRaw === 'string' ? basename(nameRaw) : '')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
      .replace(/\.[A-Za-z0-9]{1,5}$/, '')
      .trim()
      .slice(0, 60) || '붙여넣은 이미지'
  return collect(roomId, keep, [0], () => {
    const id = randomUUID()
    const dir = pasteDir()
    const path = join(dir, `${id}${EXT_OF[mime]}`)
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(path, buf)
    } catch {
      return '붙여넣은 이미지를 저장하지 못했어요.'
    }
    const name = `${base}${EXT_OF[mime]}`
    staged.set(id, { id, roomId, name, kind: 'image', size: buf.length, path, mime, temp: true })
    return { id, name, kind: 'image', size: buf.length, preview: preview(path, buf, mime) }
  })
}

export function discard(ids: unknown): void {
  if (!Array.isArray(ids)) return
  for (const id of ids.slice(0, 100)) {
    const s = typeof id === 'string' ? staged.get(id) : undefined
    if (s) drop(s)
  }
}

/** Keep pasted temp files of a sent message alive until quit (a Codex run reads them by path). */
export function consume(ids: string[]): void {
  for (const id of ids) staged.delete(id)
}

const fence = (s: string): string => {
  const longest = Math.max(2, ...[...s.matchAll(/`+/g)].map((m) => m[0].length))
  return '`'.repeat(longest + 1)
}

/**
 * Re-check and read the staged files for one send. Throws (Korean message) if any id is unknown,
 * belongs to another room, or the file changed beyond the limits.
 */
export function prepare(roomId: string, ids: unknown, forReview = false): { ids: string[]; prepared: PreparedAttachments | null } {
  if (ids === undefined || ids === null) return { ids: [], prepared: null }
  if (!Array.isArray(ids) || ids.length > CC_ATTACH_LIMITS.maxFiles) throw new Error(`첨부는 ${CC_ATTACH_LIMITS.maxFiles}개까지예요.`)
  const list: Staged[] = []
  for (const id of ids) {
    const s = typeof id === 'string' ? staged.get(id) : undefined
    if (!s || s.roomId !== roomId) throw new Error('첨부 파일 정보가 만료됐어요. 첨부를 지우고 다시 넣어 주세요.')
    if (!list.includes(s)) list.push(s)
  }
  if (!list.length) return { ids: [], prepared: null }

  const p: PreparedAttachments = { infos: [], images: [], textBlock: '', imageNote: '', files: [] }
  const textParts: string[] = []
  let inlined = 0
  for (const s of list) {
    if (forReview && s.kind !== 'text') throw new Error('Claude 검토에는 UTF-8 텍스트 파일만 첨부해 주세요.')
    let data: Buffer
    try {
      if (statSync(s.path).size > (s.kind === 'image' ? CC_ATTACH_LIMITS.imageBytes : CC_ATTACH_LIMITS.textBytes)) {
        throw new Error('big')
      }
      data = readFileSync(s.path)
    } catch {
      throw new Error(`${s.name}: 파일을 읽을 수 없거나 너무 커졌어요. 첨부를 지우고 다시 넣어 주세요.`)
    }
    const info: CcAttachmentInfo = { name: s.name, kind: s.kind, size: data.length }
    p.infos.push(info)
    p.files.push({ name: s.name, path: s.path, kind: s.kind })
    if (s.kind === 'image') {
      const mime = sniffImage(data)
      if (!mime) throw new Error(`${s.name}: 이미지 파일이 아니에요.`)
      const thumb = sentThumb(data, mime)
      if (thumb) info.preview = thumb
      p.images.push({ name: s.name, path: s.path, mime, data })
      continue
    }
    if (!looksText(data)) throw new Error(`${s.name}: 텍스트 파일이 아니에요.`)
    let text: string | null = null
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^﻿/, '')
    } catch {
      text = null // not UTF-8 (e.g. CP949): send the path only
    }
    const header = `[첨부 파일] ${s.name}` + (forReview ? '' : ` (${s.path})`)
    if (text !== null && text.length <= INLINE_FILE_CHARS && inlined + text.length <= INLINE_TOTAL_CHARS) {
      inlined += text.length
      const f = fence(text)
      textParts.push(`${header}\n${f}\n${text}\n${f}`)
    } else {
      if (forReview) {
        throw new Error(text === null
          ? `${s.name} 파일을 UTF-8로 저장한 뒤 다시 첨부해 주세요.`
          : `Claude 검토는 파일당 ${INLINE_FILE_CHARS.toLocaleString()}자, 첨부 합계 ${INLINE_TOTAL_CHARS.toLocaleString()}자까지 가능해요.`)
      }
      const why = text === null ? 'UTF-8 이 아니라' : '파일이 커서'
      textParts.push(`${header}\n(${why} 내용은 붙이지 않았어요. 필요하면 위 경로의 파일을 직접 읽어 주세요.)`)
    }
  }
  p.textBlock = textParts.join('\n\n')
  if (p.images.length) p.imageNote = `[첨부 이미지] ${p.images.map((i) => i.name).join(', ')}`
  return { ids: list.map((s) => s.id), prepared: p }
}

/** Text that goes to the model: what the user typed + attachment notes / file contents. */
export function promptText(userText: string, p: PreparedAttachments | null): string {
  if (!p) return userText
  const body = userText || '첨부한 파일을 확인해 주세요.'
  return [body, p.imageNote, p.textBlock].filter(Boolean).join('\n\n')
}

/**
 * Path-only prompt (Antigravity: headless image input is undocumented and the prompt travels on the command
 * line, so file contents are never inlined). The CLI reads the files itself; their folders are opened with
 * --add-dir by the runner.
 */
export function pathPrompt(userText: string, p: PreparedAttachments | null): string {
  if (!p?.files.length) return userText
  const body = userText || '첨부한 파일을 확인해 주세요.'
  const lines = p.files.map((f) => `- ${f.kind === 'image' ? '[이미지]' : '[파일]'} ${f.name}: ${f.path}`)
  return `${body}\n\n[첨부 파일] 아래 경로의 파일을 직접 열어 확인해 주세요.\n${lines.join('\n')}`
}

/** App start / quit: remove leftover pasted images. */
export function clearPasteDir(): void {
  for (const s of [...staged.values()]) if (s.temp) staged.delete(s.id)
  try {
    rmSync(pasteDir(), { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

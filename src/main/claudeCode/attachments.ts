// [cc] Chat attachments. The renderer never touches fs: files come from the main file dialog, from dropped
// files (path via preload webUtils.getPathForFile, re-checked here) or from pasted clipboard bytes (saved to
// a temp file here). Each accepted file is "staged" under a main-issued id bound to one room; cc:send passes
// the ids and main reads the files again right before the run (size/type re-checked).
// A video is copied into the app's own folder when it is attached (./videoStore.ts) and is never read into memory: the
// AI gets the copy's path. Words: config/attachments.default.json + %APPDATA%\ai-hub\attachments.user.json.
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, normalize } from 'node:path'
import { app, nativeImage } from 'electron'
import {
  CC_ATTACH_LIMITS,
  type CcAttachResult,
  type CcAttachment,
  type CcAttachmentInfo,
  type CcAttachmentKind
} from '../../shared/ipc'
import defaults from '../../../config/attachments.default.json'
import subagentDefaults from '../../../config/subagents.default.json'
import { checkVideo, clearVideos, dropVideo, forgetRoomVideos, moveToSent, stageVideo, type VideoRefusal } from './videoStore'
import { sniffVideo } from './videoStoreCore'

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

interface Staged {
  id: string
  roomId: string
  name: string
  kind: CcAttachmentKind
  size: number
  path: string
  mime?: ImageMime
  /** pasted image saved by us, or our copy of a video (deleted on discard / app start / quit) */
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
  /** a video (not in `files`): path = our copy, not open to any AI until sendVideo() moved it */
  video?: { name: string; path: string }
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])
/** a file named like this that is no video we take gets the video reason */
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi'])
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

// ---------- words ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** a settings file of the person ({} = none / broken / too large) */
function userJson(file: string): Record<string, unknown> {
  try {
    const p = join(app.getPath('userData'), file)
    if (!existsSync(p) || statSync(p).size > 1024 * 1024) return {}
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown
    return isObj(j) ? j : {}
  } catch {
    return {}
  }
}

const fill = (s: string, v: Record<string, string>): string => s.replace(/\{(\w+)\}/g, (all, k: string) => v[k] ?? all)

function words(part: 'text' | 'ai', key: string, ok: (s: string) => boolean): string {
  const mine = userJson('attachments.user.json')[part]
  const own = isObj(mine) ? mine[key] : undefined
  if (typeof own === 'string' && own.trim() && ok(own.slice(0, 2000))) return own.slice(0, 2000)
  const std = (defaults as Record<string, unknown>)[part]
  const s = isObj(std) ? std[key] : undefined
  return typeof s === 'string' ? s : ''
}

export type AttachTextKey = keyof typeof defaults.text
/** a sentence for the person */
export const attachText = (key: AttachTextKey, v: Record<string, string> = {}): string => fill(words('text', key, () => true), v)

const REFUSED: Record<VideoRefusal, AttachTextKey> = {
  missing: 'videoMissing', notVideo: 'videoNotVideo', tooBig: 'videoTooBig', store: 'videoStore', disk: 'videoDisk',
  changed: 'videoChanged', failed: 'videoFailed'
}

/** [동영상 보는 법] for Antigravity (config/subagents.default.json, subagents.json over it; the helper server reads the same) */
function videoHowTo(): string {
  const own = userJson('subagents.json').videoHowTo
  const s = typeof own === 'string' ? own : (subagentDefaults as { videoHowTo?: unknown }).videoHowTo
  return typeof s === 'string' ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000) : ''
}

/** What the AI is told about the message's video ('' = there is none). tool = the helper Claude has to call. */
export function videoNote(p: PreparedAttachments | null, engine: 'codex' | 'antigravity' | 'claude', tool = ''): string {
  if (!p?.video) return ''
  const v = { name: p.video.name, path: p.video.path, tool }
  const own = words('ai', engine, (s) => s.includes('{path}') && (engine !== 'claude' || s.includes('{tool}')))
  return [fill(own, v), engine === 'antigravity' ? videoHowTo() : '', fill(words('ai', 'again', () => true), v)].filter(Boolean).join('\n')
}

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
export function sentThumb(data: Buffer, mime: ImageMime): string {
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
  if (s.kind === 'video') return dropVideo(s.roomId, s.path)
  if (s.temp) {
    try {
      rmSync(s.path, { force: true })
    } catch {
      /* ignore */
    }
  }
}

function stagedCount(roomId: string, kind?: CcAttachmentKind): number {
  let n = 0
  for (const s of staged.values()) if (s.roomId === roomId && (!kind || s.kind === kind)) n++
  return n
}

/** Copy a video and stage the copy. */
async function stageVideoFile(roomId: string, path: string, name: string, gone: () => boolean): Promise<CcAttachment | string> {
  if (stagedCount(roomId, 'video') >= CC_ATTACH_LIMITS.maxVideos) {
    return attachText('videoCount', { name, max: String(CC_ATTACH_LIMITS.maxVideos) })
  }
  const r = await stageVideo(roomId, path)
  if (typeof r !== 'string' && gone()) {
    dropVideo(roomId, r.path)
    return attachText('videoFailed', { name })
  }
  if (typeof r === 'string') return attachText(REFUSED[r], { name, max: fmtSize(CC_ATTACH_LIMITS.videoBytes) })
  const s: Staged = { id: randomUUID(), roomId, name, kind: 'video', size: r.size, path: r.path, temp: true }
  staged.set(s.id, s)
  return { id: s.id, name, kind: 'video', size: r.size }
}

/** Validate one local file and stage it. Returns an error message (Korean) when refused. A promise only for a video. */
function stagePath(roomId: string, raw: unknown, gone: () => boolean): CcAttachment | string | Promise<CcAttachment | string> {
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
  if (sniffVideo(head)) return stageVideoFile(roomId, path, name, gone)
  if (VIDEO_EXT.has(extname(path).toLowerCase())) return attachText('videoNotVideo', { name })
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

const tooMany = (roomId: string): string | null =>
  stagedCount(roomId) >= CC_ATTACH_LIMITS.maxFiles ? `한 번에 ${CC_ATTACH_LIMITS.maxFiles}개까지 첨부할 수 있어요.` : null

const put = (out: CcAttachResult, r: CcAttachment | string): void => {
  if (typeof r === 'string') out.errors.push(r)
  else out.added.push(r)
}

/** one attach at a time per room (a video takes a while to copy) */
const attaching = new Map<string, Promise<unknown>>()
/** deleted rooms: goes up at a deletion, so files still waiting for their turn are not copied for a room that is gone */
const deletions = new Map<string, number>()

// ---------- public API (called from ./index.ts handlers; input already sender-checked) ----------

/** How often the room was deleted so far. Whoever has to wait before attachPaths (a dialog, a look at a file) takes it
 *  BEFORE that: `keep` is from then, and after a deletion and restore it says nothing about the chips of now. */
export const deletionsOf = (roomId: string): number => deletions.get(roomId) ?? 0

/** keep = chip ids the renderer currently shows for this room (others are dropped first). born = deletionsOf() when the
 *  request came in */
export function attachPaths(roomId: string, keep: unknown, paths: unknown, born = deletionsOf(roomId)): Promise<CcAttachResult> {
  const list = Array.isArray(paths) ? paths.slice(0, 50) : []
  const gone = (): boolean => deletionsOf(roomId) !== born
  const work = async (): Promise<CcAttachResult> => {
    if (gone()) return { added: [], errors: [] }
    prune(roomId, keep)
    const out: CcAttachResult = { added: [], errors: [] }
    for (const p of list) {
      if (gone()) break
      const full = tooMany(roomId)
      if (full) {
        out.errors.push(full)
        break
      }
      put(out, await stagePath(roomId, p, gone))
    }
    // the room was deleted while a file was being copied: what was taken before is gone already, so no chip may come of it
    if (gone()) return { added: [], errors: [] }
    evict()
    return out
  }
  const next = (attaching.get(roomId) ?? Promise.resolve()).then(work, work)
  attaching.set(roomId, next)
  const clear = (): void => {
    if (attaching.get(roomId) === next) attaching.delete(roomId)
  }
  next.then(clear, clear)
  return next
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
  const save = (): CcAttachment | string => {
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
  }
  prune(roomId, keep)
  const out: CcAttachResult = { added: [], errors: [] }
  put(out, tooMany(roomId) ?? save())
  evict()
  return out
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

/** Is one of these staged files a video? (ways that take none: compare send) */
export const hasVideo = (ids: unknown): boolean =>
  Array.isArray(ids) && ids.slice(0, 100).some((id) => typeof id === 'string' && staged.get(id)?.kind === 'video')

/** The run starts now: the video moves to the room's folder the AI may open. null = the copy is gone. */
export function sendVideo(roomId: string, p: PreparedAttachments): PreparedAttachments | null {
  if (!p.video) return p
  const path = moveToSent(roomId, p.video.path)
  return path ? { ...p, video: { name: p.video.name, path } } : null
}

/** A waiting message is not sent after all: its video copy goes. */
export function dropPrepared(roomId: string, p: PreparedAttachments | null): void {
  if (p?.video) dropVideo(roomId, p.video.path)
}

/** Room deleted. */
export function forgetRoom(roomId: string): void {
  deletions.set(roomId, (deletions.get(roomId) ?? 0) + 1)
  for (const s of [...staged.values()]) if (s.roomId === roomId) drop(s)
  forgetRoomVideos(roomId)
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
    if (s.kind === 'video') {
      const size = checkVideo(s.path)
      if (size === null) throw new Error(attachText('videoGone'))
      if (p.video) throw new Error(attachText('videoCount', { name: s.name, max: String(CC_ATTACH_LIMITS.maxVideos) }))
      p.infos.push({ name: s.name, kind: 'video', size })
      p.video = { name: s.name, path: s.path }
      continue
    }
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

/** Text that goes to the model: what the user typed + attachment notes / file contents (a video: videoNote). */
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
  const video = videoNote(p, 'antigravity')
  const body = userText || '첨부한 파일을 확인해 주세요.'
  if (!p?.files.length) return video ? `${body}\n\n${video}` : userText
  const lines = p.files.map((f) => `- ${f.kind === 'image' ? '[이미지]' : '[파일]'} ${f.name}: ${f.path}`)
  return `${body}\n\n[첨부 파일] 아래 경로의 파일을 직접 열어 확인해 주세요.\n${lines.join('\n')}${video ? `\n\n${video}` : ''}`
}

/** App start / quit: remove leftover pasted images and every video copy. */
export function clearPasteDir(): void {
  for (const s of [...staged.values()]) if (s.temp) staged.delete(s.id)
  clearVideos()
  try {
    rmSync(pasteDir(), { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

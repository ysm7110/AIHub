// [cc/codex] Pictures Codex drew (image_gen tool). The CLI saves each one as
// ~/.codex/generated_images/<thread id>/<item id>.png, but `codex exec --json` sends no event for it, so after a
// turn the thread's folder is checked and new pictures are posted as one assistant message (CcMessage.images).
// The renderer never gets paths: it asks for a picture by message id + index (cc:genImage / Save / Open).
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, relative, isAbsolute } from 'node:path'
import { statSync } from 'node:fs'
import { dialog, shell } from 'electron'
import { CcChannels } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import * as attachments from '../claudeCode/attachments'
import { isInside } from '../claudeCode/folderCommands'
import * as rooms from '../claudeCode/rooms'
import { detectCwd } from '../claudeCode/unity'
import { persist } from '../claudeCode/runCore'
import { composedPictures, composedRoot, sweepCopies } from './composed'
import { copyExt, linkedPicturePaths } from './composedCore'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}
const MAX_BYTES = 40 * 1024 * 1024
const ID_RE = /^[A-Za-z0-9-]{8,80}$/

const codexHome = (): string => process.env.CODEX_HOME || join(homedir(), '.codex')
const imagesRoot = (): string => join(codexHome(), 'generated_images')

async function realIn(rootDir: string, p: string, picture: boolean): Promise<string | null> {
  try {
    const [root, real] = await Promise.all([realpath(rootDir), realpath(p)])
    const rel = relative(root.toLowerCase(), real.toLowerCase())
    const inside = !!rel && !rel.startsWith('..') && !isAbsolute(rel)
    return inside && (!picture || IMAGE_EXT.has(extname(real).toLowerCase())) ? real : null
  } catch {
    return null
  }
}

/** The real (links resolved) path of p when it is inside ~/.codex/generated_images or our own copies of composed
 *  pictures (./composed.ts), else null. Callers use the returned real path, so a link changed after the check cannot
 *  point a read/copy elsewhere. */
export async function realInRoot(p: string, picture = true): Promise<string | null> {
  return (await realIn(imagesRoot(), p, picture)) ?? realIn(composedRoot(), p, picture)
}

const sha32 = (data: Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 32)

/** Content keys (first 32 hex of sha256) of pictures this room already shows as copies in codex-images: a copy's file
 *  name is that key. */
function postedCopyKeys(roomId: string): Set<string> {
  const out = new Set<string>()
  for (const p of rooms.postedGenImagePaths(roomId)) {
    const m = /[\\/]codex-images[\\/][^\\/]+[\\/]([0-9a-f]{32})\.\w+$/.exec(p)
    if (m) out.add(m[1])
  }
  return out
}

/** Content key of a drawn picture, read once per app session per file version (path + size + time). A drawn picture
 *  skipped as a duplicate stays "not posted", so without this it would be read again on every run and room open. */
const keyCache = new Map<string, string>()
async function contentKey(path: string, size: number, t: number): Promise<string> {
  const id = `${path.toLowerCase()}|${size}|${t}`
  let k = keyCache.get(id)
  if (!k) {
    k = sha32(await readFile(path))
    if (keyCache.size > 500) keyCache.clear()
    keyCache.set(id, k)
  }
  return k
}

/** one posting at a time per room (run end + room open could otherwise post the same picture twice) */
const posting = new Map<string, Promise<void>>()
function serial(roomId: string, fn: () => Promise<void>): Promise<void> {
  const next = (posting.get(roomId) ?? Promise.resolve()).then(fn, fn)
  posting.set(roomId, next)
  void next.finally(() => {
    if (posting.get(roomId) === next) posting.delete(roomId)
  })
  return next
}

/** Pictures among `paths` that are real, not shown in this room yet and not too big (deduped by real path). */
async function newPictures(roomId: string, paths: string[]): Promise<(rooms.StoredGenImage & { t: number })[]> {
  const posted = rooms.postedGenImagePaths(roomId)
  const out: (rooms.StoredGenImage & { t: number })[] = []
  for (const p of paths) {
    const real = await realInRoot(p)
    if (!real || posted.has(real.toLowerCase()) || posted.has(p.toLowerCase())) continue
    posted.add(real.toLowerCase())
    try {
      const s = await stat(real)
      if (s.isFile() && s.size > 0 && s.size <= MAX_BYTES) out.push({ path: real, name: basename(real), size: s.size, t: s.mtimeMs })
    } catch {
      /* removed meanwhile */
    }
  }
  return out
}

/**
 * After a Codex turn: post the thread's pictures that this room has not shown yet (also ones drawn before this
 * feature existed). Never throws.
 */
export function postCodexImages(roomId: string, material = false): Promise<void> {
  return serial(roomId, () => postCodexImagesNow(roomId, material))
}

/**
 * After a Codex turn: picture files the reply links on this PC (e.g. a GIF it made from a drawn picture, saved in a
 * project folder) that were written during this run. A copy goes to <userData>/codex-images/<thread>/ (so showing,
 * saving and cleanup work like composed pictures); [폴더] shows the original. Resolves to how many were posted.
 * Never throws.
 */
export function postLinkedImages(roomId: string, text: string, sinceMs: number): Promise<number> {
  let posted = 0
  return serial(roomId, async () => {
    try {
      const room = rooms.getRoom(roomId)
      const thread = room?.sessionId
      if (!thread || !ID_RE.test(thread) || !room?.cwd) return
      const linked: { real: string; size: number }[] = []
      // newest mentions last; the end of the text holds the final answer
      for (const p of linkedPicturePaths(text.slice(-200_000))) {
        try {
          // only files inside the room's work folder (where Codex may write): a personal picture another app just
          // saved elsewhere is never copied into the chat
          const real = await realIn(room.cwd, p, true)
          if (!real) continue
          if (await realInRoot(real)) continue // a drawn picture or our own copy: postCodexImages / composed
          const ext = copyExt(extname(real))
          const s = await stat(real)
          if (!ext || !s.isFile() || !s.size || s.size > MAX_BYTES || s.mtimeMs < sinceMs - 5_000) continue
          linked.push({ real, size: s.size })
        } catch {
          /* missing, unreadable: skip this one */
        }
      }
      // Every file saved (or changed) in this run is a result the user asked for, so it always gets its card, even
      // when the same picture was shown before (e.g. "save it to the other folder too": [폴더] must open that folder).
      // Only the same place with the same content is not shown twice. The drawn original of such a copy is skipped
      // by postCodexImages, which runs after this.
      const shown = rooms.postedLinkedPairs(roomId)
      const images: rooms.StoredGenImage[] = []
      for (const { real, size } of linked) {
        try {
          const data = await readFile(real)
          const dir = join(composedRoot(), thread)
          const copy = join(dir, `${sha32(data)}${copyExt(extname(real))}`)
          const pair = `${copy}|${real}`.toLowerCase()
          if (shown.has(pair)) continue
          shown.add(pair)
          await mkdir(dir, { recursive: true })
          await writeFile(copy, data, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'EEXIST') throw e
          })
          images.push({ path: copy, name: basename(real), size, orig: real })
        } catch {
          /* missing, unreadable: skip this one */
        }
      }
      if (!images.length) return
      const text2 = images.length === 1 ? `Codex 가 만든 완성 파일이에요: ${images[0].name}` : `Codex 가 만든 완성 파일 ${images.length}개예요.`
      persist(roomId, 'assistant', text2, undefined, undefined, { images })
      posted = images.length
    } catch {
      /* never blocks the end of a run */
    }
  }).then(() => posted)
}

async function postCodexImagesNow(roomId: string, material: boolean): Promise<void> {
  try {
    const thread = rooms.getRoom(roomId)?.sessionId
    if (!thread || !ID_RE.test(thread)) return
    // the thread folder itself must really be inside generated_images (not a link to elsewhere)
    const dir = await realInRoot(join(imagesRoot(), thread), false)
    if (!dir) return
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return // no pictures in this thread
    }
    const fresh = await newPictures(
      roomId,
      names.filter((n) => IMAGE_EXT.has(extname(n).toLowerCase())).map((n) => join(dir, n))
    )
    // the same picture already shown as a finished file (Codex copied it into the work folder and linked it): once
    // is enough. Checked again on later runs too, since such a picture stays "not posted".
    const copies = postedCopyKeys(roomId)
    const found: typeof fresh = []
    for (const g of fresh) {
      try {
        if (copies.size && copies.has(await contentKey(g.path, g.size, g.t))) continue
      } catch {
        continue // gone meanwhile
      }
      found.push(g)
    }
    if (!found.length) return
    found.sort((a, b) => a.t - b.t)
    const images = found.slice(0, 20).map(({ path, name, size }) => ({ path, name, size }))
    const what = material ? 'Codex 가 작업 재료로 그린 그림' : 'Codex 가 그린 그림'
    const text = images.length === 1 ? `${what}이에요.` : `${what} ${images.length}장이에요.`
    persist(roomId, 'assistant', text, undefined, undefined, { images })
  } catch {
    /* never blocks the end of a run */
  }
}

/**
 * Pictures Codex put together itself (kept only in its session file, ./composed.ts) that this room has not shown yet.
 * Separate from postCodexImages: the first look reads the whole session file, so opening a room does not wait for it.
 * Never throws.
 */
export function postComposedImages(roomId: string): Promise<void> {
  return serial(roomId, async () => {
    try {
      const thread = rooms.getRoom(roomId)?.sessionId
      if (!thread || !ID_RE.test(thread)) return
      const images = (await newPictures(roomId, await composedPictures(thread))).map(({ path, name, size }) => ({ path, name, size }))
      if (!images.length) return
      const text = images.length === 1 ? 'Codex 가 만든 그림이에요.' : `Codex 가 만든 그림 ${images.length}장이에요. (맨 아래가 최신)`
      persist(roomId, 'assistant', text, undefined, undefined, { images })
    } catch {
      /* never blocks the end of a run */
    }
  })
}

function sweepComposed(): void {
  try {
    void sweepCopies(rooms.allGenImagePaths()).catch(() => undefined)
  } catch {
    /* database not readable: nothing is deleted */
  }
}

/** Room / meeting deleted (or app start): copies of composed pictures go with their messages. Again a little later for
 *  copies too fresh to judge now. */
export function forgetComposedSoon(): void {
  sweepComposed()
  setTimeout(sweepComposed, 3 * 60_000).unref()
}

/** picture paths inside ~/.codex/generated_images mentioned in a helper's answer (\ or / separators) */
// spaces allowed (C:\Users\John Doe\...), not line breaks; "x.png.bak" is not taken as "x.png"
// (no ':' inside, so a match never runs on into the next "C:\..." path)
const HELPER_PATH_RE = /[A-Za-z]:[\\/][^\r\n"'`<>|*?:]*?generated_images[\\/][^\r\n"'`<>|*?:]+?\.(?:png|jpe?g|webp|gif)(?!\.?\w)/gi

/** tool_result content (string or blocks) as one string */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    .join('\n')
}

/**
 * 서로 도우미 (Claude room asked Codex): Codex answers with the path of a picture it drew. Show those pictures in
 * the Claude room as a card. Only real picture files inside ~/.codex/generated_images count, and only ones written
 * since `sinceMs` (the run's start), so an old path from another conversation quoted in the answer is ignored.
 * Never throws.
 */
export function postHelperImages(roomId: string, content: unknown, sinceMs: number): void {
  void serial(roomId, async () => {
    try {
      const text = contentText(content).slice(0, 50_000)
      const paths = [...new Set((text.match(HELPER_PATH_RE) ?? []).map((p) => p.trim().replace(/\//g, '\\')))].slice(0, 20)
      if (!paths.length) return
      const images = (await newPictures(roomId, paths))
        .filter((g) => g.t >= sinceMs - 5_000) // a few seconds of clock slack
        .map(({ path, name, size }) => ({ path, name, size }))
      if (!images.length) return
      const text2 = images.length === 1 ? 'Codex 도우미가 그린 그림이에요.' : `Codex 도우미가 그린 그림 ${images.length}장이에요.`
      persist(roomId, 'assistant', text2, undefined, undefined, { images })
    } catch {
      /* never disturbs the run */
    }
  })
}

/** Where [프로젝트에 넣기] suggests saving: the Assets of the Unity project directly inside the room folder, <cwd>/Assets,
 *  or the room folder. */
function projectDir(cwd: string): string {
  const unity = detectCwd(cwd).projectPath
  const inside = unity && isInside(cwd, unity) ? [join(unity, 'Assets')] : [] // (a project ABOVE the room is not suggested)
  for (const d of [...inside, join(cwd, 'Assets'), cwd]) {
    try {
      if (statSync(d).isDirectory()) return d
    } catch {
      /* try next */
    }
  }
  return cwd
}

async function pictureOf(req: { roomId?: unknown; messageId?: unknown; index?: unknown } | undefined): Promise<string> {
  if (typeof req?.roomId !== 'string' || typeof req.messageId !== 'number' || typeof req.index !== 'number') {
    throw new Error('잘못된 값')
  }
  const g = rooms.genImageOf(req.roomId, req.messageId, req.index)
  const real = g ? await realInRoot(g.path) : null
  if (!real || !rooms.getRoom(req.roomId)) throw new Error('그림 파일을 찾지 못했어요 (지워졌을 수 있어요).')
  return real
}

export function registerGenImageIpc(): void {
  handle(CcChannels.genImage, async (req) => {
    try {
      const path = await pictureOf(req)
      if ((await stat(path)).size > MAX_BYTES) return { dataUrl: '' } // never load a huge file into memory
      const buf = await readFile(path)
      if (buf.length > MAX_BYTES) return { dataUrl: '' }
      return { dataUrl: `data:${MIME[extname(path).toLowerCase()] ?? 'image/png'};base64,${buf.toString('base64')}` }
    } catch {
      return { dataUrl: '' }
    }
  })

  handle(CcChannels.genImageSave, async (req) => {
    let src: string
    try {
      src = await pictureOf(req)
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    const ext = extname(src).toLowerCase()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const d = new Date()
    const base = `Codex-그림-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${ext}`
    const win = getMainWindow()
    const opts: Electron.SaveDialogOptions = {
      title: '그림 저장',
      defaultPath: join(homedir(), 'Pictures', base),
      filters: [{ name: '그림', extensions: [ext.slice(1)] }],
      properties: ['showOverwriteConfirmation']
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true }
    const dest = extname(r.filePath) ? r.filePath : `${r.filePath}${ext}`
    try {
      await copyFile(src, dest)
      return { ok: true, path: dest }
    } catch (e) {
      return { ok: false, error: `저장하지 못했어요: ${String((e as Error).message).slice(0, 200)}` }
    }
  })

  handle(CcChannels.genImageToProject, async (req) => {
    let src: string
    try {
      src = await pictureOf(req)
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    const cwd = rooms.getRoom(String(req?.roomId))?.cwd
    if (!cwd) return { ok: false, error: '방의 작업 폴더를 찾지 못했어요.' }
    const ext = extname(src).toLowerCase()
    const win = getMainWindow()
    const opts: Electron.SaveDialogOptions = {
      title: '프로젝트에 넣기 — 저장할 위치와 이름을 정해 주세요',
      defaultPath: join(projectDir(cwd), `codex-image-${Date.now().toString(36)}${ext}`),
      filters: [{ name: '그림', extensions: [ext.slice(1)] }],
      properties: ['showOverwriteConfirmation']
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true }
    const dest = extname(r.filePath) ? r.filePath : `${r.filePath}${ext}`
    try {
      await copyFile(src, dest)
      const rel = relative(cwd, dest)
      const inside = !!rel && !rel.startsWith('..') && !isAbsolute(rel)
      return { ok: true, path: inside ? rel : dest }
    } catch (e) {
      return { ok: false, error: `넣지 못했어요: ${String((e as Error).message).slice(0, 200)}` }
    }
  })

  handle(CcChannels.genImageAttach, async (req) => {
    const born = attachments.deletionsOf(String(req?.roomId))
    let path: string
    try {
      path = await pictureOf(req)
    } catch (e) {
      return { added: [], errors: [(e as Error).message] }
    }
    return attachments.attachPaths(String(req?.roomId), req?.keep, [path], born)
  })

  handle(CcChannels.genImageOpen, async (req) => {
    try {
      const path = await pictureOf(req)
      if (req?.folder) {
        // a linked finished file: show where it really is (our copy only if it was moved or deleted)
        const orig = rooms.genImageOf(String(req.roomId), Number(req.messageId), Number(req.index))?.orig
        let there = false
        try {
          there = !!orig && statSync(orig).isFile()
        } catch {
          /* gone */
        }
        shell.showItemInFolder(there && orig ? orig : path)
      }
      else if (await shell.openPath(path)) return { ok: false }
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })
}

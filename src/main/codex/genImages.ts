// [cc/codex] Pictures Codex drew (image_gen tool). The CLI saves each one as
// ~/.codex/generated_images/<thread id>/<item id>.png, but `codex exec --json` sends no event for it, so after a
// turn the thread's folder is checked and new pictures are posted as one assistant message (CcMessage.images).
// The renderer never gets paths: it asks for a picture by message id + index (cc:genImage / Save / Open).
import { copyFile, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, relative, isAbsolute } from 'node:path'
import { dialog, shell } from 'electron'
import { CcChannels } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import * as rooms from '../claudeCode/rooms'
import { persist } from '../claudeCode/runCore'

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

/** true when p is a picture file inside ~/.codex/generated_images (symlinks resolved). */
async function insideRoot(p: string): Promise<boolean> {
  try {
    const [root, real] = await Promise.all([realpath(imagesRoot()), realpath(p)])
    const rel = relative(root.toLowerCase(), real.toLowerCase())
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && IMAGE_EXT.has(extname(real).toLowerCase())
  } catch {
    return false
  }
}

/**
 * After a Codex turn: post the thread's pictures that this room has not shown yet (also ones drawn before this
 * feature existed). Never throws.
 */
export async function postCodexImages(roomId: string): Promise<void> {
  try {
    const thread = rooms.getRoom(roomId)?.sessionId
    if (!thread || !ID_RE.test(thread)) return
    const dir = join(imagesRoot(), thread)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return // no pictures in this thread
    }
    const posted = rooms.postedGenImagePaths(roomId)
    const found: (rooms.StoredGenImage & { t: number })[] = []
    for (const name of names) {
      if (!IMAGE_EXT.has(extname(name).toLowerCase())) continue
      const path = join(dir, name)
      if (posted.has(path.toLowerCase())) continue
      try {
        const s = await stat(path)
        if (s.isFile() && s.size > 0 && s.size <= MAX_BYTES) found.push({ path, name, size: s.size, t: s.mtimeMs })
      } catch {
        /* removed meanwhile */
      }
    }
    if (!found.length) return
    found.sort((a, b) => a.t - b.t)
    const images = found.slice(0, 20).map(({ path, name, size }) => ({ path, name, size }))
    const text = images.length === 1 ? 'Codex 가 그린 그림이에요.' : `Codex 가 그린 그림 ${images.length}장이에요.`
    persist(roomId, 'assistant', text, undefined, undefined, { images })
  } catch {
    /* never blocks the end of a run */
  }
}

async function pictureOf(req: { roomId?: unknown; messageId?: unknown; index?: unknown } | undefined): Promise<string> {
  if (typeof req?.roomId !== 'string' || typeof req.messageId !== 'number' || typeof req.index !== 'number') {
    throw new Error('잘못된 값')
  }
  const g = rooms.genImageOf(req.roomId, req.messageId, req.index)
  if (!g || !(await insideRoot(g.path))) throw new Error('그림 파일을 찾지 못했어요 (지워졌을 수 있어요).')
  return g.path
}

export function registerGenImageIpc(): void {
  handle(CcChannels.genImage, async (req) => {
    try {
      const path = await pictureOf(req)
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

  handle(CcChannels.genImageOpen, async (req) => {
    try {
      const path = await pictureOf(req)
      if (req?.folder) shell.showItemInFolder(path)
      else if (await shell.openPath(path)) return { ok: false }
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })
}

// [cc/gallery] 결과물 모아보기 [한 폴더에 저장]: the renderer sends only the room id and { messageId, index, kind }
// of each chosen picture; main asks for a folder and copies them there (never overwriting a file).
//  - gen  = a picture the AI drew: path from the stored message, checked again to be a real picture inside
//           ~/.codex/generated_images (../codex/genImages.ts realInRoot), then copied
//  - sent = a picture I sent: only its small preview kept with the message exists (the original is not stored), so
//           the preview data URL is decoded and written as a small copy
// The list itself is built in the renderer from the room's messages (pictures, run logs' changed files).
import { constants } from 'node:fs'
import { copyFile, readdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { dialog } from 'electron'
import type { CcGallerySaveResult } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { realInRoot } from '../codex/genImages'
import * as rooms from './rooms'
import { checkItems, decodeDataUrl, safeStem, uniqueName } from './galleryCore'

const isExists = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'EEXIST'

/** Write with a free name (a file that appears meanwhile is never overwritten: exclusive create + retry). */
async function put(dir: string, stem: string, ext: string, taken: Set<string>, write: (dest: string) => Promise<void>): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    const dest = join(dir, uniqueName(stem, ext, taken))
    try {
      await write(dest)
      return
    } catch (e) {
      if (!isExists(e)) throw e
    }
  }
  throw new Error('같은 이름의 파일이 계속 생겨서 저장하지 못했어요.')
}

export function registerGalleryIpc(): void {
  handle('cc:gallerySave', async (req): Promise<CcGallerySaveResult> => {
    const room = rooms.getRoom(rooms.checkId(req?.roomId))
    if (!room) throw new Error('방을 찾을 수 없어요.')
    const items = checkItems(req?.items)
    const win = getMainWindow()
    const opts: Electron.OpenDialogOptions = {
      title: `그림 ${items.length}개를 저장할 폴더 고르기`,
      properties: ['openDirectory', 'createDirectory']
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true, saved: 0, small: 0, errors: [] }
    const dir = r.filePaths[0]
    const taken = new Set<string>()
    try {
      for (const n of await readdir(dir)) taken.add(n.toLowerCase())
    } catch (e) {
      return { ok: false, saved: 0, small: 0, errors: [`폴더를 열지 못했어요: ${String((e as Error).message).slice(0, 150)}`] }
    }
    let saved = 0
    let small = 0
    const errors: string[] = []
    for (const it of items) {
      try {
        if (it.kind === 'gen') {
          const g = rooms.genImageOf(room.id, it.messageId, it.index)
          const real = g ? await realInRoot(g.path) : null
          if (!g || !real) throw new Error(`${g?.name ?? '그림'}: 파일을 찾지 못했어요 (지워졌을 수 있어요).`)
          await put(dir, safeStem(g.name, 'AI-그림'), extname(real).toLowerCase(), taken, (dest) =>
            copyFile(real, dest, constants.COPYFILE_EXCL)
          )
        } else {
          const m = rooms.getMessage(room.id, it.messageId)
          const a = m?.role === 'user' ? m.attachments?.[it.index] : undefined
          const d = a?.preview ? decodeDataUrl(a.preview) : null
          if (!a || !d) throw new Error(`${a?.name ?? '보낸 그림'}: 저장된 미리보기가 없어요.`)
          await put(dir, `${safeStem(a.name, '보낸-그림')}-미리보기`, d.ext, taken, (dest) => writeFile(dest, d.bytes, { flag: 'wx' }))
          small++
        }
        saved++
      } catch (e) {
        if (errors.length < 20) errors.push(String((e as Error).message).slice(0, 200))
      }
    }
    return { ok: saved > 0, folder: dir, saved, small, errors }
  })
}

// [cc] A clicked link in an answer that points at a file on this PC (cc:openLocalFile). The path comes from text an
// AI wrote, so no program is ever run: a real picture opens in the photo viewer, a web page (.html) inside the folder
// of the room it was clicked in opens in the browser (its scripts run there, hence only that folder), a document or source file is shown in
// Notepad (fixed program, text only), anything else is only shown in Explorer (the person decides there). Network
// paths are refused. Checks: ./localFileCore.ts
import { spawn } from 'node:child_process'
import { open, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { shell } from 'electron'
import { CcChannels } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { isInside } from './folderCommands'
import { cleanLocalPath, isOpenablePicture, isReadableText, isWebPage } from './localFileCore'
import { isRoomFolder } from './rooms'

const HEAD_BYTES = 4096

/** fixed exe + one argument, no shell; false = Notepad could not be started */
function notepad(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe')
    const child = spawn(exe, [path], { detached: true, stdio: 'ignore' })
    child.once('error', () => resolve(false))
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

/** `real` (links resolved) lies in `cwd`, and `cwd` really is the work folder of a room (not just the caller's word) */
async function inRoomFolder(cwd: unknown, real: string): Promise<boolean> {
  if (typeof cwd !== 'string' || !cwd || !isRoomFolder(cwd)) return false
  try {
    return isInside(await realpath(cwd), real)
  } catch {
    return false
  }
}

export function registerLocalFileIpc(): void {
  handle(CcChannels.openLocalFile, async (req) => {
    const path = cleanLocalPath(req?.path)
    if (!path) return { ok: false, error: '열 수 있는 내 PC 파일 경로가 아니에요.' }
    let real: string | null
    try {
      // links resolved; a drive letter that is really a network share becomes \\server\... and is refused
      real = cleanLocalPath(await realpath(path))
    } catch {
      return { ok: false, error: '파일을 찾지 못했어요. 지워졌거나 옮겨졌을 수 있어요. (대화에 붙여넣은 그림은 임시 파일이라 앱을 끄면 지워져요)' }
    }
    if (!real) return { ok: false, error: '네트워크 위치의 파일은 열지 않아요.' }
    let kind: 'picture' | 'text' | 'other' = 'other'
    try {
      const fh = await open(real, 'r')
      try {
        const s = await fh.stat()
        if (s.isFile()) {
          const buf = Buffer.alloc(HEAD_BYTES)
          const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
          const head = buf.subarray(0, bytesRead)
          const ext = extname(real)
          if (isOpenablePicture(ext, head)) kind = 'picture'
          else if (isReadableText(ext, s.size, head)) kind = 'text'
        }
      } finally {
        await fh.close()
      }
    } catch {
      /* a folder, or not readable: only shown in Explorer */
    }
    if (kind === 'picture' && !(await shell.openPath(real))) return { ok: true, how: 'open' }
    if (kind === 'text' && isWebPage(extname(real)) && (await inRoomFolder(req?.cwd, real)) && !(await shell.openPath(real)))
      return { ok: true, how: 'web' }
    if (kind === 'text' && (await notepad(real))) return { ok: true, how: 'text' }
    shell.showItemInFolder(real)
    return { ok: true, how: 'folder' }
  })
}

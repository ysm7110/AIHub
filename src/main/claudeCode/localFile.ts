// [cc] A clicked link in an answer that points at a file on this PC (cc:openLocalFile). The path comes from text an
// AI wrote, so nothing is ever run: a real picture opens in the photo viewer, anything else is only shown in
// Explorer (the person decides there). Network paths are refused. Checks: ./localFileCore.ts
import { open, realpath } from 'node:fs/promises'
import { extname } from 'node:path'
import { shell } from 'electron'
import { CcChannels } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { cleanLocalPath, isOpenablePicture } from './localFileCore'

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
    let picture = false
    try {
      const fh = await open(real, 'r')
      try {
        if ((await fh.stat()).isFile()) {
          const head = Buffer.alloc(16)
          const { bytesRead } = await fh.read(head, 0, 16, 0)
          picture = isOpenablePicture(extname(real), head.subarray(0, bytesRead))
        }
      } finally {
        await fh.close()
      }
    } catch {
      /* a folder, or not readable: only shown in Explorer */
    }
    if (picture && !(await shell.openPath(real))) return { ok: true, how: 'open' }
    shell.showItemInFolder(real)
    return { ok: true, how: 'folder' }
  })
}

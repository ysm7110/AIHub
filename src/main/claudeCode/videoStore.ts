// [cc] Copies of attached videos. Two places in the app's data folder, one folder per room in each:
//  - cc-video-staged: attached, not sent yet (also a waiting message's). No AI is ever pointed at it.
//  - cc-video: sent. This room folder (never the original's) is what the room's AI may open.
// Copying never blocks the app and never holds the file in memory. Everything is removed at app start and quit.
// Rules: ./videoStoreCore.ts.
import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readSync, renameSync, rmSync, unlinkSync, utimesSync } from 'node:fs'
import { lstat, open, readdir, rm, rmdir, statfs, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app } from 'electron'
import { CC_ATTACH_LIMITS } from '../../shared/ipc'
import { HEAD_BYTES, SENT_DIR, STAGED_DIR, VIDEO_FILE_RE, oldVideos, roomVideoDir, sniffVideo, storeProblem } from './videoStoreCore'

const CHUNK = 1024 * 1024

/** why a video was not taken (words: config/attachments.default.json) */
export type VideoRefusal = 'missing' | 'notVideo' | 'tooBig' | 'store' | 'disk' | 'changed' | 'failed'

const data = (): string => app.getPath('userData')

/** copies going on; `size` is what they will take */
const jobs = new Set<{ roomId: string; size: number; cancelled: boolean }>()

/** bytes in both folders (links are not followed) */
async function storedBytes(): Promise<number> {
  let n = 0
  for (const kind of [STAGED_DIR, SENT_DIR]) {
    const base = join(data(), kind)
    for (const room of await readdir(base, { withFileTypes: true }).catch(() => [])) {
      if (!room.isDirectory()) continue
      for (const f of await readdir(join(base, room.name)).catch(() => [])) {
        n += await lstat(join(base, room.name, f)).then((s) => s.size, () => 0)
      }
    }
  }
  return n
}

async function writeAll(out: FileHandle, b: Buffer): Promise<void> {
  for (let at = 0; at < b.length; ) at += (await out.write(b, at, b.length - at)).bytesWritten
}

/**
 * Copy one video into the room's staged folder. The original is opened here once: that it is a plain file, its size and its
 * first bytes are read from the very handle that is copied. Nothing is left behind when it does not work out.
 */
export async function stageVideo(roomId: string, path: string): Promise<{ path: string; size: number } | VideoRefusal> {
  const job = { roomId, size: 0, cancelled: false }
  let src: FileHandle | undefined
  let out: FileHandle | undefined
  let dest = ''
  let made = false
  let done = false
  jobs.add(job)
  try {
    try {
      src = await open(path, 'r')
    } catch {
      return 'missing'
    }
    const st = await src.stat()
    if (!st.isFile()) return 'notVideo'
    if (st.size > CC_ATTACH_LIMITS.videoBytes) return 'tooBig'
    const head = Buffer.alloc(HEAD_BYTES)
    const ext = sniffVideo(head.subarray(0, (await src.read(head, 0, HEAD_BYTES, 0)).bytesRead))
    if (!ext) return 'notVideo'
    const used = await storedBytes()
    const free = await statfs(data()).then((s) => s.bavail * s.bsize, () => Infinity)
    // no waiting between this and job.size: two copies at once count each other
    const others = [...jobs].reduce((n, j) => n + j.size, 0)
    const full = storeProblem(st.size, used + others, free - others)
    if (full) return full
    job.size = st.size
    if (job.cancelled) return 'failed'
    const dir = roomVideoDir(data(), STAGED_DIR, roomId, true)
    if (!dir) return 'failed'
    dest = join(dir, `${randomUUID()}.${ext}`)
    out = await open(dest, 'wx')
    made = true
    const buf = Buffer.allocUnsafe(CHUNK)
    let size = 0
    for (;;) {
      const { bytesRead } = await src.read(buf, 0, CHUNK, size)
      if (job.cancelled) return 'failed'
      if (!bytesRead) break
      size += bytesRead
      if (size > st.size) return 'changed' // still being recorded: no more than was checked for is written
      await writeAll(out, buf.subarray(0, bytesRead))
    }
    if (size !== st.size) return 'changed'
    await out.close()
    out = undefined
    if (job.cancelled) return 'failed'
    done = true
    return { path: dest, size }
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOSPC' ? 'disk' : 'failed'
  } finally {
    await src?.close().catch(() => undefined)
    await out?.close().catch(() => undefined)
    if (made && !done) {
      await rm(dest, { force: true }).catch(() => undefined)
      if (job.cancelled) await rmdir(dirname(dest)).catch(() => undefined)
    }
    jobs.delete(job)
  }
}

/** Right before a send: still our plain file, of a size and kind we take? Its size, or null. */
export function checkVideo(path: string): number | null {
  try {
    const st = lstatSync(path)
    if (!st.isFile() || !st.size || st.size > CC_ATTACH_LIMITS.videoBytes) return null
    const fd = openSync(path, 'r')
    try {
      const head = Buffer.alloc(HEAD_BYTES)
      return sniffVideo(head.subarray(0, readSync(fd, head, 0, HEAD_BYTES, 0))) ? st.size : null
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

const videosIn = (dir: string): string[] => readdirSync(dir).filter((f) => VIDEO_FILE_RE.test(f) && lstatSync(join(dir, f)).isFile())

/**
 * The run starts: the staged copy moves to where the room's AI may open it. Its new path, or null (gone / a folder is a
 * link). Called while no run of this room is going on yet, so older videos beyond the newest few can go.
 */
export function moveToSent(roomId: string, path: string): string | null {
  try {
    const from = roomVideoDir(data(), STAGED_DIR, roomId)
    const name = basename(path)
    if (!from || join(from, name) !== path || !VIDEO_FILE_RE.test(name) || checkVideo(path) === null) return null
    const to = roomVideoDir(data(), SENT_DIR, roomId, true)
    if (!to) return null
    const dest = join(to, name)
    const now = new Date()
    utimesSync(path, now, now) // "newest" = sent last, not copied last
    renameSync(path, dest)
    try {
      for (const v of oldVideos(videosIn(to).map((f) => ({ f, at: f === name ? Infinity : lstatSync(join(to, f)).mtimeMs })))) {
        rmSync(join(to, v.f), { force: true })
      }
    } catch {
      /* still open somewhere: goes at the next send or quit */
    }
    return dest
  } catch {
    return null
  }
}

/** The folder of the videos this room has sent (checked, links resolved), or null when there are none. */
export function sentVideoDir(roomId: string): string | null {
  try {
    const dir = roomVideoDir(data(), SENT_DIR, roomId)
    return dir && videosIn(dir).length ? dir : null
  } catch {
    return null
  }
}

/** A staged copy that will not be sent. Nothing outside the staged folder is ever removed. */
export function dropVideo(roomId: string, path: string): void {
  const dir = roomVideoDir(data(), STAGED_DIR, roomId)
  if (!dir || dirname(path) !== dir) return
  try {
    rmSync(path, { force: true })
  } catch {
    /* goes at quit */
  }
}

/** a link is removed itself, never what it points to */
function unlinkIfLink(p: string): void {
  try {
    if (lstatSync(p).isSymbolicLink()) unlinkSync(p)
  } catch {
    /* not there */
  }
}

/** Room deleted: a copy going on stops; both room folders go (retried while a program that is just ending has them open). */
export function forgetRoomVideos(roomId: string): void {
  for (const j of jobs) if (j.roomId === roomId) j.cancelled = true
  for (const kind of [STAGED_DIR, SENT_DIR] as const) {
    unlinkIfLink(join(data(), kind))
    const dir = roomVideoDir(data(), kind, roomId)
    if (dir) void rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/** App start / quit: all of them. */
export function clearVideos(): void {
  for (const j of jobs) j.cancelled = true
  for (const kind of [STAGED_DIR, SENT_DIR]) {
    const dir = join(data(), kind)
    unlinkIfLink(dir)
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* a file still open: the next start removes it */
    }
  }
}

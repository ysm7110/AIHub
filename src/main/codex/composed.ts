// [cc/codex] Finds composed pictures (./composedCore.ts) in a thread's session file and keeps a copy of each in
// <userData>/codex-images/<thread>/<sha>.png so the chat can show, open and save them. The session file is only read,
// and only the part added since the last look. Copies no message points at any more (room deleted) are removed.
import { mkdir, open, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { codexSessionFile } from './context'
import { copyKey, isCopyDir, isCopyName, SessionScanner, type ComposedPicture, type OpenCalls } from './composedCore'

export const composedRoot = (): string => join(app.getPath('userData'), 'codex-images')

const CHUNK = 1024 * 1024
/** a huge old conversation is read from here to its end only */
const MAX_FIRST = 256 * 1024 * 1024
const MAX_KEEP = 20

interface Pos {
  offset: number
  calls: OpenCalls
}
const seen = new Map<string, Pos>()

/** Paths of the thread's composed pictures not read before in this app session (oldest first, newest 20). */
export async function composedPictures(thread: string): Promise<string[]> {
  const file = await codexSessionFile(thread)
  if (!file) return []
  const prev = seen.get(thread)
  const calls: OpenCalls = new Set(prev?.calls)
  const found = new Map<string, ComposedPicture>()
  const scan = new SessionScanner(calls)
  let start = prev?.offset ?? 0
  const fh = await open(file, 'r')
  try {
    const { size } = await fh.stat()
    if (size === start) return []
    if (size < start) start = 0 // rewritten
    if (size - start > MAX_FIRST) start = size - MAX_FIRST
    for (let pos = start; pos < size; ) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos))
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
      if (!bytesRead) break
      pos += bytesRead
      for (const p of scan.push(buf.subarray(0, bytesRead))) {
        found.delete(p.sha) // shown again: its newest place counts
        found.set(p.sha, p)
        if (found.size > MAX_KEEP) found.delete(found.keys().next().value as string)
      }
    }
  } finally {
    await fh.close()
  }
  const paths: string[] = []
  if (found.size) {
    const dir = join(composedRoot(), thread)
    await mkdir(dir, { recursive: true })
    for (const p of found.values()) {
      const path = join(dir, `${p.sha.slice(0, 32)}${p.ext}`)
      try {
        await writeFile(path, p.data, { flag: 'wx' })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      paths.push(path)
    }
  }
  // remembered only after every copy is on disk: a failed write is tried again next time
  seen.set(thread, { offset: start + scan.done, calls })
  return paths
}

/** A copy this young may still be waiting for its message to be written. */
const FRESH_MS = 2 * 60_000

/** Removes copies that no message shows (`used` = paths in messages of every room). Only our own file names. */
export async function sweepCopies(used: Iterable<string>): Promise<void> {
  const keep = new Set([...used].map(copyKey).filter(Boolean))
  const root = composedRoot()
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const d of dirs) {
    if (!d.isDirectory() || !isCopyDir(d.name)) continue
    const dir = join(root, d.name)
    for (const f of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!f.isFile() || !isCopyName(f.name) || keep.has(`${d.name}/${f.name}`.toLowerCase())) continue
      const path = join(dir, f.name)
      try {
        if (Date.now() - (await stat(path)).mtimeMs > FRESH_MS) await unlink(path)
      } catch {
        /* in use or gone: next time */
      }
    }
    await rmdir(dir).catch(() => undefined) // only when empty
  }
}

// [cc/ext] A mark of every file of the Blender add-on. Used twice: electron.vite.config.ts fixes the marks of the source into
// the app when it is built, and ./blenderSetup.ts compares folders on this PC with them. Node only.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const markOfBytes = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** every file of a folder (but Python's caches) with a mark of its content; null = there is no such folder or it cannot be read */
export function marks(dir: string): Map<string, string> | null {
  const out = new Map<string, string>()
  const walk = (at: string, rel: string): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const name = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name !== '__pycache__') walk(join(at, e.name), name)
      } else if (e.isFile()) out.set(name, markOfBytes(readFileSync(join(at, e.name))))
      else out.set(name, 'not a plain file')
      if (out.size > 100) throw new Error('too many files')
    }
  }
  try {
    walk(dir, '')
    return out
  } catch {
    return null
  }
}

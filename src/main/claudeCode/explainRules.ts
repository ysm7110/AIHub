// [cc] Approval card notes: config/permission-explain.default.json merged by id with
// %APPDATA%\ai-hub\permission-explain.user.json (same idea as permission-presets). Matching and the − / + view:
// ./explain.ts (no Electron). Everything here is best effort: a broken file or a file that cannot be read only
// means the card has no note.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { app } from 'electron'
import type { CcPermissionDiff, CcPermissionNote } from '../../shared/ipc'
import defaults from '../../../config/permission-explain.default.json'
import { editDiff, explainCall, mergeExplain, type ExplainEntry } from './explain'

/** a Write over an existing file is compared with the current content only up to this size */
const DIFF_READ_MAX = 256 * 1024

type Raw = Record<string, unknown>
const userPath = (): string => join(app.getPath('userData'), 'permission-explain.user.json')

let cache: { stamp: string; entries: ExplainEntry[] } | null = null

function entries(): ExplainEntry[] {
  const p = userPath()
  let stamp = 'none'
  try {
    if (existsSync(p)) {
      const st = statSync(p)
      stamp = `${st.mtimeMs}:${st.size}`
    }
  } catch {
    /* unreadable: defaults only */
  }
  if (cache?.stamp === stamp) return cache.entries
  let user: Raw[] = []
  if (stamp !== 'none') {
    try {
      const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { explain?: unknown }
      if (Array.isArray(j.explain)) user = j.explain.filter((x) => x && typeof x === 'object') as Raw[]
    } catch {
      /* broken JSON: defaults only (the user fixes the file) */
    }
  }
  cache = { stamp, entries: mergeExplain((defaults as { explain: Raw[] }).explain, user) }
  return cache.entries
}

/** Plain-Korean notes for a tool call ([] = nothing to say). Never throws. */
export function explainFor(tool: string, input: Record<string, unknown>, cwd: string): CcPermissionNote[] {
  try {
    return explainCall(entries(), tool, input, cwd)
  } catch {
    return []
  }
}

/** The file as it is now: text (small UTF-8 file), null (no such file), undefined (too large / binary / unreadable). */
async function currentText(abs: string): Promise<string | null | undefined> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(abs, 'r')
    const st = await fh.stat()
    if (!st.isFile() || st.size > DIFF_READ_MAX) return undefined
    const buf = Buffer.alloc(st.size)
    await fh.read(buf, 0, st.size, 0)
    return buf.includes(0) ? undefined : buf.toString('utf8')
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

/** The card's − / + view of a file edit (undefined = not a file edit / nothing to show). Never throws. */
export async function diffFor(tool: string, input: Record<string, unknown>, cwd: string): Promise<CcPermissionDiff | undefined> {
  try {
    let current: string | null | undefined
    if (tool === 'Write' && typeof input.file_path === 'string' && input.file_path) {
      current = await currentText(isAbsolute(input.file_path) ? input.file_path : resolve(cwd, input.file_path))
    }
    return editDiff(tool, input, current)
  } catch {
    return undefined
  }
}

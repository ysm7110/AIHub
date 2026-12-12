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
import { cleanReasons, editDiff, explainCall, mergeExplain, reasonKo, type ExplainEntry, type ReasonEntry } from './explain'

/** a Write over an existing file is compared with the current content only up to this size */
const DIFF_READ_MAX = 256 * 1024

type Raw = Record<string, unknown>
const userPath = (): string => join(app.getPath('userData'), 'permission-explain.user.json')

let cache: { stamp: string; entries: ExplainEntry[]; reasons: ReasonEntry[]; fallback: string } | null = null

function loaded(): NonNullable<typeof cache> {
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
  if (cache?.stamp === stamp) return cache
  let user: Raw[] = []
  let userReasons: unknown = []
  let userFallback = ''
  if (stamp !== 'none') {
    try {
      const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { explain?: unknown; reasons?: unknown; reasonFallback?: unknown }
      if (Array.isArray(j.explain)) user = j.explain.filter((x) => x && typeof x === 'object') as Raw[]
      userReasons = j.reasons
      if (typeof j.reasonFallback === 'string') userFallback = j.reasonFallback.trim().slice(0, 200)
    } catch {
      /* broken JSON: defaults only (the user fixes the file) */
    }
  }
  const d = defaults as { explain: Raw[]; reasons?: unknown; reasonFallback?: string }
  cache = {
    stamp,
    entries: mergeExplain(d.explain, user),
    // the user's lines are tried first
    reasons: [...cleanReasons(userReasons), ...cleanReasons(d.reasons)],
    fallback: userFallback || d.reasonFallback || ''
  }
  return cache
}

const entries = (): ExplainEntry[] => loaded().entries

/** Line for the system prompt that asks the model to write the notes people see (tool descriptions) in Korean
 *  (config toolNoteHint; '' = off). Never throws. */
export function toolNoteHint(): string {
  try {
    const p = userPath()
    if (existsSync(p)) {
      const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { toolNoteHint?: unknown }
      if (typeof j.toolNoteHint === 'string') return j.toolNoteHint.trim().slice(0, 500)
    }
  } catch {
    /* broken file: the default line */
  }
  const d = (defaults as { toolNoteHint?: unknown }).toolNoteHint
  return typeof d === 'string' ? d.trim().slice(0, 500) : ''
}

/** The CLI's reason for asking (English) as a Korean line for the card. Never throws. */
export function reasonFor(reason: string): string {
  try {
    const c = loaded()
    return reasonKo(c.reasons, c.fallback, reason)
  } catch {
    return reason
  }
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

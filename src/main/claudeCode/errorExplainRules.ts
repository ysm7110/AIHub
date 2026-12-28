// [cc] Error notes: config/error-explain.default.json merged by id with %APPDATA%\ai-hub\error-explain.user.json
// (read the same way as ./explainRules.ts reads permission-explain). Best effort: a broken or unreadable user file
// only means the defaults are used.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { CcErrorExplain } from '../../shared/ipc'
import defaults from '../../../config/error-explain.default.json'
import { mergeErrorExplain } from './errorExplain'

/** a user file larger than this is not read */
const USER_FILE_MAX = 512 * 1024
const userPath = (): string => join(app.getPath('userData'), 'error-explain.user.json')

let cache: { stamp: string; entries: CcErrorExplain[]; repeat: unknown } | null = null

/** The merged entries, in the order they are tried. Never throws. */
export function errorExplainEntries(): CcErrorExplain[] {
  try {
    const p = userPath()
    let stamp = 'none'
    try {
      if (existsSync(p)) {
        const st = statSync(p)
        if (st.isFile() && st.size <= USER_FILE_MAX) stamp = `${st.mtimeMs}:${st.size}`
      }
    } catch {
      /* unreadable: defaults only */
    }
    if (cache?.stamp === stamp) return cache.entries
    let user: unknown[] = []
    let repeat: unknown
    if (stamp !== 'none') {
      try {
        const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { errors?: unknown; repeatFail?: { count?: unknown } }
        if (Array.isArray(j.errors)) user = j.errors
        repeat = j.repeatFail?.count
      } catch {
        /* broken JSON: defaults only (the user fixes the file) */
      }
    }
    cache = { stamp, entries: mergeErrorExplain((defaults as { errors: unknown[] }).errors, user), repeat }
    return cache.entries
  } catch {
    return []
  }
}

/** repeatFail.count: the same failure this many times is told (checked by ./repeatFailCore.ts). Never throws. */
export function repeatFailCount(): unknown {
  errorExplainEntries()
  return cache?.repeat ?? defaults.repeatFail.count
}

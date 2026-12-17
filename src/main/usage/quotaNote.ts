// [usage] AI Hub 잔여량 안내: the note of ./quotaNoteCore.ts from the limits already read (./limits.ts; nothing is
// fetched here) and config/quota-note.default.json + %APPDATA%\ai-hub\quota-note.user.json.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/quota-note.default.json'
import { getLimits } from './limits'
import { mergeQuotaNoteConfig, quotaNote, wantsQuotaNote, type QuotaNoteTarget } from './quotaNoteCore'

const USER_FILE_MAX = 64 * 1024

/** read for every message, so a hand edit applies without a restart; missing or broken = the defaults */
function userConfig(): unknown {
  try {
    const p = join(app.getPath('userData'), 'quota-note.user.json')
    if (statSync(p).size > USER_FILE_MAX) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))
  } catch {
    return null
  }
}

/** The note for this message, '' = none. Never throws: a message must not fail because of it. */
export function quotaNoteFor(t: QuotaNoteTarget): string {
  try {
    if (!wantsQuotaNote(t)) return ''
    return quotaNote(getLimits(), t.engine === 'codex' ? 'codex' : 'claude', mergeQuotaNoteConfig(defaults, userConfig()), Date.now())
  } catch {
    return ''
  }
}

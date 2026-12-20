// [cc] Tells the model that this chat screen can draw (src/renderer/ClaudeCode/rich): without it models answer in
// plain text only. Appended to every Claude run; switch off with settings.json  chat.richHint = false.
// The text lives in config/rich.default.json "hint"; %APPDATA%\ai-hub\rich.user.json {"hint": …} replaces it
// (read at every run start, so an edit applies from the next run; same idea as tokenSaver.ts).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/rich.default.json'
import { settings } from '../storage/settings'

const MAX_HINT = 4000
/** rich.user.json larger than this is not read (a hint is a few KB) */
const MAX_USER_FILE = 64 * 1024

/** "…" or ["…", "…"] (pieces joined as written) -> the hint; '' when not usable. */
function hintOf(v: unknown): string {
  const s = typeof v === 'string' ? v : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join('') : ''
  return s.trim().slice(0, MAX_HINT)
}

export const RICH_HINT = hintOf(defaults.hint)

/** rich.user.json "hint", or '' (no file, broken JSON, no usable hint: the default applies). */
function userHint(): string {
  try {
    const p = join(app.getPath('userData'), 'rich.user.json')
    if (!existsSync(p)) return ''
    const st = statSync(p)
    if (!st.isFile() || st.size > MAX_USER_FILE) return ''
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown
    return j && typeof j === 'object' && !Array.isArray(j) ? hintOf((j as Record<string, unknown>).hint) : ''
  } catch {
    return ''
  }
}

/** The hint, or '' when the user turned it off (an older settings.json without the key counts as on). */
export function richHint(): string {
  try {
    return settings().get('chat')?.richHint === false ? '' : userHint() || RICH_HINT
  } catch {
    return RICH_HINT
  }
}

// [cc] "쉬운 원인 한 줄" under a run's error message. No Electron imports, no AI: the entries of
// config/error-explain.default.json (+ error-explain.user.json, loaded by ./errorExplainRules.ts) are cleaned and
// merged here; the renderer looks for the first entry one of whose patterns is in the error text
// (src/renderer/ClaudeCode/ErrorRetry.tsx). Nothing here decides anything about a run.
import type { CcErrorExplain } from '../../shared/ipc'

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/
const MAX_ENTRIES = 100
const MAX_PATTERNS = 40
/** as CC_ERROR_EXPLAIN_MATCH_MAX / CC_ERROR_EXPLAIN_TEXT_MAX of shared/ipc/cc.ts (kept here so this file runs alone) */
const MATCH_MAX = 120
const TEXT_MAX = 160

type Raw = Record<string, unknown>

/** One entry of the file -> a checked entry, or null when it cannot be used. */
export function cleanErrorEntry(o: unknown): CcErrorExplain | null {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  const r = o as Raw
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (!ID_RE.test(id)) return null
  const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) : ''
  if (!text) return null
  const match: string[] = []
  for (const p of Array.isArray(r.match) ? r.match : []) {
    // a pattern of only wildcards / blanks would fit every error
    if (typeof p !== 'string' || !p.replace(/[*\s]/g, '') || p.length > MATCH_MAX) continue
    match.push(p.toLowerCase())
    if (match.length >= MAX_PATTERNS) break
  }
  return match.length ? { id, match, text } : null
}

/** Defaults with the user's entries: same id replaces, hidden removes, new ids go first (as ./explain.ts). */
export function mergeErrorExplain(defaults: unknown[], user: unknown[]): CcErrorExplain[] {
  const hidden = new Set<string>()
  const mine: CcErrorExplain[] = []
  for (const o of user) {
    const r = (o && typeof o === 'object' ? o : {}) as Raw
    if (r.hidden === true) {
      if (typeof r.id === 'string') hidden.add(r.id.trim())
      continue
    }
    const e = cleanErrorEntry(o)
    if (e && !mine.some((m) => m.id === e.id)) mine.push(e)
  }
  const replaced = new Map(mine.map((e) => [e.id, e]))
  const used = new Set<string>()
  const out: CcErrorExplain[] = []
  for (const o of defaults) {
    const e = cleanErrorEntry(o)
    if (!e || hidden.has(e.id)) continue
    const r = replaced.get(e.id)
    if (r) used.add(e.id)
    out.push(r ?? e)
  }
  return [...mine.filter((e) => !used.has(e.id) && !hidden.has(e.id)), ...out].slice(0, MAX_ENTRIES)
}

// [cc] Pure helpers for a run that ended with an error (no React, no imports but types): the limit test shared with
// the handoff strip, the "쉬운 원인 한 줄" lookup and what [다시 시도] would send. Drawn by ./ErrorRetry.tsx.
import type { CcErrorExplain, CcMessage } from '../../shared/ipc'

/** the error says a plan limit was reached (also used by ./Handoff.tsx): sending again cannot help */
export const LIMIT_ERR_RE =
  /(usage|rate|session|weekly)[ _-]?limit|limit (reached|exceeded)|hit your limit|한도|quota|too many requests|\b429\b/i

/**
 * Text of the first entry one of whose patterns is in the error text (null = none: nothing is added).
 * Patterns are lower-case pieces (cleaned in main); * = anything in between. Plain searching, never a regular
 * expression made from the file.
 */
export function matchError(entries: CcErrorExplain[], errorText: string): string | null {
  const t = errorText.toLowerCase()
  for (const e of entries) {
    for (const p of e.match) {
      let at = 0
      let ok = false
      for (const piece of p.split('*')) {
        if (!piece) continue
        const i = t.indexOf(piece, at)
        ok = i >= 0
        if (!ok) break
        at = i + piece.length
      }
      if (ok) return e.text
    }
  }
  return null
}

export interface RetryTarget {
  /** the error message the button sits under */
  errorId: number
  /** the request that is sent again, as it was typed */
  text: string
  /** that request had files attached (they are not kept, so they cannot be sent again) */
  hadAttachments: boolean
  /** the failed run changed files in the work folder */
  changed: boolean
}

/**
 * What [다시 시도] would do, or null when there is nothing to offer: the newest error message, only while it is
 * still the end of the conversation (no newer request, no newer run), not a limit error, and only when the request
 * that led to it is known (an error of 정리하기 or of a run without a typed request has none).
 */
export function retryTarget(messages: CcMessage[]): RetryTarget | null {
  let e = -1
  let logsAfter = 0
  let changed = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'error') {
      e = i
      break
    }
    // the user already went on with something else
    if (m.role === 'user' && !m.midRun) return null
    if (m.role === 'log') {
      // one log may follow the error: the failed run's own. A second one is a newer run.
      if (++logsAfter > 1) return null
      const c = m.log?.changes
      changed = !!c && c.state === 'ok' && c.total > (c.reverted?.length ?? 0)
    }
  }
  if (e < 0 || LIMIT_ERR_RE.test(messages[e].text)) return null
  for (let i = e - 1; i >= 0; i--) {
    const m = messages[i]
    // an older run ended before any request: this error does not belong to a typed request
    if (m.role === 'log') return null
    if (m.role === 'user' && !m.midRun) {
      const text = m.text.trim()
      // Retrying a one-shot review as plain text would drop the selected answer and read-only constraints.
      if (text.startsWith('[Claude 검토] ')) return null
      return text ? { errorId: messages[e].id, text, hadAttachments: !!m.attachments?.length, changed } : null
    }
  }
  return null
}

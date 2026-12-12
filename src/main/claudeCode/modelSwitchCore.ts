// [cc] Pure rules for the SDK notice system / model_refusal_fallback (no imports: tested by
// scripts/model-switch.test.mjs). SDK type SDKModelRefusalFallbackMessage: { direction: 'retry' | 'revert' |
// 'sticky', scope?: 'session' | 'local', original_model, fallback_model, ... }.
// The chat gets one system line when the main conversation was moved to another model. Nothing else changes:
// the room's model setting, lastModel and the speaker label stay as they are.

export const MODEL_SWITCH_TEXT_MAX = 300

export interface ModelSwitch {
  from: string
  to: string
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 120) : '')

/**
 * The switch this notice reports, or null when nothing is to be shown:
 *  - scope 'local' (a sub-agent / side question only): null. Absent scope = 'session' (older CLIs, as the SDK says)
 *  - direction 'revert' (back to the original model; no longer sent): null
 *  - no fallback model name, or the same as the original: null
 */
export function modelSwitchOf(m: unknown): ModelSwitch | null {
  if (!m || typeof m !== 'object') return null
  const r = m as Record<string, unknown>
  if (r.type !== 'system' || r.subtype !== 'model_refusal_fallback') return null
  if (r.scope !== undefined && r.scope !== null && r.scope !== 'session') return null
  if (r.direction === 'revert') return null
  const to = str(r.fallback_model)
  const from = str(r.original_model)
  if (!to || to === from) return null
  return { from, to }
}

/** Once per run and model: true the first time `to` is seen (and remembers it in `seen`). */
export function firstSwitchTo(seen: Set<string>, to: string): boolean {
  if (seen.has(to)) return false
  seen.add(to)
  return true
}

/** The line: {to} / {from} of the template filled with display names. '' = nothing to write. */
export function modelSwitchText(template: unknown, sw: ModelSwitch, nameOf: (id: string) => string): string {
  if (typeof template !== 'string' || !template.trim()) return ''
  const name = (id: string): string => {
    try {
      return (id && nameOf(id)) || id || '?'
    } catch {
      return id || '?'
    }
  }
  return template
    .replace(/\{(to|from)\}/g, (_, k: string) => name(k === 'to' ? sw.to : sw.from))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MODEL_SWITCH_TEXT_MAX)
}

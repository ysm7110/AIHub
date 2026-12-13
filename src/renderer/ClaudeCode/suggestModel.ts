// [cc] 모델 제안 (pure, no React / window: tested with node). A short question about to go to a room with a big model
// (catalog family in cfg.bigFamilies, or a high reasoning effort) gets one "작은 모델로 새 방" suggestion. Nothing is
// ever changed automatically. Which models are big / small comes from the engine's catalog (family, efforts) and the
// lists in config/token-saver.default.json (modelHint), not from code.
// No suggestion for a room whose conversation already holds more than cfg.maxContextTokens: changing the model in
// the middle of a conversation loses the prompt cache, which costs more than it saves.
import { CC_EFFORTS_OF, type CcEffort, type CcModelCatalog, type CcModelHintConfig, type CcModelInfo, type CcRoom } from '../../shared/ipc'
import { ccCompareVersion, ccFindModel, ccModelValue, ccParseModelId, ccParseModelName } from '../../shared/ccModels'

export type SuggestRoom = Pick<CcRoom, 'engine' | 'model' | 'modelSlug' | 'effort' | 'sessionId'> &
  Partial<Pick<CcRoom, 'lastModel' | 'context' | 'teamId'>>

export interface ModelSuggestion {
  /** catalog value of the new room's model (as the model picker passes it) */
  value: string
  /** "Sonnet 4.6" */
  name: string
  effort: CcEffort
  /** name of the room's current model ("Opus 5.5") */
  from: string
  /** only the effort goes down (no smaller model in the catalog / the model itself is not big) */
  effortOnly: boolean
}

/** Short and light: few characters / lines, no code block, no slash command, none of the heavy keywords. */
export function isShortQuestion(text: string, cfg: Pick<CcModelHintConfig, 'maxChars' | 'maxLines' | 'heavyKeywords'>): boolean {
  const t = text.trim()
  if (!t || t.startsWith('/') || t.includes('```')) return false
  if (t.length > cfg.maxChars || t.split('\n').length > cfg.maxLines) return false
  const low = t.toLowerCase()
  return !cfg.heavyKeywords.some((k) => k && low.includes(k.toLowerCase()))
}

function familyOf(m: Pick<CcModelInfo, 'family' | 'id' | 'value' | 'name'> | undefined, id = ''): string {
  return (
    m?.family ||
    ccParseModelId(id || m?.id || m?.value || '')?.family ||
    ccParseModelName(m?.name ?? '')?.family ||
    ''
  ).toLowerCase()
}

function compile(p: string): RegExp | null {
  try {
    return p ? new RegExp(p, 'i') : null
  } catch {
    return null
  }
}

/**
 * The suggestion for this send, or null. attachments = number of attached files (any attachment: no suggestion).
 */
export function suggestModel(
  text: string,
  attachments: number,
  room: SuggestRoom,
  catalog: Pick<CcModelCatalog, 'models'> | null | undefined,
  cfg: CcModelHintConfig
): ModelSuggestion | null {
  if (!cfg.enabled || attachments > 0 || room.teamId) return null
  if (!catalog?.models.length) return null // Antigravity (no catalog) / not loaded yet
  // conversation size: unknown while a conversation exists = treat as grown (no suggestion)
  const used = room.context?.usedTokens
  if (used === undefined ? !!room.sessionId : used > cfg.maxContextTokens) return null
  if (!isShortQuestion(text, cfg)) return null

  const value = ccModelValue(room)
  const entry = ccFindModel(catalog, value)
  const id = room.lastModel || entry?.id || (entry ? '' : value)
  const family = familyOf(entry, id)
  // Only offer levels that the room runner accepts, even when a helper knows more.
  const lighterLevel = (e: string): boolean => CC_EFFORTS_OF[room.engine].includes(e as CcEffort) && !cfg.bigEfforts.includes(e.toLowerCase())
  const bigEffort = (e: string | undefined): boolean => !!e && cfg.bigEfforts.includes(e.toLowerCase())
  const effortNow = room.effort === 'default' ? entry?.defaultEffort : room.effort
  const bigFamily = !!family && cfg.bigFamilies.includes(family)
  if (!bigFamily && !bigEffort(effortNow)) return null
  const from = entry?.name || ccParseModelId(id)?.name || id || value

  if (bigFamily) {
    const re = compile(cfg.smallNamePattern)
    const rank = (m: CcModelInfo): number => {
      const i = cfg.smallFamilies.indexOf(familyOf(m))
      return i >= 0 ? i : re && (re.test(m.id) || re.test(m.value) || re.test(m.name)) ? cfg.smallFamilies.length : -1
    }
    const small = catalog.models
      .filter((m) => m.value !== 'default' && m.value !== value && !cfg.bigFamilies.includes(familyOf(m)) && rank(m) >= 0)
      .sort((a, b) => rank(a) - rank(b) || ccCompareVersion(b.version, a.version))
    const t = small[0]
    if (t) {
      // its default effort, unless that one is big too: then the highest effort below the big ones
      const effort: string = !bigEffort(t.defaultEffort) ? 'default' : ([...t.efforts].reverse().find(lighterLevel) ?? 'default')
      return { value: t.value, name: t.name || familyOf(t), effort: effortOf(room, effort), from, effortOnly: false }
    }
    if (!bigEffort(effortNow)) return null
  }
  // only the effort is big: same model, a lighter effort
  const lighter = !entry
    ? 'default'
    : !bigEffort(entry.defaultEffort)
      ? 'default'
      : [...entry.efforts].reverse().find(lighterLevel)
  if (!lighter) return null
  return { value, name: from, effort: effortOf(room, lighter), from, effortOnly: true }
}

/** an effort the engine accepts ('default' otherwise) */
function effortOf(room: Pick<CcRoom, 'engine'>, e: string): CcEffort {
  return CC_EFFORTS_OF[room.engine].includes(e as CcEffort) ? (e as CcEffort) : 'default'
}

// [cc] Model helpers shared by main and renderer (pure functions, no lists of models: those come from the CLIs
// through the catalog, see src/main/claudeCode/models.ts).
import {
  CC_MODEL_ALIASES,
  type CcEngine,
  type CcModel,
  type CcModelCatalog,
  type CcModelInfo,
  type CcRoom
} from './ipc/cc'

type ModelRef = Pick<CcRoom, 'engine' | 'model' | 'modelSlug'>

/** The catalog value a room asks for: 'default' = the CLI's own default model. */
export function ccModelValue(r: ModelRef): string {
  if (r.engine === 'claude') return r.model === 'custom' ? r.modelSlug || 'default' : r.model
  return r.modelSlug || 'default'
}

/** Catalog value -> how it is stored (CcRoom.model / modelSlug). Claude keeps its four old aliases in `model`. */
export function ccModelFields(engine: CcEngine, value: string): { model: CcModel; modelSlug: string } {
  const v = value.trim()
  if (!v || v === 'default') return { model: 'default', modelSlug: '' }
  if (engine !== 'claude') return { model: 'default', modelSlug: v }
  return CC_MODEL_ALIASES.includes(v as CcModel) ? { model: v as CcModel, modelSlug: '' } : { model: 'custom', modelSlug: v }
}

/** "claude-opus-5-5[1m]" -> "claude-opus-5-5" (the CLI adds context-window tags to the id it reports) */
export const ccBareId = (id: string): string => id.replace(/\[[^\]]*\]$/, '')

const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s)

export interface CcParsedModel {
  family: string
  version: string
  /** "Opus 4.6", "GPT-5.6-Terra" */
  name: string
}

/** Family / version / readable name from a model id (null = unknown shape: show the id as it is). */
export function ccParseModelId(raw: string): CcParsedModel | null {
  const id = ccBareId(raw.trim().toLowerCase())
  // claude-opus-5-5, claude-fable-5, claude-haiku-4-5-20251001
  let m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,8})?(?:-[a-z][a-z0-9-]*)?$/.exec(id)
  if (m) {
    const version = m[3] ? `${m[2]}.${m[3]}` : m[2]
    return { family: m[1], version, name: `${cap(m[1])} ${version}` }
  }
  // claude-3-5-sonnet-20241022 (old order)
  m = /^claude-(\d{1,2})(?:-(\d{1,2}))?-([a-z]+)(?:-\d{6,8})?(?:-[a-z][a-z0-9-]*)?$/.exec(id)
  if (m) {
    const version = m[2] ? `${m[1]}.${m[2]}` : m[1]
    return { family: m[3], version, name: `${cap(m[3])} ${version}` }
  }
  // gpt-6-luna, gpt-5.6-terra, gpt-5-codex
  m = /^gpt-(\d+(?:\.\d+)?)(?:-([a-z0-9][a-z0-9.-]*))?$/.exec(id)
  if (m) {
    const tail = m[2] ? '-' + m[2].split('-').map(cap).join('-') : ''
    return { family: 'gpt', version: m[1], name: `GPT-${m[1]}${tail}` }
  }
  return null
}

/** "Opus 5.5" / "Sonnet 4.6" style display names -> family + version */
export function ccParseModelName(name: string): { family: string; version: string } | null {
  const m = /^([A-Za-z]+)[ -](\d+(?:\.\d+)?)\b/.exec(name.trim())
  return m ? { family: m[1].toLowerCase(), version: m[2] } : null
}

/** >0 when a is the newer version ("5.5" vs "5" vs "4.8") */
export function ccCompareVersion(a = '', b = ''): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

/** The catalog row of a value ('' / 'default' = the default row). */
export function ccFindModel(cat: Pick<CcModelCatalog, 'models'> | null | undefined, value: string): CcModelInfo | undefined {
  if (!cat) return undefined
  const v = value.trim()
  if (!v || v === 'default') return cat.models.find((m) => m.value === 'default') ?? cat.models.find((m) => m.isDefault)
  return cat.models.find((m) => m.value === v)
}

/** Readable name of a full model id: a catalog row with that id (explicit rows first), else parsed, else the id. */
export function ccNameOfId(cat: Pick<CcModelCatalog, 'models'> | null | undefined, rawId: string): string {
  const id = ccBareId(rawId)
  const tag = rawId.length > id.length ? ` ${rawId.slice(id.length)}` : ''
  const rows = cat?.models.filter((m) => m.id === id && m.value !== 'default') ?? []
  const row = rows.find((m) => m.value === id) ?? rows[0]
  return (row?.name || ccParseModelId(id)?.name || id) + tag
}

/** Is this row the newest of its family in the list? (rows without a version: unknown = undefined) */
export function ccIsLatest(cat: Pick<CcModelCatalog, 'models'>, m: CcModelInfo): boolean | undefined {
  if (!m.family || !m.version) return undefined
  return !cat.models.some((o) => o.family === m.family && o.version && ccCompareVersion(o.version, m.version) > 0)
}

/** Efforts to offer for a model: the catalog row's own list, or `fallback` (the engine's list) when unknown. */
export function ccEffortsOf(entry: CcModelInfo | undefined, fallback: readonly string[]): string[] {
  return entry ? ['default', ...entry.efforts.filter((e) => e !== 'default')] : [...fallback]
}

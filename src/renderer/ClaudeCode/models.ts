// [cc] Model catalogs in the renderer (cc:modelCatalog): one copy per engine for every picker, chip and name tag,
// plus the wording that turns a room's model setting into an exact, versioned name ("Opus 5.5", "기본 · Opus 5.5").
import { useEffect, useSyncExternalStore } from 'react'
import { CC_MODEL_ALIASES, type CcEngine, type CcModel, type CcModelCatalog, type CcModelInfo, type CcRoom } from '../../shared/ipc'
import { ccFindModel, ccModelValue, ccNameOfId } from '../../shared/ccModels'

type Catalogs = Partial<Record<CcEngine, CcModelCatalog>>

let state: Catalogs = {}
const listeners = new Set<() => void>()
const askedAt: Partial<Record<CcEngine, number>> = {}
/** ask main again after this long (main answers from memory and re-reads the CLI itself when its list is old) */
const REASK_MS = 60 * 60_000
const HELPER_REFRESH_MS = 5 * 60_000

/** From cc:modelCatalog answers and the 'models' event (store.ts). */
export function setCatalog(c: CcModelCatalog): void {
  // A delayed initial reply must not replace a newer CLI result.
  const current = state[c.engine]
  if (current?.source === 'live' && c.refreshing && (current.fetchedAt ?? 0) > (c.fetchedAt ?? 0)) return
  state = { ...state, [c.engine]: c }
  listeners.forEach((l) => l())
}

export const catalogOf = (engine: CcEngine): CcModelCatalog | undefined => state[engine]

/** Load an engine's list once (answers at once: saved / built-in list first, the live one follows as an event). */
export function ensureCatalog(engine: CcEngine): void {
  // Antigravity has no catalog (its own `agy models` button stays in the room dialog; agy is never run for this)
  if (engine === 'antigravity') return
  const at = askedAt[engine]
  if (at && Date.now() - at < REASK_MS) return
  askedAt[engine] = Date.now()
  window.hub
    .invoke('cc:modelCatalog', { engine })
    .then(setCatalog)
    .catch(() => {
      delete askedAt[engine] // try again at the next use
    })
}

/** [모델 목록 새로고침]: read from the CLI now (up to 30 s). */
export async function refreshCatalog(engine: CcEngine): Promise<CcModelCatalog> {
  const c = await window.hub.invoke('cc:modelCatalog', { engine, refresh: true })
  askedAt[engine] = Date.now()
  setCatalog(c)
  return c
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Re-render when any catalog changes; loads the given engines' lists. Names below read the same data. */
export function useModelCatalogs(engines: readonly CcEngine[]): Catalogs {
  const s = useSyncExternalStore(subscribe, () => state)
  const key = engines.join(',')
  useEffect(() => {
    for (const e of key.split(',')) if (e) ensureCatalog(e as CcEngine)
  }, [key])
  return s
}

/** The tools dialog can stay in the same session across CLI updates and account changes.
 * Recheck stale lists on opening it, never poll while the user is elsewhere. */
export function useHelperCatalogs(): Catalogs {
  const catalogs = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    for (const engine of ['claude', 'codex'] as const) {
      const current = catalogOf(engine)
      if (!current) {
        ensureCatalog(engine)
        continue
      }
      const lastRead = current.error ? askedAt[engine] : current.fetchedAt
      if (current.refreshing || Date.now() - (lastRead ?? 0) < HELPER_REFRESH_MS) continue
      askedAt[engine] = Date.now()
      setCatalog({ ...current, refreshing: true })
      void refreshCatalog(engine).catch(() => {
        delete askedAt[engine]
        if (catalogOf(engine)?.refreshing) setCatalog({ ...current, error: '모델 목록을 확인하지 못했어요.' })
      })
    }
  }, [])
  return catalogs
}

// ---------- names ----------

type ModelRef = Pick<CcRoom, 'engine' | 'model' | 'modelSlug'> & { lastModel?: string }

export interface ModelDisplay {
  /** exact name with the version: "Opus 5.5", "GPT-6-Luna"; '' = not known (a default room that never ran) */
  name: string
  /** full model id ('' = unknown) */
  id: string
  /** the room uses the CLI's default model */
  isDefault: boolean
  /** catalog row of the setting */
  entry?: CcModelInfo
}

const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s)

/**
 * What a model setting means right now. Aliases and 기본: the id the CLI reported at the last run (lastModel) wins,
 * then the catalog's current mapping.
 */
export function modelDisplay(r: ModelRef): ModelDisplay {
  const cat = state[r.engine]
  const v = ccModelValue(r)
  const entry = ccFindModel(cat, v)
  if (v === 'default') {
    const id = r.lastModel || entry?.id || ''
    return { name: id ? ccNameOfId(cat, id) : (entry?.name ?? ''), id, isDefault: true, entry }
  }
  if (CC_MODEL_ALIASES.includes(v as CcModel) || (entry && entry.value !== entry.id)) {
    const id = r.lastModel || entry?.id || ''
    return { name: id ? ccNameOfId(cat, id) : entry?.name || cap(v), id, isDefault: false, entry }
  }
  return { name: entry?.name || ccNameOfId(cat, v), id: v, isDefault: false, entry }
}

/** Chip text: "Opus 5.5", "기본 · Opus 5.5", "기본 모델" (default, nothing known yet). */
export function modelChip(r: ModelRef): string {
  const d = modelDisplay(r)
  return d.isDefault ? (d.name ? `기본 · ${d.name}` : '기본 모델') : d.name
}

/** Name tag next to the speaker: just the versioned name ('' when a default room's model is not known yet). */
export const modelTag = (r: ModelRef): string => modelDisplay(r).name

/** Tooltip line: "기본 · Opus 5.5 (claude-opus-5-5)" */
export function modelTip(r: ModelRef): string {
  const d = modelDisplay(r)
  const chip = modelChip(r)
  return d.id && d.id !== d.name ? `${chip} (${d.id})` : chip
}

/** Readable name of a model id from a run log: "claude-opus-5-5" -> "Opus 5.5". */
export const modelIdName = (engine: CcEngine, id: string): string => ccNameOfId(state[engine], id)

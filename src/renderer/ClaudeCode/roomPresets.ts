import {
  CC_EFFORTS_OF, CC_MODELS, CC_MODEL_ID_RE, CC_MODEL_VALUE_RE, helpersOfEngine,
  type CcDelegate, type CcEngine, type CcHelper
} from '../../shared/ipc/cc'
import type { CcRoomTemplate as Template, CcRoomTemplateInput as Input } from '../../shared/ipc/ccExtras'
import presets from '../../../config/room-presets.json'

/** 도우미 of a saved value: only names this engine may call, no repeats (anything else is dropped, never widened). */
export function cleanRoomHelpers(engine: CcEngine, raw: unknown): CcHelper[] {
  if (!Array.isArray(raw)) return []
  const allowed = helpersOfEngine(engine)
  return allowed.filter((h) => raw.includes(h))
}

/** 맡기는 정도: 'edit' only in an 'edit' room with a Claude / Codex helper (Antigravity always reads only). */
export function cleanRoomDelegate(permission: string | undefined, helpers: readonly CcHelper[], raw: unknown): CcDelegate {
  return raw === 'edit' && permission === 'edit' && helpers.some((h) => h !== 'antigravity') ? 'edit' : 'advice'
}

// A preference belongs to this profile and engine. Never carry paths, rules or Unity access forward. 도우미 / 맡기는
// 정도 / 잔여량 안내 are carried (the plan: "이 AI의 새 방 기본값" holds them), cleaned for this engine.
export function newRoomDefault(engine: CcEngine, raw: unknown): Template | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Partial<Input>
  const claude = engine === 'claude'
  if (t.engine !== engine || !t.model || !CC_MODELS.includes(t.model) || (!claude && t.model !== 'default') ||
      !t.effort || !CC_EFFORTS_OF[engine].includes(t.effort) || typeof t.modelSlug !== 'string' ||
      !(t.permission === 'read' || t.permission === 'edit' || (claude && t.permission === 'ask'))) return null
  const slug = claude && t.model !== 'custom' ? '' : t.modelSlug.trim()
  if (t.model === 'custom' && !slug) return null
  if (slug && !(engine === 'antigravity' ? CC_MODEL_ID_RE : CC_MODEL_VALUE_RE).test(slug)) return null
  const helpers = cleanRoomHelpers(engine, t.helpers)
  return {
    id: '@default', name: '내 기본값', engine, cwd: '', model: t.model, modelSlug: slug,
    effort: t.effort, permission: t.permission, planFirst: claude && t.permission !== 'read' && t.planFirst === true,
    concise: claude && t.concise === true, trimOutput: claude && t.trimOutput === true,
    unityHint: false, reviewMode: t.reviewMode === 'off' && engine !== 'antigravity' ? 'off' : 'auto',
    helpers, delegate: cleanRoomDelegate(t.permission, helpers, t.delegate), quotaNote: claude && t.quotaNote === true
  }
}

export function roomPresets(current: Input): Template[] {
  return presets.map(p => {
    const ask = current.engine === 'claude' && p.claudeAsk
    const effort = CC_EFFORTS_OF[current.engine].find(v => v === p.effort) ?? 'default'
    return {
      ...current, id: '@' + p.id, name: p.name, cwd: '', effort,
      permission: ask ? 'ask' : p.permission === 'edit' ? 'edit' : 'read',
      planFirst: !!ask, unityHint: false, reviewMode: 'off',
      // 공통 프리셋 · 협업 끔
      helpers: [], delegate: 'advice', quotaNote: false
    }
  })
}

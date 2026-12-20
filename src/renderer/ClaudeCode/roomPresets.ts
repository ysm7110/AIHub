import {
  CC_EFFORTS_OF, CC_MODELS, CC_MODEL_ID_RE, CC_MODEL_VALUE_RE,
  type CcEngine
} from '../../shared/ipc/cc'
import type { CcRoomTemplate as Template, CcRoomTemplateInput as Input } from '../../shared/ipc/ccExtras'
import presets from '../../../config/room-presets.json'

// A preference belongs to this profile and engine. Never carry paths, collaboration or Unity access forward.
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
  return {
    id: '@default', name: '내 기본값', engine, cwd: '', model: t.model, modelSlug: slug,
    effort: t.effort, permission: t.permission, planFirst: claude && t.permission !== 'read' && t.planFirst === true,
    concise: claude && t.concise === true, trimOutput: claude && t.trimOutput === true,
    unityHint: false, reviewMode: t.reviewMode === 'off' && engine !== 'antigravity' ? 'off' : 'auto'
  }
}

export function roomPresets(current: Input): Template[] {
  return presets.map(p => {
    const ask = current.engine === 'claude' && p.claudeAsk
    const effort = CC_EFFORTS_OF[current.engine].find(v => v === p.effort) ?? 'default'
    return {
      ...current, id: '@' + p.id, name: p.name, cwd: '', effort,
      permission: ask ? 'ask' : p.permission === 'edit' ? 'edit' : 'read',
      planFirst: !!ask, unityHint: false, reviewMode: 'off'
    }
  })
}

// [cc] 답변 아래 빠른 버튼: config/quick-actions.default.json merged by id with
// %APPDATA%\ai-hub\quick-actions.user.json (same pattern as ./rulePresets.ts; "hidden": true removes one).
// A button only sends its prompt as a normal message (cc:send), so nothing here is run by itself.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import {
  CC_ENGINES,
  CC_QUICK_ACTIONS_MAX,
  CC_QUICK_LABEL_MAX,
  CC_QUICK_PROMPT_MAX,
  type CcEngine,
  type CcQuickAction
} from '../../shared/ipc'
import defaults from '../../../config/quick-actions.default.json'

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/

const userPath = (): string => join(app.getPath('userData'), 'quick-actions.user.json')

type Raw = Record<string, unknown>

function readUser(): Raw[] {
  const p = userPath()
  if (!existsSync(p)) return []
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { actions?: unknown }
    return Array.isArray(j.actions) ? (j.actions.filter((x) => x && typeof x === 'object') as Raw[]) : []
  } catch {
    return [] // broken JSON: defaults only (the user fixes the file)
  }
}

/** null = not usable (bad id, empty or too long label / prompt: never cut silently into another meaning) */
function clean(o: Raw): CcQuickAction | null {
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!ID_RE.test(id)) return null
  const label = typeof o.label === 'string' ? o.label.trim() : ''
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : ''
  if (!label || [...label].length > CC_QUICK_LABEL_MAX) return null
  if (!prompt || prompt.length > CC_QUICK_PROMPT_MAX) return null
  const a: CcQuickAction = { id, label, prompt }
  if (Array.isArray(o.engines)) {
    const engines = CC_ENGINES.filter((e) => (o.engines as unknown[]).includes(e))
    if (engines.length) a.engines = engines
  }
  if (typeof o.icon === 'string' && o.icon.trim()) a.icon = [...o.icon.trim()].slice(0, 2).join('')
  if (o.lastOnly === true) a.lastOnly = true
  return a
}

/** engine absent = every action */
export function listQuickActions(engine?: CcEngine): CcQuickAction[] {
  const byId = new Map<string, CcQuickAction>()
  for (const o of (defaults as { actions: Raw[] }).actions) {
    const a = clean(o)
    if (a) byId.set(a.id, a)
  }
  for (const o of readUser()) {
    const id = typeof o.id === 'string' ? o.id.trim() : ''
    if (o.hidden === true) byId.delete(id)
    else {
      // a user entry may change only some fields of a default button
      const a = clean({ ...(byId.get(id) ?? {}), ...o })
      if (a) byId.set(a.id, a)
    }
  }
  return [...byId.values()].filter((a) => !engine || !a.engines || a.engines.includes(engine)).slice(0, CC_QUICK_ACTIONS_MAX)
}

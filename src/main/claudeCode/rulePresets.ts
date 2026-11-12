// [cc] One-click 승인 규칙 suggestions: config/permission-presets.default.json merged by id with
// %APPDATA%\ai-hub\permission-presets.user.json (same idea as commands.default.json + commands.user.json).
// Nothing here is applied by itself: the user adds a preset to a room in the rules editor.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { CcRulePreset } from '../../shared/ipc'
import defaults from '../../../config/permission-presets.default.json'
import { cleanRules } from './rules'

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/
const MAX_PRESETS = 50

const userPath = (): string => join(app.getPath('userData'), 'permission-presets.user.json')

type Raw = Record<string, unknown>

function readUser(): Raw[] {
  const p = userPath()
  if (!existsSync(p)) return []
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { presets?: unknown }
    return Array.isArray(j.presets) ? (j.presets.filter((x) => x && typeof x === 'object') as Raw[]) : []
  } catch {
    return [] // broken JSON: defaults only (the user fixes the file)
  }
}

function clean(o: Raw): CcRulePreset | null {
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!ID_RE.test(id)) return null
  const label = typeof o.label === 'string' ? o.label.trim().slice(0, 80) : ''
  const rules = cleanRules(o.rules, false).map(({ tool, match, action }) => (match ? { tool, match, action } : { tool, action }))
  if (!label || !rules.length) return null
  return { id, label, description: typeof o.description === 'string' ? o.description.trim().slice(0, 200) : '', rules }
}

export function listRulePresets(): CcRulePreset[] {
  const byId = new Map<string, CcRulePreset>()
  for (const o of (defaults as { presets: Raw[] }).presets) {
    const p = clean(o)
    if (p) byId.set(p.id, p)
  }
  for (const o of readUser()) {
    const id = typeof o.id === 'string' ? o.id.trim() : ''
    if (o.hidden === true) byId.delete(id)
    else {
      const p = clean(o)
      if (p) byId.set(p.id, p)
    }
  }
  return [...byId.values()].slice(0, MAX_PRESETS)
}

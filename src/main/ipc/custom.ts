// [custom] custom:* IPC handlers (settings, services, prompts, custom editor). Owner: customization-dev
import { isCliKind, type PromptItem, type ServiceRow, type SettingsKey, type SettingsSnapshot } from '../../shared/ipc'
import defaultServices from '../../../config/services.default.json'
import {
  applyLoginItem,
  applyShortcuts,
  findShortcutConflicts,
  getGlobalShortcutStatus,
  getJumpShortcutStatus,
  getQuickShortcutStatus,
  isValidAccelerator,
  jumpAccelerator,
  captureAccelerator,
  zoomInAccelerator,
  zoomOutAccelerator,
  zoomResetAccelerator,
  quickAccelerator
} from '../custom'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { defaultCustom, openSiteDevTools, readCustom, setCustomEnabled, writeCustom } from '../inject/custom'
import { listServiceDefs, removeUserService, upsertUserService } from '../services'
import { getDb } from '../storage/db'
import { settings } from '../storage/settings'
import { handle } from './handle'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
const THEME_VARS = ['--bg', '--bg-elev', '--bg-hover', '--border', '--text', '--text-dim', '--accent', '--accent-weak', '--danger']
const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i

function snapshot(): SettingsSnapshot {
  const s = settings()
  const sc = s.get('shortcuts')
  return {
    general: s.get('general'),
    services: s.get('services'),
    theme: s.get('theme'),
    shortcuts: { toggleWindow: sc.toggleWindow, broadcast: sc.broadcast, jumpNext: jumpAccelerator(),
      quickAsk: quickAccelerator(),
      quickCapture: captureAccelerator(),
      zoomIn: zoomInAccelerator(),
      zoomOut: zoomOutAccelerator(),
      zoomReset: zoomResetAccelerator()
    },
    usage: s.get('usage'),
    api: s.get('api')
  }
}

/** Validate + merge a partial update for one key. Returns warnings. */
function applySetting(key: SettingsKey, value: Record<string, unknown>): string[] {
  const s = settings()
  if (!isObj(value)) throw new Error('invalid value')
  const warnings: string[] = []
  switch (key) {
    case 'general': {
      const cur = s.get('general')
      if (typeof value.closeToTray === 'boolean') cur.closeToTray = value.closeToTray
      if (typeof value.startup === 'boolean') cur.startup = value.startup
      if (typeof value.focusDiag === 'boolean') cur.focusDiag = value.focusDiag
      if (typeof value.showApi === 'boolean') cur.showApi = value.showApi
      s.set('general', cur)
      applyLoginItem()
      break
    }
    case 'services': {
      const cur = s.get('services')
      const hidden = strList(value.hidden)
      const order = strList(value.order)
      // [cc] the Antigravity row is not listed while it is off: keep its saved hidden / order entries
      const keep = agyAllowed() ? [] : listServiceDefs().filter((d) => d.kind === 'antigravity').map((d) => d.id)
      if (hidden) cur.hidden = [...hidden.filter((id) => !keep.includes(id)), ...cur.hidden.filter((id) => keep.includes(id))]
      if (order) {
        const next = order.filter((id) => !keep.includes(id))
        for (const id of keep) {
          const at = cur.order.indexOf(id)
          if (at !== -1) next.splice(Math.min(at, next.length), 0, id)
        }
        cur.order = next
      }
      s.set('services', cur)
      hubEvents.emit('services:changed')
      break
    }
    case 'theme': {
      const cur = s.get('theme')
      if (value.mode === 'dark' || value.mode === 'light' || value.mode === 'custom') cur.mode = value.mode
      if (isObj(value.vars)) {
        const vars: Record<string, string> = {}
        for (const [k, v] of Object.entries(value.vars)) {
          if (THEME_VARS.includes(k) && typeof v === 'string' && COLOR_RE.test(v)) vars[k] = v
        }
        cur.vars = vars
      }
      s.set('theme', cur)
      break
    }
    case 'shortcuts': {
      const cur = s.get('shortcuts')
      cur.jumpNext = cur.jumpNext || jumpAccelerator()
      cur.quickAsk = cur.quickAsk || quickAccelerator()
      cur.quickCapture = cur.quickCapture || captureAccelerator()
      cur.zoomIn = cur.zoomIn || zoomInAccelerator()
      cur.zoomOut = cur.zoomOut || zoomOutAccelerator()
      cur.zoomReset = cur.zoomReset || zoomResetAccelerator()
      for (const name of ['toggleWindow', 'broadcast', 'jumpNext', 'quickAsk', 'quickCapture', 'zoomIn', 'zoomOut', 'zoomReset'] as const) {
        const v = value[name]
        if (typeof v !== 'string') continue
        if (isValidAccelerator(v)) cur[name] = v
        else warnings.push('올바른 단축키 형식이 아니라서 바꾸지 않았어요. (예: Control+Shift+Space)')
      }
      s.set('shortcuts', cur)
      warnings.push(...findShortcutConflicts(cur))
      applyShortcuts()
      const st = getGlobalShortcutStatus()
      if (!st.ok) warnings.push(`창 호출 단축키 등록 실패: ${st.reason ?? ''}`)
      const js = getJumpShortcutStatus()
      if (!js.ok) warnings.push(`'나를 기다리는 곳으로' 단축키 등록 실패: ${js.reason ?? ''}`)
      const qs = getQuickShortcutStatus()
      if (!qs.quickAsk.ok) warnings.push(`'빠른 질문 창' 단축키 등록 실패: ${qs.quickAsk.reason ?? ''}`)
      if (!qs.quickCapture.ok) warnings.push(`'화면 캡처 질문' 단축키 등록 실패: ${qs.quickCapture.reason ?? ''}`)
      break
    }
    case 'usage': {
      const cur = s.get('usage')
      if (typeof value.intervalMin === 'number' && Number.isFinite(value.intervalMin)) {
        cur.intervalMin = Math.max(2, Math.round(value.intervalMin))
      }
      if (typeof value.alertPct === 'number' && Number.isFinite(value.alertPct)) {
        cur.alertPct = Math.min(100, Math.max(1, Math.round(value.alertPct)))
      }
      if (typeof value.notify === 'boolean') cur.notify = value.notify
      s.set('usage', cur)
      break
    }
    case 'api': {
      const cur = s.get('api')
      if (typeof value.enabled === 'boolean') cur.enabled = value.enabled
      s.set('api', cur)
      break
    }
    default:
      throw new Error(`unknown settings key ${String(key)}`)
  }
  hubEvents.emit('settings:changed', { key })
  return warnings
}

const builtInIds = new Set((defaultServices.services as { id: string }[]).map((x) => x.id))

function serviceRows(): ServiceRow[] {
  const { hidden, order } = settings().get('services')
  // [cc] the Antigravity tab is listed only while it is switched on (the switch itself is its own block)
  const agyOn = agyAllowed()
  const defs = listServiceDefs().filter((d) => agyOn || d.kind !== 'antigravity')
  const rank = (id: string): number => {
    const i = order.indexOf(id)
    return i === -1 ? order.length + defs.findIndex((d) => d.id === id) : i
  }
  return [...defs]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((d) => ({
      id: d.id,
      name: d.name,
      url: d.url,
      hidden: hidden.includes(d.id),
      userAdded: !builtInIds.has(d.id),
      usageMode: d.usage?.mode ?? 'none',
      kind: d.kind ?? 'web',
      openMode: d.openMode === 'external' ? 'external' : 'embedded',
      loginHint: typeof d.loginHint === 'string' && d.loginHint.trim() ? d.loginHint.trim().slice(0, 200) : undefined
    }))
}

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)

interface PromptRow {
  id: number
  title: string
  body: string
  tags: string
  updated_at: number
}
const toItem = (r: PromptRow): PromptItem => ({
  id: r.id,
  title: r.title,
  body: r.body,
  tags: r.tags ? r.tags.split(',').filter(Boolean) : [],
  updatedAt: r.updated_at
})
const cleanTags = (tags: unknown): string => {
  const list = strList(tags) ?? []
  return [...new Set(list.map((t) => t.replace(/[,\s]+/g, ' ').trim()).filter(Boolean))].slice(0, 10).join(',')
}

function searchPrompts(query: string): PromptItem[] {
  const db = getDb()
  const tokens = query.trim().split(/\s+/).filter(Boolean)
  let rows: PromptRow[]
  if (tokens.length === 0) {
    rows = db.prepare('SELECT * FROM prompts ORDER BY updated_at DESC').all() as PromptRow[]
  } else if (tokens.every((t) => [...t].length >= 3)) {
    // trigram FTS needs >= 3 characters per term
    const match = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ')
    rows = db
      .prepare(
        'SELECT p.* FROM prompts_fts f JOIN prompts p ON p.id = f.rowid WHERE prompts_fts MATCH ? ORDER BY p.updated_at DESC'
      )
      .all(match) as PromptRow[]
  } else {
    const col = (c: string): string => `${c} LIKE ? ESCAPE '\\'`
    const where = tokens.map(() => `(${col('title')} OR ${col('body')} OR ${col('tags')})`).join(' AND ')
    const args = tokens.flatMap((t) => {
      const p = `%${t.replace(/[\\%_]/g, (c) => '\\' + c)}%`
      return [p, p, p]
    })
    rows = db.prepare(`SELECT * FROM prompts WHERE ${where} ORDER BY updated_at DESC`).all(...args) as PromptRow[]
  }
  return rows.map(toItem)
}

function checkService(id: unknown): string {
  if (typeof id !== 'string' || !listServiceDefs().some((d) => d.id === id)) throw new Error('unknown service')
  return id
}

export function registerCustomIpc(): void {
  handle('custom:getSettings', () => snapshot())
  handle('custom:setSettings', ({ key, value }) => {
    const warnings = applySetting(key, value)
    return { settings: snapshot(), warnings }
  })
  handle('custom:shortcutStatus', () => getGlobalShortcutStatus())
  handle('custom:jumpShortcutStatus', () => getJumpShortcutStatus())
  handle('quick:shortcutStatus', () => getQuickShortcutStatus())

  handle('custom:listServices', () => serviceRows())
  handle('custom:addService', ({ name, url, allowedHosts }) => {
    const title = String(name ?? '').trim().slice(0, 40)
    if (!title) return { ok: false, error: '이름을 입력해 주세요.', services: serviceRows() }
    let host: string
    try {
      const u = new URL(String(url).trim())
      if (u.protocol !== 'https:') throw new Error('not https')
      host = u.hostname
    } catch {
      return { ok: false, error: '주소는 https:// 로 시작하는 올바른 주소여야 해요.', services: serviceRows() }
    }
    const taken = new Set(listServiceDefs().map((d) => d.id))
    const base = slug(title) || slug(host) || 'service'
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    const hosts = (allowedHosts ?? []).map((h) => String(h).trim()).filter(Boolean)
    upsertUserService({
      id,
      name: title,
      url: String(url).trim(),
      allowedHosts: hosts.length ? hosts : [host, `*.${host}`],
      usage: { mode: 'count' },
      selectors: {}
    })
    return { ok: true, services: serviceRows() }
  })
  handle('custom:setOpenMode', ({ id, openMode }) => {
    const def = listServiceDefs().find((d) => d.id === id)
    if (!def || isCliKind(def.kind)) throw new Error('unknown service')
    if (openMode !== 'embedded' && openMode !== 'external') throw new Error('bad openMode')
    upsertUserService({ id, openMode }) // emits services:changed (views drop the view, tabs/panes refresh)
    return serviceRows()
  })
  handle('custom:removeService', ({ id }) => {
    if (!builtInIds.has(id)) {
      removeUserService(id)
      const cur = settings().get('services')
      settings().set('services', {
        hidden: cur.hidden.filter((x) => x !== id),
        order: cur.order.filter((x) => x !== id)
      })
      hubEvents.emit('services:changed')
    }
    return serviceRows()
  })

  handle('custom:applyPreset', ({ name }) => {
    const preset = settings().get('layout.presets')[name]
    if (!preset) return false
    settings().set('layout.current', preset)
    hubEvents.emit('services:changed') // makes the shell reload its state
    return true
  })

  handle('custom:promptList', (req) => searchPrompts(String(req?.query ?? '')))
  handle('custom:promptSave', ({ id, title, body, tags }) => {
    const db = getDb()
    const t = String(title ?? '').trim().slice(0, 100)
    const b = String(body ?? '')
    if (!t || !b.trim()) throw new Error('title and body required')
    const now = Date.now()
    const tagStr = cleanTags(tags)
    let rowId = id
    if (typeof id === 'number') {
      db.prepare('UPDATE prompts SET title=?, body=?, tags=?, updated_at=? WHERE id=?').run(t, b, tagStr, now, id)
    } else {
      rowId = Number(
        db
          .prepare('INSERT INTO prompts (title, body, tags, created_at, updated_at) VALUES (?,?,?,?,?)')
          .run(t, b, tagStr, now, now).lastInsertRowid
      )
    }
    return toItem(db.prepare('SELECT * FROM prompts WHERE id=?').get(rowId) as PromptRow)
  })
  handle('custom:promptDelete', ({ id }) => {
    getDb().prepare('DELETE FROM prompts WHERE id=?').run(id)
  })

  handle('custom:codeRead', ({ serviceId }) => readCustom(checkService(serviceId)))
  handle('custom:codeWrite', ({ serviceId, css, js }) => {
    const code: { css?: string; js?: string } = {}
    if (typeof css === 'string') code.css = css
    if (typeof js === 'string') code.js = js
    writeCustom(checkService(serviceId), code)
  })
  handle('custom:codeEnable', ({ serviceId, css, js }) => {
    const en: { css?: boolean; js?: boolean } = {}
    if (typeof css === 'boolean') en.css = css
    if (typeof js === 'boolean') en.js = js
    setCustomEnabled(checkService(serviceId), en)
  })
  handle('custom:codeDefault', ({ serviceId }) => defaultCustom(checkService(serviceId)))
  handle('custom:codeDevtools', ({ serviceId }) => openSiteDevTools(checkService(serviceId)))
}

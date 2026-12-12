// [webview] Service registry. Owner: webview-integrator
// config/services.default.json merged with %APPDATA%\ai-hub\services.user.json (field-level by id).
import { mkdirSync, readFileSync, watchFile, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { isCliKind, isExternalMode, type ServiceInfo } from '../../shared/ipc'
import defaults from '../../../config/services.default.json'
import { hubEvents } from '../events'

/** Full service definition (ai-service-registry skill). Extend freely; keep these fields. */
export interface ServiceDef extends ServiceInfo {
  allowedHosts?: string[]
  permissions?: string[]
  selectors?: {
    input?: string[]
    send?: string[]
    userMessage?: string[]
    assistantMessage?: string[]
    /** present only while the site is still writing its answer (optional) */
    streaming?: string[]
    /** the site's "stop answering" button (optional): a click on it ends "working" without "answer done" */
    stop?: string[]
    limitText?: string[]
  }
  usage?: { mode: 'plan-limits' | 'count' | 'none'; url?: string }
  /** true = the app puts nothing into this site's page: no preload bridge, no message detector (and no 2s poll),
   *  no custom CSS/JS, no text insertion. The page is shown as a plain browser tab would show it. */
  noInject?: boolean
  /** false = never a 한 번에 보내기 target (e.g. an agent page with no chat input) */
  broadcast?: boolean
  /** one line under the service in 설정 > 서비스: how to log in when the usual way is blocked in the app (optional) */
  loginHint?: string
  verifiedAt?: string | null
}

type UserFile = { version: number; services: Array<Partial<ServiceDef> & { id: string }> }

const userPath = (): string => join(app.getPath('userData'), 'services.user.json')

let cache: ServiceDef[] | null = null
let watching = false

function readUser(): UserFile {
  try {
    const j = JSON.parse(readFileSync(userPath(), 'utf8')) as Partial<UserFile>
    return { version: 1, services: Array.isArray(j.services) ? j.services.filter((s) => s && s.id) : [] }
  } catch {
    return { version: 1, services: [] }
  }
}

function writeUser(f: UserFile): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(userPath(), JSON.stringify(f, null, 2), 'utf8')
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Field-level merge: objects merge one level deep, arrays/scalars replace. */
function merge<T extends object>(base: T, over: Partial<T>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue
    const b = out[k]
    out[k] = isObj(v) && isObj(b) ? { ...b, ...v } : v
  }
  return out as T
}

function withDefaults(s: ServiceDef): ServiceDef {
  const out = { ...s }
  if (!out.name) out.name = out.id
  if (!isCliKind(out.kind)) out.kind = 'web'
  if (out.openMode !== 'external') delete out.openMode
  if (typeof out.url !== 'string') out.url = ''
  // Legacy value: the claude.ai page is never loaded for usage any more (limits come from the Claude Code login)
  if ((out.usage?.mode as string | undefined) === 'official-page') out.usage = { mode: 'plan-limits' }
  if (isCliKind(out.kind)) {
    // In-app tab: never a website, never selectors/usage polling
    out.url = ''
    out.allowedHosts = []
    out.permissions = []
    out.selectors = {}
    out.usage = { mode: 'none' }
  } else if (!out.allowedHosts?.length) {
    try {
      out.allowedHosts = [new URL(out.url).hostname]
    } catch {
      out.allowedHosts = []
    }
  }
  return out
}

function load(): ServiceDef[] {
  const list: ServiceDef[] = (defaults.services as ServiceDef[]).map((s) => ({ ...s }))
  for (const u of readUser().services) {
    const i = list.findIndex((s) => s.id === u.id)
    if (i >= 0) list[i] = merge(list[i], u)
    else if (u.url) list.push(u as ServiceDef)
  }
  return list.map(withDefaults)
}

function startWatch(): void {
  if (watching) return
  watching = true
  // Pick up hand edits of services.user.json without restart
  watchFile(userPath(), { interval: 3000, persistent: false }, (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs) return
    cache = null
    hubEvents.emit('services:changed')
  })
}

/** All services (default + user file merged), in definition order. Hidden/order is applied by shell. */
export function listServiceDefs(): ServiceDef[] {
  if (!cache) {
    cache = load()
    startWatch()
  }
  return cache
}

export function getService(id: string): ServiceDef | undefined {
  return listServiceDefs().find((s) => s.id === id)
}

/** false for a service marked `noInject` in the services JSON: every place that runs code in a site page asks this first. */
export function canInject(id: string, url?: string): boolean {
  const d = getService(id)
  if (!d || d.noInject === true) return false
  // a page of a noInject service shown in some other tab (the Claude tab at /duet) is off limits too
  return !(url && inNoInjectZone(url))
}

/** true when `url` is a page of some noInject service: same origin, and its path at or below that service's path. */
export function inNoInjectZone(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return listServiceDefs().some((d) => {
    if (d.noInject !== true) return false
    try {
      const z = new URL(d.url)
      const p = z.pathname.replace(/\/+$/, '')
      return u.origin === z.origin && (p === '' || u.pathname === p || u.pathname.startsWith(`${p}/`))
    } catch {
      return false
    }
  })
}

/** true for services shown as an embedded website (WebContentsView); false for in-app tabs (Claude Code, Codex) and 'external' openMode services. */
export function isWebService(def: ServiceDef | ServiceInfo | undefined): boolean {
  return !!def && !isCliKind(def.kind) && !isExternalMode(def)
}

/** Website services only (views, injection, broadcast, usage, custom editor). */
export function listWebServiceDefs(): ServiceDef[] {
  return listServiceDefs().filter(isWebService)
}

/** Web service by id; undefined for unknown ids and in-app tabs. */
export function getWebService(id: string): ServiceDef | undefined {
  const def = getService(id)
  return isWebService(def) ? def : undefined
}

/** Tab info for the shell. */
export function listServices(): ServiceInfo[] {
  return listServiceDefs().map(({ id, name, url, kind, openMode, broadcast }) => ({
    id,
    name,
    url,
    kind,
    openMode,
    ...(broadcast === false ? { broadcast: false } : {})
  }))
}

/**
 * [called by custom] Add or update a service in services.user.json (field-level merge by id),
 * reload the registry and emit hubEvents 'services:changed'.
 */
export function upsertUserService(def: Partial<ServiceDef> & { id: string }): ServiceDef[] {
  const f = readUser()
  const i = f.services.findIndex((s) => s.id === def.id)
  if (i >= 0) f.services[i] = merge(f.services[i], def)
  else f.services.push(def)
  writeUser(f)
  cache = null
  hubEvents.emit('services:changed')
  return listServiceDefs()
}

/** [called by custom] Remove a user-added service. For a default id this only drops the user override. */
export function removeUserService(id: string): ServiceDef[] {
  const f = readUser()
  f.services = f.services.filter((s) => s.id !== id)
  writeUser(f)
  cache = null
  hubEvents.emit('services:changed')
  return listServiceDefs()
}

// [webview] Per-site custom CSS/JS files + live injection. Owner: webview-integrator
// Files: %APPDATA%\ai-hub\custom\<serviceId>.css | .js, custom.json { "<id>": { "css": bool, "js": bool } }
// Defaults shipped in config/custom-defaults/<id>.css|.js (bundled as raw text).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, type WebContents } from 'electron'
import { hubEvents } from '../events'
import { canInject } from '../services'
import { getWebContents } from '../views/registry'
import { clearInjectError } from '../usage'

export interface CustomCode {
  css: string
  js: string
  enabled: { css: boolean; js: boolean }
}

/** Isolated world used for user JS (the detector/broadcast use another world). */
const CUSTOM_WORLD = 1001

const defaultFiles = import.meta.glob('../../../config/custom-defaults/*', {
  query: '?raw',
  import: 'default',
  eager: true
}) as Record<string, string>

const dir = (): string => join(app.getPath('userData'), 'custom')
const flagsPath = (): string => join(dir(), 'custom.json')

function readText(file: string): string | null {
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  } catch {
    return null
  }
}

function readFlags(): Record<string, Partial<CustomCode['enabled']>> {
  try {
    const j = JSON.parse(readText(flagsPath()) ?? '{}')
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

/** Default snippet shipped with the app for this service (used by "기본값으로 되돌리기"). */
export function defaultCustom(serviceId: string): Pick<CustomCode, 'css' | 'js'> {
  const find = (ext: string): string => {
    const key = Object.keys(defaultFiles).find((k) => k.endsWith(`/${serviceId}.${ext}`))
    return key ? defaultFiles[key] : ''
  }
  return { css: find('css'), js: find('js') }
}

export function readCustom(serviceId: string): CustomCode {
  const def = defaultCustom(serviceId)
  const flags = readFlags()[serviceId] ?? {}
  return {
    css: readText(join(dir(), `${serviceId}.css`)) ?? def.css,
    js: readText(join(dir(), `${serviceId}.js`)) ?? def.js,
    // Shipped defaults are conservative but off until the user opts in (css) / always off (js)
    enabled: { css: flags.css ?? false, js: flags.js ?? false }
  }
}

// Per view: inserted CSS key and the JS already run for the current document
const cssKeys = new Map<string, string>()
const jsRan = new Map<string, string>()

function reportError(serviceId: string, message: string): void {
  hubEvents.emit('site:inject-error', { serviceId, message, at: Date.now(), source: 'custom' })
}

async function applyCss(serviceId: string, wc: WebContents, code: CustomCode): Promise<boolean> {
  const old = cssKeys.get(serviceId)
  if (old) {
    cssKeys.delete(serviceId)
    await wc.removeInsertedCSS(old).catch(() => {})
  }
  if (!code.enabled.css || !code.css.trim()) return true
  try {
    cssKeys.set(serviceId, await wc.insertCSS(code.css))
    return true
  } catch (e) {
    reportError(serviceId, `커스텀 CSS 적용 실패: ${(e as Error).message}`)
    return false
  }
}

async function applyJs(serviceId: string, wc: WebContents, code: CustomCode, force: boolean): Promise<boolean | null> {
  if (!code.enabled.js || !code.js.trim()) return true
  const stamp = code.js
  // Same document + same code: run once (SPA navigation fires did-navigate-in-page often)
  if (!force && jsRan.get(serviceId) === stamp) return null // already ran in this document: no new result
  jsRan.set(serviceId, stamp)
  try {
    if (wc.isDestroyed() || !canInject(serviceId, wc.getURL())) return true // asked again right before running
    await wc.executeJavaScriptInIsolatedWorld(CUSTOM_WORLD, [{ code: code.js }])
    return true
  } catch (e) {
    reportError(serviceId, `커스텀 JS 오류: ${(e as Error).message}`)
    return false
  }
}

/** CSS + JS; if nothing failed and JS actually (re)ran or is off, the old custom error is cleared (usage). */
async function applyAll(serviceId: string, wc: WebContents, code: CustomCode, forceJs: boolean): Promise<void> {
  // noInject service (or one of its pages shown in another tab): custom CSS/JS is never applied, even when switched on
  if (wc.isDestroyed() || !canInject(serviceId, wc.getURL())) return
  const cssOk = await applyCss(serviceId, wc, code)
  const jsOk = await applyJs(serviceId, wc, code, forceJs)
  if (cssOk && jsOk === true) clearInjectError(serviceId, 'custom')
}

/** Called by views on did-finish-load / did-navigate-in-page. */
export async function applyCustomOnLoad(serviceId: string, wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return
  const code = readCustom(serviceId)
  await applyAll(serviceId, wc, code, false)
}

/** A full page load discards inserted CSS: forget keys and JS stamps. */
export function disposeCustomFor(serviceId: string): void {
  cssKeys.delete(serviceId)
  jsRan.delete(serviceId)
}

/** Save files and re-apply immediately to the live view (removeInsertedCSS + insertCSS, JS now). */
export function writeCustom(serviceId: string, code: Partial<Pick<CustomCode, 'css' | 'js'>>): void {
  mkdirSync(dir(), { recursive: true })
  if (code.css !== undefined) writeFileSync(join(dir(), `${serviceId}.css`), code.css, 'utf8')
  if (code.js !== undefined) writeFileSync(join(dir(), `${serviceId}.js`), code.js, 'utf8')
  void reapply(serviceId, code.js !== undefined)
}

export function setCustomEnabled(serviceId: string, enabled: Partial<CustomCode['enabled']>): void {
  mkdirSync(dir(), { recursive: true })
  const flags = readFlags()
  flags[serviceId] = { ...flags[serviceId], ...enabled }
  writeFileSync(flagsPath(), JSON.stringify(flags, null, 2), 'utf8')
  void reapply(serviceId, enabled.js === true)
}

async function reapply(serviceId: string, forceJs: boolean): Promise<void> {
  const wc = getWebContents(serviceId)
  if (!wc) return
  const code = readCustom(serviceId)
  await applyAll(serviceId, wc, code, forceJs)
}

/** Open DevTools for that service's view (to find selectors). */
export function openSiteDevTools(serviceId: string): void {
  const wc = getWebContents(serviceId)
  if (wc) wc.openDevTools({ mode: 'detach' })
}

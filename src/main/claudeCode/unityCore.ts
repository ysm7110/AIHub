// [cc/unity] Unity 연결: pure helpers (no Electron, no child_process) so they can be tested without the app.
// File checks are passed in. Electron / process side: ./unity.ts.
import { dirname, isAbsolute, join, normalize } from 'node:path'
import type { CcUnityEditor, CcUnityEditorState } from '../../shared/ipc'

export interface FsProbe {
  isFile: (p: string) => boolean
  isDir: (p: string) => boolean
}

/** Unity project root for a work folder: the folder itself or one / two levels up that has
 *  ProjectSettings/ProjectVersion.txt; else the ONE folder directly inside it that has (subDirs = names of the real
 *  folders in it, no links). Two or more inside = null: never guess which project to steer. null = not a Unity project. */
export function findUnityRoot(cwd: string, fs: FsProbe, subDirs: (dir: string) => string[]): string | null {
  if (!cwd || !isAbsolute(cwd)) return null
  const start = normalize(cwd).replace(/[\\/]+$/, '') || normalize(cwd)
  let dir = start
  for (let i = 0; i < 3; i++) {
    if (fs.isFile(join(dir, 'ProjectSettings', 'ProjectVersion.txt'))) return dir
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  if (dirname(start) === start) return null // a whole drive is not looked through
  const inside = subDirs(start)
    .map((n) => join(start, n))
    .filter((d) => fs.isFile(join(d, 'ProjectSettings', 'ProjectVersion.txt')))
  return inside.length === 1 ? inside[0] : null
}

/** "m_EditorVersion: 6000.3.28f1" -> "6000.3.28f1" ('' = not found) */
export function parseProjectVersion(text: string): string {
  const m = /^\s*m_EditorVersion:\s*([^\s]+)\s*$/m.exec(text)
  return m && m[1].length <= 40 ? m[1] : ''
}

/** Packages/manifest.json: the version of com.unity.pipeline ('' = not in the manifest / unreadable). */
export function pipelineVersion(manifestText: string): string {
  try {
    const j = JSON.parse(manifestText.replace(/^﻿/, '')) as { dependencies?: Record<string, unknown> }
    const v = j?.dependencies?.['com.unity.pipeline']
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : ''
  } catch {
    return ''
  }
}

/** %VAR% expansion (Windows style, case-insensitive). A folder whose variable is unset is dropped (null). */
export function expandVars(s: string, env: Record<string, string | undefined>): string | null {
  let missing = false
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]))
  const out = s.replace(/%([A-Za-z0-9_]+)%/g, (_, name: string) => {
    const v = lower.get(name.toLowerCase())
    if (!v) missing = true
    return v ?? ''
  })
  return missing ? null : out
}

/** The Unity *editor* folder (…\Editor\Unity.exe) can be on PATH too; running it would open an editor window.
 *  The CLI folder never has the editor's crash handler or Data folder next to it. */
export function looksLikeEditorDir(dir: string, fs: FsProbe): boolean {
  return (
    fs.isFile(join(dir, 'UnityCrashHandler64.exe')) ||
    fs.isDir(join(dir, 'Data', 'Resources')) ||
    fs.isFile(join(dir, 'UnityPlayer.dll'))
  )
}

/** Full path of the `unity` CLI: the first folder (in order) holding unity(.exe/.cmd/.bat) that is not an editor
 *  folder. '' = not found. */
export function resolveUnityExe(dirs: string[], fs: FsProbe, win: boolean = process.platform === 'win32'): string {
  const names = win ? ['unity.exe', 'unity.cmd', 'unity.bat'] : ['unity']
  const seen = new Set<string>()
  for (const raw of dirs) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '')
    if (!dir || !isAbsolute(dir)) continue
    const key = win ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    for (const n of names) {
      const p = join(dir, n)
      if (fs.isFile(p)) {
        if (looksLikeEditorDir(dir, fs)) break
        return p
      }
    }
  }
  return ''
}

/** A path / argument safe to put inside "..." on a cmd.exe line (only needed when the CLI is a .cmd / .bat). */
export function cmdSafe(arg: string): boolean {
  return !/["%^&|<>!\r\n\u0000-\u001f]/.test(arg)
}

/** A path given to `unity ... --project-path <p>`: absolute, no control characters, not option-like. */
export function argPathOk(p: string): boolean {
  return !!p && p.length <= 1024 && isAbsolute(p) && !p.startsWith('-') && !/[\u0000-\u001f"]/.test(p)
}

/** extraFlags from the config: only plain "--word" options survive. */
export function cleanFlags(v: unknown, def: string[]): string[] {
  if (!Array.isArray(v)) return def
  return v.filter((x): x is string => typeof x === 'string' && /^--[a-z][a-z0-9-]{0,40}$/.test(x)).slice(0, 10)
}

const ERRORS_MAX = 30
const ERROR_LEN = 300

/** The JSON object in stdout (a banner line before it is tolerated). null = none. */
export function jsonOf(stdout: string): Record<string, unknown> | null {
  const s = stdout.trim()
  const tries = [s]
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a > 0 && b > a) tries.push(s.slice(a, b + 1))
  for (const t of tries) {
    try {
      const j = JSON.parse(t) as unknown
      if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, unknown>
    } catch {
      /* next */
    }
  }
  return null
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

function errorLine(e: unknown): string {
  if (typeof e === 'string') return e.slice(0, ERROR_LEN)
  if (!isObj(e)) return ''
  const file = s(e.file) || s(e.path) || s(e.filePath)
  const line = s(e.line) || s(e.lineNumber)
  const col = s(e.column) || s(e.col)
  const msg = s(e.message) || s(e.text) || s(e.error) || s(e.description)
  const code = s(e.code) || s(e.id)
  const where = file ? `${file}${line ? `(${line}${col ? `,${col}` : ''})` : ''}: ` : ''
  return `${where}${code && !msg.includes(code) ? `${code} ` : ''}${msg}`.trim().slice(0, ERROR_LEN)
}

function compileErrorsOf(data: unknown): { list: string[]; count: number } {
  const safe = isObj(data) ? (data.safeMode ?? data.safe_mode) : undefined
  const raw = isObj(safe) ? (safe.compileErrors ?? safe.compile_errors ?? safe.errors) : undefined
  if (!Array.isArray(raw)) {
    const n = isObj(safe) && typeof safe.compileErrorCount === 'number' ? safe.compileErrorCount : 0
    return { list: [], count: n }
  }
  const list = raw.map(errorLine).filter(Boolean)
  return { list: list.slice(0, ERRORS_MAX), count: raw.length }
}

/**
 * `unity status --format json` -> plain state. stdout only (stderr is not parsed). exitCode null = the process
 * did not finish (timeout) or could not start.
 *  0 / success:true = ready; 12 / STATUS_NO_INSTANCES = closed; 17 = busy (loading / compiling);
 *  STATUS_NOT_READY = just starting; 18 = a dialog blocks the editor; STATUS_SAFE_MODE = safe mode (compile errors); STATUS_PIPELINE_LOAD_PENDING.
 */
export function parseStatus(stdout: string, exitCode: number | null, timedOut = false): CcUnityEditor {
  const j = jsonOf(stdout)
  const errors = j && Array.isArray(j.errors) ? j.errors : []
  const first = errors.find(isObj) as Record<string, unknown> | undefined
  const code = first ? s(first.code).slice(0, 80) : ''
  const message = first ? (s(first.message) || s(first.detail)).slice(0, 400) : ''
  const data = j?.data
  const ce = compileErrorsOf(data)
  const out = (state: CcUnityEditorState, extra: Partial<CcUnityEditor> = {}): CcUnityEditor => ({
    state,
    code,
    message,
    exitCode,
    compileErrors: [],
    compileErrorCount: 0,
    ...extra
  })
  const upper = code.toUpperCase()
  const safeData = isObj(data) && isObj(data.safeMode ?? data.safe_mode)
  if (upper === 'STATUS_SAFE_MODE' || upper.includes('SAFE_MODE') || (safeData && j?.success === false))
    return out('safeMode', { compileErrors: ce.list, compileErrorCount: Math.max(ce.count, ce.list.length) })
  if (upper.includes('PIPELINE_LOAD_PENDING')) return out('pipelinePending')
  if (upper === 'STATUS_NO_INSTANCES' || upper.includes('NO_INSTANCE') || exitCode === 12) return out('closed')
  if (exitCode === 18 || upper.includes('DIALOG') || upper.includes('MODAL')) return out('dialog')
  if (exitCode === 17 || /BUSY|COMPIL|LOADING|IMPORT|NOT_READY/.test(upper)) return out('busy')
  if (exitCode === 0 && (!j || j.success !== false)) return out('ready')
  if (j && j.success === true && exitCode === null && !timedOut) return out('ready')
  if (timedOut) return out('error', { message: message || '응답이 없어 시간 안에 확인하지 못했어요.' })
  return out('error')
}

/** The AI hint with the project path filled in. */
export function fillHint(lines: string[], projectPath: string): string {
  return lines
    .join('\n')
    .replace(/\{projectPath\}/g, projectPath)
    .trim()
}

/** The safe-mode prompt for the input box. */
export function fillFixPrompt(template: string, errors: string[], count: number): string {
  const list = errors.map((e) => `- ${e}`).join('\n') + (count > errors.length ? `\n- (그 밖에 ${count - errors.length}개 더)` : '')
  return template.replace(/\{errors\}/g, list || '- (오류 목록을 받지 못했어요. unity status 로 확인해 주세요)')
}

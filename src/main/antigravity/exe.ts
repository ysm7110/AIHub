// [cc/antigravity] Locate the user's Google Antigravity CLI (agy) and read its version / model list.
// Order: settings antigravity.exePath -> %LOCALAPPDATA%\agy\bin\agy.exe|agy.cmd -> `where agy`.
// We always spawn with shell:false and an argument array. A .cmd file can't be spawned that way (Node refuses,
// and going through cmd.exe would re-parse the prompt with cmd metacharacters), so a .cmd shim is resolved to
// the program it launches (an .exe, or node.exe + a .js script). Unresolvable shims are reported, never run
// through cmd.exe.
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { AGY_MODEL_RE, type CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'

/** What to spawn: command (always an .exe) + leading args (e.g. the .js script for node.exe). */
export interface AgySpawn {
  command: string
  prefix: string[]
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

const usable = (p: string): boolean => isAbsolute(p) && /\.(exe|cmd)$/i.test(p) && isFile(p)

export function configuredAgyPath(): string {
  const v = (settings().get('antigravity') as { exePath?: unknown } | undefined)?.exePath
  return typeof v === 'string' ? v.trim() : ''
}

function defaultDirCandidates(): string[] {
  const local = process.env.LOCALAPPDATA
  if (!local) return []
  const dir = join(local, 'agy', 'bin')
  return [join(dir, 'agy.exe'), join(dir, 'agy.cmd')]
}

function fromPath(): string[] {
  let out = ''
  try {
    out = execFileSync('where.exe', ['agy'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  } catch {
    return []
  }
  const lines = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => isAbsolute(l) && usable(l))
  // a real exe first
  return [...lines.filter((l) => /\.exe$/i.test(l)), ...lines.filter((l) => /\.cmd$/i.test(l))]
}

function findNode(near: string): string | null {
  const local = join(near, 'node.exe')
  if (isFile(local)) return local
  try {
    const out = execFileSync('where.exe', ['node'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    return (
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => isAbsolute(l) && /\.exe$/i.test(l) && isFile(l)) ?? null
    )
  } catch {
    return null
  }
}

/**
 * Read a .cmd shim and find what it starts: `"%~dp0\x\agy.exe" %*`, `"%dp0%\node_modules\...\agy.js" %*`
 * (npm style) or an absolute path. Returns null when it can't be resolved safely.
 */
function resolveCmd(cmdPath: string): AgySpawn | null {
  let src = ''
  try {
    if (statSync(cmdPath).size > 64 * 1024) return null
    src = readFileSync(cmdPath, 'utf8')
  } catch {
    return null
  }
  const dir = dirname(cmdPath)
  const expand = (s: string): string =>
    normalize(
      s
        .replace(/%~dp0%?\\?/gi, `${dir}\\`)
        .replace(/%dp0%\\?/gi, `${dir}\\`)
        .replace(/%([A-Za-z0-9_]+)%/g, (m, k: string) => process.env[k] ?? m)
    )
  const quoted = [...src.matchAll(/"([^"\r\n]+\.(?:exe|js|cjs|mjs))"/gi)].map((m) => m[1])
  const exes: string[] = []
  const scripts: string[] = []
  for (const q of quoted) {
    const p = expand(q)
    if (!isAbsolute(p) || !isFile(p)) continue
    if (/\.exe$/i.test(p)) {
      // the shim's own node.exe lookup is not the program
      if (basename(p).toLowerCase() !== 'node.exe') exes.push(p)
    } else scripts.push(p)
  }
  if (exes[0]) return { command: exes[0], prefix: [] }
  if (scripts[0]) {
    const node = findNode(dir)
    if (node) return { command: node, prefix: [scripts[0]] }
  }
  return null
}

function toSpawn(p: string): AgySpawn | null {
  if (/\.exe$/i.test(p)) return { command: p, prefix: [] }
  return resolveCmd(p)
}

interface Found {
  path: string | null
  spawn: AgySpawn | null
  version: string | null
  error?: string
}

let cached: Found | null = null

export function resetAgyCache(): void {
  cached = null
}

function resolve(): Omit<Found, 'version'> {
  const configured = configuredAgyPath()
  if (configured) {
    if (!usable(configured)) return { path: null, spawn: null, error: `설정된 경로에 agy 실행 파일이 없어요: ${configured}` }
    const spawn = toSpawn(configured)
    if (!spawn)
      return {
        path: null,
        spawn: null,
        error: `${basename(configured)} 안에서 실행할 프로그램을 찾지 못했어요. agy.exe 경로를 직접 넣어 주세요.`
      }
    return { path: configured, spawn }
  }
  let shimError: string | undefined
  for (const p of [...defaultDirCandidates().filter(usable), ...fromPath()]) {
    const spawn = toSpawn(p)
    if (spawn) return { path: p, spawn }
    shimError = `${p} 안에서 실행할 프로그램을 찾지 못했어요. agy.exe 경로를 직접 넣어 주세요.`
  }
  return { path: null, spawn: null, error: shimError }
}

function run(spawn: AgySpawn, args: string[], timeout: number): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((res) => {
    execFile(
      spawn.command,
      [...spawn.prefix, ...args],
      { timeout, windowsHide: true, cwd: homedir(), maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => res({ ok: !err, out: String(stdout ?? ''), err: String(stderr ?? '') })
    )
  })
}

async function readVersion(spawn: AgySpawn): Promise<string | null> {
  const r = await run(spawn, ['--version'], 10_000)
  if (!r.ok) return null
  const m = r.out.match(/\d+\.\d+\.\d+[\w.-]*/)
  return m ? m[0] : r.out.trim().slice(0, 40) || null
}

export async function getAgyStatus(): Promise<CcStatus> {
  // A miss is never cached: the user may have just installed agy
  if (!cached || !cached.spawn) {
    const r = resolve()
    cached = { ...r, version: r.spawn ? await readVersion(r.spawn) : null }
  }
  return {
    engine: 'antigravity',
    found: !!cached.spawn,
    path: cached.path,
    version: cached.version,
    configuredPath: configuredAgyPath(),
    error: cached.error
  }
}

/** What to spawn, or null. */
export async function agySpawn(): Promise<AgySpawn | null> {
  await getAgyStatus()
  return cached?.spawn ?? null
}

/** Validate and save a user-chosen path ('' = auto). Throws with a Korean message on bad input. */
export function setAgyPath(p: string): void {
  const v = String(p ?? '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .replace(/%([A-Za-z0-9_]+)%/g, (m, k: string) => process.env[k] ?? m)
  if (v.length > 1024) throw new Error('경로가 너무 길어요.')
  if (v && !usable(v)) {
    throw new Error('agy.exe (또는 agy.cmd) 파일의 전체 경로를 입력해 주세요. (예: %LOCALAPPDATA%\\agy\\bin\\agy.exe)')
  }
  settings().set('antigravity', { exePath: v })
  resetAgyCache()
}

// ---------- models ----------

let modelCache: { at: number; models: string[] } | null = null
const MODEL_TTL_MS = 10 * 60_000

/**
 * `agy models` -> slugs. The output format is not documented, so this is best effort: JSON (array of strings /
 * objects with id|slug|name) or one model per line (first token that looks like a slug). Suggestions only;
 * the room dialog also accepts a typed slug.
 */
export async function listAgyModels(): Promise<{ models: string[]; error?: string }> {
  if (modelCache && Date.now() - modelCache.at < MODEL_TTL_MS) return { models: modelCache.models }
  const spawn = await agySpawn()
  if (!spawn) return { models: [], error: 'agy 를 찾지 못했어요.' }
  const r = await run(spawn, ['models'], 20_000)
  if (!r.ok) {
    const msg = (r.err || r.out).trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 200)
    return { models: [], error: /auth/i.test(msg) ? '로그인이 필요해요. 터미널에서 agy 를 한 번 실행해 로그인해 주세요.' : msg || '모델 목록을 읽지 못했어요.' }
  }
  const found = new Set<string>()
  const add = (v: unknown): void => {
    if (typeof v === 'string' && AGY_MODEL_RE.test(v) && /[a-z]/i.test(v) && found.size < 100) found.add(v)
  }
  try {
    const j = JSON.parse(r.out) as unknown
    const arr = Array.isArray(j) ? j : Array.isArray((j as { models?: unknown })?.models) ? (j as { models: unknown[] }).models : []
    for (const it of arr) {
      if (typeof it === 'string') add(it)
      else if (it && typeof it === 'object') {
        const o = it as Record<string, unknown>
        add(o.slug ?? o.id ?? o.name)
      }
    }
  } catch {
    for (const line of r.out.split(/\r?\n/)) {
      const t = line.replace(/^[\s*\-•>|]+/, '').trim()
      if (!t || /^(available|models?|name|id)\b/i.test(t)) continue
      add(t.split(/\s+/)[0])
    }
  }
  const models = [...found]
  modelCache = { at: Date.now(), models }
  return { models }
}

// [cc/antigravity] Locate the user's Google Antigravity CLI (agy) and read its version / model list.
// Order: settings antigravity.exePath -> %LOCALAPPDATA%\agy\bin\agy.exe|agy.cmd -> `where agy`.
// We always spawn with shell:false and an argument array. A .cmd file can't be spawned that way (Node refuses,
// and going through cmd.exe would re-parse the prompt with cmd metacharacters), so a .cmd shim is resolved to
// the program it launches (an .exe, or node.exe + a .js script). Unresolvable shims are reported, never run
// through cmd.exe.
//
// GATE: Antigravity is OFF by default (settings antigravity.enabled); the person opts in after reading the terms
// note. Google's terms (Additional Terms §6, checked 2026-12) allow running the unmodified agy headless or as a
// tool/subagent of another program, but forbid using its OAuth tokens elsewhere, raw-model-proxy use and account
// sharing — so we only spawn agy itself and never read ~/.gemini credentials. While it is off NOTHING here runs: no `where agy`, no `agy --version`,
// no `agy models`, no turn (antigravity/runner.ts checks agyAllowed() right before its spawn too).
//
// INSTALL: this file never installs or signs in. Since 2026-12-20 the app may open ONE visible PowerShell window
// with Google's official installer + the agy sign-in (../cliSetup/setup.ts, fixed command in ../cliSetup/setupCore.ts), only when
// the person pressed [설치하고 켜기] / [설치 창 열기] AND confirmed the terms (antigravity.termsAcceptedAt). The
// sign-in itself happens in that window and the browser; the app never reads or checks it.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { AGY_MODEL_RE, AGY_OFF_MSG, type CcStatus } from '../../shared/ipc'
import { settings } from '../storage/settings'
import { cachedLookup, fileKind, runQuick, whereAll, whereLookup } from '../claudeCode/proc'
import { loginLost, loginLostText, reportRun } from '../claudeCode/runAuth'
import { agyHasUsage } from '../usage/agyLimitsCore'

/** What to spawn: command (always an .exe) + leading args (e.g. the .js script for node.exe). */
export interface AgySpawn {
  command: string
  prefix: string[]
}

/** The single switch: true only when the user turned Antigravity on in Settings (default off). */
export function agyAllowed(): boolean {
  return (settings().get('antigravity') as { enabled?: unknown } | undefined)?.enabled === true
}

/** Throws AGY_OFF_MSG while Antigravity is off. Call right before anything that would start agy. */
export function assertAgyAllowed(): void {
  if (!agyAllowed()) throw new Error(AGY_OFF_MSG)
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

async function fromPath(): Promise<{ lines: string[]; failed: boolean }> {
  if (!agyAllowed()) return { lines: [], failed: false } // not even `where agy` while off
  const w = await whereLookup('agy')
  const lines = w.lines.filter((l) => isAbsolute(l) && usable(l))
  // a real exe first
  return { lines: [...lines.filter((l) => /\.exe$/i.test(l)), ...lines.filter((l) => /\.cmd$/i.test(l))], failed: w.kind === 'error' }
}

async function findNode(near: string): Promise<string | null> {
  const local = join(near, 'node.exe')
  if (isFile(local)) return local
  return (await whereAll('node')).find((l) => isAbsolute(l) && /\.exe$/i.test(l) && isFile(l)) ?? null
}

/**
 * Read a .cmd shim and find what it starts: `"%~dp0\x\agy.exe" %*`, `"%dp0%\node_modules\...\agy.js" %*`
 * (npm style) or an absolute path. Returns null when it can't be resolved safely.
 */
async function resolveCmd(cmdPath: string): Promise<AgySpawn | null> {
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
    const node = await findNode(dir)
    if (node) return { command: node, prefix: [scripts[0]] }
  }
  return null
}

async function toSpawn(p: string): Promise<AgySpawn | null> {
  if (/\.exe$/i.test(p)) return { command: p, prefix: [] }
  return resolveCmd(p)
}

interface Found {
  path: string | null
  spawn: AgySpawn | null
  version: string | null
  error?: string
  /** a miss that could not really be checked: where.exe failed, a fixed place could not be read, or an agy.cmd was
   *  found whose program could not be worked out (agy IS there, just not usable): never "missing" */
  lookupFailed?: boolean
}

async function resolve(): Promise<Omit<Found, 'version'>> {
  if (!agyAllowed()) return { path: null, spawn: null, error: AGY_OFF_MSG }
  const configured = configuredAgyPath()
  if (configured) {
    if (!usable(configured)) return { path: null, spawn: null, error: `설정된 경로에 agy 실행 파일이 없어요: ${configured}` }
    const spawn = await toSpawn(configured)
    if (!spawn)
      return {
        path: null,
        spawn: null,
        error: `${basename(configured)} 안에서 실행할 프로그램을 찾지 못했어요. agy.exe 경로를 직접 넣어 주세요.`,
        lookupFailed: true
      }
    return { path: configured, spawn }
  }
  let shimError: string | undefined
  const w = await fromPath()
  for (const p of [...defaultDirCandidates().filter(usable), ...w.lines]) {
    const spawn = await toSpawn(p)
    if (spawn) return { path: p, spawn }
    shimError = `${p} 안에서 실행할 프로그램을 찾지 못했어요. agy.exe 경로를 직접 넣어 주세요.`
  }
  const fixedFailed = defaultDirCandidates().some((p) => fileKind(p) === 'error')
  return { path: null, spawn: null, error: shimError, lookupFailed: !!shimError || w.failed || fixedFailed }
}

async function run(spawn: AgySpawn, args: string[], timeout: number): Promise<{ ok: boolean; out: string; err: string }> {
  // lowest-level helper for short agy calls (--version, models): refuse while off
  if (!agyAllowed()) return { ok: false, out: '', err: AGY_OFF_MSG }
  const r = await runQuick(spawn.command, [...spawn.prefix, ...args], timeout, homedir())
  return { ok: r.ok, out: r.stdout, err: r.stderr }
}

async function readVersion(spawn: AgySpawn): Promise<string | null> {
  const r = await run(spawn, ['--version'], 10_000)
  if (!r.ok) return null
  const m = r.out.match(/\d+\.\d+\.\d+[\w.-]*/)
  return m ? m[0] : r.out.trim().slice(0, 40) || null
}

// A miss is never cached: the user may have just installed agy. Concurrent callers share one lookup.
const lookup = cachedLookup<Found>(
  async () => {
    const r = await resolve()
    return { ...r, version: r.spawn ? await readVersion(r.spawn) : null }
  },
  (f) => !!f.spawn
)

export function resetAgyCache(): void {
  lookup.reset()
  modelCache = null
}

export async function getAgyStatus(): Promise<CcStatus> {
  // off: nothing is looked up (a lookup cached while it was on is not used either)
  if (!agyAllowed()) {
    return {
      engine: 'antigravity',
      found: false,
      path: null,
      version: null,
      configuredPath: configuredAgyPath(),
      error: AGY_OFF_MSG,
      disabled: true
    }
  }
  return statusOf(await lookup.get())
}

const statusOf = (f: Found): CcStatus => ({
  engine: 'antigravity',
  found: !!f.spawn,
  path: f.path,
  version: f.version,
  configuredPath: configuredAgyPath(),
  error: f.error
})

/** getAgyStatus + whether a miss could really be checked (../cliSetup/setup.ts: an unchecked miss never installs) */
export async function probeAgyStatus(): Promise<{ status: CcStatus; lookupFailed: boolean }> {
  if (!agyAllowed()) return { status: await getAgyStatus(), lookupFailed: false }
  const f = await lookup.get()
  return { status: statusOf(f), lookupFailed: !f.spawn && !!f.lookupFailed }
}

/** What to spawn, or null. */
export async function agySpawn(): Promise<AgySpawn | null> {
  if (!agyAllowed()) return null
  const spawn = (await lookup.get()).spawn
  // switched off while the lookup ran
  return agyAllowed() ? spawn : null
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
  settings().set('antigravity.exePath', v) // keeps antigravity.enabled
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
  if (!agyAllowed()) return { models: [], error: AGY_OFF_MSG }
  if (modelCache && Date.now() - modelCache.at < MODEL_TTL_MS) return { models: modelCache.models }
  const spawn = await agySpawn()
  if (!spawn) return { models: [], error: 'agy 를 찾지 못했어요.' }
  const startedAt = Date.now()
  const r = await run(spawn, ['models'], 20_000)
  if (!r.ok) {
    const msg = (r.err || r.out).trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 200)
    // the same sign-in check as the rooms (../claudeCode/runAuth.ts) on agy's whole output (a list, no AI answer).
    // Only a lost sign-in is reported: a listed model does not prove the sign-in still works on Google's side.
    if (loginLost('antigravity', [r.err, r.out])) {
      reportRun('antigravity', startedAt, false, true)
      return { models: [], error: loginLostText() }
    }
    return { models: [], error: msg || '모델 목록을 읽지 못했어요.' }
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

// ---------- plan limits ----------

/** `agy usage --json`: its raw output (parsed by ../usage/agyLimitsCore.ts). No prompt is sent. Throws a Korean message. */
export async function readAgyUsage(): Promise<string> {
  assertAgyAllowed()
  const f = await lookup.get()
  if (!f.spawn) throw new Error('Antigravity CLI 없음')
  if (!agyHasUsage(f.version)) throw new Error('Antigravity CLI 를 업데이트하면 볼 수 있어요')
  const startedAt = Date.now()
  const r = await run(f.spawn, ['usage', '--json'], 30_000)
  if (r.ok) return r.out
  if (loginLost('antigravity', [r.err, r.out])) {
    reportRun('antigravity', startedAt, false, true)
    throw new Error(loginLostText())
  }
  throw new Error('한도 조회 실패')
}

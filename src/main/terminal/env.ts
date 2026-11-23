// [terminal] Fresh environment for new shells. process.env is a snapshot taken when AI Hub started, so a program
// installed afterwards (its PATH / new variables) would be invisible in the built-in terminal even after a
// restart. Like a newly opened Windows Terminal, read the current Machine + User variables from the registry.
import { execFile } from 'node:child_process'
import { join } from 'node:path'

const CACHE_MS = 2000
let cache: { at: number; p: Promise<Record<string, string> | null> } | null = null

const SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "@{m=[Environment]::GetEnvironmentVariables('Machine');u=[Environment]::GetEnvironmentVariables('User')}|ConvertTo-Json -Compress"

function readRegistryEnv(): Promise<{ m: Record<string, unknown>; u: Record<string, unknown> } | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve) => {
    execFile(
      ps,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 5000, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (err, out) => {
        if (err) return resolve(null)
        try {
          const j = JSON.parse(out) as { m?: Record<string, unknown>; u?: Record<string, unknown> }
          resolve({ m: j.m ?? {}, u: j.u ?? {} })
        } catch {
          resolve(null)
        }
      }
    )
  })
}

/** Set a key case-insensitively (Windows env names are not case-sensitive: "Path" = "PATH"). */
function setVar(env: Record<string, string>, key: string, value: string): void {
  const low = key.toLowerCase()
  for (const k of Object.keys(env)) if (k.toLowerCase() === low && k !== key) delete env[k]
  env[key] = value
}

/** Latest Machine/User variables (null = could not read; caller keeps process.env). Machine then User, Path joined. */
export function latestEnv(): Promise<Record<string, string> | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.p
  const p = readRegistryEnv().then((r) => {
    if (!r) return null
    const out: Record<string, string> = {}
    for (const src of [r.m, r.u])
      for (const [k, v] of Object.entries(src)) if (typeof v === 'string' && k.toLowerCase() !== 'path') setVar(out, k, v)
    const path = [r.m, r.u]
      .map((src) => Object.entries(src).find(([k]) => k.toLowerCase() === 'path')?.[1])
      .filter((v): v is string => typeof v === 'string' && !!v)
      .join(';')
    if (path) out.Path = path
    return out
  })
  cache = { at: Date.now(), p }
  return p
}

/** base (process.env copy) + latest registry values on top. */
export function mergeEnv(base: Record<string, string>, latest: Record<string, string> | null): Record<string, string> {
  if (!latest) return base
  const env = { ...base }
  for (const [k, v] of Object.entries(latest)) setVar(env, k, v)
  return env
}

// [cc] Helpers for the CLI lookups behind cc:status (claude / codex / agy): short external calls with a hard
// deadline (never hang, never throw) and a cached lookup that merges concurrent callers.
import { execFile, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { CcEngine, CcStatus } from '../../shared/ipc'
import { fsErrorKind, whereVerdict, type WhereKind } from '../cliSetup/setupCore'

export interface QuickResult {
  ok: boolean
  stdout: string
  stderr: string
  timedOut: boolean
  /** exit code when the program ran and ended by itself (null = killed / not started / unknown) */
  exitCode?: number | null
  /** the program could not be started at all (ENOENT, EACCES, ...) */
  startError?: boolean
}

/**
 * Run a short helper program (where.exe, `<cli> --version`, ...). Async (the main thread never blocks),
 * killed after `timeoutMs`, and settled at the latest 1 s after that even if a grandchild keeps the pipes open.
 */
export function runQuick(file: string, args: string[], timeoutMs: number, cwd?: string): Promise<QuickResult> {
  return new Promise((resolve) => {
    let child: ChildProcess | undefined
    let done = false
    const finish = (r: QuickResult): void => {
      if (done) return
      done = true
      clearTimeout(hard)
      resolve(r)
    }
    const hard = setTimeout(() => {
      try {
        child?.kill()
      } catch {
        /* already gone */
      }
      finish({ ok: false, stdout: '', stderr: '', timedOut: true, exitCode: null })
    }, timeoutMs + 1000)
    try {
      child = execFile(
        file,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, cwd },
        (err, stdout, stderr) => {
          const e = err as { killed?: boolean; code?: unknown } | null
          finish({
            ok: !err,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            timedOut: !!e?.killed,
            exitCode: !e ? 0 : typeof e.code === 'number' && !e.killed ? e.code : null,
            // a string code from the spawn itself (ENOENT ...); maxBuffer overflow is a string code too = not a start
            startError: !!e && typeof e.code === 'string' && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          })
        }
      )
    } catch {
      finish({ ok: false, stdout: '', stderr: '', timedOut: false, exitCode: null, startError: true })
    }
  })
}

/** %SystemRoot%\System32\where.exe by full path (a where.exe in the current folder or on PATH is never run) */
function whereExe(): string | null {
  const p = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'where.exe')
  return isAbsolute(p) && existsSync(p) ? p : null
}

/**
 * `where.exe <name>` -> absolute lines ([] on miss / error / timeout). where.exe also searches the current folder
 * first; a hit there is dropped (a file planted in the app's working folder must never be picked up).
 */
export async function whereAll(name: string): Promise<string[]> {
  return (await whereLookup(name)).lines
}

/**
 * Same as whereAll, but tells "really not on PATH" (none) from "could not look" (error: where.exe missing, not
 * started, timed out, another exit code, a line that could not be resolved). Lines only when found.
 */
export async function whereLookup(name: string): Promise<{ kind: WhereKind; lines: string[] }> {
  const exe = whereExe()
  if (!exe) return { kind: 'error', lines: [] }
  const r = await runQuick(exe, [name], 5000)
  let lines: string[] = []
  let bad = false
  if (r.ok) {
    try {
      const here = resolve(process.cwd()).toLowerCase()
      lines = r.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && isAbsolute(l) && resolve(dirname(l)).toLowerCase() !== here)
    } catch {
      bad = true
      lines = []
    }
  }
  const kind = bad
    ? 'error'
    : whereVerdict({ exe: true, started: !r.startError, timedOut: r.timedOut, exitCode: r.ok ? 0 : (r.exitCode ?? null), lines })
  return { kind, lines: kind === 'found' ? lines : [] }
}

/** a file / really nothing there (ENOENT, ENOTDIR, a folder) / could not tell (EINVAL, ENAMETOOLONG, EACCES ...) */
export function fileKind(p: string): 'file' | 'none' | 'error' {
  try {
    return statSync(p).isFile() ? 'file' : 'none'
  } catch (e) {
    return fsErrorKind((e as { code?: unknown }).code)
  }
}

/**
 * Cached lookup: a found result is kept (`keep`), a miss is looked up again next time (the user may have just
 * installed the CLI). Callers that arrive while a lookup runs share it. reset() (path changed in settings)
 * drops the cache and makes a running lookup's result unused for the cache.
 */
export function cachedLookup<T>(find: () => Promise<T>, keep: (v: T) => boolean): {
  get: () => Promise<T>
  reset: () => void
} {
  let cached: T | null = null
  let pending: Promise<T> | null = null
  let gen = 0
  return {
    get(): Promise<T> {
      if (cached) return Promise.resolve(cached)
      if (pending) return pending
      const g = gen
      const p: Promise<T> = find()
        .then((v) => {
          if (g === gen && keep(v)) cached = v
          return v
        })
        .finally(() => {
          if (pending === p) pending = null
        })
      pending = p
      return p
    },
    reset(): void {
      cached = null
      pending = null
      gen++
    }
  }
}

/** A lookup that itself went wrong (not "not installed"): the renderer keeps waiting / retrying. */
export function failedStatus(engine: CcEngine, error: string, configuredPath = ''): CcStatus {
  return { engine, found: false, path: null, version: null, configuredPath, error, checkFailed: true }
}

/** cc:status: never rejects and never takes longer than `ms`. */
export function safeStatus(engine: CcEngine, get: () => Promise<CcStatus>, ms = 20_000): Promise<CcStatus> {
  return new Promise((resolve) => {
    const t = setTimeout(
      () => resolve(failedStatus(engine, `확인이 ${Math.round(ms / 1000)}초 안에 끝나지 않았어요.`)),
      ms
    )
    let p: Promise<CcStatus>
    try {
      p = get()
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      (s) => resolve(s),
      (e) => resolve(failedStatus(engine, `확인 중 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}`))
    ).finally(() => clearTimeout(t))
  })
}

// [cc] Helpers for the CLI lookups behind cc:status (claude / codex / agy): short external calls with a hard
// deadline (never hang, never throw) and a cached lookup that merges concurrent callers.
import { execFile, type ChildProcess } from 'node:child_process'
import type { CcEngine, CcStatus } from '../../shared/ipc'

export interface QuickResult {
  ok: boolean
  stdout: string
  stderr: string
  timedOut: boolean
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
      finish({ ok: false, stdout: '', stderr: '', timedOut: true })
    }, timeoutMs + 1000)
    try {
      child = execFile(
        file,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, cwd },
        (err, stdout, stderr) =>
          finish({
            ok: !err,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            timedOut: !!(err as { killed?: boolean } | null)?.killed
          })
      )
    } catch {
      finish({ ok: false, stdout: '', stderr: '', timedOut: false })
    }
  })
}

/** `where.exe <name>` -> absolute lines ([] on miss / error / timeout). */
export async function whereAll(name: string): Promise<string[]> {
  const r = await runQuick('where.exe', [name], 5000)
  if (!r.ok) return []
  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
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

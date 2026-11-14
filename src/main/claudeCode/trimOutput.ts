// [cc] 긴 명령 결과 줄이기 (방 설정 trim_output, Claude Code rooms only). A Bash call whose command matches
// config/token-saver.default.json trimPatterns is rewritten (PreToolUse updatedInput, ./runner.ts) so that its whole
// output goes to a log file and Claude only reads the error / warning lines, the last lines and the log path.
// The original exit code is kept. Claude Code runs its Bash tool with Git Bash on Windows, so the wrapper is POSIX
// sh. Everything here is plain Node (no Electron): wrapCommand is unit-tested outside the app.
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface TrimOptions {
  /** grep -E patterns (case-insensitive) for the error / warning lines */
  errorPatterns: string[]
  /** at most this many error / warning lines */
  maxErrorLines: number
  /** the last this many lines */
  tailLines: number
  /** output of at most this many lines is shown whole (nothing to trim) */
  passLines: number
}

/** a line longer than this is cut in the short view (minified files, progress bars) */
const MAX_LINE_CHARS = 400
const MAX_COMMAND = 2000

/**
 * Commands left alone: they already decide where their output goes (pipe, redirect, heredoc), span lines, run in
 * the background, or could leave the shell before the summary is printed (exit / exec).
 */
const SKIP_RE = /[|<>\r\n\0]|\bexit\b|\bexec\b/
const BACKGROUND_RE = /(^|[^&])&\s*$|(^|[^&])&[^&]/

/** Single-quoted for sh ('it'\''s'). */
export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** Whether a command may be wrapped at all (independent of the patterns). */
export function canWrap(cmd: string): boolean {
  const c = cmd.trim()
  return !!c && c.length <= MAX_COMMAND && !SKIP_RE.test(c) && !BACKGROUND_RE.test(c)
}

/** trimPatterns from config -> regexes (case-insensitive; a broken one is skipped). */
export function compilePatterns(list: unknown): RegExp[] {
  if (!Array.isArray(list)) return []
  const out: RegExp[] = []
  for (const p of list.slice(0, 50)) {
    if (typeof p !== 'string' || !p.trim() || p.length > 300) continue
    try {
      out.push(new RegExp(p, 'i'))
    } catch {
      /* broken pattern: ignored */
    }
  }
  return out
}

export const matchesTrim = (cmd: string, patterns: RegExp[]): boolean => patterns.some((re) => re.test(cmd))

/** errorPatterns -> one grep -E alternation; '' = none usable */
function errorRegex(list: string[]): string {
  return list
    .filter((p) => typeof p === 'string' && p.trim() && p.length <= 100 && !/[\0-\x1f]/.test(p))
    .slice(0, 30)
    .map((p) => `(${p})`)
    .join('|')
}

const clampInt = (v: number, min: number, max: number, def: number): number =>
  Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

/**
 * The command, rewritten to keep its whole output in logPath and print a short view; null = not wrapped (see
 * canWrap). The original command runs unchanged inside a { } group in the same shell (a `cd` in it still counts),
 * and the wrapper ends with the command's own exit status.
 */
export function wrapCommand(cmd: string, logPath: string, opts: TrimOptions): string | null {
  if (!canWrap(cmd) || !logPath || /[\0\r\n]/.test(logPath)) return null
  const log = shQuote(logPath.replace(/\\/g, '/'))
  const maxErr = clampInt(opts.maxErrorLines, 0, 200, 40)
  const tail = clampInt(opts.tailLines, 1, 500, 60)
  const pass = Math.max(tail, clampInt(opts.passLines, 1, 2000, 100))
  const ere = maxErr > 0 ? errorRegex(opts.errorPatterns) : ''
  const errPart = ere
    ? [
        `__aihub_e=$(grep -n -i -E -m ${maxErr} -e ${shQuote(ere)} "$__aihub_log" | cut -c1-${MAX_LINE_CHARS})`,
        `echo "--- 오류·경고 줄 (최대 ${maxErr}줄, 앞 숫자는 줄 번호) ---"`,
        `if [ -n "$__aihub_e" ]; then printf '%s\\n' "$__aihub_e"; else echo "(없음)"; fi`
      ]
    : []
  return [
    `__aihub_log=${log}`,
    `{ ${cmd.trim()}`,
    `} > "$__aihub_log" 2>&1`,
    `__aihub_rc=$?`,
    `__aihub_n=$(wc -l < "$__aihub_log" | tr -d ' ')`,
    `if [ "\${__aihub_n:-0}" -le ${pass} ]; then`,
    `cat "$__aihub_log"; rm -f "$__aihub_log"`,
    `else`,
    `echo "[출력이 \${__aihub_n}줄이라 줄여서 보여요. 종료 코드 $__aihub_rc]"`,
    ...errPart,
    `echo "--- 마지막 ${tail}줄 ---"`,
    `tail -n ${tail} "$__aihub_log" | cut -c1-${MAX_LINE_CHARS}`,
    `echo "[전체 로그: ${logPath.replace(/\\/g, '/').replace(/["$`\\]/g, '\\$&')}]"`,
    `fi`,
    `(exit $__aihub_rc)`
  ].join('\n')
}

// ---------- log folder (%TEMP%\aihub-logs) ----------

export const logDir = (): string => join(tmpdir(), 'aihub-logs')

/** <run>-<n>.log in the log folder (created on demand); null = the folder cannot be made (then nothing is wrapped). */
export function logPathFor(runId: string, n: number): string | null {
  const safe = runId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 36) || 'run'
  try {
    mkdirSync(logDir(), { recursive: true })
    return join(logDir(), `${safe}-${n}.log`)
  } catch {
    return null
  }
}

/** App start: logs older than a day are removed (best effort). */
export function cleanOldLogs(maxAgeMs = 24 * 60 * 60 * 1000): void {
  const dir = logDir()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const cutoff = Date.now() - maxAgeMs
  for (const n of names) {
    if (!n.endsWith('.log')) continue
    try {
      const p = join(dir, n)
      if (statSync(p).mtimeMs < cutoff) unlinkSync(p)
    } catch {
      /* in use / gone */
    }
  }
}

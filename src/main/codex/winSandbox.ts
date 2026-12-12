// [codex] Windows 실행 제한 장치: the file-reading side of ./winSandboxCore.ts, shared by every place the app runs
// Codex itself (rooms ./runner.ts, 자동 검토 ../claudeCode/review.ts). The 도우미 script
// (resources/aihub-agents-mcp.cjs) runs outside the app and carries its own copy of the same rules.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { app } from 'electron'
import subagentDefaults from '../../../config/subagents.default.json'
import { winReadOnlyHint, winSandboxCliArgs, winSandboxFor } from './winSandboxCore'

/**
 * The Codex config files that could already choose a Windows sandbox: the person's own (~/.codex/config.toml) and a
 * project's (.codex/config.toml in the work folder or a folder above it). A missing file is fine; any other read
 * error is reported as `unreadable` (then the app passes nothing: it must not guess over a file it cannot see).
 */
export function codexConfigTexts(cwd: string): { tomls: string[]; unreadable: boolean } {
  const home = process.env.CODEX_HOME?.trim() ?? ''
  // a relative CODEX_HOME could mean another folder for the child than for us: then nothing is passed
  if ((home && !isAbsolute(home)) || !isAbsolute(cwd)) return { tomls: [], unreadable: true }
  const files = [join(home || join(homedir(), '.codex'), 'config.toml')]
  // every folder up to the drive root (no depth limit: a config far above must not be missed)
  for (let dir = cwd; ; ) {
    files.push(join(dir, '.codex', 'config.toml'))
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  const tomls: string[] = []
  let unreadable = false
  for (const f of files) {
    try {
      tomls.push(readFileSync(f, 'utf8'))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') unreadable = true
    }
  }
  return { tomls, unreadable }
}

/** SDK config for a run in `cwd` (rooms), or undefined. Not Windows: no file is read. */
export function winSandboxConfigFor(cwd: string): { windows: { sandbox: string } } | undefined {
  if (process.platform !== 'win32') return undefined
  const { tomls, unreadable } = codexConfigTexts(cwd)
  return winSandboxFor(process.platform, tomls, unreadable)
}

/** The same as `codex exec` arguments (자동 검토): two fixed arguments or none. */
export function winSandboxArgsFor(cwd: string): string[] {
  if (process.platform !== 'win32') return []
  const { tomls, unreadable } = codexConfigTexts(cwd)
  return winSandboxCliArgs(process.platform, tomls, unreadable)
}

/**
 * 한글 깨짐 안내 for a run with this sandbox mode ('' = none): config/subagents.default.json codexWinReadOnlyHint,
 * the person's userData/subagents.json over it (read on every run; a broken file = the default).
 */
export function codexWinHint(sandboxMode: string | undefined): string {
  if (process.platform !== 'win32' || sandboxMode !== 'read-only') return ''
  let user: unknown = null
  try {
    const p = join(app.getPath('userData'), 'subagents.json')
    if (existsSync(p) && statSync(p).size <= 1024 * 1024) user = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    /* broken user file: the default */
  }
  return winReadOnlyHint(process.platform, sandboxMode, subagentDefaults, user)
}

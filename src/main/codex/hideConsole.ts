// [cc/codex] The Codex SDK spawns codex.exe without `windowsHide`, which makes Windows open a console
// window for every run when AI Hub is started normally (a GUI app has no console to share).
// The SDK exposes no spawn options, so spawn() is wrapped once and ONLY calls whose command is exactly a
// registered codex.exe path get windowsHide: true. Every other spawn passes through untouched.
import childProcess, { type SpawnOptions } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const hidden = new Set<string>()
let patched = false

export function hideConsoleFor(exe: string): void {
  if (process.platform !== 'win32') return
  hidden.add(exe.toLowerCase())
  if (patched) return
  patched = true
  const orig = childProcess.spawn as unknown as (...a: unknown[]) => unknown
  const wrapped = function (this: unknown, command: unknown, ...rest: unknown[]): unknown {
    if (typeof command === 'string' && hidden.has(command.toLowerCase())) {
      // spawn(command, args?, options?)
      const args = Array.isArray(rest[0]) ? (rest[0] as string[]) : undefined
      const opts = ((args ? rest[1] : rest[0]) ?? {}) as SpawnOptions
      const o: SpawnOptions = { ...opts, windowsHide: true }
      return orig.apply(childProcess, args ? [command, args, o] : [command, o])
    }
    return orig.apply(this, [command, ...rest])
  }
  childProcess.spawn = wrapped as typeof childProcess.spawn
  // ESM importers (the SDK uses `import { spawn } from "child_process"`) see the new function too
  syncBuiltinESMExports()
}

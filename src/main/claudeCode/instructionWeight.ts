// [cc] 지침 파일 무게 (cc:instructionWeight): the instruction / memory files Claude Code loads into every request of
// a room, by size only. Paths are decided here from the room's saved work folder (the renderer never sends a path),
// and files are only stat()ed, never read. Tokens are a rough estimate (bytes / 3).
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import type { CcInstructionFile, CcInstructionWeight } from '../../shared/ipc'
import { tokenSaverConfig } from './tokenSaver'

const BYTES_PER_TOKEN = 3
const MAX_LEVELS = 64

const sizeOf = (p: string): number | null => {
  try {
    const s = statSync(p)
    return s.isFile() ? s.size : null
  } catch {
    return null
  }
}

/** ~/.claude/projects/<folder>: every character that is not a letter or a digit becomes '-' */
export const projectKey = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

export function instructionWeight(cwd: string): CcInstructionWeight {
  const candidates: { path: string; kind: CcInstructionFile['kind'] }[] = []
  // the work folder and every folder above it, up to the drive root
  let dir = cwd
  const root = parse(cwd).root
  for (let i = 0; i < MAX_LEVELS; i++) {
    candidates.push(
      { path: join(dir, 'CLAUDE.md'), kind: 'project' },
      { path: join(dir, 'CLAUDE.local.md'), kind: 'project' },
      { path: join(dir, '.claude', 'CLAUDE.md'), kind: 'project' }
    )
    const up = dirname(dir)
    if (up === dir || dir === root) break
    dir = up
  }
  const home = homedir()
  candidates.push(
    { path: join(home, '.claude', 'CLAUDE.md'), kind: 'user' },
    { path: join(home, '.claude', 'projects', projectKey(cwd), 'memory', 'MEMORY.md'), kind: 'memory' }
  )
  const seen = new Set<string>()
  const files: CcInstructionFile[] = []
  for (const c of candidates) {
    const key = c.path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const bytes = sizeOf(c.path)
    if (bytes === null) continue
    // the user's own file reached by walking up from a folder under the home folder counts as 'user'
    const kind = key === join(home, '.claude', 'CLAUDE.md').toLowerCase() ? 'user' : c.kind
    files.push({ path: c.path, kind, bytes, tokens: Math.round(bytes / BYTES_PER_TOKEN) })
  }
  const totalBytes = files.reduce((s, f) => s + f.bytes, 0)
  const totalTokens = Math.round(totalBytes / BYTES_PER_TOKEN)
  const warnTokens = tokenSaverConfig().warnTokens
  return { files, totalBytes, totalTokens, warnTokens, over: totalTokens > warnTokens }
}

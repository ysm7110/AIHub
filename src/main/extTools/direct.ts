// [cc/ext] Finds the same program registered directly in the person's Claude / Codex settings (`unity mcp` or a
// Blender server, under any name): it would go around the gate, so it is switched off for the runs of a room that uses the gate. The settings
// files are only read. Rules: ./gateCore.ts claudeDirect / codexDirect.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { CcRoom } from '../../shared/ipc'
import { claudeJsonPath, readJsonSure } from '../claudeCode/roomHelpers'
import { claudeDirect, codexDirect, type DirectServers } from './gateCore'
import { EXT_SERVER } from './serverCore'

const MAX_BYTES = 8 * 1024 * 1024
const UNSURE: DirectServers = { off: [], sure: false, taken: false, oursOff: false, leaks: [], leaky: true }

/** `file` in the folder and in every folder above it */
function upward(cwd: string, file: string): string[] {
  const out: string[] = []
  for (let dir = cwd; ; dir = dirname(dir)) {
    out.push(join(dir, file))
    if (dirname(dir) === dir) return out
  }
}

/** is = does this registered server drive the program? (./host.ts ExtDirect.server) */
export function directServers(room: Pick<CcRoom, 'engine' | 'cwd'>, is: (command: unknown, args: unknown) => boolean): DirectServers {
  if (!isAbsolute(room.cwd)) return UNSURE
  if (room.engine === 'claude') {
    const main = readJsonSure(claudeJsonPath())
    const more = upward(room.cwd, '.mcp.json').map(readJsonSure)
    return claudeDirect(main.json, more.map((m) => m.json), room.cwd, [main, ...more].some((m) => !m.sure), is, EXT_SERVER)
  }
  let unreadable = false
  const read = (p: string): string => {
    try {
      if (!existsSync(p)) return ''
      if (statSync(p).size > MAX_BYTES) throw new Error('too big')
      return readFileSync(p, 'utf8')
    } catch {
      unreadable = true
      return ''
    }
  }
  const home = process.env.CODEX_HOME?.trim() ?? ''
  if (home && !isAbsolute(home)) return UNSURE
  const userFile = join(home || join(homedir(), '.codex'), 'config.toml')
  const user = read(userFile)
  const project = upward(room.cwd, join('.codex', 'config.toml'))
    .filter((p) => p.toLowerCase() !== userFile.toLowerCase())
    .map(read)
  return codexDirect(user, project, unreadable, is, EXT_SERVER)
}

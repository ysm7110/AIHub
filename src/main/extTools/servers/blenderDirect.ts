// [cc/ext] Blender without AI Hub's gate (pure): other people's Blender MCP servers (blender-mcp, mcp-for-blender, blender_mcp …),
// and Blender itself run from a command line, where it takes any Python code. Closed in a room that uses the gate (../host.ts ExtDirect).
import { RUNS_TEXT, stricter, useOf, type CommandUse, type CommandWord } from './unityCore'

const PROGRAM_RE = /(?:^|[\\/=:])blender(?:-launcher)?(?:\.exe|\.cmd|\.bat)?$/i
/** one word that names a Blender MCP server, whatever package, module or folder it is */
const isMcp = (word: string): boolean => /blender/i.test(word) && /mcp/i.test(word)
/** what starts a package, a module or a script */
const STARTER_RE = /(?:^|[\\/])(?:uvx?|pipx|python[\d.]*w?|pyw?|npx|npm|pnpm|yarn|bunx?|node|deno|docker|podman)(?:\.exe|\.cmd|\.bat)?$/i
const HARMLESS = new Set(['--version', '-v', '--help', '-h'])

/** Is a registered MCP server (command or address, + args of a settings file) one that drives Blender, whatever its name? A folder
 *  that is only called blender, handed to some other server, is none. */
export function isBlenderMcp(command: unknown, args: unknown): boolean {
  if (typeof command !== 'string') return false
  const list = Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : []
  if (PROGRAM_RE.test(command) || [command, ...list].some(isMcp)) return true
  const shell = RUNS_TEXT.test(command)
  return list.flatMap((w) => [w, ...w.replace(/["'`^]/g, '').split(/[\s;&|]+/)]).some((w) => (shell ? PROGRAM_RE : /(?:^|[\\/=])blender(?:-launcher)?\.exe$/i).test(w))
}

/**
 * What a Bash / PowerShell command does with Blender. drives = runs it (it opens files and runs code), or starts a Blender MCP server ·
 * unsure = it may: always a card · safe = only its version or help · null = neither. A check of the letters only, like unityUse().
 */
export const blenderUse = (command: string): CommandUse => useOf(command, 'blender', blenderWords)
function blenderWords(words: readonly CommandWord[]): CommandUse {
  let use: CommandUse = null
  /** something that starts packages, modules or scripts stands before, in the same command */
  let starter = false
  for (let i = 0; i < words.length; i++) {
    const { start } = words[i]
    // ['blender', '-b'] of another language
    const word = words[i].word.replace(/^\[|\]$/g, '')
    if (word === ';') starter = false
    else if (PROGRAM_RE.test(word)) {
      const alone = !words[i + 2] || words[i + 2].word === ';'
      // `cd blender`: only a word
      if (start) use = stricter(use, start === 'maybe' ? 'unsure' : alone && HARMLESS.has(words[i + 1]?.word.toLowerCase() ?? '') ? 'safe' : 'drives')
    } else if (isMcp(word) && (start || starter)) use = stricter(use, start === 'yes' || starter ? 'drives' : 'unsure')
    starter ||= STARTER_RE.test(word)
  }
  return use
}

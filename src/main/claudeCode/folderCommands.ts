// [cc] Folder slash commands, file part: finds the Claude Code skill / command files a room's folder can use.
// Read only. Nothing here runs, writes or follows a link out of a .claude folder.
//   project: <work folder>/.claude and the .claude of each folder above it up to the one that holds .git
//   user:    ~/.claude
// in each: skills/*/SKILL.md and commands/*.md (top level only).
// No electron import (and only a type from the core), so scripts/folder-commands.test.mjs can run it on a temp folder.
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { FolderLimits, RawFound } from './folderCommandsCore'

const WIN = process.platform === 'win32'
const same = (a: string, b: string): boolean => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b)

/** true when `target` is strictly inside `base` (both real paths). Decided with path.relative, never by prefix. */
export function isInside(base: string, target: string): boolean {
  const rel = relative(base, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel)
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

/** The folders whose .claude counts for a room: the work folder, then upward to the folder that holds .git.
 *  No .git on the way (within maxUp steps, before the user home / drive root) = the work folder only. */
export async function projectDirs(cwd: string, home: string, maxUp: number): Promise<string[]> {
  const start = resolve(cwd)
  const dirs = [start]
  let dir = start
  for (let up = 0; ; up++) {
    if (await exists(join(dir, '.git'))) return dirs
    const parent = dirname(dir)
    if (up >= maxUp || parent === dir || same(parent, home) || same(dir, home)) return [start]
    dir = parent
    dirs.push(dir)
  }
}

interface Budget {
  left: number
}

/** The first `bytes` of a file. read() may hand back less than asked, so it is repeated until the buffer is full
 *  or the file ends. When the file is longer than `bytes`, the last (cut) line is dropped, so a line such as
 *  "---extra" cut down to "---" is never taken for the end of the head. */
async function readHead(file: string, bytes: number): Promise<string> {
  const fh = await open(file, 'r')
  try {
    const buf = Buffer.alloc(bytes + 1) // one more byte only tells "there is more"
    let got = 0
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, got)
      if (bytesRead <= 0) break
      got += bytesRead
    }
    if (got <= bytes) return buf.subarray(0, got).toString('utf8')
    const cut = buf.subarray(0, bytes)
    return cut.subarray(0, cut.lastIndexOf(0x0a) + 1).toString('utf8')
  } finally {
    await fh.close()
  }
}

/** lstat that never follows a link: 'dir' / 'file', or null for a link (junction, symbolic link), anything else,
 *  or a path that is not there. Links are turned away here, before realpath could reach outside (a UNC share). */
async function plainKind(p: string): Promise<'dir' | 'file' | null> {
  try {
    const st = await lstat(p)
    if (st.isSymbolicLink()) return null
    return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null
  } catch {
    return null
  }
}

/** Names in a folder of a .claude, at most what the budget still allows (each name costs one), sorted.
 *  [] when the folder is missing, a link, unreadable or resolves outside realBase. Read with opendir so a huge
 *  folder is never listed whole. */
async function namesIn(dir: string, realBase: string, budget: Budget): Promise<string[]> {
  const names: string[] = []
  try {
    if (budget.left <= 0) return names
    if ((await plainKind(dir)) !== 'dir') return names
    if (!isInside(realBase, await realpath(dir))) return names
    const d = await opendir(dir)
    try {
      while (budget.left > 0) {
        const ent = await d.read()
        if (!ent) break
        budget.left--
        names.push(ent.name)
      }
    } finally {
      await d.close().catch(() => undefined)
    }
  } catch {
    /* what was collected so far */
  }
  return names.sort()
}

/** the head of one file, or null when it is missing, a link, not a plain file, or really lives outside realBase */
async function headOf(file: string, realBase: string, bytes: number): Promise<string | null> {
  try {
    if ((await plainKind(file)) !== 'file') return null
    const real = await realpath(file)
    if (!isInside(realBase, real)) return null
    return await readHead(real, bytes)
  } catch {
    return null // one file failing never stops the rest
  }
}

interface Base {
  dir: string
  real: string
  source: RawFound['source']
  depth: number
}

/** a .claude folder that may be read: a real folder; one that is itself a link is skipped whole */
async function baseOf(dir: string, source: RawFound['source'], depth: number): Promise<Base | null> {
  try {
    if ((await plainKind(dir)) !== 'dir') return null
    return { dir, real: await realpath(dir), source, depth }
  } catch {
    return null
  }
}

async function scanSkills(b: Base, limits: FolderLimits, budget: Budget, out: RawFound[]): Promise<void> {
  const skills = join(b.dir, 'skills')
  for (const name of await namesIn(skills, b.real, budget)) {
    if (/\.lnk$/i.test(name)) continue
    // linked skill folders are not followed; folders without a SKILL.md right below (synced, .trash ...) drop out
    if ((await plainKind(join(skills, name))) !== 'dir') continue
    const head = await headOf(join(skills, name, 'SKILL.md'), b.real, limits.headBytes)
    if (head !== null) out.push({ kind: 'skill', source: b.source, depth: b.depth, fallbackName: name, head })
  }
}

async function scanCommandFiles(b: Base, limits: FolderLimits, budget: Budget, out: RawFound[]): Promise<void> {
  const commands = join(b.dir, 'commands')
  for (const name of await namesIn(commands, b.real, budget)) {
    if (!/\.md$/i.test(name)) continue // also leaves out .lnk and sub folders
    const head = await headOf(join(commands, name), b.real, limits.headBytes)
    if (head !== null) out.push({ kind: 'command', source: b.source, depth: b.depth, fallbackName: name.slice(0, -3), head })
  }
}

async function scan(cwd: string, home: string, limits: FolderLimits): Promise<RawFound[]> {
  const out: RawFound[] = []
  const budget: Budget = { left: limits.maxEntries }
  const userBase = join(resolve(home), '.claude')
  const dirs = await projectDirs(cwd, resolve(home), limits.maxUp)
  // In the order of who wins a name clash, so a budget that runs out drops the weakest first:
  // skills everywhere (user folder -> work folder -> folders above), then command files the same way.
  const bases: Base[] = []
  const user = await baseOf(userBase, 'user', 0)
  if (user) bases.push(user)
  for (let depth = 0; depth < dirs.length; depth++) {
    const dir = join(dirs[depth], '.claude')
    if (same(dir, userBase)) continue // the room works in the home folder: that .claude is the user one
    const b = await baseOf(dir, 'folder', depth)
    if (b) bases.push(b)
  }
  for (const b of bases) await scanSkills(b, limits, budget, out)
  for (const b of bases) await scanCommandFiles(b, limits, budget, out)
  return out
}

const cache = new Map<string, { at: number; value: Promise<RawFound[]> }>()
const CACHE_MAX = 32

/** Skill / command files usable from `cwd` (unparsed heads). Never throws: any failure = what was found so far.
 *  The same folder asked again within limits.cacheMs gets the remembered answer. */
export function scanFolderCommands(cwd: string, home: string, limits: FolderLimits): Promise<RawFound[]> {
  const k = `${resolve(cwd)}\n${resolve(home)}`
  const now = Date.now()
  const hit = cache.get(k)
  if (hit && now - hit.at < limits.cacheMs) return hit.value
  const value = scan(cwd, home, limits).catch(() => [] as RawFound[])
  if (limits.cacheMs > 0) {
    if (cache.size >= CACHE_MAX) {
      for (const [ck, cv] of cache) if (now - cv.at >= limits.cacheMs) cache.delete(ck)
      if (cache.size >= CACHE_MAX) cache.clear()
    }
    cache.set(k, { at: now, value })
  }
  return value
}

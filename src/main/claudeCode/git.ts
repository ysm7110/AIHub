// [cc] Minimal git plumbing for run change tracking (./changes.ts). No Electron imports.
// Rules: never touch the user's index, HEAD, branches or stash. Snapshots use a temporary GIT_INDEX_FILE (seeded
// with a copy of the real index so only changed files are re-hashed) -> `git add -A` -> `git write-tree`.
// git is spawned with shell:false and an argument array; paths are passed after `--` with --literal-pathspecs.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, resolve } from 'node:path'
import type { CcChangeStatus, CcFileChange } from '../../shared/ipc'

/** git.exe is not installed / not on PATH */
export class GitMissingError extends Error {
  constructor() {
    super('git 이 설치되어 있지 않아요.')
  }
}

interface GitResult {
  code: number
  stdout: Buffer
  stderr: string
  /** stdout was cut at maxBytes */
  truncated: boolean
}

interface GitOpts {
  cwd: string
  /** extra env (e.g. GIT_INDEX_FILE) */
  env?: Record<string, string>
  maxBytes?: number
  timeoutMs?: number
  /** written to stdin (then closed) */
  input?: string
}

const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/

function gitEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // inherited repository overrides would point git at a different repo / index
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX'])
    delete env[k]
  env.GIT_OPTIONAL_LOCKS = '0' // never take the real index lock for opportunistic refreshes
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_PAGER = 'cat'
  return { ...env, ...extra }
}

/** Run git; resolves even on a non-zero exit. Throws GitMissingError when git can't be started. */
export function git(args: string[], o: GitOpts): Promise<GitResult> {
  const max = o.maxBytes ?? 32 * 1024 * 1024
  return new Promise((res, rej) => {
    let cp: ReturnType<typeof spawn>
    try {
      cp = spawn('git', ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '--literal-pathspecs', ...args], {
        cwd: o.cwd,
        env: gitEnv(o.env),
        shell: false,
        windowsHide: true,
        stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
      })
    } catch (e) {
      rej((e as NodeJS.ErrnoException).code === 'ENOENT' ? new GitMissingError() : e)
      return
    }
    if (o.input !== undefined) {
      cp.stdin!.on('error', () => undefined) // git exited early: reported through the exit code
      cp.stdin!.end(o.input, 'utf8')
    }
    const chunks: Buffer[] = []
    let size = 0
    let truncated = false
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      cp.kill()
      rej(new Error('git 이 너무 오래 걸려서 멈췄어요.'))
    }, o.timeoutMs ?? 60_000)
    cp.stdout!.on('data', (d: Buffer) => {
      if (truncated) return
      if (size + d.length > max) {
        chunks.push(d.subarray(0, max - size))
        size = max
        truncated = true
        cp.kill()
        return
      }
      chunks.push(d)
      size += d.length
    })
    cp.stderr!.on('data', (d: Buffer) => {
      if (stderr.length < 8000) stderr += d.toString('utf8')
    })
    cp.once('error', (e: NodeJS.ErrnoException) => {
      if (done) return
      done = true
      clearTimeout(timer)
      rej(e.code === 'ENOENT' ? new GitMissingError() : e)
    })
    cp.once('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      res({ code: truncated ? 0 : (code ?? -1), stdout: Buffer.concat(chunks), stderr, truncated })
    })
  })
}

const out = (r: GitResult): string => r.stdout.toString('utf8').trim()
const fail = (what: string, r: GitResult): Error =>
  new Error(`${what}: ${r.stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300) || `exit ${r.code}`}`)

/** Top folder of the work tree containing cwd, or null when cwd is not inside a git work tree. */
export async function repoTop(cwd: string): Promise<string | null> {
  const r = await git(['rev-parse', '--show-toplevel'], { cwd, timeoutMs: 15_000 })
  if (r.code !== 0) return null
  const p = out(r)
  return p && isAbsolute(p) ? normalize(p) : null
}

/**
 * Tree object of the whole work tree right now (tracked + untracked, .gitignore respected), written without
 * touching the user's index: temporary GIT_INDEX_FILE seeded with a copy of the real index.
 */
export async function snapshotTree(top: string): Promise<string> {
  const ip = await git(['rev-parse', '--git-path', 'index'], { cwd: top, timeoutMs: 15_000 })
  if (ip.code !== 0) throw fail('git index 위치를 찾지 못했어요', ip)
  const realIndex = resolve(top, out(ip))
  const attempt = async (seed: boolean): Promise<string> => {
    const tmp = join(tmpdir(), `aihub-index-${randomUUID()}`)
    try {
      if (seed) await copyFile(realIndex, tmp).catch(() => undefined) // new repo: no index yet
      const env = { GIT_INDEX_FILE: tmp }
      const add = await git(['add', '-A', '--ignore-errors'], { cwd: top, env, timeoutMs: 180_000 })
      if (add.code !== 0) throw fail('git add 실패', add)
      const wt = await git(['write-tree'], { cwd: top, env, timeoutMs: 60_000 })
      const sha = out(wt)
      if (wt.code !== 0 || !SHA_RE.test(sha)) throw fail('git write-tree 실패', wt)
      return sha
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
      await rm(`${tmp}.lock`, { force: true }).catch(() => undefined)
    }
  }
  try {
    return await attempt(true)
  } catch (e) {
    if (e instanceof GitMissingError) throw e
    return attempt(false) // e.g. split / sparse index that can't be used from a copy
  }
}

export const refName = (runId: string, which: 'start' | 'end'): string => `refs/aihub/${runId}/${which}`

/** Keep a snapshot tree from being garbage-collected. */
export async function keepRef(top: string, ref: string, sha: string): Promise<void> {
  await git(['update-ref', ref, sha], { cwd: top, timeoutMs: 15_000 })
}

/** Delete refs in one git call (missing refs are fine). */
export async function dropRefs(top: string, refs: string[]): Promise<void> {
  if (!refs.length) return
  await git(['update-ref', '--stdin'], { cwd: top, timeoutMs: 30_000, input: refs.map((r) => `delete ${r}
`).join('') })
}

/** Files that differ between two trees, with line counts (renames split into delete + add). */
export async function diffFiles(top: string, a: string, b: string): Promise<CcFileChange[]> {
  const base = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '-z']
  const [ns, num] = await Promise.all([
    git([...base, '--name-status', a, b], { cwd: top }),
    git([...base, '--numstat', a, b], { cwd: top })
  ])
  if (ns.code !== 0) throw fail('git diff 실패', ns)
  const files: CcFileChange[] = []
  const byPath = new Map<string, CcFileChange>()
  const parts = ns.stdout.toString('utf8').split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const st = parts[i].charAt(0)
    const path = parts[i + 1]
    if (!path) continue
    const status: CcChangeStatus = st === 'A' || st === 'D' || st === 'T' ? st : 'M'
    const f: CcFileChange = { path, status, add: 0, del: 0 }
    files.push(f)
    byPath.set(path, f)
  }
  // numstat -z (no renames): "<add>\t<del>\t<path>\0"
  for (const rec of num.stdout.toString('utf8').split('\0')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(rec)
    if (!m) continue
    const f = byPath.get(m[3])
    if (!f) continue
    if (m[1] === '-') f.binary = true
    else {
      f.add = Number(m[1])
      f.del = Number(m[2])
    }
  }
  return files
}

/** Unified diff of one path between two trees (capped). */
export async function diffText(
  top: string,
  a: string,
  b: string,
  path: string,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const r = await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', a, b, '--', path], {
    cwd: top,
    maxBytes
  })
  if (r.code !== 0) throw fail('git diff 실패', r)
  return { text: r.stdout.toString('utf8'), truncated: r.truncated }
}

/** Mode + object id of a path in a tree, or null when the tree has no such path. */
export async function treeEntry(top: string, tree: string, path: string): Promise<{ mode: string; sha: string } | null> {
  const r = await git(['ls-tree', '-z', '--full-tree', tree, '--', path], { cwd: top, timeoutMs: 15_000 })
  if (r.code !== 0) return null
  for (const rec of r.stdout.toString('utf8').split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(rec)
    if (m && m[3] === path) return { mode: m[1], sha: m[2] }
  }
  return null
}

/** Blob id the file at `path` (relative to top) would get if added now (attributes / eol filters applied). */
export async function hashWorkFile(top: string, path: string): Promise<string | null> {
  const r = await git(['hash-object', `--path=${path}`, '--', join(top, path)], { cwd: top, timeoutMs: 30_000 })
  const sha = out(r)
  return r.code === 0 && SHA_RE.test(sha) ? sha : null
}

/** File content of a tree entry as it would be checked out (smudge / eol filters applied). */
export async function readCheckout(top: string, tree: string, path: string): Promise<Buffer> {
  const max = 512 * 1024 * 1024
  const r = await git(['cat-file', '--filters', `${tree}:${path}`], { cwd: top, maxBytes: max, timeoutMs: 120_000 })
  if (r.code !== 0) throw fail('원래 내용을 읽지 못했어요', r)
  if (r.truncated) throw new Error('파일이 너무 커요.')
  return r.stdout
}

/** Raw blob bytes (no filters), i.e. `git show <tree>:<path>`. */
export async function readBlob(top: string, sha: string): Promise<Buffer> {
  const r = await git(['cat-file', 'blob', sha], { cwd: top, maxBytes: 512 * 1024 * 1024, timeoutMs: 120_000 })
  if (r.code !== 0) throw fail('원래 내용을 읽지 못했어요', r)
  if (r.truncated) throw new Error('파일이 너무 커요.')
  return r.stdout
}

export const isSha = (s: unknown): s is string => typeof s === 'string' && SHA_RE.test(s)

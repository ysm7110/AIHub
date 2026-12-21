// [cc] Minimal git plumbing for run change tracking (./changes.ts). No Electron imports.
// Rules: never touch the user's index, HEAD, branches or stash. Snapshots use a temporary GIT_INDEX_FILE (seeded
// with a copy of the real index so only changed files are re-hashed) -> `git add -A` -> `git write-tree`.
// git is spawned with shell:false and an argument array; paths are passed after `--` with --literal-pathspecs.
// Every call has a timeout. HEAD is only read (headCommit), never moved. Work folders that are not git repositories use a private git folder outside the work
// folder (Repo.gitDir, GIT_DIR + GIT_WORK_TREE): nothing is ever written into the user's folder.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'
import type { CcChangeStatus, CcFileChange } from '../../shared/ipc'
import {
  NO_HEAD,
  hasGitSegment,
  insideCwd,
  judgeHeadMove,
  leavesBase,
  movesSince,
  parseRawDiff,
  parseReflog,
  slash,
  type HeadCheck,
  type RawSide,
  type ReflogEntry
} from './changesCore'

/** git.exe is not installed / not on PATH */
export class GitMissingError extends Error {
  constructor() {
    super('git 이 설치되어 있지 않아요.')
  }
}

/** Where git works: the work tree's top folder and, for folders that are not git repositories, the private git
 *  folder holding their snapshots. */
export interface Repo {
  top: string
  gitDir?: string
}

const at = (r: Repo): { cwd: string; env?: Record<string, string> } =>
  r.gitDir ? { cwd: r.top, env: { GIT_DIR: r.gitDir, GIT_WORK_TREE: r.top } } : { cwd: r.top }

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
  /** false = without --literal-pathspecs (commands that refuse it, e.g. check-ignore, which takes plain paths) */
  literal?: boolean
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
      const lit = o.literal === false ? [] : ['--literal-pathspecs']
      cp = spawn('git', ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...lit, ...args], {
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
export async function snapshotTree(repo: Repo): Promise<string> {
  const ip = await git(['rev-parse', '--git-path', 'index'], { ...at(repo), timeoutMs: 15_000 })
  if (ip.code !== 0) throw fail('git index 위치를 찾지 못했어요', ip)
  const realIndex = resolve(repo.top, out(ip))
  if (repo.gitDir) {
    // private snapshot folder: its own index is ours to use (unchanged files are not hashed again next time)
    const add = await git(['add', '-A', '--ignore-errors'], { ...at(repo), timeoutMs: 180_000 })
    const wt = add.code === 0 ? await git(['write-tree'], { ...at(repo), timeoutMs: 60_000 }) : null
    const sha = wt ? out(wt) : ''
    if (wt && wt.code === 0 && SHA_RE.test(sha)) return sha
    // e.g. another room is snapshotting the same folder right now (index.lock): use a temporary index instead
  }
  const attempt = async (seed: boolean): Promise<string> => {
    const tmp = join(tmpdir(), `aihub-index-${randomUUID()}`)
    try {
      if (seed) await copyFile(realIndex, tmp).catch(() => undefined) // new repo: no index yet
      const env = { GIT_INDEX_FILE: tmp }
      const add = await git(['add', '-A', '--ignore-errors'], { ...at(repo), env: { ...at(repo).env, ...env }, timeoutMs: 180_000 })
      if (add.code !== 0) throw fail('git add 실패', add)
      const wt = await git(['write-tree'], { ...at(repo), env: { ...at(repo).env, ...env }, timeoutMs: 60_000 })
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
export async function keepRef(repo: Repo, ref: string, sha: string): Promise<void> {
  await git(['update-ref', ref, sha], { ...at(repo), timeoutMs: 15_000 })
}

/** Delete refs in one git call (missing refs are fine). */
export async function dropRefs(repo: Repo, refs: string[]): Promise<void> {
  if (!refs.length) return
  await git(['update-ref', '--stdin'], { ...at(repo), timeoutMs: 30_000, input: refs.map((r) => `delete ${r}
`).join('') })
}

/** Files that differ between two trees, with line counts (renames split into delete + add). */
export async function diffFiles(repo: Repo, a: string, b: string): Promise<CcFileChange[]> {
  const base = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '-z']
  const [ns, num] = await Promise.all([
    git([...base, '--name-status', a, b], { ...at(repo) }),
    git([...base, '--numstat', a, b], { ...at(repo) })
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
  repo: Repo,
  a: string,
  b: string,
  path: string,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const r = await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', a, b, '--', path], {
    ...at(repo),
    maxBytes
  })
  if (r.code !== 0) throw fail('git diff 실패', r)
  return { text: r.stdout.toString('utf8'), truncated: r.truncated }
}

/** Mode + object id of a path in a tree, or null when the tree has no such path. */
export async function treeEntry(repo: Repo, tree: string, path: string): Promise<{ mode: string; sha: string } | null> {
  const r = await git(['ls-tree', '-z', '--full-tree', tree, '--', path], { ...at(repo), timeoutMs: 15_000 })
  if (r.code !== 0) return null
  for (const rec of r.stdout.toString('utf8').split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(rec)
    if (m && m[3] === path) return { mode: m[1], sha: m[2] }
  }
  return null
}

/** Blob id the file at `path` (relative to top) would get if added now (attributes / eol filters applied). */
export async function hashWorkFile(repo: Repo, path: string): Promise<string | null> {
  const r = await git(['hash-object', `--path=${path}`, '--', join(repo.top, path)], { ...at(repo), timeoutMs: 30_000 })
  const sha = out(r)
  return r.code === 0 && SHA_RE.test(sha) ? sha : null
}

/** File content of a tree entry as it would be checked out (smudge / eol filters applied). */
export async function readCheckout(repo: Repo, tree: string, path: string): Promise<Buffer> {
  const max = 512 * 1024 * 1024
  const r = await git(['cat-file', '--filters', `${tree}:${path}`], { ...at(repo), maxBytes: max, timeoutMs: 120_000 })
  if (r.code !== 0) throw fail('원래 내용을 읽지 못했어요', r)
  if (r.truncated) throw new Error('파일이 너무 커요.')
  return r.stdout
}

/** Raw blob bytes (no filters), i.e. `git show <tree>:<path>`. */
export async function readBlob(repo: Repo, sha: string): Promise<Buffer> {
  const r = await git(['cat-file', 'blob', sha], { ...at(repo), maxBytes: 512 * 1024 * 1024, timeoutMs: 120_000 })
  if (r.code !== 0) throw fail('원래 내용을 읽지 못했어요', r)
  if (r.truncated) throw new Error('파일이 너무 커요.')
  return r.stdout
}

export const isSha = (s: unknown): s is string => typeof s === 'string' && SHA_RE.test(s)

/** Paths that differ between two trees (no line counts; renames split). */
export async function diffNames(repo: Repo, a: string, b: string): Promise<Set<string>> {
  const r = await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', '--name-only', a, b], { ...at(repo) })
  if (r.code !== 0) throw fail('git diff 실패', r)
  if (r.truncated) throw new Error('git diff 실패: 출력이 너무 길어요')
  return new Set(r.stdout.toString('utf8').split('\0').filter(Boolean))
}

// ---------- HEAD moves during a run (pull / checkout / merge …): read only, HEAD is never changed here ----------

/** git output read in full or an error (a cut output is never used for a decision) */
const whole = (what: string, r: GitResult): GitResult => {
  if (r.code !== 0) throw fail(what, r)
  if (r.truncated) throw new Error(`${what}: 출력이 너무 길어요`)
  return r
}

/** Commit HEAD points at, or null (no commit yet / unreadable). */
export async function headCommit(repo: Repo): Promise<string | null> {
  const r = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { ...at(repo), timeoutMs: 15_000 })
  const sha = out(r)
  return r.code === 0 && SHA_RE.test(sha) ? sha : null
}

/**
 * HEAD for the change check: a commit, NO_HEAD (the repository has no commit yet: HEAD names a branch that does not
 * exist), or throws when it cannot be read (the caller stores HEAD_UNREADABLE / 'unknown').
 */
export async function headState(repo: Repo): Promise<string> {
  const r = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { ...at(repo), timeoutMs: 15_000 })
  const sha = out(r)
  if (r.code === 0 && SHA_RE.test(sha)) return sha
  if (r.code === 1 && !sha) {
    // unborn only when HEAD is a branch name that has no commit
    const ref = await git(['symbolic-ref', '--quiet', 'HEAD'], { ...at(repo), timeoutMs: 15_000 })
    const name = out(ref)
    if (ref.code === 0 && /^refs\/heads\//.test(name)) {
      const has = await git(['rev-parse', '--verify', '--quiet', name], { ...at(repo), timeoutMs: 15_000 })
      if (has.code === 1 && !out(has)) return NO_HEAD
    }
  }
  throw fail('HEAD 를 읽지 못했어요', r)
}

/** `git diff --raw -z` between two trees / commits (full blob ids, renames split). */
export async function diffRaw(repo: Repo, a: string, b: string): Promise<string> {
  if (!isSha(a) || !isSha(b)) throw new Error('잘못된 git 개체')
  const r = await git(['diff', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff', '--no-textconv', a, b], { ...at(repo) })
  return whole('git diff 실패', r).stdout.toString('utf8')
}

/** Paths that differ between two commits / trees (whole output or an error). */
async function changedNames(repo: Repo, a: string, b: string): Promise<string[]> {
  if (!isSha(a) || !isSha(b)) throw new Error('잘못된 git 개체')
  const r = await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', '--name-only', a, b], { ...at(repo) })
  return whole('git diff 실패', r).stdout.toString('utf8').split('\0').filter(Boolean)
}

/** Paths a merge commit made here differs in from every parent (what was solved / edited by hand). */
async function mergeOwnPaths(repo: Repo, sha: string): Promise<string[]> {
  if (!isSha(sha)) throw new Error('잘못된 git 개체')
  const r = await git(['diff-tree', '-r', '--cc', '--no-commit-id', '--name-only', '-z', sha], { ...at(repo), timeoutMs: 30_000 })
  return whole('git diff-tree 실패', r).stdout.toString('utf8').split('\0').filter(Boolean)
}

/** HEAD reflog, newest first, at most max entries (read only). */
export async function headReflog(repo: Repo, max: number): Promise<ReflogEntry[] | null> {
  const r = await git(['log', '--walk-reflogs', '-z', '--date=unix', `--max-count=${max}`, '--format=%H%x09%gd%x09%gs', 'HEAD', '--'], {
    ...at(repo),
    timeoutMs: 30_000
  })
  return parseReflog(whole('git reflog 읽기 실패', r).stdout.toString('utf8'))
}

/** HEAD moves looked at during one run; more = cannot tell */
const MAX_MOVES = 50

export interface HeadMoveResult {
  check: HeadCheck
  /** result commit of the last move that brought changes in ('moved' with such a move only): base of the diff of
   *  mixed paths, so that their diff shows only what the AI changed on top */
  endHead?: string
  excluded: string[]
  mixed: string[]
}

/** raw diff read in full and every record understood, or throws */
async function rawMap(repo: Repo, a: string, b: string): Promise<Map<string, RawSide>> {
  const m = parseRawDiff(await diffRaw(repo, a, b))
  if (!m) throw new Error('git diff 결과를 읽지 못했어요')
  return m
}

/**
 * How HEAD's moves during a run affect its start -> end change list (rule: ./changesCore.ts judgeHeadMove). Every
 * move after sinceMs counts, also when HEAD ends where it started. check 'same' = no move (private snapshot folder,
 * or no commit before and after), 'unknown' = anything could not be read in full or told apart. Never throws.
 */
export async function headMovePaths(
  repo: Repo,
  oldHead: string | null | undefined,
  start: string,
  end: string,
  sinceMs: number
): Promise<HeadMoveResult> {
  const none = (check: HeadCheck): HeadMoveResult => ({ check, excluded: [], mixed: [] })
  if (repo.gitDir) return none('same')
  try {
    if (oldHead === NO_HEAD) return (await headState(repo)) === NO_HEAD ? none('same') : none('unknown')
    if (!isSha(oldHead)) return none('unknown')
    const newHead = await headState(repo)
    if (!isSha(newHead)) return none('unknown')
    // unreadable or empty reflog: the moves cannot be told, even when HEAD ends where it started
    const log = await headReflog(repo, MAX_MOVES + 2)
    if (!log?.length) return none('unknown')
    const moves = movesSince(log, oldHead, newHead, Math.floor(sinceMs / 1000), MAX_MOVES)
    if (!moves) return none('unknown')
    if (!moves.length) return newHead === oldHead ? none('same') : none('unknown')
    const incoming = new Set<string>()
    const local = new Set<string>()
    let base: string | undefined
    for (const m of moves) {
      const paths = await changedNames(repo, m.from, m.to)
      if (m.kind === 'local') for (const p of paths) local.add(p)
      else {
        for (const p of paths) incoming.add(p)
        if (m.kind === 'merge') for (const p of await mergeOwnPaths(repo, m.to)) local.add(p)
        base = m.to
      }
    }
    if (start === end || !incoming.size) return { check: 'moved', endHead: base, excluded: [], mixed: [] }
    const judged = judgeHeadMove(await rawMap(repo, start, end), await rawMap(repo, oldHead, newHead), incoming, local)
    return { check: 'moved', endHead: base, ...judged }
  } catch {
    return none('unknown')
  }
}

/** Which of these repo-relative paths ('/' separated) are ignored by git (untracked + matched by an ignore rule).
 *  null = could not tell (git failed / output cut). */
export async function ignoredPaths(repo: Repo, paths: string[]): Promise<Set<string> | null> {
  if (!paths.length) return new Set()
  // check-ignore takes plain paths (no pathspec magic) and refuses --literal-pathspecs
  const r = await git(['check-ignore', '-z', '--stdin'], { ...at(repo), timeoutMs: 30_000, literal: false, input: paths.join('\0') + '\0' })
  // exit 1 = none of them is ignored
  if ((r.code !== 0 && r.code !== 1) || r.truncated) return null
  return new Set(r.stdout.toString('utf8').split('\0').filter(Boolean))
}

/**
 * Of the files written (absolute or cwd-relative paths), the ones that really lie inside cwd (real paths: a linked /
 * junction folder pointing elsewhere is dropped), are files, and git ignores: '/' separated, relative to cwd.
 * When git cannot tell which are ignored, every such file is returned (the review then still runs). at most max.
 */
export async function ignoredWrites(repo: Repo, cwd: string, written: Iterable<string>, max: number): Promise<string[]> {
  const realCwd = await realpath(cwd).catch(() => null)
  if (!realCwd) return []
  const files: string[] = []
  for (const abs of insideCwd(cwd, written, 500)) {
    const rel = relative(repo.top, abs)
    if (!rel || leavesBase(rel)) continue
    const st = await lstat(abs).catch(() => null)
    if (!st?.isFile()) continue
    const real = await realpath(abs).catch(() => null)
    const rr = real ? relative(realCwd, real) : ''
    // really inside the work folder, and never git's own folder (a link inside may point at the same .git)
    if (!rr || leavesBase(rr) || hasGitSegment(rr)) continue
    files.push(abs)
  }
  if (!files.length) return []
  const rels = files.map((f) => slash(relative(repo.top, f)))
  const ign = await ignoredPaths(repo, rels).catch(() => null)
  return files
    .filter((_, i) => !ign || ign.has(rels[i]))
    .map((f) => slash(relative(cwd, f)))
    .slice(0, max)
}

// ---------- private snapshot folder (work folders that are not git repositories) ----------

/** never snapshotted in a private snapshot folder (the user's own .gitignore files are honored too) */
export const SHADOW_IGNORE_DIRS = ['node_modules', '.git', 'dist', 'out', 'build', '.venv', 'target']
export const SHADOW_MAX_FILES = 20_000
export const SHADOW_MAX_BYTES = 500 * 1024 * 1024

/**
 * Is the folder small enough to snapshot? Walks it (ignored folders and *.log skipped, links not followed) and
 * stops as soon as a limit is passed, so a huge folder costs little.
 */
export async function shadowFits(top: string): Promise<boolean> {
  const skip = new Set(SHADOW_IGNORE_DIRS)
  let files = 0
  let bytes = 0
  const stack = [top]
  while (stack.length) {
    const dir = stack.pop()!
    let list: import('node:fs').Dirent[]
    try {
      list = await readdir(dir, { withFileTypes: true })
    } catch {
      continue // unreadable folder: git skips it too (--ignore-errors)
    }
    for (const d of list) {
      if (d.isSymbolicLink()) continue
      if (d.isDirectory()) {
        if (!skip.has(d.name.toLowerCase())) stack.push(join(dir, d.name))
        continue
      }
      if (!d.isFile() || d.name.toLowerCase().endsWith('.log')) continue
      if (++files > SHADOW_MAX_FILES) return false
      try {
        bytes += (await lstat(join(dir, d.name))).size
      } catch {
        /* gone meanwhile */
      }
      if (bytes > SHADOW_MAX_BYTES) return false
    }
  }
  return true
}

/** Create the private git folder for `top` if needed (idempotent). gitDir is chosen by the caller (app data). */
export async function ensureShadow(top: string, gitDir: string): Promise<Repo> {
  const repo: Repo = { top, gitDir }
  const ready = await lstat(join(gitDir, 'HEAD')).then(
    () => true,
    () => false
  )
  if (!ready) {
    await mkdir(gitDir, { recursive: true })
    const init = await git(['init', '--bare', '--quiet', gitDir], { cwd: gitDir, timeoutMs: 30_000 })
    if (init.code !== 0) throw fail('되돌리기 지점 저장소를 만들지 못했어요', init)
    // store bytes exactly as they are (no line-ending conversion), long paths, no background gc
    for (const [k, v] of [
      ['core.autocrlf', 'false'],
      ['core.safecrlf', 'false'],
      ['core.longpaths', 'true'],
      ['core.ignorecase', 'true'],
      ['gc.auto', '0']
    ]) {
      const c = await git(['config', k, v], { ...at(repo), timeoutMs: 15_000 })
      if (c.code !== 0) throw fail('되돌리기 지점 저장소 설정 실패', c)
    }
    await writeFile(join(gitDir, 'aihub-workfolder.txt'), `${top}\n`, 'utf8').catch(() => undefined)
  }
  // rewritten every time so a changed list applies to old snapshot folders too
  await mkdir(join(gitDir, 'info'), { recursive: true })
  await writeFile(
    join(gitDir, 'info', 'exclude'),
    [...SHADOW_IGNORE_DIRS.map((d) => `${d}/`), '*.log', ''].join('\n'),
    'utf8'
  )
  return repo
}

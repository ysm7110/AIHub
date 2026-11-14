// [cc] Changed files per run (all engines) = 되돌리기 지점: git snapshot at run start / end (./git.ts), file list
// saved in the run log ($.log.changes), trees in cc_run_changes (0009_cc_changes.sql) + refs/aihub/<runId>/start|end.
// Work folders that are not git repositories get a private git folder under <userData>/snapshots/<hash> (0014,
// shadow = 1); nothing is written into the user's folder. Too large folders are not snapshotted (state 'toobig').
// cc:runDiff shows one file's diff. cc:revert restores files (main asks for confirmation):
//   - one run ("이 답변 전으로") or single files of it: back to that run's start snapshot
//   - through ("여기까지 되돌리기"): every file changed by that run and the later runs of the room, each back to how it
//     was before the first of those runs that changed it (so a file the user made in between is never deleted)
// cc:revertUndo puts the last revert of a room back once (cc_revert_undo).
// Only files inside the room's work folder are ever written or deleted (safeTarget).
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import { app, dialog } from 'electron'
import {
  CC_CHANGES_MAX_FILES,
  CC_DIFF_MAX_BYTES,
  type CcFileChange,
  type CcMessage,
  type CcRunChanges,
  type CcRunLog
} from '../../shared/ipc'
import { getDb } from '../storage/db'
import { getMainWindow } from '../windows/mainWindow'
import * as g from './git'
import * as rooms from './rooms'
import type { Run } from './runCore'

/** snapshots kept per room (older ones: refs deleted, row removed; their diffs can't be opened anymore) */
const KEEP_PER_ROOM = 50
const RUN_ID_RE = /^[0-9a-f-]{36}$/i
const MAX_PATH = 4096

interface Row {
  run_id: string
  room_id: string
  repo: string
  start_tree: string
  end_tree: string | null
  created_at: number
  /** 1 = snapshots live in the private git folder of this work folder */
  shadow?: number
}

const empty = (state: CcRunChanges['state'], error?: string): CcRunChanges => ({
  state,
  error,
  files: [],
  total: 0,
  add: 0,
  del: 0
})

const errText = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 300)
const GIT_MISSING = 'git 이 설치되어 있지 않아요. (git-scm.com 에서 설치하면 되돌리기를 쓸 수 있어요)'

/** repos with a revert in progress (no second revert / run start in between) */
const reverting = new Set<string>()
const repoKey = (p: string): string => p.toLowerCase()

/** Private git folder of a work folder that is not a git repository: <userData>/snapshots/<hash of the path>. */
function shadowDir(top: string): string {
  const key = normalize(top).toLowerCase().replace(/[\\/]+$/, '')
  return join(app.getPath('userData'), 'snapshots', createHash('sha256').update(key).digest('hex').slice(0, 32))
}

const repoOf = (r: Pick<Row, 'repo' | 'shadow'>): g.Repo => (r.shadow ? { top: r.repo, gitDir: shadowDir(r.repo) } : { top: r.repo })

/** pushes a new / updated message of a room to the renderer (set by ./index.ts) */
let emitMessage: (roomId: string, m: CcMessage) => void = () => undefined
export function setEmitter(fn: (roomId: string, m: CcMessage) => void): void {
  emitMessage = fn
}

/** Run start (before the CLI is spawned). Never throws: on failure the run just has no change list. */
export async function beginChanges(run: Run, cwd: string): Promise<void> {
  // the folder is about to change: the last revert of this room can no longer be undone safely
  await dropUndo(run.roomId).catch(() => undefined)
  try {
    const top = await g.repoTop(cwd)
    let repo: g.Repo
    if (top) repo = { top }
    else {
      // not a git repository: private snapshot folder, unless the folder is too large
      if (!(await g.shadowFits(cwd))) {
        run.changes = empty('toobig')
        return
      }
      const folder = normalize(cwd)
      repo = await g.ensureShadow(folder, shadowDir(folder))
    }
    const start = await g.snapshotTree(repo)
    getDb()
      .prepare(
        'INSERT OR REPLACE INTO cc_run_changes (run_id, room_id, repo, start_tree, end_tree, created_at, shadow) VALUES (?, ?, ?, ?, NULL, ?, ?)'
      )
      .run(run.runId, run.roomId, repo.top, start, Date.now(), repo.gitDir ? 1 : 0)
    await g.keepRef(repo, g.refName(run.runId, 'start'), start)
    run.snap = { top: repo.top, start, gitDir: repo.gitDir }
  } catch (e) {
    run.changes = e instanceof g.GitMissingError ? empty('nogitbin') : empty('error', errText(e))
  }
}

/** Run end (before the log is saved). Fills run.changes; never throws. */
export async function endChanges(run: Run): Promise<void> {
  const snap = run.snap
  if (!snap) return
  const repo: g.Repo = { top: snap.top, gitDir: snap.gitDir }
  try {
    if (!getDb().prepare('SELECT 1 FROM cc_run_changes WHERE run_id = ?').get(run.runId)) {
      // room deleted mid-run: its refs were already dropped by forgetRoom
      await g.dropRefs(repo, [g.refName(run.runId, 'start')]).catch(() => undefined)
      return
    }
    const end = await g.snapshotTree(repo)
    getDb().prepare('UPDATE cc_run_changes SET end_tree = ? WHERE run_id = ?').run(end, run.runId)
    await g.keepRef(repo, g.refName(run.runId, 'end'), end)
    const all = end === snap.start ? [] : await g.diffFiles(repo, snap.start, end)
    run.changes = {
      state: 'ok',
      files: all.slice(0, CC_CHANGES_MAX_FILES),
      total: all.length,
      add: all.reduce((s, f) => s + f.add, 0),
      del: all.reduce((s, f) => s + f.del, 0)
    }
  } catch (e) {
    run.changes = e instanceof g.GitMissingError ? empty('nogitbin') : empty('error', errText(e))
  }
  void prune(run.roomId)
}

/**
 * A run that was cut off by the app closing (./interrupted.ts), handled at the next start: its start snapshot was
 * saved, the end snapshot never was. The folder as it is now becomes the end snapshot, so the run's files can be
 * seen and reverted like any other run's. (Whatever changed in the folder between the cut and this moment is
 * counted in.) fallback = what to report when the run never got a start snapshot. Never throws.
 */
export async function recoverChanges(roomId: string, runId: string, fallback?: CcRunChanges): Promise<CcRunChanges> {
  let r: Row | undefined
  try {
    r = getDb().prepare('SELECT * FROM cc_run_changes WHERE run_id = ? AND room_id = ?').get(runId, roomId) as Row | undefined
  } catch (e) {
    return empty('error', errText(e))
  }
  if (!r || !g.isSha(r.start_tree)) return fallback ?? empty('error', '되돌리기 지점을 만들기 전에 멈췄어요.')
  const repo = repoOf(r)
  try {
    let end = r.end_tree
    if (!g.isSha(end)) {
      end = await g.snapshotTree(repo)
      getDb().prepare('UPDATE cc_run_changes SET end_tree = ? WHERE run_id = ?').run(end, runId)
      await g.keepRef(repo, g.refName(runId, 'end'), end)
    }
    const all = end === r.start_tree ? [] : await g.diffFiles(repo, r.start_tree, end)
    return {
      state: 'ok',
      files: all.slice(0, CC_CHANGES_MAX_FILES),
      total: all.length,
      add: all.reduce((s, f) => s + f.add, 0),
      del: all.reduce((s, f) => s + f.del, 0)
    }
  } catch (e) {
    return e instanceof g.GitMissingError ? empty('nogitbin') : empty('error', errText(e))
  }
}

/** Keep the newest KEEP_PER_ROOM snapshots of a room. */
async function prune(roomId: string): Promise<void> {
  try {
    const old = getDb()
      .prepare('SELECT * FROM cc_run_changes WHERE room_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?')
      .all(roomId, KEEP_PER_ROOM) as Row[]
    const del = getDb().prepare('DELETE FROM cc_run_changes WHERE run_id = ?')
    for (const r of old) del.run(r.run_id)
    await dropRunRefs(old)
  } catch {
    /* best effort */
  }
}

/** Delete the start/end refs of these runs, one git call per repository. */
async function dropRunRefs(rows: Pick<Row, 'repo' | 'run_id' | 'shadow'>[]): Promise<void> {
  const byRepo = new Map<string, { repo: g.Repo; refs: string[] }>()
  for (const r of rows) {
    const k = `${r.shadow ? 1 : 0}|${repoKey(r.repo)}`
    const e = byRepo.get(k) ?? { repo: repoOf(r), refs: [] }
    e.refs.push(g.refName(r.run_id, 'start'), g.refName(r.run_id, 'end'))
    byRepo.set(k, e)
  }
  for (const { repo, refs } of byRepo.values()) await g.dropRefs(repo, refs).catch(() => undefined)
}

/** Room deletion: the rows go with the room (FK cascade); the refs in the repo are removed here. Call before deleting. */
export function forgetRoom(roomId: string): void {
  let rows: Row[] = []
  try {
    rows = getDb().prepare('SELECT * FROM cc_run_changes WHERE room_id = ?').all(roomId) as Row[]
  } catch {
    return
  }
  void dropRunRefs(rows)
  void dropUndo(roomId, true).catch(() => undefined)
}

// ---------- IPC: diff / revert ----------

export function checkRunId(v: unknown): string {
  if (typeof v !== 'string' || !RUN_ID_RE.test(v)) throw new Error('잘못된 실행 ID')
  return v
}

export function checkPath(v: unknown): string {
  if (typeof v !== 'string' || !v || v.length > MAX_PATH || v.includes('\0')) throw new Error('잘못된 파일 경로')
  return v
}

function rowOf(roomId: string, runId: string): Row {
  const r = getDb().prepare('SELECT * FROM cc_run_changes WHERE run_id = ? AND room_id = ?').get(runId, roomId) as
    | Row
    | undefined
  if (!r) throw new Error('이 실행의 변경 기록이 없어요. (오래된 실행은 정리돼요)')
  if (!r.end_tree || !g.isSha(r.end_tree) || !g.isSha(r.start_tree)) throw new Error('이 실행의 끝 상태가 저장되지 않았어요.')
  return r
}

export async function runDiff(
  roomId: string,
  runId: string,
  path: string
): Promise<{ ok: boolean; text: string; truncated?: boolean; binary?: boolean; error?: string }> {
  try {
    const r = rowOf(roomId, runId)
    const d = await g.diffText(repoOf(r), r.start_tree, r.end_tree!, path, CC_DIFF_MAX_BYTES)
    const binary = /^Binary files /m.test(d.text) && !/^@@/m.test(d.text)
    return { ok: true, text: d.text, truncated: d.truncated, binary }
  } catch (e) {
    return { ok: false, text: '', error: e instanceof g.GitMissingError ? GIT_MISSING : errText(e) }
  }
}

/** true = abs is a path strictly inside root (path.relative ignores case on Windows) */
const inside = (root: string, abs: string): boolean => {
  const rel = relative(root, abs)
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Absolute path of a repo-relative path, refusing anything outside the repo, outside the room's work folder
 * (root), inside .git, or under a link.
 */
async function safeTarget(top: string, path: string, root: string): Promise<string> {
  const abs = resolve(top, path)
  const rel = relative(top, abs)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('작업 폴더 밖의 경로')
  if (!inside(root, abs)) throw new Error('이 방의 작업 폴더 밖에 있는 파일이라 건드리지 않았어요')
  const segs = rel.split(sep)
  if (segs.some((s) => s.toLowerCase() === '.git')) throw new Error('.git 안의 경로')
  // a parent folder that is a symlink / junction could point outside the repo
  let cur = top
  for (const s of segs.slice(0, -1)) {
    cur = join(cur, s)
    try {
      if ((await lstat(cur)).isSymbolicLink()) throw new Error('링크 폴더 안의 파일')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') break
      throw e
    }
  }
  return abs
}

/** Remove now-empty folders from dir up to (not including) top. */
async function pruneDirs(top: string, dir: string): Promise<void> {
  let cur = dir
  while (cur.length > top.length && relative(top, cur) && !relative(top, cur).startsWith('..')) {
    try {
      if ((await readdir(cur)).length) return
      await rmdir(cur)
    } catch {
      return
    }
    cur = dirname(cur)
  }
}

/** Put one file back as it is in `tree`; gone = the file did not exist then (created by a run): delete it. */
async function restoreOne(repo: g.Repo, tree: string, path: string, gone: boolean, root: string): Promise<void> {
  const top = repo.top
  const abs = await safeTarget(top, path, root)
  if (gone) {
    const st = await lstat(abs).catch(() => null)
    if (st) {
      if (st.isDirectory()) throw new Error('파일 자리에 폴더가 있어요')
      await unlink(abs)
    }
    await pruneDirs(top, dirname(abs))
    return
  }
  const ent = await g.treeEntry(repo, tree, path)
  if (!ent) throw new Error('원래 내용을 찾지 못했어요')
  if (ent.mode === '160000') throw new Error('하위 저장소(submodule)는 되돌릴 수 없어요')
  if (ent.mode === '120000') throw new Error('심볼릭 링크는 되돌릴 수 없어요')
  const st = await lstat(abs).catch(() => null)
  // Line endings: the snapshot stores git's normalized content. `git show` (raw) and checkout filters (e.g.
  // core.autocrlf=true -> CRLF) can differ; keep the style the file has now (edit tools keep the original
  // style), and use git's checkout form when the file is gone. The private snapshot folder stores exact bytes.
  const raw = await g.readBlob(repo, ent.sha)
  let data = raw
  if (!repo.gitDir) {
    const filtered = await g.readCheckout(repo, tree, path)
    data = filtered
    if (!raw.equals(filtered) && st?.isFile() && st.size <= 64 * 1024 * 1024) {
      const cur = await readFile(abs).catch(() => null)
      if (cur && !cur.includes(0x0d) && !raw.includes(0x0d)) data = raw
    }
  }
  if (st?.isDirectory()) throw new Error('파일 자리에 폴더가 있어요')
  if (st?.isSymbolicLink()) await unlink(abs)
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, data)
}

/** The run's log message (role 'log', $.log.runId). */
function logMessageOf(roomId: string, runId: string): { id: number; content: string; created_at: number } | null {
  return (
    (getDb()
      .prepare(
        `SELECT id, content, created_at FROM cc_messages
          WHERE room_id = ? AND role = 'log' AND json_valid(content) AND json_extract(content, '$.log.runId') = ?
          ORDER BY id DESC LIMIT 1`
      )
      .get(roomId, runId) as { id: number; content: string; created_at: number } | undefined) ?? null
  )
}

/** Message id of the run's saved log, or null when the run has none. */
export const runLogId = (roomId: string, runId: string): number | null => logMessageOf(roomId, runId)?.id ?? null

/** Paths of a run already marked 되돌림. */
function revertedOf(roomId: string, runId: string): Set<string> {
  const row = logMessageOf(roomId, runId)
  try {
    return new Set(row ? ((JSON.parse(row.content) as { log?: CcRunLog }).log?.changes?.reverted ?? []) : [])
  } catch {
    return new Set()
  }
}

/** Add (or, with remove, take away) reverted paths in the run's log message; the updated message goes to the renderer. */
function markReverted(roomId: string, runId: string, paths: string[], remove = false): void {
  const row = logMessageOf(roomId, runId)
  if (!row) return
  let c: { text?: string; log?: CcRunLog }
  try {
    c = JSON.parse(row.content)
  } catch {
    return
  }
  if (!c.log?.changes) return
  const set = new Set(c.log.changes.reverted ?? [])
  for (const p of paths) remove ? set.delete(p) : set.add(p)
  c.log.changes.reverted = [...set].slice(0, 5000)
  getDb().prepare('UPDATE cc_messages SET content = ? WHERE id = ?').run(JSON.stringify(c), row.id)
  emitMessage(roomId, { id: row.id, roomId, role: 'log', text: '', log: c.log, createdAt: row.created_at })
}

const list = (paths: string[], max = 12): string =>
  paths.slice(0, max).map((p) => `• ${p}`).join('\n') + (paths.length > max ? `\n… 외 ${paths.length - max}개` : '')

const pad = (n: number): string => String(n).padStart(2, '0')
/** "14:05" today, "11/3 14:05" otherwise */
function when(t: number): string {
  const d = new Date(t)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return new Date().toDateString() === d.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

async function ask(opts: Electron.MessageBoxOptions): Promise<number> {
  const win = getMainWindow()
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return response
}

export interface RevertDeps {
  /** true while a run of this room, or any run on the same repository, is in progress */
  busy: (roomId: string, repo: string) => boolean
}

const BUSY = '실행 중에는 되돌릴 수 없어요. 끝나거나 중지한 뒤 해 주세요.'
const NOTE =
  '\n\n작업 폴더의 파일만 바꾸고, git 기록(index · HEAD · stash)은 건드리지 않아요.\n되돌린 바로 뒤에는 [되돌리기 취소]로 한 번 돌려놓을 수 있어요.'

/** one run that changed a file */
interface Touch {
  row: Row
  f: CcFileChange
}
interface Plan {
  path: string
  /** earliest of the runs that changed it: the file goes back to this run's start snapshot */
  first: Touch
  /** latest of the runs that changed it (the file should still look like this run's end snapshot) */
  last: Touch
  /** runs whose logs get the 되돌림 mark for this path */
  runs: string[]
}

type RevertResult = { ok: boolean; cancelled?: boolean; reverted: string[]; skipped: string[]; error?: string }

/**
 * paths given = only these files of the run; through = this run and every later run of the room ("여기까지
 * 되돌리기"); neither = every file of the run ("이 답변 전으로").
 */
export async function revert(
  roomId: string,
  runId: string,
  paths: string[] | undefined,
  through: boolean,
  deps: RevertDeps
): Promise<RevertResult> {
  const none = { reverted: [] as string[], skipped: [] as string[] }
  let r: Row
  try {
    r = rowOf(roomId, runId)
  } catch (e) {
    return { ok: false, ...none, error: errText(e) }
  }
  const root = rooms.getRoom(roomId)?.cwd
  if (!root) return { ok: false, ...none, error: '방을 찾을 수 없어요.' }
  if (deps.busy(roomId, r.repo)) return { ok: false, ...none, error: BUSY }
  if (reverting.has(repoKey(r.repo))) return { ok: false, ...none, error: '다른 되돌리기가 진행 중이에요.' }
  reverting.add(repoKey(r.repo))
  const repo = repoOf(r)
  try {
    // this run and the later runs of the room in the same snapshot store, oldest first
    const rows = (
      getDb()
        .prepare('SELECT * FROM cc_run_changes WHERE room_id = ? AND created_at >= ? ORDER BY created_at, rowid')
        .all(roomId, r.created_at) as Row[]
    ).filter(
      (x) =>
        x.run_id !== r.run_id &&
        repoKey(x.repo) === repoKey(r.repo) &&
        !!x.shadow === !!r.shadow &&
        g.isSha(x.end_tree) &&
        g.isSha(x.start_tree)
    )
    rows.unshift(r)

    const plans = new Map<string, Plan>()
    let own: CcFileChange[] = []
    for (const [i, row] of rows.entries()) {
      const files = await g.diffFiles(repo, row.start_tree, row.end_tree!)
      if (i === 0) own = files
      const done = revertedOf(roomId, row.run_id)
      for (const f of files) {
        if (done.has(f.path)) continue
        const p = plans.get(f.path)
        if (p) {
          p.last = { row, f }
          p.runs.push(row.run_id)
        } else if (through || i === 0) plans.set(f.path, { path: f.path, first: { row, f }, last: { row, f }, runs: [row.run_id] })
      }
    }
    if (paths && !through) {
      const known = new Set(own.map((f) => f.path))
      const bad = paths.find((p) => !known.has(p))
      if (bad) return { ok: false, ...none, error: `이 실행에서 바뀐 파일이 아니에요: ${bad}` }
      const want = new Set(paths)
      for (const k of [...plans.keys()]) if (!want.has(k)) plans.delete(k)
    }
    const targets = [...plans.values()]
    if (!targets.length) return { ok: false, ...none, error: '되돌릴 파일이 없어요. (이미 되돌렸어요)' }

    // the folder as it is now: kept for [되돌리기 취소], and used to see what changed after the runs ended
    const pre = await g.snapshotTree(repo)
    const changedAfter = new Map<string, Set<string>>()
    const edited: Plan[] = []
    for (const p of targets) {
      const end = p.last.row.end_tree!
      let set = changedAfter.get(end)
      if (!set) {
        set = end === pre ? new Set() : await g.diffNames(repo, end, pre)
        changedAfter.set(end, set)
      }
      if (set.has(p.path)) edited.push(p)
    }
    const laterToo = targets.filter((p) => p.last.row.run_id !== r.run_id && p.first.row.run_id === r.run_id)

    const one = targets.length === 1
    const gone = (p: Plan): boolean => p.first.f.status === 'A'
    const nDel = targets.filter(gone).length
    const laterIds = new Set(targets.flatMap((p) => p.runs))
    laterIds.delete(r.run_id)
    const laterRuns = laterIds.size
    const what = through
      ? `이 답변${laterRuns > 0 ? `과 그 뒤 실행 ${laterRuns}개` : ''}에서 바뀐 파일 ${targets.length}개`
      : one
        ? `'${targets[0].path}' 파일`
        : `이 답변에서 바뀐 파일 ${targets.length}개`
    const obj = !through && one ? `${what}을` : `${what}를`
    const counts = `내용 복원 ${targets.length - nDel}개 · 새로 생긴 파일 삭제 ${nDel}개`
    const plan = targets.map((p) => `${p.path}  (${gone(p) ? '새로 생긴 파일 → 삭제' : '실행 전 내용으로 복원'})`)
    const warn: string[] = []
    if (!through && laterToo.length)
      warn.push(`이 중 ${laterToo.length}개는 이후 실행에서도 바뀌었어요. 이후 실행에서 바뀐 내용도 함께 사라져요.`)
    if (edited.length)
      warn.push(`실행이 끝난 뒤에 다시 바뀐 파일이 ${edited.length}개 있어요. 되돌리면 그 뒤에 고친 내용도 사라져요.`)

    let apply = targets
    if (warn.length) {
      const partial = edited.length > 0 && edited.length < targets.length
      const buttons = partial ? ['취소', '다시 바뀐 파일은 빼고 되돌리기', '모두 되돌리기'] : ['취소', '그래도 되돌리기']
      const response = await ask({
        type: 'warning',
        title: through ? '여기까지 되돌리기 경고' : '되돌리기 경고',
        message: `${obj} ${through ? `${when(r.created_at)} 답변 전` : '이 답변 전'} 상태로 되돌리려고 해요.\n${warn.join('\n')}`,
        detail: `${counts}\n${edited.length ? `\n다시 바뀐 파일:\n${list(edited.map((p) => p.path), 8)}\n` : ''}\n${list(plan, 8)}${NOTE}`,
        buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      if (response === 0) return { ok: false, cancelled: true, ...none }
      if (partial && response === 1) apply = targets.filter((p) => !edited.includes(p))
    } else {
      const response = await ask({
        type: 'question',
        title: through ? '여기까지 되돌리기' : '되돌리기',
        message: `${obj} ${through ? `${when(r.created_at)} 답변 전` : '이 답변 전'} 상태로 되돌릴까요?`,
        detail: `${counts}\n\n${list(plan)}${NOTE}`,
        buttons: ['되돌리기', '취소'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      })
      if (response !== 0) return { ok: false, cancelled: true, ...none }
    }
    // a run may have started while the dialog was open
    if (deps.busy(roomId, r.repo)) return { ok: false, ...none, error: BUSY }

    const reverted: string[] = []
    const skipped: string[] = targets.filter((p) => !apply.includes(p)).map((p) => p.path)
    const errors: string[] = []
    const marks: Record<string, string[]> = {}
    for (const p of apply) {
      try {
        await restoreOne(repo, p.first.row.start_tree, p.path, gone(p), root)
        reverted.push(p.path)
        for (const id of p.runs) (marks[id] ??= []).push(p.path)
      } catch (e) {
        skipped.push(p.path)
        errors.push(`${p.path}: ${errText(e)}`)
      }
    }
    if (reverted.length) {
      try {
        for (const [id, ps] of Object.entries(marks)) markReverted(roomId, id, ps)
        const text =
          (through
            ? `↩ 파일 ${reverted.length}개를 ${when(r.created_at)} 답변 전 상태로 되돌렸어요. (그 뒤 실행 ${Object.keys(marks).filter((id) => id !== r.run_id).length}개 포함)`
            : reverted.length === 1
              ? `↩ '${reverted[0]}' 파일을 ${when(r.created_at)} 답변 전 상태로 되돌렸어요.`
              : `↩ 파일 ${reverted.length}개를 ${when(r.created_at)} 답변 전 상태로 되돌렸어요.`) +
          (skipped.length ? ` (${skipped.length}개는 건너뜀)` : '')
        await saveUndo(roomId, r, pre, reverted, marks, text)
      } catch {
        /* room deleted */
      }
    }
    return {
      ok: errors.length === 0,
      reverted,
      skipped,
      error: errors.length ? `되돌리지 못한 파일이 있어요.\n${errors.slice(0, 5).join('\n')}` : undefined
    }
  } catch (e) {
    return { ok: false, ...none, error: e instanceof g.GitMissingError ? GIT_MISSING : errText(e) }
  } finally {
    reverting.delete(repoKey(r.repo))
  }
}

// ---------- 되돌리기 취소 (one level per room) ----------

interface UndoRow {
  room_id: string
  undo_id: string
  repo: string
  shadow: number
  pre_tree: string
  post_tree: string
  paths: string
  marks: string
  message_id: number | null
  created_at: number
}

const undoRef = (roomId: string): string => `refs/aihub/undo/r${roomId}`
const undoRowOf = (roomId: string): UndoRow | null =>
  (getDb().prepare('SELECT * FROM cc_revert_undo WHERE room_id = ?').get(roomId) as UndoRow | undefined) ?? null

/** Forget the room's undo point: its system line loses the button. gone = the room itself is being deleted. */
async function dropUndo(roomId: string, gone = false): Promise<void> {
  const u = undoRowOf(roomId)
  if (!u) return
  getDb().prepare('DELETE FROM cc_revert_undo WHERE room_id = ?').run(roomId)
  if (!gone && u.message_id != null) {
    const m = rooms.clearUndo(u.message_id)
    if (m) emitMessage(roomId, m)
  }
  await g.dropRefs(repoOf(u), [undoRef(roomId)]).catch(() => undefined)
}

/** After a revert: remember the state before it and say what happened in the chat (with the undo button). */
async function saveUndo(
  roomId: string,
  r: Row,
  pre: string,
  paths: string[],
  marks: Record<string, string[]>,
  text: string
): Promise<void> {
  const repo = repoOf(r)
  await dropUndo(roomId).catch(() => undefined)
  let undoId: string | undefined
  try {
    const post = await g.snapshotTree(repo)
    await g.keepRef(repo, undoRef(roomId), pre)
    undoId = randomUUID()
    getDb()
      .prepare(
        `INSERT OR REPLACE INTO cc_revert_undo (room_id, undo_id, repo, shadow, pre_tree, post_tree, paths, marks, message_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(roomId, undoId, r.repo, r.shadow ? 1 : 0, pre, post, JSON.stringify(paths), JSON.stringify(marks), Date.now())
  } catch {
    undoId = undefined // the revert itself worked; it just cannot be undone
  }
  const m = rooms.addMessage(roomId, 'system', text, undefined, undefined, undoId ? { undoId } : {})
  if (undoId) getDb().prepare('UPDATE cc_revert_undo SET message_id = ? WHERE room_id = ?').run(m.id, roomId)
  emitMessage(roomId, m)
}

const strings = (json: string): string[] => {
  try {
    const a = JSON.parse(json)
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export async function undoRevert(
  roomId: string,
  undoId: string,
  deps: RevertDeps
): Promise<{ ok: boolean; cancelled?: boolean; restored: number; error?: string }> {
  const u = undoRowOf(roomId)
  if (!u || u.undo_id !== undoId || !g.isSha(u.pre_tree) || !g.isSha(u.post_tree))
    return { ok: false, restored: 0, error: '이 되돌리기는 더 이상 취소할 수 없어요.' }
  const root = rooms.getRoom(roomId)?.cwd
  if (!root) return { ok: false, restored: 0, error: '방을 찾을 수 없어요.' }
  if (deps.busy(roomId, u.repo)) return { ok: false, restored: 0, error: BUSY }
  if (reverting.has(repoKey(u.repo))) return { ok: false, restored: 0, error: '다른 되돌리기가 진행 중이에요.' }
  reverting.add(repoKey(u.repo))
  const repo = repoOf(u)
  try {
    const paths = strings(u.paths)
    const now = await g.snapshotTree(repo)
    const since = now === u.post_tree ? new Set<string>() : await g.diffNames(repo, u.post_tree, now)
    const edited = paths.filter((p) => since.has(p))
    const response = await ask({
      type: edited.length ? 'warning' : 'question',
      title: '되돌리기 취소',
      message:
        `방금 되돌린 파일 ${paths.length}개를 되돌리기 전 상태로 다시 돌려놓을까요?` +
        (edited.length ? `\n되돌린 뒤에 다시 바뀐 파일이 ${edited.length}개 있어요. 그 내용은 사라져요.` : ''),
      detail: list(edited.length ? edited : paths),
      buttons: edited.length ? ['취소', '그래도 돌려놓기'] : ['돌려놓기', '취소'],
      defaultId: 0,
      cancelId: edited.length ? 0 : 1,
      noLink: true
    })
    if (response !== (edited.length ? 1 : 0)) return { ok: false, cancelled: true, restored: 0 }
    if (deps.busy(roomId, u.repo)) return { ok: false, restored: 0, error: BUSY }

    let restored = 0
    const failed = new Set<string>()
    const errors: string[] = []
    for (const p of paths) {
      try {
        const ent = await g.treeEntry(repo, u.pre_tree, p)
        await restoreOne(repo, u.pre_tree, p, !ent, root)
        restored++
      } catch (e) {
        failed.add(p)
        errors.push(`${p}: ${errText(e)}`)
      }
    }
    try {
      let marks: Record<string, unknown> = {}
      try {
        marks = JSON.parse(u.marks) as Record<string, unknown>
      } catch {
        /* no marks */
      }
      for (const [id, ps] of Object.entries(marks)) {
        if (!RUN_ID_RE.test(id) || !Array.isArray(ps)) continue
        markReverted(roomId, id, ps.filter((x): x is string => typeof x === 'string' && !failed.has(x)), true)
      }
      await dropUndo(roomId)
      if (restored) {
        const m = rooms.addMessage(
          roomId,
          'system',
          `↪ 되돌리기를 취소했어요. 파일 ${restored}개를 되돌리기 전 상태로 돌려놨어요.${failed.size ? ` (${failed.size}개는 실패)` : ''}`
        )
        emitMessage(roomId, m)
      }
    } catch {
      /* room deleted */
    }
    return {
      ok: errors.length === 0,
      restored,
      error: errors.length ? `돌려놓지 못한 파일이 있어요.\n${errors.slice(0, 5).join('\n')}` : undefined
    }
  } catch (e) {
    return { ok: false, restored: 0, error: e instanceof g.GitMissingError ? GIT_MISSING : errText(e) }
  } finally {
    reverting.delete(repoKey(u.repo))
  }
}

/** Is a revert running on this repository? (runs must not start meanwhile) */
export const isReverting = (repoOrCwd: string): boolean => {
  const k = repoKey(repoOrCwd)
  for (const r of reverting) if (k === r || k.startsWith(r.endsWith(sep) ? r : r + sep)) return true
  return false
}

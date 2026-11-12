// [cc] Changed files per run (all engines): git snapshot at run start / end (./git.ts), file list saved in the run
// log ($.log.changes), trees in cc_run_changes (0009_cc_changes.sql) + refs/aihub/<runId>/start|end.
// cc:runDiff shows one file's diff, cc:revert restores files from the start snapshot (main asks for confirmation).
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { dialog } from 'electron'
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

/** repos with a revert in progress (no second revert / run start in between) */
const reverting = new Set<string>()
const repoKey = (p: string): string => p.toLowerCase()

/** Run start (before the CLI is spawned). Never throws: on failure the run just has no change list. */
export async function beginChanges(run: Run, cwd: string): Promise<void> {
  try {
    const top = await g.repoTop(cwd)
    if (!top) {
      run.changes = empty('nogit')
      return
    }
    const start = await g.snapshotTree(top)
    getDb()
      .prepare(
        'INSERT OR REPLACE INTO cc_run_changes (run_id, room_id, repo, start_tree, end_tree, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
      )
      .run(run.runId, run.roomId, top, start, Date.now())
    await g.keepRef(top, g.refName(run.runId, 'start'), start)
    run.snap = { top, start }
  } catch (e) {
    run.changes = e instanceof g.GitMissingError ? empty('nogitbin') : empty('error', errText(e))
  }
}

/** Run end (before the log is saved). Fills run.changes; never throws. */
export async function endChanges(run: Run): Promise<void> {
  const snap = run.snap
  if (!snap) return
  try {
    if (!getDb().prepare('SELECT 1 FROM cc_run_changes WHERE run_id = ?').get(run.runId)) {
      // room deleted mid-run: its refs were already dropped by forgetRoom
      await g.dropRefs(snap.top, [g.refName(run.runId, 'start')]).catch(() => undefined)
      return
    }
    const end = await g.snapshotTree(snap.top)
    getDb().prepare('UPDATE cc_run_changes SET end_tree = ? WHERE run_id = ?').run(end, run.runId)
    await g.keepRef(snap.top, g.refName(run.runId, 'end'), end)
    const all = end === snap.start ? [] : await g.diffFiles(snap.top, snap.start, end)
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
async function dropRunRefs(rows: Pick<Row, 'repo' | 'run_id'>[]): Promise<void> {
  const byRepo = new Map<string, string[]>()
  for (const r of rows) {
    const list = byRepo.get(r.repo) ?? []
    list.push(g.refName(r.run_id, 'start'), g.refName(r.run_id, 'end'))
    byRepo.set(r.repo, list)
  }
  for (const [repo, refs] of byRepo) await g.dropRefs(repo, refs).catch(() => undefined)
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
    const d = await g.diffText(r.repo, r.start_tree, r.end_tree!, path, CC_DIFF_MAX_BYTES)
    const binary = /^Binary files /m.test(d.text) && !/^@@/m.test(d.text)
    return { ok: true, text: d.text, truncated: d.truncated, binary }
  } catch (e) {
    return { ok: false, text: '', error: e instanceof g.GitMissingError ? 'git 이 설치되어 있지 않아요.' : errText(e) }
  }
}

/** Absolute path of a repo-relative path, refusing anything outside the repo, inside .git, or under a link. */
async function safeTarget(top: string, path: string): Promise<string> {
  const abs = resolve(top, path)
  const rel = relative(top, abs)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('작업 폴더 밖의 경로')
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

const exists = async (p: string): Promise<boolean> => {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

/** true = the file was changed again after the run ended (now != end snapshot). */
async function changedSince(top: string, endTree: string, f: CcFileChange): Promise<boolean> {
  const abs = join(top, f.path)
  if (f.status === 'D') return exists(abs)
  const st = await lstat(abs).catch(() => null)
  if (!st || !st.isFile()) return true
  const [now, ent] = await Promise.all([g.hashWorkFile(top, f.path), g.treeEntry(top, endTree, f.path)])
  return !now || !ent || now !== ent.sha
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

async function restoreOne(top: string, startTree: string, f: CcFileChange): Promise<void> {
  const abs = await safeTarget(top, f.path)
  if (f.status === 'A') {
    // created during the run: delete it
    const st = await lstat(abs).catch(() => null)
    if (st) {
      if (st.isDirectory()) throw new Error('파일 자리에 폴더가 있어요')
      await unlink(abs)
    }
    await pruneDirs(top, dirname(abs))
    return
  }
  const ent = await g.treeEntry(top, startTree, f.path)
  if (!ent) throw new Error('원래 내용을 찾지 못했어요')
  if (ent.mode === '160000') throw new Error('하위 저장소(submodule)는 되돌릴 수 없어요')
  if (ent.mode === '120000') throw new Error('심볼릭 링크는 되돌릴 수 없어요')
  const st = await lstat(abs).catch(() => null)
  // Line endings: the snapshot stores git's normalized content. `git show` (raw) and checkout filters (e.g.
  // core.autocrlf=true -> CRLF) can differ; keep the style the file has now (edit tools keep the original
  // style), and use git's checkout form when the file is gone.
  const raw = await g.readBlob(top, ent.sha)
  const filtered = await g.readCheckout(top, startTree, f.path)
  let data = filtered
  if (!raw.equals(filtered) && st?.isFile() && st.size <= 64 * 1024 * 1024) {
    const cur = await readFile(abs).catch(() => null)
    if (cur && !cur.includes(0x0d) && !raw.includes(0x0d)) data = raw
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

/** Remember reverted paths in the log message and return the updated message (for the 'message' event). */
function markReverted(roomId: string, runId: string, paths: string[]): CcMessage | null {
  const row = logMessageOf(roomId, runId)
  if (!row) return null
  let c: { text?: string; log?: CcRunLog }
  try {
    c = JSON.parse(row.content)
  } catch {
    return null
  }
  if (!c.log?.changes) return null
  const set = new Set(c.log.changes.reverted ?? [])
  for (const p of paths) set.add(p)
  c.log.changes.reverted = [...set].slice(0, 5000)
  getDb().prepare('UPDATE cc_messages SET content = ? WHERE id = ?').run(JSON.stringify(c), row.id)
  return { id: row.id, roomId, role: 'log', text: '', log: c.log, createdAt: row.created_at }
}

const list = (paths: string[], max = 12): string =>
  paths.slice(0, max).map((p) => `• ${p}`).join('\n') + (paths.length > max ? `\n… 외 ${paths.length - max}개` : '')

export interface RevertDeps {
  /** true while a run of this room, or any run on the same repository, is in progress */
  busy: (roomId: string, repo: string) => boolean
  /** push the updated log message to the renderer */
  emit: (m: CcMessage) => void
}

export async function revert(
  roomId: string,
  runId: string,
  paths: string[] | undefined,
  deps: RevertDeps
): Promise<{ ok: boolean; cancelled?: boolean; reverted: string[]; skipped: string[]; error?: string }> {
  const none = { reverted: [] as string[], skipped: [] as string[] }
  let r: Row
  try {
    r = rowOf(roomId, runId)
  } catch (e) {
    return { ok: false, ...none, error: errText(e) }
  }
  const BUSY = '실행 중에는 되돌릴 수 없어요. 끝나거나 중지한 뒤 해 주세요.'
  if (deps.busy(roomId, r.repo)) return { ok: false, ...none, error: BUSY }
  if (reverting.has(repoKey(r.repo))) return { ok: false, ...none, error: '다른 되돌리기가 진행 중이에요.' }
  reverting.add(repoKey(r.repo))
  try {
    const files = await g.diffFiles(r.repo, r.start_tree, r.end_tree!)
    const done = new Set(
      ((): string[] => {
        const row = logMessageOf(roomId, runId)
        try {
          return row ? ((JSON.parse(row.content) as { log?: CcRunLog }).log?.changes?.reverted ?? []) : []
        } catch {
          return []
        }
      })()
    )
    let targets = files
    if (paths) {
      const known = new Set(files.map((f) => f.path))
      const bad = paths.find((p) => !known.has(p))
      if (bad) return { ok: false, ...none, error: `이 실행에서 바뀐 파일이 아니에요: ${bad}` }
      const want = new Set(paths)
      targets = files.filter((f) => want.has(f.path))
    }
    targets = targets.filter((f) => !done.has(f.path))
    if (!targets.length) return { ok: false, ...none, error: '되돌릴 파일이 없어요. (이미 되돌렸어요)' }

    const conflicts: CcFileChange[] = []
    for (const f of targets) if (await changedSince(r.repo, r.end_tree!, f)) conflicts.push(f)

    const win = getMainWindow()
    const one = targets.length === 1
    const what = one ? `'${targets[0].path}'` : `이 실행에서 바뀐 파일 ${targets.length}개`
    const plan = targets.map((f) => (f.status === 'A' ? `${f.path}  (새로 생긴 파일 → 삭제)` : `${f.path}  (실행 전 내용으로 복원)`))
    const note = '\n\n작업 폴더의 파일만 바꾸고, git 기록(index · HEAD · stash)은 건드리지 않아요.'
    let apply = targets
    if (conflicts.length) {
      const partial = conflicts.length < targets.length
      const buttons = partial ? ['취소', '다시 바뀐 파일은 빼고 되돌리기', '모두 되돌리기'] : ['취소', '그래도 되돌리기']
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        title: '되돌리기 경고',
        message: `${what}을(를) 되돌리려는데, 실행이 끝난 뒤에 다시 바뀐 파일이 ${conflicts.length}개 있어요.\n되돌리면 그 뒤에 고친 내용도 사라져요.`,
        detail: `다시 바뀐 파일:\n${list(conflicts.map((f) => f.path))}${note}`,
        buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true
      }
      const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
      if (response === 0) return { ok: false, cancelled: true, ...none }
      if (partial && response === 1) apply = targets.filter((f) => !conflicts.includes(f))
    } else {
      const opts: Electron.MessageBoxOptions = {
        type: 'question',
        title: '되돌리기',
        message: `${what}을(를) 이 실행 전 상태로 되돌릴까요?`,
        detail: `${list(plan)}${note}`,
        buttons: ['되돌리기', '취소'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      }
      const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
      if (response !== 0) return { ok: false, cancelled: true, ...none }
    }
    // a run may have started while the dialog was open
    if (deps.busy(roomId, r.repo)) return { ok: false, ...none, error: BUSY }

    const reverted: string[] = []
    const skipped: string[] = targets.filter((f) => !apply.includes(f)).map((f) => f.path)
    const errors: string[] = []
    for (const f of apply) {
      try {
        await restoreOne(r.repo, r.start_tree, f)
        reverted.push(f.path)
      } catch (e) {
        skipped.push(f.path)
        errors.push(`${f.path}: ${errText(e)}`)
      }
    }
    if (reverted.length) {
      try {
        const m = markReverted(roomId, runId, reverted)
        if (m) deps.emit(m)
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
    return { ok: false, ...none, error: e instanceof g.GitMissingError ? 'git 이 설치되어 있지 않아요.' : errText(e) }
  } finally {
    reverting.delete(repoKey(r.repo))
  }
}

/** Is a revert running on this repository? (runs must not start meanwhile) */
export const isReverting = (repoOrCwd: string): boolean => {
  const k = repoKey(repoOrCwd)
  for (const r of reverting) if (k === r || k.startsWith(r.endsWith(sep) ? r : r + sep)) return true
  return false
}

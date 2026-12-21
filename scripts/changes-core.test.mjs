// node scripts/changes-core.test.mjs (Node 22.18+, git on PATH for part 3). No Electron, no AI.
//  1) pure rules of src/main/claudeCode/changesCore.ts (reflog reading, excluded / mixed, stored rows, paths)
//  2) review: skipReason / prompt with left-out, mixed, unsure and files in git-ignored places
//  3) real temporary git repositories: a teammate's commit pulled while the AI works (fast-forward and a merge whose
//     conflict the AI solved), a move that cannot be judged, files in ignored places / behind a junction
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// relative imports inside the sources have no extension; the type-only shared/ipc import is erased
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (/^\.\.?\//.test(id) && !/\.[cm]?[jt]s$/.test(id) && ctx.parentURL?.endsWith('.ts')) {
      try {
        return next(id + '.ts', ctx)
      } catch {
        /* a folder import (shared/ipc): not needed at run time */
      }
    }
    return next(id, ctx)
  }
})
const core = await import('../src/main/claudeCode/changesCore.ts')
const g = await import('../src/main/claudeCode/git.ts')
const rc = await import('../src/main/claudeCode/reviewCore.ts')
hooks.deregister()

let n = 0
const ok = (name, fn) => {
  fn()
  n++
}

// ---------- 1) pure ----------
ok('review scope: 참고 items never reach [반영해 줘]; only notes = 문제 없음', () => {
  const both = rc.parseReview('결과: 확인 필요\n- a.ts: 요청한 버튼이 없음\n- 참고: b.ts 의 기존 삭제 위험')
  assert.equal(both.verdict, 'issues')
  assert.deepEqual(both.items, ['a.ts: 요청한 버튼이 없음'])
  assert.ok(!rc.applyText(rc.mergeReviewConfig(), { ...both, reviewer: 'codex' }).includes('b.ts'))
  const notes = rc.parseReview('결과: 확인 필요\n- **참고:** c.ts 보안 위험')
  assert.equal(notes.verdict, 'ok')
  assert.deepEqual(notes.items, ['c.ts 보안 위험'])
  assert.equal(rc.parseReview('결과: 확인 필요\n- d.ts 문제').verdict, 'issues')
  // many notes first never push the real item out
  const many = rc.parseReview(`결과: 확인 필요\n${Array.from({ length: 12 }, (_, i) => `- 참고: n${i}`).join('\n')}\n- e.ts 진짜 문제`)
  assert.deepEqual(many.items, ['e.ts 진짜 문제'])
  // no bullets: the fallback lines are split the same way
  const bare = rc.parseReview('결과: 확인 필요\n참고: f.ts 범위 밖')
  assert.equal(bare.verdict, 'ok')
  assert.deepEqual(bare.items, ['f.ts 범위 밖'])
})
ok('already reviewed during the run: skipped; Codex CLI by shell detected', () => {
  const base = { engine: 'claude', roomMode: undefined, globalOn: true, ok: true, stopped: false, compact: false, human: true,
    scheduled: false, includeScheduled: true, teamRoom: false, compareRoom: false, reviewFix: false, changesState: 'ok', changedFiles: 2 }
  assert.equal(rc.skipReason(base), null)
  assert.equal(rc.skipReason({ ...base, reviewedDuring: true }), 'reviewed')
  assert.equal(rc.skipReason({ ...base, changedFiles: 0, reviewedDuring: true }), 'no-changes')
  const sh = (command, name = 'Bash') => rc.asksCodexByShell(name, { command })
  assert.ok(sh('cd x && codex exec -m m -s read-only - < q.txt'))
  assert.ok(sh('codex.cmd review --base main', 'PowerShell'))
  assert.ok(sh('"C:/bin/codex.exe" exec -'))
  assert.ok(!sh('codex --version'))
  assert.ok(!sh('grep -n codex src/x.ts'))
  assert.ok(!sh('npm run codex-exec'))
  assert.ok(!sh('echo "codex exec"'))
  assert.ok(!sh('git grep "codex review"'))
  assert.ok(!sh('codex exec --help'))
  assert.ok(!sh('codex exec - < q.txt || true'))
  assert.ok(sh('codex -m gpt exec - < q.txt > /dev/null 2>&1; cat out.txt'))
  assert.ok(sh('& "C:\\Tools\\codex.exe" exec -', 'PowerShell'))
  assert.ok(!rc.asksCodexByShell('Read', { command: 'codex exec' }))
})
ok('diffOrder: documents go after code, order kept, user list merged', () => {
  const cfg = rc.mergeReviewConfig({ diffLast: ['docs/', '.md'] }, { diffLast: 'bad' })
  const files = ['docs/plans/q.txt', 'src/a.ts', 'README.md', 'sub/docs/x.ts', 'src/b.ts'].map((path) => ({ path }))
  assert.deepEqual(rc.diffOrder(files, cfg.diffLast).map((f) => f.path), ['src/a.ts', 'src/b.ts', 'docs/plans/q.txt', 'README.md', 'sub/docs/x.ts'])
  assert.equal(rc.diffOrder(files, []), files)
})
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const Z = '0'.repeat(40)
const raw = (rows) => rows.map(([a, b, st, p]) => `:100644 100644 ${a} ${b} ${st}\0${p}\0`).join('')

ok('parseRawDiff', () => {
  const m = core.parseRawDiff(raw([[A, B, 'M', 'x.txt'], [Z, C, 'A', 'dir/새 파일.txt'], [A, Z, 'D', 'gone']]))
  assert.equal(m.get('dir/새 파일.txt').b, C)
  assert.equal(m.get('dir/새 파일.txt').a, '')
  assert.equal(m.get('gone').b, '')
  assert.deepEqual(m.get('x.txt'), { a: A, b: B, ma: '100644', mb: '100644' })
  assert.equal(core.parseRawDiff('').size, 0)
  // an unreadable record = cannot judge (never a shorter list)
  assert.equal(core.parseRawDiff('garbage\0x\0'), null)
  assert.equal(core.parseRawDiff(raw([[A, B, 'M', 'x']]) + ':100644 100644 zz'), null)
  assert.equal(core.parseRawDiff(`:100644 100644 ${A} ${B} M\0`), null) // path missing
})

ok('judgeHeadMove: excluded only for exact incoming paths; AI-touched or locally committed = mixed', () => {
  const head = core.parseRawDiff(raw([[A, B, 'M', 'pulled.txt'], [Z, C, 'A', 'new.txt'], [A, B, 'M', 'both.txt'], [A, B, 'M', 'mine.txt']]))
  const run = core.parseRawDiff(
    raw([
      [A, B, 'M', 'pulled.txt'], // exactly the pull
      [Z, C, 'A', 'new.txt'], // a file the pull added
      [A, C, 'M', 'both.txt'], // pulled, then edited by the AI (end != new HEAD)
      [A, B, 'M', 'mine.txt'], // pulled and also in a commit made here
      [Z, B, 'A', 'ai.txt'] // the AI only (no incoming move touched it)
    ])
  )
  const incoming = new Set(['pulled.txt', 'new.txt', 'both.txt', 'mine.txt'])
  const j = core.judgeHeadMove(run, head, incoming, new Set(['mine.txt']))
  assert.deepEqual(j.excluded.sort(), ['new.txt', 'pulled.txt'])
  assert.deepEqual(j.mixed.sort(), ['both.txt', 'mine.txt'])
  // an incoming path that is not in old..new any more (brought and taken back) but the run changed: mixed
  assert.deepEqual(core.judgeHeadMove(core.parseRawDiff(raw([[A, B, 'M', 'x']])), new Map(), new Set(['x']), new Set()), { excluded: [], mixed: ['x'] })
  assert.deepEqual(core.judgeHeadMove(run, head, new Set(), new Set()), { excluded: [], mixed: [] })
  // same content, different file mode (e.g. made executable by the AI): not left out
  const h2 = core.parseRawDiff(`:100644 100644 ${A} ${B} M\0m.sh\0`)
  const r2 = core.parseRawDiff(`:100644 100755 ${A} ${B} M\0m.sh\0`)
  assert.deepEqual(core.judgeHeadMove(r2, h2, new Set(['m.sh']), new Set()), { excluded: [], mixed: ['m.sh'] })
})

const S = (c) => c.repeat(40)
ok('reflog: kinds of moves', () => {
  for (const s of ['commit: fix', 'commit (amend): fix', 'commit (initial): x', 'cherry-pick: x', 'revert: Revert "x"'])
    assert.equal(core.moveKind(s), 'local', s)
  assert.equal(core.moveKind("commit (merge): Merge branch 'main'"), 'merge')
  for (const s of ['pull origin main: Fast-forward', "pull: Merge made by the 'ort' strategy.", 'merge origin/main: Fast-forward',
    'checkout: moving from main to dev', 'reset: moving to HEAD~1', 'rebase (finish): returning to refs/heads/main', 'pull --rebase (pick): x'])
    assert.equal(core.moveKind(s), 'incoming', s)
  for (const s of ['', 'custom thing', 'branch: Created from HEAD', 'commitx']) assert.equal(core.moveKind(s), null, s)
})

ok('reflog: moves after the run start (by time), and when it cannot tell', () => {
  const log = (rows) => rows.map(([sha, at, subj]) => `${sha}\tHEAD@{${at}}\t${subj}`).join('\0') + '\0'
  const entries = core.parseReflog(
    log([[S('3'), 120, 'commit: ai'], [S('2'), 110, 'pull origin main: Fast-forward'], [S('1'), 90, 'commit: before'], [S('0'), 80, 'clone']])
  )
  assert.deepEqual(core.movesSince(entries, S('1'), S('3'), 100, 50), [
    { from: S('1'), to: S('2'), kind: 'incoming' },
    { from: S('2'), to: S('3'), kind: 'local' }
  ])
  assert.equal(core.movesSince(entries, S('1'), S('9'), 100, 50), null) // newest entry is not HEAD now
  assert.equal(core.movesSince(entries, S('0'), S('3'), 100, 50), null) // HEAD at the start does not match
  assert.equal(core.movesSince(entries, S('1'), S('3'), 100, 1), null) // too many moves
  assert.equal(core.movesSince(entries, S('1'), S('3'), NaN, 50), null) // no usable start time
  assert.equal(core.movesSince(entries, S('1'), S('3'), 0, 50), null) // the reflog ends inside the run
  assert.deepEqual(core.movesSince(entries, S('3'), S('3'), 200, 50), []) // nothing moved
  assert.deepEqual(core.movesSince([], S('1'), S('1'), 100, 50), [])
  assert.equal(core.movesSince([], S('1'), S('3'), 100, 50), null)
  // round trip: away and back to the start commit inside the run is still seen
  const trip = core.parseReflog(log([[S('1'), 130, 'reset: moving to x'], [S('2'), 120, 'merge origin/main: Fast-forward'], [S('1'), 90, 'commit: before']]))
  assert.deepEqual(core.movesSince(trip, S('1'), S('1'), 100, 50).map((m) => m.kind), ['incoming', 'incoming'])
  const odd = core.parseReflog(log([[S('3'), 120, 'custom thing'], [S('1'), 90, 'commit: x']]))
  assert.equal(core.movesSince(odd, S('1'), S('3'), 100, 50), null) // unknown kind of move
  assert.equal(core.parseReflog('nonsense\tx\0'), null)
  assert.equal(core.parseReflog(`${S('1')}\tHEAD@{abc}\tcommit: x\0`), null) // no time
})

ok('planRevert: a later pull / mixed path is never reverted (A->B, pull B->C, C->D)', () => {
  const none = { state: 'ok', excluded: new Set(), mixed: new Set() }
  const f = (path) => ({ path })
  const rows = [
    { id: 'r1', files: [f('P'), f('Q')], move: none, done: new Set() },
    { id: 'r2', files: [f('P'), f('T')], move: { state: 'ok', excluded: new Set(['P', 'T']), mixed: new Set() }, done: new Set() },
    { id: 'r3', files: [f('P'), f('R')], move: none, done: new Set() }
  ]
  const thr = core.planRevert(rows, true)
  assert.deepEqual([...thr.plans.keys()].sort(), ['Q', 'R'])
  assert.deepEqual([...thr.skipped], ['P'])
  const one = core.planRevert(rows, false)
  assert.deepEqual([...one.plans.keys()], ['Q'])
  assert.deepEqual([...one.skipped], ['P'])
  // mixed in a later run blocks too; a later unknown run: through refused, one run skips its paths
  const unk = { state: 'unknown', excluded: new Set(), mixed: new Set() }
  const rows2 = [rows[0], { id: 'r2', files: [f('Q')], move: unk, done: new Set(), unsurePaths: ['Q'] }]
  assert.equal(core.planRevert(rows2, true).error, 'later')
  assert.deepEqual([...core.planRevert(rows2, false).plans.keys()], ['P'])
  assert.equal(core.planRevert([{ ...rows[0], move: unk }], false).error, 'this')
  const rows3 = [rows[0], { id: 'r2', files: [f('Q')], move: { state: 'ok', excluded: new Set(), mixed: new Set(['Q']) }, done: new Set() }]
  assert.deepEqual([...core.planRevert(rows3, false).plans.keys()], ['P'])
})

ok('stored rows: legacy / ok / unknown (broken JSON is never "nothing")', () => {
  assert.equal(core.readRunMove({ start_head: null, head_check: null }).state, 'legacy')
  assert.equal(core.readRunMove({ start_head: A, head_check: 'same' }).state, 'ok')
  assert.equal(core.readRunMove({ start_head: core.NO_HEAD, head_check: 'same' }).state, 'ok')
  // a start HEAD that could not be read is never "as before"
  assert.equal(core.readRunMove({ start_head: core.HEAD_UNREADABLE, head_check: 'unknown' }).state, 'unknown')
  assert.equal(core.readRunMove({ start_head: '', head_check: 'same' }).state, 'ok')
  assert.equal(core.readRunMove({ start_head: '', head_check: null }).state, 'unknown')
  const m = core.readRunMove({ start_head: A, head_check: 'moved', excluded: '["a"]', mixed: '["b"]' })
  assert.deepEqual([m.state, [...m.excluded], [...m.mixed]], ['ok', ['a'], ['b']])
  for (const bad of [
    { head_check: 'unknown' },
    { head_check: null },
    { head_check: 'moved', excluded: 'not json', mixed: '[]' },
    { head_check: 'moved', excluded: '["a",1]', mixed: '[]' },
    { head_check: 'moved', excluded: '[]', mixed: null },
    { head_check: 'weird', excluded: '[]', mixed: '[]' }
  ]) {
    const r = core.readRunMove({ start_head: A, ...bad })
    assert.equal(r.state, 'unknown', JSON.stringify(bad))
    assert.equal(r.excluded.size, 0)
  }
})

ok('withoutPaths', () => {
  const files = [
    { path: 'a', add: 1, del: 2 },
    { path: 'b', add: 10, del: 0 },
    { path: 'c', add: 3, del: 3 }
  ]
  assert.deepEqual(core.withoutPaths(files, ['b']), { files: [files[0], files[2]], total: 2, add: 4, del: 5 })
  assert.equal(core.withoutPaths(files, []).total, 3)
})

ok("writtenPath / insideCwd ('..abc' is a normal name)", () => {
  assert.equal(core.writtenPath('Write', { file_path: 'C:/w/a.txt' }), 'C:/w/a.txt')
  assert.equal(core.writtenPath('NotebookEdit', { notebook_path: 'n.ipynb' }), 'n.ipynb')
  assert.equal(core.writtenPath('Read', { file_path: 'x' }), '')
  assert.equal(core.writtenPath('Edit', { file_path: 5 }), '')
  assert.equal(core.writtenPath('Edit', { file_path: 'a\0b' }), '')
  const cwd = join(tmpdir(), 'cwd-test')
  const got = core.insideCwd(cwd, ['a.txt', join(cwd, 'b', 'c.txt'), join(cwd, 'A.TXT'), '../out.txt', '..', join(tmpdir(), 'x.txt'), '.git/config', cwd, '..abc', '..b/c.txt'])
  const want = [join(cwd, 'a.txt'), join(cwd, 'b', 'c.txt')]
  if (process.platform !== 'win32') want.push(join(cwd, 'A.TXT'))
  want.push(join(cwd, '..abc'), join(cwd, '..b', 'c.txt'))
  assert.deepEqual(got, want)
  assert.equal(core.leavesBase('..abc'), false)
  assert.equal(core.leavesBase('..'), true)
  assert.equal(core.leavesBase(join('..', 'x')), true)
})

// ---------- 2) review ----------
const trig = (o) => ({
  engine: 'claude',
  roomMode: undefined,
  globalOn: true,
  ok: true,
  stopped: false,
  compact: false,
  human: true,
  scheduled: false,
  includeScheduled: true,
  teamRoom: false,
  compareRoom: false,
  reviewFix: false,
  changesState: 'ok',
  changedFiles: 0,
  ...o
})
ok('skipReason: nothing of the AI left = no review', () => {
  assert.equal(rc.skipReason(trig({ changedFiles: 0 })), 'no-changes')
  assert.equal(rc.skipReason(trig({ changedFiles: 0, untrackedWrites: 0 })), 'no-changes')
  assert.equal(rc.skipReason(trig({ changedFiles: 0, untrackedWrites: 2 })), null)
  assert.equal(rc.skipReason(trig({ changedFiles: 1 })), null)
  assert.equal(rc.skipReason(trig({ changesState: 'toobig', untrackedWrites: 2 })), 'no-changes')
})

ok('buildReviewPrompt: ignored files, pulled / mixed / unsure notes, empty tracked part dropped', () => {
  const cfg = rc.mergeReviewConfig({ untrackedTitle: '무시된 곳에 쓴 파일' })
  const base = { request: '패치 만들어 줘', answer: '만들었어요', files: [], total: 0, add: 0, del: 0, diff: '', workerName: 'Claude Code' }
  const only = rc.buildReviewPrompt(cfg, { ...base, untracked: ['.claude/patches/a.patch'], pulled: 7 })
  assert.match(only, /## 무시된 곳에 쓴 파일\n- \.claude\/patches\/a\.patch/)
  assert.ok(!only.includes('## 바뀐 파일'))
  assert.ok(!only.includes('## 변경 내용'))
  assert.match(only, /내려받은 변경\(git pull 등\) 7개/)
  assert.ok(!only.includes('주의:'))
  const both = rc.buildReviewPrompt(cfg, {
    ...base,
    files: [{ path: 'a.ts', status: 'M', add: 1, del: 0 }],
    total: 1,
    add: 1,
    diff: '```diff\n+x\n```',
    mixed: 1,
    unsure: true
  })
  assert.match(both, /## 바뀐 파일 \(1개, \+1 −0\)/)
  assert.match(both, /그중 1개 파일은 내려받은 변경 위에/)
  assert.match(both, /주의: 작업 중에 git 의 현재 커밋이 바뀌었는데/)
  assert.ok(!both.includes('무시된 곳'))
  assert.ok(!both.includes('git pull 등) '))
  assert.equal(rc.fillCount(rc.REVIEW_DEFAULTS.pulledLine, 7), '작업 중 다른 곳에서 내려받은 변경 7개는 이번 작업에서 뺐어요.')
})

// ---------- 3) real git ----------
let gitOk = true
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
  gitOk = false
}
if (!gitOk) console.log('git 이 없어 임시 저장소 시험은 건너뜀')
else {
  const root = mkdtempSync(join(tmpdir(), 'aihub-pull-'))
  const run = (cwd, ...args) =>
    execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  const tryRun = (cwd, ...args) => {
    try {
      return run(cwd, ...args)
    } catch {
      return null
    }
  }
  const who = (cwd, email) => {
    run(cwd, 'config', 'user.email', email)
    run(cwd, 'config', 'user.name', email.split('@')[0])
    run(cwd, 'config', 'core.autocrlf', 'false')
    run(cwd, 'config', 'pull.rebase', 'false')
  }
  const put = (p, s) => {
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, s)
  }
  /** a fresh origin + teammate clone + my clone with base files */
  const setup = (name) => {
    const dir = join(root, name)
    const origin = join(dir, 'origin.git')
    mkdirSync(dir, { recursive: true })
    run(dir, 'init', '--bare', '-q', origin)
    const mate = join(dir, 'mate')
    const me = join(dir, 'me')
    run(dir, 'clone', '-q', origin, mate)
    who(mate, 'mate@example.com')
    put(join(mate, 'base.txt'), 'base\n')
    put(join(mate, 'conflict.txt'), 'line\n')
    put(join(mate, 'Client', '.gitignore'), '.claude/\n')
    run(mate, 'add', '-A')
    run(mate, 'commit', '-q', '-m', 'base')
    run(mate, 'push', '-q', 'origin', 'HEAD:main')
    run(dir, 'clone', '-q', '-b', 'main', origin, me)
    who(me, 'me@example.com')
    const matePush = (files, msg) => {
      for (const [f, s] of Object.entries(files)) put(join(mate, f), s)
      run(mate, 'add', '-A')
      run(mate, 'commit', '-q', '-m', msg)
      run(mate, 'push', '-q', 'origin', 'HEAD:main')
    }
    return { me, mate, cwd: join(me, 'Client'), repo: { top: me }, matePush }
  }
  /** the run's start (as changes.ts beginChanges). The reflog keeps whole seconds: start in a fresh second so the
   *  setup's own moves are before it. */
  const begin = async (repo) => {
    await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 20))
    const since = Date.now()
    return { since, head: await g.headState(repo), start: await g.snapshotTree(repo) }
  }
  const endOf = async (repo, s) => {
    const end = await g.snapshotTree(repo)
    return { end, m: await g.headMovePaths(repo, s.head, s.start, end, s.since) }
  }
  const moveOf = (s, m) =>
    core.readRunMove({ start_head: s.head, head_check: m.check, excluded: JSON.stringify(m.excluded), mixed: JSON.stringify(m.mixed) })

  try {
    // ---- A: fast-forward pull while the AI works ----
    {
      const t = setup('ff')
      const s = await begin(t.repo)
      put(join(t.cwd, 'ai.txt'), 'ai work\n')
      put(join(t.cwd, '.claude', 'patches', 'fix.patch'), 'patch\n')
      t.matePush({ 'base.txt': 'base by mate\n', 'Client/mate1.txt': 'm1\n', 'Client/mate2.txt': 'm2\n' }, 'teammate work')
      run(t.me, 'pull', '-q', '--ff-only', 'origin', 'main')
      const pulled = run(t.me, 'rev-parse', 'HEAD')
      put(join(t.cwd, 'mate2.txt'), 'm2\nai line\n') // the AI edits a pulled file
      put(join(t.cwd, 'committed.txt'), 'ai commit\n') // and commits a file of its own
      run(t.me, 'add', '--', 'Client/committed.txt')
      run(t.me, 'commit', '-q', '-m', 'ai commit')
      const { end, m } = await endOf(t.repo, s)
      ok('ff pull: pulled-only files excluded, AI-edited pulled file mixed, own commit kept', () => {
        assert.equal(m.check, 'moved')
        assert.deepEqual(m.excluded.sort(), ['Client/mate1.txt', 'base.txt'])
        assert.deepEqual(m.mixed, ['Client/mate2.txt'])
        assert.equal(m.endHead, pulled) // diff base of mixed files = the pull's result, not the AI's later commit
      })
      const all = await g.diffFiles(t.repo, s.start, end)
      const kept = core.withoutPaths(all, m.excluded)
      ok('remaining change list = the AI work (mixed file included)', () =>
        assert.deepEqual(kept.files.map((f) => f.path).sort(), ['Client/ai.txt', 'Client/committed.txt', 'Client/mate2.txt'])
      )
      const d = await g.diffText(t.repo, m.endHead, end, 'Client/mate2.txt', 100000)
      const n2 = (await g.diffFiles(t.repo, m.endHead, end)).find((f) => f.path === 'Client/mate2.txt')
      ok('mixed file diff and line counts from the pull result show only the AI part', () => {
        assert.match(d.text, /^\+ai line$/m)
        assert.doesNotMatch(d.text, /^\+m2$/m)
        assert.deepEqual([n2.add, n2.del], [1, 0])
      })
      const noHead = await g.headMovePaths(t.repo, core.HEAD_UNREADABLE, s.start, end, s.since)
      const shadow = await g.headMovePaths({ ...t.repo, gitDir: join(root, 'x') }, s.head, s.start, end, s.since)
      ok('start HEAD unreadable: unknown; private snapshot folder: same', () => {
        assert.equal(noHead.check, 'unknown')
        assert.equal(shadow.check, 'same')
      })

      // ignored files the AI wrote: '..abc' is fine; links pointing outside or at .git are dropped
      put(join(t.cwd, '.claude', '..abc.txt'), 'x\n')
      const outside = join(root, 'outside')
      put(join(outside, 'leak.txt'), 'secret\n')
      symlinkSync(outside, join(t.cwd, '.claude', 'link'), 'junction')
      symlinkSync(join(t.me, '.git'), join(t.cwd, '.claude', 'gitlink'), 'junction')
      const written = [
        join(t.cwd, '.claude', 'patches', 'fix.patch'),
        'ai.txt',
        join(t.cwd, '.claude', 'missing.patch'),
        join(t.me, 'base.txt'),
        '../../outside.txt',
        '.claude/..abc.txt',
        join(t.cwd, '.claude', 'link', 'leak.txt'),
        join(t.cwd, '.claude', 'gitlink', 'HEAD')
      ]
      const ign = await g.ignoredWrites(t.repo, t.cwd, written, 50)
      const ignTop = await g.ignoredWrites(t.repo, t.me, written, 50) // work folder = repo top: the link's real path is me/.git
      ok('ignored writes: existing, git-ignored, really inside the work folder, never .git', () => {
        assert.deepEqual(ign.sort(), ['.claude/..abc.txt', '.claude/patches/fix.patch'])
        // (relative paths are taken from that folder, so '.claude/..abc.txt' names a missing file there)
        assert.deepEqual(ignTop, ['Client/.claude/patches/fix.patch'])
      })
      ok('HEAD untouched by the checks', () => assert.equal(run(t.me, 'log', '-1', '--format=%s'), 'ai commit'))
    }

    // ---- B: pull makes a merge with a conflict, the AI solves it and commits ("commit (merge)") ----
    {
      const t = setup('merge')
      put(join(t.me, 'conflict.txt'), 'mine\n')
      run(t.me, 'commit', '-q', '-am', 'local before the run')
      const s = await begin(t.repo)
      t.matePush({ 'conflict.txt': 'theirs\n', 'other.txt': 'other\n' }, 'teammate')
      assert.equal(tryRun(t.me, 'pull', '-q', '--no-rebase', 'origin', 'main'), null) // conflict
      put(join(t.me, 'conflict.txt'), 'mine + theirs\n')
      run(t.me, 'add', '--', 'conflict.txt')
      run(t.me, 'commit', '-q', '--no-edit')
      const { m } = await endOf(t.repo, s)
      ok('merge solved by the AI: teammate-only file excluded, the solved file mixed', () => {
        assert.match(run(t.me, 'log', '-g', '-1', '--format=%gs'), /^commit \(merge\)/)
        assert.equal(m.check, 'moved')
        assert.deepEqual(m.excluded, ['other.txt'])
        assert.deepEqual(m.mixed, ['conflict.txt'])
      })
    }

    // ---- C: HEAD goes away and comes back (merge, then reset --soft): still judged, files blocked ----
    {
      const t = setup('roundtrip')
      t.matePush({ 'base.txt': 'z\n', 'trip.txt': 't\n' }, 'teammate')
      run(t.me, 'fetch', '-q', 'origin')
      const s = await begin(t.repo)
      run(t.me, 'merge', '-q', '--ff-only', 'origin/main')
      run(t.me, 'reset', '-q', '--soft', s.head)
      const { m } = await endOf(t.repo, s)
      ok('round trip to the start HEAD: moved, the brought files mixed (never reverted)', () => {
        assert.equal(run(t.me, 'rev-parse', 'HEAD'), s.head)
        assert.equal(m.check, 'moved')
        assert.deepEqual(m.mixed.sort(), ['base.txt', 'trip.txt'])
      })
    }

    // ---- D: cannot tell -> unknown ----
    {
      const t = setup('unknown')
      const s = await begin(t.repo)
      t.matePush({ 'base.txt': 'x\n' }, 'teammate')
      run(t.me, 'fetch', '-q', 'origin')
      run(t.me, 'update-ref', '-m', 'some tool did this', 'HEAD', 'origin/main') // a move named oddly
      run(t.me, 'reset', '-q', '--hard')
      const { m } = await endOf(t.repo, s)
      ok('unknown kind of move: unknown', () => assert.deepEqual(m, { check: 'unknown', excluded: [], mixed: [] }))
    }
    {
      const t = setup('noreflog')
      const s = await begin(t.repo)
      t.matePush({ 'base.txt': 'y\n' }, 'teammate')
      run(t.me, 'reflog', 'expire', '--expire=now', '--all')
      run(t.me, '-c', 'core.logAllRefUpdates=false', 'pull', '-q', '--ff-only', 'origin', 'main')
      const { m } = await endOf(t.repo, s)
      ok('no reflog: unknown', () => assert.equal(m.check, 'unknown'))
    }
    {
      // a repository without any commit: NO_HEAD, and same while it stays so
      const dir = join(root, 'empty')
      mkdirSync(dir)
      run(dir, 'init', '-q')
      const repo = { top: dir }
      const s = await begin(repo)
      put(join(dir, 'a.txt'), 'a\n')
      const { m } = await endOf(repo, s)
      ok('no commit yet: NO_HEAD at the start, same at the end', () => {
        assert.equal(s.head, core.NO_HEAD)
        assert.equal(m.check, 'same')
      })
    }

    // ---- E: "여기까지": run1 A->B (AI commits), run2 pull B->C, run3 C->D: P is never reverted ----
    {
      const t = setup('through')
      const P = 'Client/p.txt'
      const runs = []
      const one = async (work) => {
        const s = await begin(t.repo)
        await work()
        const { end, m } = await endOf(t.repo, s)
        runs.push({ id: `r${runs.length + 1}`, files: await g.diffFiles(t.repo, s.start, end), move: moveOf(s, m), done: new Set() })
      }
      await one(async () => {
        put(join(t.me, P), 'B\n')
        put(join(t.cwd, 'q.txt'), 'q\n')
        run(t.me, 'add', '--', P)
        run(t.me, 'commit', '-q', '-m', 'ai B')
        run(t.me, 'push', '-q', 'origin', 'HEAD:main')
      })
      run(t.mate, 'pull', '-q', '--ff-only', 'origin', 'main')
      t.matePush({ [P]: 'C\n' }, 'teammate C')
      await one(async () => run(t.me, 'pull', '-q', '--ff-only', 'origin', 'main'))
      await one(async () => put(join(t.me, P), 'D\n'))
      ok('through revert scenario: P excluded in run2, skipped in run1 and through', () => {
        assert.deepEqual([...runs[1].move.excluded], [P])
        const thr = core.planRevert(runs, true)
        assert.deepEqual([...thr.skipped], [P])
        assert.deepEqual([...thr.plans.keys()], ['Client/q.txt'])
        const only = core.planRevert(runs, false)
        assert.ok(!only.plans.has(P))
        assert.ok(only.skipped.has(P))
      })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log(`changes-core: ${n} checks passed`)

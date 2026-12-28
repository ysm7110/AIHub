// 방 휴지통 (앱·AI 없이, 진짜 마이그레이션·방 저장·예약·대기줄·끊긴 작업, 가짜 실행기): node scripts/room-trash.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const noop = () => {}
const immediate = () => new Promise((r) => setImmediate(r))
let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

const hooks = registerHooks({
  resolve: (id, ctx, next) => {
    if (!id.startsWith('.') || /\.[a-z]+$/i.test(id)) return next(id, ctx)
    try {
      return next(`${id}.ts`, ctx)
    } catch {
      return next(`${id}/index.ts`, ctx)
    }
  }
})
const real = async (p) => ({ ...(await import(`../src/${p}.ts`)) })
const pure = {}
for (const p of ['trashCore', 'rules', 'reviewCore', 'unityCheckCore', 'helperMoveCore', 'board', 'cacheWarnCore']) pure[p] = await real(`main/claudeCode/${p}`)
pure.collabCore = await real('main/codex/collabCore')
pure.folder = await real('main/extTools/folder')
pure.ipc = await real('shared/ipc/cc')
hooks.deregister()

// ---------- 저장소 ----------
const db = new DatabaseSync(':memory:')
db.exec('PRAGMA foreign_keys = ON')
db.transaction = (f) => (...a) => {
  db.exec('SAVEPOINT t')
  try {
    const out = f(...a)
    db.exec('RELEASE t')
    return out
  } catch (e) {
    db.exec('ROLLBACK TO t; RELEASE t')
    throw e
  }
}
const SQL = join(root, 'src/main/storage/migrations')
for (const f of readdirSync(SQL).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(join(SQL, f), 'utf8'))
const get = (sql, ...a) => db.prepare(sql).get(...a)

// ---------- 가짜 바깥 ----------
const userData = mkdtempSync(join(tmpdir(), 'aihub-trash-'))
const userFile = join(userData, 'room-trash.user.json')
const sent = []
const handlers = new Map()
const listeners = new Map()
const calls = []
const log = (name) => (...a) => void calls.push([name, a[0]])
const starts = []
let duringStart = noop
let recompiled = 0
const m = {
  ...pure,
  electron: { app: { getPath: () => userData, on: noop, once: noop } },
  db: { getDb: () => db },
  events: { hubEvents: { on: (k, f) => (listeners.set(k, [...(listeners.get(k) ?? []), f]), noop), emit: (k, v) => (listeners.get(k) ?? []).forEach((f) => f(v)) } },
  mainWindow: { getMainWindow: () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true, webContents: { send: (_c, v) => sent.push(v) } }) },
  handle: { handle: (c, f) => handlers.set(c, f) },
  models: { supportedEffort: (_r, effort) => ({ effort }), idLabel: (_e, x) => x },
  settings: { settings: () => ({ get: () => ({}) }) },
  limits: { getLimits: () => ({}), deferEnabled: () => false },
  commands: { listCommands: () => [] },
  exe: { agyAllowed: () => true },
  attachments: { forgetRoom: log('attachments') },
  tokenSaver: { cacheWarnConfig: () => pure.cacheWarnCore.cleanCacheWarnConfig({}, {}) },
  unity: { userPath: () => join(userData, 'unity.user.json'), config: () => ({}), detectCwd: () => ({ isUnity: true, projectPath: 'C:/p' }), findExe: async () => 'unity', unityActivity: () => ({}), editorStatus: async () => ({ state: 'ready' }), editorRecompile: async () => (recompiled++, { outcome: 'ok' }) },
  review: { stopReview: log('review') },
  extTools: { extProjectChanged: log('ext') },
  genImages: { forgetComposedSoon: log('pictures') },
  changes: {
    refsOfRoom: (id) => {
      const { n } = get('SELECT COUNT(*) AS n FROM cc_run_changes WHERE room_id = ?', id)
      return () => calls.push(['changes', id, n, has(id)])
    }, runLogId: () => null, recoverChanges: async () => ({ state: 'ok', files: [], total: 0, add: 0, del: 0 }) }
}
function load(file) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, (name) => {
    if (name.startsWith('node:')) return require(name)
    if (name.endsWith('.json')) return JSON.parse(readFileSync(join(root, 'config', name.split('/').at(-1)), 'utf8'))
    const mod = m[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  })
  return exports
}
mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
m.store = load('extTools/store')
const rooms = (m.rooms = load('claudeCode/rooms'))
m.runMarks = load('claudeCode/runMarks')
const core = (m.runCore = load('claudeCode/runCore'))
const { runs } = core
m.runner = {
  startRun: async (id, text, _att, opts = {}) => {
    if (runs.has(id) || !rooms.getRoom(id)) return { ok: false, error: '못 시작' }
    const run = core.newRun(id, 'claude', 'edit', !!opts.scheduled)
    runs.set(id, run)
    starts.push([id, text])
    await duringStart(id)
    if (run.stopping) return runs.delete(id), { ok: false, error: '중지했어요.' }
    m.runMarks.beginMark(run, text, false)
    return { ok: true, runId: run.runId }
  },
  killRun: (id) => {
    calls.push(['kill', id])
    if (runs.has(id)) runs.get(id).stopping = true
  }
}
m.interrupted = load('claudeCode/interrupted')
const midrun = (m.midrun = load('claudeCode/midrun'))
const schedules = (m.schedules = load('claudeCode/schedules'))
const daily = load('claudeCode/daily')
const cacheWarn = load('claudeCode/cacheWarn')
cacheWarn.registerCacheWarnIpc()
m.cacheWarn = { forgetCacheWarn: (id) => (calls.push(['cacheWarn', id]), cacheWarn.forgetCacheWarn(id)) }
m.unityCheck = load('claudeCode/unityCheck')
m.unityCheck.registerUnityCheckIpc()
const trash = load('claudeCode/trash')
trash.registerTrashIpc()
schedules.initScheduler()

const make = (name = '방', extra = {}, team = null) => rooms.createRoom({ name, cwd: 'C:\\일\\게임', model: 'default', permission: 'edit', engine: 'claude', ...extra }, team)
const list = (engine = 'claude') => handlers.get('cc:trashList')({ engine })
const restore = (id) => handlers.get('cc:trashRestore')({ id })
const purge = (id) => handlers.get('cc:trashPurge')({ id })
const has = (id) => !!get('SELECT 1 FROM cc_rooms WHERE id = ?', id)
const end = async (id) => {
  await core.endRun(runs.get(id))
  await immediate()
}
const events = (type) => sent.splice(0).filter((e) => e.type === type)
const tick = async () => {
  mock.timers.tick(30_000)
  for (let i = 0; i < 5; i++) await immediate()
}
const due = (id) => db.prepare('UPDATE cc_schedules SET next_run_at = ? WHERE room_id = ? AND enabled = 1').run(Date.now() - 1, id)
const daySchedule = (roomId, prompt = '아침 일') => schedules.saveSchedule({ roomId, prompt, rule: { type: 'interval', hours: 1 }, enabled: true })

await test('설정: 없으면 기본, 깨졌거나 이상한 기간이면 저절로 지우지 않음, 문구는 아는 키만', () => {
  const { mergeTrashConfig } = pure.trashCore
  const d = JSON.parse(readFileSync(join(root, 'config/room-trash.default.json'), 'utf8'))
  assert.deepEqual(Object.keys(d.text), ['menu', 'title', 'empty', 'purgeIn', 'purgeSoon', 'restore', 'purge', 'moveButton', 'moveConfirm', 'moveConfirmForever', 'purgeConfirm', 'restored', 'restoredSchedules', 'stopping'])
  assert.equal(mergeTrashConfig(d, undefined).keepDays, 30)
  for (const bad of [null, [], { keepDays: '60' }, { keepDays: -1 }, { keepDays: 1.5 }, { keepDays: 99999 }]) {
    const c = mergeTrashConfig(d, bad)
    assert.equal(c.keepDays, 0)
    assert.match(c.error, /room-trash\.user\.json/)
  }
  for (const good of [undefined, {}, { keepDays: 0 }, { keepDays: 60 }]) assert.equal(mergeTrashConfig(d, good).error, undefined)
  assert.equal(mergeTrashConfig(d, { keepDays: 7 }).keepDays, 7)
  const t = mergeTrashConfig(d, { text: { menu: '버린 방', title: ' ', x: '1', empty: 3 } })
  assert.deepEqual([t.keepDays, t.text.menu, t.text.title, t.text.x, t.text.empty], [30, '버린 방', '휴지통', undefined, d.text.empty])
})

await test('옮기면 어디에도 안 나오고, 목록에는 마지막 폴더 이름만, 쓴 양은 계속 셈', () => {
  const r = make('찾을 방')
  rooms.addMessage(r.id, 'user', '파란고래 이야기')
  rooms.addLogMessage(r.id, { runId: 'x', startedAt: 1, durationMs: 1, outcome: 'ok', tokensIn: 100, tokensOut: 5, entries: [] })
  rooms.setCompareGroup(r.id, 'g')
  rooms.setSessionId(r.id, 'sess')
  db.prepare("INSERT INTO ext_calls (at, room_id, run_id, ai, server_id, project, tool, kind, decision, outcome, reason, ms) VALUES (1, ?, 'x', 'claude', 'unity', 'p', 't', 'read', 'auto', 'ok', '', 1)").run(r.id)
  const day = daily.dailyDays('claude')[0].date
  const seen = () => [
    !!rooms.getRoom(r.id), rooms.listRooms().length, rooms.listRooms('claude').length, rooms.searchMessages('claude', '파란고래').length, rooms.searchMessages('claude', '고래').length,
    rooms.compareRooms('g').length, rooms.isRoomFolder(r.cwd), m.store.recentCalls('unity', 'p', 'p', 9).length,
    daily.dailyDays(undefined).length, daily.dailySummary(day, undefined).rooms.length, daily.dailySummary(day, 'claude').rooms.length
  ]
  const before = seen()
  assert.deepEqual(before, [true, 1, 1, 1, 1, 1, true, 1, 1, 1, 1])
  sent.length = 0
  trash.moveToTrash(r.id)
  assert.deepEqual(seen(), [false, 0, 0, 0, 0, 0, false, 0, 0, 0, 0])
  assert.equal(rooms.usageSummary('claude').total.in, 100)
  assert.equal(rooms.sessionIdOf(r.id), 'sess')
  assert.equal(rooms.roomExists(r.id), true)
  assert.ok(sent.some((e) => e.type === 'room' && e.roomId === r.id && e.room === null))
  assert.equal(events('trash').length, 1)
  const l = list()
  assert.deepEqual(Object.keys(l.rooms[0]).sort(), ['deletedAt', 'folder', 'id', 'name', 'purgeAt', 'stopping'])
  assert.deepEqual([l.rooms[0].name, l.rooms[0].folder, l.rooms[0].stopping, l.keepDays], ['찾을 방', '게임', false, 30])
  assert.equal(l.rooms[0].purgeAt - l.rooms[0].deletedAt, 30 * 86_400_000)
  assert.ok(!JSON.stringify(l).includes('C:'))
  assert.equal(list('codex').rooms.length, 0)
  const at = l.rooms[0].deletedAt
  trash.moveToTrash(r.id) // 두 번 눌러도 그대로
  assert.equal(list().rooms[0].deletedAt, at)
  assert.deepEqual(restore(r.id), { ok: true })
  assert.deepEqual(seen(), before)
  assert.deepEqual(['room', 'schedules', 'trash'].map((t) => sent.some((e) => e.type === t && (t !== 'room' || e.room?.id === r.id))), [true, true, true])
  assert.equal(rooms.getRoom(r.id).sessionId, 'sess')
  trash.moveToTrash(r.id)
  purge(r.id)
})

await test('휴지통에 있는 방만 되살리거나 지움, 회의 참가 방·이상한 id 는 거절', () => {
  const r = make()
  assert.equal(restore(r.id).ok, false)
  assert.equal(purge(r.id).ok, false)
  assert.equal(purge('none').ok, false)
  assert.ok(has(r.id))
  db.exec("INSERT INTO cc_teams (id, name, cwd, created_at, updated_at) VALUES ('T', '회의', 'C:/x', 1, 1)")
  const t = make('참가', {}, 'T')
  trash.moveToTrash(t.id)
  assert.ok(rooms.getRoom(t.id))
  db.prepare('UPDATE cc_rooms SET deleted_at = 1 WHERE id = ?').run(t.id)
  assert.deepEqual([restore(t.id).ok, purge(t.id).ok, list().rooms.length], [false, false, 0])
  for (const bad of ['../x', undefined, 5]) assert.throws(() => purge(bad))
  for (const engine of [undefined, null, '', 'x', ['claude']]) assert.throws(() => list(engine === undefined ? null : engine))
  assert.throws(() => handlers.get('cc:trashList')(undefined))
  rooms.deleteRoom(r.id)
  db.exec("DELETE FROM cc_teams WHERE id = 'T'")
})

await test('실행 중인 방: 멈추고, 끝나기 전에는 셋 다 막힘, 늦은 답은 남고, 끝나면 화면에 알림', async () => {
  const r = make('일하는 방')
  await midrun.sendMessage(r.id, '일해 줘', null, undefined)
  await midrun.sendMessage(r.id, '다음 일', null, 'queue')
  assert.ok(get('SELECT 1 FROM cc_queue WHERE room_id = ?', r.id))
  const run = runs.get(r.id)
  calls.length = 0
  trash.moveToTrash(r.id)
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['attachments', 'cacheWarn', 'ext', 'kill', 'review'])
  assert.equal(get('SELECT 1 FROM cc_queue WHERE room_id = ?', r.id), undefined)
  assert.equal(list().rooms[0].stopping, true)
  const text = list().text.stopping
  assert.deepEqual([restore(r.id), purge(r.id)], [{ ok: false, error: text }, { ok: false, error: text }])
  db.prepare('UPDATE cc_rooms SET deleted_at = 1 WHERE id = ?').run(r.id)
  trash.initTrash() // 기간이 지났어도 건너뜀
  trash.disposeTrash()
  assert.ok(has(r.id))
  run.live = '늦은 답'
  rooms.setSessionId(r.id, 'late')
  sent.length = 0
  await end(r.id)
  assert.equal(events('trash').length, 1)
  assert.equal(starts.filter(([id]) => id === r.id).length, 1) // 기다리던 메시지는 시작되지 않음
  assert.equal(list().rooms[0].stopping, false)
  assert.deepEqual(restore(r.id), { ok: true })
  const msgs = rooms.listMessages(r.id)
  assert.equal(msgs.at(-2).text, '늦은 답')
  assert.equal(msgs.at(-1).log.sessionId, 'late')
  assert.deepEqual(midrun.queueSnapshot(r.id), { queue: [], queueHold: null })
  assert.equal(get('SELECT 1 FROM cc_run_marks WHERE room_id = ?', r.id), undefined)
  rooms.deleteRoom(r.id)
})

await test('예약: 꺼지고 다음 시각도 비움, 휴지통에서도 되살린 뒤에도 저절로 안 돎, 기록은 되살리면 다시 보임', async () => {
  const r = make('예약 방')
  const s = daySchedule(r.id)
  due(r.id)
  starts.length = 0
  await tick()
  assert.equal(starts.length, 1) // 평소에는 실행됨
  assert.equal(schedules.scheduleRuns()[0].status, 'running')
  due(r.id)
  sent.length = 0
  trash.moveToTrash(r.id)
  assert.deepEqual(events('schedules').at(-1).schedules, [])
  assert.deepEqual([schedules.listSchedules(), schedules.listSchedules(r.id), schedules.getSchedule(s.id), schedules.scheduleRuns(), schedules.scheduleRuns(s.id)], [[], [], null, [], []])
  assert.equal(schedules.usedToday(), 1)
  await end(r.id)
  await tick()
  assert.equal(starts.length, 1)
  assert.deepEqual(restore(r.id), { ok: true, schedulesOff: true })
  await tick()
  assert.equal(starts.length, 1)
  const back = schedules.getSchedule(s.id)
  assert.deepEqual([back.enabled, back.nextRunAt, back.lastStatus], [false, null, 'stopped'])
  assert.equal(schedules.scheduleRuns(s.id)[0].status, 'stopped')
  rooms.deleteRoom(r.id)
})

await test('앞 예약이 시작되는 사이에 옮긴 방의 예약은 실행도, 다시 켜지지도 않음', async () => {
  const a = make('먼저')
  const b = make('나중')
  const c = make('시작하던 방')
  daySchedule(a.id)
  const sb = daySchedule(b.id)
  db.prepare('UPDATE cc_schedules SET next_run_at = 1 WHERE room_id = ?').run(a.id)
  db.prepare('UPDATE cc_schedules SET next_run_at = 2 WHERE room_id = ?').run(b.id)
  starts.length = 0
  duringStart = async (id) => {
    if (id !== a.id) return
    trash.moveToTrash(b.id)
    restore(b.id)
  }
  await tick()
  assert.deepEqual(starts.map((x) => x[0]), [a.id])
  assert.deepEqual([schedules.getSchedule(sb.id).enabled, schedules.getSchedule(sb.id).nextRunAt], [false, null])
  // 준비하던 중에 옮기면 시작하지 않고, 멈춤이 풀린 것도 알림
  duringStart = async (id) => id === c.id && trash.moveToTrash(id)
  sent.length = 0
  assert.equal((await midrun.sendMessage(c.id, '일', null, undefined)).ok, false)
  assert.equal(events('trash').length, 2)
  assert.equal(list().rooms[0].stopping, false)
  duringStart = noop
  await end(a.id)
  for (const x of [a, b, c]) rooms.deleteRoom(x.id)
})

await test('멈추는 중에 앱이 꺼진 방: 다시 켜고 되살려도 끊긴 작업 안내가 없고, 돌던 도구 줄은 닫힘', () => {
  const r = make('꺼진 방')
  rooms.addMessage(r.id, 'tool', '', { name: 'Bash', status: 'running' })
  trash.moveToTrash(r.id)
  db.prepare("INSERT INTO cc_run_marks (run_id, room_id, state, reason, started_at, beat_at) VALUES ('m', ?, 'interrupted', 'quit', 1, 1)").run(r.id)
  m.interrupted.initInterrupted()
  assert.equal(m.interrupted.interruptedOf(r.id), null)
  restore(r.id)
  m.interrupted.initInterrupted()
  assert.equal(m.interrupted.interruptedOf(r.id), null)
  assert.equal(rooms.listMessages(r.id)[0].tool.status, 'error')
  rooms.deleteRoom(r.id)
})

await test('섹션: 원래 섹션으로 돌아오고, 섹션을 지우면 섹션 없음(화면에 알리는 목록에서는 뺌)', () => {
  const s = rooms.createSection('claude', '일')
  const r = make('안', { sectionId: s.id })
  const o = make('옆', { sectionId: s.id })
  trash.moveToTrash(r.id)
  restore(r.id)
  assert.equal(rooms.getRoom(r.id).sectionId, s.id)
  trash.moveToTrash(r.id)
  assert.deepEqual(rooms.deleteSection(s.id), [o.id])
  restore(r.id)
  assert.equal(rooms.getRoom(r.id).sectionId, null)
  rooms.deleteRoom(r.id)
  rooms.deleteRoom(o.id)
})

await test('완전히 지우기: 되돌리기 지점은 이때만, 줄이 지워지기 전에. 기간이 지난 방만 저절로', () => {
  const mk = (days) => {
    const r = make(`${days}일`)
    rooms.addMessage(r.id, 'user', '말')
    db.prepare("INSERT INTO cc_run_changes (run_id, room_id, repo, start_tree, created_at) VALUES (?, ?, 'C:/x', 'a', 1)").run(`c${days}`, r.id)
    calls.length = 0
    trash.moveToTrash(r.id)
    assert.ok(!calls.some((c) => c[0] === 'changes'))
    db.prepare('UPDATE cc_rooms SET deleted_at = ? WHERE id = ?').run(Date.now() - days * 86_400_000, r.id)
    return r.id
  }
  const [old, young] = [mk(31), mk(29)]
  const open = make('쓰는 방')
  const clean = () => (trash.initTrash(), trash.disposeTrash())
  writeFileSync(userFile, '{ 깨짐')
  clean()
  writeFileSync(userFile, '{ "keepDays": 0 }')
  clean()
  assert.ok(has(old))
  assert.equal(list().rooms[0].purgeAt, null)
  assert.equal('configError' in list(), false) // 사람이 고른 0 은 오류가 아님
  for (const text of ['{ 깨짐', '{ "keepDays": "1" }']) {
    writeFileSync(userFile, text)
    const l = list()
    assert.ok(l.configError)
    assert.ok(!l.configError.includes(userData))
    assert.deepEqual([l.rooms.length, l.rooms[0].purgeAt], [2, null]) // 목록은 그대로 보임
    clean()
  }
  rmSync(userFile)
  mkdirSync(userFile) // 있는데 읽을 수 없음
  assert.ok(list().configError)
  trash.moveToTrash(open.id)
  assert.deepEqual(restore(open.id), { ok: true }) // 되살리기는 막히지 않음
  rmSync(userFile, { recursive: true })
  assert.ok(has(old))
  calls.length = 0
  clean()
  assert.deepEqual([has(old), has(young), has(open.id)], [false, true, true])
  assert.deepEqual(calls, [['changes', old, 1, false], ['pictures', undefined]]) // 줄이 지워진 뒤에
  assert.equal(get('SELECT COUNT(*) AS n FROM cc_messages WHERE room_id = ?', old).n, 0)
  trash.initTrash() // 켜 둔 채 하루가 지나면 다시 봄
  db.prepare('UPDATE cc_rooms SET deleted_at = 1 WHERE id = ?').run(young)
  mock.timers.tick(86_400_000)
  trash.disposeTrash()
  assert.equal(has(young), false)
})

await test('정리 하나가 실패해도 실행은 반드시 멈추고 나머지 정리도 됨', async () => {
  const r = make('실패')
  daySchedule(r.id)
  due(r.id)
  await tick()
  const run = runs.get(r.id)
  db.exec("CREATE TRIGGER bad BEFORE UPDATE ON cc_schedule_runs BEGIN SELECT RAISE(ABORT, '쓰기 오류'); END")
  const err = mock.method(console, 'error', noop)
  calls.length = 0
  trash.moveToTrash(r.id)
  err.mock.restore()
  db.exec('DROP TRIGGER bad')
  assert.equal(run.stopping, true)
  assert.equal(calls[0][0], 'kill')
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['attachments', 'cacheWarn', 'ext', 'kill', 'review'])
  assert.equal(rooms.getRoom(r.id), null)
  assert.equal(get('SELECT status FROM cc_schedule_runs WHERE room_id = ?', r.id).status, 'running')
  await end(r.id) // 끝날 때 다시 적음
  assert.deepEqual(restore(r.id), { ok: true, schedulesOff: true })
  const [s] = schedules.listSchedules(r.id)
  assert.deepEqual([s.enabled, s.nextRunAt, s.lastStatus, schedules.scheduleRuns(s.id)[0].status], [false, null, 'stopped', 'stopped'])
  starts.length = 0
  await tick()
  assert.equal(starts.length, 0)
  rooms.deleteRoom(r.id)
})

await test('예약 기록 둘은 함께 적히거나 함께 안 적힘', async () => {
  const r = make('반쪽')
  daySchedule(r.id)
  due(r.id)
  await tick()
  db.exec("CREATE TRIGGER bad BEFORE UPDATE OF last_status ON cc_schedules BEGIN SELECT RAISE(ABORT, '쓰기 오류'); END")
  assert.throws(() => schedules.forgetRoomRuns(r.id))
  db.exec('DROP TRIGGER bad')
  assert.equal(get('SELECT status FROM cc_schedule_runs WHERE room_id = ?', r.id).status, 'running')
  schedules.forgetRoomRuns(r.id)
  assert.equal(get('SELECT status FROM cc_schedule_runs WHERE room_id = ?', r.id).status, 'stopped')
  await end(r.id)
  rooms.deleteRoom(r.id)
})

await test('여러 방을 저절로 비워도 그림 정리와 목록 알림은 한 번, 지운 것이 없으면 없음', () => {
  const clean = () => (trash.initTrash(), trash.disposeTrash())
  const ids = [1, 2, 3].map((i) => make(`${i}`).id)
  for (const id of ids) trash.moveToTrash(id)
  db.exec('UPDATE cc_rooms SET deleted_at = 1 WHERE deleted_at IS NOT NULL')
  calls.length = 0
  sent.length = 0
  clean()
  assert.ok(!ids.some(has))
  assert.deepEqual([calls.filter((c) => c[0] === 'changes').length, calls.filter((c) => c[0] === 'pictures').length, events('trash').length], [3, 1, 1])
  calls.length = 0
  clean()
  assert.deepEqual([calls.length, events('trash').length], [0, 0])
})

await test('완전히 지우기가 실패하면 방도 되돌리기 지점도 그대로', () => {
  const r = make('안 지워짐')
  db.prepare("INSERT INTO cc_run_changes (run_id, room_id, repo, start_tree, created_at) VALUES ('keep', ?, 'C:/x', 'a', 1)").run(r.id)
  trash.moveToTrash(r.id)
  db.exec("CREATE TRIGGER bad BEFORE DELETE ON cc_rooms BEGIN SELECT RAISE(ABORT, '오류'); END")
  const err = mock.method(console, 'error', noop)
  calls.length = 0
  const res = purge(r.id)
  err.mock.restore()
  db.exec('DROP TRIGGER bad')
  assert.equal(res.ok, false)
  assert.ok(res.error)
  assert.deepEqual(calls, [])
  assert.deepEqual(restore(r.id), { ok: true })
  assert.ok(get("SELECT 1 FROM cc_run_changes WHERE run_id = 'keep'"))
  rooms.deleteRoom(r.id)
})

await test('되돌리기 참조: 목록만 먼저 읽고, 부른 뒤에야 저장소에서 지움(되돌리기 취소 지점 포함)', async () => {
  const dropped = []
  m.git = { refName: (id, k) => `${id}/${k}`, dropRefs: async (repo, refs) => void dropped.push([repo.top, refs]) }
  const { refsOfRoom } = load('claudeCode/changes')
  const r = make()
  db.prepare("INSERT INTO cc_run_changes (run_id, room_id, repo, start_tree, created_at) VALUES ('x1', ?, 'C:/x', 'a', 1)").run(r.id)
  db.prepare("INSERT INTO cc_revert_undo (room_id, undo_id, repo, pre_tree, post_tree, paths, marks, created_at) VALUES (?, 'u', 'C:/x', 'a', 'b', '[]', '{}', 1)").run(r.id)
  const drop = refsOfRoom(r.id)
  assert.deepEqual(dropped, [])
  assert.ok(get('SELECT 1 FROM cc_revert_undo WHERE room_id = ?', r.id))
  rooms.deleteRoom(r.id)
  drop()
  await immediate()
  assert.deepEqual(dropped.flatMap(([, refs]) => refs).sort(), [`refs/aihub/undo/r${r.id}`, 'x1/end', 'x1/start'].sort())
})

await test('캐시 유지: 앞 방에 보내는 사이 옮겼다 되살린 방에는 보내지 않음', async () => {
  const pair = [make('가'), make('나')]
  for (const r of pair) {
    rooms.setSessionId(r.id, 's')
    rooms.setContext(r.id, { usedTokens: 300_000, windowTokens: 1_000_000 })
    await m.runner.startRun(r.id, '일')
    Object.assign(runs.get(r.id), { ok: true, lastCallAt: Date.now() - 52 * 60_000 })
    await end(r.id)
  }
  await tick()
  for (const r of pair) assert.deepEqual(await handlers.get('cc:cacheWarnAct')({ roomId: r.id, action: 'keep' }), { ok: true })
  const [a, b] = pair
  const now = Date.now
  Date.now = () => now() + 4 * 60_000
  starts.length = 0
  duringStart = (id) => {
    if (id !== a.id) return
    trash.moveToTrash(b.id)
    restore(b.id)
  }
  await tick()
  await tick()
  Date.now = now
  duringStart = noop
  assert.deepEqual(starts.map((x) => x[0]), [a.id])
  await end(a.id)
  for (const r of pair) rooms.deleteRoom(r.id)
})

await test('Unity 자동 확인: 옮기면 진행 중 확인은 끝(되살려도), 끈 설정은 그대로, 다음 확인은 됨', async () => {
  const r = make('유니티')
  const work = async () => {
    await m.runner.startRun(r.id, '일')
    Object.assign(runs.get(r.id), { ok: true, changes: { state: 'ok', files: [{ path: 'Assets/A.cs', status: 'M' }], total: 1, add: 1, del: 0 } })
    await end(r.id)
  }
  await work()
  assert.equal(m.unityCheck.activeChecks(), 1)
  trash.moveToTrash(r.id)
  restore(r.id)
  await tick()
  assert.deepEqual([recompiled, m.unityCheck.activeChecks()], [0, 0])
  await work()
  await tick()
  assert.equal(recompiled, 1)
  const set = handlers.get('cc:unityCheckSettings')
  const other = make('다른 방')
  assert.equal(set({ roomId: r.id, roomOn: false }).roomOff, true)
  trash.moveToTrash(r.id)
  set({ roomId: other.id, roomOn: false }) // 다른 방을 저장해도 휴지통 방의 설정이 남음
  restore(r.id)
  assert.equal(set({ roomId: r.id }).roomOff, true)
  for (const x of [r, other]) rooms.deleteRoom(x.id)
})

await test('비교 그룹: 그사이 같은 AI 의 새 방이 있으면 되살린 방은 연결을 풂, 없으면 그대로', () => {
  const [a, b] = [make('A'), make('B', { engine: 'codex' })]
  for (const r of [a, b]) rooms.setCompareGroup(r.id, 'G')
  trash.moveToTrash(b.id)
  restore(b.id)
  assert.equal(rooms.getRoom(b.id).compareGroupId, 'G')
  trash.moveToTrash(b.id)
  const c = make('C', { engine: 'codex' })
  rooms.setCompareGroup(c.id, 'G')
  restore(b.id)
  assert.equal(rooms.getRoom(b.id).compareGroupId, null)
  assert.deepEqual(rooms.compareRooms('G').map((r) => r.id).sort(), [a.id, c.id].sort())
  for (const r of [a, b, c]) rooms.deleteRoom(r.id)
})

await test('휴지통 방의 그림은 못 보고, 그림 보관 목록에는 남음', () => {
  const r = make('그림', { engine: 'codex' })
  const path = 'C:/codex-images/a.png'
  const msg = rooms.addMessage(r.id, 'assistant', '', undefined, undefined, { images: [{ path, name: 'a', size: 1 }] })
  assert.equal(rooms.genImageOf(r.id, msg.id, 0).path, path)
  trash.moveToTrash(r.id)
  assert.equal(rooms.genImageOf(r.id, msg.id, 0), null)
  assert.ok(rooms.allGenImagePaths().has(path))
  restore(r.id)
  assert.equal(rooms.genImageOf(r.id, msg.id, 0).path, path)
  rooms.deleteRoom(r.id)
})

rmSync(userData, { recursive: true, force: true })
console.log(`OK ${n}`)
process.exit(0)

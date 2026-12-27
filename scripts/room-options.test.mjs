// node scripts/room-options.test.mjs. Real migrations and room SQL, in-memory SQLite only.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
const migrations = new URL('../src/main/storage/migrations/', import.meta.url)
for (const f of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort())
  db.exec(readFileSync(new URL(f, migrations), 'utf8'))

globalThis.testRoomDb = db
const stubs = `
  export const getDb = () => globalThis.testRoomDb
  export const supportedEffort = (_, effort) => ({effort})
  export const cleanReviewInfo = null, cleanUnityCheck = null
  export const rulesFromTools = () => [], toolsFromRules = () => [], cleanRules = () => []
  export const moveHelpersIn = null
`
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id === '../../shared/ipc') return next(id + '/cc.ts', ctx)
    if (['../codex/collabCore', './winSandboxCore', '../extTools/serverCore', '../extTools/store', '../extTools/folder', './gateCore', './serverCore'].includes(id)) return next(id + '.ts', ctx)
    if (/\/(rooms|store)\.ts$/.test(ctx.parentURL ?? '') && !id.startsWith('node:'))
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stubs) }
    return next(id, ctx)
  }
})
const { checkRoomInput, createRoom, updateRoom, getRoom } = await import('../src/main/claudeCode/rooms.ts')
hooks.deregister()
const base = { name: '테스트', cwd: process.cwd(), model: 'default', permission: 'edit' }
const input = (engine, roomOptions, change = {}) => checkRoomInput({ ...base, roomOptions, ...change }, engine)
for (const [engine, opts] of [
  ['claude', { collab: 'dev' }], ['codex', { collab: 'on' }], ['codex', { cacheWarnOff: true }],
  ['antigravity', { collab: 'review' }], ['antigravity', { reviewMode: 'on' }],
  ['claude', { cacheWarnOff: 1 }], ['claude', { reviewMode: 'always' }], ['codex', { extra: 1 }],
  ['codex', null], ['codex', []]
]) assert.throws(() => input(engine, opts))
assert.throws(() => input('codex', { collab: 'dev' }, { permission: 'read' }))
const claude = createRoom(input('claude', { collab: 'on', cacheWarnOff: true, reviewMode: 'off' }))
assert.equal(claude.collab, 'on')
assert.equal(claude.cacheWarnOff, true)
assert.equal(claude.reviewMode, 'off')
const edited = updateRoom(claude.id, input('claude', { reviewMode: 'auto', cacheWarnOff: false })).room
assert.equal(edited.collab, 'on')
// 외부 도구: 폴더가 바뀌면 꺼짐(차단은 그대로)
db.prepare("INSERT INTO ext_rooms (room_id, server_id, on_off, blocked, project) VALUES (?, 'unity', 1, 1, 'p')").run(claude.id)
const extRow = () => db.prepare('SELECT on_off, blocked, project FROM ext_rooms WHERE room_id = ?').get(claude.id)
updateRoom(claude.id, input('claude', undefined))
assert.equal(extRow().on_off, 1)
updateRoom(claude.id, input('claude', undefined, { cwd: import.meta.dirname }))
assert.deepEqual({ ...extRow() }, { on_off: 0, blocked: 1, project: '' })
assert.equal(edited.reviewMode, undefined)
assert.equal(edited.cacheWarnOff, undefined)
const codex = createRoom(input('codex', { collab: 'dev', reviewMode: 'on' }))
assert.equal(codex.collab, 'dev')
const save = (options, change) => updateRoom(codex.id, input('codex', options, change)).room
assert.equal(save(undefined, { permission: 'read' }).collab, 'review')
assert.equal(save().collab, 'review')
assert.equal(save({ collab: 'dev' }).collab, 'dev')
const moved = save({ collab: 'dev' }, { cwd: import.meta.dirname })
assert.equal(moved.collab, undefined)
assert.equal(moved.reviewMode, 'on')
assert.equal(createRoom(input('antigravity')).collab, undefined)
// 도우미 (0024): new fields, validation, folder reset, 수정 맡기기 only in 'edit' rooms
for (const [engine, opts, change] of [
  ['claude', { helpers: ['claude'] }], ['claude', { helpers: ['codex', 'codex'] }], ['claude', { helpers: 'codex' }],
  ['codex', { helpers: ['codex'] }], ['antigravity', { helpers: ['antigravity'] }], ['claude', { helpers: ['x'] }],
  ['claude', { delegate: 'full' }], ['antigravity', { delegate: 'edit' }, { permission: 'read' }], ['codex', { quotaNote: true }],
  ['antigravity', { quotaNote: true }], ['antigravity', { reviewMode: 'on' }], ['antigravity', { helpers: ['claude', 'claude'] }],
  ['claude', { quotaNote: 'yes' }], ['claude', { collab: 'on', helpers: [] }], ['codex', { delegate: 'edit' }, { permission: 'read' }]
]) assert.throws(() => input(engine, opts, change), JSON.stringify(opts))
const cl = createRoom(input('claude', { helpers: ['antigravity', 'codex'], delegate: 'edit', quotaNote: true }))
assert.deepEqual([cl.helpers, cl.delegate, cl.quotaNote, cl.collab], [['codex', 'antigravity'], 'edit', true, 'on'])
const clSave = (options, change) => updateRoom(cl.id, input('claude', options, change)).room
const lowered = clSave(undefined, { permission: 'ask' })
assert.deepEqual([lowered.helpers, lowered.delegate], [['codex', 'antigravity'], undefined]) // 권한을 낮추면 의견만
assert.equal(clSave(undefined, { permission: 'edit' }).delegate, undefined) // 쉬던 수정 맡기기는 저절로 살아나지 않음
assert.equal(clSave({ delegate: 'edit' }).delegate, 'edit')
assert.equal(clSave({ helpers: ['antigravity'] }).delegate, undefined) // Antigravity 만이면 늘 읽기만
assert.equal(clSave({ helpers: ['codex'], delegate: 'edit', quotaNote: false }).quotaNote, undefined)
const clMoved = updateRoom(cl.id, input('claude', undefined, { cwd: import.meta.dirname }))
assert.equal(clMoved.collabReset, true)
assert.deepEqual([clMoved.room.helpers, clMoved.room.delegate], [undefined, undefined]) // 다른 폴더 = 도우미 꺼짐
const legacy = createRoom(input('codex', { collab: 'dev' }))
assert.deepEqual([legacy.helpers, legacy.delegate, legacy.collab], [['claude'], 'edit', 'dev'])
const ag = createRoom(input('antigravity', { helpers: [] }))
assert.equal(ag.helpers, undefined)
// Antigravity 방도 Claude·Codex 를 고를 수 있음 (자기 자신은 없음), 수정 맡기기는 수정 허용 방만
const agRead = createRoom(input('antigravity', { helpers: ['codex', 'claude'], delegate: 'advice' }, { permission: 'read' }))
assert.deepEqual([agRead.helpers, agRead.delegate], [['claude', 'codex'], undefined])
const agEdit = createRoom(input('antigravity', { helpers: ['codex'], delegate: 'edit' }, { permission: 'edit' }))
assert.deepEqual([agEdit.helpers, agEdit.delegate], [['codex'], 'edit'])
const agLowered = updateRoom(agEdit.id, input('antigravity', undefined, { permission: 'read' })).room
assert.deepEqual([agLowered.helpers, agLowered.delegate], [['codex'], undefined])
// Antigravity 방도 다른 폴더로 옮기면 도우미·수정 맡기기가 꺼짐
const agEdit2 = createRoom(input('antigravity', { helpers: ['codex'], delegate: 'edit' }, { permission: 'edit' }))
const agMoved = updateRoom(agEdit2.id, input('antigravity', undefined, { permission: 'edit', cwd: import.meta.dirname }))
assert.equal(agMoved.collabReset, true)
assert.deepEqual([agMoved.room.helpers, agMoved.room.delegate], [undefined, undefined])
// 0025: a person who saves a room's settings clears its one-time-move mark (a helper switched off is never revived)
const marked = createRoom(input('claude', { helpers: [] }))
db.prepare('UPDATE cc_rooms SET helper_move = 1 WHERE id = ?').run(marked.id)
updateRoom(marked.id, input('claude', { helpers: [] }))
assert.equal(db.prepare('SELECT helper_move FROM cc_rooms WHERE id = ?').get(marked.id).helper_move, 0)
db.exec("CREATE TRIGGER deny_review BEFORE UPDATE ON cc_rooms WHEN NEW.review_mode='off' BEGIN SELECT RAISE(ABORT,'reject'); END")
assert.throws(() => save({ reviewMode: 'off' }, { name: '변경 실패' }), /reject/)
assert.deepEqual(getRoom(codex.id), moved)
db.close()
delete globalThis.testRoomDb
console.log('OK: room option validation, defaults, partial updates, folder reset, downgrade, helpers and atomic saves')

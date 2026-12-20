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
`
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id === '../../shared/ipc') return next(id + '/cc.ts', ctx)
    if (['../codex/collabCore', './winSandboxCore'].includes(id)) return next(id + '.ts', ctx)
    if (ctx.parentURL?.endsWith('/rooms.ts') && !id.startsWith('node:'))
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
db.exec("CREATE TRIGGER deny_review BEFORE UPDATE ON cc_rooms WHEN NEW.review_mode='off' BEGIN SELECT RAISE(ABORT,'reject'); END")
assert.throws(() => save({ reviewMode: 'off' }, { name: '변경 실패' }), /reject/)
assert.deepEqual(getRoom(codex.id), moved)
db.close()
delete globalThis.testRoomDb
console.log('OK: room option validation, defaults, partial updates, folder reset, downgrade and atomic saves')

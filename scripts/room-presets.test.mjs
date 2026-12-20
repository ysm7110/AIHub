// Node 22.18+; no renderer profile, CLI or real database.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.endsWith('/ipc/cc')) return next(id + '.ts', context)
    if (id.endsWith('/room-presets.json')) return { ...next(id, context), importAttributes: { type: 'json' } }
    return next(id, context)
  }
})
const { newRoomDefault, roomPresets } = await import('../src/renderer/ClaudeCode/roomPresets.ts')
hooks.deregister()
for (const engine of ['claude', 'codex', 'antigravity']) {
  const draft = {
    engine, cwd: 'private-folder', name: 'private-name', permission: 'edit', model: 'default',
    modelSlug: '', effort: 'default', reviewMode: 'on', unityHint: true, planFirst: false,
    trimOutput: true, concise: true
  }
  const values = roomPresets(draft)
  assert.deepEqual(values.map(t => t.id), ['@work', '@personal', '@research', '@review'])
  assert.deepEqual(values.map(t => t.permission), [engine === 'claude' ? 'ask' : 'read', 'edit', 'read', 'read'])
  assert.ok(values.every(t => !t.cwd && t.reviewMode === 'off' && !t.unityHint && t.engine === engine))
  const value = newRoomDefault(engine, { ...draft, collab: 'dev', rules: ['private'] })
  assert.ok(value && !JSON.stringify(value).includes('private'))
  assert.ok(!('collab' in value) && !value.unityHint && value.reviewMode !== 'on')
  assert.deepEqual(newRoomDefault(engine, JSON.parse(JSON.stringify(value))), value)
  for (const invalid of [{ engine: 'other' }, { effort: 'x' }, { permission: 'all' }, { model: 'custom', modelSlug: '--bad' }])
    assert.equal(newRoomDefault(engine, { ...draft, ...invalid }), null)
  // 도우미: only names this engine may call (never its own), 'edit' only with an edit room and a Claude / Codex helper
  assert.ok(values.every(t => t.helpers.length === 0 && t.delegate === 'advice' && t.quotaNote === false))
  const own = { claude: 'codex', codex: 'claude', antigravity: null }[engine]
  const withHelpers = newRoomDefault(engine, { ...draft, helpers: [engine, 'antigravity', 'x', own], delegate: 'edit', quotaNote: true })
  if (engine === 'antigravity') assert.deepEqual([withHelpers.helpers, withHelpers.delegate, withHelpers.quotaNote], [[], 'advice', false])
  else {
    assert.deepEqual(withHelpers.helpers, [own, 'antigravity'])
    assert.equal(withHelpers.delegate, 'edit')
    assert.equal(withHelpers.quotaNote, engine === 'claude')
    assert.equal(newRoomDefault(engine, { ...draft, permission: 'read', helpers: [own], delegate: 'edit' }).delegate, 'advice')
    assert.equal(newRoomDefault(engine, { ...draft, helpers: ['antigravity'], delegate: 'edit' }).delegate, 'advice')
    assert.deepEqual(newRoomDefault(engine, { ...draft, helpers: 'codex' }).helpers, [])
  }
}
console.log('OK: four presets, per-engine defaults, malformed data and permission isolation')

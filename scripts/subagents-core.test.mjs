// node scripts/subagents-core.test.mjs (Node 22.18+). No CLI calls or user data.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import runner from '../resources/aihub-agents-mcp.cjs'

// Node requires .ts on the main process's extensionless import.
const hooks = registerHooks({
  resolve(id, context, next) {
    return next(id === '../../shared/ipc/cc' ? id + '.ts' : id, context)
  }
})
const { helperModelPatch, mergeSubagentOptions } = await import('../src/main/claudeCode/subagentsCore.ts')
hooks.deregister()

const helpers = [
  ['claude', 'sonnet', '--model', runner.claudeArgs],
  ['codex', 'gpt-example', '-m', (opts) => runner.codexArgs(opts, 'folder', 'last.txt', false)],
  ['antigravity', 'provider/model:v1', '--model', (opts) => runner.agyArgs(opts, 'hello')]
]
const user = { claudeRole: '기획', codexRole: '검토', timeoutMin: 17 }
for (const [name, id] of helpers) Object.assign(user, helperModelPatch(name, id))
const opts = mergeSubagentOptions(user)
assert.deepEqual(opts.models, { claude: 'sonnet', codex: 'gpt-example', antigravity: 'provider/model:v1' })
assert.equal(opts.timeoutMin, 17)
assert.equal(opts.claudeRole, '기획')
for (const [name, id, flag, args] of helpers) {
  const argv = args(runner.mergeOptions(user))
  runner.assertSafe(argv, -1)
  if (name === 'antigravity') runner.assertAgyHelperFlags(argv)
  assert.equal(argv[argv.indexOf(flag) + 1], id)
  const reset = helperModelPatch(name, '')
  assert.deepEqual(mergeSubagentOptions(user, reset).models, { ...opts.models, [name]: '' })
  assert.ok(!args(runner.mergeOptions(user, reset)).includes(flag))
  for (const bad of [null, 1, {}, '--flag', 'a b', 'a\nb', 'a'.repeat(81)]) {
    assert.throws(() => helperModelPatch(name, bad))
    const invalid = { [name + 'Model']: bad }
    assert.equal(mergeSubagentOptions(user, invalid).models[name], id)
    assert.equal(runner.mergeOptions(user, invalid)[name + 'Model'], id)
  }
}
for (const bad of [null, 'other', '__proto__', ['codex']]) assert.throws(() => helperModelPatch(bad, 'm'))
console.log('subagent models ok')

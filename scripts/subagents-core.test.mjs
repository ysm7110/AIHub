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
  for (const bad of [null, 1, {}, '--flag', 'a b', 'a\nb', 'a'.repeat(name === 'antigravity' ? 81 : 82)]) {
    assert.throws(() => helperModelPatch(name, bad))
    const invalid = { [name + 'Model']: bad }
    assert.equal(mergeSubagentOptions(user, invalid).models[name], id)
    assert.equal(runner.mergeOptions(user, invalid)[name + 'Model'], id)
  }
}
for (const bad of [null, 'other', '__proto__', ['codex']]) assert.throws(() => helperModelPatch(bad, 'm'))
assert.deepEqual(opts.efforts, { claude: 'default', codex: 'default', antigravity: 'default' })

const cache = {
  claude: { models: [{ value: 'opus[1m]', efforts: ['high', 'max'] }, { value: 'haiku', efforts: [] }] },
  codex: { models: [
    { value: 'gpt-6.3-astra', isDefault: true, efforts: ['low', 'ultra', 'persistent'] },
    { value: 'gpt-test', efforts: ['low'] }
  ] }
}
const supported = (engine, model) => cache[engine].models.find((m) => model ? m.value === model : m.isDefault)?.efforts
const codexArgs = (patch, disk = cache) => runner.codexArgs(runner.mergeOptions(patch), 'folder', 'last.txt', false, [], disk)
const claudeArgs = (patch) => runner.claudeArgs(runner.mergeOptions(patch), cache)
const claude = helperModelPatch('claude', 'opus[1m]', 'max', supported)
const codex = helperModelPatch('codex', 'gpt-6.3-astra', 'persistent', supported)
const merged = { ...user, ...claude, ...codex }
assert.deepEqual(mergeSubagentOptions(merged).efforts, { claude: 'max', codex: 'persistent', antigravity: 'default' })
assert.deepEqual(claudeArgs(merged).slice(-4), ['--model', 'opus[1m]', '--effort', 'max'])
assert.deepEqual(codexArgs(merged).slice(-9, -5), ['-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort="persistent"'])
runner.assertSafe(claudeArgs(merged), -1)
runner.assertSafe(codexArgs(merged), -1)
assert.equal(mergeSubagentOptions(merged, { codexModel: 'gpt-test' }).efforts.codex, 'default')
assert.equal(runner.mergeOptions(merged, { codexModel: 'gpt-test' }).codexEffort, 'default')
assert.equal(helperModelPatch('codex', 'gpt-test', 'ultra', supported).codexEffort, 'default')
assert.equal(helperModelPatch('claude', 'haiku', 'high', supported).claudeEffort, 'default')
assert.equal(helperModelPatch('codex', 'custom-id', 'persistent', supported).codexEffort, 'default')
assert.ok(!codexArgs(merged, null).some((v) => v.startsWith('model_reasoning_effort=')))
assert.ok(!codexArgs({ ...merged, codexModel: 'gpt-test' }).some((v) => v.startsWith('model_reasoning_effort=')))
assert.ok(!claudeArgs({ ...merged, claudeModel: 'haiku' }).includes('--effort'))
assert.ok(!claudeArgs({ ...merged, ...helperModelPatch('claude', '') }).includes('--effort'))
assert.ok(!codexArgs({ ...merged, ...helperModelPatch('codex', '') }).some((v) => v.startsWith('model_reasoning_effort=')))
const defaultModel = codexArgs(helperModelPatch('codex', '', 'ultra', supported))
assert.ok(defaultModel.includes('model_reasoning_effort="ultra"'))
assert.ok(!defaultModel.includes('-m'))
assert.ok(codexArgs(helperModelPatch('codex', 'custom-id', 'high', supported)).includes('model_reasoning_effort="high"'))
assert.throws(() => helperModelPatch('antigravity', 'model[1m]'))
assert.throws(() => helperModelPatch('antigravity', 'model', 'high'))
assert.throws(() => helperModelPatch('claude', 'opus', 'persistent'))
assert.throws(() => helperModelPatch('claude', 'opus', 'ultra'))
for (const bad of ['--model', 'low"', 'high\n', {}, ['low'], 1, null]) {
  for (const engine of ['claude', 'codex']) {
    assert.throws(() => helperModelPatch(engine, '', bad))
    const invalid = { [engine + 'Effort']: bad }
    assert.equal(mergeSubagentOptions(invalid).efforts[engine], 'default')
    assert.equal(runner.mergeOptions(invalid)[engine + 'Effort'], 'default')
  }
}
console.log('subagent models and efforts ok')

// Claude 협업 호출 한도(collabMaxCalls): 1~10 의 정수만, 아니면 앞 값 유지
assert.equal(mergeSubagentOptions({}).collabMaxCalls, 3)
assert.equal(mergeSubagentOptions({ collabMaxCalls: 5 }).collabMaxCalls, 5)
assert.equal(mergeSubagentOptions({ collabMaxCalls: 5 }, { collabMaxCalls: 10 }).collabMaxCalls, 10)
for (const bad of [0, 11, 2.5, '4', null, true]) assert.equal(mergeSubagentOptions({ collabMaxCalls: 5 }, { collabMaxCalls: bad }).collabMaxCalls, 5)
// 협업 환경값이 없을 때 스크립트의 도구·인자·환경은 그대로
assert.deepEqual(runner.toolNames('codex', 0, true), ['ask_claude', 'ask_antigravity'])
assert.deepEqual(runner.claudeArgs(runner.mergeOptions({ allowEdits: true })).slice(-2), ['--permission-mode', 'acceptEdits'])
assert.equal(runner.childEnv({ ANTHROPIC_API_KEY: 'k' }, 0).ANTHROPIC_API_KEY, 'k')

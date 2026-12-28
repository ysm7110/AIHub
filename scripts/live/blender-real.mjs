// 점검용: 앱의 진짜 연결 코드(blenderLink.ts)와 진짜 Blender 를 이어 바꾸기 세 가지를 확인해요. node scripts/live/blender-real.mjs [blender.exe]
// 임시 설정 폴더로 Blender 를 따로 띄우고(창이 잠깐 떠요) 끝나면 그 Blender 만 닫아요. 사용자의 Blender 설정과 클립보드는 건드리지 않아요.
// 연결 번호와 확인 숫자는 출력하지 않아요. AI 와 앱 화면은 여기서 보지 않아요.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')
const exe = process.argv[2] ?? 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe'
if (!existsSync(exe)) {
  console.log('Blender 가 없어요:', exe)
  process.exit(1)
}
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true })
registerHooks({
  resolve(id, context, next) {
    if (id === 'electron') return stub('export const app = { getAppPath: () => "", getPath: () => "" }; export const clipboard = {}')
    if (id.endsWith('claudeCode/review')) return stub('export const activeReviewCount = () => 0')
    if (id.endsWith('claudeCode/runCore')) return stub('export const runs = new Map()')
    if (id.startsWith('.') && !/\.[a-z]+$/i.test(id)) return next(id + '.ts', context)
    return next(id, context)
  },
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.json')) return { format: 'module', source: `export default ${readFileSync(fileURLToPath(url), 'utf8')}`, shortCircuit: true }
    return next(url, context)
  }
})
const { createBlenderHub } = await import(pathToFileURL(join(root, 'src/main/extTools/servers/blenderLink.ts')).href)

const tmp = mkdtempSync(join(tmpdir(), 'aihub-blender-real-'))
const ctl = join(tmp, 'ctl')
for (const d of [ctl, join(tmp, 'res')]) mkdirSync(d)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const code = Array.from({ length: 26 }, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[randomInt(32)]).join('')
const env = { ...process.env, BLENDER_USER_RESOURCES: join(tmp, 'res'), QA_CTL: ctl, QA_CODE: code }
for (const k of ['BLENDER_USER_CONFIG', 'BLENDER_USER_SCRIPTS', 'BLENDER_USER_EXTENSIONS']) delete env[k]
const child = spawn(exe, ['-p', '0', '0', '1000', '650', '--factory-startup', '--python', join(here, 'blender-ctl.py')], { env, stdio: 'ignore' })
let ended = false
child.on('exit', () => (ended = true))

/** runs python in that Blender; `out` comes back */
async function py(source, ms = 60_000) {
  const out = join(ctl, 'out.txt')
  rmSync(out, { force: true })
  writeFileSync(join(ctl, 'in.tmp'), source)
  renameSync(join(ctl, 'in.tmp'), join(ctl, 'in.py'))
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (ended) throw new Error('Blender 가 닫혔어요')
    if (!existsSync(out)) continue
    const text = readFileSync(out, 'utf8')
    if (text.startsWith('Traceback')) throw new Error(text)
    return text
  }
  throw new Error('Blender 가 답하지 않아요')
}
const json = async (expression, before = '') => JSON.parse(await py(`import json\nimport aihub_link as addon\nfrom aihub_link import changes\nC = bpy.data.objects.get('Cube')\n${before}\nout = json.dumps(${expression})`))
const undo = (what = 'undo') => py(`w = bpy.context.window_manager.windows[0]\nwith bpy.context.temp_override(window=w):\n    out = str(bpy.ops.ed.${what}())`)

const hub = createBlenderHub({ trusted: () => true, clipboard: { read: () => '', clear: () => {} } })
const me = () => hub.list()[0]
const target = () => ({ file: me().file, opens: me().opens })
const plan = (op, args) => hub.plan(me().id, op, args, target())
const run = (p) => hub.run(me().id, p.plan, target())
const change = async (op, args) => {
  const p = await plan(op, args)
  assert.ok(p.ok, `${op}: ${p.why}`)
  return { p: p.plan, r: await run(p) }
}
const until = async (f, ms = 10_000) => {
  for (const end = Date.now() + ms; !f(); await sleep(30)) if (Date.now() > end) throw new Error('기다리다 시간이 지났어요')
}
let n = 0
const ok = (name) => console.log(`통과 ${++n}: ${name}`)
const same = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-5)

try {
  const file = join(tmp, 'robot.blend')
  await py(`
import os, sys
sys.path.insert(0, ${JSON.stringify(join(root, 'resources/blender-addon'))})
sys.dont_write_bytecode = True
import aihub_link as addon
from aihub_link import protocol
box = ['']
addon.set_clipboard = lambda t: box.__setitem__(0, t)
addon.get_clipboard = lambda: box[0]
protocol.new_code = lambda: os.environ['QA_CODE']
addon.register()
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(file)})
addon.start()
`)
  const joined = await hub.connect(code)
  assert.ok(joined.ok, joined.text)
  ok('번호로 연결')
  assert.equal((await plan('set_transform', { name: 'Cube', location: [1, 0, 0] })).why, 'not-open')
  const started = await hub.startEdit(me().id)
  assert.ok(started.ok, started.text)
  const theirs = await json(`__import__('hashlib').sha256(('${code}' + addon.S.digits).encode()).hexdigest()`)
  assert.ok(theirs === createHash('sha256').update(code + started.digits).digest('hex'), '두 쪽의 숫자가 달라요')
  assert.ok(hub.confirmEdit(me().id).ok)
  assert.equal(await json('addon.S.edit'), 'checking')
  assert.equal(await json('addon.allow(addon.S.token)'), true)
  await until(() => me().edit === 'open')
  ok('확인 전에는 거절, 숫자가 같고 양쪽이 눌러야 열림')

  // move, and one undo step
  let { p, r } = await change('set_transform', { name: 'Cube', location: [1, 2, 3], rotation: [0, 0, 45], scale: [2, 2, 2] })
  assert.ok(r.ok, r.why)
  assert.equal(p.names.scene, 'Scene')
  assert.ok(same(await json('list(C.location)'), [1, 2, 3]))
  await undo()
  assert.ok(same(await json('[*C.location, *C.scale]'), [0, 0, 0, 1, 1, 1]))
  await undo('redo')
  assert.ok(same(await json('list(C.location)'), [1, 2, 3]))
  p = (await plan('set_transform', { name: 'Cube', rotation: [0, 0, 0] })).plan
  assert.deepEqual(p.before.rotation, [0, 0, 45])
  ok('옮기기, Ctrl+Z 한 번에 하나, 다시 실행')
  await json('1', 'C.location[0] = 0.00004')
  p = (await plan('set_transform', { name: 'Cube', location: [0, 2, 3] })).plan
  assert.equal(p.before.location[0], 0.00004)
  await json('1', 'C.location[0] = 1.0000001')
  p = (await plan('set_transform', { name: 'Cube', location: [1, 2, 3] })).plan
  assert.equal(p.before.location[0], 1.0000001)
  ok('작은 차이도 카드 값에 보임')

  // make
  ;({ p, r } = await change('create_object', { kind: 'cube', name: '상자', location: [4, 0, 0] }))
  assert.ok(r.ok, r.why)
  assert.deepEqual(await json(`[len(bpy.data.objects['상자'].data.vertices), len(bpy.data.objects['상자'].data.uv_layers)]`), [8, 1])
  await undo()
  assert.equal(await json(`'상자' in bpy.data.objects or '상자' in bpy.data.meshes`), false)
  for (const kind of ['sphere', 'cylinder', 'cone', 'plane']) assert.ok((await change('create_object', { kind })).r.ok, kind)
  ok('만들기 다섯 가지, 한 번에 되돌아감')

  // color: the old material stays, also after saving and opening again
  const old = await json('C.material_slots[0].material.name')
  assert.deepEqual(await json(`[bpy.data.materials['${old}'].users, bpy.data.materials['${old}'].use_fake_user]`), [1, false])
  ;({ p, r } = await change('set_color', { name: 'Cube', color: [1, 0, 0] }))
  assert.ok(r.ok, r.why)
  assert.deepEqual(p.before.color, [0.8, 0.8, 0.8])
  assert.equal(await json('C.material_slots[0].material.name'), 'AIHub_Cube')
  await undo()
  assert.deepEqual(await json(`[C.material_slots[0].material.name, bpy.data.materials['${old}'].use_fake_user, 'AIHub_Cube' in bpy.data.materials]`), [old, false, false])
  ok('색 바꾸기, 한 번에 되돌아감')
  assert.ok((await change('set_color', { name: 'Cube', color: [0, 0, 1] })).r.ok)

  // broken on purpose, in every place
  const kept = `sorted(m.name for m in bpy.data.meshes) + sorted(o.name for o in bpy.data.objects) + sorted(m.name for m in bpy.data.materials) + [str(list(C.location)), C.material_slots[0].material.name]`
  const before = await json(kept)
  for (const name of ['_push', '_fill']) {
    for (const [op, args] of [['create_object', { kind: 'cone' }], ['set_transform', { name: 'Cube', location: [9, 9, 9] }], ['set_color', { name: 'Cube', color: [0, 1, 0] }]]) {
      if (name === '_fill' && op !== 'create_object') continue
      await json('1', `addon.real = changes.${name}\ndef broken(*a):\n    raise RuntimeError('on purpose')\nchanges.${name} = broken`)
      const got = await change(op, args)
      await json('1', `changes.${name} = addon.real`)
      assert.equal(got.r.why, 'undone', `${name} ${op}`)
      assert.deepEqual(await json(kept), before, `${name} ${op}`)
    }
  }
  ok('일부러 실패시켜도 남는 것 없이 원래대로')

  // another scene shows it too
  const early = await plan('set_transform', { name: 'Cube', location: [5, 5, 5] })
  await json('1', `s = bpy.data.scenes.new('Other')\ns.collection.objects.link(C)`)
  assert.equal((await run(early)).why, 'other-scene')
  assert.equal((await plan('set_color', { name: 'Cube', color: [0, 1, 0] })).why, 'other-scene')
  await json('1', `s = bpy.data.scenes['Other']\ns.collection.objects.unlink(C)\ns.collection.children.link(bpy.data.collections['Collection'])`)
  assert.equal((await plan('create_object', { kind: 'cube' })).why, 'other-scene')
  await json('1', `bpy.data.scenes.remove(bpy.data.scenes['Other'])`)
  assert.ok((await plan('create_object', { kind: 'cube' })).ok)
  ok('다른 장면에도 있는 것은 거절, 카드 뒤에 그렇게 돼도 거절')

  const stale = await plan('set_transform', { name: 'Cube', location: [5, 5, 5] })
  await json('1', 'C.location[2] = 7')
  assert.equal((await run(stale)).why, 'stale')
  ok('카드 뒤에 사람이 옮기면 거절')

  await py(`bpy.ops.wm.save_mainfile()\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(file)})`)
  assert.equal(await json(`'${old}' in bpy.data.materials and 'AIHub_Cube' in bpy.data.materials`), true)
  ok('저장하고 다시 열어도 원래 재질이 남아 있음')
  await until(() => me() && me().opens > 0)
  assert.equal(me().edit, 'open')
  assert.ok((await change('set_transform', { name: 'Cube', location: [0, 0, 0] })).r.ok)
  ok('다시 연 파일도 이어서 바꿀 수 있음')

  hub.disconnect(me().id)
  for (const end = Date.now() + 5000; (await json('addon.S.phase')) !== 'idle'; ) assert.ok(Date.now() < end)
  assert.equal(await json('addon.S.edit'), 'view')
  ok('앱이 끊으면 Blender 쪽도 닫힘')
  console.log(`blender-real: ${n}개 통과`)
} catch (e) {
  process.exitCode = 1
  console.log('실패:', String(e?.stack ?? e).replaceAll(code, '(번호)'))
} finally {
  hub.dispose()
  child.kill()
  for (const end = Date.now() + 5000; !ended && Date.now() < end; ) await sleep(50)
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit()

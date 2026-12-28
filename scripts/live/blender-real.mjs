// 점검용: 앱의 진짜 연결 코드(blenderLink.ts)와 진짜 Blender 를 이어 바꾸기 세 가지와 FBX 내보내기를 확인해요. node scripts/live/blender-real.mjs [blender.exe] [Unity.exe]
// Unity.exe 를 주면 내보낸 FBX 를 임시 빈 Unity 프로젝트로 가져와(창 없이) 꼭짓점이 Blender 와 같은 곳에 있는지도 봐요.
// 임시 설정 폴더로 Blender 를 따로 띄우고(창이 잠깐 떠요) 끝나면 그 Blender 만 닫아요. 사용자의 Blender 설정과 클립보드는 건드리지 않아요.
// 연결 번호와 확인 숫자는 출력하지 않아요. AI 와 앱 화면은 여기서 보지 않아요.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
const { findPlace, writeNew } = await import(pathToFileURL(join(root, 'src/main/extTools/servers/blenderExport.ts')).href)

const tmp = mkdtempSync(join(tmpdir(), 'aihub-blender-real-'))
const ctl = join(tmp, 'ctl')
for (const d of [ctl, join(tmp, 'res'), join(tmp, 'room')]) mkdirSync(d)
// 진짜 설치된 것처럼: 내보내기는 확장 기능의 자기 폴더를 써요
cpSync(join(root, 'resources/blender-addon/aihub_link'), join(tmp, 'res/extensions/user_default/aihub_link'), { recursive: true, filter: (p) => !p.includes('__pycache__') })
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
sys.dont_write_bytecode = True
bpy.ops.preferences.addon_enable(module='bl_ext.user_default.aihub_link')
sys.modules['aihub_link'] = sys.modules['bl_ext.user_default.aihub_link']
import aihub_link as addon
from aihub_link import protocol
box = ['']
addon.set_clipboard = lambda t: box.__setitem__(0, t)
addon.get_clipboard = lambda: box[0]
protocol.new_code = lambda: os.environ['QA_CODE']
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

  // ---------- FBX ----------
  const room = join(tmp, 'room')
  const temps = async () => json(`[f for f in os.listdir(p)] if os.path.isdir(p) else []`, `import os\np = bpy.utils.extension_path_user('bl_ext.user_default.aihub_link', path='export', create=False)`)
  /** the whole way of the app: place, plan, bytes, file. Returns the plan, or why not */
  const save = async (names, path) => {
    const at = findPlace(room, path)
    if (!at.ok) return { why: at.text }
    const p = await hub.planExport(me().id, names, target())
    if (!p.ok) return { why: p.why }
    const t0 = Date.now()
    const got = await hub.runExport(me().id, p.plan, target())
    if (!got.ok) return { why: got.why }
    assert.deepEqual(writeNew(at.place, got.data), { did: 'yes' })
    assert.ok(readFileSync(join(room, path)).equals(got.data))
    for (const [what, secret] of Object.entries({ 폴더: tmp, 파일: 'robot.blend', 사용자: process.env.USERNAME })) {
      const i = got.data.indexOf(Buffer.from(secret || '?none?'))
      assert.ok(i < 0, `내보낸 파일에 ${what} 이름이 들어 있음: ${JSON.stringify(got.data.subarray(Math.max(0, i - 80), i + 60).toString('latin1'))}`)
    }
    return { plan: p.plan, size: got.data.length, ms: Date.now() - t0 }
  }
  await py(`
import bpy, math
def add(name, make, loc, rot, scale, parent=None):
    make()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name + '_mesh'
    o.parent = parent
    o.location, o.rotation_euler, o.scale = loc, [math.radians(v) for v in rot], scale
    return o
with bpy.context.temp_override(window=bpy.context.window_manager.windows[0]):
    monkey = lambda: bpy.ops.mesh.primitive_monkey_add()
    cone = lambda: bpy.ops.mesh.primitive_cone_add(vertices=7)
    cube = lambda: bpy.ops.mesh.primitive_cube_add()
    add('Solo', monkey, (1, 2, 3), (20, 30, 40), (1, -2, 0.5))
    mat = bpy.data.materials.new('Paint')
    mat.use_nodes = True
    img = bpy.data.images.new('Pic', 4, 4)
    img.filepath_raw, img.file_format = ${JSON.stringify(join(tmp, 'pic.png'))}, 'PNG'
    img.save()
    node = mat.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = img
    mat.node_tree.links.new(node.outputs[0], next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'])
    bpy.data.objects['Solo'].data.materials.append(mat)
    a = add('A', monkey, (3, -1, 0.5), (15, 25, 35), (1.5, 1.5, 1.5))
    b = add('B', cone, (0, 2, 1), (40, 10, 70), (0.5, 0.5, 0.5), a)
    add('다리.001', monkey, (1, 1, 2), (5, 80, 33), (1.2, 1.2, 1.2), b)
    knife = add('Knife', cube, (6, 1, 1), (10, 20, 30), (1, 1, 1))
    cut = add('Cut', monkey, (6, 0, 0), (0, 45, 10), (1, 1, 1))
    m = cut.modifiers.new('Hole', 'BOOLEAN')
    m.object, m.operation = knife, 'DIFFERENCE'
    m = cut.modifiers.new('Row', 'ARRAY')
    m.count = 2
    add('Hidden', cube, (0, 0, 9), (0, 0, 0), (1, 1, 1)).hide_set(True)
    many = add('Many', monkey, (0, 0, 20), (0, 0, 0), (1, 1, 1))
    many.modifiers.new('S', 'SUBSURF').levels = 4
    many.modifiers.new('R', 'ARRAY').count = 3
    dup = add('Dup', cube, (0, 0, 30), (0, 0, 0), (1, 1, 1))
    dup.instance_type = 'VERTS'
    bpy.ops.object.light_add()
    bpy.context.view_layer.objects.active.name = 'Lamp'
    for o in bpy.context.scene.objects:
        o.select_set(o.name in ('Cube', 'Knife'))
    bpy.context.view_layer.objects.active = knife
    bpy.ops.ed.undo_push(message='scene')
`)
  assert.ok((await change('set_transform', { name: 'Cube', location: [0, 0, -5] })).r.ok)
  await py('bpy.ops.wm.save_mainfile()')
  const how = `(lambda w: [bpy.data.is_dirty, sorted(o.name for o in w.scene.objects if o.select_get(view_layer=w.view_layer)), w.view_layer.objects.active.name, sorted(o.name for o in bpy.data.objects), sorted(m.name for m in bpy.data.meshes), sorted(m.name for m in bpy.data.materials)])(bpy.context.window_manager.windows[0])`
  const asWas = await json(how)
  assert.deepEqual(asWas.slice(0, 3), [false, ['Cube', 'Knife'], 'Knife'])
  const files = { 'solo.fbx': ['Solo'], 'tree.fbx': ['A', 'B', '다리.001'], 'part.fbx': ['B', '다리.001'], 'gap.fbx': ['다리.001', 'A'], 'cut.fbx': ['Cut'], 'apart.fbx': ['Solo', 'Cut'] }
  const nested = []
  for (const [file, names] of Object.entries(files)) {
    const got = await save(names, file)
    assert.ok(got.plan, `${file}: ${got.why}`)
    if (got.plan.nested) nested.push(file)
    assert.deepEqual(await temps(), [], file)
  }
  assert.deepEqual(nested, ['tree.fbx', 'part.fbx', 'gap.fbx'])
  ok('내보내기: 하나, 부모-자식-손자, 일부 자식만, 수정자가 다른 물체를 봄, 따로 여럿')
  assert.deepEqual(await json(how), asWas)
  assert.equal(await json(`(lambda p: p.filepath if p else '')(bpy.context.window_manager.operator_properties_last('export_scene.fbx'))`), '')
  await undo()
  assert.ok(same(await json('list(C.location)'), [0, 0, 0]), 'Ctrl+Z 한 번이 내보내기가 아니라 그 앞의 바꾸기를 되돌림')
  await undo('redo')
  await py('bpy.ops.wm.save_mainfile()')
  ok("내보낸 뒤 선택·'수정됨'·물체 수·실행 취소가 그대로, 마지막에 쓴 내보내기 설정에도 안 남음")

  assert.ok((await save(['Solo'], 'twice_1.fbx')).plan && (await save(['Solo'], 'twice_2.fbx')).plan)
  assert.match((await save(['Solo'], 'SOLO.fbx')).why, /이미 있어.*SOLO_02\.fbx/)
  const [x, y] = [await hub.planExport(me().id, ['Solo'], target()), await hub.planExport(me().id, ['A'], target())]
  const both = await Promise.all([hub.runExport(me().id, x.plan, target()), hub.runExport(me().id, y.plan, target())])
  assert.deepEqual(both.map((r) => r.ok || r.why), [true, 'export-busy'])
  ok('연속 두 번은 되고, 같은 이름은 거절, 동시에 둘이면 하나만')

  for (const [names, why] of [[['Hidden'], 'hidden'], [['Lamp'], 'mesh-only'], [['Dup'], 'instancer'], [['Nobody'], 'no-object'], [['Solo', 'Solo'], 'bad-args']]) assert.equal((await save(names, 'no.fbx')).why, why)
  const seen = await hub.planExport(me().id, ['Solo'], target())
  await json('1', `bpy.data.objects['Solo'].location[0] += 0.001`)
  assert.equal((await hub.runExport(me().id, seen.plan, target())).why, 'stale')
  await json('1', `bpy.data.objects['Solo'].location[0] = 1`)
  // geometry nodes that only show instances: the exporter would leave them out
  await py(`
o = bpy.data.objects['Knife']
g = bpy.data.node_groups.new('G', 'GeometryNodeTree')
g.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
g.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
i, p, r = g.nodes.new('NodeGroupInput'), g.nodes.new('GeometryNodeInstanceOnPoints'), g.nodes.new('NodeGroupOutput')
g.links.new(i.outputs[0], p.inputs['Points'])
g.links.new(i.outputs[0], p.inputs['Instance'])
g.links.new(p.outputs[0], r.inputs[0])
o.modifiers.new('N', 'NODES').node_group = g
`)
  assert.equal((await save(['Knife'], 'no.fbx')).why, 'instancer')
  await json('1', `(lambda o: o.modifiers.remove(o.modifiers['N']))(bpy.data.objects['Knife'])`)
  // broken on purpose while exporting
  await json('1', `from aihub_link import fbx\naddon.kept = fbx.SETTINGS['axis_up']\nfbx.SETTINGS['axis_up'] = 'nonsense'`)
  assert.equal((await save(['Solo'], 'no.fbx')).why, 'export-failed')
  await json('1', `from aihub_link import fbx\nfbx.SETTINGS['axis_up'] = addon.kept\naddon.kept = fbx.only\nfbx.only = lambda *a: False`)
  assert.equal((await save(['Solo'], 'no.fbx')).why, 'export-other')
  await json('1', `from aihub_link import fbx\nfbx.only = addon.kept`)
  assert.deepEqual([await temps(), existsSync(join(room, 'no.fbx'))], [[], false])
  ok('거절과 실패: 숨김·모양 아님·복제·없는 이름·카드 뒤 달라짐·내보내기 오류. 남는 파일 없음')

  await py('bpy.ops.wm.save_mainfile()')
  const big = await save(['Many'], 'many.fbx')
  assert.ok(big.plan?.faces > 300_000 && big.size > 3 * 1024 * 1024, `${big.why}`)
  await json('1', `bpy.data.objects['Many'].modifiers['R'].count = 4`)
  assert.equal((await save(['Many'], 'no.fbx')).why, 'too-many-faces')
  await json('1', `bpy.data.objects['Many'].modifiers['S'].levels = 0`)
  assert.equal(await json('addon.S.held is None'), true)
  ok(`큰 것: 면 ${big.plan.faces}개, ${(big.size / 1024 / 1024).toFixed(1)}MB, ${(big.ms / 1000).toFixed(1)}초. 50만 개 넘으면 거절`)

  // from another file, only looked at
  await py(`
w = bpy.context.window_manager.windows[0]
lib = ${JSON.stringify(join(tmp, 'lib.blend'))}
one = bpy.data.objects.new('Far', bpy.data.meshes['Solo_mesh'].copy())
bpy.data.libraries.write(lib, {one})
bpy.data.objects.remove(one)
with bpy.data.libraries.load(lib, link=True) as (src, dst):
    dst.objects = ['Far']
w.scene.collection.objects.link(dst.objects[0])
bpy.ops.wm.save_mainfile()
`)
  const far = await save(['Far'], 'far.fbx')
  assert.ok(far.plan, far.why)
  await json('1', `bpy.context.window_manager.windows[0].scene.collection.objects.link(bpy.data.objects.new('Far', bpy.data.meshes['Solo_mesh']))`)
  assert.equal((await save(['Far'], 'no.fbx')).why, 'same-name')
  ok('다른 파일에서 연결해 온 물체는 되고, 같은 이름이 둘이면 거절')

  if (process.argv[3]) {
    // [name, vertices in the world] of what each file should hold
    const want = JSON.parse(await py(`
import json
w = bpy.context.window_manager.windows[0]
out = {}
with bpy.context.temp_override(window=w):
    g = bpy.context.evaluated_depsgraph_get()
    for name in ${JSON.stringify([...new Set(Object.values(files).flat())])}:
        o = bpy.data.objects[name].evaluated_get(g)
        out[name] = [list(o.matrix_world @ v.co) for v in o.data.vertices]
out = json.dumps(out)
`))
    const project = join(tmp, 'unity')
    mkdirSync(join(project, 'Assets/Editor'), { recursive: true })
    for (const file of Object.keys(files)) cpSync(join(room, file), join(project, 'Assets', file))
    writeFileSync(join(project, 'Assets/Editor/Look.cs'), String.raw`using System.IO; using System.Text; using System.Globalization; using UnityEditor; using UnityEngine;
public static class Look { public static void Run() {
  var s = new StringBuilder();
  foreach (var path in Directory.GetFiles("Assets", "*.fbx")) {
    var o = Object.Instantiate(AssetDatabase.LoadAssetAtPath<GameObject>(path.Replace('\\', '/')));
    foreach (var f in o.GetComponentsInChildren<MeshFilter>()) {
      var e = f.transform.eulerAngles; var k = f.transform.localScale;
      s.Append(Path.GetFileName(path) + "\t" + f.name + "\t" + string.Format(CultureInfo.InvariantCulture, "{0:0.##},{1:0.##},{2:0.##}|{3:0.###},{4:0.###},{5:0.###}", e.x, e.y, e.z, k.x, k.y, k.z) + "\t");
      foreach (var v in f.sharedMesh.vertices) { var p = f.transform.TransformPoint(v); s.Append(string.Format(CultureInfo.InvariantCulture, "{0:R},{1:R},{2:R} ", p.x, p.y, p.z)); }
      s.Append("\n");
    }
  }
  File.WriteAllText("out.txt", s.ToString());
} }`)
    const u = spawnSync(process.argv[3], ['-batchmode', '-nographics', '-quit', '-projectPath', project, '-executeMethod', 'Look.Run', '-logFile', join(tmp, 'unity.log')], { timeout: 600_000 })
    assert.ok(existsSync(join(project, 'out.txt')), `Unity 가 끝내지 못함 (${u.status}): ${existsSync(join(tmp, 'unity.log')) ? readFileSync(join(tmp, 'unity.log'), 'utf8').slice(-1500) : ''}`)
    const rows = readFileSync(join(project, 'out.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t'))
    /** the farthest any point of a is from the nearest one of b */
    const off = (a, b) => Math.max(...a.map((p) => Math.min(...b.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))))
    for (const [file, names] of Object.entries(files)) {
      const mine = rows.filter((r) => r[0] === file)
      assert.equal(mine.length, names.length, file)
      for (const name of names) {
        // what is alone at the top is named after its file
        const row = mine.length === 1 ? mine[0] : mine.find((r) => r[1] === name) ?? mine.find((r) => r[1].endsWith('(Clone)'))
        assert.ok(row, `${file} ${name}: ${mine.map((r) => r[1])}`)
        const got = row[3].trim().split(' ').map((p) => p.split(',').map(Number))
        const should = want[name].map(([a, b, c]) => [-a, c, -b])
        const far = Math.max(off(got, should), off(should, got))
        console.log(`  ${file} ${name}: 가장 먼 꼭짓점 차이 ${far.toExponential(1)}, 회전|크기 ${row[2]}`)
        assert.ok(far < 1e-3, `${file} ${name} ${far}`)
      }
    }
    ok('Unity 로 가져온 꼭짓점이 모두 Blender 와 같은 곳')
  }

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

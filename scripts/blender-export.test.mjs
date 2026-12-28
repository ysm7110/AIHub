// 내보낸 FBX 를 둘 곳 확인과 쓰기(앱·Blender 없이, 임시 폴더): node scripts/blender-export.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
registerHooks({
  resolve: (id, context, next) => next(id.startsWith('.') && !/\.[a-z]+$/i.test(id) ? id + '.ts' : id, context),
  load: (url, context, next) => (url.startsWith('file:') && url.endsWith('.json') ? { format: 'module', source: `export default ${readFileSync(fileURLToPath(url), 'utf8')}`, shortCircuit: true } : next(url, context))
})
const src = (p) => import(pathToFileURL(join(root, 'src/main/extTools/servers', `${p}.ts`)).href)
const { exportNames, exportParts } = await src('blenderCore')
const { findPlace, writeNew } = await src('blenderExport')

const TMP = realpathSync.native(mkdtempSync(join(tmpdir(), 'aihub-bl-export-')))
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }))
let n = 0
const test = (name, f) => {
  f()
  n++
  if (process.env.T) console.log('통과:', name)
}
let nth = 0
/** a room's folder with models/ in it */
const room = () => {
  const dir = join(TMP, `r${++nth}`)
  mkdirSync(join(dir, 'models'), { recursive: true })
  return dir
}
const place = (dir, path) => {
  const p = findPlace(dir, path)
  assert.ok(p.ok, `${path}: ${p.text}`)
  return p.place
}
const refused = (dir, path, why) => {
  const p = findPlace(dir, path)
  assert.ok(!p.ok, `${path} 를 받음`)
  assert.match(p.text, why, path)
}
const DATA = Buffer.from('fbx!'.repeat(1000))

test('이름 목록과 경로의 글자', () => {
  assert.deepEqual(exportNames('["Body","팔.001"]'), ['Body', '팔.001'])
  for (const bad of ['Body', '[]', '["a","a"]', '["a",1]', '[""]', '["a\\u202eb"]', JSON.stringify(Array(21).fill(0).map(String)), JSON.stringify(Array.from({ length: 21 }, (_, i) => `o${i}`)), ['Body'], undefined]) assert.equal(exportNames(bad), null, String(bad))
  assert.deepEqual(exportParts('models/robot.fbx'), ['models', 'robot.fbx'])
  assert.deepEqual(exportParts('모델\\로봇 1.FBX'), ['모델', '로봇 1.FBX'])
  for (const bad of ['', '/x.fbx', 'C:/x.fbx', 'C:x.fbx', '\\\\server\\s\\x.fbx', '../x.fbx', 'a/../x.fbx', './x.fbx', 'a//x.fbx', 'x.fbx ', 'x.fbx.', ' x.fbx', 'a /x.fbx', 'x.fbx:y.fbx', 'x?.fbx', 'x*.fbx', 'con.fbx', 'NUL.x.fbx', 'aux /x.fbx', 'com1.fbx', 'LPT\u00b9.fbx', 'nul/x.fbx', 'conin$.fbx', 'a\u202eb.fbx', 'a\u200bb.fbx', 'a\nb.fbx', 'a\u3164.fbx', '.git/x.fbx', 'a/.GIT/x.fbx', 'x.obj', 'x', '.fbx', 'x.fbx/y', `${'x'.repeat(250)}.fbx`]) assert.ok('why' in exportParts(bad), JSON.stringify(bad))
  for (const good of ['console.fbx', 'com10.fbx', 'a.b.fbx', '.gitx/a.fbx', '-x.fbx']) assert.ok(Array.isArray(exportParts(good)), good)
})
test('있는 폴더에 새 파일로만: 쓰고, 두 번째는 거절하며 빈 이름을 알려 줌', () => {
  const dir = room()
  const p = place(dir, 'models/robot.fbx')
  assert.deepEqual([p.file, p.dir], ['models/robot.fbx', join(dir, 'models')])
  assert.deepEqual(writeNew(p, DATA), { did: 'yes' })
  assert.ok(readFileSync(join(dir, 'models/robot.fbx')).equals(DATA))
  refused(dir, 'models/ROBOT.fbx', /이미 있어.*models\/ROBOT_02\.fbx/)
  writeFileSync(join(dir, 'models/Robot_02.fbx'), 'mine')
  refused(dir, 'models/robot_02.fbx', /robot_03\.fbx/)
  mkdirSync(join(dir, 'folder.fbx'))
  refused(dir, 'folder.fbx', /이미 있어/)
  refused(dir, 'nowhere/x.fbx', /폴더가 없어/)
  refused(dir, 'models/robot.fbx/x.fbx', /폴더가 없어/)
  assert.ok(!existsSync(join(dir, 'nowhere')))
  assert.equal(place(dir, 'top.fbx').file, 'top.fbx')
  refused(join(dir, 'gone'), 'x.fbx', /확인하지 못해/)
})
test('Unity 가 관리하는 폴더와 .git 안은 거절, 그 옆은 됨', () => {
  const dir = room()
  for (const d of ['Game/Assets/Models', 'Game/ProjectSettings', 'Game/Packages/x', 'Game/Library', 'Game/Art', 'Other/Assets']) mkdirSync(join(dir, d), { recursive: true })
  for (const p of ['Game/Assets/a.fbx', 'Game/assets/Models/a.fbx', 'Game/Packages/x/a.fbx', 'Game/Library/a.fbx', 'Game/ProjectSettings/a.fbx']) if (existsSync(join(dir, dirname(p)))) refused(dir, p, /asset_import/)
  for (const p of ['Game/a.fbx', 'Game/Art/a.fbx', 'Other/Assets/a.fbx']) place(dir, p)
  // 방 자체가 그 안이어도
  refused(join(dir, 'Game/Assets/Models'), 'a.fbx', /asset_import/)
  mkdirSync(join(dir, '.git/hooks'), { recursive: true })
  refused(join(dir, '.git/hooks'), 'a.fbx', /git/)
})
test('경로 중간의 링크는 폴더 안을 가리켜도 거절', () => {
  const [dir, out] = [room(), room()]
  symlinkSync(out, join(dir, 'away'), 'junction')
  symlinkSync(join(dir, 'models'), join(dir, 'near'), 'junction')
  symlinkSync(join(dir, 'gone'), join(dir, 'dead'), 'junction')
  mkdirSync(join(out, 'deep'))
  for (const p of ['away/x.fbx', 'away/deep/x.fbx', 'near/x.fbx', 'dead/x.fbx']) refused(dir, p, /링크/)
  assert.deepEqual(readdirSync(join(out, 'models')), [])
  // 방 폴더 자체는 링크여도 실제 위치로
  symlinkSync(dir, join(TMP, 'door'), 'junction')
  assert.equal(place(join(TMP, 'door'), 'models/x.fbx').dir, join(dir, 'models'))
})
test('카드 뒤에 달라지면 쓰지 않음: 같은 이름, 바꿔치기한 폴더, 링크', () => {
  const dir = room()
  const at = join(dir, 'models')
  let p = place(dir, 'models/x.fbx')
  writeFileSync(join(at, 'X.fbx'), 'mine')
  assert.equal(writeNew(p, DATA).did, 'no')
  assert.equal(readFileSync(join(at, 'X.fbx'), 'utf8'), 'mine')
  p = place(dir, 'models/y.fbx')
  renameSync(at, join(dir, 'old'))
  mkdirSync(at)
  assert.match(writeNew(p, DATA).text, /폴더가 바뀌어/)
  assert.deepEqual(readdirSync(at), [])
  const out = room()
  p = place(dir, 'models/y.fbx')
  rmSync(at, { recursive: true })
  symlinkSync(out, at, 'junction')
  assert.match(writeNew(p, DATA).text, /링크/)
  assert.deepEqual(readdirSync(out), ['models'])
})
test('마지막 확인과 쓰기 사이의 틈: 있던 파일은 그대로, 밖에 생긴 빈 파일은 지움', () => {
  // 같은 이름의 파일이 생김
  let dir = room()
  let at = join(dir, 'models')
  let r = writeNew(place(dir, 'models/x.fbx'), DATA, (s) => s === 'looked' && writeFileSync(join(at, 'x.fbx'), 'mine'))
  assert.match(r.text, /같은 이름의 파일이 생겨/)
  assert.equal(readFileSync(join(at, 'x.fbx'), 'utf8'), 'mine')
  // 폴더가 밖을 가리키는 링크로 바뀜
  const out = room()
  r = writeNew(place(dir, 'models/y.fbx'), DATA, (s) => {
    if (s !== 'looked') return
    renameSync(at, join(dir, 'old'))
    symlinkSync(out, at, 'junction')
  })
  assert.equal(r.did, 'no')
  assert.deepEqual(readdirSync(out), ['models'], '내용이 나가지도, 빈 파일이 남지도 않음')
  // 쓰는 동안에는 다른 쪽이 그 파일을 열거나 옮기거나 지울 수 없고, 폴더도 옮길 수 없음(Windows 의 잠금)
  dir = room()
  at = join(dir, 'models')
  const held = []
  r = writeNew(place(dir, 'models/v.fbx'), DATA, (s) => {
    if (process.platform !== 'win32' || (s !== 'open' && s !== 'written')) return
    const v = join(at, 'v.fbx')
    for (const f of [() => unlinkSync(v), () => renameSync(v, join(dir, 'v.fbx')), () => renameSync(at, join(dir, 'moved')), () => writeFileSync(v, 'mine')]) {
      try {
        f()
        held.push('됨')
      } catch {
        held.push('막힘')
      }
    }
  })
  assert.deepEqual([r.did, held], ['yes', Array(process.platform === 'win32' ? 8 : 0).fill('막힘')])
  assert.ok(readFileSync(join(at, 'v.fbx')).equals(DATA))
  // 지우려고 놓은 사이 다른 것으로 바뀜: 남의 파일은 지우지 않고 확인 필요
  dir = room()
  at = join(dir, 'models')
  r = writeNew(place(dir, 'models/z.fbx'), DATA, (s) => {
    if (s === 'written') throw new Error('disk')
    if (s !== 'let go') return
    unlinkSync(join(at, 'z.fbx'))
    writeFileSync(join(at, 'z.fbx'), 'mine')
  })
  assert.deepEqual([r.did, readFileSync(join(at, 'z.fbx'), 'utf8')], ['left', 'mine'])
  // 쓰다가 실패하면 남기지 않음
  r = writeNew(place(dir, 'models/w.fbx'), DATA, (s) => {
    if (s === 'written') throw new Error('disk')
  })
  assert.deepEqual([r.did, existsSync(join(at, 'w.fbx'))], ['no', false])
})

console.log(`blender-export: ${n}개 통과`)

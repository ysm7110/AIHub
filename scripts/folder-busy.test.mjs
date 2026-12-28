// 같은 프로젝트에서 다른 방이 작업 중 안내 (앱·AI·git 없이): node scripts/folder-busy.test.mjs
// 앞쪽 = 겹침 판단(folderBusyCore), 뒤쪽 = 진짜 folderBusy·runCore 에 가짜 방·git·Unity 를 물려 채널과 신호 확인
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const hooks = registerHooks({ resolve: (id, ctx, next) => next(id.startsWith('.') && !/\.[a-z]+$/i.test(id) ? `${id}.ts` : id, ctx) })
const core = { ...(await import('../src/main/claudeCode/folderBusyCore.ts')) }
hooks.deregister()
const { busyNames, sameProject, unityAbove } = core

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const noop = () => {}
let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

// GitHub 검사는 Linux 에서 돔: 같은 폴더를 그 PC 의 방식으로 적음 (C:\repo\a → /repo/a)
const w = (p) => (process.platform === 'win32' ? p : `/${p.slice(3).replaceAll('\\', '/')}`)
// 가짜 폴더: 접두사로 git 맨 위 / Unity 프로젝트를 정함
const inside = (list) => (f) => list.find((t) => f === t || f.startsWith(t + sep)) ?? null
const GIT = [w('C:\\repo'), w('C:\\repo-worktree'), w('C:\\other')]
const UNITY = [w('C:\\repo\\GameA'), w('C:\\repo\\GameB'), w('C:\\plain\\Game')]
const asked = []
const places = { unity: inside(UNITY), top: async (f) => (asked.push(f), inside(GIT)(f)) }
const no = { unity: () => null, top: async () => null }

await test('겹침 순서: 폴더 포함 → 둘 다 Unity 면 Unity 폴더 → git 맨 위', async () => {
  assert.equal(await sameProject(w('C:\\repo\\a'), w('C:\\repo\\a'), places), true)
  assert.equal(await sameProject(w('C:\\repo'), w('C:\\repo\\GameA'), places), true) // 한쪽이 안에 있으면 끝
  assert.equal(await sameProject(w('C:\\repo\\GameA\\Assets'), w('C:\\repo\\GameA\\Packages'), places), true)
  assert.equal(await sameProject(w('C:\\repo\\GameA'), w('C:\\repo\\GameB'), places), false) // 같은 저장소, 다른 게임
  assert.deepEqual(asked, []) // 여기까지는 git 을 켜지 않음
  assert.equal(await sameProject(w('C:\\repo\\a'), w('C:\\repo\\b'), places), true)
  assert.equal(await sameProject(w('C:\\repo\\GameA'), w('C:\\repo\\docs'), places), true) // 한쪽만 Unity 면 git
})
await test('worktree·다른 저장소·이름만 비슷한 폴더는 안 셈, git 이 없어도 폴더와 Unity 로 판단', async () => {
  assert.equal(await sameProject(w('C:\\repo\\a'), w('C:\\repo-worktree\\a'), places), false)
  assert.equal(await sameProject(w('C:\\repo\\a'), w('C:\\other'), places), false)
  assert.equal(await sameProject(w('C:\\x'), w('C:\\y'), no), false)
  assert.equal(await sameProject(w('C:\\x'), w('C:\\x\\sub'), no), true)
  assert.equal(await sameProject(w('C:\\x'), w('C:\\xy'), no), false)
  assert.equal(await sameProject(w('C:\\plain\\Game\\a'), w('C:\\plain\\Game\\b'), { ...no, unity: places.unity }), true)
  if (process.platform === 'win32') assert.equal(await sameProject(w('C:\\Repo\\A'), 'c:\\repo\\a', no), true)
})

await test('Unity 프로젝트는 아무리 깊은 하위 폴더에서도 찾음(가장 가까운 것), 없으면 null', async () => {
  const files = ['GameA', 'GameB'].map((g) => join(root, g, 'ProjectSettings', 'ProjectVersion.txt'))
  const up = (...p) => unityAbove(join(root, ...p), (f) => files.includes(f))
  assert.equal(up('GameA', 'Assets', 'Scripts', 'Combat', 'Ai'), join(root, 'GameA'))
  assert.equal(up('GameA'), join(root, 'GameA'))
  assert.equal(up('docs', 'a'), null)
  const deep = { unity: (f) => unityAbove(f, (x) => files.includes(x)), top: async () => root }
  const at = (g, d) => join(root, g, 'Assets', 'Scripts', d)
  assert.equal(await sameProject(at('GameA', 'Combat'), at('GameB', 'Combat'), deep), false)
  assert.equal(await sameProject(at('GameA', 'Combat'), at('GameA', 'Ui'), { ...deep, top: async () => null }), true)
})

const R = (roomId, f = {}) => ({ roomId, name: roomId, teamId: null, folder: w('C:\\repo\\b'), permission: 'edit', ...f })
const me = (permission = 'ask') => ({ id: 'me', folder: w('C:\\repo\\a'), permission })
await test('누구를 세나: 읽기만 실행·내 방은 빼고, 회의는 한 번만', async () => {
  assert.deepEqual(await busyNames(me(), [R('me'), R('A'), R('B', { permission: 'ask' }), R('C', { permission: 'read' }), R('D', { folder: w('C:\\other') })], places), ['A', 'B'])
  assert.deepEqual(await busyNames(me('read'), [R('A')], places), [])
  assert.deepEqual(await busyNames(me(), [R('t1', { teamId: 'T', name: '회의' }), R('t2', { teamId: 'T', name: '회의' })], places), ['회의'])
  assert.deepEqual(await busyNames(me(), [R('t1', { teamId: 'T', name: '회의', permission: 'read' })], places), [])
  assert.deepEqual(await busyNames(me(), [R('1', { name: '같은 이름' }), R('2', { name: '같은 이름' })], places), ['같은 이름', '같은 이름'])
})

// ---------- 채널과 신호 ----------
function load(file, modules) {
  const code = readFileSync(join(root, 'src/main', `${file}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, (name) => {
    if (name.startsWith('node:')) return require(name)
    const mod = modules[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  })
  return exports
}
const defaults = JSON.parse(readFileSync(join(root, 'config/error-explain.default.json'), 'utf8')).notices
let notices = defaults
const db = new Map(
  [
    { id: 'me', name: '내 방', cwd: w('C:\\repo\\a'), permission: 'ask' },
    { id: 'A', name: 'A', cwd: w('C:\\repo\\b'), permission: 'read' }, // 방은 읽기만, 실행은 따로
    { id: 'B', name: 'B', cwd: w('C:\\repo\\c'), permission: 'edit' },
    { id: 'T1', name: '회의 · Claude', cwd: w('C:\\repo\\d'), permission: 'read', teamId: 'T' }
  ].map((r) => [r.id, r])
)
const sent = []
const handlers = new Map()
let tops = 0
const m = {
  folderBusyCore: core,
  runAuth: { noticeText: (k) => notices[k] ?? '' },
  handle: { handle: (c, f) => handlers.set(c, f) },
  git: { repoTop: async (f) => (tops++, f.startsWith(w('C:\\repo')) ? w('C:\\repo') : Promise.reject(new Error('git 없음'))) },
  roomHelpers: { realFolder: (p) => p },
  rooms: { getRoom: (id) => db.get(id) ?? null, checkId: (v) => { if (typeof v !== 'string' || !/^[\w-]{1,64}$/.test(v)) throw new Error('잘못된 방 ID'); return v } },
  teamStore: { getTeam: () => ({ name: '주간 회의' }) },
  unity: { detectCwd: () => ({ isUnity: false }) },
  mainWindow: { getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_c, v) => sent.push(v) } }) }
}
m.runCore = load('claudeCode/runCore', m)
const { runs, newRun } = m.runCore
load('claudeCode/folderBusy', m).registerFolderBusyIpc()
const ask = (roomId = 'me') => handlers.get('cc:folderBusy')({ roomId })
const start = (id, permission, cwd) => runs.set(id, Object.assign(newRun(id, 'claude', permission), { cwd }))
const signals = () => sent.splice(0).filter((e) => e.type === 'folder-busy').length

await test('실제 실행의 권한 기준: 읽기 방의 수정 실행은 세고, 읽기 실행은 신호도 없음', async () => {
  assert.deepEqual(await ask(), { names: [], text: '' })
  start('A', 'read')
  assert.deepEqual((await ask()).names, [])
  runs.delete('A')
  assert.equal(signals(), 0)
  start('A', 'edit')
  assert.deepEqual(await ask(), { names: ['A'], text: defaults.folderBusy })
  assert.equal(signals(), 1)
})
await test('여럿·회의 이름·끝나면 신호와 함께 사라짐, git 은 폴더마다 한 번', async () => {
  start('B', 'ask')
  start('T1', 'edit')
  assert.deepEqual(await ask(), { names: ['A', 'B', '주간 회의'], text: defaults.folderBusyMore })
  const before = tops
  await ask()
  assert.equal(tops, before)
  signals()
  for (const id of ['A', 'B', 'T1']) runs.delete(id)
  assert.equal(signals(), 3)
  runs.delete('A') // 이미 없는 것은 조용
  assert.equal(signals(), 0)
  assert.deepEqual((await ask()).names, [])
})
await test('실행 중 폴더를 바꾼 방은 실행이 일하는 폴더로 판단', async () => {
  start('A', 'edit', 'D:\\else')
  assert.deepEqual((await ask()).names, [])
  runs.delete('A')
})
await test('빈 문구 = 끔, 휴지통 방·없는 방·참가자 방은 빈 목록, 이상한 id 는 거절, 경로는 안 나감', async () => {
  start('A', 'edit')
  notices = { ...defaults, folderBusy: ' ' }
  assert.deepEqual(await ask(), { names: [], text: '' })
  notices = defaults
  assert.deepEqual((await ask('T1')).names, [])
  assert.deepEqual((await ask('none')).names, [])
  await assert.rejects(async () => ask('../x'))
  assert.ok(!JSON.stringify(await ask()).includes('repo'))
  db.delete('A') // 휴지통으로 옮겨져 멈추는 중
  assert.deepEqual((await ask()).names, [])
})
console.log(`OK ${n}`)
process.exit(0)

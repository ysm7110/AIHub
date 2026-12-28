// 동영상 첨부, 앱·AI 없이: node scripts/video-attach.test.mjs (Node 22.18+). 기획: docs/plans/2026-12-28-video-attach.md
// 진짜 파일 복사·대기줄·실행기·도우미 스크립트를 쓰고, 가짜는 AI 프로그램(SDK, agy)과 방 저장소뿐
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } = fs
const hooks = registerHooks({
  resolve: (id, context, next) => {
    if (!id.startsWith('.') || /\.[a-z]+$/i.test(id)) return next(id, context)
    try {
      return next(id + '.ts', context)
    } catch {
      return next(id + '/index.ts', context)
    }
  }
})
const ipc = { ...(await import('../src/shared/ipc/cc.ts')) }
const videoView = { ...(await import('../src/shared/videoView.ts')) }
const core = { ...(await import('../src/main/claudeCode/videoStoreCore.ts')) }
const collabCore = { ...(await import('../src/main/codex/collabCore.ts')) }
const flagsCore = { ...(await import('../src/main/antigravity/flagsCore.ts')) }
const winSandboxCore = { ...(await import('../src/main/codex/winSandboxCore.ts')) }
const [bgWaitCore, board, summarize, serverCore] = await Promise.all(
  ['claudeCode/bgWaitCore', 'claudeCode/board', 'claudeCode/summarize', 'extTools/serverCore'].map(async (p) => ({ ...(await import(`../src/main/${p}.ts`)) }))
)
hooks.deregister()

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(root, 'resources', 'aihub-agents-mcp.cjs')
const helper = require(SCRIPT)
const config = (name) => JSON.parse(readFileSync(join(root, 'config', name), 'utf8'))
const T = config('attachments.default.json').text
const HOW = config('subagents.default.json').videoHowTo
const TMP = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'video-attach-')))
process.on('exit', () => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
const DATA = join(TMP, 'data')
const SRC = join(TMP, 'src')
const WORK = join(TMP, 'work')
for (const d of [DATA, SRC, WORK]) mkdirSync(d)

const noop = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, what) => {
  for (let i = 0; i < 1000 && !f(); i++) await sleep(5)
  assert.ok(f(), what)
}
let n = 0
const test = async (name, fn) => {
  await fn()
  console.log(`ok ${++n} - ${name}`)
}

// ---------- 가짜 영상 머리 ----------
const ftyp = (major, ...more) => {
  const b = Buffer.alloc(16 + more.length * 4)
  b.writeUInt32BE(b.length, 0)
  b.write('ftyp' + major, 4, 'latin1')
  more.forEach((x, i) => b.write(x, 16 + i * 4, 'latin1'))
  return b
}
const ebml = (doc) => {
  const body = Buffer.concat([Buffer.from([0x42, 0x86, 0x81, 1, 0x42, 0x82, 0x80 | doc.length]), Buffer.from(doc)])
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | body.length]), body])
}
const pad = (b, size = 64) => Buffer.concat([b, Buffer.alloc(size)])
const MP4 = pad(ftyp('isom', 'isom', 'avc1'))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const file = (name, data) => {
  const p = join(SRC, name)
  writeFileSync(p, data)
  return p
}
const link = (to, at) => symlinkSync(to, at, 'junction')

// ---------- 진짜 main 파일들, 가짜 바깥 ----------
const room = { id: 'r', name: '방', cwd: WORK, engine: 'claude', permission: 'ask', effort: 'default', sessionId: null, model: 'haiku', modelSlug: '', rules: [], planFirst: false, helpers: [] }
const messages = []
let queueRows = []
let agyOn = true
/** 실행 순간 실제로 쓸 수 있는 도우미 (null = 하나도 없음) */
let ready = null
const listeners = new Map()
const hubEvents = { on: (k, f) => listeners.set(k, [...(listeners.get(k) ?? []), f]), emit: (k, v) => (listeners.get(k) ?? []).forEach((f) => f(v)) }
let free = null
let onRead = null
const m = {
  ipc, videoView, videoStoreCore: core, collabCore, flagsCore, winSandboxCore, bgWaitCore, board, summarize, serverCore,
  electron: { app: { getPath: () => DATA }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) } },
  events: { hubEvents },
  db: { getDb: () => ({ prepare: (sql) => ({ all: () => queueRows, run: (...a) => { if (sql.startsWith('INSERT')) queueRows = [{ room_id: a[0], items: a[1] }]; else queueRows = [] } }) }) },
  rooms: {
    getRoom: (id) => (id === room.id ? room : null), permsOf: () => ['read', 'ask', 'edit'], setSessionId: noop,
    addMessage: (roomId, role, text, tool, attachments) => (messages.push({ roomId, role, text, id: messages.length + 1, tool, attachments }), messages.at(-1)),
    updateToolMessage: (x, tool) => ({ ...x, tool })
  },
  models: { supportedEffort: (r) => ({ effort: r.effort }), settingLabel: () => '', idLabel: (x) => x },
  exe: { exePath: async () => 'claude.exe', codexExePath: async () => 'codex.exe', agyAllowed: () => agyOn },
  runAuth: { noticeText: () => '', loginLost: () => false, reportRun: noop },
  extTools: { planExt: async () => ({ off: [] }), extGuarded: () => false },
  roomHelpers: { writeLive: noop, prepareHelpers: async () => ready && { mode: 'review', helpers: ready, maxCalls: 3, timeoutSec: 60, paths: { exe: process.execPath, script: SCRIPT, data: DATA } } }
}
let asked = []
let answer = [{ type: 'result', subtype: 'success', result: '', session_id: 's' }]
let gate = Promise.resolve()
m['claude-agent-sdk'] = {
  query: ({ prompt }) => {
    const it = prompt[Symbol.asyncIterator]()
    return {
      async *[Symbol.asyncIterator]() {
        asked.push((await it.next()).value.message.content)
        yield { type: 'system', subtype: 'init', session_id: 's', model: 'haiku' }
        await gate
        yield* answer
      },
      getContextUsage: async () => ({}), mcpServerStatus: async () => [], interrupt: async () => ({})
    }
  }
}
function load(path) {
  const code = readFileSync(join(root, 'src/main', `${path}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } })
  const exports = {}
  const resolve = (name) => {
    if (name === 'node:fs/promises') {
      return { ...require(name), statfs: async (p) => (free === null ? require(name).statfs(p) : { bavail: free, bsize: 1 }), readdir: async (...a) => { onRead?.(); return require(name).readdir(...a) } }
    }
    if (name.startsWith('node:')) return require(name)
    if (name.endsWith('.json')) return config(name.split('/').at(-1))
    const mod = m[name.split('/').at(-1)] ?? {}
    return new Proxy(mod, { get: (t, k) => (k === '__esModule' ? true : (t[k] ?? noop)) })
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}
const store = (m.videoStore = load('claudeCode/videoStore'))
const att = (m.attachments = load('claudeCode/attachments'))
m.runCore = load('claudeCode/runCore')
const agy = load('antigravity/runner')
m.runner = load('claudeCode/runner')
const midrun = load('claudeCode/midrun')
const { runs } = m.runCore
const attach = async (p, keep = [], roomId = 'r') => att.attachPaths(roomId, keep, [p].flat())
const files = (kind, roomId = 'r') => (existsSync(join(DATA, kind, roomId)) ? readdirSync(join(DATA, kind, roomId)) : [])
const video = async (name = '장면.mp4', data = MP4) => att.prepare('r', [(await attach(file(name, data))).added[0].id]).prepared
const reset = () => {
  store.clearVideos()
  messages.length = 0
  asked = []
  ready = null
  agyOn = true
  gate = Promise.resolve()
  answer = [{ type: 'result', subtype: 'success', result: '', session_id: 's' }]
  Object.assign(room, { engine: 'claude', helpers: [], compareGroupId: undefined, sessionId: null })
}

await test('형식: 내용만 보고 판단, 사진·소리·mkv·잘린 파일은 거절', () => {
  const s = core.sniffVideo
  for (const b of ['isom', 'mp42', 'avc1', 'iso6', 'M4V ']) assert.equal(s(pad(ftyp(b))), 'mp4', b)
  assert.equal(s(pad(ftyp('M4V ', 'M4A ', 'mp42'))), 'mp4')
  assert.equal(s(pad(ftyp('qt  ', 'qt  '))), 'mov')
  assert.equal(s(pad(ebml('webm'))), 'webm')
  for (const b of ['heic', 'avif', 'mif1', 'M4A ', 'M4B ', 'crx ', 'zzzz']) assert.equal(s(pad(ftyp(b, 'mp42'))), null, b)
  for (const b of ['M4A ', 'heic', 'avif']) assert.equal(s(pad(ftyp('mp42', b))), null, `mp42+${b}`)
  assert.equal(s(pad(ebml('matroska'))), null)
  for (const b of [Buffer.alloc(0), ftyp('isom').subarray(0, 12), ftyp('isom', 'isom', 'avc1').subarray(0, 20), ebml('webm').subarray(0, 14), pad(Buffer.from('글자 파일')), pad(PNG)]) assert.equal(s(b), null)
})

await test('어느 AI 가 보나: 표 전체와 소리 안내', () => {
  const v = videoView.videoViewOf
  for (const e of ['codex', 'antigravity']) for (const h of [undefined, [], ['claude']]) assert.deepEqual(v(e, h), { by: 'self', watcher: e })
  assert.deepEqual(v('claude', ['codex', 'antigravity']), { by: 'helper', watcher: 'antigravity' })
  assert.deepEqual(v('claude', ['codex']), { by: 'helper', watcher: 'codex' })
  for (const h of [undefined, [], ['claude']]) assert.deepEqual(v('claude', h), { by: 'none' })
  assert.deepEqual([v('codex'), v('antigravity'), v('claude'), v('claude', ['codex'])].map(videoView.videoSoundUnsure), [true, false, false, true])
})

await test('붙이기: 붙인 자리에만 복사, 두 번째 영상·이름만 mp4·200MB 초과는 이유와 함께 거절', async () => {
  reset()
  const a = await attach(file('장면.txt', MP4)) // 이름이 달라도 내용으로
  assert.deepEqual(a.errors, [])
  assert.deepEqual(a.added, [{ id: a.added[0].id, name: '장면.txt', kind: 'video', size: MP4.length }]) // 경로는 화면에 안 줌
  assert.match(files('cc-video-staged')[0], /^[0-9a-f-]{36}\.mp4$/)
  assert.deepEqual(files('cc-video'), [])
  assert.deepEqual(readFileSync(join(DATA, 'cc-video-staged', 'r', files('cc-video-staged')[0])), MP4)
  const keep = [a.added[0].id]
  assert.deepEqual((await attach(file('둘.mp4', MP4), keep)).errors, ['둘.mp4: 동영상은 메시지 하나에 1개만 첨부할 수 있어요.'])
  assert.deepEqual((await attach(file('글.mp4', '그냥 글'), keep)).errors, [`글.mp4: 첨부할 수 있는 동영상(mp4·webm·mov)이 아니거나 손상됐어요.`])
  assert.equal(files('cc-video-staged').length, 1)
  att.discard(keep)
  assert.equal(files('cc-video-staged').length, 0) // × 는 바로 지움
  const max = ipc.CC_ATTACH_LIMITS.videoBytes
  const big = file('큰.mp4', MP4)
  truncateSync(big, max)
  const ok = await attach(big)
  assert.equal(ok.added[0].size, max)
  att.discard([ok.added[0].id])
  truncateSync(big, max + 1)
  assert.deepEqual((await attach(big)).errors, ['큰.mp4: 동영상은 200.0MB까지 첨부할 수 있어요.'])
  assert.equal(files('cc-video-staged').length, 0)
  rmSync(big)
})

await test('이미지·텍스트 첨부의 결과와 오류 문구는 그대로, 섞어도 됨', async () => {
  reset()
  const r = await attach([file('그림.png', PNG), file('글.md', '안녕'), file('영상.webm', pad(ebml('webm')))])
  assert.deepEqual(r.added.map((x) => x.kind), ['image', 'text', 'video'])
  const e = (await attach([SRC, join(SRC, '없음.txt'), file('가짜.png', MP4), file('x.bin', Buffer.alloc(9)), '상대.txt'], r.added.map((x) => x.id))).errors
  assert.deepEqual(e, [
    `${basename(SRC)}: 폴더는 첨부할 수 없어요.`, '없음.txt: 파일을 찾을 수 없어요.', '가짜.png: 이미지 파일이 아니거나 손상됐어요.',
    'x.bin: 이미지(png·jpg·gif·webp)나 텍스트·코드 파일만 첨부할 수 있어요.', '파일 경로가 올바르지 않아요.'
  ])
  const p = att.prepare('r', r.added.map((x) => x.id)).prepared
  assert.deepEqual(p.infos[2], { name: '영상.webm', kind: 'video', size: 64 + ebml('webm').length }) // 경로 없음
  assert.equal(p.files.length, 2)
  assert.throws(() => att.prepare('r', [r.added[2].id], true), /Claude 검토에는 UTF-8/)
  assert.throws(() => att.prepare('다른', [r.added[2].id]), /만료/)
  assert.equal(att.hasVideo([r.added[2].id]), true)
  assert.equal(att.hasVideo([r.added[0].id]), false)
  for (const bad of [undefined, 'x', [1, null]]) assert.equal(att.hasVideo(bad), false)
})

await test('보관 한도와 디스크 여유, 복사 중 방이 지워지면 남기지 않음', async () => {
  reset()
  const G = 1024 ** 3
  assert.equal(core.storeProblem(10, 2 * G - 10, 5 * G), null)
  assert.equal(core.storeProblem(11, 2 * G - 10, 5 * G), 'store')
  assert.equal(core.storeProblem(10, 0, G + 10), null)
  assert.equal(core.storeProblem(11, 0, G + 10), 'disk')
  free = G
  assert.deepEqual((await attach(file('a.mp4', MP4))).errors, [T.videoDisk.replace('{name}', 'a.mp4')])
  free = null
  onRead = () => att.forgetRoom('r')
  // 앞서 받은 그림까지 돌려주지 않음(이미 버렸으니 화면에 칩이 생기면 안 됨)
  assert.deepEqual(await attach([file('앞.png', PNG), file('뒤.mp4', MP4)]), { added: [], errors: [] })
  assert.equal((await attach(file('a.mp4', MP4))).added.length, 0)
  onRead = null
  assert.deepEqual(files('cc-video-staged'), [])
  // 첫 영상 복사 중 방 삭제: 같은 요청의 다음 영상도, 차례를 기다리던 요청도 복사하지 않음
  let once = true
  onRead = () => once && ((once = false), att.forgetRoom('r'))
  const a = attach([file('a.mp4', MP4), file('b.mp4', MP4)])
  const b = attach(file('c.mp4', MP4))
  assert.equal((await a).added.length + (await b).added.length, 0)
  // 복사 중 원본이 커지면(녹화 중) 처음 크기를 넘겨 쓰지 않고 거절
  onRead = () => writeFileSync(join(SRC, 'a.mp4'), pad(MP4, 5000))
  assert.deepEqual((await attach(file('a.mp4', MP4))).errors, [T.videoChanged.replace('{name}', 'a.mp4')])
  onRead = null
  assert.deepEqual(files('cc-video-staged'), [])
})

await test('기다리는 사이 방이 휴지통에 갔다 오면 옛 첨부 요청은 버려지고, 새로 붙인 첨부는 남음', async () => {
  reset()
  // 파일 고르기 창처럼 먼저 삭제 횟수를 잡아 둔 요청
  const born = att.deletionsOf('r')
  att.forgetRoom('r')
  const fresh = (await attach(file('새것.png', PNG))).added[0].id
  assert.deepEqual(await att.attachPaths('r', [], [file('옛것.png', PNG)], born), { added: [], errors: [] })
  assert.equal(att.prepare('r', [fresh]).prepared.infos.length, 1)
  // [그림 수정 요청]: 진짜 채널, 그림 경로를 확인하는 사이
  const dir = join(DATA, 'codex-images', 't')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'g.png'), PNG)
  const handlers = new Map()
  m.handle = { handle: (c, f) => handlers.set(c, f) }
  m.composed = { composedRoot: () => join(DATA, 'codex-images') }
  m.rooms.genImageOf = () => ({ path: join(dir, 'g.png'), name: 'g', size: 1 })
  load('codex/genImages').registerGenImageIpc()
  const ask = (keep) => handlers.get('cc:genImageAttach')({ roomId: 'r', messageId: 1, index: 0, keep })
  assert.equal((await ask([fresh])).added.length, 1) // 평소에는 붙음
  const late = ask([])
  att.forgetRoom('r')
  const mine = attach(file('새것2.png', PNG))
  assert.deepEqual(await late, { added: [], errors: [] })
  assert.equal(att.prepare('r', [(await mine).added[0].id]).prepared.infos.length, 1)
})

await test('실행 준비가 실패하면 그사이 들어온 메시지는 이유와 함께 멈춤', async () => {
  reset()
  room.helpers = ready = ['codex']
  const p = await video()
  store.clearVideos()
  const first = midrun.sendMessage('r', '영상', p)
  assert.equal((await midrun.sendMessage('r', '다음', null, 'queue')).how, 'queued')
  assert.deepEqual(await first, { ok: false, error: T.videoGone })
  assert.deepEqual(midrun.queueSnapshot('r').queueHold, { reason: 'error' })
  midrun.forgetRoom('r')
})

await test('링크 폴더는 쓰지 않고, 지울 때 링크 너머는 그대로', async () => {
  reset()
  const out = join(TMP, 'outside')
  mkdirSync(join(out, 'r'), { recursive: true })
  writeFileSync(join(out, 'r', 'a.mp4'), MP4)
  link(out, join(DATA, 'cc-video'))
  assert.equal(core.roomVideoDir(DATA, 'cc-video', 'r'), null)
  assert.equal(helper.roomVideos(DATA, 'r'), null)
  store.clearVideos()
  assert.equal(existsSync(join(DATA, 'cc-video')), false)
  mkdirSync(join(DATA, 'cc-video'))
  link(join(out, 'r'), join(DATA, 'cc-video', 'r'))
  assert.equal(core.roomVideoDir(DATA, 'cc-video', 'r'), null)
  assert.equal(helper.roomVideos(DATA, 'r'), null)
  store.forgetRoomVideos('r')
  store.clearVideos()
  assert.ok(existsSync(join(out, 'r', 'a.mp4')))
  for (const id of ['..', '../r', 'a/b', 'a\\b', '', 'a'.repeat(65)]) {
    assert.equal(core.roomVideoDir(DATA, 'cc-video', id, true), null)
    assert.equal(helper.roomVideos(DATA, id), null)
  }
  assert.equal(core.SENT_DIR, 'cc-video')
})

await test('보낼 때 옮기고 방마다 최근 3개만', async () => {
  reset()
  assert.equal(store.sentVideoDir('r'), null)
  for (let i = 0; i < 4; i++) {
    const sent = att.sendVideo('r', await video(`${i}.mp4`))
    assert.equal(dirname(sent.video.path), join(DATA, 'cc-video', 'r'))
    assert.equal(files('cc-video').length, Math.min(3, i + 1))
    assert.ok(existsSync(sent.video.path))
    utimesSync(sent.video.path, 1000 + i, 1000 + i)
  }
  assert.deepEqual(files('cc-video-staged'), [])
  assert.equal(store.sentVideoDir('r'), join(DATA, 'cc-video', 'r'))
  assert.equal(store.sentVideoDir('다른방'), null)
  assert.equal(store.moveToSent('r', join(SRC, '장면.mp4')), null) // 붙인 자리 밖은 옮기지 않음
})

await test('영상이 없으면 글과 실행 인자가 글자까지 같음, 있으면 경로와 안내', async () => {
  reset()
  const none = await att.prepare('r', (await attach(file('글.md', '안녕'))).added.map((x) => x.id)).prepared
  const md = join(SRC, '글.md')
  assert.equal(att.promptText('봐줘', none), `봐줘\n\n[첨부 파일] 글.md (${md})\n\`\`\`\n안녕\n\`\`\``)
  assert.equal(att.promptText('봐줘', null), '봐줘')
  assert.equal(att.pathPrompt('봐줘', null), '봐줘')
  assert.equal(att.pathPrompt('봐줘', none), `봐줘\n\n[첨부 파일] 아래 경로의 파일을 직접 열어 확인해 주세요.\n- [파일] 글.md: ${md}`)
  const r = { ...room, engine: 'antigravity', permission: 'read', effort: 'default', sessionId: 'c1' }
  const base = ['--output-format', 'stream-json', '--conversation', 'c1', '--settings', flagsCore.AGY_READ_ONLY_SETTINGS]
  assert.deepEqual(agy.agyArgs(r, '봐줘', null), { prompt: '봐줘', flags: base })
  assert.deepEqual(agy.agyArgs(r, '봐줘', none).flags, [...base, '--add-dir', SRC])
  const sent = att.sendVideo('r', await video())
  const dir = store.sentVideoDir('r')
  const a = agy.agyArgs(r, '', sent, [], dir)
  assert.deepEqual(a.flags, [...base, '--add-dir', dir])
  assert.ok(a.prompt.includes(sent.video.path) && a.prompt.includes(HOW) && a.prompt.startsWith('첨부한 파일을'))
  assert.deepEqual(agy.agyArgs(r, '다시 봐줘', null, [], dir), { prompt: '다시 봐줘', flags: [...base, '--add-dir', dir] })
  flagsCore.assertSafeAgyFlags(a.flags, dir)
  flagsCore.assertSafeAgyFlags([...base, '--add-dir', SRC])
  for (const [flags, own] of [[a.flags, null], [a.flags, join(DATA, 'cc-video', 'x')], [[...base, '--add-dir', join(DATA, 'cc-video')], dir], [[...base, '--add-dir', join(DATA, 'cc-video-staged', 'r')], dir], [[...base, `--add-dir=${dir}`], dir]]) {
    assert.throws(() => flagsCore.assertSafeAgyFlags(flags, own))
  }
  const codex = att.videoNote(sent, 'codex')
  assert.ok(codex.includes(sent.video.path) && !codex.includes('[동영상 보는 법]'))
  assert.equal(att.videoNote(none, 'codex'), '')
})

await test('도우미 인자: 영상이 없으면 전과 같고, 서버가 계산한 폴더 하나만 통과', () => {
  const before = ['-p', '일', '--output-format', 'stream-json', '--settings', flagsCore.AGY_READ_ONLY_SETTINGS]
  assert.deepEqual(helper.agyArgs({}, '일'), before)
  assert.deepEqual(helper.agyArgs({}, '일', null), before)
  const { dir, files: names } = helper.roomVideos(DATA, 'r')
  const args = helper.agyArgs({}, '일', dir)
  assert.deepEqual(args, [...before, '--add-dir', dir])
  helper.assertAgyHelperFlags(args, dir)
  for (const [a, d] of [[args, undefined], [args, null], [args, join(DATA, 'cc-video', 'other')], [[...args, '--add-dir', dir], dir], [[...before, '--add-dir', DATA], dir]]) {
    assert.throws(() => helper.assertAgyHelperFlags(a, d))
  }
  const v = { dir, files: names }
  assert.equal(helper.withVideoHowTo('일', v, { videoHowTo: HOW }), '일')
  assert.equal(helper.withVideoHowTo('일', null, { videoHowTo: HOW }), '일')
  assert.equal(helper.withVideoHowTo(`일 ${names[0].toUpperCase()}`, v, { videoHowTo: HOW }), `일 ${names[0].toUpperCase()}\n\n${HOW}`)
  assert.equal(helper.withVideoHowTo(names[0], v, { videoHowTo: HOW }, { videoHowTo: '' }), names[0])
})

await test('Claude 방: 도우미가 없거나 비교 방이면 보내지 않고, 있으면 Antigravity 먼저 맡김', async () => {
  reset()
  const p = await video()
  const send = (mode) => midrun.sendMessage('r', '왜 튀어?', p, mode)
  assert.deepEqual(await send(), { ok: false, error: T.videoNoHelper })
  Object.assign(room, { helpers: ['antigravity'] })
  agyOn = false
  assert.deepEqual(await send(), { ok: false, error: T.videoNoHelper })
  agyOn = true
  room.compareGroupId = 'g'
  assert.deepEqual(await send(), { ok: false, error: T.videoCompareRoom })
  room.compareGroupId = undefined
  for (const o of [{ override: { permission: 'read' } }, { scheduled: true }, { keepAlive: true }]) {
    assert.deepEqual(await m.runner.startRun('r', 'x', p, o), { ok: false, error: T.videoOtherWay })
  }
  assert.equal(messages.length, 0)
  assert.equal(files('cc-video-staged').length, 1) // 글과 칩을 그대로 다시 보낼 수 있음
  assert.deepEqual(files('cc-video'), [])

  Object.assign(room, { helpers: ['codex', 'antigravity'] })
  ready = ['codex', 'antigravity']
  assert.equal((await send()).how, 'started')
  await until(() => !runs.size, '끝나야 함')
  assert.ok(asked[0].startsWith('왜 튀어?\n\n[첨부 동영상] 장면.mp4\n'))
  assert.ok(asked[0].includes('mcp__aihub-room__ask_antigravity') && !asked[0].includes('ask_codex'))
  assert.ok(asked[0].includes(join(DATA, 'cc-video', 'r', files('cc-video')[0])))
  assert.deepEqual(messages.find((x) => x.role === 'user').attachments, [{ name: '장면.mp4', kind: 'video', size: MP4.length }])
  assert.equal(messages.at(-1).text, T.videoUnseen) // 도우미가 답한 적 없음
})

await test('Claude 방: 도우미가 답했으면 안내 없음, 실패만 했으면 안내, 하나도 못 쓰면 Claude 를 부르지 않음', async () => {
  for (const [err, note, named] of [[false, false, true], [true, true, true], [false, true, false]]) {
    reset()
    room.helpers = ready = ['codex']
    const p = await video()
    const prompt = named ? `${p.video.path} 봐줘` : '코드만 봐줘' // 영상과 상관없는 도우미 답은 본 것이 아님
    answer = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'mcp__aihub-room__ask_codex', input: { prompt } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: err, content: '봤어요' }] } },
      ...answer
    ]
    await midrun.sendMessage('r', '봐줘', p)
    await until(() => !runs.size, '끝나야 함')
    assert.ok(asked[0].includes('mcp__aihub-room__ask_codex'))
    assert.equal(messages.some((x) => x.text === T.videoUnseen), note)
  }
  reset()
  room.helpers = ['codex']
  assert.equal((await midrun.sendMessage('r', '봐줘', await video())).ok, true)
  await until(() => !runs.size, '끝나야 함')
  assert.equal(asked.length, 0)
  assert.deepEqual([messages.at(-1).role, messages.at(-1).text], ['error', T.videoHelperFailed])
  reset()
  await midrun.sendMessage('r', '글만', null)
  await until(() => !runs.size, '끝나야 함')
  assert.deepEqual(asked, ['글만'])
  assert.equal(messages.some((x) => x.text === T.videoUnseen), false)
})

await test('작업 중: 끼워 넣기를 골라도 기다렸다가 새 실행으로, 빼면 복사본도 지움', async () => {
  for (const mode of [undefined, 'steer']) {
    reset()
    room.helpers = ready = ['antigravity']
    let open
    gate = new Promise((r) => (open = r))
    await midrun.sendMessage('r', '첫 일', null)
    await until(() => asked.length === 1, '첫 실행')
    assert.equal((await midrun.sendMessage('r', '영상 봐줘', await video(), mode)).how, 'queued')
    assert.equal(files('cc-video-staged').length, 1)
    assert.deepEqual(files('cc-video'), []) // 기다리는 동안은 열지 않음
    assert.equal(JSON.parse(queueRows[0].items)[0].video, true)
    assert.ok(!queueRows[0].items.includes('cc-video'))
    open()
    await until(() => asked.length === 2 && !runs.size, '두 번째 실행')
    assert.ok(asked[1].startsWith('영상 봐줘\n\n[첨부 동영상]'))
  }
  let open
  gate = new Promise((r) => (open = r))
  await midrun.sendMessage('r', '일', null)
  await midrun.sendMessage('r', '영상', await video())
  await midrun.sendMessage('r', '영상 둘', await video())
  midrun.removeQueued('r', midrun.queueSnapshot('r').queue[0].id)
  assert.equal(files('cc-video-staged').length, 1)
  room.helpers = [] // 기다리는 사이 도우미를 끔
  open()
  await until(() => midrun.queueSnapshot('r').queueHold, '대기 줄에 이유와 함께 남음')
  assert.deepEqual(midrun.queueSnapshot('r').queueHold, { reason: 'error', note: T.videoNoHelper })
  assert.equal(files('cc-video-staged').length, 1)
  midrun.forgetRoom('r')
  assert.equal(files('cc-video-staged').length, 0)
})

await test('앱을 다시 켠 뒤: 영상이 있던 메시지는 글만 보내지 않고 이유를 말함', async () => {
  reset()
  queueRows = [{ room_id: 'r', items: JSON.stringify([{ id: 'a', text: '', att: 1, video: true, createdAt: 1 }, { id: 'b', text: '글', att: 1, createdAt: 2 }, { id: 'c', text: '', att: 1, createdAt: 3 }]) }]
  midrun.restoreQueues()
  const q = midrun.queueSnapshot('r')
  assert.deepEqual(q.queue, [{ id: 'a', text: '', createdAt: 1, lostAttachments: 1, lostVideo: true }, { id: 'b', text: '글', createdAt: 2, lostAttachments: 1 }])
  assert.deepEqual(await midrun.sendQueuedNow('r'), { ok: false, error: T.videoLost })
  assert.equal(midrun.queueSnapshot('r').queue.length, 2)
  assert.equal(asked.length, 0)
  midrun.removeQueued('r', 'a')
  assert.equal((await midrun.sendQueuedNow('r')).ok, true)
  await until(() => !runs.size, '끝나야 함')
  assert.deepEqual(asked, ['글'])
})

await test('저장된 메시지를 다시 읽어도 종류 video 유지', () => {
  const src = readFileSync(join(root, 'src/main/claudeCode/rooms.ts'), 'utf8')
  const body = /const parseAttachments = [\s\S]*?\n}\n/.exec(src.replace(/\r\n/g, '\n'))[0]
  const js = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const parse = new Function('THUMB_RE', `${js}; return parseAttachments`)(/^$/)
  assert.deepEqual(parse([{ name: 'a', kind: 'video', size: 3, path: 'C:/x' }, { name: 'b', kind: '?', size: 1 }]), [{ name: 'a', kind: 'video', size: 3 }, { name: 'b', kind: 'text', size: 1 }])
})

// 가짜 agy(받은 인자를 답으로 돌려줌)를 실제 도우미 서버가 부름. 앱은 .exe 만 실행하므로 Windows 에서만
if (process.platform === 'win32') await test('도우미 서버: 방 모드에서만 보낸 영상 폴더를 열고, 요청 글의 다른 경로는 무시', async () => {
  reset()
  const sent = att.sendVideo('r', await video())
  await video('안 보낸.mp4')
  const fake = join(TMP, 'agy.js')
  writeFileSync(fake, `console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: JSON.stringify(process.argv.slice(2)) } }))`)
  writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ antigravity: { enabled: true } }))
  writeFileSync(join(DATA, 'subagents.json'), JSON.stringify({ antigravityHelper: true }))
  writeFileSync(join(DATA, 'subagents.runtime.json'), JSON.stringify({ agy: { command: process.execPath, prefix: [fake] }, defaults: config('subagents.default.json') }))
  writeFileSync(join(DATA, 'rooms.live.json'), JSON.stringify({
    version: helper.LIVE_VERSION, at: Date.now(),
    rooms: [{ id: 'r', cwd: WORK, permission: 'ask', helpers: ['antigravity'], delegate: 'advice' }], running: [{ id: 'r', run: 'run', cwd: WORK, permission: 'ask' }]
  }))
  const call = async (extra, prompt) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AIHUB_')))
    const cp = spawn(process.execPath, [SCRIPT, '--for', 'claude', '--data', DATA], { env: { ...env, ...extra }, cwd: WORK, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    cp.stdout.on('data', (d) => (out += d))
    cp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_antigravity', arguments: { prompt } } })}\n`)
    await until(() => out.includes('\n'), '도우미 서버가 답해야 함')
    cp.kill()
    const r = JSON.parse(out).result
    assert.equal(r.isError, false, r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  const inRoom = { AIHUB_COLLAB_MODE: 'review', AIHUB_COLLAB_CWD: WORK, AIHUB_COLLAB_ROOM: 'r', AIHUB_COLLAB_RUN: 'run', AIHUB_COLLAB_HELPERS: 'antigravity' }
  const base = ['--output-format', 'stream-json', '--settings', flagsCore.AGY_READ_ONLY_SETTINGS]
  const ask = `${sent.video.path} 봐줘. --add-dir ${SRC}`
  assert.deepEqual(await call(inRoom, ask), ['-p', `${ask}\n\n${HOW}`, ...base, '--add-dir', join(DATA, 'cc-video', 'r')])
  assert.deepEqual(await call(inRoom, '코드 봐줘'), ['-p', '코드 봐줘', ...base]) // 영상 이름이 없는 일: 열지 않음
  assert.deepEqual(await call({}, ask), ['-p', ask, ...base]) // 앱 밖 등록: 열지 않음
  store.clearVideos()
  assert.deepEqual(await call(inRoom, ask), ['-p', ask, ...base])
})

console.log(`${n} tests passed`)
process.exit(0)

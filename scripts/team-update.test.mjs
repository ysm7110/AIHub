// 팀원용 새 버전 알림 시험 (앱 없이): node scripts/team-update.test.mjs
// 버전 비교 / 응답 검증 / 주소 고정 / 확인 일정(가짜 시계) / 실패 뒤 유지 / 내려간 릴리스 / 백업 실패 시 열지 않음 / 소스용 동작 거절
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  API_HOST,
  CHECK_EVERY_MS,
  FIRST_CHECK_DELAY_MS,
  compareVersions,
  createScheduler,
  createTeamUpdater,
  easyReason,
  fetchLatestRelease,
  latestApiUrl,
  parseRepo,
  parseVersion,
  releasePageUrl,
  sanitizeNotes,
  validateRelease
} from '../src/main/update/teamUpdateCore.ts'

let n = 0
const queue = []
const test = (name, fn) => queue.push([name, fn])

const REPO = 'ysm7110/AIHub-releases'
const json = (o) => JSON.stringify(o)
/** 가짜 응답: 본문을 조각으로 흘려 준다 */
const resp = (status, body, { headers = {}, url, chunk = 64 } = {}) => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : (body ?? new Uint8Array())
  let at = 0
  return {
    status,
    url,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          if (at >= bytes.length) return { done: true }
          const v = bytes.subarray(at, at + chunk)
          at += v.length
          return { done: false, value: v }
        },
        cancel: async () => {
          at = bytes.length
        }
      })
    }
  }
}
const rel = (tag, extra = {}) => json({ tag_name: tag, draft: false, prerelease: false, body: '바뀐 점', ...extra })

// ---------- 버전 ----------
test('버전 비교는 숫자로: 0.9.10 > 0.9.9', () => {
  assert.equal(compareVersions('0.9.10', '0.9.9'), 1)
  assert.equal(compareVersions('v0.9.9', '0.9.10'), -1)
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('0.10.0', '0.9.99'), 1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
})
test('태그는 v?숫자.숫자.숫자 만', () => {
  assert.deepEqual(parseVersion('v0.9.6'), [0, 9, 6])
  for (const bad of ['1.2', '0.9.5-beta', 'v1.2.3.4', 'latest', ' v1.2.3', '../x', 'v1.2.3\n', 'V1.2.3', '1.2.x', '', null, 5, 'v1.2.3<script>']) {
    assert.equal(parseVersion(bad), null, String(bad))
  }
  assert.equal(compareVersions('latest', '1.0.0'), null)
})

// ---------- 주소 고정 ----------
test('조회 주소와 열 페이지 주소는 정해진 모양 하나', () => {
  assert.equal(latestApiUrl(REPO), 'https://api.github.com/repos/ysm7110/AIHub-releases/releases/latest')
  assert.equal(releasePageUrl(REPO, 'v0.9.6'), 'https://github.com/ysm7110/AIHub-releases/releases/tag/v0.9.6')
  assert.equal(API_HOST, 'api.github.com')
})
test('저장소 이름·태그가 이상하면 주소를 만들지 않는다', () => {
  for (const bad of ['', 'a', 'a/b/c', '/b', 'a/', 'a b/c', 'a/b?x=1', 'a/..', 'a/.', '-a/b', 'a/b#c', 'https://evil.example/a', 'a/b\\c', null]) {
    assert.equal(parseRepo(bad), null, String(bad))
    assert.equal(latestApiUrl(bad), null)
  }
  for (const tag of ['latest', 'v1.2', 'v1.2.3/../../x', 'v1.2.3?x', '', 'v1.2.3 ']) assert.equal(releasePageUrl(REPO, tag), null, tag)
  assert.deepEqual(parseRepo('electron/electron'), { owner: 'electron', repo: 'electron' })
})

// ---------- 응답 검증 ----------
test('draft·prerelease·이상한 태그·객체 아님은 거절', () => {
  assert.deepEqual(validateRelease({ tag_name: 'v1.0.0', draft: true }), { ok: false, reason: 'no-release' })
  assert.deepEqual(validateRelease({ tag_name: 'v1.0.0', prerelease: true }), { ok: false, reason: 'no-release' })
  assert.deepEqual(validateRelease({ tag_name: 'v1.0.0-rc1' }), { ok: false, reason: 'bad-data' })
  assert.deepEqual(validateRelease({}), { ok: false, reason: 'bad-data' })
  assert.deepEqual(validateRelease([]), { ok: false, reason: 'bad-data' })
  assert.deepEqual(validateRelease(null), { ok: false, reason: 'bad-data' })
  assert.deepEqual(validateRelease({ tag_name: 'v0.9.6', body: null }), { ok: true, tag: 'v0.9.6', version: '0.9.6', notes: '' })
})
test('바뀐 점: 제어·방향 글자 제거, 줄 수·글자 수 제한, HTML 은 글자 그대로', () => {
  assert.equal(sanitizeNotes('a\u0000b‮c​d\r\ne'), 'abcd\ne')
  assert.equal(sanitizeNotes('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>')
  assert.equal(sanitizeNotes('가\n\n\n\n나'), '가\n\n나')
  assert.ok(sanitizeNotes('x'.repeat(5000)).length <= 1501)
  assert.ok(sanitizeNotes('x'.repeat(5000)).endsWith('…'))
  const many = Array.from({ length: 100 }, (_, i) => `줄${i}`).join('\n')
  assert.equal(sanitizeNotes(many).split('\n').length, 40)
  assert.equal(sanitizeNotes(12), '')
})

// ---------- 조회 ----------
test('조회: 정해진 주소 하나, 로그인·쿠키·토큰 없음, 리다이렉트 거절', async () => {
  const seen = []
  const r = await fetchLatestRelease(async (url, init) => {
    seen.push({ url, init })
    return resp(200, rel('v0.9.7', { body: '새 기능' }))
  }, REPO)
  assert.deepEqual(r, { ok: true, tag: 'v0.9.7', version: '0.9.7', notes: '새 기능' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://api.github.com/repos/ysm7110/AIHub-releases/releases/latest')
  assert.equal(seen[0].init.redirect, 'error')
  assert.equal(seen[0].init.credentials, 'omit')
  assert.equal(seen[0].init.cache, 'no-store')
  const keys = Object.keys(seen[0].init.headers).map((k) => k.toLowerCase())
  assert.ok(!keys.includes('authorization') && !keys.includes('cookie'))
})
test('조회: 404 는 최신이 아니라 확인 못 함, 403·429 는 제한, 그 밖은 http', async () => {
  assert.deepEqual(await fetchLatestRelease(async () => resp(404, '{}'), REPO), { ok: false, reason: 'not-found' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(403, '{}'), REPO), { ok: false, reason: 'rate-limit' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(429, '{}'), REPO), { ok: false, reason: 'rate-limit' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(500, '{}'), REPO), { ok: false, reason: 'http' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(302, ''), REPO), { ok: false, reason: 'http' })
})
test('조회: 너무 큰 응답(선언·실제 모두), 깨진 JSON, 다른 호스트 응답', async () => {
  assert.deepEqual(await fetchLatestRelease(async () => resp(200, rel('v1.0.0'), { headers: { 'content-length': '9999999' } }), REPO), { ok: false, reason: 'too-large' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(200, rel('v1.0.0', { body: 'x'.repeat(5000) })), REPO, { maxBytes: 1000 }), { ok: false, reason: 'too-large' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(200, '{깨짐'), REPO), { ok: false, reason: 'bad-data' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(200, rel('v1.0.0'), { url: 'https://evil.example/x' }), REPO), { ok: false, reason: 'bad-data' })
  assert.deepEqual(await fetchLatestRelease(async () => resp(200, rel('v1.0.0'), { url: 'https://api.github.com/x' }), REPO), { ok: false, reason: 'bad-data' }) // 호스트만 같아선 안 된다
  assert.equal((await fetchLatestRelease(async () => resp(200, rel('v1.0.0'), { url: latestApiUrl(REPO) }), REPO)).ok, true)
})
test('조회: 인터넷 없음 / 시간 초과 / 설정 이상', async () => {
  assert.deepEqual(await fetchLatestRelease(async () => { throw new TypeError('fetch failed') }, REPO), { ok: false, reason: 'offline' })
  const hang = (_u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))
  assert.deepEqual(await fetchLatestRelease(hang, REPO, { timeoutMs: 20 }), { ok: false, reason: 'timeout' })
  let called = false
  assert.deepEqual(await fetchLatestRelease(async () => { called = true; return resp(200, '{}') }, 'evil'), { ok: false, reason: 'bad-config' })
  assert.equal(called, false)
})

// ---------- 일정 (가짜 시계) ----------
function fakeClock() {
  let now = 0
  let id = 0
  const items = new Map()
  return {
    timers: {
      setTimeout: (fn, ms) => {
        items.set(++id, { at: now + ms, fn })
        return id
      },
      clearTimeout: (h) => items.delete(h)
    },
    pending: () => items.size,
    /** 시간을 흘려보내며 시간이 된 것을 차례로 실행(실행이 새로 건 것도 시간이 되면 실행) */
    async advance(ms) {
      const end = now + ms
      for (;;) {
        const due = [...items.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        items.delete(due[0])
        now = due[1].at
        due[1].fn()
        for (let i = 0; i < 20; i++) await Promise.resolve() // 비동기 실행이 끝나도록 양보
      }
      now = end
    }
  }
}

test('일정 상수: 6시간 = 21600000, 첫 확인 = 8000', () => {
  assert.equal(CHECK_EVERY_MS, 21600000)
  assert.equal(FIRST_CHECK_DELAY_MS, 8000)
})
test('일정: 켠 뒤 한 번, 이후 6시간마다 한 번씩만', async () => {
  const c = fakeClock()
  let runs = 0
  const s = createScheduler({ run: async () => { runs++ }, timers: c.timers })
  s.start()
  s.start() // 두 번 켜도 하나
  assert.equal(c.pending(), 1)
  await c.advance(FIRST_CHECK_DELAY_MS - 1)
  assert.equal(runs, 0)
  await c.advance(1)
  assert.equal(runs, 1)
  await c.advance(21600000 - 1)
  assert.equal(runs, 1)
  await c.advance(1)
  assert.equal(runs, 2)
  await c.advance(21600000 * 3)
  assert.equal(runs, 5)
  s.stop()
})
test('일정: 한 번 실패(예외)해도 다음 확인이 이어진다', async () => {
  const c = fakeClock()
  let runs = 0
  const s = createScheduler({ run: async () => { runs++; if (runs === 1) throw new Error('실패') }, timers: c.timers })
  s.start()
  await c.advance(FIRST_CHECK_DELAY_MS)
  assert.equal(runs, 1)
  await c.advance(CHECK_EVERY_MS)
  assert.equal(runs, 2)
  s.stop()
})
test('일정: 앞 확인이 안 끝났으면 겹쳐 돌지 않는다', async () => {
  const c = fakeClock()
  let runs = 0
  let running = 0
  let maxRunning = 0
  let release
  const s = createScheduler({
    run: () => {
      runs++
      running++
      maxRunning = Math.max(maxRunning, running)
      return new Promise((res) => {
        release = () => { running--; res() }
      })
    },
    timers: c.timers
  })
  s.start()
  await c.advance(FIRST_CHECK_DELAY_MS)
  assert.equal(runs, 1)
  await c.advance(CHECK_EVERY_MS * 2) // 끝나지 않았다: 다음 시간이 아직 안 잡혔다
  assert.equal(runs, 1)
  assert.equal(c.pending(), 0)
  release()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(c.pending(), 1)
  await c.advance(CHECK_EVERY_MS)
  assert.equal(runs, 2)
  assert.equal(maxRunning, 1)
  release()
  s.stop()
})
test('일정: 끄면 타이머가 정리되고, 도는 중에 꺼도 다시 걸지 않는다', async () => {
  const c = fakeClock()
  let release
  let runs = 0
  const s = createScheduler({ run: () => { runs++; return new Promise((res) => (release = res)) }, timers: c.timers })
  s.start()
  s.stop()
  assert.equal(c.pending(), 0)
  await c.advance(CHECK_EVERY_MS * 2)
  assert.equal(runs, 0)

  const c2 = fakeClock()
  const s2 = createScheduler({ run: () => new Promise((res) => (release = res)), timers: c2.timers })
  s2.start()
  await c2.advance(FIRST_CHECK_DELAY_MS)
  s2.stop()
  release()
  for (let i = 0; i < 5; i++) await Promise.resolve()
  assert.equal(c2.pending(), 0)
})

// ---------- 상태: 확인 ----------
const TEXTS = { backupFailed: '백업하지 못해 멈췄어요.', backupHint: '남은 공간을 확인해 주세요.', openFailed: '페이지를 열지 못했어요.', gone: '새 버전 정보가 없어요.', busy: '이미 진행 중이에요.', newer: '그 사이 더 새 버전이 나왔어요. 다시 눌러 주세요.' }
function makeUpdater(over = {}) {
  const calls = { fetch: 0, backup: 0, open: [] }
  const states = []
  let clock = 1000
  const results = over.results ?? []
  const u = createTeamUpdater({
    repo: REPO,
    currentVersion: over.current ?? '0.9.5',
    fetchLatest: async () => {
      calls.fetch++
      const r = results.length > 1 ? results.shift() : results[0]
      return typeof r === 'function' ? r() : r
    },
    backup: async () => {
      calls.backup++
      return over.backup ? over.backup() : { ok: true }
    },
    openExternal: async (url) => {
      calls.open.push(url)
      if (over.openFails) throw new Error('shell')
    },
    now: () => clock,
    onState: (s) => states.push(s),
    texts: TEXTS
  })
  return { u, calls, states, tick: (ms) => (clock += ms) }
}
const found = (tag, notes = '메모') => ({ ok: true, tag, version: tag.replace(/^v/, ''), notes })

test('확인: 더 높으면 새 버전, 같거나 낮으면 최신(숫자 비교)', async () => {
  let m = makeUpdater({ results: [found('v0.9.6')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'new-release')
  assert.equal(m.u.getState().release.version, '0.9.6')
  m = makeUpdater({ results: [found('v0.9.5')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'latest')
  m = makeUpdater({ results: [found('v0.9.4')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'latest')
  m = makeUpdater({ current: '0.9.9', results: [found('v0.9.10')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'new-release')
  m = makeUpdater({ current: '0.9.10', results: [found('v0.9.9')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'latest')
})
test('확인: 릴리스가 없어 404 면 "최신"이 아니라 확인 못 함', async () => {
  const m = makeUpdater({ results: [{ ok: false, reason: 'not-found' }] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'unavailable')
  assert.equal(m.u.getState().reason, 'not-found')
  assert.equal(m.u.getState().release, null)
})
test('일시 실패(인터넷·시간·제한·서버·예외)는 찾아 둔 새 버전을 지우지 않고, 마지막 성공 시각도 안 바꾼다', async () => {
  const m = makeUpdater({ results: [found('v0.9.6'), { ok: false, reason: 'offline' }, { ok: false, reason: 'timeout' }, { ok: false, reason: 'rate-limit' }, { ok: false, reason: 'http' }, () => { throw new Error('boom') }] })
  await m.u.check()
  const at = m.u.getState().checkedAt
  assert.equal(typeof at, 'number')
  for (let i = 0; i < 5; i++) {
    m.tick(1000)
    await m.u.check()
    assert.equal(m.u.getState().kind, 'new-release')
    assert.equal(m.u.getState().release.version, '0.9.6')
    assert.equal(m.u.getState().checkedAt, at)
  }
})
test('404 는 릴리스가 내려간 것: 찾아 둔 새 버전과 열기 버튼 근거가 없어지고 확인 못 한 상태', async () => {
  const m = makeUpdater({ results: [found('v0.9.6'), { ok: false, reason: 'not-found' }] })
  await m.u.check()
  await m.u.check()
  const st = m.u.getState()
  assert.equal(st.kind, 'unavailable')
  assert.equal(st.reason, 'not-found')
  assert.equal(st.release, null)
  assert.deepEqual(await m.u.openRelease(), { ok: false, message: TEXTS.gone })
})
test('첫 확인부터 실패하면 확인 시각이 없다(마지막 확인 줄이 안 뜬다)', async () => {
  const m = makeUpdater({ results: [{ ok: false, reason: 'offline' }] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'unavailable')
  assert.equal(m.u.getState().checkedAt, null)
})
test('내려간 릴리스: 더 낮은 버전이 최신이 되면 표시가 없어진다', async () => {
  const m = makeUpdater({ results: [found('v0.9.7'), found('v0.9.6'), found('v0.9.5')] })
  await m.u.check()
  assert.equal(m.u.getState().release.version, '0.9.7')
  await m.u.check() // 0.9.7 이 내려가 0.9.6 이 최신: 아직 현재(0.9.5)보다 높다
  assert.equal(m.u.getState().kind, 'new-release')
  assert.equal(m.u.getState().release.version, '0.9.6')
  await m.u.check() // 0.9.6 도 내려가 현재와 같다
  assert.equal(m.u.getState().kind, 'latest')
  assert.equal(m.u.getState().release, null)
})
test('확인: 동시에 여러 번 눌러도 조회는 한 번', async () => {
  const m = makeUpdater({ results: [found('v0.9.6')] })
  await Promise.all([m.u.check(), m.u.check(), m.u.check()])
  assert.equal(m.calls.fetch, 1)
  await m.u.check()
  assert.equal(m.calls.fetch, 2)
})
test('확인: 지금 버전이 이상하면 새 버전이라 하지 않는다', async () => {
  const m = makeUpdater({ current: 'dev', results: [found('v9.9.9')] })
  await m.u.check()
  assert.equal(m.u.getState().kind, 'unavailable')
  assert.equal(m.u.getState().reason, 'bad-config')
})

// ---------- 페이지 열기 ----------
test('열기: 백업이 성공해야 정해진 페이지를 연다 (화면이 보낸 값 없음)', async () => {
  const m = makeUpdater({ results: [found('v0.9.6')] })
  await m.u.check()
  const r = await m.u.openRelease()
  assert.deepEqual(r, { ok: true })
  assert.equal(m.calls.backup, 1)
  assert.deepEqual(m.calls.open, ['https://github.com/ysm7110/AIHub-releases/releases/tag/v0.9.6'])
  assert.equal(m.u.getState().opening, false)
})
test('열기: 두 번 눌러도 한 번만 (동시, 그리고 바로 뒤)', async () => {
  let release
  let first = true
  const m = makeUpdater({
    results: [found('v0.9.6')],
    backup: () => {
      if (!first) return { ok: true }
      first = false
      return new Promise((res) => (release = () => res({ ok: true })))
    }
  })
  await m.u.check()
  const a = m.u.openRelease()
  const b = await m.u.openRelease() // 백업 중에 또 누름
  assert.deepEqual(b, { ok: false, message: TEXTS.busy })
  release()
  assert.deepEqual(await a, { ok: true })
  assert.deepEqual(await m.u.openRelease(), { ok: true }) // 방금 열었다: 다시 열지 않음
  assert.equal(m.calls.backup, 1)
  assert.equal(m.calls.open.length, 1)
  m.tick(10_000) // 시간이 지나면 다시 열 수 있다
  assert.deepEqual(await m.u.openRelease(), { ok: true })
  assert.equal(m.calls.open.length, 2)
})
test('열기: 백업이 실패하면 열지 않고 이유를 알리며, 다시 시도할 수 있다', async () => {
  let fail = true
  const m = makeUpdater({ results: [found('v0.9.6')], backup: () => (fail ? { ok: false, error: '디스크가 가득 찼어요' } : { ok: true }) })
  await m.u.check()
  const r = await m.u.openRelease()
  assert.equal(r.ok, false)
  assert.match(r.message, /백업하지 못해 멈췄어요\. 디스크가 가득 찼어요/)
  assert.equal(m.calls.open.length, 0)
  assert.equal(m.u.getState().openError, r.message)
  assert.equal(m.u.getState().opening, false)
  assert.equal(m.u.getState().kind, 'new-release') // 새 버전 표시는 그대로
  fail = false
  assert.deepEqual(await m.u.openRelease(), { ok: true })
  assert.equal(m.calls.open.length, 1)
  assert.equal(m.u.getState().openError, '')
})
test('열기: 백업이 예외를 던져도 열지 않는다 / 열기 실패도 알린다 / 새 버전이 없으면 안 연다', async () => {
  let m = makeUpdater({ results: [found('v0.9.6')], backup: () => { throw new Error('db 닫힘') } })
  await m.u.check()
  assert.equal((await m.u.openRelease()).ok, false)
  assert.equal(m.calls.open.length, 0)

  m = makeUpdater({ results: [found('v0.9.6')], openFails: true })
  await m.u.check()
  const r = await m.u.openRelease()
  assert.deepEqual(r, { ok: false, message: TEXTS.openFailed })
  assert.equal(m.u.getState().opening, false)

  m = makeUpdater({ results: [found('v0.9.5')] })
  await m.u.check()
  assert.deepEqual(await m.u.openRelease(), { ok: false, message: TEXTS.gone })
  assert.equal(m.calls.backup, 0)
  assert.equal(m.calls.open.length, 0)
})
test('열기: 백업 실패 이유에 영어 오류나 PC 경로를 보여 주지 않는다', async () => {
  for (const error of ["ENOTDIR: not a directory, mkdir 'C:\\Users\\abc\\backups'", "EPERM: mkdir 'C:\\Users\\홍길동\\backups'", '']) {
    assert.equal(easyReason(error), '')
    const m = makeUpdater({ results: [found('v0.9.6')], backup: () => ({ ok: false, error }) })
    await m.u.check()
    assert.deepEqual(await m.u.openRelease(), { ok: false, message: `${TEXTS.backupFailed} ${TEXTS.backupHint}` })
    assert.equal(m.calls.open.length, 0)
  }
  assert.equal(easyReason('이미 백업 중이에요.'), '이미 백업 중이에요.')
})
test('열기: 백업 중에 릴리스가 내려가면 열지 않는다', async () => {
  const m0 = { results: [found('v0.9.6'), found('v0.9.5')] }
  let u
  const m = makeUpdater({ ...m0, backup: async () => { await u.check(); return { ok: true } } })
  u = m.u
  await m.u.check()
  const r = await m.u.openRelease()
  assert.deepEqual(r, { ok: false, message: TEXTS.gone })
  assert.equal(m.calls.open.length, 0)
})

test('열기: 백업이 끝나기 전에는 열리지 않는다(순서)', async () => {
  const order = []
  let finish
  const m = makeUpdater({ results: [found('v0.9.6')], backup: () => new Promise((res) => { order.push('backup-start'); finish = () => { order.push('backup-end'); res({ ok: true }) } }) })
  const open = m.calls.open
  const orig = open.push.bind(open)
  open.push = (u) => { order.push('open'); return orig(u) }
  await m.u.check()
  const p = m.u.openRelease()
  for (let i = 0; i < 10; i++) await Promise.resolve()
  assert.deepEqual(order, ['backup-start'])
  assert.equal(open.length, 0)
  finish()
  await p
  assert.deepEqual(order, ['backup-start', 'backup-end', 'open'])
})
test('열기: 백업 중에 더 새 버전이 나오면 열지 않고 알린다 / 3초 방지는 같은 태그만', async () => {
  let u
  let swap = true
  const m = makeUpdater({ current: '0.9.5', results: [found('v0.9.6'), found('v0.9.7'), found('v0.9.7')], backup: async () => { if (swap) { swap = false; await u.check() } return { ok: true } } })
  u = m.u
  await m.u.check()
  const r = await m.u.openRelease()
  assert.deepEqual(r, { ok: false, message: TEXTS.newer })
  assert.equal(m.calls.open.length, 0)
  assert.equal(m.u.getState().release.version, '0.9.7')
  assert.deepEqual(await m.u.openRelease(), { ok: true }) // 다시 누르면 새 태그를 연다
  assert.deepEqual(m.calls.open, ['https://github.com/ysm7110/AIHub-releases/releases/tag/v0.9.7'])
  assert.deepEqual(await m.u.openRelease(), { ok: true }) // 같은 태그를 방금 열었다: 또 열지 않음
  assert.equal(m.calls.open.length, 1)
})
test('조회: 신호를 무시하고 멈춘 본문이어도 시간이 되면 끝나고, 다음 확인이 잡힌다', async () => {
  const hangBody = async () => ({ status: 200, headers: { get: () => null }, body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) } })
  const t0 = Date.now()
  assert.deepEqual(await fetchLatestRelease(hangBody, REPO, { timeoutMs: 30 }), { ok: false, reason: 'timeout' })
  assert.ok(Date.now() - t0 < 2000)
  const hangFetch = () => new Promise(() => {}) // 신호도 안 듣는 요청
  assert.deepEqual(await fetchLatestRelease(hangFetch, REPO, { timeoutMs: 30 }), { ok: false, reason: 'timeout' })
  // 일정과 이어서: 첫 확인이 멈췄다가 시간 초과로 끝나면 다음 6시간 확인이 잡힌다
  const c = fakeClock()
  let runs = 0
  const s = createScheduler({ run: async () => { runs++; await fetchLatestRelease(hangBody, REPO, { timeoutMs: 20 }) }, timers: c.timers })
  s.start()
  await c.advance(8000)
  await new Promise((r) => setTimeout(r, 80))
  for (let i = 0; i < 20; i++) await Promise.resolve()
  assert.equal(runs, 1)
  assert.equal(c.pending(), 1)
  s.stop()
})

// ---------- 소스용 동작 거절 (main 의 연결 확인) ----------
// electron 없이는 main 을 못 띄우므로 연결 글자를 직접 확인한다: 소스용 채널은 모두 설치 파일 방식에서 먼저 거절해야 한다.
test('소스용 IPC 와 실행기는 설치 파일 방식에서 main 이 먼저 거절한다', () => {
  const idx = readFileSync(new URL('../src/main/update/index.ts', import.meta.url), 'utf8')
  for (const ch of ['update:pickSourceDir', 'update:resetSourceDir', 'update:run', 'update:installAndQuit', 'update:cancel']) {
    const at = idx.indexOf(`handle('${ch}'`)
    assert.ok(at > 0, `${ch} 등록`)
    const end = idx.indexOf('\n  handle(', at + 5)
    const block = idx.slice(at, end > 0 ? end : undefined)
    const guard = block.indexOf('isTeamBuild()')
    assert.ok(guard > 0, `${ch}: isTeamBuild() 확인 있음`)
    for (const act of ['dialog.', 'settings()', 'startUpdate(', 'installAndQuit(', 'cancelUpdate(', 'checkNow(']) {
      const a = block.indexOf(act)
      if (a >= 0) assert.ok(guard < a, `${ch}: ${act} 보다 먼저 거절`)
    }
  }
  const runner = readFileSync(new URL('../src/main/update/runner.ts', import.meta.url), 'utf8')
  assert.match(runner, /export function startUpdate\(\)[^]*?\n  if \(isTeamBuild\(\)\)/)
  assert.match(runner, /export function installAndQuit\([^]*?isTeamBuild\(\)/)
  const src = readFileSync(new URL('../src/main/update/source.ts', import.meta.url), 'utf8')
  assert.match(src, /export function effectiveSourceDir\(\)[^]*?isTeamBuild\(\)\) return \{ dir: '', custom: false \}/)
  // 저장소 주소는 설정·화면에서 오지 않는다
  const team = readFileSync(new URL('../src/main/update/team.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  assert.ok(!/settings\(\)/.test(team) && !/\.user\.json/.test(team))
  assert.ok(/releaseRepo\(\)/.test(team))
})

for (const [name, fn] of queue) {
  await fn()
  n++
  console.log(`ok - ${name}`)
}
console.log(`\n${n} tests passed`)

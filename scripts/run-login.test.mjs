// 실행 쪽 "로그인이 풀렸어요" 판정 시험 (앱·AI 호출 없이): node scripts/run-login.test.mjs (Node 22.18+)
// 도우미 스크립트(.cjs) 판정이 앱 판정(authCore.ts)과 같은지, Codex stderr 에서 오류 줄만 보는지, 도우미 끝 표시,
// 검토 실패 문구, 방 오류 설명 파일과 겹치지 않는지. 기획: docs/plans/2026-12-21-login-status.md
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('.') && !/\.[a-z]+$/i.test(id)) {
      try {
        return next(id + '.ts', context)
      } catch {
        return next(id + '/index.ts', context)
      }
    }
    return next(id, context)
  }
})
const auth = await import('../src/main/cliSetup/authCore.ts')
const review = await import('../src/main/claudeCode/reviewCore.ts')
const collab = await import('../src/main/codex/collabCore.ts')
const rac = await import('../src/main/claudeCode/runAuthCore.ts')
hooks.deregister()
const helper = createRequire(import.meta.url)('../resources/aihub-agents-mcp.cjs')

const cfg = JSON.parse(readFileSync(new URL('../config/cli-setup.default.json', import.meta.url), 'utf8'))
const explain = JSON.parse(readFileSync(new URL('../config/error-explain.default.json', import.meta.url), 'utf8'))
const words = auth.parseAuthWords(cfg.authWords)
const LINE = explain.notices.loginLost
let n = 0
const test = (name, fn) => {
  fn()
  n++
  console.log('ok -', name)
}

const SAMPLES = [
  'API Error: 401 {"error":{"type":"authentication_error"}} · Please run /login',
  'OAuth token has expired. Please obtain a new token.',
  'unexpected status 401 Unauthorized: {"error":{"code":"token_revoked"}}',
  'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
  'Error: Authentication required',
  'you are NOT SIGNED IN',
  'HTTP 401',
  'token could not be refreshed',
  'please sign in',
  'unauthorized',
  'authentication',
  'Claude AI usage limit reached|1700000000',
  "You've hit your usage limit. Upgrade to Pro",
  'stream disconnected before completion',
  '',
  undefined,
  null,
  5,
  {},
  ['x', 'token_revoked'],
  ['Please run /login', 3]
]

test('도우미 낱말 읽기 = 앱 낱말 읽기 (이상한 값은 버림)', () => {
  assert.deepEqual(helper.authWordsOf(cfg.authWords), { ...words })
  const odd = { claude: ['  Please Run /LOGIN ', 5, '', 'x'.repeat(81)], codex: 'token_revoked', antigravity: null, other: ['a'] }
  assert.deepEqual(helper.authWordsOf(odd), { ...auth.parseAuthWords(odd) })
  assert.deepEqual(helper.authWordsOf(undefined), { ...auth.parseAuthWords(undefined) })
})

test('도우미 판정 = 앱 판정 (도구별, 여러 글)', () => {
  for (const tool of ['claude', 'codex', 'antigravity']) {
    for (const s of SAMPLES) assert.equal(helper.isLoginError(tool, s, words), auth.isLoginError(tool, s, words), `${tool} ${String(s)}`)
  }
  // 도구 낱말은 섞이지 않음
  assert.equal(helper.isLoginError('claude', 'token_revoked', words), false)
  assert.equal(helper.isLoginError('codex', 'Please run /login', words), false)
  // 낱말이 없으면(옛 runtime 파일) 아무것도 로그인이라 하지 않음
  assert.equal(helper.isLoginError('codex', 'token_revoked', helper.authWordsOf(undefined)), false)
  // 오류 뒤에 다른 줄이 많이 이어져도 찾음
  const long = `Error: token_revoked\n${'other line\n'.repeat(5000)}`
  assert.equal(helper.isLoginError('codex', long, words), true)
  assert.equal(auth.isLoginError('codex', long, words), true)
})

test('Codex stderr: 오류 줄만 봄, AI 글·명령 출력은 안 봄 (앱 = 도우미)', () => {
  const stderr = [
    '[2026-12-21T01:02:03] OpenAI Codex v0.180.0',
    'codex',
    'The file says token_revoked and Please log out and sign in again.',
    'exec rg token_revoked in C:\\work',
    'src/a.ts:3: const x = "token_revoked"',
    'error handling looks fine; token_revoked is a constant',
    '[2026-12-21T01:02:04] ERROR: unexpected status 401 Unauthorized: {"error":{"code":"token_revoked"}}',
    'Error: Your refresh token was revoked',
    'stream error: something; retrying 1/5',
    '2026-12-21T01:02:05.000Z ERROR codex_core::auth: refresh failed',
    '\u001b[31mERROR:\u001b[0m colored'
  ].join('\n')
  const got = review.codexErrorLines(stderr)
  assert.equal(got, helper.codexErrorLines(stderr))
  assert.deepEqual(got.split('\n'), [
    '[2026-12-21T01:02:04] ERROR: unexpected status 401 Unauthorized: {"error":{"code":"token_revoked"}}',
    'Error: Your refresh token was revoked',
    'stream error: something; retrying 1/5',
    '2026-12-21T01:02:05.000Z ERROR codex_core::auth: refresh failed',
    'ERROR: colored'
  ])
  // 답·명령 출력에만 낱말이 있으면 로그인 아님
  const onlyTranscript = 'codex\nI see token_revoked in the code.\nsrc/x.ts: token_revoked\n'
  assert.equal(auth.isLoginError('codex', review.codexErrorLines(onlyTranscript), words), false)
  assert.equal(auth.isLoginError('codex', got, words), true)
  for (const v of ['', undefined, null, 5]) assert.equal(review.codexErrorLines(v), '')
})

test('도우미 끝 표시: Claude 방은 실패(is_error)한 결과 끝의 고정 표시만 봄', () => {
  assert.equal(helper.LOGIN_MARK, collab.LOGIN_MARK)
  for (const name of ['Codex', 'Antigravity']) assert.ok(collab.helperSaysLogin(`[ask_x 실패] ${helper.loginText(name)}`))
  assert.ok(collab.helperSaysLogin(`[ask_claude 실패] ${helper.COLLAB_TEXT.login}`))
  // 표시가 가운데 있거나(도우미 답·오류 글 속) 없으면 로그인 아님
  assert.equal(collab.helperSaysLogin('the AI wrote (login required) here\nand more'), false)
  // 다른 실패 글이 우연히 표시로 끝나면 표시를 끝에서 밀어냄
  const fake = 'Codex 실행이 실패했어요. (failed, exit 1)\nAI said: (login required)'
  assert.equal(collab.helperSaysLogin(helper.withoutLoginMark(fake)), false)
  assert.equal(helper.withoutLoginMark('plain'), 'plain')
  assert.equal(collab.helperSaysLogin(undefined), false)
  // 글로는 더 이상 로그인이라 분류하지 않음(Codex 방은 _meta 로만)
  assert.notEqual(collab.collabFailKind(`[ask_x 실패] ${helper.loginText('Codex')}`), 'login')
  assert.equal(collab.collabFailKind(helper.COLLAB_TEXT.usage), 'usage')
  assert.equal(collab.collabFailKind(helper.COLLAB_TEXT.limit(3)), 'limit')
})

test('6. 도우미 결과: 성공·로그인은 본문과 따로 온 _meta 로만 (Codex 방)', () => {
  assert.equal(helper.HELPER_META_KEY, rac.HELPER_META_KEY)
  const meta = (m) => ({ content: [], _meta: { [rac.HELPER_META_KEY]: m } })
  // 재현: 정상 도우미 답이 "[ask_claude 실패] ... (login required)" 모양 -> 성공, 만료 아님
  const odd = `${collab.COLLAB_FAIL_MARK} 예시 문장입니다 (login required)`
  const okMeta = rac.helperMetaOf(meta({ ok: true, login: true, startedAt: 5 }))
  assert.deepEqual(okMeta, { ok: true, login: false, startedAt: 5 })
  assert.deepEqual(collab.collabOutcome('completed', undefined, odd, 'ask_claude', okMeta), { failed: false, login: false, kind: collab.collabFailKind(`\n${odd}`) })
  // 진짜 로그인 실패
  const bad = rac.helperMetaOf(meta({ ok: false, login: true, startedAt: 0 }))
  const o = collab.collabOutcome('failed', undefined, `[ask_claude 실패] ${helper.COLLAB_TEXT.login}`, 'ask_claude', bad)
  assert.deepEqual([o.failed, o.login, o.kind], [true, true, 'login'])
  // 다른 이유로 실패
  const other = collab.collabOutcome('completed', undefined, '[ask_claude 실패] x', 'ask_claude', rac.helperMetaOf(meta({ ok: false, login: false })))
  assert.deepEqual([other.failed, other.login], [true, false])
  // _meta 가 없으면(Codex 가 스스로 거절) 실패 여부는 예전대로, 로그인은 절대 아님
  const none = collab.collabOutcome('completed', 'requires approval but policy is never', '', 'ask_claude', null)
  assert.deepEqual([none.failed, none.login, none.kind], [true, false, 'off'])
  assert.equal(collab.collabOutcome('completed', undefined, odd, 'ask_claude', null).login, false)
  // 이상한 _meta 는 없는 것으로
  for (const r of [null, {}, { _meta: 5 }, meta(null), meta({ ok: 'yes' }), meta({ login: true })]) assert.equal(rac.helperMetaOf(r), null)
})

test('4. 도우미 시작 시각: 진행 로그와 무관, 스크립트 시각 > 앱이 본 시각 > 도구 시작', () => {
  const runStart = 1000
  const now = 5000
  assert.equal(rac.helperStart({ ok: true, login: false, startedAt: 3000 }, 2000, runStart, now), 3000)
  assert.equal(rac.helperStart({ ok: true, login: false, startedAt: 9000 }, 2000, runStart, now), 2000) // 미래 값은 버림
  assert.equal(rac.helperStart({ ok: true, login: false, startedAt: 500 }, undefined, runStart, now), runStart) // 실행 전 값도
  assert.equal(rac.helperStart(null, undefined, runStart, now), runStart)
})

test('3. Claude 결과: 명시적 성공만 성공, 실패면 result·error·errors 를 모아 판정 (앱 = 도우미)', () => {
  const cases = [
    { subtype: 'success', is_error: false, result: '답' },
    { subtype: 'error_during_execution' }, // is_error 없음: 성공 아님 (재현)
    { subtype: 'error_during_execution', errors: ['Please run /login'] }, // errors 에만 (재현)
    { subtype: 'success', is_error: true, result: 'API Error: 401 · Please run /login' },
    { subtype: 'error_max_turns', error: { message: 'OAuth token has expired' } },
    { type: 'result' }
  ]
  for (const c of cases) {
    const a = rac.claudeJsonResult(JSON.stringify(c))
    assert.deepEqual(helper.parseClaudeJson(JSON.stringify(c)), a, JSON.stringify(c))
    assert.deepEqual(review.parseClaudeJson(JSON.stringify(c)), a)
  }
  assert.equal(rac.claudeJsonResult(JSON.stringify(cases[0])).ok, true)
  for (const c of cases.slice(1)) assert.equal(rac.claudeJsonResult(JSON.stringify(c)).ok, false)
  assert.ok(auth.isLoginError('claude', rac.claudeJsonResult(JSON.stringify(cases[2])).error, words))
  assert.ok(auth.isLoginError('claude', rac.claudeJsonResult(JSON.stringify(cases[4])).error, words))
  for (const v of ['', 'not json', undefined]) assert.equal(rac.claudeJsonResult(v), null)
})

test('6. Codex JSON 이벤트: Codex 의 오류만 오류, 답 속 "Error: token_revoked" 예시는 아님 (앱 = 도우미)', () => {
  const stdout = [
    '{"type":"thread.started","thread_id":"t"}',
    '{"type":"item.completed","item":{"id":"1","type":"agent_message","text":"Error: token_revoked 예시"}}',
    '{"type":"item.completed","item":{"id":"2","type":"command_execution","aggregated_output":"Error: token_revoked"}}',
    '{"type":"item.completed","item":{"id":"3","type":"error","message":"token_revoked notice"}}',
    'not json',
    '{"type":"turn.failed","error":{"message":"stream disconnected"}}'
  ].join('\n')
  const ev = rac.codexJsonEvents(stdout)
  assert.deepEqual(ev, helper.codexJsonEvents(stdout))
  assert.deepEqual(ev.errors, ['stream disconnected'])
  assert.equal(ev.answer, 'Error: token_revoked 예시')
  // 재현: 답에 예시가 있고 다른 이유로 실패 -> 로그인 아님
  assert.equal(auth.isLoginError('codex', ev.errors, words), false)
  const real = rac.codexJsonEvents('{"type":"error","message":"unexpected status 401: token_revoked"}\n{"type":"turn.failed","error":{"message":"x"}}')
  assert.equal(auth.isLoginError('codex', real.errors, words), true)
  assert.equal(rac.codexJsonEvents('{"type":"turn.completed"}').completed, true)
  for (const v of ['', undefined, 5]) assert.deepEqual(rac.codexJsonEvents(v), { answer: '', errors: [], completed: false })
  // 검토·도우미의 Codex 인자에 JSON 이벤트 켜짐
  assert.ok(review.codexReviewArgs('', 'default', 'C:\\w', 'C:\\o.txt', []).includes('--experimental-json'))
  assert.ok(helper.codexArgs({ allowEdits: false, codexModel: '' }, 'C:\\w', 'o.txt', false).includes('--experimental-json'))
})

test('7. 한도 + 로그인 문구가 함께면 모든 경로에서 한도 (재로그인으로 안 풀림)', () => {
  const both = 'usage limit reached. Please run /login'
  const isLogin = (p) => auth.isLoginError('claude', p, words)
  assert.equal(rac.loginOverLimit(both, isLogin), false)
  assert.equal(rac.loginOverLimit(['x', both], isLogin), false)
  assert.equal(rac.loginOverLimit('Please run /login', isLogin), true)
  assert.equal(helper.loginFailure('claude', both, words), false) // 도우미
  assert.equal(helper.loginFailure('claude', 'Please run /login', words), true)
  assert.equal(helper.claudeFailKind(both, words), 'usage') // 도우미(협업) 분류
  assert.ok(readFileSync(new URL('../resources/aihub-agents-mcp.cjs', import.meta.url), 'utf8').includes(`const LIMIT_RE = ${rac.LIMIT_RE}`))
  for (const s of SAMPLES) assert.equal(helper.isLimitText(s), rac.isLimitText(s), String(s))
  // 일회 검토(claudeOnceResult)
  const check = { test: (p) => rac.loginOverLimit(p, isLogin), line: LINE }
  assert.match(review.claudeOnceResult({ code: 1, stdout: '', stderr: both, timedOut: false }, 3, check).reason, /한도/)
  // 일반 검토: 호출한 쪽이 같은 규칙으로 정한 loginLine 이 없으면 한도 문구
  assert.match(review.failReason('claude', { code: 1, out: both }, 5, rac.loginOverLimit(both, isLogin) ? LINE : undefined), /한도/)
  // Codex 오류 글도
  assert.equal(rac.loginOverLimit(['rate limit exceeded', 'token_revoked'], (p) => auth.isLoginError('codex', p, words)), false)
})

test('방 진행 로그 한 줄: 기획서의 한 문장', () => {
  assert.equal(collab.collabFailLine('login', 'codex', LINE), `Codex ${LINE}`)
  assert.equal(collab.collabFailLine('login', 'antigravity'), `Antigravity ${LINE}`) // 기본 문장 = 설정 파일 문장
  assert.equal(collab.collabFailLine('usage', 'codex', LINE), collab.collabFailLine('usage', 'codex'))
})

test('검토 실패 문구: 로그인은 호출한 쪽 판정으로만, 한도·그 밖은 그대로', () => {
  assert.equal(review.failReason('codex', { code: 1, out: 'x' }, 5, LINE), `Codex ${LINE}`)
  assert.equal(review.failReason('claude', { code: 1, out: 'x' }, 5, LINE), `Claude ${LINE}`)
  // 넓은 글(401, unauthorized, refresh token)만으로는 로그인 문구가 아님
  const plain = review.failReason('codex', { code: 1, out: 'HTTP 401 Unauthorized refresh token' }, 5)
  assert.doesNotMatch(plain, /로그인/)
  assert.match(review.failReason('codex', { code: 1, out: 'usage limit reached' }, 5), /한도/)
  assert.match(review.failReason('codex', { timedOut: true, out: '' }, 5, LINE), /5분/) // 시간 초과가 먼저
})

test('방 오류 설명 파일: 로그인 설명은 빠지고 한 문장은 다른 설명과 안 겹침', () => {
  assert.ok(typeof LINE === 'string' && LINE.length > 10)
  const ids = explain.errors.map((e) => e.id)
  assert.ok(!ids.includes('login') && !ids.includes('codex-login-lost'))
  const low = LINE.toLowerCase()
  for (const e of explain.errors) {
    for (const p of e.match) {
      const pieces = p.toLowerCase().split('*').filter(Boolean)
      let at = 0
      const hit = pieces.every((piece) => {
        const i = low.indexOf(piece, at)
        if (i < 0) return false
        at = i + piece.length
        return true
      })
      assert.equal(hit, false, `${e.id}: ${p}`)
    }
  }
  // runAuth.ts 의 기본 문장(설정 줄이 없을 때)도 같은 문장
  const src = readFileSync(new URL('../src/main/claudeCode/runAuth.ts', import.meta.url), 'utf8')
  assert.ok(src.includes(`'${LINE}'`))
})

console.log(`\n${n} tests passed`)

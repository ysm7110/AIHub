// [update] 팀원용 새 버전 알림(설치 파일 방식)의 순수 부분: 버전 비교, 응답 검증, 주소 고정, 확인 일정, 페이지 열기.
// electron 을 부르지 않는다(가짜 시계·가짜 조회로 시험: node scripts/team-update.test.mjs).
// 이 파일은 다른 파일을 불러오지 않는다(시험이 .ts 를 그대로 읽기 때문).

// ---------- 버전 ----------
const TAG_RE = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/

/** "v0.9.10" / "0.9.10" -> [0,9,10]. 다른 모양(0.9.10-beta, 1.2 ...)은 null. */
export function parseVersion(s: unknown): [number, number, number] | null {
  if (typeof s !== 'string') return null
  const m = TAG_RE.exec(s)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** 숫자로 비교한다(0.9.10 > 0.9.9). 모양이 틀리면 null. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1
  return 0
}

// ---------- 저장소 주소 (빌드에 고정) ----------
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/

export function parseRepo(s: unknown): { owner: string; repo: string } | null {
  if (typeof s !== 'string') return null
  const parts = s.split('/')
  if (parts.length !== 2) return null
  const [owner, repo] = parts
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null
  return { owner, repo }
}

export const API_HOST = 'api.github.com'

export function latestApiUrl(repo: string): string | null {
  const r = parseRepo(repo)
  return r ? `https://${API_HOST}/repos/${r.owner}/${r.repo}/releases/latest` : null
}

/** 내려받기 페이지. 태그는 검증된 것만 받는다. */
export function releasePageUrl(repo: string, tag: string): string | null {
  const r = parseRepo(repo)
  if (!r || !TAG_RE.test(tag)) return null
  return `https://github.com/${r.owner}/${r.repo}/releases/tag/${tag}`
}

// ---------- 응답 검증 ----------
export const NOTES_MAX_CHARS = 1500
export const NOTES_MAX_LINES = 40

/** 바뀐 점: 일반 글자만(제어·방향 글자 제거), 길이 제한. 화면은 글자 그대로 보여 준다(HTML 로 해석하지 않음). */
export function sanitizeNotes(body: unknown): string {
  if (typeof body !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  let t = body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g, '')
  t = t.replace(/\n{3,}/g, '\n\n').trim()
  let cut = false
  const lines = t.split('\n')
  if (lines.length > NOTES_MAX_LINES) {
    t = lines.slice(0, NOTES_MAX_LINES).join('\n')
    cut = true
  }
  if (t.length > NOTES_MAX_CHARS) {
    t = t.slice(0, NOTES_MAX_CHARS)
    cut = true
  }
  return cut ? `${t.trimEnd()}…` : t
}

export type FailReason = 'offline' | 'timeout' | 'not-found' | 'rate-limit' | 'http' | 'too-large' | 'bad-data' | 'no-release' | 'bad-config'

export interface ReleaseInfo {
  /** 검증된 태그(v0.9.6 모양) */
  tag: string
  /** 숫자만(0.9.6) */
  version: string
  notes: string
}
export type LatestResult = ({ ok: true } & ReleaseInfo) | { ok: false; reason: FailReason }

/** GitHub releases/latest 의 JSON 한 개를 검사한다. */
export function validateRelease(json: unknown): LatestResult {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, reason: 'bad-data' }
  const o = json as Record<string, unknown>
  if (o.draft === true || o.prerelease === true) return { ok: false, reason: 'no-release' }
  const tag = o.tag_name
  const v = parseVersion(tag)
  if (typeof tag !== 'string' || !v) return { ok: false, reason: 'bad-data' }
  return { ok: true, tag, version: v.join('.'), notes: sanitizeNotes(o.body) }
}

// ---------- 조회(가짜로 바꿔 끼울 수 있게) ----------
export interface FetchInit {
  signal: AbortSignal
  redirect: 'error'
  credentials: 'omit'
  cache: 'no-store'
  headers: Record<string, string>
}
export interface ResponseLike {
  status: number
  headers: { get(name: string): string | null }
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null
  url?: string
}
export type FetchLike = (url: string, init: FetchInit) => Promise<ResponseLike>

export const FETCH_TIMEOUT_MS = 15_000
export const FETCH_MAX_BYTES = 200_000

/**
 * 로그인·토큰·쿠키 없이 releases/latest 를 한 번 조회한다. 시간·크기 제한, 리다이렉트 거절.
 * 요청부터 본문 읽기까지 전체를 독립된 시간 제한으로 감싼다: abort 신호를 무시하고 멈춘 응답이어도 시간이 되면 끝난다.
 */
export async function fetchLatestRelease(
  fetchImpl: FetchLike,
  repo: string,
  opts: { timeoutMs?: number; maxBytes?: number } = {}
): Promise<LatestResult> {
  const url = latestApiUrl(repo)
  if (!url) return { ok: false, reason: 'bad-config' }
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS
  const ac = new AbortController()
  let timer: unknown = null
  const limit = new Promise<LatestResult>((resolve) => {
    timer = setTimeout(() => {
      ac.abort()
      resolve({ ok: false, reason: 'timeout' })
    }, timeoutMs)
  })
  try {
    return await Promise.race([fetchOnce(fetchImpl, url, ac, opts.maxBytes ?? FETCH_MAX_BYTES), limit])
  } finally {
    clearTimeout(timer as ReturnType<typeof setTimeout>)
  }
}

async function fetchOnce(fetchImpl: FetchLike, url: string, ac: AbortController, maxBytes: number): Promise<LatestResult> {
  {
    let res: ResponseLike
    try {
      res = await fetchImpl(url, {
        signal: ac.signal,
        redirect: 'error', // 다른 곳으로 가라는 응답은 따라가지 않는다
        credentials: 'omit', // 쿠키·로그인 정보 없음
        cache: 'no-store', // 방금 올린 버전도 바로 보이게 저장해 둔 옛 응답을 쓰지 않는다
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
      })
    } catch {
      return { ok: false, reason: ac.signal.aborted ? 'timeout' : 'offline' }
    }
    // 응답 주소가 있으면 요청한 주소 전체와 같아야 한다(호스트만 보지 않는다)
    if (res.url && res.url !== url) return { ok: false, reason: 'bad-data' }
    if (res.status === 404) return { ok: false, reason: 'not-found' }
    if (res.status === 403 || res.status === 429) return { ok: false, reason: 'rate-limit' }
    if (res.status !== 200) return { ok: false, reason: 'http' }
    const declared = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: 'too-large' }
    if (!res.body) return { ok: false, reason: 'bad-data' }

    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          total += value.byteLength
          if (total > maxBytes) {
            void reader.cancel().catch(() => undefined)
            return { ok: false, reason: 'too-large' }
          }
          chunks.push(value)
        }
      }
    } catch {
      return { ok: false, reason: ac.signal.aborted ? 'timeout' : 'offline' }
    }
    const buf = new Uint8Array(total)
    let at = 0
    for (const c of chunks) {
      buf.set(c, at)
      at += c.byteLength
    }
    let json: unknown
    try {
      json = JSON.parse(new TextDecoder('utf-8').decode(buf))
    } catch {
      return { ok: false, reason: 'bad-data' }
    }
    return validateRelease(json)
  }
}

// ---------- 확인 일정: 켠 뒤 한 번, 이후 6시간마다 ----------
export const FIRST_CHECK_DELAY_MS = 8_000
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** 앞 확인이 끝난 뒤에야 다음 시간을 잡으므로 겹쳐 돌지 않는다. 한 번 실패해도 다음 확인은 이어진다. */
export function createScheduler(opts: {
  run: () => Promise<unknown>
  timers: Timers
  firstDelayMs?: number
  intervalMs?: number
}): { start(): void; stop(): void } {
  const first = opts.firstDelayMs ?? FIRST_CHECK_DELAY_MS
  const every = opts.intervalMs ?? CHECK_EVERY_MS
  let handle: unknown = null
  let started = false
  let stopped = false
  const plan = (ms: number): void => {
    if (stopped) return
    handle = opts.timers.setTimeout(() => {
      handle = null
      void (async () => {
        try {
          await opts.run()
        } catch {
          /* 실패해도 다음 확인은 이어진다 */
        } finally {
          plan(every)
        }
      })()
    }, ms)
  }
  return {
    start() {
      if (started) return
      started = true
      plan(first)
    },
    stop() {
      stopped = true
      if (handle !== null) opts.timers.clearTimeout(handle)
      handle = null
    }
  }
}

// ---------- 상태·확인·페이지 열기 ----------
export type TeamKind = 'unchecked' | 'checking' | 'latest' | 'new-release' | 'unavailable'

export interface TeamState {
  kind: TeamKind
  /** 확인 실패 이유(FailReason). '' = 없음 */
  reason: FailReason | ''
  checkedAt: number | null
  /** 찾은 새 버전. 이후 확인이 실패해도 남고, 더 낮은 버전이 최신이 되면 없어진다. */
  release: ReleaseInfo | null
  /** 백업 중 / 페이지 여는 중 */
  opening: boolean
  /** 백업 실패 등으로 못 열었을 때의 이유(쉬운 한국어). '' = 없음 */
  openError: string
}

export interface TeamTexts {
  backupFailed: string
  /** 이유가 프로그램 오류 글자(영어·경로)일 때 대신 보여 줄 쉬운 안내 */
  backupHint: string
  openFailed: string
  gone: string
  busy: string
  /** 백업하는 동안 더 새 버전이 나왔을 때 */
  newer: string
}

/** 우리가 쓴 한국어 이유만 보여 준다. 영어 오류 코드나 PC 경로(한글 사용자 이름 포함)가 든 글은 ''. 원문은 backup.ts 가 로그에 남긴다. */
export function easyReason(error: unknown): string {
  const s = String(error ?? '').replace(/\s+/g, ' ').trim()
  return /[가-힣]/.test(s) && !/[\\/]/.test(s) ? s.slice(0, 200) : ''
}

export type OpenResult = { ok: true } | { ok: false; message: string }

export interface TeamDeps {
  repo: string
  currentVersion: string
  fetchLatest: () => Promise<LatestResult>
  backup: () => Promise<{ ok: boolean; error?: string }>
  openExternal: (url: string) => Promise<void>
  now: () => number
  onState: (s: TeamState) => void
  texts: TeamTexts
  /** 같은 페이지를 연달아 두 번 열지 않는 시간 */
  openCooldownMs?: number
}

export function createTeamUpdater(deps: TeamDeps): {
  getState(): TeamState
  check(): Promise<void>
  openRelease(): Promise<OpenResult>
} {
  const cooldown = deps.openCooldownMs ?? 3000
  let state: TeamState = { kind: 'unchecked', reason: '', checkedAt: null, release: null, opening: false, openError: '' }
  let inflight: Promise<void> | null = null
  let lastOpenAt = -Infinity
  let lastOpenTag = ''

  const set = (p: Partial<TeamState>): void => {
    state = { ...state, ...p }
    deps.onState(state)
  }

  const doCheck = async (): Promise<void> => {
    if (!state.release) set({ kind: 'checking', reason: '' })
    let r: LatestResult
    try {
      r = await deps.fetchLatest()
    } catch {
      r = { ok: false, reason: 'offline' }
    }
    if (!r.ok) {
      // 404 = 올라온 릴리스가 없다(내려갔다). 찾아 둔 새 버전도 없애고 확인 못 한 상태로 둔다.
      if (r.reason === 'not-found') {
        set({ kind: 'unavailable', reason: r.reason, release: null, openError: '' })
        return
      }
      // 인터넷·시간 초과·제한·서버 오류 같은 일시 실패: 찾아 둔 새 버전은 그대로 두고, 마지막으로 성공한 확인 시각도 바꾸지 않는다.
      if (!state.release) set({ kind: 'unavailable', reason: r.reason })
      return
    }
    const checkedAt = deps.now()
    const cmp = compareVersions(r.version, deps.currentVersion)
    if (cmp === null) {
      if (!state.release) set({ kind: 'unavailable', reason: 'bad-config' })
      return
    }
    if (cmp > 0) {
      const changed = state.release?.tag !== r.tag
      set({ kind: 'new-release', reason: '', checkedAt, release: { tag: r.tag, version: r.version, notes: r.notes }, ...(changed ? { openError: '' } : {}) })
    } else {
      // 같거나 낮다 = 최신. 내려간 릴리스 때문에 낮은 버전이 최신이 되면 표시도 없앤다.
      set({ kind: 'latest', reason: '', checkedAt, release: null, openError: '' })
    }
  }

  return {
    getState: () => state,
    check() {
      inflight ??= doCheck().finally(() => {
        inflight = null
      })
      return inflight
    },
    async openRelease(): Promise<OpenResult> {
      if (state.opening) return { ok: false, message: deps.texts.busy }
      if (!state.release) return { ok: false, message: deps.texts.gone }
      const tag = state.release.tag // 누른 순간의 태그
      if (tag === lastOpenTag && deps.now() - lastOpenAt < cooldown) return { ok: true } // 같은 태그를 방금 열었다: 한 번만
      set({ opening: true, openError: '' })
      const fail = (message: string): OpenResult => {
        set({ opening: false, openError: message })
        return { ok: false, message }
      }
      let b: { ok: boolean; error?: string }
      try {
        b = await deps.backup()
      } catch (e) {
        b = { ok: false, error: (e as Error)?.message }
      }
      if (!b.ok) {
        return fail(`${deps.texts.backupFailed} ${easyReason(b.error) || deps.texts.backupHint}`)
      }
      const now = state.release // 백업하는 동안 바뀌었을 수 있으니 다시 읽는다
      if (!now) return fail(deps.texts.gone)
      if (now.tag !== tag) return fail(deps.texts.newer) // 누른 버전과 다르면 열지 않는다
      const url = releasePageUrl(deps.repo, tag)
      if (!url) return fail(deps.texts.gone)
      try {
        await deps.openExternal(url)
      } catch {
        return fail(deps.texts.openFailed)
      }
      lastOpenAt = deps.now()
      lastOpenTag = tag
      set({ opening: false, openError: '' })
      return { ok: true }
    }
  }
}

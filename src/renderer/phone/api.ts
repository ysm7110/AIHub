// [phone] Talking to the entrance (src/main/phoneLink), and 본인 확인 with the browser's own passkey functions.
import {
  PHONE_FILE_MS,
  PHONE_ONCE_HEADER,
  PHONE_ROUTES,
  PHONE_TOKEN_HEADER,
  type PhoneAuthFinishReq,
  type PhoneAuthStart,
  type PhoneError,
  type PhoneRegisterStartReq,
  type PhoneRoute,
  type PhoneState
} from '../../shared/phoneApi'
import text from './text.json'

/** Must stay below the entrance's own wait (45 s, then it says 'slow'): a slow action then ends here as "unknown" and is
 *  asked again with the same onceId. */
const WAIT_MS = 15_000
const FILE_WAIT_MS = PHONE_FILE_MS + 5000

/** offline = no usable answer came back: whether the PC did it is unknown */
export class ApiError extends Error {
  constructor(
    readonly code: PhoneError['error'] | 'offline',
    message: string,
    /** the room's own answer to a request (HTTP 200), not the entrance turning it away before it got there */
    readonly result = false
  ) {
    super(message)
  }
}
export const codeOf = (e: unknown): ApiError['code'] => (e instanceof ApiError ? e.code : 'failed')
/** for the line above something that is still shown */
export const barOf = (e: unknown): string => (messageOf(e) === text.offline ? text.offlineBar : messageOf(e))
export const messageOf = (e: unknown): string => (e instanceof ApiError && e.message ? e.message : text.failed)

let token = ''
/** which login the token belongs to; '' = none */
let session = ''
/** when that login ends / when the PC last answered as to someone who is logged in (this phone's clock) */
let endsAt = 0
let heardAt = 0
export const sessionNow = (): string => session
export const loginOver = (): boolean => Date.now() >= endsAt
export const silentMs = (): number => Date.now() - heardAt
const watchers: ((s: PhoneState) => void)[] = []
/** called after every new state, whoever asked for it, before anything else is done with it */
export const onState = (f: (s: PhoneState) => void): void => {
  watchers.push(f)
}

/** Any answer with an "error" field is a refusal, whatever its HTTP status. */
export async function call<T>(route: PhoneRoute, opts: { body?: unknown; query?: string; signal?: AbortSignal } = {}): Promise<T> {
  const [method, path] = route.split(' ')
  const asked = Date.now()
  // also as a header: the PC must know it before the body has arrived
  const { onceId } = (opts.body ?? {}) as { onceId?: string }
  const limit = AbortSignal.timeout(route === 'POST /api/file' ? FILE_WAIT_MS : WAIT_MS)
  let res: Response | undefined
  let data: unknown
  try {
    res = await fetch(path + (opts.query ?? ''), {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: opts.signal ? AbortSignal.any([opts.signal, limit]) : limit,
      ...(method === 'POST'
        ? {
            headers: { 'content-type': 'application/json', [PHONE_TOKEN_HEADER]: token, ...(onceId ? { [PHONE_ONCE_HEADER]: onceId } : {}) },
            body: JSON.stringify(opts.body ?? {})
          }
        : {})
    })
    data = await res.json()
  } catch {
    throw new ApiError('offline', res?.status === 503 ? text.preparing : text.offline)
  }
  const refusal = data as Partial<PhoneError> | null
  // the entrance is opening or closing: nothing was looked at. As good as no answer, only with better words
  if (res.status === 503) throw new ApiError('offline', String(refusal?.message || text.preparing))
  // 'gone' is said only after the login was checked
  if (PHONE_ROUTES[route].login && (res.ok || refusal?.error === 'gone') && refusal?.error !== 'login') heardAt = asked
  if (refusal && typeof refusal.error === 'string') throw new ApiError(refusal.error, String(refusal.message ?? ''), res.ok)
  if (!res.ok) throw new ApiError('offline', text.offline)
  return data as T
}

let states = 0
let newest = 0
/** Also renews the token, which changes with every confirmation. An answer older than one already used changes nothing. */
export async function getState(signal?: AbortSignal): Promise<PhoneState> {
  const no = ++states
  const asked = Date.now()
  const s = await call<PhoneState>('GET /api/state', { signal })
  if (no > newest) {
    newest = no
    token = s.token
    // without a name every confirmation counts as another login: the careful side
    session = s.loggedIn ? s.session || `? ${s.token}` : ''
    heardAt = s.loggedIn ? asked : 0
    endsAt = s.loggedIn ? asked + s.leftMs : 0
    watchers.forEach((f) => f(s))
  }
  return s
}

export const canConfirm = (): boolean =>
  typeof PublicKeyCredential !== 'undefined' &&
  typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
  typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function'

async function ask(cancelled: string, make: () => Promise<Credential | null>): Promise<unknown> {
  try {
    const c = await make()
    if (c) return (c as PublicKeyCredential).toJSON()
  } catch (e) {
    if ((e as Error)?.name === 'InvalidStateError') throw new ApiError('bad', text.login.already)
  }
  throw new ApiError('bad', cancelled)
}

/** 본인 확인: signs in, or makes a login fresh again. */
export async function confirmMe(): Promise<PhoneState> {
  if (!canConfirm()) throw new ApiError('bad', text.login.unsupported)
  await getState()
  const start = await call<PhoneAuthStart>('POST /api/login/start')
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.options as PublicKeyCredentialRequestOptionsJSON)
  const body: PhoneAuthFinishReq = { id: start.id, response: await ask(text.login.cancelled, () => navigator.credentials.get({ publicKey })) }
  await call('POST /api/login/finish', { body })
  return getState()
}

export async function startRegister(code: string): Promise<PhoneAuthStart> {
  if (!canConfirm()) throw new ApiError('bad', text.login.unsupported)
  await getState()
  const body: PhoneRegisterStartReq = { code }
  return call<PhoneAuthStart>('POST /api/register/start', { body })
}

/** The key made on this phone. Kept by the caller, so a lost connection does not ask for a second one. */
export async function makeKey(start: PhoneAuthStart): Promise<unknown> {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(start.options as PublicKeyCredentialCreationOptionsJSON)
  return ask(text.login.cancelledRegister, () => navigator.credentials.create({ publicKey }))
}

export async function finishRegister(body: PhoneAuthFinishReq): Promise<PhoneState> {
  await call('POST /api/register/finish', { body })
  return getState()
}

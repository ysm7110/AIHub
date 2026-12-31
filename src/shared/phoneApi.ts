// [phoneLink] "폰에서 방 쓰기" 1단계: what the phone page and the phone entrance (src/main/phoneLink) say to each other
// over HTTP, and what the entrance asks of the rooms (PhoneRoomsPort, src/main/claudeCode/phoneRooms.ts).
// Plan: docs/plans/2026-12-30-phone-rooms.md. Everything not listed in PHONE_ROUTES is refused.
import type { CcEngine, CcPermissionDiff, CcQuestion } from './ipc/cc'

/** Every address the entrance answers besides the page's own files. login = needs a live login; fresh = the last 본인 확인 is
 *  at most PHONE_FRESH_MS old. Every POST also needs the exact Origin and the token of PhoneState (header PHONE_TOKEN_HEADER). */
export const PHONE_ROUTES = {
  'GET /api/state': { login: false, fresh: false },
  'POST /api/register/start': { login: false, fresh: false },
  'POST /api/register/finish': { login: false, fresh: false },
  /** also used to confirm again when a login is no longer fresh: the login's number is replaced */
  'POST /api/login/start': { login: false, fresh: false },
  'POST /api/login/finish': { login: false, fresh: false },
  'POST /api/logout': { login: true, fresh: false },
  'GET /api/rooms': { login: true, fresh: false },
  /** ?id=<roomId> */
  'GET /api/room': { login: true, fresh: false },
  /** ?id=<roomId>&run=<runId>&request=<requestId>: one card with all of its text (PhoneCard.long) */
  'GET /api/card': { login: true, fresh: false },
  /** one picture or text file, kept on the PC until a send names it (PhoneSendReq.files). Reaches no AI by itself: no fresh login */
  'POST /api/file': { login: true, fresh: false },
  'POST /api/send': { login: true, fresh: true },
  /** 'deny' needs no fresh login, everything else does (checked by the entrance from the body) */
  'POST /api/answer': { login: true, fresh: false },
  'POST /api/stop': { login: true, fresh: false }
} as const
export type PhoneRoute = keyof typeof PHONE_ROUTES

export const PHONE_TOKEN_HEADER = 'x-aihub-token'
/** send, answer, stop: the onceId of the body once more, so that the entrance knows it before the body has arrived. Missing or
 *  different from the body = refused ('bad') */
export const PHONE_ONCE_HEADER = 'x-aihub-once'
export const PHONE_LOGIN_MS = 12 * 60 * 60_000
export const PHONE_FRESH_MS = 10 * 60_000
/** the open page asks again this often (1단계 has no live connection) */
export const PHONE_POLL_MS = 3000
export const PHONE_TEXT_MAX = 8000
export const PHONE_MESSAGES_MAX = 60
/** files with one message */
export const PHONE_FILES_MAX = 5
/** bytes of one file (the phone makes its pictures smaller before) */
export const PHONE_FILE_BYTES = 4 * 1024 * 1024
/** letters of one text file */
export const PHONE_FILE_CHARS = 60_000
/** how long one file may take on its way; the phone waits a little longer */
export const PHONE_FILE_MS = 60_000

/** message = ready to show (Korean). login = sign in again, fresh = confirm again and repeat the same request (same onceId).
 *  slow = still being done: ask again with the same onceId */
export interface PhoneError {
  error: 'login' | 'fresh' | 'busy' | 'slow' | 'gone' | 'blocked' | 'bad' | 'failed'
  message: string
}

export interface PhoneState {
  loggedIn: boolean
  /** 0 = not logged in / not fresh */
  leftMs: number
  freshMs: number
  hasDevices: boolean
  token: string
  /** names this login (no secret; kept when it is confirmed again, '' = not logged in). A thing left unfinished under another
   *  one is never sent again by itself: its onceId means nothing there */
  session: string
}

/** options / response: the WebAuthn JSON of @simplewebauthn, passed on as it is */
export interface PhoneAuthStart {
  id: string
  options: unknown
}
export interface PhoneRegisterStartReq {
  code: string
}
export interface PhoneAuthFinishReq {
  id: string
  response: unknown
  /** register only: the device's name, shown in the PC's settings */
  name?: string
}

export type PhoneRoomState = 'idle' | 'working' | 'waiting' | 'stopping'
export interface PhoneRoom {
  id: string
  name: string
  engine: CcEngine
  /** last part of the work folder only */
  folder: string
  state: PhoneRoomState
  updatedAt: number
  /** false = "허락 없이 바꾸는 방" with the PC's switch off: look, stop and refuse only */
  open: boolean
  /** this room changes files without asking (shown also while the PC's switch is on) */
  unasked: boolean
}

/** Plain text only. kind 'note' = a system line. */
export interface PhoneMessage {
  id: number
  kind: 'me' | 'ai' | 'note'
  text: string
  at: number
  /** of the person's own message: names only, the files stay on the PC */
  files?: { name: string; kind: 'image' | 'text' | 'video' }[]
  /** files / pictures of this message that the phone does not show */
  hidden?: number
}

export interface PhoneCard {
  requestId: string
  kind: 'tool' | 'question' | 'plan' | 'external'
  title: string
  /** the whole command / text. When something is missing, whole = false */
  detail?: string
  diff?: CcPermissionDiff
  /** detail / diff hold only the beginning here. The page gets all of it once from GET /api/card, and [이번만 허락] stays asleep
   *  until that was read to its end */
  long?: boolean
  /** only from GET /api/card: shows that all of it was sent; goes back with the answer (PhoneAnswerReq.seal) */
  seal?: string
  plan?: string
  questions?: CcQuestion[]
  cautions: string[]
  /** true = everything the answer is about is in this card, with GET /api/card for a long one (compared with the original in main) */
  whole: boolean
  /** false = only refusing is possible; why = one line for the user */
  canAllow: boolean
  why?: string
}

export interface PhoneRoomView {
  room: PhoneRoom
  /** newest last, at most PHONE_MESSAGES_MAX */
  messages: PhoneMessage[]
  more: boolean
  /** the answer being written now */
  live: string
  runId: string | null
  cards: PhoneCard[]
  canSend: boolean
  whyNot?: string
}

/** onceId: made by the phone for each thing the user does; the same one again gets the first result and does nothing */
export interface PhoneSendReq {
  onceId: string
  roomId: string
  /** may be empty when there are files */
  text: string
  /** fileId of each file, all taken by this room before */
  files?: string[]
}
export type PhoneFileKind = 'image' | 'text'
/** What the entrance passes on. The phone sends the same as JSON with data = base64. */
export interface PhoneFileReq {
  roomId: string
  /** made by the phone; the same one again changes nothing */
  fileId: string
  /** to be shown only */
  name: string
  kind: PhoneFileKind
  data: Buffer
}
export interface PhoneAnswerReq {
  onceId: string
  roomId: string
  runId: string
  requestId: string
  kind: PhoneCard['kind']
  /** question: 'allow' together with answers */
  decision: 'allow' | 'deny'
  answers?: Record<string, string>
  /** needed to allow a long card */
  seal?: string
}
export interface PhoneStopReq {
  onceId: string
  roomId: string
  runId: string
}
export type PhoneResult = { ok: true } | ({ ok: false } & PhoneError)

/** What the entrance needs from the rooms. unasked = the PC's switch "허락 없이 바꾸는 방도 폰에서 쓰기" is on right now.
 *  Every judgement (kind of room, busy, whole card, run / request numbers, first answer only) is made in here, each time.
 *  alive = the login that asked still holds, and the switch is as it was. Asked again right before anything really starts or
 *  is answered: false = nothing is done ('login'). */
export interface PhoneRoomsPort {
  list(unasked: boolean): PhoneRoom[]
  view(roomId: string, unasked: boolean): PhoneRoomView | null
  /** the whole card; null = it is not open any more */
  card(roomId: string, runId: string, requestId: string, unasked: boolean): PhoneCard | null
  addFile(req: PhoneFileReq, unasked: boolean, alive: () => boolean): PhoneResult
  send(req: PhoneSendReq, unasked: boolean, alive: () => boolean): Promise<PhoneResult>
  answer(req: PhoneAnswerReq, unasked: boolean, alive: () => boolean): Promise<PhoneResult>
  stop(req: PhoneStopReq): Promise<PhoneResult>
}

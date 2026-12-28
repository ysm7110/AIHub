// [cc] 방 휴지통: pure parts (settings, dates). Tested without the app: scripts/room-trash.test.mjs.

export const DAY_MS = 86_400_000
const KEEP_DAYS_MAX = 3650
const TEXT_MAX = 500

export interface TrashConfig {
  /** 0 = nothing is deleted by itself */
  keepDays: number
  text: Record<string, string>
  /** what the person set is not known (reason): keepDays 0 is not their choice then and must not be told as one */
  error?: string
}

const UNREADABLE = '휴지통 설정 파일(room-trash.user.json)을 읽지 못했어요. 잠시 뒤 다시 해 보고, 계속되면 파일 내용을 확인해 주세요.'
const BAD_DAYS = `휴지통 설정 파일(room-trash.user.json)의 keepDays 값이 올바르지 않아요. 0~${KEEP_DAYS_MAX} 사이의 숫자로 고쳐 주세요.`

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validDays = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= KEEP_DAYS_MAX

/**
 * defaults + the person's file (undefined = there is none, null = it is there but cannot be read). What the person wants
 * is not certain when the file is broken or its keepDays is odd: then nothing is deleted by itself (0), never the
 * shorter default, and `error` says why. Texts: only known keys, a blank one = the default.
 */
export function mergeTrashConfig(defaults: { keepDays: number; text: Record<string, string> }, user: unknown): TrashConfig {
  const text = { ...defaults.text }
  if (user === undefined) return { keepDays: defaults.keepDays, text }
  if (!isObj(user)) return { keepDays: 0, text, error: UNREADABLE }
  if (isObj(user.text))
    for (const k of Object.keys(text)) {
      const v = user.text[k]
      if (typeof v === 'string' && v.trim()) text[k] = v.slice(0, TEXT_MAX)
    }
  if (user.keepDays === undefined) return { keepDays: defaults.keepDays, text }
  return validDays(user.keepDays) ? { keepDays: user.keepDays, text } : { keepDays: 0, text, error: BAD_DAYS }
}

/** when a room goes for good (null = never by itself) */
export const purgeAtOf = (deletedAt: number, keepDays: number): number | null => (keepDays > 0 ? deletedAt + keepDays * DAY_MS : null)

/** the rooms whose time is over and whose run has ended */
export const expiredRooms = <T extends { id: string; deletedAt: number }>(
  list: readonly T[],
  keepDays: number,
  now: number,
  stopping: (id: string) => boolean
): T[] =>
  list.filter((r) => {
    const at = purgeAtOf(r.deletedAt, keepDays)
    return at !== null && at <= now && !stopping(r.id)
  })

/** last part of a folder path ("C:\" stays as it is) */
export const lastFolder = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

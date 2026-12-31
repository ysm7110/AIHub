// [cc] 방 휴지통 (docs/plans/2026-12-28-room-trash.md). cc:deleteRoom only moves a room here (cc_rooms.deleted_at, 0032):
// rooms.getRoom / listRooms no longer know it, so nothing can be sent, scheduled or set. Its rows and 되돌리기 지점 go
// with [완전히 지우기] or after keepDays (config/room-trash.default.json + room-trash.user.json).
//  - moving: its run is killed, what would start by itself (waiting messages, schedules, 캐시 유지, 검토, 끊긴 작업) is dropped.
//    What the dying run still says is written into the room's messages as usual.
//  - until that run has really ended (runCore runs) the room can be neither restored nor deleted, by hand or by itself
//  - work folders are never touched. AI 회의 participant rooms never come here (rooms.ts refuses them).
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/room-trash.default.json'
import { CC_ENGINES, type CcEngine, type CcTrashList, type CcTrashResult } from '../../shared/ipc'
import { forgetComposedSoon } from '../codex/genImages'
import { extProjectChanged } from '../extTools'
import { handle } from '../ipc/handle'
import * as attachments from './attachments'
import { forgetPhoneFiles } from './phoneFiles'
import { forgetCacheWarn } from './cacheWarn'
import * as changes from './changes'
import { clearInterrupted } from './interrupted'
import * as midrun from './midrun'
import { stopReview } from './review'
import { writeLive } from './roomHelpers'
import * as rooms from './rooms'
import { emitRoom, onRunsChanged, runs, send } from './runCore'
import { killRun } from './runner'
import * as schedules from './schedules'
import { DAY_MS, expiredRooms, lastFolder, mergeTrashConfig, purgeAtOf, type TrashConfig } from './trashCore'
import { forgetUnityCheck } from './unityCheck'

const USER_FILE_MAX = 512 * 1024
const NOT_HERE = '휴지통에 없는 방이에요.'

/** undefined = no user file, null = it is there but cannot be used */
function readUser(): unknown {
  try {
    const p = join(app.getPath('userData'), 'room-trash.user.json')
    const st = statSync(p)
    if (!st.isFile() || st.size > USER_FILE_MAX) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null
  }
}
/** read on every use: an edited user file applies at once */
const config = (): TrashConfig => mergeTrashConfig(defaults, readUser())

/** one step of the cleaning after a move: its failure never keeps the others from being done */
function alone(step: () => void): void {
  try {
    step()
  } catch (e) {
    console.error('[cc] trash: a cleaning step failed', e)
  }
}

const emitTrash = (): void => send({ roomId: '', type: 'trash' })

/** cc:deleteRoom (id checked by the caller). A room that is not there, or already in the trash: nothing to do. */
export function moveToTrash(id: string): void {
  const cwd = rooms.getRoom(id)?.cwd
  // first: from here on nothing new can start in the room (its schedules and waiting messages go in the same step)
  const moved = rooms.trashRoom(id, Date.now())
  // the move stands: its run is stopped before anything else, whatever becomes of the rest (also on a second try)
  if (moved || rooms.trashedRoom(id)) alone(() => killRun(id))
  if (moved) {
    alone(() => midrun.forgetRoom(id))
    alone(() => forgetCacheWarn(id)) // no more keep-alive messages
    alone(() => forgetUnityCheck(id))
    alone(() => stopReview(id, 'deleted'))
    alone(() => clearInterrupted(id))
    alone(() => forgetPhoneFiles(id))
    alone(() => attachments.forgetRoom(id)) // also stops a video being copied
    alone(() => schedules.forgetRoomRuns(id))
    alone(writeLive)
  }
  alone(() => emitRoom(id)) // room: null => gone from the lists
  if (!moved) return
  if (cwd) alone(() => extProjectChanged(cwd))
  alone(() => schedules.emitSchedules())
  emitTrash()
}

function list(engine: CcEngine): CcTrashList {
  const { keepDays, text, error } = config()
  return {
    rooms: rooms.trashedRooms(engine).map((r) => ({
      id: r.id,
      name: r.name,
      folder: lastFolder(r.cwd),
      deletedAt: r.deletedAt,
      purgeAt: purgeAtOf(r.deletedAt, keepDays),
      stopping: runs.has(r.id)
    })),
    keepDays,
    text,
    ...(error ? { configError: error } : {})
  }
}

function restore(id: string): CcTrashResult {
  const room = rooms.trashedRoom(id)
  if (!room) return { ok: false, error: NOT_HERE }
  if (runs.has(id)) return { ok: false, error: config().text.stopping }
  const back = rooms.restoreRoom(id)
  if (!back) return { ok: false, error: NOT_HERE }
  emitRoom(id)
  extProjectChanged(room.cwd)
  schedules.emitSchedules()
  emitTrash()
  return { ok: true, ...(back.schedules ? { schedulesOff: true } : {}) }
}

/** One or more rooms are gone for good. Reads every answer of every room, so once for all of them. */
function afterPurge(): void {
  alone(forgetComposedSoon)
  emitTrash()
}

/** For good: the row with all that hangs on it, and only when that is done its 되돌리기 지점 in the repo. The caller
 *  calls afterPurge. */
function remove(id: string): CcTrashResult {
  const room = rooms.trashedRoom(id)
  if (!room) return { ok: false, error: NOT_HERE }
  if (runs.has(id)) return { ok: false, error: config().text.stopping }
  try {
    const dropRefs = changes.refsOfRoom(id) // read while its rows are there
    rooms.deleteRoom(id)
    dropRefs()
  } catch (e) {
    console.error('[cc] trash: a room could not be deleted', e)
    return { ok: false, error: '지우지 못했어요. 잠시 뒤 다시 눌러 주세요.' }
  }
  return { ok: true }
}

function purge(id: string): CcTrashResult {
  const r = remove(id)
  if (r.ok) afterPurge()
  return r
}

function purgeExpired(): void {
  try {
    const { keepDays } = config()
    const over = expiredRooms(rooms.trashedRooms(), keepDays, Date.now(), (id) => runs.has(id))
    if (over.filter((r) => remove(r.id).ok).length) afterPurge()
  } catch (e) {
    console.error('[cc] trash: cleaning failed', e)
  }
}

let timer: NodeJS.Timeout | null = null

/** App start: rooms whose time is over go now and once a day. */
export function initTrash(): void {
  if (timer) return
  purgeExpired()
  timer = setInterval(purgeExpired, DAY_MS)
  timer.unref?.()
}

export function disposeTrash(): void {
  if (timer) clearInterval(timer)
  timer = null
}

export function registerTrashIpc(): void {
  // the run of a trashed room has really ended: the window may offer its buttons now
  onRunsChanged((run) => {
    if (!runs.has(run.roomId) && rooms.trashedRoom(run.roomId)) emitTrash()
  })
  handle('cc:trashList', (req) => {
    // checkEngine would take null for Claude
    if (!CC_ENGINES.includes(req?.engine)) throw new Error('알 수 없는 엔진')
    return list(req.engine)
  })
  handle('cc:trashRestore', (req) => restore(rooms.checkId(req?.id)))
  handle('cc:trashPurge', (req) => purge(rooms.checkId(req?.id)))
}

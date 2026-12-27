// [cc] 방 도우미 (방에서 다른 AI 부르기): what a Claude / Codex / Antigravity room run needs before its CLI starts
// (Antigravity: the app's aihub-room entry in its MCP config, ../antigravity/roomServer.ts), the live room
// file the helper server reads on every call, and the one-time move of the person's own registration.
// Pure rules: ../codex/collabCore.ts. Server: resources/aihub-agents-mcp.cjs.
//  - prepareHelpers(): which helpers this run really gets (room setting, Antigravity on, programs found, Claude
//    subscription login, a same-named server in the person's Claude settings, other rooms editing the same folder)
//  - <userData>/rooms.live.json (version, at, running runs with their run ids, and the running rooms with helpers).
//    Written when a run starts / ends, after a room is saved (index.ts calls writeLive) and every minute while a run
//    with helpers goes on. The server refuses a call unless the file is fresh and lists that very run, and when the
//    room no longer lists that helper; it runs 수정 맡기기 read-only when the room / run is no longer 'edit' or another
//    running room may change files in the same folder. A failed write removes (or invalidates) the old file.
//  - moveRegistrationOnce(): first start after the update, once (database, 0025): only when ~/.claude.json registers
//    aihub-agents EXACTLY for this app (exe, script, data folder), the Claude rooms 0025 marked (not AI 회의, not
//    읽기만, no helpers, not changed by the person since) and the person's Claude templates made before 도우미 existed get
//    Codex (+ Antigravity when its helper was on) as helpers, so what worked before keeps working.
//  - helperGuard (../extTools/helperGuard.ts): the server also asks the app itself right before it starts a helper that may
//    edit; lookHelper() is what is known about it here. A Unity change of another room is no reason to lower a run at its
//    start: it is short, and the call itself is refused with that reason.
// Not covered (known limit, same as the Codex helper before): a 수정 맡기기 call that already started is not stopped when
// another room starts in the same folder; only the next call sees it.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type { CcDelegate, CcPermission, CcRoom } from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { ensureAgyRoomServer } from '../antigravity/roomServer'
import {
  HELPER_NAME,
  LIVE_BEAT_MS,
  clampCollabMax,
  claudeHasRoomServer,
  codexReserved,
  collabBusyLine,
  collabPlanFor,
  liveText,
  movedHelpers,
  registrationMatches,
  saveLive,
  writerInFolder,
  type CollabMode,
  type CollabPaths,
  type Helper
} from '../codex/collabCore'
import { codexConfigTexts } from '../codex/winSandbox'
import { hubEvents } from '../events'
import { helperGuard, type HelperAsk, type RoomSide } from '../extTools/helperGuard'
import { claudeCollabAuthProblem } from './review'
import * as rooms from './rooms'
import { persist, runs, type Run } from './runCore'
import { collabSetup, helperText, paths as subagentPaths, subagentOptions } from './subagents'
import { moveTemplateHelpers } from './templates'

const LIVE_FILE = 'rooms.live.json'
/** the mark file of an earlier build (before 0025): when it is there, the move already ran */
const MOVED_MARK = 'helpers-moved.json'
const MAX_JSON_BYTES = 32 * 1024 * 1024

/** links resolved, so that two paths to one folder are seen as the same; unreadable = as written */
export const realFolder = (p: string): string => {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

/** the same, but null when it cannot be told for certain */
const sureFolder = (p: string): string | null => {
  try {
    return realpathSync.native(p)
  } catch {
    return null
  }
}

const liveFs = {
  writeNew: (p: string, text: string): void => writeFileSync(p, text, { encoding: 'utf8', flag: 'wx' }),
  rename: (a: string, b: string): void => renameSync(a, b),
  remove: (p: string): void => rmSync(p, { force: true }),
  writeOver: (p: string, text: string): void => writeFileSync(p, text, 'utf8')
}

function readJson(p: string): Record<string, unknown> | null {
  return readJsonSure(p).json
}

/** sure = the file is missing (json null) or was read and parsed; false = it is there but could not be used */
export function readJsonSure(p: string): { json: Record<string, unknown> | null; sure: boolean } {
  try {
    if (!existsSync(p)) return { json: null, sure: true }
    if (statSync(p).size > MAX_JSON_BYTES) return { json: null, sure: false }
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
    return j && typeof j === 'object' && !Array.isArray(j) ? { json: j as Record<string, unknown>, sure: true } : { json: null, sure: false }
  } catch {
    return { json: null, sure: false }
  }
}

/** ~/.claude.json (or CLAUDE_CONFIG_DIR/.claude.json): only read, never written */
export const claudeJsonPath = (): string => {
  const dir = process.env.CLAUDE_CONFIG_DIR
  return dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json')
}

// ---------- live room file ----------

/** Write <userData>/rooms.live.json now. Never throws; when it cannot be written the old file is removed or marked
 *  invalid (the server then refuses: fail closed, no old 수정 맡기기 survives). */
export function writeLive(): void {
  let p = ''
  try {
    p = join(app.getPath('userData'), LIVE_FILE)
    const running = [...runs.values()].flatMap((r) => {
      const o = rooms.getRoom(r.roomId)
      if (!o || r.stopping) return [] // stopping = no more helper calls (the room servers refuse a run not listed)
      const withHelpers = r.helpers?.length && r.collab ? { mode: r.collab, max: clampCollabMax(r.collabMax), helpers: r.helpers } : {}
      return [{ id: r.roomId, run: r.runId, cwd: realFolder(r.cwd ?? o.cwd), permission: r.permission, ...withHelpers }]
    })
    const live = running.flatMap((r) => {
      const o = rooms.getRoom(r.id)
      return o?.helpers?.length && (o.engine === 'claude' || o.engine === 'codex' || o.engine === 'antigravity')
        ? [{ id: o.id, cwd: realFolder(o.cwd), permission: o.permission, helpers: o.helpers, delegate: o.delegate ?? ('advice' as const) }]
        : []
    })
    saveLive(p, liveText(live, running, Date.now(), helperGuard.address()), liveFs, `${process.pid}-${randomBytes(6).toString('hex')}`)
  } catch {
    if (p) saveLive(p, null, liveFs, 'x')
  }
}

// ---------- one run ----------

export interface HelperRun {
  mode: CollabMode
  helpers: Helper[]
  paths: CollabPaths
  maxCalls: number
  timeoutSec: number
}

/** the same reason is told once per room in this app session (not before every message) */
const told = new Set<string>()

/** 수정 맡기기: another room that is running now and may change files in this room's folder (links resolved). but = not these */
function otherWriter(roomId: string, folder: string, but: readonly string[] = []): string | null {
  const running = [...runs.values()].flatMap((r) => {
    const o = r.roomId === roomId || but.includes(r.roomId) ? null : rooms.getRoom(r.roomId)
    return o ? [{ roomId: r.roomId, name: o.name, cwd: realFolder(r.cwd ?? o.cwd), permission: r.permission }] : []
  })
  return writerInFolder(roomId, folder, running)?.name ?? null
}

/** May this helper edit now? What the asker says is only which run it is: the rest is as the app knows it, when the run began
 *  and now. */
function lookHelper(a: HelperAsk): ReturnType<RoomSide['look']> {
  const run = runs.get(a.room)
  const room = rooms.getRoom(a.room)
  if (!room || !run || run.runId !== a.run || run.stopping || !run.helpers?.includes(a.helper) || !room.helpers?.includes(a.helper)) return { ok: false, why: 'ended' }
  if (run.collab !== 'dev' || run.permission !== 'edit' || room.permission !== 'edit' || room.delegate !== 'edit') return { ok: false, why: 'permission' }
  const folder = sureFolder(run.cwd ?? room.cwd)
  const now = sureFolder(room.cwd)
  if (!folder || !now) return { ok: false, why: 'path' }
  return folder === now ? { ok: true, folder, limitMs: subagentOptions().timeoutMin * 60_000 } : { ok: false, why: 'ended' }
}
helperGuard.bindRooms({ look: lookHelper, writer: (roomId, folder) => otherWriter(roomId, folder) !== null, real: sureFolder })

/** The reserved names in the Codex config files a run in `cwd` reads (../codex/collabCore.ts codexReserved). */
export function codexReservedFor(cwd: string): ReturnType<typeof codexReserved> {
  try {
    const { tomls, unreadable } = codexConfigTexts(cwd)
    return codexReserved(tomls, unreadable)
  } catch {
    return { ok: false, agents: false, room: false }
  }
}

/** A server named aihub-room in the person's Claude settings for this folder: which one Claude runs is not certain. */
function claudeRoomServerTaken(cwd: string): boolean {
  return claudeHasRoomServer(readJson(claudeJsonPath()), readJson(join(cwd, '.mcp.json')), cwd)
}

/**
 * The helpers this run gets, or undefined (none). Refusals the person should know about become one grey line in the
 * room and the run goes on without that helper. Sets run.collab / run.helpers.
 */
export async function prepareHelpers(run: Run, room: CcRoom): Promise<HelperRun | undefined> {
  const plan = collabPlanFor({
    engine: room.engine,
    helpers: room.helpers,
    delegate: room.delegate,
    permission: run.permission,
    human: run.human,
    appMade: !!run.appMade,
    scheduled: run.scheduled,
    claudeReviewOnce: !!run.claudeReviewOnce,
    compacting: !!run.compacting,
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId,
    keepAlive: !!run.keepAlive,
    agyOn: agyAllowed()
  })
  if (!plan) return undefined
  const problems: string[] = []
  const tell = (): void => {
    if (!problems.length) return
    const why = problems.join(' ')
    const key = `${run.roomId}\n${why}`
    if (told.has(key)) return
    told.add(key)
    persist(run.roomId, 'system', `${why} (해결될 때까지 이 방의 다음 실행도 같아요)`)
  }
  if (room.engine === 'claude' && claudeRoomServerTaken(room.cwd)) {
    problems.push('Claude 설정에 같은 이름(aihub-room)의 MCP 서버가 있어 이번에는 도우미 없이 진행해요.')
    tell()
    return undefined
  }
  if (room.engine === 'codex') {
    const seen = codexReservedFor(room.cwd)
    if (!seen.ok || seen.room) {
      problems.push(
        seen.ok
          ? 'Codex 설정에 같은 이름(aihub-room)의 MCP 서버가 있어 이번에는 도우미 없이 진행해요.'
          : 'Codex 설정 파일(config.toml)을 읽거나 해석하지 못해 이번에는 도우미 없이 진행해요.'
      )
      tell()
      return undefined
    }
  }
  const setup = await collabSetup(plan.helpers).catch(() => ({ ok: false as const, problem: '도우미를 준비하지 못했어요.' }))
  if (!setup.ok) {
    problems.push(`${setup.problem} 도우미 없이 진행해요.`)
    tell()
    return undefined
  }
  let helpers = plan.helpers.filter((h) => !setup.missing.includes(h))
  for (const h of setup.missing) problems.push(`${HELPER_NAME[h]} 프로그램을 찾지 못해 이번에는 ${HELPER_NAME[h]} 를 부를 수 없어요.`)
  if (helpers.includes('claude') && setup.claudeExe) {
    const auth = await claudeCollabAuthProblem(setup.claudeExe, room.cwd).catch(() => 'Claude Code 로그인을 확인하지 못했어요.')
    if (auth) {
      helpers = helpers.filter((h) => h !== 'claude')
      problems.push(`${auth} 이번에는 Claude 를 부를 수 없어요.`)
    }
  }
  if (run.stopping) return undefined
  // Antigravity room: the app's aihub-room entry in Antigravity's own MCP config (registered on the first send with
  // helpers; anything unsure = no helpers, no allow rule, no helper env for this run)
  if (room.engine === 'antigravity' && helpers.length) {
    const ready = await ensureAgyRoomServer(setup.paths, room.cwd)
    if (!ready.ok) {
      problems.push(helperText()[ready.why] || '도우미 연결을 준비하지 못해 이번에는 도우미 없이 진행해요.')
      tell()
      return undefined
    }
    if (ready.added) {
      const line = helperText().agyRegistered
      if (line) persist(run.roomId, 'system', line)
    }
    if (run.stopping) return undefined
  }
  if (problems.length) tell()
  else for (const k of [...told]) if (k.startsWith(`${run.roomId}\n`)) told.delete(k) // works again: tell anew next time
  if (!helpers.length) return undefined
  let mode: CollabMode = plan.mode === 'dev' && helpers.some((h) => h !== 'antigravity') ? 'dev' : 'review'
  if (mode === 'dev') await helperGuard.start() // without it a call that should edit is refused with the reason
  if (run.stopping) return undefined
  // checked last (after the waits above), right before the CLI starts. Rooms that start later are not stopped (the
  // server checks again on every call).
  const folder = realFolder(room.cwd)
  const busy = mode === 'dev' ? otherWriter(run.roomId, folder, helperGuard.changers(folder)) : null
  if (busy !== null) {
    mode = 'review'
    persist(run.roomId, 'system', collabBusyLine(busy))
  }
  run.collab = mode
  run.helpers = helpers
  run.collabMax = setup.maxCalls
  writeLive()
  return { mode, helpers, paths: setup.paths, maxCalls: setup.maxCalls, timeoutSec: setup.timeoutSec }
}

// ---------- 처음 켤 때 한 번 옮기기 ----------

/**
 * Once per data folder, decided in the database (0025; rooms.moveHelpersOnce does the rooms and the done row in one
 * transaction). Never throws. ~/.claude.json that is there but cannot be read = not certain: nothing is done and it is
 * tried again at the next start (the rooms 0025 marked stay marked until then, unless the person changes them).
 * Templates first (only ones without a "helpers" field, so a second try never changes them again), then the rooms.
 */
export function moveRegistrationOnce(): void {
  try {
    if (rooms.helperMoveDone()) return
    // an earlier build already moved (its mark file): only record that, change nothing
    if (existsSync(join(app.getPath('userData'), MOVED_MARK))) {
      rooms.moveHelpersOnce(null, { matched: false, templates: 0 })
      return
    }
    const main = readJsonSure(claudeJsonPath())
    if (!main.sure) return
    const servers = main.json?.mcpServers
    const entry = servers && typeof servers === 'object' && !Array.isArray(servers) ? (servers as Record<string, unknown>)['aihub-agents'] : undefined
    const matched = registrationMatches(entry, subagentPaths(), process.platform === 'win32')
    let templates = 0
    let moved: ((permission: CcPermission) => { helpers: Helper[]; delegate: CcDelegate }) | null = null
    if (matched) {
      const opts = subagentOptions()
      const agy = agyAllowed() && opts.antigravityHelper
      // a 읽기만 room refused every MCP call before: it gets nothing (never wider than before; 0025 did not mark it)
      moved = (permission) => movedHelpers(agy, opts.allowEdits, permission)
      try {
        templates = moveTemplateHelpers(moved)
      } catch {
        /* a template file that cannot be written stays as it is */
      }
    }
    rooms.moveHelpersOnce(moved, { matched, templates })
  } catch {
    /* unsure = nothing more is changed; tried again at the next start */
  }
}

let beat: NodeJS.Timeout | undefined

/** app start: the one-time move, then the live file; kept fresh as runs start and end and while helpers may be called */
export function registerRoomHelpers(): void {
  moveRegistrationOnce()
  writeLive()
  hubEvents.on('cc:run-start', () => writeLive())
  hubEvents.on('cc:run-end', () => writeLive())
  if (!beat) {
    beat = setInterval(() => {
      if ([...runs.values()].some((r) => r.helpers?.length)) writeLive()
    }, LIVE_BEAT_MS)
    beat.unref()
  }
}

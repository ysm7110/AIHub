// [cc/unity] Unity 작업 후 자동 확인: when a run in a Unity project room ends well and changed scripts (.cs /
// .asmdef …), the app itself asks the editor `unity status --project-path <p> --format json` (./unity.ts, fixed exe
// + argument array, time limit) and shows the result in the chat:
//  - compile errors (safe mode) -> a card "Unity 컴파일 오류 N개" with [AI 에게 고쳐 달라고 하기] / [무시]
//  - no errors -> one small "✓ Unity 컴파일 확인" line
//  - no Unity CLI, editor closed -> nothing (quietly skipped); busy too long / dialog / failure -> one grey line
// While the editor is compiling it looks again (config autoCheckPollSec) up to autoCheckMaxWaitSec. A newer run in
// the room (or a newer check) ends an older check without a line. Switch: autoCheck in config/unity.default.json /
// unity.user.json. Pure parts: ./unityCheckCore.ts
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { app } from 'electron'
import defaults from '../../../config/unity.default.json'
import type { CcRoom, CcUnityCheckInfo, CcUnityCheckSettings } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getDb } from '../storage/db'
import * as midrun from './midrun'
import * as rooms from './rooms'
import { persist, runs, send, setAfterRun, type Run } from './runCore'
import { config as unityConfig, detectCwd, editorRecompile, editorStatus, findExe, unityActivity, userPath } from './unity'
import { fillFixPrompt } from './unityCore'
import { cardTitle, checkSkipReason, mergeCheckConfig, nextStep, scriptChanged, stepLine, type CheckConfig } from './unityCheckCore'

/** the newest check of each room (an older one sees a different number and ends quietly) */
const gens = new Map<string, number>()
let genSeq = 0
/** checks that were called off while they go on (they still count in activeChecks until they notice) */
const calledOff = new Set<number>()
let quitting = false

/** checks going on now (the Unity CLI updater waits for them: ./unityUpdate.ts) */
export const activeChecks = (): number => gens.size

function readUser(): unknown {
  const p = userPath()
  try {
    if (!existsSync(p) || statSync(p).size > 1024 * 1024) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
  } catch {
    return null // broken user file: defaults (the user fixes the file)
  }
}

/** read on every check: an edited user file applies from the next one */
const checkConfig = (): CheckConfig => mergeCheckConfig(defaults, readUser())

/** rooms switched off on their own (unity.user.json autoCheckOffRooms: room ids) */
function offRooms(): Set<string> {
  const u = readUser()
  const list = u && typeof u === 'object' && !Array.isArray(u) ? (u as Record<string, unknown>).autoCheckOffRooms : undefined
  return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(x)).slice(0, 2000) : [])
}

function settingsView(roomId?: string): CcUnityCheckSettings {
  const c = checkConfig()
  return {
    autoCheck: c.autoCheck,
    maxWaitSec: c.maxWaitSec,
    optionsFile: userPath(),
    ...(roomId ? { roomOff: offRooms().has(roomId) } : {})
  }
}

function saveAutoCheck(on: boolean): void {
  saveUser({ autoCheck: on })
}

/** this room only: add to / remove from autoCheckOffRooms (rooms deleted for good are dropped on the next save; one in the
 *  trash stays off when it is restored) */
function saveRoomOn(roomId: string, on: boolean): void {
  const set = offRooms()
  if (on) set.delete(roomId)
  else set.add(roomId)
  saveUser({ autoCheckOffRooms: [...set].filter((id) => id === roomId || rooms.roomExists(id)) })
}

/** unity.user.json fields (other keys kept; temp file then rename, so a failed write never half-writes it). */
export function saveUser(fields: Record<string, unknown>): void {
  const p = userPath()
  let base: Record<string, unknown> = {}
  if (existsSync(p)) {
    const cur = readUser()
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
      throw new Error(`${p} 파일 내용이 올바른 JSON 이 아니라 저장하지 않았어요. 파일을 고치거나 지워 주세요.`)
    }
    base = cur as Record<string, unknown>
  }
  const tmp = `${p}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify({ ...base, ...fields }, null, 2)}\n`, 'utf8')
    renameSync(tmp, p)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    throw new Error(`설정을 저장하지 못했어요 (기존 설정은 그대로예요): ${String((e as Error).message).slice(0, 150)}`)
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** this check is still wanted: newest for the room, no new run started meanwhile, app not closing, room exists */
const alive = (roomId: string, gen: number): boolean =>
  !quitting && gens.get(roomId) === gen && !calledOff.has(gen) && !runs.has(roomId) && !!rooms.getRoom(roomId)

/** Room moved to the trash: its check ends without a line, also when the room is restored at once. 자동 확인 on / off stays. */
export function forgetUnityCheck(roomId: string): void {
  const gen = gens.get(roomId)
  if (gen !== undefined) calledOff.add(gen)
}

async function runCheck(room: CcRoom, projectPath: string, runId: string, gen: number, cfg: CheckConfig): Promise<void> {
  const roomId = room.id
  const exe = await findExe().catch(() => '')
  if (!exe) return // no Unity CLI on this PC: quietly skipped
  await sleep(cfg.firstDelaySec * 1000)
  const started = Date.now()
  for (;;) {
    if (!alive(roomId, gen)) return
    if (unityActivity().updating) {
      // the CLI is being replaced right now (./unityUpdate.ts): wait instead of reporting a failure
      if (Date.now() - started > cfg.maxWaitSec * 1000 * 4) return
      await sleep(2000)
      continue
    }
    const e = await editorStatus(exe, projectPath)
    if (!alive(roomId, gen)) return
    const step = nextStep(e.state, Date.now() - started, cfg)
    if (step === 'wait') {
      await sleep(cfg.pollSec * 1000)
      continue
    }
    if (step === 'closed') return // editor not open: quietly skipped
    const card = (count: number, errors: string[]): void => {
      const info: CcUnityCheckInfo = { count, errors: errors.slice(0, 30), runId }
      const body = info.errors.map((x) => `- ${x}`).join('\n')
      persist(roomId, 'system', body ? `${cardTitle(count)}\n${body}` : cardTitle(count), undefined, undefined, { unityCheck: info })
    }
    if (step === 'errors') {
      card(Math.max(e.compileErrorCount, e.compileErrors.length), e.compileErrors)
      return
    }
    if (step === 'ok') {
      // the editor is up: make it read the changed scripts and compile NOW, then trust only that answer
      const left = Math.max(15, cfg.maxWaitSec - Math.round((Date.now() - started) / 1000))
      const rc = await editorRecompile(exe, projectPath, left * 1000)
      if (!alive(roomId, gen)) return
      if (rc.outcome === 'errors') return card(rc.count, rc.errors)
      if (rc.outcome === 'ok') {
        persist(roomId, 'system', stepLine('ok', cfg))
        return
      }
      if (rc.outcome === 'closed') return
      if (rc.outcome === 'busy' && Date.now() - started + cfg.pollSec * 1000 <= cfg.maxWaitSec * 1000) {
        await sleep(cfg.pollSec * 1000)
        continue
      }
      persist(
        roomId,
        'system',
        rc.outcome === 'busy'
          ? stepLine('timeout', cfg)
          : `Unity 에디터는 켜져 있지만 다시 컴파일한 결과를 확인하지 못했어요${rc.message ? ` (${rc.message.slice(0, 120)})` : ''}. Unity 창의 Console 에서 직접 확인해 주세요.`
      )
      return
    }
    const line = stepLine(step, cfg, e.message)
    if (line) persist(roomId, 'system', line)
    return
  }
}

/** runCore calls this once every run has ended (see setAfterRun). Never throws. */
function onRunEnded(run: Run): void {
  if (quitting) return
  const room = rooms.getRoom(run.roomId)
  if (!room) return
  const cfg = checkConfig()
  // cheap checks first; the folder is looked at only when the rest says yes
  const pre = {
    engine: room.engine,
    autoCheck: cfg.autoCheck,
    teamRoom: !!room.teamId,
    compareRoom: !!room.compareGroupId,
    ok: !!run.ok && !run.error,
    stopped: run.stopping,
    scriptChanged: scriptChanged(run.changes?.state === 'ok' ? run.changes.files : undefined, run.log)
  }
  if (checkSkipReason({ ...pre, isUnity: true })) return
  if (offRooms().has(room.id)) return // switched off for this room only
  const det = detectCwd(room.cwd)
  if (checkSkipReason({ ...pre, isUnity: det.isUnity })) return
  const gen = ++genSeq
  gens.set(room.id, gen)
  void runCheck(room, det.projectPath, run.runId, gen, cfg)
    .catch(() => undefined)
    .finally(() => {
      calledOff.delete(gen)
      if (gens.get(room.id) === gen) gens.delete(room.id)
    })
}

// ---------- the card ----------

function setCardState(roomId: string, messageId: number, state: 'applied' | 'dismissed'): void {
  const r = getDb()
    .prepare("SELECT content FROM cc_messages WHERE id = ? AND room_id = ? AND role = 'system'")
    .get(messageId, roomId) as { content: string } | undefined
  if (!r) return
  try {
    const c = JSON.parse(r.content) as Record<string, unknown>
    if (!c.unityCheck || typeof c.unityCheck !== 'object') return
    c.unityCheck = { ...(c.unityCheck as Record<string, unknown>), state }
    getDb().prepare('UPDATE cc_messages SET content = ? WHERE id = ?').run(JSON.stringify(c), messageId)
  } catch {
    return
  }
  const m = rooms.getMessage(roomId, messageId)
  if (m) send({ roomId, type: 'message', message: m })
}

async function applyCard(roomId: string, messageId: number): Promise<{ ok: boolean; error?: string; how?: midrun.SendResult['how'] }> {
  const card = rooms.getMessage(roomId, messageId)?.unityCheck
  if (!card) return { ok: false, error: 'Unity 확인 카드를 찾을 수 없어요.' }
  if (card.state === 'applied') return { ok: false, error: '이미 보냈어요.' }
  // the wording is the user's (unity fixPrompt); the error list comes from the stored card, never from the renderer
  const text = fillFixPrompt(unityConfig().fixPrompt, card.errors, card.count)
  const r = await midrun.sendMessage(roomId, text, null, 'queue')
  if (r.ok) setCardState(roomId, messageId, 'applied')
  return r
}

const roomOf = (v: unknown): CcRoom => {
  const room = rooms.getRoom(rooms.checkId(v))
  if (!room) throw new Error('방을 찾을 수 없어요.')
  if (room.teamId) throw new Error('AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.')
  return room
}

const checkMessageId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error('잘못된 메시지')
  return v
}

export function registerUnityCheckIpc(): void {
  setAfterRun(onRunEnded)
  app.once('before-quit', () => {
    quitting = true
  })
  handle('cc:unityCheckApply', (req) => applyCard(roomOf(req?.roomId).id, checkMessageId(req?.messageId)))
  handle('cc:unityCheckDismiss', (req) => setCardState(roomOf(req?.roomId).id, checkMessageId(req?.messageId), 'dismissed'))
  handle('cc:unityCheckSettings', (req) => {
    const r = (req ?? {}) as { autoCheck?: unknown; roomId?: unknown; roomOn?: unknown }
    if (r.autoCheck !== undefined) {
      if (typeof r.autoCheck !== 'boolean') throw new Error('잘못된 값')
      saveAutoCheck(r.autoCheck)
    }
    const roomId = r.roomId === undefined ? undefined : roomOf(r.roomId).id
    if (r.roomOn !== undefined) {
      if (typeof r.roomOn !== 'boolean' || !roomId) throw new Error('잘못된 값')
      saveRoomOn(roomId, r.roomOn)
    }
    return settingsView(roomId)
  })
}

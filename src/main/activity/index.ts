// [activity] "AI가 일하는 중" awareness: collects working/done/approval states from Claude Code / Codex runs and
// web tabs, and drives tab badges, the floating mini window, toasts, taskbar, tray tooltip and sounds.
import type { BrowserWindow } from 'electron'
import {
  isCliKind,
  SOUND_EVENTS,
  type ActivityApproval,
  type ActivityTarget,
  type CcEngine,
  type SoundEvent
} from '../../shared/ipc'
import { answerPermission } from '../claudeCode/runner'
import { getRoom } from '../claudeCode/rooms'
import { getTeam, teamExists } from '../claudeCode/teamStore'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getService, listServiceDefs } from '../services'
import { getMainWindow, showMainWindow } from '../windows/mainWindow'
import { setTrayTooltip } from '../windows/tray'
import { patchAlerts, readAlerts } from './alerts'
import { destroyMini, resizeMini, sendToMini, setMiniVisible } from './miniWindow'
import { closeAllToasts, closeApproval, initToastActivation, notifyApproval, notifyAttention, notifyDone, notifyRepeatFail, notifyStall } from './notify'
import { flushQuietDigest, newTopic, phoneNotify, sendTest } from './phone'
import { isQuietAt } from './quiet'
import { pickSound, resetSound, soundDataUrl } from './sounds'
import * as st from './state'
import { StallTracker } from './stall'
import { flash, resetTaskbar, updateTaskbar } from './taskbar'

const WEB_TIMEOUT_MS = 10 * 60_000
const SWEEP_MS = 30_000
const SOUND_GAP_MS = 1500
const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const KEY_RE = /^[A-Za-z0-9:_-]{1,100}$/

let offs: (() => void)[] = []
let sweepTimer: NodeJS.Timeout | null = null
let scheduled = false
let disposed = false
let lastSoundAt = 0
let jumpCursor = ''
/** mini window × : these "key:state" entries stay hidden until something new appears */
let dismissed: Set<string> | null = null
/** Claude Code permission requests per room, oldest first */
const approvalQueue = new Map<string, ActivityApproval[]>()
/** "오래 멈춘" detection: last movement per working target (see stall.ts for when a target is judged) */
const stall = new StallTracker()
/** engine of the run currently active in each room (cc:run-activity carries only the room id) */
const roomEngine = new Map<string, CcEngine>()

// ---------- helpers ----------

/** Tab (service id) that hosts rooms of this engine */
const ccServiceId = (engine: CcEngine = 'claude'): string => {
  const kind = engine === 'codex' ? 'codex' : engine === 'antigravity' ? 'antigravity' : 'claude-code'
  return listServiceDefs().find((d) => d.kind === kind)?.id ?? kind
}
/** [AI 회의] tab of the meetings; a participant room's approval cards are shown there too */
const teamServiceId = (): string => listServiceDefs().find((d) => d.kind === 'team')?.id ?? 'team'
/** a room's own target key (Codex rooms have cards too: 외부 도구) */
const roomKey = (roomId: string): string => st.ccKey(roomId, roomEngine.get(roomId) ?? getRoom(roomId)?.engine)
const teamKey = (teamId: string): string => `team:${teamId}`
/** meeting of an AI 회의 participant room (null = ordinary room) */
const teamIdOf = (roomId: string): string | null => getRoom(roomId)?.teamId ?? null

function sendMain(channel: string, payload: unknown): void {
  const w = getMainWindow()
  if (w && !w.isDestroyed()) w.webContents.send(channel, payload)
}

/** Main window is in front and has keyboard focus (not minimized / hidden / behind another app). */
function mainFocused(): boolean {
  const w = getMainWindow()
  return !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused()
}

/** The user is looking at this target right now. */
function isViewed(t: ActivityTarget): boolean {
  if (!mainFocused()) return false
  const seen = st.getSeen()
  if (t.roomId) return seen.services.includes(t.serviceId) && seen.ccRooms.includes(t.roomId)
  return seen.services.includes(t.serviceId)
}

function playSound(event: SoundEvent): void {
  const a = readAlerts()
  if (!a.sound.enabled || isQuietAt(a.quiet)) return
  const now = Date.now()
  if (now - lastSoundAt < SOUND_GAP_MS) return // e.g. broadcast answers finishing together
  lastSoundAt = now
  sendMain('activity:sound', { event })
}

function trayText(targets: ActivityTarget[]): string {
  const n = (s: ActivityTarget['state']): number => targets.filter((t) => t.state === s).length
  const failed = targets.filter((t) => t.state === 'done' && t.failed).length
  const parts = [
    n('working') && `일하는 중 ${n('working')}`,
    n('approval') && `승인 대기 ${n('approval')}`,
    n('done') - failed > 0 && `완료 ${n('done') - failed}`,
    failed > 0 && `오류 ${failed}`
  ].filter(Boolean)
  return parts.length ? `AI Hub · ${parts.join(' · ')}` : 'AI Hub'
}

// ---------- publish ----------

/** Coalesce many changes in one tick into a single publish. */
function changed(): void {
  if (scheduled) return
  scheduled = true
  setImmediate(flush)
}

function flush(): void {
  scheduled = false
  if (disposed || !getMainWindow()) return
  // Rooms deleted after their run ended: drop their targets
  for (const t of st.allTargets()) if (t.roomId && !getRoom(t.roomId) && !teamExists(t.roomId)) st.removeTarget(t.key)

  const snap = st.snapshot()
  sendMain('activity:update', snap)
  sendToMini('activity:update', snap)
  const alerts = readAlerts()
  const w = getMainWindow()
  if (w) {
    updateTaskbar(w, snap, {
      enabled: alerts.taskbar,
      onDecision: (t, d) => t.roomId && t.approval && approve(t.roomId, t.approval.requestId, d)
    })
  }
  setTrayTooltip(trayText(snap.targets))

  const entries = snap.targets.map((t) => `${t.key}:${t.state}`)
  if (dismissed && entries.some((e) => !dismissed?.has(e))) dismissed = null
  setMiniVisible(alerts.miniWindow && entries.length > 0 && !mainFocused() && !dismissed)
}

// ---------- state transitions ----------

function markDone(base: ActivityTarget, toastTitle?: string, failed = false): void {
  const t: ActivityTarget = { ...base, state: 'done', since: Date.now(), approval: undefined, failed: failed || undefined }
  if (failed) toastTitle = `${t.label} 오류로 멈춤`
  if (isViewed(t)) {
    st.removeTarget(t.key)
    return changed()
  }
  st.putTarget(t)
  changed()
  playSound('done')
  // Phone push only for rooms (Claude Code / Codex / AI 회의). Website tabs have no roomId: their answer detection is unverified.
  if (t.roomId) phoneNotify(failed ? 'error' : 'done', t.key, t.label, mainFocused())
  if (!mainFocused()) {
    const a = readAlerts()
    if (a.notifyDone) notifyDone(t.key, t.label, () => focusTarget(t.key), toastTitle)
    if (a.taskbar) flash(getMainWindow(), true)
  }
}

/** Done targets the user is now looking at become idle. */
function clearViewed(): void {
  if (!mainFocused()) return
  for (const t of st.allTargets()) if (t.state === 'done' && isViewed(t)) st.removeTarget(t.key)
}

function setRoomApproval(roomId: string, label: string): void {
  const key = roomKey(roomId)
  const cur = st.getTarget(key)
  const queue = approvalQueue.get(roomId) ?? []
  const inTeam = !!teamIdOf(roomId)
  if (queue.length) {
    const since = cur?.state === 'approval' ? cur.since : Date.now()
    // AI 회의 cards live in the team tab
    const serviceId = inTeam ? teamServiceId() : ccServiceId(roomEngine.get(roomId) ?? getRoom(roomId)?.engine)
    st.putTarget({ key, serviceId, roomId, label, state: 'approval', since, approval: queue[0] })
  } else if (cur?.state === 'approval' && inTeam) {
    st.removeTarget(key) // the meeting's own target shows that it is still working
  } else if (cur?.state === 'approval') {
    st.putTarget({ ...cur, state: 'working', since: Date.now(), approval: undefined })
  }
}

/** Target key whose movement a room's events count for (AI 회의 participants count for their meeting). */
function stallKeyOf(roomId: string): string | null {
  const tid = teamIdOf(roomId)
  if (tid) return teamKey(tid)
  const engine = roomEngine.get(roomId)
  return engine ? st.ccKey(roomId, engine) : null
}

/** Any sign of life on this target; a stall notice that was showing is released. */
function moved(key: string | null, real = false, engine?: CcEngine): void {
  if (!key) return
  if (!stall.touch(key, Date.now(), real, engine)) return
  const cur = st.getTarget(key)
  if (cur?.stalled) {
    st.putTarget({ ...cur, stalled: false })
    changed()
  }
}

/** Only plainly 'working' targets are judged. Waiting for approval (room, or any participant of a meeting) is not a stall. */
function stallEligible(key: string): boolean {
  const t = st.getTarget(key)
  if (!t || t.state !== 'working') return false
  if (key.startsWith('team:')) {
    for (const roomId of approvalQueue.keys()) if (teamKey(teamIdOf(roomId) ?? '') === key) return false
  }
  return true
}

function sweepStalls(): void {
  const cfg = readAlerts()
  for (const k of stall.keys()) if (!st.getTarget(k)) stall.remove(k)
  if (!cfg.stall.enabled) {
    for (const t of st.allTargets()) if (t.stalled) st.putTarget({ ...t, stalled: false })
    return changed()
  }
  for (const key of stall.check(Date.now(), cfg.stall.minutes * 60_000, stallEligible)) {
    const cur = st.getTarget(key)
    if (!cur || cur.state !== 'working') continue
    st.putTarget({ ...cur, stalled: true })
    changed()
    // status phrase + room name only (see phone.ts); the toast shows only when the user is not looking at the app
    phoneNotify('stall', key, cur.label, mainFocused())
    if (!mainFocused()) notifyStall(key, cur.label, () => focusTarget(key))
  }
}

function wireSources(): void {
  offs.push(
    hubEvents.on('cc:run-start', ({ roomId, roomName, engine }) => {
      approvalQueue.delete(roomId)
      roomEngine.set(roomId, engine)
      if (teamIdOf(roomId)) return moved(stallKeyOf(roomId)) // AI 회의 participant: the meeting has its own target (cc:team-start)
      st.putTarget({
        key: st.ccKey(roomId, engine),
        serviceId: ccServiceId(engine),
        roomId,
        label: roomName,
        state: 'working',
        since: Date.now()
      })
      stall.start(st.ccKey(roomId, engine), engine, Date.now())
      changed()
    }),
    hubEvents.on('cc:run-activity', ({ roomId }) => {
      const engine = roomEngine.get(roomId)
      if (engine) moved(stallKeyOf(roomId), true, engine)
    }),
    // Shares the on/off switch with the stall notice. Toast only: no sound, no phone push. Unlike the stall toast it
    // also shows while the app is in front, as long as the user is not looking at that room.
    hubEvents.on('cc:run-repeat-fail', ({ roomId }) => {
      const engine = roomEngine.get(roomId) // gone once the run has ended
      if (!engine || teamIdOf(roomId) || !readAlerts().stall.enabled) return
      const key = st.ccKey(roomId, engine)
      const t = st.getTarget(key)
      if (!t || t.state === 'done' || isViewed(t)) return
      notifyRepeatFail(roomId, t.label, () => openRoom(roomId))
    }),
    hubEvents.on('cc:permission', ({ roomId, requestId, toolName, summary, kind }) => {
      // question / plan / 외부 도구 card: only "something waits" is known here (summary is ''); no buttons anywhere
      const ask = kind === 'question' || kind === 'plan' || kind === 'external' ? kind : null
      const tid = teamIdOf(roomId)
      const label = (tid && getTeam(tid)?.name) || getRoom(roomId)?.name || st.getTarget(roomKey(roomId))?.label || 'Claude Code'
      const queue = approvalQueue.get(roomId) ?? []
      queue.push(ask ? { requestId, toolName, summary: '', kind: ask } : { requestId, toolName, summary })
      approvalQueue.set(roomId, queue)
      moved(stallKeyOf(roomId))
      setRoomApproval(roomId, label)
      changed()
      const t = st.getTarget(roomKey(roomId))
      if (t && !isViewed(t)) {
        playSound('approval')
        phoneNotify(ask ?? 'approval', roomKey(roomId), label, mainFocused())
      }
      if (!mainFocused()) {
        const a = readAlerts()
        const silent = isQuietAt(a.quiet)
        if (a.notifyApproval && ask) {
          notifyAttention({ requestId, roomName: label, kind: ask, silent, onClick: () => focusTarget(roomKey(roomId)) })
        } else if (a.notifyApproval) {
          notifyApproval({
            requestId,
            roomName: label,
            toolName,
            summary,
            silent,
            onDecision: (d) => approve(roomId, requestId, d),
            onClick: () => focusTarget(roomKey(roomId))
          })
        }
        if (a.taskbar) flash(getMainWindow(), true)
      }
    }),
    hubEvents.on('cc:permission-resolved', ({ roomId, requestId }) => {
      closeApproval(requestId)
      const queue = (approvalQueue.get(roomId) ?? []).filter((q) => q.requestId !== requestId)
      if (queue.length) approvalQueue.set(roomId, queue)
      else approvalQueue.delete(roomId)
      moved(stallKeyOf(roomId)) // the wait for the user does not count as silence
      const cur = st.getTarget(roomKey(roomId))
      if (cur) setRoomApproval(roomId, cur.label)
      changed()
    }),
    hubEvents.on('cc:run-end', ({ roomId, engine, stopped, ok, quiet }) => {
      for (const q of approvalQueue.get(roomId) ?? []) closeApproval(q.requestId)
      approvalQueue.delete(roomId)
      const key = st.ccKey(roomId, engine)
      const cur = st.getTarget(key)
      if (teamIdOf(roomId)) moved(stallKeyOf(roomId))
      else stall.remove(key)
      roomEngine.delete(roomId)
      const room = getRoom(roomId)
      // quiet = a keep-alive message the app sent by itself (캐시 만료 전 안내): no "답변 완료" notice
      if (stopped || quiet || !room || !cur || room.teamId) {
        st.removeTarget(key)
        return changed()
      }
      // success and error both mean "come and look"
      markDone({ ...cur, label: room.name }, undefined, !ok)
    }),
    hubEvents.on('cc:team-start', ({ teamId, name }) => {
      st.putTarget({ key: teamKey(teamId), serviceId: teamServiceId(), roomId: teamId, label: name, state: 'working', since: Date.now() })
      stall.start(teamKey(teamId), 'team', Date.now())
      changed()
    }),
    hubEvents.on('cc:team-end', ({ teamId, name, reason }) => {
      const key = teamKey(teamId)
      stall.remove(key)
      const cur = st.getTarget(key)
      if (reason === 'stopped' || !cur) {
        st.removeTarget(key)
        return changed()
      }
      markDone({ ...cur, label: name }, reason === 'paused' ? `${name} 라운드 끝 (다음 라운드 대기)` : `${name} 회의 끝남`)
    }),
    hubEvents.on('site:message-sent', ({ serviceId, at }) => {
      const def = getService(serviceId)
      if (!def || isCliKind(def.kind) || def.openMode === 'external') return
      st.putTarget({ key: serviceId, serviceId, label: def.name, state: 'working', since: at || Date.now() })
      changed()
    }),
    hubEvents.on('site:response', ({ serviceId }) => {
      const cur = st.getTarget(serviceId)
      // only a response after a detected send counts (page reloads re-detect old answers)
      if (cur?.state === 'working') markDone(cur)
    }),
    hubEvents.on('site:idle', ({ serviceId }) => {
      const cur = st.getTarget(serviceId)
      // the site stopped without a new answer: nothing to announce, just no "working" left behind
      if (cur && !cur.roomId && cur.state === 'working' && st.removeTarget(serviceId)) changed()
    }),
    // 자동 실행 보기: a Claude Code run started outside the app, for folders with 소식 받기 on. Only the folder name
    // and a fixed status phrase go out (see phone.ts). started / journal are not announced: a repeating script
    // would send one of each per round, and "finished" already tells that a round ended.
    hubEvents.on('watch:event', ({ folderKey, name, kind }) => {
      if (kind !== 'finished' && kind !== 'stalled') return
      const key = `watch:${folderKey}`
      const label = `${name} (자동 실행)`
      const a = readAlerts()
      if (kind === 'finished') {
        phoneNotify('done', key, label, mainFocused())
        if (!mainFocused() && a.notifyDone) notifyDone(key, label, () => focusTarget(key), `${label} 한 차례 끝남`)
      } else {
        if (!a.stall.enabled) return
        phoneNotify('stall', key, label, mainFocused())
        if (!mainFocused()) notifyStall(key, label, () => focusTarget(key))
      }
    }),
    hubEvents.on('services:changed', () => changed())
  )
}

// ---------- user actions ----------

/** Show the main window at that target (tab + Claude Code room). */
export function focusTarget(key: string): void {
  const t = st.getTarget(key)
  showMainWindow()
  if (t) sendMain('activity:focus', t.roomId ? { serviceId: t.serviceId, roomId: t.roomId } : { serviceId: t.serviceId })
  setMiniVisible(false)
}

/** Show that room, whether or not it still has a target. No such room (deleted, in the trash): only the app window. */
function openRoom(roomId: string): void {
  showMainWindow()
  const room = getRoom(roomId)
  if (room) sendMain('activity:focus', { serviceId: ccServiceId(room.engine), roomId })
  setMiniVisible(false)
}

/** "나를 기다리는 곳으로": approvals (oldest first), then done (newest first); cycles on each press. */
export function jumpNext(): void {
  const list = st.waitingOrder()
  if (!list.length) {
    jumpCursor = ''
    return showMainWindow()
  }
  const i = list.findIndex((t) => t.key === jumpCursor)
  const next = list[(i + 1) % list.length]
  jumpCursor = next.key
  focusTarget(next.key)
}

function approve(roomId: string, requestId: string, decision: 'allow' | 'deny'): void {
  if (!ID_RE.test(roomId) || !ID_RE.test(requestId)) return
  if (decision !== 'allow' && decision !== 'deny') return
  // a question / plan / 외부 도구 card is never answered from outside its room (mini window, toast, taskbar): show the room
  // instead. The runner refuses such an answer as well (answerPermission without viaCard).
  const known = (approvalQueue.get(roomId) ?? []).find((q) => q.requestId === requestId)
  if (known && (known.kind ?? 'tool') !== 'tool') {
    focusTarget(roomKey(roomId))
    return
  }
  answerPermission(roomId, requestId, decision)
}

const checkEvent = (ev: unknown): SoundEvent => {
  if (!SOUND_EVENTS.includes(ev as SoundEvent)) throw new Error('bad sound event')
  return ev as SoundEvent
}
const strList = (v: unknown, re: RegExp): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && re.test(x)).slice(0, 20) : []

export function registerActivityIpc(): void {
  handle('activity:get', () => st.snapshot())
  handle('activity:seen', (req) => {
    st.setSeen({ services: strList(req?.services, KEY_RE), ccRooms: strList(req?.ccRooms, ID_RE) })
    clearViewed()
    changed()
  })
  handle('activity:approve', (req) => {
    approve(String(req?.roomId ?? ''), String(req?.requestId ?? ''), req?.decision)
  })
  handle('activity:jump', (req) => {
    const key = typeof req?.key === 'string' && KEY_RE.test(req.key) ? req.key : ''
    if (key) focusTarget(key)
  })
  handle('activity:jumpNext', () => jumpNext())
  handle('activity:getAlerts', () => readAlerts())
  handle('activity:setAlerts', (req) => {
    const a = patchAlerts(req)
    changed()
    return a
  })
  handle('activity:phoneNewTopic', () => newTopic())
  handle('activity:phoneTest', () => sendTest())
  handle('activity:testSound', (req) => sendMain('activity:sound', { event: checkEvent(req?.event), test: true }))
  handle('activity:pickSound', (req) => pickSound(checkEvent(req?.event)))
  handle('activity:resetSound', (req) => resetSound(checkEvent(req?.event)))
  handle('activity:soundData', (req) => soundDataUrl(checkEvent(req?.event)))
  handle('activity:miniResize', (req) => {
    if (typeof req?.height === 'number' && Number.isFinite(req.height)) resizeMini(req.height)
  })
  handle('activity:miniDismiss', () => {
    dismissed = new Set(st.snapshot().targets.map((t) => `${t.key}:${t.state}`))
    setMiniVisible(false)
  })
}

// ---------- lifecycle ----------

/** Called once after the main window exists. */
export function initActivity(win: BrowserWindow): void {
  wireSources()
  // click/button on a toast whose request cannot be identified: bring the user to whatever waits for them
  initToastActivation(() => {
    jumpCursor = '' // from the start: the oldest waiting approval, not the one after the last jump
    jumpNext()
  }, openRoom)
  win.on('focus', () => {
    flash(win, false)
    clearViewed()
    changed()
  })
  win.on('blur', changed)
  win.on('show', changed)
  win.on('hide', changed)
  win.on('minimize', changed)
  win.on('restore', changed)
  win.on('closed', () => {
    resetTaskbar()
    // a hidden mini window would otherwise keep the app alive (window-all-closed never fires)
    destroyMini()
  })

  // Web answer detection is unverified: never show "working" forever
  sweepTimer = setInterval(() => {
    const now = Date.now()
    let any = false
    for (const t of st.allTargets()) {
      if (!t.roomId && t.state === 'working' && now - t.since > WEB_TIMEOUT_MS) any = st.removeTarget(t.key) || any
    }
    if (any) changed()
    sweepStalls()
    flushQuietDigest()
  }, SWEEP_MS)
  changed()
}

export function disposeActivity(): void {
  disposed = true
  for (const off of offs) off()
  offs = []
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = null
  closeAllToasts()
  destroyMini()
}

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
import { closeAllToasts, closeApproval, initToastActivation, notifyApproval, notifyDone } from './notify'
import { newTopic, phoneNotify, sendTest } from './phone'
import { pickSound, resetSound, soundDataUrl } from './sounds'
import * as st from './state'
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

// ---------- helpers ----------

/** Tab (service id) that hosts rooms of this engine */
const ccServiceId = (engine: CcEngine = 'claude'): string => {
  const kind = engine === 'codex' ? 'codex' : engine === 'antigravity' ? 'antigravity' : 'claude-code'
  return listServiceDefs().find((d) => d.kind === kind)?.id ?? kind
}
/** [AI 회의] tab of the meetings; a participant room's approval cards are shown there too */
const teamServiceId = (): string => listServiceDefs().find((d) => d.kind === 'team')?.id ?? 'team'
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
  if (!readAlerts().sound.enabled) return
  const now = Date.now()
  if (now - lastSoundAt < SOUND_GAP_MS) return // e.g. broadcast answers finishing together
  lastSoundAt = now
  sendMain('activity:sound', { event })
}

function trayText(targets: ActivityTarget[]): string {
  const n = (s: ActivityTarget['state']): number => targets.filter((t) => t.state === s).length
  const parts = [
    n('working') && `일하는 중 ${n('working')}`,
    n('approval') && `승인 대기 ${n('approval')}`,
    n('done') && `완료 ${n('done')}`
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
  const t: ActivityTarget = { ...base, state: 'done', since: Date.now(), approval: undefined }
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
  const key = st.ccKey(roomId)
  const cur = st.getTarget(key)
  const queue = approvalQueue.get(roomId) ?? []
  const inTeam = !!teamIdOf(roomId)
  if (queue.length) {
    const since = cur?.state === 'approval' ? cur.since : Date.now()
    // permission cards exist only in Claude Code rooms (Codex runs never ask); AI 회의 cards live in the team tab
    const serviceId = inTeam ? teamServiceId() : ccServiceId('claude')
    st.putTarget({ key, serviceId, roomId, label, state: 'approval', since, approval: queue[0] })
  } else if (cur?.state === 'approval' && inTeam) {
    st.removeTarget(key) // the meeting's own target shows that it is still working
  } else if (cur?.state === 'approval') {
    st.putTarget({ ...cur, state: 'working', since: Date.now(), approval: undefined })
  }
}

function wireSources(): void {
  offs.push(
    hubEvents.on('cc:run-start', ({ roomId, roomName, engine }) => {
      approvalQueue.delete(roomId)
      if (teamIdOf(roomId)) return // AI 회의 participant: the meeting has its own target (cc:team-start)
      st.putTarget({
        key: st.ccKey(roomId, engine),
        serviceId: ccServiceId(engine),
        roomId,
        label: roomName,
        state: 'working',
        since: Date.now()
      })
      changed()
    }),
    hubEvents.on('cc:permission', ({ roomId, requestId, toolName, summary }) => {
      const tid = teamIdOf(roomId)
      const label = (tid && getTeam(tid)?.name) || getRoom(roomId)?.name || st.getTarget(st.ccKey(roomId))?.label || 'Claude Code'
      const queue = approvalQueue.get(roomId) ?? []
      queue.push({ requestId, toolName, summary })
      approvalQueue.set(roomId, queue)
      setRoomApproval(roomId, label)
      changed()
      const t = st.getTarget(st.ccKey(roomId))
      if (t && !isViewed(t)) {
        playSound('approval')
        phoneNotify('approval', st.ccKey(roomId), label, mainFocused())
      }
      if (!mainFocused()) {
        const a = readAlerts()
        if (a.notifyApproval) {
          notifyApproval({
            requestId,
            roomName: label,
            toolName,
            summary,
            onDecision: (d) => approve(roomId, requestId, d),
            onClick: () => focusTarget(st.ccKey(roomId))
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
      const cur = st.getTarget(st.ccKey(roomId))
      if (cur) setRoomApproval(roomId, cur.label)
      changed()
    }),
    hubEvents.on('cc:run-end', ({ roomId, engine, stopped, ok }) => {
      for (const q of approvalQueue.get(roomId) ?? []) closeApproval(q.requestId)
      approvalQueue.delete(roomId)
      const key = st.ccKey(roomId, engine)
      const cur = st.getTarget(key)
      const room = getRoom(roomId)
      if (stopped || !room || !cur || room.teamId) {
        st.removeTarget(key)
        return changed()
      }
      // success and error both mean "come and look"
      markDone({ ...cur, label: room.name }, undefined, !ok)
    }),
    hubEvents.on('cc:team-start', ({ teamId, name }) => {
      st.putTarget({ key: teamKey(teamId), serviceId: teamServiceId(), roomId: teamId, label: name, state: 'working', since: Date.now() })
      changed()
    }),
    hubEvents.on('cc:team-end', ({ teamId, name, reason }) => {
      const key = teamKey(teamId)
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
  initToastActivation(() => jumpNext())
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

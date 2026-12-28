// [cc] 캐시 만료 전 안내 (Claude Code rooms only; settings: config/token-saver.default.json "cacheWarn", room switch
// 0022 cache_warn). Pure rules: ./cacheWarnCore.ts.
//
//  - a run ends (setAfterRun) in a big Claude room with a session -> warnAfterMin later the room shows a banner and,
//    when the app is not in front, one toast (click = open the room)
//  - [정리해 두기]   compactRoom (the same /compact as the 정리하기 button)
//  - [2시간만 유지]  a short tagged message (keepAlive run: no tools, quiet end) every keepAliveIntervalMin, up to
//                    keepAliveMaxMin after the button; stops on [그만], on any other run in the room, on a failure
//                    (one line why) and when the app quits (timers live in memory only)
//  - [그냥 두기]     nothing more for this break (until the next run)
// Times are checked against the wall clock every 30 s (not one long setTimeout), so a PC that slept does not send a
// keep-alive after the cache is already gone.
import { app } from 'electron'
import { CC_CACHE_WARN_ACTIONS, type CcCacheWarn, type CcCacheWarnAction } from '../../shared/ipc'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { notifyDone } from '../activity/notify'
import { readAlerts } from '../activity/alerts'
import { listServiceDefs } from '../services'
import { getMainWindow, showMainWindow } from '../windows/mainWindow'
import {
  armBlock,
  cacheBaseOf,
  expiresAtOf,
  keepSendBlock,
  limitTightOf,
  minutesLeft,
  nextKeepAt,
  startKeep,
  warnAtOf,
  warnToast,
  type CacheWarnConfig
} from './cacheWarnCore'
import * as rooms from './rooms'
import { emitRoom, runs, setAfterRun, type Run } from './runCore'
import { compactRoom, startRun } from './runner'
import { cacheWarnConfig } from './tokenSaver'
import { getLimits } from '../usage/limits'
import { settings } from '../storage/settings'

const TICK_MS = 30_000

interface State {
  /** the last model call of the room's last run (or keep-alive), else its end: the cache lives cacheMin from here */
  lastEnd: number
  tokens: number
  approx: boolean
  /** waiting = timer armed, nothing shown yet; dismissed = 그냥 두기 / 그만 (nothing until the next run) */
  phase: 'waiting' | 'warn' | 'keeping' | 'dismissed'
  keep?: { until: number; nextAt: number; sending: boolean }
  note?: string
  keepBlocked?: boolean
}

const states = new Map<string, State>()

/** same rule as the 한도 배너, checked again right before every keep-alive message (another room may have used it up) */
function limitTightNow(): boolean {
  try {
    return limitTightOf(getLimits().claude?.windows, settings().get('usage')?.alertPct ?? 80, Date.now())
  } catch {
    return false // no usage data: the button-side check still applies
  }
}
let ticker: NodeJS.Timeout | null = null

function pub(roomId: string, s: State | undefined, cfg = cacheWarnConfig()): CcCacheWarn | null {
  if (!s || (s.phase !== 'warn' && s.phase !== 'keeping')) return null
  return {
    roomId,
    phase: s.phase,
    expiresAt: expiresAtOf(cfg, s.lastEnd),
    tokens: s.tokens,
    approx: s.approx,
    ...(s.keep ? { keepNextAt: s.keep.nextAt, keepUntil: s.keep.until, keepSending: s.keep.sending } : {}),
    ...(s.note ? { note: s.note } : {}),
    ...(s.keepBlocked ? { keepBlocked: true } : {}),
    keepMaxMin: cfg.keepAliveMaxMin,
    keepIntervalMin: cfg.keepAliveIntervalMin
  }
}

function emit(roomId: string): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:cacheWarnEvent', { roomId, info: pub(roomId, states.get(roomId)) })
}

function clearRoom(roomId: string): void {
  if (!states.delete(roomId)) return
  emit(roomId)
  if (!states.size) stopTicker()
}

function ensureTicker(): void {
  if (ticker) return
  ticker = setInterval(() => void tick(), TICK_MS)
  ticker.unref?.()
}

function stopTicker(): void {
  if (ticker) clearInterval(ticker)
  ticker = null
}

const mainFocused = (): boolean => {
  const w = getMainWindow()
  return !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused()
}

/** Show the main window on that room (the route the mini status window uses: activity:focus). */
function openRoom(roomId: string): void {
  const def = listServiceDefs().find((d) => d.kind === 'claude-code')
  showMainWindow()
  const win = getMainWindow()
  if (def && win && !win.isDestroyed()) win.webContents.send('activity:focus', { serviceId: def.id, roomId })
}

const sizeOf = (roomId: string): { tokens: number; approx: boolean } | null => {
  const c = rooms.getRoom(roomId)?.context
  return c ? { tokens: c.usedTokens, approx: !!c.approx } : null
}

function armInput(roomId: string, scheduled: boolean) {
  const room = rooms.getRoom(roomId)
  if (!room) return null
  return {
    room,
    input: {
      engine: room.engine,
      teamId: room.teamId,
      sessionId: room.sessionId,
      usedTokens: room.context?.usedTokens ?? null,
      running: runs.has(roomId),
      scheduled,
      roomOn: !room.cacheWarnOff
    }
  }
}

// ---------- the warning ----------

function fireWarn(roomId: string, s: State, cfg: CacheWarnConfig, now: number): void {
  const a = armInput(roomId, false)
  if (!a || armBlock(cfg, a.input)) {
    clearRoom(roomId)
    return
  }
  const size = sizeOf(roomId)
  if (size) Object.assign(s, size)
  s.phase = 'warn'
  emit(roomId)
  const left = minutesLeft(expiresAtOf(cfg, s.lastEnd), now)
  // one toast, only while there is still time to act (a PC that slept past the hour gets the banner only)
  if (left > 0 && !mainFocused()) {
    try {
      if (readAlerts().notifyDone) notifyDone(`cachewarn:${roomId}`, a.room.name, () => openRoom(roomId), warnToast(a.room.name, s.tokens, s.approx, left))
    } catch {
      /* a toast never breaks the warning */
    }
  }
}

// ---------- keep-alive ----------

function failKeep(roomId: string, s: State, why: string): void {
  s.keep = undefined
  s.phase = 'warn'
  s.keepBlocked = true
  s.note = `캐시 유지를 멈췄어요: ${why.split(/\r?\n/)[0].slice(0, 160)}`
  emit(roomId)
}

async function sendKeep(roomId: string, s: State, cfg: CacheWarnConfig, now: number): Promise<void> {
  // s may be an old copy: the room was deleted (or restored since) or a run of the user came in between
  if (!s.keep || states.get(roomId) !== s) return
  // the time asked for is used up (also after the PC slept): no message past it, the usual warning comes back
  if (now > s.keep.until) {
    s.keep = undefined
    s.phase = 'waiting'
    s.note = `${Math.round(cfg.keepAliveMaxMin / 6) / 10}시간 유지를 마쳤어요.`
    emit(roomId)
    return
  }
  const room = rooms.getRoom(roomId)
  const block = keepSendBlock({ roomExists: !!room, running: runs.has(roomId), hasSession: !!room?.sessionId, limitTight: limitTightNow() })
  if (block) return failKeep(roomId, s, block)
  if (now >= expiresAtOf(cfg, s.lastEnd)) return failKeep(roomId, s, '그사이 캐시가 이미 사라졌어요 (PC 가 잠들어 있었을 수 있어요).')
  s.keep.sending = true
  emit(roomId)
  let r: { ok: boolean; error?: string }
  try {
    r = await startRun(roomId, cfg.keepAliveText, null, { keepAlive: true })
  } catch (e) {
    r = { ok: false, error: String((e as Error)?.message ?? e) }
  }
  if (!r.ok && states.get(roomId) === s && s.phase === 'keeping') failKeep(roomId, s, r.error ?? '보내지 못했어요.')
}

async function tick(): Promise<void> {
  const cfg = cacheWarnConfig()
  const now = Date.now()
  for (const [roomId, s] of [...states]) {
    if (states.get(roomId) !== s) continue // gone while the one before was being sent
    if (s.phase === 'waiting' && now >= warnAtOf(cfg, s.lastEnd)) fireWarn(roomId, s, cfg, now)
    else if (s.phase === 'keeping' && s.keep && !s.keep.sending && now >= s.keep.nextAt) await sendKeep(roomId, s, cfg, now)
  }
}

// ---------- run hooks ----------

/** runCore calls this once every run has ended (see setAfterRun). Never throws. */
function onRunEnded(run: Run): void {
  if (run.engine !== 'claude') return
  const roomId = run.roomId
  const cfg = cacheWarnConfig()
  const now = Date.now()
  const s = states.get(roomId)
  if (run.keepAlive) {
    // [그만] / a run of the user / the room deleted came in between: that already decided
    if (!s || s.phase !== 'keeping' || !s.keep) return
    s.keep.sending = false
    if (run.stopping) return failKeep(roomId, s, '보낸 유지 메시지가 중지됐어요.')
    if (!run.ok) return failKeep(roomId, s, run.error || '유지 메시지가 실패했어요.')
    s.lastEnd = cacheBaseOf(run.lastCallAt, now)
    const size = sizeOf(roomId)
    if (size) Object.assign(s, size)
    const next = nextKeepAt(cfg, s.lastEnd, s.keep.until)
    if (next === null) {
      // the time asked for is used up: the usual warning comes again before this cache goes away
      s.keep = undefined
      s.phase = 'waiting'
      s.note = `${Math.round(cfg.keepAliveMaxMin / 6) / 10}시간 유지를 마쳤어요.`
    } else s.keep.nextAt = next
    emit(roomId)
    ensureTicker()
    return
  }
  // any other run (the user's message, 정리하기, a schedule, a compare send): start over from its end
  const a = armInput(roomId, run.scheduled)
  if (!a || armBlock(cfg, a.input)) {
    clearRoom(roomId)
    return
  }
  const size = sizeOf(roomId)!
  states.set(roomId, { lastEnd: cacheBaseOf(run.lastCallAt, now), tokens: size.tokens, approx: size.approx, phase: 'waiting' })
  emit(roomId) // an old banner goes away
  ensureTicker()
}

/** A run starts: unless it is our own keep-alive, whatever was going on for this room stops. */
function onRunStart(roomId: string): void {
  if (runs.get(roomId)?.keepAlive) return
  clearRoom(roomId)
}

// ---------- actions ----------

async function act(roomId: string, action: CcCacheWarnAction): Promise<{ ok: boolean; error?: string }> {
  const s = states.get(roomId)
  const cfg = cacheWarnConfig()
  const now = Date.now()
  if (action === 'dismiss' || action === 'stopKeep') {
    if (s) {
      s.phase = 'dismissed'
      s.keep = undefined
      emit(roomId)
    }
    return { ok: true }
  }
  if (!s || (s.phase !== 'warn' && s.phase !== 'keeping')) return { ok: false, error: '이미 지난 안내예요.' }
  if (runs.has(roomId)) return { ok: false, error: '지금 실행 중이에요. 끝난 뒤에 다시 해 주세요.' }
  if (action === 'compact') return compactRoom(roomId, '')
  // keep
  if (s.phase === 'keeping') return { ok: true }
  if (s.keepBlocked) return { ok: false, error: '이번에는 유지 메시지를 보낼 수 없어요. 정리해 두기를 써 주세요.' }
  const k = startKeep(cfg, s.lastEnd, now)
  if (!k) return { ok: false, error: '캐시가 이미 사라져서 유지할 수 없어요.' }
  s.keep = { ...k, sending: false }
  s.phase = 'keeping'
  s.note = undefined
  emit(roomId)
  ensureTicker()
  if (k.nextAt <= now) void sendKeep(roomId, s, cfg, now)
  return { ok: true }
}

// ---------- lifecycle ----------

/** Room deleted. */
export function forgetCacheWarn(roomId: string): void {
  clearRoom(roomId)
}

/** App quit: nothing more is sent. */
export function disposeCacheWarn(): void {
  states.clear()
  stopTicker()
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/
function claudeRoom(v: unknown): string {
  const id = rooms.checkId(v)
  const room = rooms.getRoom(id)
  if (!room) throw new Error('방을 찾을 수 없어요.')
  if (room.engine !== 'claude') throw new Error('캐시 만료 전 안내는 Claude Code 방에서만 쓸 수 있어요.')
  if (room.teamId) throw new Error('AI 회의 참가자 방에서는 쓸 수 없어요.')
  return id
}

export function registerCacheWarnIpc(): void {
  setAfterRun(onRunEnded)
  hubEvents.on('cc:run-start', ({ roomId }) => onRunStart(roomId))
  app.on('before-quit', disposeCacheWarn)
  handle('cc:cacheWarnGet', (req) => {
    const id = typeof req?.roomId === 'string' && ID_RE.test(req.roomId) ? req.roomId : ''
    return id ? pub(id, states.get(id)) : null
  })
  handle('cc:cacheWarnAct', async (req) => {
    const id = claudeRoom(req?.roomId)
    if (!CC_CACHE_WARN_ACTIONS.includes(req?.action)) throw new Error('잘못된 동작')
    return act(id, req.action)
  })
  handle('cc:setCacheWarn', (req) => {
    const id = claudeRoom(req?.roomId)
    if (typeof req?.on !== 'boolean') throw new Error('잘못된 값')
    rooms.setCacheWarn(id, req.on)
    if (!req.on) clearRoom(id)
    emitRoom(id)
    return rooms.getRoom(id)!
  })
}

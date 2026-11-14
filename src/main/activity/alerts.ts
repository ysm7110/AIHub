// [activity] settings.json "alerts": read with defaults (users may hand-edit or omit keys) and validated patches.
import {
  BUILTIN_SOUNDS,
  type AlertsPatch,
  type AlertsSettings,
  type PhoneAlertsSettings,
  type BuiltinSound,
  type SoundChoice,
  type SoundEvent
} from '../../shared/ipc'
import { DEFAULT_ALERTS, settings } from '../storage/settings'
import { QUIET_TIME_RE } from './quiet'

/** Allowed custom sound file names (inside the sounds folder only). */
export const SOUND_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\.(wav|mp3|ogg)$/i

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d)
const isBuiltin = (v: unknown): v is BuiltinSound => BUILTIN_SOUNDS.includes(v as BuiltinSound)

function choice(v: unknown, d: SoundChoice): SoundChoice {
  const o = isObj(v) ? v : {}
  return {
    builtin: isBuiltin(o.builtin) ? o.builtin : d.builtin,
    file: typeof o.file === 'string' && SOUND_FILE_RE.test(o.file) && !o.file.includes('..') ? o.file : ''
  }
}

/** Stall threshold limits (minutes). The sender emits movement at most every 15 s, so 2 min is safe. */
export const STALL_MIN = 2
export const STALL_MAX = 720
export const TOPIC_RE = /^[A-Za-z0-9_-]{1,64}$/

/** https only, no credentials; returns origin+path without trailing slash, or null */
export function cleanServer(v: unknown): string | null {
  if (typeof v !== 'string') return null
  try {
    const u = new URL(v.trim())
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null
    return (u.origin + u.pathname).replace(/\/+$/, '')
  } catch {
    return null
  }
}
const num = (v: unknown, d: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d

function readPhone(raw: unknown): PhoneAlertsSettings {
  const o = isObj(raw) ? raw : {}
  const d = DEFAULT_ALERTS.phone
  const st = isObj(o.sentToday) ? o.sentToday : {}
  return {
    enabled: bool(o.enabled, d.enabled),
    server: cleanServer(o.server) ?? d.server,
    topic: typeof o.topic === 'string' && TOPIC_RE.test(o.topic) ? o.topic : '',
    onDone: bool(o.onDone, d.onDone),
    onApproval: bool(o.onApproval, d.onApproval),
    onError: bool(o.onError, d.onError),
    onStall: bool(o.onStall, d.onStall),
    includeRoomName: bool(o.includeRoomName, d.includeRoomName),
    onlyWhenAway: bool(o.onlyWhenAway, d.onlyWhenAway),
    idleSeconds: num(o.idleSeconds, d.idleSeconds, 10, 3600),
    dedupeSeconds: num(o.dedupeSeconds, d.dedupeSeconds, 5, 3600),
    dailyLimit: num(o.dailyLimit, d.dailyLimit, 1, 1000),
    sentToday: { date: typeof st.date === 'string' ? st.date : '', count: num(st.count, 0, 0, 100000) }
  }
}

/** Current alerts with every missing / invalid key replaced by its default. */
export function readAlerts(): AlertsSettings {
  const raw = settings().get('alerts') as unknown
  const o = isObj(raw) ? raw : {}
  const d = DEFAULT_ALERTS
  const snd = isObj(o.sound) ? o.sound : {}
  const stall = isObj(o.stall) ? o.stall : {}
  const quiet = isObj(o.quiet) ? o.quiet : {}
  const time = (v: unknown, dflt: string): string => (typeof v === 'string' && QUIET_TIME_RE.test(v) ? v : dflt)
  const vol = typeof snd.volume === 'number' && Number.isFinite(snd.volume) ? Math.min(1, Math.max(0, snd.volume)) : d.sound.volume
  const pos = isObj(o.miniPos) && Number.isFinite(o.miniPos.x) && Number.isFinite(o.miniPos.y)
    ? { x: Math.round(o.miniPos.x as number), y: Math.round(o.miniPos.y as number) }
    : null
  return {
    phone: readPhone(o.phone),
    quiet: { enabled: bool(quiet.enabled, d.quiet.enabled), start: time(quiet.start, d.quiet.start), end: time(quiet.end, d.quiet.end) },
    miniWindow: bool(o.miniWindow, d.miniWindow),
    notifyDone: bool(o.notifyDone, d.notifyDone),
    notifyApproval: bool(o.notifyApproval, d.notifyApproval),
    taskbar: bool(o.taskbar, d.taskbar),
    stall: {
      enabled: bool(stall.enabled, d.stall.enabled),
      minutes: num(stall.minutes, d.stall.minutes, STALL_MIN, STALL_MAX)
    },
    sound: {
      enabled: bool(snd.enabled, d.sound.enabled),
      volume: vol,
      done: choice(snd.done, d.sound.done),
      approval: choice(snd.approval, d.sound.approval)
    },
    miniPos: pos
  }
}

export function write(a: AlertsSettings): AlertsSettings {
  settings().set('alerts', a)
  return a
}

/** Apply a settings-screen patch (unknown / invalid fields are ignored). */
export function patchAlerts(p: AlertsPatch): AlertsSettings {
  const a = readAlerts()
  if (!isObj(p)) return a
  for (const k of ['miniWindow', 'notifyDone', 'notifyApproval', 'taskbar'] as const) {
    if (typeof p[k] === 'boolean') a[k] = p[k]
  }
  if (isObj(p.phone)) {
    const q = p.phone
    const ph = a.phone
    for (const k of ['enabled', 'onDone', 'onApproval', 'onError', 'onStall', 'includeRoomName', 'onlyWhenAway'] as const) {
      if (typeof q[k] === 'boolean') ph[k] = q[k]
    }
    if (q.server !== undefined) {
      const sv = cleanServer(q.server)
      if (sv) ph.server = sv
    }
    if (typeof q.topic === 'string' && (q.topic === '' || TOPIC_RE.test(q.topic))) ph.topic = q.topic
    if (q.idleSeconds !== undefined) ph.idleSeconds = num(q.idleSeconds, ph.idleSeconds, 10, 3600)
    if (q.dedupeSeconds !== undefined) ph.dedupeSeconds = num(q.dedupeSeconds, ph.dedupeSeconds, 5, 3600)
    if (q.dailyLimit !== undefined) ph.dailyLimit = num(q.dailyLimit, ph.dailyLimit, 1, 1000)
  }
  if (isObj(p.stall)) {
    if (typeof p.stall.enabled === 'boolean') a.stall.enabled = p.stall.enabled
    if (p.stall.minutes !== undefined) a.stall.minutes = num(p.stall.minutes, a.stall.minutes, STALL_MIN, STALL_MAX)
  }
  if (isObj(p.quiet)) {
    if (typeof p.quiet.enabled === 'boolean') a.quiet.enabled = p.quiet.enabled
    for (const k of ['start', 'end'] as const) {
      const v = p.quiet[k]
      if (typeof v === 'string' && QUIET_TIME_RE.test(v)) a.quiet[k] = v
    }
  }
  if (isObj(p.sound)) {
    const s = p.sound
    if (typeof s.enabled === 'boolean') a.sound.enabled = s.enabled
    if (typeof s.volume === 'number' && Number.isFinite(s.volume)) a.sound.volume = Math.min(1, Math.max(0, s.volume))
    for (const ev of ['done', 'approval'] as const) {
      const b = isObj(s[ev]) ? s[ev]?.builtin : undefined
      // choosing a builtin also drops the custom file so the choice is audible
      if (isBuiltin(b)) a.sound[ev] = { builtin: b, file: '' }
    }
  }
  return write(a)
}

export function setSoundFile(ev: SoundEvent, file: string): AlertsSettings {
  const a = readAlerts()
  a.sound[ev] = { ...a.sound[ev], file }
  return write(a)
}

export function resetSoundChoice(ev: SoundEvent): AlertsSettings {
  const a = readAlerts()
  a.sound[ev] = { ...DEFAULT_ALERTS.sound[ev] }
  return write(a)
}

export function setMiniPos(pos: { x: number; y: number }): void {
  write({ ...readAlerts(), miniPos: { x: Math.round(pos.x), y: Math.round(pos.y) } })
}

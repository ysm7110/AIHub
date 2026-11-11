// [activity] settings.json "alerts": read with defaults (users may hand-edit or omit keys) and validated patches.
import {
  BUILTIN_SOUNDS,
  type AlertsPatch,
  type AlertsSettings,
  type BuiltinSound,
  type SoundChoice,
  type SoundEvent
} from '../../shared/ipc'
import { DEFAULT_ALERTS, settings } from '../storage/settings'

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

/** Current alerts with every missing / invalid key replaced by its default. */
export function readAlerts(): AlertsSettings {
  const raw = settings().get('alerts') as unknown
  const o = isObj(raw) ? raw : {}
  const d = DEFAULT_ALERTS
  const snd = isObj(o.sound) ? o.sound : {}
  const vol = typeof snd.volume === 'number' && Number.isFinite(snd.volume) ? Math.min(1, Math.max(0, snd.volume)) : d.sound.volume
  const pos = isObj(o.miniPos) && Number.isFinite(o.miniPos.x) && Number.isFinite(o.miniPos.y)
    ? { x: Math.round(o.miniPos.x as number), y: Math.round(o.miniPos.y as number) }
    : null
  return {
    miniWindow: bool(o.miniWindow, d.miniWindow),
    notifyDone: bool(o.notifyDone, d.notifyDone),
    notifyApproval: bool(o.notifyApproval, d.notifyApproval),
    taskbar: bool(o.taskbar, d.taskbar),
    sound: {
      enabled: bool(snd.enabled, d.sound.enabled),
      volume: vol,
      done: choice(snd.done, d.sound.done),
      approval: choice(snd.approval, d.sound.approval)
    },
    miniPos: pos
  }
}

function write(a: AlertsSettings): AlertsSettings {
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

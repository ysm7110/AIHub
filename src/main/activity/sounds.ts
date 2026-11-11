// [activity] Custom sound files in %APPDATA%\ai-hub\sounds\ : pick (copy in), reset, read as a data: URL.
import { copyFileSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'
import { app, dialog } from 'electron'
import type { AlertsSettings, SoundEvent } from '../../shared/ipc'
import { getMainWindow } from '../windows/mainWindow'
import { readAlerts, resetSoundChoice, setSoundFile, SOUND_FILE_RE } from './alerts'

const MAX_BYTES = 5 * 1024 * 1024
const MIME: Record<string, string> = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' }

export const soundsDir = (): string => join(app.getPath('userData'), 'sounds')

/** Absolute path of a sound file name, or null if the name is not allowed / escapes the folder. */
function safePath(name: string): string | null {
  if (!SOUND_FILE_RE.test(name) || name.includes('..')) return null
  const dir = resolve(soundsDir())
  const full = resolve(dir, name)
  return full.startsWith(dir + sep) ? full : null
}

function removeFile(name: string): void {
  const p = name ? safePath(name) : null
  if (!p) return
  try {
    unlinkSync(p)
  } catch {
    /* already gone */
  }
}

export async function pickSound(ev: SoundEvent): Promise<{ alerts: AlertsSettings; error?: string } | null> {
  const win = getMainWindow()
  const opts: Electron.OpenDialogOptions = {
    title: ev === 'done' ? '완료 알림 소리 고르기' : '승인 필요 알림 소리 고르기',
    properties: ['openFile'],
    filters: [{ name: '소리 파일', extensions: ['wav', 'mp3', 'ogg'] }]
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  const src = r.filePaths[0]
  if (r.canceled || !src) return null
  const ext = extname(src).toLowerCase()
  if (!MIME[ext]) return { alerts: readAlerts(), error: 'wav, mp3, ogg 파일만 쓸 수 있어요.' }
  try {
    if (statSync(src).size > MAX_BYTES) return { alerts: readAlerts(), error: '5MB 이하의 파일만 쓸 수 있어요.' }
  } catch {
    return { alerts: readAlerts(), error: '파일을 읽지 못했어요.' }
  }
  const base = basename(src, extname(src)).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'sound'
  const name = `${ev}-${Date.now()}-${base}${ext}`
  const dest = safePath(name)
  if (!dest) return { alerts: readAlerts(), error: '파일 이름을 쓸 수 없어요.' }
  try {
    mkdirSync(soundsDir(), { recursive: true })
    copyFileSync(src, dest)
  } catch {
    return { alerts: readAlerts(), error: '파일을 복사하지 못했어요.' }
  }
  const old = readAlerts().sound[ev].file
  // only delete files this app created (event-prefixed); hand-placed files stay
  if (old && old !== name && old.startsWith(`${ev}-`)) removeFile(old)
  return { alerts: setSoundFile(ev, name) }
}

export function resetSound(ev: SoundEvent): AlertsSettings {
  const old = readAlerts().sound[ev].file
  if (old.startsWith(`${ev}-`)) removeFile(old)
  return resetSoundChoice(ev)
}

/** data: URL for the event's custom file (small files only), or null. */
export function soundDataUrl(ev: SoundEvent): string | null {
  const name = readAlerts().sound[ev].file
  const p = name ? safePath(name) : null
  if (!p) return null
  try {
    if (statSync(p).size > MAX_BYTES) return null
    return `data:${MIME[extname(p).toLowerCase()]};base64,${readFileSync(p).toString('base64')}`
  } catch {
    return null
  }
}

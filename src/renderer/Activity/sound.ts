// [activity] Alert sounds. Built-ins are synthesized with the Web Audio API (no files);
// a custom file (settings alerts.sound.<event>.file) is fetched from main as a data: URL.
import { useEffect } from 'react'
import type { BuiltinSound, SoundEvent } from '../../shared/ipc'

let ctx: AudioContext | null = null
const fileCache = new Map<string, string>()

function audio(): AudioContext {
  ctx ??= new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

/** One enveloped oscillator note. */
function note(c: AudioContext, freq: number, at: number, dur: number, gain: number, type: OscillatorType = 'sine'): void {
  const o = c.createOscillator()
  const g = c.createGain()
  o.type = type
  o.frequency.setValueAtTime(freq, at)
  g.gain.setValueAtTime(0.0001, at)
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), at + 0.012)
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  o.connect(g).connect(c.destination)
  o.start(at)
  o.stop(at + dur + 0.05)
}

export function playBuiltin(name: BuiltinSound, volume: number): void {
  if (name === 'none' || volume <= 0) return
  const c = audio()
  const t = c.currentTime + 0.02
  const v = volume
  switch (name) {
    case 'chime': // two soft rising notes (C5 -> G5)
      note(c, 523.25, t, 0.4, 0.35 * v)
      note(c, 783.99, t + 0.16, 0.6, 0.35 * v)
      break
    case 'ding': // bell-like: fundamental + quiet octave, long decay
      note(c, 1318.5, t, 1.1, 0.3 * v)
      note(c, 2637, t, 0.5, 0.08 * v)
      break
    case 'pop': {
      const o = c.createOscillator()
      const g = c.createGain()
      o.frequency.setValueAtTime(700, t)
      o.frequency.exponentialRampToValueAtTime(120, t + 0.07)
      g.gain.setValueAtTime(0.5 * v, t)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09)
      o.connect(g).connect(c.destination)
      o.start(t)
      o.stop(t + 0.12)
      break
    }
    case 'double': // two quick dings
      note(c, 987.77, t, 0.35, 0.32 * v)
      note(c, 1975.5, t, 0.2, 0.06 * v)
      note(c, 987.77, t + 0.2, 0.45, 0.32 * v)
      note(c, 1975.5, t + 0.2, 0.25, 0.06 * v)
      break
  }
}

async function playFile(event: SoundEvent, file: string, volume: number): Promise<boolean> {
  let url = fileCache.get(file)
  if (!url) {
    url = (await window.hub.invoke('activity:soundData', { event })) ?? undefined
    if (!url) return false
    fileCache.clear() // keep at most a couple of decoded files around
    fileCache.set(file, url)
  }
  try {
    const a = new Audio(url)
    a.volume = Math.min(1, Math.max(0, volume))
    await a.play()
    return true
  } catch {
    return false
  }
}

/** Play the sound configured for an event. test = preview (ignores the on/off switch). */
export async function playEvent(event: SoundEvent, test = false): Promise<void> {
  const a = await window.hub.invoke('activity:getAlerts')
  if (!a.sound.enabled && !test) return
  const choice = a.sound[event]
  if (choice.file && (await playFile(event, choice.file, a.sound.volume))) return
  playBuiltin(choice.builtin, a.sound.volume)
}

/** App window only: play sounds main asks for (works while the window is hidden). */
export function useActivitySounds(): void {
  useEffect(() => window.hub.on('activity:sound', (p) => void playEvent(p.event, p.test)), [])
}

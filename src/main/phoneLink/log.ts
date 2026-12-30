// [phoneLink] What was done from a phone, 30 days: <userData>\phone-log.jsonl (when, which device, which room, what). Never any text of a message.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const KEEP_MS = 30 * 24 * 60 * 60_000
const PRUNE_EVERY_MS = 12 * 60 * 60_000

export type PhoneDeed = 'register' | 'login' | 'logout' | 'kick' | 'send' | 'allow' | 'answer' | 'plan' | 'deny' | 'stop'

export interface PhoneLogLine {
  at: number
  deviceId: string
  device: string
  what: PhoneDeed
  ok: boolean
  roomId?: string
  room?: string
}

export class PhoneLog {
  private file: string
  private pruned = 0
  constructor(file: string) {
    this.file = file
  }

  add(line: PhoneLogLine): void {
    try {
      if (Math.abs(line.at - this.pruned) > PRUNE_EVERY_MS) this.prune(line.at)
      appendFileSync(this.file, JSON.stringify(line) + '\n', { mode: 0o600 })
    } catch (e) {
      console.warn('[phoneLink] could not write the log:', (e as NodeJS.ErrnoException)?.code)
    }
  }

  prune(now: number): void {
    this.pruned = now
    let raw: string
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch {
      return // nothing written yet
    }
    const lines = raw.split('\n').filter(Boolean)
    const keep = lines.filter((l) => {
      try {
        return now - (JSON.parse(l) as PhoneLogLine).at < KEEP_MS
      } catch {
        return false
      }
    })
    if (keep.length === lines.length) return
    try {
      writeFileSync(`${this.file}.tmp`, keep.map((l) => l + '\n').join(''), { mode: 0o600 })
      renameSync(`${this.file}.tmp`, this.file)
    } catch (e) {
      console.warn('[phoneLink] could not shorten the log:', (e as NodeJS.ErrnoException)?.code)
    }
  }
}

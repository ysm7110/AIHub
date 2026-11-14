// [activity] "오래 멈춘 작업" detection. Pure logic (no electron imports) so it can be tested without the app.
//
// Rule: a working target is judged only when its movement signal is trustworthy:
//   - the target itself has shown movement (cc:run-activity) since it started, OR
//   - another run of the same engine has shown movement in this app session (so the engine does emit it).
// A run of an engine that never emits (e.g. not implemented) is never judged, so it cannot be reported as stalled by mistake.
// The cost: a run that hangs before its very first step, in an engine not yet seen moving this session, is not reported.

export interface StallEntry {
  last: number
  engine: string
  proven: boolean
  notified: boolean
}

export class StallTracker {
  private entries = new Map<string, StallEntry>()
  private provenEngines = new Set<string>()

  /** A run / meeting begins (counts as movement). */
  start(key: string, engine: string, now: number): void {
    this.entries.set(key, { last: now, engine, proven: false, notified: false })
  }

  /** Any sign of life. real = a cc:run-activity event (proves the engine emits them). Returns true if a notified stall is released. */
  touch(key: string, now: number, real = false, engine?: string): boolean {
    const e = this.entries.get(key)
    if (!e) return false
    const released = e.notified
    e.last = now
    e.notified = false
    if (real) {
      e.proven = true
      this.provenEngines.add(engine ?? e.engine)
    }
    return released
  }

  keys(): string[] {
    return [...this.entries.keys()]
  }

  remove(key: string): void {
    this.entries.delete(key)
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  /**
   * Keys that just became stalled (each reported once until movement resumes).
   * eligible(key) = false (e.g. waiting for approval) skips the key and restarts its clock.
   */
  check(now: number, thresholdMs: number, eligible: (key: string) => boolean): string[] {
    const out: string[] = []
    for (const [key, e] of this.entries) {
      if (!eligible(key)) {
        e.last = now
        e.notified = false
        continue
      }
      if (e.notified || !(e.proven || this.provenEngines.has(e.engine))) continue
      if (now - e.last >= thresholdMs) {
        e.notified = true
        out.push(key)
      }
    }
    return out
  }
}

// [activity] In-memory target states. Idle targets are simply absent.
import type { ActivitySeen, ActivitySnapshot, ActivityState, ActivityTarget, CcEngine } from '../../shared/ipc'

const RANK: Record<ActivityState, number> = { idle: 0, done: 1, working: 2, approval: 3 }

const targets = new Map<string, ActivityTarget>()
let seen: ActivitySeen = { services: [], ccRooms: [] }

/** Target key of a CLI room: claude-code:<roomId> (Claude Code), codex:<roomId> (Codex) or
 *  antigravity:<roomId> (Antigravity) */
export const ccKey = (roomId: string, engine: CcEngine = 'claude'): string =>
  engine === 'codex' ? `codex:${roomId}` : engine === 'antigravity' ? `antigravity:${roomId}` : `claude-code:${roomId}`

export const getTarget = (key: string): ActivityTarget | undefined => targets.get(key)
export const allTargets = (): ActivityTarget[] => [...targets.values()]

/** Set a target; state 'idle' removes it. Returns true if anything changed. */
export function putTarget(t: ActivityTarget): boolean {
  const cur = targets.get(t.key)
  if (t.state === 'idle') return targets.delete(t.key)
  if (cur && cur.state === t.state && cur.label === t.label && cur.approval?.requestId === t.approval?.requestId && !!cur.stalled === !!t.stalled && !!cur.failed === !!t.failed) return false
  targets.set(t.key, t)
  return true
}

export const removeTarget = (key: string): boolean => targets.delete(key)

export function setSeen(s: ActivitySeen): void {
  seen = s
}
export const getSeen = (): ActivitySeen => seen

export function snapshot(): ActivitySnapshot {
  const services: Record<string, ActivityState> = {}
  for (const t of targets.values()) {
    const cur = services[t.serviceId] ?? 'idle'
    if (RANK[t.state] > RANK[cur]) services[t.serviceId] = t.state
  }
  const list = [...targets.values()].sort((a, b) => RANK[b.state] - RANK[a.state] || a.since - b.since)
  const failedServices = [...new Set(list.filter((t) => t.state === 'done' && t.failed && services[t.serviceId] === 'done').map((t) => t.serviceId))]
  return { targets: list, services, failedServices }
}

/** "나를 기다리는 곳" order: approvals (oldest first), then done (newest first). */
export function waitingOrder(): ActivityTarget[] {
  const all = [...targets.values()]
  return [
    ...all.filter((t) => t.state === 'approval').sort((a, b) => a.since - b.since),
    ...all.filter((t) => t.state === 'done').sort((a, b) => b.since - a.since)
  ]
}

// [cc] 같은 프로젝트에서 다른 방이 작업 중: pure parts (docs/plans/2026-12-28-same-repo-warning.md). Tested without the app:
// scripts/folder-busy.test.mjs.
import { dirname, join, relative } from 'node:path'
import type { CcPermission } from '../../shared/ipc'
import { foldersOverlap } from '../codex/collabCore'

/** The nearest folder above (or the folder itself) that is a Unity project, however deep the room works in it. Only for
 *  this warning: unityCore.ts findUnityRoot, which decides what may be steered, looks two levels up. */
export function unityAbove(folder: string, isFile: (p: string) => boolean): string | null {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (isFile(join(dir, 'ProjectSettings', 'ProjectVersion.txt'))) return dir
    if (dirname(dir) === dir) return null
  }
}

/** What is known about a folder; looked up only when it is needed. Paths have their links resolved. */
export interface Places {
  /** Unity project folder it belongs to, null = none */
  unity(folder: string): string | null
  /** top folder of its git work tree, null = none / no git on this PC */
  top(folder: string): Promise<string | null>
}

/** a run going on now */
export interface BusyRun {
  roomId: string
  /** the room's name, for a meeting the meeting's */
  name: string
  /** AI 회의 the room belongs to: its participants count once */
  teamId: string | null
  folder: string
  /** what this RUN may do (not the room's setting) */
  permission: CcPermission
}

/** (Windows: upper / lower case does not matter) */
const same = (a: string, b: string): boolean => relative(a, b) === ''

/** Would changes made in the two folders meet? The first rule that can tell decides: one folder holds the other -> two
 *  Unity projects: only the same one -> the same git work tree. */
export async function sameProject(a: string, b: string, places: Places): Promise<boolean> {
  if (foldersOverlap(a, b)) return true
  const ua = places.unity(a)
  const ub = ua === null ? null : places.unity(b)
  if (ua !== null && ub !== null) return same(ua, ub)
  const [ta, tb] = await Promise.all([places.top(a), places.top(b)])
  return ta !== null && tb !== null && same(ta, tb)
}

/** Names of the others that may be changing files where this room works. */
export async function busyNames(
  room: { id: string; folder: string; permission: CcPermission },
  running: readonly BusyRun[],
  places: Places
): Promise<string[]> {
  if (room.permission === 'read') return []
  const others = running.filter((r) => r.roomId !== room.id && r.permission !== 'read')
  const hit = await Promise.all(others.map((r) => sameProject(room.folder, r.folder, places)))
  const seen = new Set<string>()
  return others.flatMap((r, i) => {
    const key = r.teamId ?? r.roomId
    if (!hit[i] || seen.has(key)) return []
    seen.add(key)
    return [r.name]
  })
}

// [cc] cc:folderBusy: names of other rooms / meetings that may be changing files in this room's project right now, for the
// grey line in the input box. Only tells: nothing is blocked. Rules: ./folderBusyCore.ts. The screen asks when a room is
// opened, when its permission changes and on the 'folder-busy' event (sent here at every start and end of a run).
import { statSync } from 'node:fs'
import { noticeText } from './runAuth'
import { handle } from '../ipc/handle'
import { busyNames, unityAbove, type BusyRun, type Places } from './folderBusyCore'
import { repoTop } from './git'
import { realFolder } from './roomHelpers'
import * as rooms from './rooms'
import { onRunsChanged, runs, send } from './runCore'
import { getTeam } from './teamStore'
import { detectCwd } from './unity'

/** what is known about a folder is asked again after this long */
const KEEP_MS = 60_000

function kept<T>(look: (folder: string) => T): (folder: string) => T {
  const memo = new Map<string, { at: number; value: T }>()
  return (folder) => {
    const now = Date.now()
    const hit = memo.get(folder)
    if (hit && now - hit.at < KEEP_MS) return hit.value
    for (const [k, v] of memo) if (now - v.at >= KEEP_MS) memo.delete(k)
    const value = look(folder)
    memo.set(folder, { at: now, value })
    return value
  }
}

const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false

const places: Places = {
  unity: kept((folder) => {
    try {
      const d = detectCwd(folder)
      const root = d.isUnity ? d.projectPath : unityAbove(folder, isFile)
      return root ? realFolder(root) : null
    } catch {
      return null
    }
  }),
  top: kept((folder) =>
    repoTop(folder).then(
      (p) => (p ? realFolder(p) : null),
      () => null // no git on this PC
    )
  )
}

function running(): BusyRun[] {
  return [...runs.values()].flatMap((r) => {
    if (r.permission === 'read') return []
    const o = rooms.getRoom(r.roomId)
    if (!o) return [] // in the trash: it is being stopped
    const name = (o.teamId && getTeam(o.teamId)?.name) || o.name
    return [{ roomId: r.roomId, name, teamId: o.teamId ?? null, folder: realFolder(r.cwd ?? o.cwd), permission: r.permission }]
  })
}

async function folderBusy(roomId: string): Promise<{ names: string[]; text: string }> {
  const none = { names: [], text: '' }
  const room = rooms.getRoom(roomId)
  // just deleted, or a participant room (the meeting drives it): nobody writes there
  if (!room || room.teamId) return none
  const found = await busyNames({ id: room.id, folder: realFolder(room.cwd), permission: room.permission }, running(), places)
  if (!found.length) return none
  const text = noticeText(found.length === 1 ? 'folderBusy' : 'folderBusyMore').trim().slice(0, 300)
  return text ? { names: found, text } : none
}

export function registerFolderBusyIpc(): void {
  // a run that only reads never counts, so its start and end change nothing
  onRunsChanged((run) => {
    if (run.permission !== 'read') send({ roomId: '', type: 'folder-busy' })
  })
  handle('cc:folderBusy', (req) => folderBusy(rooms.checkId(req?.roomId)))
}

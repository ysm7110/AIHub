// [cc/ext] What one external program brings so that rooms can use it (./index.ts addExtProgram). Everything else is the same for
// all of them and kept apart by the program's id: switches and permissions (./store.ts), the lock, turns and withdrawing of
// requests (./hub.ts), cards, records. One run has one relay and one ticket, whatever it uses.
import type { ExtLinkState, ExtRoomView, ExtServerId } from '../../shared/ipc'
import type { ExtAccess } from './gateCore'
import type { ExtLink, ExtProgram } from './hub'
import type { ExtPast } from './inheritCore'

/** per program: the most the run may still do, and by what it was kept there (for a room that goes on from this one) */
export type ExtOfRun = Partial<Record<ExtServerId, { low: ExtAccess; past: ExtPast }>>

export interface ExtProject {
  /** what it is, letter by letter: stored with the room's switch and the project's settings, and shown */
  folder: string
  /** projectKey(folder): how it is compared */
  key: string
}

export interface ExtHost {
  readonly id: ExtServerId
  /** the tools and what the gate asks about them. No other program may have a tool of the same name (the AI sees one list) */
  readonly program: ExtProgram
  /** what a room with this work folder works on (null = nothing of this program). Never throws */
  project: (cwd: string) => ExtProject | null
  /** the project's own id, to tell it from another one that comes to the same folder later ('' = it cannot be read). Never throws */
  guid: (folder: string) => string
  /** what is missing before the program can be used at all (null = nothing). Whether it is open is told by the link.
   *  Answers soon and never rejects: every message of the room waits for it */
  notReady: (folder: string) => Promise<NonNullable<ExtRoomView['cannot']> | null>
  /** the one connection of the project, made when it is not there. changed: its state is another one now · wanted: may a run use it
   *  right now? (only then it is opened again by itself). Both are asked with this very key */
  link: (folder: string, key: string, changed: (key: string) => void, wanted: (key: string) => boolean) => ExtLink
  linkState: (key: string) => { state: ExtLinkState; problem: string }
  /** a run of the project ended, or a room does not use it any more: end the connection when nobody else needs it */
  settle: (key: string) => void
  /** app quit */
  dispose: () => void
  /** what the AI is told at the start of a run that got tools. why = what keeps it at 'read', in words */
  lead: (folder: string, access: ExtAccess, why: string) => string
  /** … of a run that got none because the person closed the program. why = in words */
  closed: (why: string) => string
}

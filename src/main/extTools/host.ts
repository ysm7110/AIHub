// [cc/ext] What one external program brings so that rooms can use it (./index.ts addExtProgram). Everything else is the same for
// all of them and kept apart by the program's id: switches and permissions (./store.ts), the lock, turns and withdrawing of
// requests (./hub.ts), cards, records. One run has one relay and one ticket, whatever it uses.
import type { ExtFilesView, ExtLinkState, ExtRoomView, ExtServerId, ExtTestResult } from '../../shared/ipc'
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

/** The same program without the gate (typed by the AI, or registered in the person's own settings): closed in a room that uses it */
export interface ExtDirect {
  /** is a registered MCP server (command + args of a settings file) one that drives the program? */
  server: (command: unknown, args: unknown) => boolean
  /** what a Bash / PowerShell command does with it. drives = refused · unsure = always a card · safe, null = nothing */
  use: (command: string) => 'drives' | 'unsure' | 'safe' | null
  /** told to the AI: this command or server is closed here */
  deny: string
}

/** the open file a room works on. key = this very state of it (own to the program): another one as soon as it is opened again,
 *  saved as another file or connected anew. file = its real path ('' = never saved) */
export type ExtPick = { key: string; file: string; name: string } | { problem: string }

/** A program that has several files open (Blender): the switch belongs to the room's folder, the work to one open file in it. Only
 *  the person picks. on = the room uses the program: only then something is picked by itself, and kept. Nothing here waits or throws,
 *  except choose() */
export interface ExtPicks {
  now: (roomId: string, folder: string, on: boolean) => ExtPick
  view: (roomId: string, folder: string, on: boolean) => ExtFilesView
  /** id = ExtFileRow.id. Throws (plain Korean) when that is not one the room may use now */
  choose: (roomId: string, folder: string, id: string) => void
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
  /** the most it can do so far, in every room (absent = no limit). Never stored: it does not follow into a new room */
  max?: ExtAccess
  /** why this switched-on room may only look right now, in words ('' = nothing keeps it there). Part of the one judgement (./index.ts
   *  nowFor), so it is asked for the tool list, before a card and right before a change is sent: it waits for nothing. Never stored */
  limit?: (roomId: string, folder: string) => string
  /** absent = nothing is known that goes around the gate */
  direct?: ExtDirect
  picks?: ExtPicks
  /** … of a run that got none because there is no file to work on. why = ExtPick.problem */
  unpicked?: (why: string) => string
  /** [연결 테스트] of a program with `picks`: asks the program about the picked file once. Changes nothing, never rejects */
  test?: (key: string, signal: AbortSignal) => Promise<Omit<ExtTestResult, 'tools'>>
  /** the app's sentences (config/external-tools.default.json, ./gateCore.ts) are written for Unity: the same for this one */
  words?: (text: string) => string
  /** plain names of its tools, where config/external-tools.default.json has none */
  labels?: Readonly<Record<string, string>>
  /** its own words for why a call was refused, in the record (by ExtRefuse) */
  reasons?: Readonly<Record<string, string>>
  /** there is nothing of the program in the room's work folder */
  noProject?: string
}

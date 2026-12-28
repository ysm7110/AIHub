// [cc/ext] Which 외부 도구 state the screen shows (pure; scripts/ext-tools-stage2.test.mjs).
import type { BlenderSetupView, CcEngine, ExtLevel, ExtRoomUse, ExtRoomView, ExtServerId } from '../../shared/ipc'

/** Is this answer or event of this program, for the room as it is on the screen, and newer than what is shown? Another folder =
 *  another project, and answers may arrive in another order than main made them (rev). */
export const newerView = (serverId: ExtServerId, room: { id: string; cwd: string }, shown: Pick<ExtRoomView, 'cwd' | 'rev'> | null, roomId: string, view: Pick<ExtRoomView, 'serverId' | 'cwd' | 'rev'>): boolean =>
  roomId === room.id && view.serverId === serverId && view.cwd === room.cwd && (shown?.cwd !== view.cwd || view.rev > shown.rev)

/** Codex can type a command that reaches Unity by itself: said wherever the screen else promises that it is kept out (under the
 *  permissions of the AIs, once): not where Codex may change things anyway */
export const codexDirectNote = (engine: CcEngine, ext: Pick<ExtRoomView, 'project' | 'blocked' | 'paused'> | null): boolean =>
  !!ext?.project && (ext.project.ai.codex === 'none' || ext.project.ai.codex === 'read' || (engine === 'codex' && (ext.blocked || ext.paused)))

/** The choices of "이 방에서". 매번 승인 only while the AI of the room has 일부 자동 허용: else it is the same as 프로젝트 설정대로 */
export const roomUses = (engine: CcEngine, ext: Pick<ExtRoomView, 'project'> | null): ExtRoomUse[] =>
  engine !== 'antigravity' && ext?.project?.ai[engine] === 'auto' ? ['off', 'read', 'ask', 'project'] : ['off', 'read', 'project']

/** The one that is marked ('' = none: not known yet, or a value this app does not know) */
export const roomUse = (engine: CcEngine, ext: Pick<ExtRoomView, 'project' | 'on' | 'level'> | null): ExtRoomUse | '' => {
  if (!ext) return ''
  if (!ext.on) return 'off'
  if (ext.level === 'unknown') return ''
  return ext.level === 'ask' && !roomUses(engine, ext).includes('ask') ? 'project' : ext.level
}

const LEVELS: ExtLevel[] = ['none', 'read', 'ask', 'auto']
/** The permissions an AI may be given: nothing above what the program can do so far */
export const levelsUpTo = (max: ExtLevel): ExtLevel[] => LEVELS.slice(0, LEVELS.indexOf(max) + 1)

/** What a program's chip says after its name: what the room may really do ('' = the room does not use it). waiting = it is allowed,
 *  but there is no file to work on */
export type ExtWord = '' | 'auto' | 'ask' | 'read' | 'blocked' | 'paused' | 'ai' | 'cannot' | 'waiting'
export const extWord = (ext: Pick<ExtRoomView, 'on' | 'blocked' | 'access' | 'why' | 'files'> | null): ExtWord => {
  if (!ext || (!ext.on && !ext.blocked)) return ''
  if (ext.access !== 'none') return ext.files && !ext.files.picked ? 'waiting' : ext.access
  return ext.why === 'blocked' || ext.why === 'paused' || ext.why === 'ai' ? ext.why : 'cannot'
}

/** One light for the one chip of two programs: trouble of either shows, "connected" only when both are */
export type ExtLight = '' | 'on' | 'warn' | 'bad'
export const bothLights = (a: ExtLight, b: ExtLight): ExtLight => (a === 'bad' || b === 'bad' ? 'bad' : a === 'warn' || b === 'warn' ? 'warn' : a && b ? 'on' : '')

/** The one thing to do next in "연결 준비" of Blender. A connected Blender with the right add-on counts more than what is installed. */
export type BlenderStep = 'get' | 'install' | 'update' | 'connect' | 'done'
export const blenderStep = (s: Pick<BlenderSetupView, 'state' | 'connected'>): BlenderStep => {
  if (s.connected.some((b) => !b.text)) return 'done'
  if (s.state === 'none' || s.state === 'old') return 'get'
  if (s.state === 'addon') return 'install'
  return s.state === 'addonOld' || s.connected.length ? 'update' : 'connect'
}

/** Only the answer to the newest question counts: next() = a question is asked, and tells later whether it still is the newest.
 *  drop() = nobody waits for an answer any more */
export const latest = (): { next: () => () => boolean; drop: () => void } => {
  let n = 0
  return {
    next: () => {
      const mine = ++n
      return () => mine === n
    },
    drop: () => void n++
  }
}

/** What a connection test was about: this very open file, and whether the room may be used */
export const testMark = (ext: Pick<ExtRoomView, 'target' | 'files' | 'on' | 'blocked' | 'paused' | 'cannot'> | null): string =>
  ext ? JSON.stringify([ext.target, ext.files?.picked ?? null, ext.on, ext.blocked, ext.paused, ext.cannot?.reason ?? '']) : ''
/** "연결됐어요" of a test is not true any more. A test that failed stays to be read. (Unity: a test itself opens the link, and one that
 *  nobody uses is closed: neither is a change) */
export const testOver = (ok: boolean, mark: string, ext: (Parameters<typeof testMark>[0] & Pick<ExtRoomView, 'link'>) | null): boolean =>
  ok && (testMark(ext) !== mark || ext?.link === 'failed' || ext?.link === 'reconnecting')
/** the same for "연결됐어요" after connecting: which Blender programs, with which file */
export const connectedMark = (s: Pick<BlenderSetupView, 'connected'> | null): string => JSON.stringify(s?.connected.map((b) => [b.id, b.name, b.text]) ?? [])

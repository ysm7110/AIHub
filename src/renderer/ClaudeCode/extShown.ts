// [cc/unity] Which 외부 도구 state the screen shows (pure; scripts/ext-tools-stage2.test.mjs).
import type { CcEngine, ExtRoomUse, ExtRoomView } from '../../shared/ipc'

/** Is this answer or event for the room as it is on the screen, and newer than what is shown? Another folder = another project,
 *  and answers may arrive in another order than main made them (rev). */
export const newerView = (room: { id: string; cwd: string }, shown: Pick<ExtRoomView, 'cwd' | 'rev'> | null, roomId: string, view: Pick<ExtRoomView, 'serverId' | 'cwd' | 'rev'>): boolean =>
  roomId === room.id && view.serverId === 'unity' && view.cwd === room.cwd && (shown?.cwd !== view.cwd || view.rev > shown.rev)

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

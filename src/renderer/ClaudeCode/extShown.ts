// [cc/unity] Which 외부 도구 state the screen shows (pure; scripts/ext-tools-stage2.test.mjs).
import type { CcEngine, ExtRoomView } from '../../shared/ipc'

/** Is this answer or event for the room as it is on the screen, and newer than what is shown? Another folder = another project,
 *  and answers may arrive in another order than main made them (rev). */
export const newerView = (room: { id: string; cwd: string }, shown: Pick<ExtRoomView, 'cwd' | 'rev'> | null, roomId: string, view: Pick<ExtRoomView, 'serverId' | 'cwd' | 'rev'>): boolean =>
  roomId === room.id && view.serverId === 'unity' && view.cwd === room.cwd && (shown?.cwd !== view.cwd || view.rev > shown.rev)

/** Codex can type a command that reaches Unity by itself: said wherever the screen else promises that it is kept out (under the
 *  permissions of the AIs, once) */
export const codexDirectNote = (engine: CcEngine, ext: Pick<ExtRoomView, 'project' | 'blocked' | 'paused'> | null): boolean =>
  !!ext?.project && (ext.project.ai.codex !== 'ask' || (engine === 'codex' && (ext.blocked || ext.paused)))

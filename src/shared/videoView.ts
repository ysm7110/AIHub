// Who watches an attached video. The ONE place that knows it, used by the chat screen (before sending) and by main
// (right before the run). Codex and Antigravity open video files themselves; Claude cannot, so a Claude room hands it
// to a room helper that is on: Antigravity first (it also hears the sound), else Codex.
// When Claude can watch videos: make 'claude' return { by: 'self' } here and change how the Claude runner passes the file.
import type { CcEngine } from './ipc'

export type VideoWatcher = 'codex' | 'antigravity'

export type VideoView =
  /** the room's own AI opens the file */
  | { by: 'self'; watcher: VideoWatcher }
  /** a room helper opens it and reports in words */
  | { by: 'helper'; watcher: VideoWatcher }
  /** nobody in this room can watch it: not sent */
  | { by: 'none' }

/** helpers = the room helpers that are on (screen) or really usable now (main) */
export function videoViewOf(engine: CcEngine, helpers: readonly string[] | undefined): VideoView {
  if (engine === 'codex' || engine === 'antigravity') return { by: 'self', watcher: engine }
  if (helpers?.includes('antigravity')) return { by: 'helper', watcher: 'antigravity' }
  if (helpers?.includes('codex')) return { by: 'helper', watcher: 'codex' }
  return { by: 'none' }
}

/** Codex got the sound wrong in 2 of 3 tries (2026-12-28): the screen says so next to the file */
export const videoSoundUnsure = (v: VideoView): boolean => v.by !== 'none' && v.watcher === 'codex'

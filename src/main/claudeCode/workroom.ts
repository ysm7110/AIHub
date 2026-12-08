// [cc/workroom] 작업실: what every AI of every room is doing now, for the side panel (renderer: Workroom.tsx).
// Built from memory only: the running runs (./runCore.ts runs: progress log, 진행판, waiting cards), each room's last
// ended run of this app session and the room list.
// No model is called and no conversation text is read. Nothing can be answered through these channels: cards are
// answered only in the room. Pure parts: ./workroomCore.ts.
// Settings: config/workroom.default.json + %APPDATA%\ai-hub\workroom.user.json (read on every use).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/workroom.default.json'
import type { CcWorkroom, CcWrOutside } from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import * as rooms from './rooms'
import * as activity from '../activity/state'
import { runs, setAfterRun, type Run } from './runCore'
import { watchList } from './watch'
import { toolPlain } from './watchCore'
import { buildWorkroom, mergeConfig, outsideRows, type WrConfig, type WrRoomIn, type WrRunIn } from './workroomCore'

const USER_FILE_MAX = 256 * 1024

function readUser(): unknown {
  const p = join(app.getPath('userData'), 'workroom.user.json')
  try {
    if (!existsSync(p) || statSync(p).size > USER_FILE_MAX) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))
  } catch {
    return null // broken JSON: defaults only
  }
}

const config = (): WrConfig => mergeConfig(defaults, readUser())

/** rooms whose last run ended with an error and were not visited from the panel since (memory only) */
const fails = new Map<string, { at: number; reason: string }>()
/** each room's last ended run of this app session: its finished AIs stay on the picture until the next run */
const lasts = new Map<string, { run: WrRunIn; endedAt: number; stopped?: boolean }>()
const LASTS_MAX = 200

/** the same easy words as 자동 실행 보기 (watchCore toolPlain), without the call's input */
const plain = (tool: string): string => {
  const label = toolPlain(tool, {}).label
  return label === tool ? '' : label // unknown tool: its raw name is not shown
}

/** what the picture needs of a run (tool names and short input summaries only, as in the progress log) */
function runIn(run: Run, live: boolean): WrRunIn {
  // "오래 소식 없음": the activity area's own rule (src/main/activity/stall.ts), read as it is
  const quiet = live && activity.getTarget(activity.ccKey(run.roomId, run.engine))?.stalled === true
  return {
    startedAt: run.startedAt,
    // question / plan cards: only that one waits (their content never leaves the room's chat)
    pending: live
      ? [...run.pending.values()].map((p) => {
          const at = run.permEntries.get(p.request.requestId)?.at
          return {
            requestId: p.request.requestId,
            kind: p.kind ?? 'tool',
            summary: p.kind === 'question' || p.kind === 'plan' ? '' : p.request.summary,
            ...(at !== undefined ? { at } : {})
          }
        })
      : [],
    log: (live ? run.log : run.log.filter((e) => e.kind === 'tool' && /ask_(codex|claude|antigravity)/.test(`${e.tool} ${e.target ?? ''}`))).map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      tool: e.tool,
      target: e.target,
      status: e.status
    })),
    todos: run.board.todos.map((x) => ({ ...x })),
    agents: [...run.board.agents.values()].map((a) => ({ ...a })),
    moreAgents: run.board.moreAgents,
    ...(quiet ? { quietSince: run.activityAt ?? run.startedAt } : {})
  }
}

function snapshot(allIdle: boolean, keep: string | undefined): CcWorkroom {
  const agy = agyAllowed()
  const input: WrRoomIn[] = []
  for (const r of rooms.listRooms()) {
    // AI 회의 participant rooms are driven by the meeting (hidden from the tabs); Antigravity only while it is on
    if (r.teamId || (r.engine === 'antigravity' && !agy)) continue
    const run = runs.get(r.id)
    const fail = fails.get(r.id)
    const last = lasts.get(r.id)
    input.push({
      id: r.id,
      name: r.name,
      engine: r.engine,
      updatedAt: r.updatedAt,
      ...(r.sessionId ? { hasSession: true } : {}),
      ...(r.interrupted ? { interrupted: true } : {}),
      ...(fail ? { fail } : {}),
      ...(run ? { run: runIn(run, true) } : last ? { last } : {})
    })
  }
  return buildWorkroom(input, { cfg: config(), now: Date.now(), allIdle, keep, plain })
}

async function outside(): Promise<CcWrOutside[]> {
  const cfg = config()
  if (!cfg.outside.enabled) return []
  try {
    return outsideRows((await watchList()).folders, cfg)
  } catch {
    return []
  }
}

export function registerWorkroomIpc(): void {
  handle('cc:workroom', (req) => {
    const q = (req ?? {}) as { allIdle?: unknown; keep?: unknown }
    return snapshot(q.allIdle === true, typeof q.keep === 'string' && q.keep.length <= 100 ? q.keep : undefined)
  })
  handle('cc:workroomSeen', (req) => {
    const id = (req as { roomId?: unknown } | undefined)?.roomId
    if (typeof id === 'string' && id.length <= 100) fails.delete(id)
  })
  handle('cc:workroomOutside', () => outside())

  setAfterRun((run) => {
    // a keep-alive message the app sent by itself is not the person's work
    if (run.keepAlive) return
    if (run.ok || run.stopping) fails.delete(run.roomId)
    else fails.set(run.roomId, { at: Date.now(), reason: (run.error ?? '').split(/\r?\n/)[0].slice(0, 200) })
    if (fails.size > 500) fails.clear()
    lasts.delete(run.roomId) // newest at the end
    lasts.set(run.roomId, { run: runIn(run, false), endedAt: Date.now(), ...(run.stopping ? { stopped: true } : {}) })
    for (const id of lasts.keys()) {
      if (lasts.size <= LASTS_MAX) break
      lasts.delete(id)
    }
  })
  hubEvents.on('cc:run-start', ({ roomId }) => {
    fails.delete(roomId)
  })
}

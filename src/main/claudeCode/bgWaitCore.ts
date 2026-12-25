// [cc] Claude's background work (a Bash with run_in_background, a background sub-agent …) after a turn has ended: pure
// rules, tested without the app (scripts/bg-wait.test.mjs). The driver is ./runner.ts.
//
// Why: when such a task ends, the CLI starts a turn of its own. Hooks and approval cards need our side of the
// connection, so the input must stay open until that turn is over; closed too early, every tool of it is refused.
// The CLI's own "idle" does not help: it says idle while a background shell is still alive.

/** Longest waits. The CLI has no limit of its own (a shell was still there 15 minutes after its input was closed). In a
 *  person's room messages and [중지] work meanwhile, so a long build may take its time and an agent longer still; a run
 *  nobody watches (schedule, compare, 회의 …) must not stay for long. */
export const BG_LIMITS = { shell: 60 * 60_000, agent: 3 * 60 * 60_000, alone: 10 * 60_000 }
/** a task has just ended: the CLI starts its follow-up turn at once, or not at all */
export const BG_FOLLOW_MS = 3000

export interface BgTask {
  type: string
  /** when it was first listed */
  at: number
}

/** The CLI's own full list (background_tasks_changed) by task id. Housekeeping tasks are nobody's work. */
export function liveTasks(tasks: unknown, before: ReadonlyMap<string, BgTask>, now: number): Map<string, BgTask> {
  const out = new Map<string, BgTask>()
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const o = (t && typeof t === 'object' ? t : {}) as { task_id?: unknown; task_type?: unknown; ambient?: unknown }
    if (typeof o.task_id !== 'string' || !o.task_id || o.ambient === true) continue
    out.set(o.task_id, before.get(o.task_id) ?? { type: String(o.task_type ?? ''), at: now })
  }
  return out
}

/**
 * When one task is given up. since = the first answer after the person's last message (a run without a person: its
 * first answer). Each task has its own limit, so a living agent never keeps a dev server alive, and none outlives the
 * agent limit counted from `since`: turns the CLI starts by itself cannot extend the wait for ever.
 */
export function deadlineOf(t: BgTask, since: number, person: boolean, limits: typeof BG_LIMITS = BG_LIMITS): number {
  if (!person) return since + limits.alone
  const own = t.type === 'local_agent' || t.type === 'local_workflow' ? limits.agent : limits.shell
  return Math.min(Math.max(since, t.at) + own, since + limits.agent)
}

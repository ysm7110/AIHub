// [cc] 진행판: pinned above the chat while a run works. One line "할 일 3/7 완료 · 지금: OO" (click = the whole list
// with check marks) and one row per sub-agent: name (type) · what it is doing now · how long. Main sends the whole
// board (cc:event 'board'); only tool names and short summaries are in it, never a sub-agent's thinking.
// When the run ends the pinned board goes away; what it showed is folded into that run's progress log (BoardSummary).
import { useEffect, useState } from 'react'
import { Check, ChevronRight, Circle, ListChecks, Square, X } from 'lucide-react'
import type { CcBoardSummary, CcSubAgent, CcTodo } from '../../shared/ipc'
import { Ic } from './icons'
import { fmtClock, fmtDuration, toolDoing, toolVerb } from './labels'

const doneCount = (todos: CcTodo[]): number => todos.filter((t) => t.status === 'done').length

/** "지금: OO" (the active one), else "다음: OO" (the first one not done), else "" */
function nowLine(todos: CcTodo[]): string {
  const active = todos.find((t) => t.status === 'active')
  if (active) return `지금: ${active.activeText || active.text}`
  const next = todos.find((t) => t.status === 'pending')
  return next ? `다음: ${next.text}` : ''
}

function TodoRow({ t }: { t: CcTodo }): React.JSX.Element {
  return (
    <li className={`cc-board-todo ${t.status}`}>
      <span className="cc-board-mark" aria-label={t.status === 'done' ? '완료' : t.status === 'active' ? '하는 중' : '아직'}>
        {t.status === 'done' ? <Ic icon={Check} size="xs" /> : t.status === 'active' ? <span className="cc-spin" /> : <Ic icon={Circle} size="xs" />}
      </span>
      <span>{t.status === 'active' && t.activeText ? t.activeText : t.text}</span>
    </li>
  )
}

/** what the agent is doing, from its latest tool call */
function doing(a: CcSubAgent): string {
  if (a.status !== 'running') {
    const how = a.status === 'ok' ? '끝남' : a.status === 'error' ? '오류로 끝남' : '멈춤'
    return a.steps ? `${how} · 도구 ${a.steps}번` : how
  }
  if (!a.tool) return '시작하는 중'
  const what = a.target ? `${toolVerb(a.tool)}: ${a.target}` : toolDoing(a.tool)
  // its last tool call is done: it is thinking / writing now (the text itself is never shown)
  return a.idle ? `생각하는 중 · 방금 ${what}` : what
}

function AgentRow({ a, elapsed }: { a: CcSubAgent; elapsed: number | null }): React.JSX.Element {
  const ms = a.endedAt !== undefined ? a.endedAt - a.startedAt : elapsed !== null ? Math.max(0, elapsed - a.startedAt) : null
  const text = doing(a)
  return (
    <div className={`cc-board-agent ${a.status}${a.parentId ? ' sub' : ''}`} title={`${a.name}${a.type ? ` (${a.type})` : ''}\n${text}`}>
      <span className={`cc-board-mark ${a.status}`}>
        {a.status === 'running' ? (
          <span className="cc-spin" />
        ) : (
          <Ic icon={a.status === 'ok' ? Check : a.status === 'error' ? X : Square} size="xs" />
        )}
      </span>
      <span className="cc-board-name">
        {a.name}
        {a.type && <small> ({a.type})</small>}
      </span>
      <span className="cc-board-doing">{text}</span>
      {ms !== null && <span className="cc-board-time">{a.endedAt !== undefined ? fmtDuration(ms) : fmtClock(ms)}</span>}
    </div>
  )
}

interface Props {
  board: CcBoardSummary
  /** run start (epoch ms): the agents' clocks tick from it */
  startedAt?: number
}

/** Pinned while the run works. */
export function RunBoard({ board, startedAt }: Props): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const todos = board.todos ?? []
  const agents = board.agents ?? []
  const anyRunning = agents.some((a) => a.status === 'running')
  useEffect(() => {
    if (!anyRunning) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [anyRunning])
  if (!todos.length && !agents.length) return null
  const done = doneCount(todos)
  const line = nowLine(todos)
  const working = agents.filter((a) => a.status === 'running').length
  return (
    <div className="cc-board" aria-label="진행판">
      {todos.length > 0 && (
        <>
          <button
            className="cc-board-head"
            aria-expanded={open}
            title={open ? '할 일 목록 접기' : '할 일 목록 펼치기'}
            onClick={() => setOpen((v) => !v)}
          >
            <span className="cc-board-caret" aria-hidden>
              <Ic icon={ChevronRight} size="xs" />
            </span>
            <Ic icon={ListChecks} />
            <span className="cc-board-count">
              할 일 {done}/{todos.length} 완료
            </span>
            <span className="cc-board-bar" aria-hidden>
              <i style={{ width: `${Math.round((done / todos.length) * 100)}%` }} />
            </span>
            <span className="cc-board-now">{line}</span>
          </button>
          {open && (
            <ul className="cc-board-todos">
              {todos.map((t) => (
                <TodoRow key={t.id} t={t} />
              ))}
            </ul>
          )}
        </>
      )}
      {agents.length > 0 && (
        <>
          {agents.length > 1 && (
            <div className="cc-board-more">
              하위 Agent {agents.length}명{working ? ` · ${working}명 일하는 중` : ' · 모두 끝남'}
              {board.moreAgents ? ` (외 ${board.moreAgents}명은 표시하지 않아요)` : ''}
            </div>
          )}
          {agents.map((a) => (
            <AgentRow key={a.id} a={a} elapsed={startedAt ? now - startedAt : null} />
          ))}
        </>
      )}
    </div>
  )
}

/** Inside a finished run's opened progress log: the board as it ended. */
export function BoardSummary({ board }: { board: CcBoardSummary }): React.JSX.Element | null {
  const todos = board.todos ?? []
  const agents = board.agents ?? []
  if (!todos.length && !agents.length) return null
  return (
    <div className="cc-log-board">
      {todos.length > 0 && (
        <>
          <b>
            할 일 {doneCount(todos)}/{todos.length} 완료
          </b>
          <ul className="cc-board-todos">
            {todos.map((t) => (
              // nothing is "in progress" after the run: an unfinished step shows as not done
              <TodoRow key={t.id} t={t.status === 'active' ? { ...t, status: 'pending' } : t} />
            ))}
          </ul>
        </>
      )}
      {agents.length > 0 && (
        <>
          <b>
            하위 Agent {agents.length}명{board.moreAgents ? ` (외 ${board.moreAgents}명)` : ''}
          </b>
          {agents.map((a) => (
            <AgentRow key={a.id} a={a} elapsed={null} />
          ))}
        </>
      )}
    </div>
  )
}

// [cc] AI 회의 chat: one conversation with every participant (avatar, name, engine colour), live remark of the
// current speaker (streamed text, progress log, Claude approval cards), round / token chips, pause bar, input.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  TEAM_HANDLE,
  type CcDecision,
  type CcEngine,
  type CcTeam,
  type CcTeamMember,
  type CcTeamMessage,
  type CcTeamState
} from '../../shared/ipc'
import { remarkText } from '../../shared/teamText'
import { RunChanges } from './Changes'
import { HeadTools } from './HeadTools'
import { Folder, Hourglass, MoveHorizontal, PanelLeft, PanelLeftClose, Pause, Pencil, Play, Settings, Square, X } from 'lucide-react'
import { Ic } from './icons'
import { EFFORT_SHORT, ENGINE_SPEAKER } from './labels'
import { modelChip, useModelCatalogs } from './models'
import { ExternalCard, MarkdownText, PermissionCard } from './Messages'
import { LiveRunLog, RunLogBlock } from './RunLog'
import { clearJump, EMPTY_CHAT, openRoom, useCc } from './store'
import { TEAM_MODE_HELP, TEAM_MODE_LABEL } from './TeamDialog'
import { openTeam, useTeams } from './teamStore'
import { exact, fmtTok } from './usage'

const NEAR_BOTTOM_PX = 80
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

const memberSub = (m: CcTeamMember): string =>
  [modelChip(m), m.effort !== 'default' && `추론 ${EFFORT_SHORT[m.effort]}`].filter(Boolean).join(' · ')

function Avatar({ engine }: { engine: CcEngine }): React.JSX.Element {
  return (
    <span className={`team-avatar team-${engine}`} aria-hidden>
      {ENGINE_SPEAKER[engine].avatar}
    </span>
  )
}

function SpeakerTag({ engine, round, model, live }: { engine: CcEngine; round?: number; model?: string; live?: boolean }): React.JSX.Element {
  return (
    <div className={`cc-speaker team-speaker team-${engine}${live ? ' live' : ''}`}>
      <Avatar engine={engine} />
      {ENGINE_SPEAKER[engine].name}
      {round ? <small>라운드 {round}</small> : null}
      {model ? <small>{model}</small> : null}
      {live && <span className="team-typing">말하는 중…</span>}
    </div>
  )
}

const IDLE = (teamId: string, max: number): CcTeamState => ({
  teamId,
  phase: 'idle',
  round: 0,
  maxRounds: max,
  speaker: null,
  speakerRoomId: null,
  queue: [],
  skipped: [],
  note: ''
})

interface Props {
  team: CcTeam
  listOpen: boolean
  onToggleList: () => void
  wide: boolean
  onToggleWide: () => void
  onEdit: () => void
}

export function TeamChat({ team, listOpen, onToggleList, wide, onToggleWide, onEdit }: Props): React.JSX.Element {
  const ts = useTeams()
  const cc = useCc()
  useModelCatalogs(team.members.map((m) => m.engine)) // exact model names on the participant chips
  const chat = ts.chats[team.id]
  const st = ts.states[team.id] ?? IDLE(team.id, team.maxRounds)
  const running = st.phase === 'running' || st.phase === 'stopping'
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [text, setText] = useState('')
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const [sending, setSending] = useState(false)
  const memberKey = team.members.map((m) => m.roomId).join('|')

  // another meeting in the same view: start at its newest remark before anything is painted
  useLayoutEffect(() => {
    stick.current = true
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [team.id])

  useEffect(() => {
    void openTeam(team.id)
  }, [team.id])
  // follow every participant room so the speaker's live text / log / cards arrive
  useEffect(() => {
    for (const id of memberKey.split('|').filter(Boolean)) void openRoom(id)
  }, [memberKey])

  const speakerChat = st.speakerRoomId ? (cc.chats[st.speakerRoomId] ?? EMPTY_CHAT) : null
  // remark blocks already saved during the current run (text before a tool call etc.)
  const liveBlocks = useMemo(() => {
    if (!speakerChat) return []
    const ms = speakerChat.messages
    let i = ms.length - 1
    while (i >= 0 && ms[i].role !== 'user') i--
    return ms.slice(i + 1).filter((m) => m.role === 'assistant')
  }, [speakerChat])

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat?.messages, speakerChat?.live, speakerChat?.log, speakerChat?.pending, st])

  // late growth (lazy Markdown, cards) and a pane that was hidden: stay at the bottom if we were there
  const colRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = listRef.current
    const col = colRef.current
    if (!el || !col || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(col)
    ro.observe(el)
    return () => ro.disconnect()
  }, [team.id])

  // search result clicked: scroll to the remark
  const { jump } = cc
  useEffect(() => {
    if (!jump || jump.roomId !== team.id || !chat?.loaded) return
    const seq = jump.seq
    const raf = requestAnimationFrame(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-mid="${jump.messageId}"]`)
      clearJump(seq)
      if (!el) return
      stick.current = false
      el.scrollIntoView({ block: 'center' })
      el.classList.add('cc-flash')
      setTimeout(() => el.classList.remove('cc-flash'), 2200)
    })
    return () => cancelAnimationFrame(raf)
  }, [jump, team.id, chat?.loaded, chat?.messages])

  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), 6000)
    return () => clearTimeout(t)
  }, [note])

  const tokens = useMemo(() => {
    const by: Partial<Record<CcEngine, number>> = {}
    let sum = 0
    for (const m of chat?.messages ?? []) {
      if (!m.log || m.speaker === 'user' || m.speaker === 'system') continue
      const n = (m.log.tokensIn ?? 0) + (m.log.tokensOut ?? 0)
      sum += n
      by[m.speaker] = (by[m.speaker] ?? 0) + n
    }
    return { sum, by }
  }, [chat?.messages])

  const onScroll = (): void => {
    const el = listRef.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
  }

  const send = async (): Promise<void> => {
    const t = text.trim()
    if (!t || sending) return
    setSending(true)
    try {
      const r = await window.hub.invoke('cc:teamSend', { teamId: team.id, text: t })
      if (!r.ok) setNote({ text: r.error ?? '보내지 못했어요.', error: true })
      else {
        setText('')
        stick.current = true
        if (r.how === 'queued') setNote({ text: '지금 발언이 끝나면 이 메시지가 다음 차례로 들어가요.' })
      }
    } catch (e) {
      setNote({ text: errText(e), error: true })
    } finally {
      setSending(false)
    }
  }
  const stop = (): void => void window.hub.invoke('cc:teamStop', { teamId: team.id }).catch(() => undefined)
  const next = async (): Promise<void> => {
    const r = await window.hub.invoke('cc:teamContinue', { teamId: team.id }).catch((e) => ({ ok: false, error: errText(e) }))
    if (!r.ok) setNote({ text: r.error ?? '이어 가지 못했어요.', error: true })
  }
  const end = (): void => void window.hub.invoke('cc:teamEnd', { teamId: team.id }).catch(() => undefined)
  const answer = (requestId: string, decision: CcDecision): void => {
    if (st.speakerRoomId) void window.hub.invoke('cc:answerPermission', { roomId: st.speakerRoomId, requestId, decision })
  }
  const insertHandle = (e: CcEngine): void => setText((t) => `${t}${t && !/\s$/.test(t) ? ' ' : ''}@${TEAM_HANDLE[e]} `)

  const remark = (m: CcTeamMessage): React.JSX.Element => {
    if (m.speaker === 'user') {
      return (
        <div key={m.id} className="cc-msg cc-user" data-mid={m.id}>
          {m.text}
        </div>
      )
    }
    if (m.speaker === 'system') {
      return (
        <div key={m.id} className={`cc-msg ${m.error ? 'cc-error' : 'cc-system'}`} data-mid={m.id}>
          {m.text}
        </div>
      )
    }
    const e = m.speaker
    return (
      <Fragment key={m.id}>
        <SpeakerTag engine={e} round={m.round} model={m.log?.model} />
        <div className={`cc-msg cc-assistant team-remark team-${e}${m.error ? ' error' : ''}`} data-mid={m.id}>
          <MarkdownText text={remarkText(m.text)} />
        </div>
        {m.log && <RunLogBlock log={m.log} />}
        {m.log?.changes && m.ref && (
          <RunChanges roomId={m.ref.roomId} runId={m.ref.runId} changes={m.log.changes} running={running} />
        )}
      </Fragment>
    )
  }

  // Antigravity switched off: its @agy is not offered (main answers a call with a short note)
  const callable = team.members.filter((m) => cc.agyEnabled || m.engine !== 'antigravity')
  const placeholder =
    team.mode === 'mention'
      ? `${callable.map((m) => `@${TEAM_HANDLE[m.engine]}`).join(', ')} 로 불러서 물어보세요`
      : running
        ? '끼어들기: 보내면 지금 발언이 끝난 뒤 다음 차례로 들어가요'
        : st.phase === 'paused'
          ? '메시지를 보내면 다음 라운드로 이어 가요'
          : '회의 주제나 질문을 적어 주세요'

  return (
    <div className={`cc-chat team-chat${wide ? ' wide' : ''}`} data-cwd={team.cwd}>
      <div className="cc-head">
        <button
          className="cc-icon"
          title={listOpen ? '회의방 목록 접기' : '회의방 목록 펴기'}
          aria-label={listOpen ? '회의방 목록 접기' : '회의방 목록 펴기'}
          onClick={onToggleList}
        >
          <Ic icon={listOpen ? PanelLeftClose : PanelLeft} size="md" />
        </button>
        <div className="cc-head-main">
          <div className="cc-head-name" title={team.name}>
            {team.name}
          </div>
          <div className="cc-head-sub" title={team.cwd}>
            <Ic icon={Folder} size="xs" className="lead" />
            {team.cwd}
          </div>
        </div>
        <HeadTools label="회의 방식 · 라운드 · 토큰">
          <span className="cc-chip" title={TEAM_MODE_HELP[team.mode]}>
            {TEAM_MODE_LABEL[team.mode]}
          </span>
          <span
            className={`cc-chip team-round${st.phase !== 'idle' ? ' on' : ''}`}
            title={`라운드 ${st.round} / 최대 ${st.maxRounds}${team.pauseEachRound ? '\n라운드마다 멈춤' : ''}`}
          >
            라운드 {st.round}/{st.maxRounds}
          </span>
          <span
            className="cc-chip"
            title={`이 회의의 토큰 합계: ${exact(tokens.sum)}\n${team.members
              .map((m) => `${ENGINE_SPEAKER[m.engine].name}: ${exact(tokens.by[m.engine] ?? 0)}`)
              .join('\n')}`}
          >
            토큰 {fmtTok(tokens.sum)}
          </span>
        </HeadTools>
        <button
          className={`cc-icon cc-head-wide${wide ? ' on' : ''}`}
          title={wide ? '좁게 보기' : '넓게 보기'}
          aria-label={wide ? '좁게 보기' : '넓게 보기'}
          aria-pressed={wide}
          onClick={onToggleWide}
        >
          <Ic icon={MoveHorizontal} size="md" />
        </button>
        <button className="cc-icon" title="회의방 설정" aria-label="회의방 설정" onClick={onEdit}>
          <Ic icon={Settings} size="md" />
        </button>
      </div>
      <div className="team-members">
        {team.members.map((m) => {
          const skipped = st.skipped.find((s) => s.engine === m.engine)
          const speaking = st.speaker === m.engine
          return (
            <span
              key={m.engine}
              className={`team-chip team-${m.engine}${speaking ? ' speaking' : ''}${skipped ? ' skipped' : ''}`}
              title={`${ENGINE_SPEAKER[m.engine].name} (@${TEAM_HANDLE[m.engine]})\n모델: ${memberSub(m)}${
                team.writer === m.engine ? '\n작성자: 파일을 고칠 수 있어요' : '\n읽기만'
              }${skipped ? `\n건너뜀: ${skipped.reason}` : ''}`}
            >
              <Avatar engine={m.engine} />
              <b>{ENGINE_SPEAKER[m.engine].name}</b>
              <small>{memberSub(m)}</small>
              {team.writer === m.engine && <small className="team-writer">
                  <Ic icon={Pencil} size="xs" />
                  작성자
                </small>}
              {skipped && <small className="team-skip">건너뜀</small>}
              {speaking && <i className="team-pulse" aria-label="말하는 중" />}
            </span>
          )
        })}
      </div>

      <div className="cc-list" ref={listRef} onScroll={onScroll}>
        <div className="cc-col cc-col-list" ref={colRef}>
          {!chat?.loaded && <div className="cc-empty">불러오는 중…</div>}
          {chat?.loaded && chat.messages.length === 0 && !running && (
            <div className="cc-empty">
              회의를 시작해 볼까요?
              <small>{TEAM_MODE_HELP[team.mode]}</small>
            </div>
          )}
          {chat?.messages.map(remark)}
          {st.speaker && speakerChat && (
            <>
              <SpeakerTag engine={st.speaker} round={st.round} live />
              {liveBlocks.map((m) => (
                <div key={m.id} className={`cc-msg cc-assistant team-remark team-${st.speaker}`}>
                  <MarkdownText text={remarkText(m.text)} />
                </div>
              ))}
              {speakerChat.live && (
                <div className={`cc-msg cc-assistant streaming team-remark team-${st.speaker}`}>
                  <MarkdownText text={remarkText(speakerChat.live)} />
                </div>
              )}
              {speakerChat.pending.map((p) =>
                p.kind === 'external' ? (
                  <ExternalCard key={p.requestId} req={p} onAnswer={async (d) => answer(p.requestId, d)} />
                ) : (
                  <PermissionCard key={p.requestId} req={p} onAnswer={(d) => answer(p.requestId, d)} />
                )
              )}
              {speakerChat.running && (
                <LiveRunLog
                  entries={speakerChat.log}
                  startedAt={speakerChat.runStartedAt}
                  pending={speakerChat.pending}
                  live={speakerChat.live}
                />
              )}
            </>
          )}
          {st.queue.length > 0 && (
            <div className="team-queue" aria-label="기다리는 메시지">
              {st.queue.map((q) => (
                <span key={q.id} className="team-queue-chip" title={q.text}>
                  <Ic icon={Hourglass} size="xs" />
                  {q.text.length > 60 ? `${q.text.slice(0, 60)}…` : q.text}
                  <button
                    className="cc-icon"
                    title="보내지 않고 빼기"
                    aria-label="보내지 않고 빼기"
                    onClick={() => void window.hub.invoke('cc:teamQueueRemove', { teamId: team.id, id: q.id })}
                  >
                    <Ic icon={X} size="xs" />
                  </button>
                </span>
              ))}
              <small>지금 발언이 끝나면 차례로 들어가요</small>
            </div>
          )}
          {st.phase === 'stopping' && <div className="cc-msg cc-system">멈추는 중…</div>}
        </div>
      </div>

      {st.phase === 'paused' && (
        <div className="team-pausebar" role="status">
          <span className="team-pause-text">
            <Ic icon={Pause} className="lead" />
            {st.note || `라운드 ${st.round}/${st.maxRounds} 끝`}</span>
          <button className="cx-btn primary" onClick={() => void next()}>
            다음 라운드
            <Ic icon={Play} size="xs" />
          </button>
          <button className="cx-btn" onClick={end}>
            끝내기
          </button>
        </div>
      )}
      {note && <div className={`team-note${note.error ? ' error' : ''}`}>{note.text}</div>}
      <div className="cc-input">
        <div className="cc-col cc-composer team-composer">
          {team.mode === 'mention' && (
            <div className="team-handles">
              {callable.map((m) => (
                <button
                  key={m.engine}
                  className={`team-handle team-${m.engine}`}
                  title={`${ENGINE_SPEAKER[m.engine].name} 부르기 (@${TEAM_HANDLE[m.engine]} 넣기)`}
                  onClick={() => insertHandle(m.engine)}
                >
                  @{TEAM_HANDLE[m.engine]}
                </button>
              ))}
            </div>
          )}
          <div className="cc-input-row">
            <textarea
              className="team-input"
              value={text}
              rows={2}
              maxLength={100_000}
              placeholder={placeholder}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey) return
                if (e.nativeEvent.isComposing || e.keyCode === 229) return // Korean IME still composing
                e.preventDefault()
                void send()
              }}
            />
            {running && (
              <button className="cx-btn danger cc-send" title="지금 말하는 참가자를 멈추고 회의를 멈춰요" onClick={stop} disabled={st.phase === 'stopping'}>
                <Ic icon={Square} size="xs" />
                멈춤
              </button>
            )}
            <button className="cx-btn primary cc-send" disabled={!text.trim() || sending} onClick={() => void send()}>
              {running ? '끼어들기' : '보내기'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

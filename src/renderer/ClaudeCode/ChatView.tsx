// [cc] One room's chat: header, message list (auto-scroll), input (./Composer: attachments, / commands, send/stop).
// Files dropped anywhere on the pane are attached.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type CcAiExplain,
  type CcDecision,
  type CcMessage,
  type CcRoom,
  type CcRule
} from '../../shared/ipc'
import { EFFORT_SHORT, ENGINE_NAME, ENGINE_SPEAKER, permHelp, permLabel } from './labels'
import { modelTag, modelTip, useModelCatalogs } from './models'
import { ModelChip } from './ModelChip'
import { ContextMeter, useCtxLevel } from './ContextMeter'
import { HeadOverflow } from './HeadOverflow'
import { repeatedLinkIds } from './headFit'
import { AnswerActions, useQuickActions } from './QuickActions'
import { useHideCost } from './usage'
import { CompareSetup } from './Compare'
import { InterruptedBanner } from './Interrupted'
import { CacheWarnBanner } from './CacheWarn'
import { PlanCard, QuestionCard } from './AskCards'
import { RunBoard } from './Board'
import { RunChanges } from './Changes'
import { Composer } from './Composer'
import { QueueChips } from './QueueChips'
import { canRequestClaudeReview, PlanReviewBox, ReviewLiveLine } from './Review'
import { addFiles } from './drafts'
import { retryTarget } from './errorExplain'
import { ErrorItem, useErrorExplain } from './ErrorRetry'
import { ExternalCard, MarkdownText, MessageItem, PermissionCard } from './Messages'
import { LiveRunLog, RunLogBlock } from './RunLog'
import { RulesDialog } from './Rules'
import { saverOn, SaverChips } from './TokenSaver'
import { BlenderDialog } from './Blender'
import { ExtChip } from './ExtTools'
import { McpDialog } from './Mcp'
import { UnityDialog } from './Unity'
import { GalleryPanel } from './Gallery'
import { Images, Workflow } from 'lucide-react'
import { Folder, ListChecks, MoveHorizontal, PanelLeft, PanelLeftClose, Paperclip, Scale, Search, Settings, Shield, ShieldOff, Lock } from 'lucide-react'
import { ChatFind, FIND_CFG } from './ChatFind'
import { selectionQuery } from './chatFindCore'
import { Ic } from './icons'
import { WrAlertChip } from './WrAlert'
import { useWrAlerts } from './wrStore'
import { clearJump, EMPTY_CHAT, openRoom, setCompareOpen, useCc, type RoomChat } from './store'

interface Props {
  room: CcRoom
  chat: RoomChat | undefined
  listOpen: boolean
  onToggleList: () => void
  /** 방 설정; 'more' opens its 추가 설정 tab */
  onEdit: (tab?: 'more') => void
  /** full-width column instead of the readable centered one */
  wide: boolean
  onToggleWide: () => void
  /** 작업실 (Workroom.tsx) is drawn in this chat's place: the chat stays mounted (scroll, drafts, open cards) but is
   *  not shown */
  covered?: boolean
  /** 작업실 is shown / its button */
  workroomOpen: boolean
  onToggleWorkroom: () => void
  /** 이 방에서 찾기: changes on every Ctrl+F in this pane (index.tsx) */
  findReq?: number
}

const NEAR_BOTTOM_PX = 80

/** To the newest end; but while an approval card waits, not past its top (a small window would show the buttons without
 *  what they allow). Returns where the list now stands. */
function followEnd(el: HTMLElement): number {
  el.scrollTop = el.scrollHeight
  const card = el.querySelector<HTMLElement>('.cc-perm-card:not(.cc-ask-card):not(.cc-plan-card)')
  const over = card ? el.getBoundingClientRect().top + 8 - card.getBoundingClientRect().top : 0
  if (card?.offsetHeight && over > 0) el.scrollTop -= over
  return el.scrollTop
}

type Speaker = 'me' | 'claude'

/** Who a message belongs to. Tool rows and logs belong to Claude's turn; system/error rows have no speaker. */
function speakerOf(role: CcMessage['role']): Speaker | null {
  if (role === 'user') return 'me'
  if (role === 'assistant' || role === 'tool' || role === 'log') return 'claude'
  return null
}

/** Name tag shown when the speaker changes (styles: .cc-speaker in claude-code.css). */
/** 권한 칩의 글자. 좁으면 앞말("파일 수정 ")부터, 아주 좁으면 방패만 남아요 (claude-code.css .cc-perm-name) */
function PermName({ room }: { room: CcRoom }): React.JSX.Element {
  const label = permLabel(room.engine, room.permission)
  const cut = label.startsWith('파일 수정 ') ? '파일 수정 '.length : 0
  return (
    <>
      <Ic icon={room.permission === 'edit' ? ShieldOff : room.permission === 'ask' ? Shield : Lock} size="xs" />
      <span className="cc-perm-name">
        {cut > 0 && <span className="cc-chip-long">{label.slice(0, cut)}</span>}
        {label.slice(cut)}
      </span>
    </>
  )
}

function SpeakerLabel({ who, room }: { who: Speaker; room: CcRoom }): React.JSX.Element {
  useModelCatalogs([room.engine])
  if (who === 'me') return <div className="cc-speaker cc-speaker-me">나</div>
  const sp = ENGINE_SPEAKER[room.engine]
  // exact version ("Opus 5.5"), also for 기본 / alias rooms (what they resolve to)
  const model = modelTag(room)
  const sub = [model, room.effort !== 'default' && `추론 ${EFFORT_SHORT[room.effort]}`].filter(Boolean).join(' · ')
  const extra = room.engine === 'codex' ? ' cc-speaker-codex' : room.engine === 'antigravity' ? ' cc-speaker-agy' : ''
  return (
    <div className={`cc-speaker cc-speaker-claude${extra}`}>
      <span className="cc-speaker-avatar" aria-hidden>
        {sp.avatar}
      </span>
      {sp.name}
      {sub && <small title={`이 방의 모델: ${modelTip(room)}`}>{sub}</small>}
    </div>
  )
}

/**
 * Tool lines are folded into the turn's progress log: a turn (user message .. next user message; messages sent
 * during a run (midRun) stay in that run's turn)
 * that has a log (persisted, or the live one while running) hides its separate tool lines.
 * Older turns from before the log existed keep their tool lines.
 */
function visibleMessages(messages: CcMessage[], running: boolean): CcMessage[] {
  const turnOf: number[] = []
  const withLog = new Set<number>()
  let turn = -1
  for (const m of messages) {
    if (m.role === 'user' && !m.midRun) turn++
    turnOf.push(turn)
    if (m.role === 'log') withLog.add(turn)
  }
  if (running) withLog.add(turn)
  return messages.filter((m, i) => m.role !== 'tool' || !withLog.has(turnOf[i]))
}

export function ChatView({
  room,
  chat = EMPTY_CHAT,
  listOpen,
  onToggleList,
  onEdit,
  wide,
  onToggleWide,
  covered = false,
  workroomOpen,
  onToggleWorkroom,
  findReq = 0
}: Props): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  /** compare send dialog: text to start with (undefined = closed); onSent clears the composer */
  const [compare, setCompareDlg] = useState<{ text: string; onSent: () => void } | undefined>(undefined)
  const listRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  /** where followEnd() left the list: a scroll event there is the app's own, not the person scrolling up */
  const followed = useRef(-1)

  // another room in the same view: start at its newest message before anything is painted (the old room's
  // "scrolled up" state must not carry over, also when this room's messages were loaded before)
  useLayoutEffect(() => {
    stick.current = true
    const el = listRef.current
    if (el) followed.current = followEnd(el)
  }, [room.id])

  useEffect(() => {
    void openRoom(room.id)
  }, [room.id])

  // Follow new output only while the user is already at the bottom
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) followed.current = followEnd(el)
  }, [chat.messages, chat.live, chat.pending, chat.running, chat.log, chat.queue, chat.review])

  // Answers (Markdown loads lazily), pictures and cards grow AFTER the scroll above, and a hidden pane has no height
  // until it is shown: whenever the content or the list box changes size, stay at the bottom if we were there.
  const colRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = listRef.current
    const col = colRef.current
    if (!el || !col || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (stick.current) followed.current = followEnd(el)
    })
    ro.observe(col)
    ro.observe(el)
    return () => ro.disconnect()
  }, [room.id])

  // Search result clicked: scroll to the message once this room's messages are loaded, then flash it
  const { jump, compare: lastCompare, rooms: allRooms, roomsLoaded } = useCc()
  const hasCompare = !!lastCompare && !!room.compareGroupId && lastCompare.groupId === room.compareGroupId
  const [jumpNote, setJumpNote] = useState('')
  useEffect(() => {
    if (!jump || jump.roomId !== room.id || !chat.loaded) return
    const seq = jump.seq
    // wait one frame so the freshly loaded list is laid out
    const raf = requestAnimationFrame(() => {
      // messageId < 0 = the newest end of the chat (작업실: waiting cards, live progress and errors are there)
      if (jump.messageId < 0) {
        clearJump(seq)
        stick.current = true
        const list = listRef.current
        if (list) followed.current = followEnd(list)
        return
      }
      const el = listRef.current?.querySelector<HTMLElement>(`[data-mid="${jump.messageId}"]`)
      clearJump(seq)
      if (!el) {
        setJumpNote('그 메시지는 너무 오래돼서 화면에 불러오지 않았어요. (최근 500개까지 보여요)')
        return
      }
      stick.current = false
      el.scrollIntoView({ block: 'center' })
      el.classList.remove('cc-flash')
      void el.offsetWidth // restart the animation
      el.classList.add('cc-flash')
      setTimeout(() => el.classList.remove('cc-flash'), 2200)
    })
    return () => cancelAnimationFrame(raf)
  }, [jump, room.id, chat.loaded, chat.messages])
  useEffect(() => {
    if (!jumpNote) return
    const t = setTimeout(() => setJumpNote(''), 5000)
    return () => clearTimeout(t)
  }, [jumpNote])

  // 계획 검토: while its plan card is open, the live line and the result are shown inside that card
  const openPlans = useMemo(
    () => new Set(chat.pending.filter((p) => p.kind === 'plan').map((p) => p.requestId)),
    [chat.pending]
  )
  const planReviewOf = (requestId: string): CcMessage | undefined => {
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      const r = chat.messages[i].review
      if (r?.kind === 'plan' && r.requestId === requestId) return chat.messages[i]
    }
    return undefined
  }
  const planLiveIn = chat.review?.kind === 'plan' && !!chat.review.requestId && openPlans.has(chat.review.requestId)
  // the same "→ 'X' 방으로 이어갔어요" note several times in a row is shown once (headFit.ts repeatedLinkIds)
  const linkRepeats = useMemo(() => {
    const ids = new Set(allRooms.map((r) => r.id))
    return repeatedLinkIds(chat.messages, (id) => !roomsLoaded || ids.has(id))
  }, [chat.messages, allRooms, roomsLoaded])
  const shown = useMemo(
    () =>
      visibleMessages(chat.messages, chat.running).filter(
        (m) =>
          !linkRepeats.has(m.id) &&
          !(m.review?.kind === 'plan' && m.review.requestId && openPlans.has(m.review.requestId))
      ),
    [chat.messages, chat.running, openPlans, linkRepeats]
  )
  /** id of the newest run log that changed files: older runs offer "여기까지 되돌리기" */
  const lastChangedLog = useMemo(() => {
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      const c = chat.messages[i].log?.changes
      if (c && c.state === 'ok' && c.total > 0) return chat.messages[i].id
    }
    return -1
  }, [chat.messages])
  // the chip appears / changes its width with these: draw again so the header chips are fitted again (HeadOverflow)
  useWrAlerts()
  const [rulesOpen, setRulesOpen] = useState(false)
  /** 외부 도구 칩: Unity 창, Blender 창, 둘 다 쓰는 방은 [도구]의 외부 도구 목록 */
  const [extOpen, setExtOpen] = useState<'' | 'unity' | 'blender' | 'list'>('')
  const [galleryOpen, setGalleryOpen] = useState(false)
  const claude = room.engine === 'claude'
  // narrow pane: the header chips fold behind "⋯"; keep a 대화 용량 warning visible there as a dot
  const ctxLevel = useCtxLevel(room)
  // 답변 아래 빠른 버튼: always under the newest answer, on hover under older ones
  const quick = useQuickActions(room.engine, room.id)
  const hideCost = useHideCost(room.engine)
  const lastAnswerId = useMemo(() => {
    for (let i = chat.messages.length - 1; i >= 0; i--) if (chat.messages[i].role === 'assistant') return chat.messages[i].id
    return -1
  }, [chat.messages])
  const stickToBottom = useCallback(() => {
    stick.current = true
  }, [])
  // 오류로 끝난 실행: 쉬운 원인 한 줄 (every error message) + [다시 시도] (the newest one, ./errorExplain.ts)
  const errorEntries = useErrorExplain()
  const retry = useMemo(() => retryTarget(chat.messages), [chat.messages])
  /** [바뀐 파일 보기] of the 끊긴 작업 notice: scroll to that run's changed-files block, open it and flash it */
  const showRunChanges = useCallback((runId: string): boolean => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-run-changes="${runId.replace(/[^A-Za-z0-9-]/g, '')}"]`)
    if (!el) return false
    stick.current = false
    if (el instanceof HTMLDetailsElement) el.open = true
    el.scrollIntoView({ block: 'center' })
    el.classList.remove('cc-flash')
    void el.offsetWidth // restart the animation
    el.classList.add('cc-flash')
    setTimeout(() => el.classList.remove('cc-flash'), 2200)
    return true
  }, [])
  // 이 방에서 찾기 (ChatFind.tsx): drawn in the room name's place while open
  const [find, setFind] = useState<{ text: string; tick: number } | null>(null)
  /** where the focus goes back to when the find box closes (usually the input box) */
  const findBack = useRef<HTMLElement | null>(null)
  /** ChatFind's own scrolls end before this time (onScroll below tells them from the person's) */
  const findScrollPin = useRef(0)
  const openFind = useCallback((): void => {
    const sel = window.getSelection()
    const picked =
      sel && sel.rangeCount && listRef.current?.contains(sel.anchorNode) ? selectionQuery(sel.toString(), FIND_CFG.selectionMax) : ''
    const active = document.activeElement
    if (active instanceof HTMLElement && !active.closest('.cc-find')) findBack.current = active
    setFind((f) => ({ text: picked, tick: (f?.tick ?? 0) + 1 }))
  }, [])
  const closeFind = useCallback((): void => {
    setFind(null)
    const back = findBack.current
    findBack.current = null
    const to = back?.isConnected ? back : headRef.current?.parentElement?.querySelector<HTMLElement>('textarea')
    to?.focus()
  }, [])
  const findSeen = useRef(findReq)
  useEffect(() => {
    if (findReq === findSeen.current) return
    findSeen.current = findReq
    if (!covered) openFind()
  }, [findReq, covered, openFind])
  // another room / the 작업실 covers the chat: the find box closes
  useEffect(() => {
    setFind(null)
  }, [room.id, covered])

  // Name tag only when the speaker changes (render-time walk over `shown`)
  let lastSpeaker: Speaker | null = null

  const onScroll = (): void => {
    const el = listRef.current
    // a scroll made by 이 방에서 찾기 (to a hit): the follow-the-bottom stays off even near the bottom
    if (performance.now() < findScrollPin.current) {
      stick.current = false
      return
    }
    if (!el) return
    const own = stick.current && Math.abs(el.scrollTop - followed.current) < 2
    stick.current = own || el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
  }

  // Drag & drop files anywhere on the chat (paths are read in preload, checked in main)
  const hasFiles = (e: React.DragEvent): boolean => [...e.dataTransfer.types].includes('Files')
  const onDragOver = (e: React.DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (!dragging) setDragging(true)
  }
  const onDragLeave = (e: React.DragEvent): void => {
    // leaving to a child element also fires dragleave: only reset when the pointer left the pane
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
  }
  const onDrop = (e: React.DragEvent): void => {
    setDragging(false)
    if (!hasFiles(e)) return
    e.preventDefault()
    void addFiles(room.id, [...e.dataTransfer.files])
  }
  const answer = (requestId: string, decision: CcDecision): void =>
    void window.hub.invoke('cc:answerPermission', {
      roomId: room.id,
      requestId,
      decision
    })
  /** 승인 카드 "쉬운 말로 풀어 줘": main asks the small model about that card (a reading aid; it answers nothing) */
  const explainCard = (requestId: string): Promise<CcAiExplain> =>
    window.hub.invoke('cc:explainPermission', { roomId: room.id, requestId })
  /** 질문 카드: the chosen / typed answers go to main, which checks them against what was asked */
  const answerQuestion = (requestId: string, answers: Record<string, string>): Promise<{ ok: boolean; error?: string }> =>
    window.hub.invoke('cc:answerQuestion', { roomId: room.id, requestId, answers })
  /** 계획 카드 [고칠 점 말하기]: sent as a message into the running run; the open plan card is refused with it */
  const revisePlan = (text: string): Promise<{ ok: boolean; error?: string }> => {
    stick.current = true
    return window.hub.invoke('cc:send', { roomId: room.id, text, mode: 'steer' })
  }
  const [planBusy, setPlanBusy] = useState(false)
  const togglePlan = (): void => {
    setPlanBusy(true)
    void window.hub
      .invoke('cc:setPlanFirst', { roomId: room.id, on: !room.planFirst })
      .catch(() => undefined)
      .finally(() => setPlanBusy(false))
  }
  /** "규칙으로 저장…" on a card: add the rule to this room, then answer the card when the rule decides it */
  const saveRule = async (requestId: string, rule: Omit<CcRule, 'id'>): Promise<void> => {
    await window.hub.invoke('cc:setRules', { roomId: room.id, rules: [...(room.rules ?? []), { ...rule, id: '' }] })
    if (rule.action !== 'ask') answer(requestId, rule.action === 'allow' ? 'allow' : 'deny')
  }

  return (
    <div
      className={`cc-chat${wide ? ' wide' : ''}`}
      data-cwd={room.cwd} // short file links in answers (docs/a.md) start here: rich/RichMarkdown.tsx
      hidden={covered}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="cc-head" ref={headRef}>
        <button
          className="cc-icon"
          title={`${listOpen ? '방 목록 접기' : '방 목록 펴기'} (Ctrl+B)`}
          aria-label={listOpen ? '방 목록 접기' : '방 목록 펴기'}
          aria-keyshortcuts="Control+B"
          onClick={onToggleList}
        >
          <Ic icon={listOpen ? PanelLeftClose : PanelLeft} size="md" />
        </button>
        {find ? (
          <ChatFind roomName={room.name} listRef={listRef} stick={stick} scrollPin={findScrollPin} seed={find} onClose={closeFind} />
        ) : (
          <div className="cc-head-main">
            <div className="cc-head-name" title={room.name}>
              {room.name}
            </div>
            <div className="cc-head-sub" title={room.cwd}>
              <Ic icon={Folder} size="xs" className="lead" />
              {room.cwd}
            </div>
          </div>
        )}
        {/* 내 답 필요 · 문제 (모든 방): never moved to ⋯ */}
        <WrAlertChip engine={room.engine} />
        {/* order = left to right; what moves to ⋯ first: narrow.config.json head.priority; always in ⋯: head.alwaysMenu */}
        <HeadOverflow
          headRef={headRef}
          roomId={room.id}
          level={ctxLevel}
          onNames={saverOn(room)}
          mainMin={find ? FIND_CFG.headMinPx : undefined}
          items={[
            ...(hasCompare
              ? [
                  {
                    key: 'compare',
                    node: (
                      <button className="cc-chip cc-chip-btn" title="마지막 비교 결과 다시 보기" onClick={() => setCompareOpen(true)}>
                        <Ic icon={Scale} size="xs" />
                        <span className="cc-chip-long">비교 </span>결과
                      </button>
                    )
                  }
                ]
              : []),
            // 대화 N%: press it for 정리하기 / 새 방으로 이어가기
            { key: 'ctx', node: <ContextMeter room={room} running={chat.running} /> },
            { key: 'model', node: <ModelChip room={room} /> },
            {
              key: 'perm',
              node: claude ? (
                <button
                  className={`cc-chip cc-chip-btn perm-${room.permission}`}
                  aria-label={`${permLabel(room.engine, room.permission)}${room.rules?.length ? ` · 규칙 ${room.rules.length}개` : ''}`}
                  title={`${permLabel(room.engine, room.permission)}: ${permHelp(room.engine, room.permission)}\n눌러서 승인 규칙을 관리해요 (지금 ${room.rules?.length ?? 0}개)`}
                  onClick={() => setRulesOpen(true)}
                >
                  <PermName room={room} />
                  {room.rules?.length ? <span className="cc-chip-long">{'\u00a0'}· 규칙 {room.rules.length}</span> : null}
                </button>
              ) : (
                <span role="img" aria-label={permLabel(room.engine, room.permission)} className={`cc-chip perm-${room.permission}`} title={`${permLabel(room.engine, room.permission)}: ${permHelp(room.engine, room.permission)}`}>
                  <PermName room={room} />
                </span>
              )
            },
            ...(claude && room.permission !== 'read' && !room.teamId
              ? [
                  {
                    key: 'plan',
                    node: (
                      <button
                        className={`cc-chip cc-chip-btn cc-chip-plan${room.planFirst ? ' on' : ''}`}
                        aria-pressed={!!room.planFirst}
                        disabled={planBusy}
                        title={
                          room.planFirst
                            ? '계획 먼저 받기: 켜짐. 보낸 요청마다 Claude 가 파일을 바꾸기 전에 계획부터 보여 주고, [이대로 진행]을 눌러야 시작해요. 눌러서 끄기'
                            : '계획 먼저 받기: 꺼짐. 켜면 보낸 요청마다 계획부터 보여 주고 기다려요 (다음 메시지부터). 눌러서 켜기'
                        }
                        onClick={togglePlan}
                      >
                        <Ic icon={ListChecks} size="xs" />
                        계획<span className="cc-chip-long"> 먼저</span>
                        {room.planFirst ? ' 켬' : ''}
                      </button>
                    )
                  }
                ]
              : []),
            { key: 'saver', node: <SaverChips room={room} onOpenSettings={() => onEdit('more')} /> },
            ...(!room.teamId ? [{ key: 'unity', node: <ExtChip room={room} onOpen={setExtOpen} /> }] : []),
            {
              key: 'workroom',
              node: (
                <button
                  className={`cc-chip cc-chip-btn cc-wr-chip${workroomOpen ? ' on' : ''}`}
                  title={workroomOpen ? '작업실 닫기' : '작업실: 대화 자리에 모든 방의 AI 가 지금 무엇을 하는지 보여 줘요'}
                  aria-label="작업실"
                  aria-pressed={workroomOpen}
                  onClick={onToggleWorkroom}
                >
                  <Ic icon={Workflow} size="xs" />
                  작업실
                </button>
              )
            },
            {
              key: 'gallery',
              node: (
                <button
                  className="cc-chip cc-chip-btn"
                  title="결과물: 이 방의 그림과 AI 가 바꾼 파일을 모아 봐요"
                  aria-label="결과물"
                  onClick={() => setGalleryOpen(true)}
                >
                  <Ic icon={Images} size="xs" />
                  <span className="cc-chip-long">결과물</span>
                </button>
              )
            },
            {
              key: 'wide',
              node: (
                <button
                  className={`cc-icon cc-head-wide${wide ? ' on' : ''}`}
                  title={wide ? '좁게 보기' : '넓게 보기'}
                  aria-label={wide ? '좁게 보기' : '넓게 보기'}
                  aria-pressed={wide}
                  onClick={onToggleWide}
                >
                  <Ic icon={MoveHorizontal} size="md" />
                  {/* the words show only inside the ⋯ menu (.cc-hmenu-only) */}
                  <span className="cc-hmenu-only">넓게 보기{wide ? ' 켬' : ''}</span>
                </button>
              )
            },
            {
              key: 'find',
              node: (
                <button className="cc-icon" title={FIND_CFG.text.menu} aria-label={FIND_CFG.text.menu} aria-keyshortcuts="Control+F" onClick={openFind}>
                  <Ic icon={Search} size="md" />
                  <span className="cc-hmenu-only">{FIND_CFG.text.menu}</span>
                </button>
              )
            }
          ]}
        />
        <button className="cc-icon" title="방 설정" aria-label="방 설정" onClick={() => onEdit()}>
          <Ic icon={Settings} size="md" />
        </button>
      </div>

      {jumpNote && <div className="cc-jump-note">{jumpNote}</div>}
      {chat.interrupted && (
        <InterruptedBanner
          roomId={room.id}
          info={chat.interrupted}
          running={chat.running}
          held={chat.queueHold?.reason === 'interrupted' ? (chat.queue?.length ?? 0) : 0}
          onShowChanges={showRunChanges}
        />
      )}
      {claude && !room.teamId && <CacheWarnBanner room={room} />}
      {chat.running && chat.board && <RunBoard board={chat.board} startedAt={chat.runStartedAt} />}
      <div className="cc-list" ref={listRef} onScroll={onScroll}>
        <div className="cc-col cc-col-list" ref={colRef}>
          {!chat.loaded && <div className="cc-empty">불러오는 중…</div>}
          {chat.loaded && chat.messages.length === 0 && !chat.running && (
            <div className="cc-empty">
              무엇을 도와드릴까요?
              <small>{ENGINE_NAME[room.engine]} 가 이 방의 작업 폴더에서 일해요.</small>
            </div>
          )}
          {shown.map((m) => {
            const item =
              m.role === 'log' ? (
                m.log ? (
                  <Fragment key={m.id}>
                    <RunLogBlock log={m.log} />
                    {m.log.changes && (
                      <RunChanges
                        roomId={room.id}
                        runId={m.log.runId}
                        changes={m.log.changes}
                        running={chat.running}
                        hasLater={m.id < lastChangedLog}
                      />
                    )}
                  </Fragment>
                ) : null
              ) : m.role === 'assistant' ? (
                <div key={m.id} className={`cc-ans${m.id === lastAnswerId && !chat.running ? ' last' : ''}`}>
                  <MessageItem m={m} />
                  <AnswerActions
                    roomId={room.id}
                    m={m}
                    actions={quick}
                    allowClaudeReview={canRequestClaudeReview(room) && !chat.review}
                    last={m.id === lastAnswerId}
                    running={chat.running}
                    // the last run's cost belongs to the newest answer, once that run is over (a run that ended without an
                    // answer, e.g. stopped at its plan card, must not put its cost under an older answer)
                    // dollars only when this tab is sure to be billed per use (usage.ts useHideCost)
                    costUsd={!hideCost && m.id === lastAnswerId && !chat.running && m.id === chat.costAnswerId ? chat.lastCostUsd : undefined}
                    onSend={stickToBottom}
                  />
                </div>
              ) : m.role === 'error' ? (
                <ErrorItem
                  key={m.id}
                  m={m}
                  entries={errorEntries}
                  retry={retry?.errorId === m.id ? retry : undefined}
                  running={chat.running}
                  onSend={stickToBottom}
                />
              ) : (
                <MessageItem key={m.id} m={m} />
              )
            const who = speakerOf(m.role)
            // a run that wrote nothing (failed at once, stopped): its progress log alone gets no name tag
            if (!who || who === lastSpeaker || m.role === 'log') return item
            lastSpeaker = who
            return (
              <Fragment key={m.id}>
                <SpeakerLabel who={who} room={room} />
                {item}
              </Fragment>
            )
          })}
          {chat.running && lastSpeaker !== 'claude' && <SpeakerLabel who="claude" room={room} />}
          {chat.live && (
            <div className="cc-msg cc-assistant streaming">
              <MarkdownText text={chat.live} streaming={chat.running} />
            </div>
          )}
          {chat.pending.map((p) =>
            p.kind === 'question' ? (
              <QuestionCard
                key={p.requestId}
                req={p}
                onAnswer={(answers) => answerQuestion(p.requestId, answers)}
                onSkip={() => answer(p.requestId, 'deny')}
              />
            ) : p.kind === 'plan' ? (
              <PlanCard
                key={p.requestId}
                req={p}
                levelLabel={permLabel(room.engine, room.permission)}
                onProceed={() => answer(p.requestId, 'allow')}
                onRevise={revisePlan}
                onRefuse={() => answer(p.requestId, 'deny')}
                review={(fill) => {
                  const done = planReviewOf(p.requestId)
                  if (done) return <PlanReviewBox m={done} onUse={fill} />
                  if (planLiveIn && chat.review?.requestId === p.requestId) {
                    return <ReviewLiveLine roomId={room.id} live={chat.review} />
                  }
                  return null
                }}
              />
            ) : p.kind === 'external' ? (
              <ExternalCard
                key={p.requestId}
                req={p}
                onAnswer={(decision) =>
                  window.hub.invoke('cc:answerPermission', { roomId: room.id, requestId: p.requestId, decision })
                }
              />
            ) : (
              <PermissionCard
                key={p.requestId}
                req={p}
                onAnswer={(d) => answer(p.requestId, d)}
                onSaveRule={claude ? (rule) => saveRule(p.requestId, rule) : undefined}
                onExplain={claude ? () => explainCard(p.requestId) : undefined}
              />
            )
          )}
          {chat.running && (
            <LiveRunLog
              entries={chat.log}
              startedAt={chat.runStartedAt}
              // the status line names the waiting tool: Korean name for an 외부 도구 card
              pending={chat.pending.map((p) => (p.ext ? { ...p, toolName: p.ext.action.startsWith(p.ext.program) ? p.ext.action : `${p.ext.program} ${p.ext.action}` } : p))}
              live={chat.live}
            />
          )}
          {chat.review && !planLiveIn && <ReviewLiveLine roomId={room.id} live={chat.review} />}
          <QueueChips roomId={room.id} items={chat.queue ?? []} hold={chat.queueHold ?? null} running={chat.running} />
        </div>
      </div>

      <Composer
        room={room}
        reviewing={!!chat.review}
        running={chat.running}
        messages={chat.messages}
        pendingCount={chat.pending.length}
        pendingKind={chat.pending[0]?.kind}
        onSend={() => (stick.current = true)}
        onCompare={(text, onSent) => setCompareDlg({ text, onSent })}
      />
      {compare && (
        <CompareSetup
          origin={room}
          initialText={compare.text}
          onClose={() => setCompareDlg(undefined)}
          onSent={compare.onSent}
        />
      )}
      {rulesOpen && <RulesDialog room={room} onClose={() => setRulesOpen(false)} />}
      {galleryOpen && (
        <GalleryPanel room={room} messages={chat.messages} onClose={() => setGalleryOpen(false)} onShowChanges={showRunChanges} />
      )}
      {extOpen === 'unity' && <UnityDialog room={room} onClose={() => setExtOpen('')} />}
      {extOpen === 'blender' && <BlenderDialog room={room} onClose={() => setExtOpen('')} />}
      {extOpen === 'list' && <McpDialog engine={room.engine} room={room} onClose={() => setExtOpen('')} />}
      {dragging && (
        <div className="cc-drop" aria-hidden>
          <Ic icon={Paperclip} size="md" />
          여기에 놓으면 첨부돼요
        </div>
      )}
    </div>
  )
}

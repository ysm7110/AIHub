// [cc] Chat input: attachment chips (📎 / drop / Ctrl+V), slash-command popup (/), send/stop.
// While a run is in progress the input stays usable: Enter sends with the engine's default way (Claude: 바로 끼워
// 넣기, others: 끝나면 보내기), Alt+Enter with the second one, ▾ lists every way (incl. 중지하고 보내기).
// The popups are plain DOM inside the chat pane (no useOverlay needed).
// The / popup also lists the user's own prompts (프롬프트 라이브러리, custom:promptList) under "내 프롬프트": picking
// one puts its text into the box and never sends. A prompt's {{변수}} stay as written and the first one is
// selected so the user types over it; they are NOT the slash commands' {{input}} and are never filled from it.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CC_ATTACH_LIMITS,
  CC_STEER_ENGINES,
  ccDefaultSendMode,
  type CcCardKind,
  type CcCommand,
  type CcEngine,
  type CcMessage,
  type CcRoom,
  type CcSendMode,
  type PromptItem
} from '../../shared/ipc'
import { ChevronDown, FileText, Hand, Paperclip, Scale, X } from 'lucide-react'
import { Ic } from './icons'
import { useAppEvent } from '../layout/appBus'
import { LimitAdvisor, useLimitLineAdvises } from './LimitAdvisor'
import { ContextHint } from './ContextMeter'
import { addFiles, attachIcon, clearNote, clearSent, fmtSize, pickFiles, removeItem, setPrefill, takePrefill, useDraft } from './drafts'
import { ccModelFields } from '../../shared/ccModels'
import { videoSoundUnsure, videoViewOf } from '../../shared/videoView'
import { startHandoff } from './Handoff'
import { folderBusyParts } from './labels'
import { canRequestClaudeReview, confirmClaudeReview } from './Review'
import { useModelCatalogs } from './models'
import { goToRoom } from './nav'
import { upsertRoom, useCc } from './store'
import { suggestModel, type ModelSuggestion } from './suggestModel'
import { setModelHint, useSaverHints } from './TokenSaver'
import commandsCfg from '../../../config/commands.default.json'
import attachCfg from './attach.config.json'
import approvalCfg from './approval.config.json'

/** wording of the / popup (config/commands.default.json "text") */
const SLASH_TEXT = commandsCfg.text
/** wording of the attachments (attach.config.json) */
const ATTACH_TEXT = attachCfg.text

/** 모델 제안: rooms that already got their one suggestion in this app session */
const modelHinted = new Set<string>()
const MODEL_HINT_HELP =
  '모델은 저절로 바뀌지 않아요. 지금 방의 모델을 바꾸면 이전 대화를 다시 읽는 캐시가 깨져 오히려 비쌀 수 있어서, 작은 모델의 새 방을 만들어요. ' +
  '이 방에서는 다시 묻지 않아요.'

interface Props {
  room: CcRoom
  running: boolean
  reviewing: boolean
  /** the room's messages (한도 안내: did the last run stop with a limit error?) */
  messages: CcMessage[]
  /** approval cards waiting (Claude): sending with 바로 끼워 넣기 refuses them with the message */
  pendingCount: number
  /** kind of the first open card (question / plan cards take a sent message as the answer / as what to change) */
  pendingKind?: CcCardKind
  /** called right before a send (e.g. scroll to bottom) */
  onSend: () => void
  /** 기능 A: open the compare send dialog with this text; onSent clears the input */
  onCompare: (text: string, onSent: () => void) => void
}

/** built-in command (always listed): /compare <question> opens the compare send dialog */
const COMPARE_CMD: CcCommand = {
  name: 'compare',
  description: '같은 질문을 여러 AI에 한 번에 보내고 나란히 비교 (비교 보내기)',
  template: '/compare {{input}}'
}
const COMPARE_RE = /^\/compare(?:\s+([\s\S]*))?$/i
const CLAUDE_REVIEW_CMD: CcCommand = {
  name: 'claude-review',
  description: 'Claude 검토 · 요청과 첨부 문서를 한 번 검토받고 이 방에서 Codex가 정리해요',
  template: '/claude-review {{input}}'
}
const CLAUDE_REVIEW_RE = /^\/claude-review(?:\s+([\s\S]*))?$/i

/** "/rev some text" -> { token: 'rev', rest: 'some text' }; null when the input isn't a command */
function parseSlash(text: string): { token: string; rest: string } | null {
  const m = /^\/([^\s/]*)(?:\s+([\s\S]*))?$/.exec(text)
  return m ? { token: m[1], rest: (m[2] ?? '').trim() } : null
}

const INPUT_RE = /\{\{\s*input\s*\}\}/g

const MODE_INFO: Record<CcSendMode, { label: string; help: string }> = {
  steer: { label: '바로 끼워 넣기', help: '지금 하는 작업에 바로 전달해 다음 단계에 반영해요' },
  queue: { label: '끝나면 보내기', help: '지금 실행이 끝나면 이어서 보내요 (대기 중 칩에서 고치거나 뺄 수 있어요)' },
  interrupt: { label: '중지하고 보내기', help: '지금 실행을 멈추고 이 메시지로 새로 시작해요' }
}

/** ways offered while running, default first; Alt+Enter = the second. A video always starts a run of its own: no steer. */
function modesOf(engine: CcEngine, hasVideo: boolean): CcSendMode[] {
  return CC_STEER_ENGINES.includes(engine) && !hasVideo ? ['steer', 'queue', 'interrupt'] : ['queue', 'interrupt']
}

/** Template with {{input}} filled; caret = where to put the cursor (first placeholder when input is empty). */
function expand(cmd: CcCommand, rest: string): { text: string; caret: number } {
  const t = cmd.template
  const first = t.search(INPUT_RE) // search() ignores the g flag / lastIndex
  if (first < 0) {
    const text = rest ? `${t}\n\n${rest}` : t
    return { text, caret: text.length }
  }
  const text = t.replace(INPUT_RE, () => rest)
  return { text, caret: rest ? text.length : first }
}

function filterCommands(list: CcCommand[], token: string): CcCommand[] {
  const q = token.toLowerCase()
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(q))
  const has = list.filter((c) => !starts.includes(c) && q && c.name.toLowerCase().includes(q))
  return [...starts, ...has]
}

/** a prompt's variable as written, e.g. "{{이름}}" (same pattern as the prompt library uses) */
const PROMPT_VAR_RE = /\{\{\s*[^{}]+?\s*\}\}/g
const PROMPTS_SHOWN = 30

/** Prompts whose title or tags contain what was typed after "/" (everything when nothing was typed yet). */
function filterPrompts(list: PromptItem[], token: string): PromptItem[] {
  const q = token.toLowerCase()
  if (!q) return list.slice(0, PROMPTS_SHOWN)
  const has = (p: PromptItem): boolean => p.title.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q))
  const starts = list.filter((p) => p.title.toLowerCase().startsWith(q))
  return [...starts, ...list.filter((p) => !starts.includes(p) && has(p))].slice(0, PROMPTS_SHOWN)
}

const firstLine = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 90 ? `${t.slice(0, 89)}…` : t
}

/** 폴더 명령 (a skill / command file of the room's folder or of ~/.claude) rather than an app command */
const isFolderCmd = (c: CcCommand): boolean => !!c.source

/** Commands matching what was typed, app commands first and 폴더 명령 after them (each group keeps its own order). */
function groupCommands(list: CcCommand[], token: string): CcCommand[] {
  return [
    ...filterCommands(list.filter((c) => !isFolderCmd(c)), token),
    ...filterCommands(list.filter(isFolderCmd), token)
  ]
}

/** hover text of a 폴더 명령 row: the whole description, then where the command lives */
function folderTitle(c: CcCommand): string {
  const where = c.source === 'user' ? SLASH_TEXT.fromUser : SLASH_TEXT.fromFolder
  const d = c.description.trim()
  return d ? `${d}\n${where}` : where
}

/** one row of the / popup */
type Entry = { kind: 'cmd'; cmd: CcCommand } | { kind: 'prompt'; prompt: PromptItem }

export function Composer({ room, running, reviewing, messages, pendingCount, pendingKind, onSend, onCompare }: Props): React.JSX.Element {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  /** the / list together with the room (and its work folder) it was read for: another room's list is never shown */
  const [loaded, setLoaded] = useState<{ key: string; list: CcCommand[] }>({ key: '', list: [] })
  const cmdKey = `${room.id}\n${room.engine}\n${room.cwd}`
  const reviewAllowed = canRequestClaudeReview(room)
  const commands = useMemo(() => {
    const list = loaded.key === cmdKey ? loaded.list : []
    if (!reviewAllowed) return list
    return [...list.filter((c) => c.name.toLowerCase() !== CLAUDE_REVIEW_CMD.name), CLAUDE_REVIEW_CMD]
  }, [loaded, cmdKey, reviewAllowed])
  const [prompts, setPrompts] = useState<PromptItem[]>([])
  /** {{변수}} of the prompt that was put into the box and are still there unfilled */
  const [openVars, setOpenVars] = useState<string[]>([])
  /** the "아직 채우지 않은 칸" warning was shown once for this text: the next send goes through */
  const varsWarned = useRef(false)
  /** selection to set after the next text change (a prompt's first variable) */
  const selRef = useRef<[number, number] | null>(null)
  const [sel, setSel] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const caretRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const draft = useDraft(room.id)
  const { agyEnabled: agyOn, folderBusyTick } = useCc()
  const hasVideo = draft.items.some((a) => a.kind === 'video')
  /** who watches an attached video; an Antigravity helper counts only while Antigravity is on in the settings */
  const videoView = videoViewOf(room.engine, room.helpers?.filter((h) => h !== 'antigravity' || agyOn))
  const soundUnsure = videoSoundUnsure(videoView)
  const saverHints = useSaverHints()
  // the 한도 도우미 line already offers a lighter model: no second, different advice (모델 제안) under it
  const limitLineAdvises = useLimitLineAdvises(room)
  const catalogs = useModelCatalogs([room.engine])
  /** 모델 제안 shown above the input (one per room per app session; see suggestModel.ts) */
  const [suggest, setSuggest] = useState<ModelSuggestion | null>(null)
  const [suggestBusy, setSuggestBusy] = useState(false)
  const [suggestErr, setSuggestErr] = useState('')

  useEffect(() => {
    setError('')
    setSuggest(null)
    setSuggestErr('')
    inputRef.current?.focus()
  }, [room.id])

  // 다른 방이 같은 프로젝트에서 작업 중: asked when the room is opened (before anything is typed), when a run starts or
  // ends anywhere, and when this room's folder / permission changes. The answer keeps the key it was asked for, so a
  // late one never shows in another room. It only informs: sending is never held back.
  const busyKey = `${room.id}\n${room.cwd}\n${room.permission}`
  const [folderBusy, setFolderBusy] = useState<{ key: string; names: string[]; text: string }>({ key: '', names: [], text: '' })
  useEffect(() => {
    let alive = true
    window.hub
      .invoke('cc:folderBusy', { roomId: room.id })
      .then((r) => alive && setFolderBusy({ key: busyKey, names: r.names, text: r.text }))
      .catch(() => alive && setFolderBusy({ key: busyKey, names: [], text: '' }))
    return () => {
      alive = false
    }
  }, [busyKey, folderBusyTick])

  // the video was taken out: what was said about it no longer holds
  useEffect(() => {
    if (!hasVideo) setError((cur) => (cur === ATTACH_TEXT.videoNoHelper || cur === ATTACH_TEXT.videoNoCompare ? '' : cur))
  }, [hasVideo])
  // … or a helper that can watch it was switched on
  useEffect(() => {
    if (videoView.by !== 'none') setError((cur) => (cur === ATTACH_TEXT.videoNoHelper ? '' : cur))
  }, [videoView.by])

  // handoff context / prefilled text: put into the box once, never sent automatically
  useEffect(() => {
    if (draft.prefill === undefined) return
    const p = takePrefill(room.id)
    if (p === undefined) return
    // keep what is already typed: the prefilled text goes on a new line after it
    setText((cur) => {
      const next = cur.trim() ? `${cur.replace(/\s+$/, '')}\n${p}` : p
      caretRef.current = next.length
      return next
    })
  }, [draft.prefill, room.id])

  // [prompts] 프롬프트 라이브러리: insert at the caret (or the end), keep what is typed, never send.
  // Only the Composer in the focused pane answers (no '.pane.focused' = single pane = this one).
  useAppEvent('cc:insertText', (p) => {
    const el = inputRef.current
    if (!el || p.handled) return
    const pane = el.closest('.pane')
    if (pane && document.querySelector('.pane.focused') && !pane.classList.contains('focused')) return
    p.handled = true
    const cur = el.value
    const a = Math.min(el.selectionStart ?? cur.length, cur.length)
    const b = Math.min(el.selectionEnd ?? a, cur.length)
    const sep = a === cur.length && a === b && cur && !cur.endsWith('\n') ? '\n' : ''
    const ins = sep + p.text
    caretRef.current = a + ins.length
    setText(cur.slice(0, a) + ins + cur.slice(b))
    setError('')
  })

  // ---- slash commands ----
  const slash = parseSlash(text)
  const review = CLAUDE_REVIEW_RE.exec(text.trimStart())
  const startsSlash = text.startsWith('/')
  // (re)load the list each time the input starts with '/' (picks up commands.user.json edits) and when the room
  // changes (폴더 명령 belong to the room's folder); a late answer for the room before is dropped (alive)
  useEffect(() => {
    if (!startsSlash) {
      setDismissed(false)
      return
    }
    let alive = true
    void window.hub
      .invoke('cc:commands', { engine: room.engine, roomId: room.id })
      .then((c) => alive && setLoaded({ key: cmdKey, list: [...c.filter((x) => x.name !== COMPARE_CMD.name), COMPARE_CMD] }))
      .catch(() => alive && setLoaded({ key: cmdKey, list: [] }))
    // 내 프롬프트 (프롬프트 라이브러리): read again each time, so a prompt saved a moment ago is there
    void window.hub
      .invoke('custom:promptList', {})
      .then((list) => alive && setPrompts(Array.isArray(list) ? list : []))
      .catch(() => alive && setPrompts([]))
    return () => {
      alive = false
    }
  }, [startsSlash, cmdKey])

  const matches = useMemo<Entry[]>(() => {
    if (!slash) return []
    return [
      ...groupCommands(commands, slash.token).map((cmd): Entry => ({ kind: 'cmd', cmd })),
      ...filterPrompts(prompts, slash.token).map((prompt): Entry => ({ kind: 'prompt', prompt }))
    ]
  }, [commands, prompts, slash?.token])
  // group headers are drawn before these rows; they are not rows themselves, so sel stays an index into matches
  const firstFolder = matches.findIndex((m) => m.kind === 'cmd' && isFolderCmd(m.cmd))
  const firstPrompt = matches.findIndex((m) => m.kind === 'prompt')
  const popupOpen = !!slash && !dismissed && matches.length > 0 && !(review && (review[1] !== undefined || draft.items.length))
  // back to the first row when what was typed changes or a list arrives (the rows under the old index moved)
  useEffect(() => setSel(0), [slash?.token, commands, prompts])
  /** the chosen row; an index past the end (the list got shorter before the effect above ran) counts as the first */
  const selAt = sel < matches.length ? sel : 0
  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }, [selAt, popupOpen])

  useLayoutEffect(() => {
    const el = inputRef.current
    if (el && selRef.current) {
      el.focus()
      el.setSelectionRange(selRef.current[0], selRef.current[1])
      selRef.current = null
      caretRef.current = null
    } else if (el && caretRef.current !== null) {
      el.focus()
      el.setSelectionRange(caretRef.current, caretRef.current)
      caretRef.current = null
    }
  }, [text])

  // variables of an inserted prompt that were filled in (or deleted) stop being tracked
  useEffect(() => {
    if (!openVars.length) return
    const left = openVars.filter((v) => text.includes(v))
    if (left.length !== openVars.length) setOpenVars(left)
  }, [text, openVars])

  /** 내 프롬프트: the prompt's text goes into the box as it is (never sent). What was typed after "/제목" is kept
   *  below it. Its {{변수}} are left as written; the first one is selected so typing replaces it. */
  const pickPrompt = (p: PromptItem): void => {
    const rest = slash?.rest ?? ''
    const next = rest ? `${p.body}\n\n${rest}` : p.body
    const vars = [...new Set(p.body.match(PROMPT_VAR_RE) ?? [])]
    const at = vars.length ? p.body.search(PROMPT_VAR_RE) : -1
    if (at >= 0) selRef.current = [at, at + (p.body.slice(at).match(PROMPT_VAR_RE)?.[0].length ?? 0)]
    else caretRef.current = next.length
    varsWarned.current = false
    setOpenVars(vars)
    setText(next)
    setError('')
    setDismissed(true)
  }

  const pick = (m: Entry): void => {
    if (m.kind === 'prompt') return pickPrompt(m.prompt)
    const r = expand(m.cmd, slash?.rest ?? '')
    caretRef.current = r.caret
    setText(r.text)
    setDismissed(true)
  }

  // ---- send ----
  const modes = modesOf(room.engine, hasVideo)
  const defMode = hasVideo ? modes[0] : ccDefaultSendMode(room.engine)
  const altMode = modes[1]
  const canSend = !sending && !draft.busy && (!!text.trim() || draft.items.length > 0) && !(review && (running || reviewing))
  const openCompare = (t: string): void => {
    if (draft.busy) return // a video may still be being copied
    if (hasVideo) return setError(ATTACH_TEXT.videoNoCompare)
    onCompare(t, () => setText(''))
  }
  /** mode: only used while running (absent = engine default) */
  const send = async (mode?: CcSendMode): Promise<void> => {
    setMenuOpen(false)
    const cm = COMPARE_RE.exec(text.trim())
    if (cm) {
      openCompare((cm[1] ?? '').trim())
      return
    }
    if (!canSend) return
    // nobody in this room can watch the video: the text and the chip stay (Claude 검토 has its own refusal below)
    if (hasVideo && !review && videoView.by === 'none') return setError(ATTACH_TEXT.videoNoHelper)
    // a prompt's {{변수}} that nobody filled in: say so once, a second send goes as it is
    const unfilled = openVars.filter((v) => text.includes(v))
    if (unfilled.length && !varsWarned.current) {
      varsWarned.current = true
      setError(`아직 채우지 않은 칸이 있어요: ${unfilled.slice(0, 4).join(', ')}. 고친 뒤 보내거나, 그대로 보내려면 한 번 더 눌러 주세요.`)
      return
    }
    // 모델 제안: a short question to a big-model room, once per room (a second send goes as it is). Not while running
    // (끼워 넣기 / 끝나면 보내기), and never a model change by itself.
    if (review) {
      if (!reviewAllowed) return setError('Claude 검토는 일반 Codex 방에서만 사용할 수 있어요.')
      if (!review[1]?.trim() && !draft.items.length) return setError('명령어 뒤에 검토할 내용을 적거나 문서를 첨부해 주세요.')
      if (draft.items.some((a) => a.kind !== 'text')) return setError('Claude 검토에는 UTF-8 텍스트 문서만 첨부할 수 있어요.')
      const files = draft.items.map((a) => a.name)
      if (!confirmClaudeReview(files.length ? '입력한 요청과 첨부 문서 전체 (' + files.join(', ') + ')' : '입력한 요청')) return
    } else if (!running && saverHints && !modelHinted.has(room.id) && !limitLineAdvises(catalogs[room.engine]?.models)) {
      const s = suggestModel(text, draft.items.length, room, catalogs[room.engine], saverHints.modelHint)
      if (s) {
        modelHinted.add(room.id)
        setSuggestErr('')
        setSuggest(s)
        return
      }
    }
    setSuggest(null)
    const ids = draft.items.map((a) => a.id)
    const sent = text
    setError('')
    setSending(true)
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', {
        roomId: room.id,
        text: review ? (review[1] ?? '').trim() : sent.trim(),
        attachments: ids.length ? ids : undefined,
        ...(review ? { claudeReviewOnce: true } : running ? { mode: mode ?? defMode } : {})
      })
      if (r.ok) {
        // keep anything typed while the send was on its way
        setText((cur) => (cur === sent ? '' : cur))
        clearSent(room.id, ids)
      } else setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setSending(false)
    }
  }
  const stop = (): void => void window.hub.invoke('cc:stop', { roomId: room.id })

  /** 모델 제안 [작은 모델로 새 방]: same folder / permission / section / 토큰 절약 settings, the suggested model, the
   *  question in the new room's input box (nothing is sent). A room with a conversation goes through the handoff so
   *  its summary comes along. */
  const moveToSmall = async (): Promise<void> => {
    const s = suggest
    if (!s || suggestBusy) return
    const question = text.trim()
    setSuggestBusy(true)
    setSuggestErr('')
    setText('') // before the room switch: the new room's prefill must not be wiped by this
    try {
      if (room.sessionId) {
        const r = await startHandoff(room, room.engine, true, { model: s.value, effort: s.effort, extra: question })
        if (!r.ok) throw new Error(r.error ?? '새 방을 만들지 못했어요.')
      } else {
        const f = ccModelFields(room.engine, s.value)
        const created = await window.hub.invoke('cc:createRoom', {
          name: `${room.name} (${s.name})`.slice(0, 60),
          cwd: room.cwd,
          engine: room.engine,
          model: f.model,
          modelSlug: f.modelSlug,
          effort: s.effort,
          permission: room.permission,
          sectionId: room.sectionId,
          // the room's own switches go along (Claude 협업, 자동 검토, 승인 규칙 ...)
          copyFrom: room.id
        })
        setPrefill(created.id, question)
        upsertRoom(created)
        goToRoom(created.id, created.engine)
      }
      setSuggest(null)
    } catch (e) {
      setText((cur) => cur || question)
      setSuggestErr(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''))
    } finally {
      setSuggestBusy(false)
    }
  }
  const modelHintOff = (): void => {
    setSuggest(null)
    void setModelHint(false).catch((e: unknown) => setError(String((e as Error)?.message ?? e).replace(/^.*Error: /, '')))
  }

  // ▾ menu: close on any click outside it / when the run ends
  useEffect(() => {
    if (!menuOpen) return
    const close = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !moreRef.current?.contains(t)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuOpen])
  useEffect(() => {
    if (!running) setMenuOpen(false)
  }, [running])

  const denyHint = running && pendingCount > 0 && defMode === 'steer'
  const busyLine =
    !denyHint && folderBusy.key === busyKey && (text.trim() || draft.items.length > 0)
      ? folderBusyParts(folderBusy.names, folderBusy.text)
      : null
  const modeLabel = (m: CcSendMode): string =>
    m === 'steer' && pendingCount > 0
      ? pendingKind === 'question'
        ? '답으로 보내기'
        : pendingKind === 'plan'
          ? '고칠 점 보내기'
          : '거절하며 보내기'
      : MODE_INFO[m].label

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Korean IME: keys while composing only finish the syllable
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (popupOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        setSel((selAt + d + matches.length) % matches.length)
        return
      }
      if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault()
        const m = matches[selAt]
        if (m) pick(m)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(true)
        return
      }
    }
    if (e.key === 'Escape' && menuOpen) {
      e.preventDefault()
      e.stopPropagation()
      setMenuOpen(false)
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    // Alt+Enter while running: the second way (Claude: 끝나면 보내기, others: 중지하고 보내기)
    void send(running && e.altKey ? altMode : undefined)
  }

  // ---- attachments ----
  const full = draft.items.length >= CC_ATTACH_LIMITS.maxFiles
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...e.clipboardData.files]
    if (!files.length) return // plain text paste
    e.preventDefault()
    void addFiles(room.id, files)
  }

  return (
    <div className="cc-input">
      <div className="cc-col cc-composer">
        <LimitAdvisor
          room={room}
          text={review ? '' : text}
          hasAttach={draft.items.length > 0}
          onScheduled={() => setText('')}
          messages={messages}
          running={running}
        />
        <ContextHint room={room} running={running} />
        {suggest && !review && !limitLineAdvises(catalogs[room.engine]?.models) && (
          <div className="cc-ctxhint cc-modelhint" role="status">
            <div className="cc-ctxhint-row">
              <span className="cc-ctxhint-text" title={MODEL_HINT_HELP}>
                짧은 질문이에요. 지금은 {suggest.from}
                {suggest.effortOnly ? ' (높은 추론 강도)' : ''} 방이라,{' '}
                {suggest.effortOnly ? `추론 강도를 낮춘 ${suggest.name}` : suggest.name} 새 방에서 물으면 사용량을 아낄 수 있어요.
              </span>
              <button className="cx-btn primary" disabled={suggestBusy || !canSend} onClick={() => void send()}>
                그대로 보내기
              </button>
              <button className="cx-btn" disabled={suggestBusy} title={MODEL_HINT_HELP} onClick={() => void moveToSmall()}>
                {suggestBusy ? '새 방 만드는 중…' : suggest.effortOnly ? '가벼운 설정으로 새 방' : '작은 모델로 새 방'}
              </button>
              <button className="cx-btn" disabled={suggestBusy} title="모든 방에서 이 제안을 꺼요 (방 설정의 토큰 절약에서 다시 켤 수 있어요)" onClick={modelHintOff}>
                이 제안 끄기
              </button>
              <button className="cc-ctxhint-x" aria-label="닫기" title="닫기 (이 방에서는 다시 묻지 않아요)" onClick={() => setSuggest(null)}>
                <Ic icon={X} size="xs" />
              </button>
            </div>
            {suggestErr && <p className="cc-ctxpanel-err">{suggestErr}</p>}
          </div>
        )}
        {error && <div className="cc-input-error">{error}</div>}
        {review && reviewAllowed && (
          <div className="cc-input-hint">
            {running || reviewing
              ? '지금 작업이 끝난 뒤 Claude 검토를 요청해 주세요. 자동으로 보내지 않아요.'
              : '명령어 뒤에 요청을 적거나 UTF-8 텍스트 문서를 첨부하세요. 경로만으로는 문서를 읽을 수 없어요.'}
          </div>
        )}
        {draft.note && (
          <div className="cc-input-error cc-att-note" onClick={() => clearNote(room.id)} title="눌러서 닫기">
            {draft.note}
          </div>
        )}
        {(draft.items.length > 0 || draft.busy) && (
          <div className="cc-att-list cc-att-draft">
            {draft.items.map((a) => {
              const sound = a.kind === 'video' && soundUnsure
              return (
                <span
                  key={a.id}
                  className={`cc-att-chip ${a.kind}${sound ? ' sound' : ''}`}
                  title={`${a.name} · ${fmtSize(a.size)}${sound ? ` · ${ATTACH_TEXT.soundUnsure}` : ''}`}
                >
                  {a.kind === 'image' && a.preview ? (
                    <img src={a.preview} alt="" />
                  ) : (
                    <span className="cc-att-icon">
                      <Ic icon={attachIcon(a.kind)} />
                    </span>
                  )}
                  <span className="cc-att-name">{a.name}</span>
                  <span className="cc-att-size">{fmtSize(a.size)}</span>
                  {sound && (
                    <span className="cc-att-size cc-att-sound">
                      <span className="full">{ATTACH_TEXT.soundUnsure}</span>
                      <span className="short">{ATTACH_TEXT.soundUnsureShort}</span>
                    </span>
                  )}
                  <button className="cc-att-x" title="첨부 빼기" aria-label="첨부 빼기" onClick={() => removeItem(room.id, a.id)}>
                    <Ic icon={X} size="xs" />
                  </button>
                </span>
              )
            })}
            {draft.busy && <span className="cc-att-busy">첨부하는 중…</span>}
          </div>
        )}
        {denyHint && (
          <div className="cc-input-hint">
            <Ic icon={Hand} className="lead" />
            {pendingKind === 'question'
              ? '질문 카드가 열려 있어요. 지금 보내면 선택지 대신 이 메시지를 답으로 Claude 에게 전해요.'
              : pendingKind === 'plan'
                ? '계획 카드가 열려 있어요. 지금 보내면 이 메시지를 "고칠 점"으로 전하고, Claude 가 계획을 다시 세워요.'
                : '승인 요청이 열려 있어요. 지금 보내면 그 요청을 거절하고, 이 메시지를 이유로 Claude 에게 전해요.'}
          </div>
        )}
        {busyLine && (
          <div className="cc-input-hint cc-busy-hint" title={folderBusy.names.join(', ')}>
            <span className="fixed">{busyLine.before}</span>
            <span className="name">{busyLine.name}</span>
            <span className="fixed end">{busyLine.after}</span>
          </div>
        )}
        {openVars.length > 0 && (
          <div className="cc-input-hint">
            <Ic icon={FileText} className="lead" />
            프롬프트를 넣었어요. {openVars.slice(0, 4).join(', ')} 칸을 내 내용으로 바꾼 뒤 보내세요. (아직 보내지 않았어요)
          </div>
        )}
        {menuOpen && (
          <div className="cc-slash cc-send-menu" ref={menuRef} role="menu" aria-label="보내기 방식">
            {modes.map((m, i) => (
              <div
                key={m}
                role="menuitem"
                className="cc-slash-item"
                onMouseDown={(e) => {
                  e.preventDefault() // keep focus in the textarea
                  void send(m)
                }}
              >
                <b>{modeLabel(m)}</b>
                <span>{MODE_INFO[m].help}</span>
                <em>{i === 0 ? 'Enter' : i === 1 ? 'Alt+Enter' : ''}</em>
              </div>
            ))}
            <div className="cc-slash-hint">
              {CC_STEER_ENGINES.includes(room.engine)
                ? '작업 중에 보낼 방식을 골라요.'
                : '이 AI 는 실행 중에 메시지를 받을 수 없어서, 끝난 뒤에 보내거나 중지하고 보낼 수 있어요.'}
            </div>
          </div>
        )}
        {popupOpen && (
          <div className="cc-slash" ref={listRef} role="listbox" aria-label="명령어와 내 프롬프트">
            {matches.map((m, i) => (
              <Fragment key={m.kind === 'cmd' ? `c:${m.cmd.source ?? 'app'}:${m.cmd.name}` : `p:${m.prompt.id}`}>
                {i === firstFolder && (
                  <div className="cc-slash-sep" role="presentation">
                    {SLASH_TEXT.folderGroup}
                  </div>
                )}
                {i === firstPrompt && (
                  <div className="cc-slash-sep" role="presentation">
                    내 프롬프트
                  </div>
                )}
                <div
                  role="option"
                  aria-selected={i === selAt}
                  className={`cc-slash-item${i === selAt ? ' on' : ''}${
                    m.kind === 'prompt' ? ' prompt' : isFolderCmd(m.cmd) ? ' folder' : ''
                  }`}
                  title={m.kind === 'cmd' && isFolderCmd(m.cmd) ? folderTitle(m.cmd) : undefined}
                  onMouseEnter={() => setSel(i)}
                  onMouseDown={(e) => {
                    e.preventDefault() // keep focus in the textarea
                    pick(m)
                  }}
                >
                  {m.kind === 'cmd' ? (
                    <>
                      <b>/{m.cmd.name}</b>
                      <span>{m.cmd.description}</span>
                    </>
                  ) : (
                    <>
                      <b>{m.prompt.title}</b>
                      <span>{firstLine(m.prompt.body)}</span>
                    </>
                  )}
                </div>
              </Fragment>
            ))}
            <div className="cc-slash-hint">{SLASH_TEXT.slashHint}</div>
          </div>
        )}
        <div className="cc-input-row">
          <button
            className="cc-icon cc-attach"
            aria-label="파일 첨부"
            title={
              full
                ? `첨부는 ${CC_ATTACH_LIMITS.maxFiles}개까지예요`
                : ATTACH_TEXT.attach
            }
            disabled={full || draft.busy}
            onClick={() => void pickFiles(room.id)}
          >
            <Ic icon={Paperclip} size="md" />
          </button>
          <textarea
            ref={inputRef}
            value={text}
            rows={1}
            placeholder={
              denyHint
                ? approvalCfg.input[pendingKind === 'question' || pendingKind === 'plan' ? pendingKind : 'approval']
                : running
                  ? `작업 중에도 보낼 수 있어요 (Enter ${MODE_INFO[defMode].label})`
                  : '메시지를 입력하세요 (Enter 보내기 · Shift+Enter 줄바꿈 · / 명령어)'
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setDismissed(true)}
            onFocus={() => setDismissed(false)}
          />
          <button
            className="cx-btn cc-compare-btn"
            disabled={!!review}
            title="비교 보내기: 같은 질문을 여러 AI에 한 번에 보내고 나란히 비교해요 (/compare)" aria-label="비교 보내기"
            onClick={() => openCompare(text.trim().replace(COMPARE_RE, '$1').trim())}
          >
            <Ic icon={Scale} size="md" />
          </button>
          {running ? (
            <>
              <div className="cc-send-split">
                <button
                  className="cx-btn primary cc-send"
                  disabled={!canSend}
                  title={`${MODE_INFO[defMode].help} (Enter)`}
                  onClick={() => void send()}
                >
                  {modeLabel(defMode)}
                </button>
                <button
                  ref={moreRef}
                  className={`cx-btn primary cc-send-more${menuOpen ? ' on' : ''}`}
                  disabled={!canSend}
                  title="다른 보내기 방식" aria-label="다른 보내기 방식"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setMenuOpen((o) => !o)}
                >
                  <Ic icon={ChevronDown} />
                </button>
              </div>
              <button className="cx-btn danger cc-send" onClick={stop}>
                중지
              </button>
            </>
          ) : (
            <button className="cx-btn primary cc-send" disabled={!canSend} onClick={() => void send()}>
              {review ? 'Claude 검토' : '보내기'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

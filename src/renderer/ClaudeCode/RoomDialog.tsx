// [cc] Create / edit a room: name, work folder, model (Claude), reasoning effort (Codex) or agy model slug
// (Antigravity), permission level.
import { useEffect, useRef, useState } from 'react'
import {
  AGY_PERMISSIONS,
  CC_PERMISSIONS,
  CODEX_PERMISSIONS,
  type CcEngine,
  type CcPermission,
  type CcRoom
} from '../../shared/ipc'
import { emitApp, useAppEvent } from '../layout/appBus'
import { useOverlay } from '../layout/overlay'
import {
  COMMON_LINK_OPEN,
  commonLinkText,
  COMMON_LINK_TIP,
  EFFORT_SHORT,
  ENGINE_NAME,
  ENGINE_SPEAKER,
  fillText,
  permHelp,
  permOption,
  RULES_FOLD_TIP,
  TRASH_MOVE_UNREAD,
  trashText,
  rulesFoldLabel,
  WEIGHT_FOLD_TIP,
  weightFoldLabel,
  weightFoldOver
} from './labels'
import { modelInput, ModelFields, modelProblem, type ModelValue } from './ModelFields'
import { RulesEditor } from './Rules'
import { RoomOptions, type OptionDraft } from './RoomOptions'
import { cleanRoomDelegate, cleanRoomHelpers } from './roomPresets'
import { helperName, helperWords } from './helperWords'
import { RoomTemplates } from './Templates'
import { UnityRoomCheckOption, useUnityRoomCheck } from './UnityCheck'
import type { CcRoomTemplate, CcRoomTemplateInput } from '../../shared/ipc'
import { InstructionWeightView, SaverOptions, useInstructionWeight } from './TokenSaver'
import { commonSettingsIdle, Fold } from './CommonSettings'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import { Ic } from './icons'
import { modelChip } from './models'
import { useCc } from './store'
import type { TrashData } from './Trash'
import '../Settings/settings.css'
import './room-dialog.css'

type RoomTab = 'basic' | 'model' | 'collab' | 'more'

interface Props {
  /** engine for a new room (an existing room keeps its own) */
  engine?: CcEngine
  room?: CcRoom
  /** saved room: the tab shown first */
  startTab?: RoomTab
  /** 휴지통 of this engine: the wording of [휴지통으로] and how long a room is kept */
  trash: TrashData
  onClose: () => void
  onSaved: (room: CcRoom) => void
  onDeleted?: (id: string) => void
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? ''

export function RoomDialog({ engine: newEngine = 'claude', room, startTab = 'basic', trash, onClose, onSaved, onDeleted }: Props): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const engine: CcEngine = room?.engine ?? newEngine
  const codex = engine === 'codex'
  const agy = engine === 'antigravity'
  const perms = codex ? CODEX_PERMISSIONS : agy ? AGY_PERMISSIONS : CC_PERMISSIONS
  const [name, setName] = useState(room?.name ?? '')
  const [cwd, setCwd] = useState(room?.cwd ?? '')
  const [mv, setMv] = useState<ModelValue>({
    model: room?.model ?? 'default',
    modelSlug: room?.modelSlug ?? '',
    effort: room?.effort ?? 'default'
  })
  const [permission, setPermission] = useState<CcPermission>(room?.permission ?? (engine === 'claude' ? 'ask' : 'read'))
  const [planFirst, setPlanFirst] = useState<boolean>(!!room?.planFirst)
  // 토큰 절약: off for a new room until the user turns it on
  const [concise, setConcise] = useState<boolean>(!!room?.concise)
  const [trimOutput, setTrimOutput] = useState<boolean>(!!room?.trimOutput)
  const cc = useCc()
  const sections = cc.sections.filter((s) => s.engine === engine)
  // the folded lines' numbers: the room in the store follows main (a rule saved from an approval card), the
  // weight is the same reading InstructionWeightView shows once opened
  const liveRoom = cc.rooms.find((r) => r.id === room?.id) ?? room
  const ruleCount = liveRoom?.rules?.length ?? 0
  const weight = useInstructionWeight(room && engine === 'claude' ? room.id : undefined, room?.cwd)
  const [sectionId, setSectionId] = useState<string>(room?.sectionId ?? '')
  // the chosen section was deleted meanwhile
  const sectionOk = !sectionId || sections.some((s) => s.id === sectionId)
  /** saved room: the tab shown; new room: 세부 설정 open */
  const [tab, setTab] = useState<RoomTab>(startTab)
  const [detail, setDetail] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [exported, setExported] = useState('')
  // Only explicit edits override values the room may receive while the dialog is open.
  const [changes, setChanges] = useState<OptionDraft>({})
  const patch = (v: OptionDraft): void => setChanges((prev) => ({ ...prev, ...v }))
  // new room: the folder the picked template / new-room default named (null = it named none, its 도우미 stay)
  const [templateCwd, setTemplateCwd] = useState<string | null>(null)
  const folderChanged = room
    ? room.cwd.toLowerCase() !== cwd.toLowerCase()
    : templateCwd !== null && templateCwd.toLowerCase() !== cwd.toLowerCase()
  const options: OptionDraft = {
    reviewMode: liveRoom?.reviewMode ?? 'auto',
    helpers: liveRoom?.helpers ?? [],
    delegate: liveRoom?.delegate ?? 'advice',
    ...(engine === 'claude' ? { quotaNote: !!liveRoom?.quotaNote } : {}),
    cacheWarnOff: !!liveRoom?.cacheWarnOff,
    ...changes
  }
  // 도우미 were allowed for the old folder only (main clears them too)
  if (folderChanged) options.helpers = []
  options.delegate = cleanRoomDelegate(permission, options.helpers ?? [], options.delegate)
  const changePermission = (next: CcPermission): void => {
    if (next !== 'edit' && options.delegate === 'edit') patch({ delegate: 'advice' })
    setPermission(next)
  }
  /** what is sent: only the fields the person changed, in the new form (never the old collab) */
  const sentOptions = (): OptionDraft => {
    const out: OptionDraft = { ...changes }
    delete out.collab
    if (folderChanged && room) {
      delete out.helpers
      delete out.delegate
    } else if (folderChanged) {
      // new room moved off the template's folder: its 도우미 were meant for that folder only
      out.helpers = []
      out.delegate = 'advice'
    } else if (out.helpers !== undefined || out.delegate !== undefined) out.delegate = options.delegate
    if (engine !== 'claude') delete out.quotaNote
    if (agy) {
      // Antigravity rooms keep only 도우미 options (main refuses the others there)
      const only: OptionDraft = {}
      if (out.helpers !== undefined) only.helpers = out.helpers
      if (out.delegate !== undefined) only.delegate = out.delegate
      return only
    }
    return out
  }
  const pickTemplate = (t: CcRoomTemplate): void => {
    if (t.cwd) setCwd(t.cwd)
    if (!room) setTemplateCwd(t.cwd ? t.cwd : null)
    if (t.cwd && !name.trim()) setName(baseName(t.cwd))
    setMv({ model: t.model, modelSlug: t.modelSlug, effort: t.effort })
    setPermission(t.permission)
    setPlanFirst(t.planFirst)
    setConcise(t.concise)
    setTrimOutput(t.trimOutput)
    {
      const helpers = cleanRoomHelpers(engine, t.helpers)
      patch({
        // Antigravity rooms: 도우미 only (no 자동 교차 검토 / 잔여량 안내 there)
        ...(agy ? {} : { reviewMode: t.reviewMode }),
        helpers,
        delegate: cleanRoomDelegate(t.permission, helpers, t.delegate),
        ...(engine === 'claude' ? { quotaNote: !!t.quotaNote } : {})
      })
    }
  }
  const templateNow = (): CcRoomTemplateInput => ({
    name: '',
    engine,
    cwd,
    model: mv.model,
    modelSlug: mv.modelSlug,
    effort: mv.effort,
    permission,
    planFirst: engine === 'claude' && planFirst && permission !== 'read',
    concise: engine === 'claude' && concise,
    trimOutput: engine === 'claude' && trimOutput,
    unityHint: false, // the old Unity 안내: a template does not carry it any more
    reviewMode: options.reviewMode ?? 'auto',
    helpers: options.helpers ?? [],
    delegate: options.delegate ?? 'advice',
    quotaNote: engine === 'claude' && !!options.quotaNote
  })
  const modelOk = !modelProblem(engine, mv)

  // One window at a time: while an app panel (설정 · 프롬프트 · 커스텀 편집기) is up, however it was opened, this
  // dialog is hidden (not removed: what was typed stays) and does not listen to Esc. It comes back when no panel
  // is left. reread makes the read-only state lines ask main again, after the common settings finished saving.
  // ('usage' has its own host that does not tell when it closes, so it is left as it was.)
  const [away, setAway] = useState(false)
  const [reread, setReread] = useState(0)
  const commonBtn = useRef<HTMLButtonElement>(null)
  const defaultAction = useRef<(() => void) | null>(null)
  // left through [열기]: the focus goes back to that button
  const viaLink = useRef(false)
  const openCommon = (): void => {
    viaLink.current = true
    emitApp('panel:open', { panel: 'settings', section: 'general', open: 'roomCommon' })
  }
  useAppEvent('panel:open', ({ panel }) => {
    if (panel !== 'usage') setAway(true)
  })
  useAppEvent('panel:closed', () => {
    if (!away) return
    setAway(false)
    void commonSettingsIdle().then(() => setReread((n) => n + 1))
  })
  useEffect(() => {
    if (away || !viaLink.current) return
    viaLink.current = false
    commonBtn.current?.focus()
  }, [away])
  const supportsOptions = !agy && !room?.teamId
  const unity = useUnityRoomCheck(supportsOptions ? room : undefined, reread)
  const body = useRef<HTMLDivElement>(null)
  // braces on purpose: scrollTo returns a promise in new Chromium, which React would take for a cleanup function
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [tab])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      // while hidden behind an app panel, Esc belongs to that window only
      if (e.key === 'Escape' && !e.isComposing && !away) onClose() // composing: Esc only undoes the syllable
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, away])

  const pick = async (): Promise<void> => {
    const p = await window.hub.invoke('cc:pickFolder', { defaultPath: cwd || undefined })
    if (!p) return
    setCwd(p)
    if (!name.trim()) setName(baseName(p))
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const input = {
        name: name.trim(),
        cwd,
        permission,
        engine,
        ...((supportsOptions || (agy && !room?.teamId)) && Object.keys(sentOptions()).length ? { roomOptions: sentOptions() } : {}),
        ...modelInput(engine, mv),
        ...(engine === 'claude' ? { planFirst: planFirst && permission !== 'read', concise, trimOutput } : {})
      }
      const withSection = { ...input, sectionId: sectionOk && sectionId ? sectionId : null }
      const saved = room
        ? await window.hub.invoke('cc:updateRoom', { id: room.id, ...withSection })
        : await window.hub.invoke('cc:createRoom', withSection)
      defaultAction.current?.()
      onSaved(saved)
    } catch (e) {
      // ipc errors arrive as "Error invoking remote method 'cc:x': Error: <message>"
      setError(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!room || busy) return
    setBusy(true)
    setError('')
    try {
      // read again now: the days it promises must be the ones the settings file says at this moment
      const list = await trash.reload()
      if (!list) return setError(TRASH_MOVE_UNREAD)
      if (list.configError) return setError(list.configError) // how long it would be kept is not known
      const ask = trashText(list, list.keepDays === 0 ? 'moveConfirmForever' : 'moveConfirm')
      if (!window.confirm(fillText(ask, { room: room.name, days: list.keepDays }))) return
      await window.hub.invoke('cc:deleteRoom', { id: room.id })
      onDeleted?.(room.id)
    } catch (e) {
      setError(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const exportMd = async (): Promise<void> => {
    if (!room) return
    setError('')
    setExported('')
    try {
      const r = await window.hub.invoke('cc:exportRoom', { roomId: room.id })
      if (r.ok && r.path) setExported(r.path)
      else if (!r.cancelled) setError(r.error ?? '내보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error).message).replace(/^.*Error: /, ''))
    }
  }

  // one piece per group: a new room shows the first three and folds the rest, a saved room puts them in tabs
  const basicPart = (
    <>
      <label className="cc-field">
        <span>방 이름</span>
        <input
          className="cx-input"
          value={name}
          maxLength={60}
          placeholder="예: 내 블로그 프로젝트"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="cc-field">
        <span>작업 폴더 ({ENGINE_SPEAKER[engine].name} 가 이 폴더 안에서 일해요)</span>
        <div className="cc-folder-row">
          <input className="cx-input" value={cwd} readOnly placeholder="폴더를 골라 주세요" title={cwd} />
          <button className="cx-btn" onClick={() => void pick()}>
            폴더 고르기…
          </button>
        </div>
        {room && cwd !== room.cwd && <p className="cx-hint">폴더를 바꾸면 이 방의 대화는 새로 시작돼요.</p>}
      </div>
    </>
  )
  const sectionPart = sections.length > 0 && (
  <label className="cc-field">
    <span>섹션 (방 목록에서 묶어 보일 곳)</span>
    <select
      className="cx-select"
      value={sectionOk ? sectionId : ''}
      onChange={(e) => setSectionId(e.target.value)}
    >
      <option value="">섹션 없음</option>
      {sections.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  </label>
)
  const modelPart = (
    <div className="cc-room-pane cc-room-model">
      <ModelFields engine={engine} value={mv} onChange={setMv} />
      {codex && mv.effort === 'minimal' && (
        <p className="cx-hint">'최소'는 일부 모델에서만 돼요. 실패하면 '낮음'으로 바꿔 주세요.</p>
      )}
    </div>
  )
  const permPart = (
    <div className="cc-field">
      <span>권한 단계</span>
      {perms.map((p) => (
        <label key={p} className={`cc-perm-opt${permission === p ? ' on' : ''}`}>
          <input type="radio" name="cc-perm" checked={permission === p} onChange={() => changePermission(p)} />
          <span>
            <b>{permOption(engine, p)}</b>
            <small>{permHelp(engine, p)}</small>
            {codex && p === 'edit' && (
              <small className="cc-perm-note">
                Windows에서는 Codex 안전장치가 준비되지 않으면 읽기 전용으로 동작할 수 있어요.
              </small>
            )}
            {agy && p === 'edit' && (
              <small className="cc-perm-note">
                아직 확인되지 않은 기능이에요. 수정이 거절되면 터미널에서 agy 로 직접 작업해 주세요.
              </small>
            )}
          </span>
        </label>
      ))}
    </div>
  )
  const planPart = (
    <div className="cc-field">
      {engine === 'claude' ? (
        <label className={`cc-perm-opt cc-plan-opt${planFirst && permission !== 'read' ? ' on' : ''}`}>
          <input
            type="checkbox"
            checked={planFirst && permission !== 'read'}
            disabled={permission === 'read'}
            onChange={(e) => setPlanFirst(e.target.checked)}
          />
          <span>
            <b>계획 먼저 받기</b>
            <small>
              보낸 요청마다 Claude 가 파일을 바꾸기 전에 계획부터 보여 줘요. [이대로 진행]을 눌러야 시작하고, 그
              뒤에도 위에서 고른 권한 단계대로 물어봐요. (예약 실행 · 비교 보내기 · AI 회의에는 적용되지 않아요)
            </small>
            {permission === 'read' && <small className="cc-perm-note">읽기만 하는 방은 바꾸는 것이 없어서 쓸 수 없어요.</small>}
          </span>
        </label>
      ) : (
        <small className="cc-perm-note cc-plan-na">
          "계획 먼저 받기"는 Claude Code 방에서만 쓸 수 있어요. (이 AI 는 실행 중에 계획 확인을 기다릴 수 없어요)
        </small>
      )}
    </div>
  )
  const collabPart = !room?.teamId && (
    <RoomOptions engine={engine} permission={permission} value={options} patch={patch}
      folderChanged={folderChanged} reread={reread} />
  )
  const morePart = (
    <>
      {engine === 'claude' ? (
        <>
          <SaverOptions engine={engine} concise={concise} trimOutput={trimOutput} onConcise={setConcise} onTrimOutput={setTrimOutput} />
          {supportsOptions && (
            <label className={`cc-perm-opt${options.cacheWarnOff ? '' : ' on'}`}>
              <input type="checkbox" checked={!options.cacheWarnOff} onChange={(e) => patch({ cacheWarnOff: !e.target.checked })} />
              <span><b>캐시 만료 전 안내</b><small>긴 대화를 쉬는 동안 캐시가 만료되기 전에 알려 줘요.</small></span>
            </label>
          )}
        </>
      ) : (
        <p className="cx-hint">간결 답변, 긴 명령 결과 줄이기, 캐시 만료 전 안내와 승인 규칙은 Claude Code 전용이에요.</p>
      )}
      {supportsOptions && (
        <p className="cx-hint cc-common-link">
          {commonLinkText(helperWords()('commonLinkWord'))}{' '}
          <button type="button" ref={commonBtn} className="cx-btn cx-small" title={COMMON_LINK_TIP} onClick={openCommon}>
            {COMMON_LINK_OPEN}
          </button>
        </p>
      )}
      {/* 지침 파일 무게 · 승인 규칙: one line each, opened in place (the permission chip opens the rules too) */}
      {room && weight && (
        <Fold
          id="cc-fold-weight"
          label={weightFoldLabel(weight.totalTokens)}
          warn={weight.over ? weightFoldOver(weight.warnTokens) : undefined}
          tip={WEIGHT_FOLD_TIP}
          startOpen={weight.over}
        >
          <InstructionWeightView room={room} cwdChanged={cwd !== room.cwd} />
        </Fold>
      )}

      {room && supportsOptions && (unity.s?.autoCheck || engine === 'claude') && (
        <div className="cc-room-instant">
          <b>별도 관리</b> 아래 항목은 즉시 적용되며 취소해도 유지돼요.
        </div>
      )}
      {room && supportsOptions && <UnityRoomCheckOption check={unity} />}
      {room && engine === 'claude' && (
        <Fold id="cc-fold-rules" label={rulesFoldLabel(ruleCount)} tip={RULES_FOLD_TIP}>
          <RulesEditor room={room} />
        </Fold>
      )}
    </>
  )
  const templatePart = !room?.teamId && <RoomTemplates engine={engine} isNew={!room} brief={!room && !detail} current={templateNow} onPick={pickTemplate} defaultAction={defaultAction} />
  const panes: { id: RoomTab; label: string; node: React.ReactNode }[] = [
    { id: 'basic', label: '기본 정보', node: <>{basicPart}{sectionPart}{templatePart}</> },
    { id: 'model', label: '모델·권한', node: <>{modelPart}{permPart}{planPart}</> },
    ...(collabPart ? [{ id: 'collab' as const, label: 'AI 협업', node: collabPart }] : []),
    { id: 'more', label: '추가 설정', node: morePart }
  ]
  /** [모델을 정해 주세요]: show the model fields and put the focus there */
  const goModel = (): void => {
    if (room) setTab('model')
    else setDetail(true)
    setTimeout(() => {
      // the typed-id box sits after the picker button, so ask for it first
      const f =
        body.current?.querySelector<HTMLElement>('.cc-room-model input.cx-input') ??
        body.current?.querySelector<HTMLElement>('.cc-room-model button')
      f?.focus({ preventScroll: true })
      f?.scrollIntoView({ block: 'center' })
    })
  }
  const moveTab = (e: React.KeyboardEvent): void => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const next = panes[(panes.findIndex((p) => p.id === tab) + by + panes.length) % panes.length].id
    setTab(next)
    document.getElementById('cc-roomtab-' + next)?.focus()
  }
  // what the folded 세부 설정 of a new room holds right now (내 새 방 기본값 or a template may have switched things on)
  const detailNow = [
    modelChip({ engine, model: mv.model, modelSlug: mv.modelSlug } as CcRoom),
    mv.effort !== 'default' && `추론 ${EFFORT_SHORT[mv.effort]}`,
    engine === 'claude' && planFirst && permission !== 'read' && '계획 먼저',
    engine === 'claude' && concise && '간결 답변',
    engine === 'claude' && trimOutput && '긴 결과 줄이기',
    !!options.helpers?.length &&
      `도우미 ${options.helpers.map(helperName).join('·')}${options.delegate === 'edit' ? ` (${helperWords()('delegateEdit')})` : ''}`,
    engine === 'claude' && options.quotaNote && !options.helpers?.length && '잔여량 안내',
    !agy && options.reviewMode === 'on' && '자동 검토',
    !agy && options.reviewMode === 'off' && '자동 검토 안 함',
    engine === 'claude' && options.cacheWarnOff && '캐시 만료 안내 끔',
    sectionOk && sectionId && `섹션 ${sections.find((s) => s.id === sectionId)?.name ?? ''}`
  ].filter(Boolean).join(' · ')

  return (
    <div className={`cx-backdrop${away ? ' cc-away' : ''}`} aria-hidden={away || undefined} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`cx-modal cc-dialog cc-room-dialog${room ? ' tabbed' : ''}`} role="dialog" aria-label={room ? '방 설정' : '새 방 만들기'}>
        <div className="cx-head">
          <h2>
            {room ? '방 설정' : '새 방 만들기'} · {ENGINE_NAME[engine]}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        {room && (
          <div className="cc-room-tabs" role="tablist" aria-label="방 설정" onKeyDown={moveTab}>
            {panes.map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                id={'cc-roomtab-' + p.id}
                aria-selected={tab === p.id}
                aria-controls={'cc-room-' + p.id}
                tabIndex={tab === p.id ? 0 : -1}
                className={tab === p.id ? 'on' : ''}
                onClick={() => setTab(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        <div className="cc-dialog-body" ref={body}>
          {room ? (
            // all four stay mounted: what was changed in one tab is kept (and saved) while another is shown
            panes.map((p) => (
              <div key={p.id} id={'cc-room-' + p.id} role="tabpanel" aria-labelledby={'cc-roomtab-' + p.id} className="cc-room-pane" hidden={tab !== p.id}>
                {p.node}
              </div>
            ))
          ) : (
            <>
              {basicPart}
              {/* above the permission: a template sets that too */}
              {templatePart}
              {permPart}
              <button type="button" className="cc-fold-head" aria-expanded={detail} aria-controls="cc-room-detail" onClick={() => setDetail((v) => !v)}>
                <Ic icon={detail ? ChevronDown : ChevronRight} size="xs" />
                <span className="cc-fold-label" title={detailNow}>
                  <b>세부 설정</b> <span className="cc-dim">{detailNow}</span>
                </span>
              </button>
              <div id="cc-room-detail" className="cc-room-pane" hidden={!detail}>
                {sectionPart}
                {modelPart}
                {planPart}
                {collabPart}
                {morePart}
              </div>
            </>
          )}
        </div>
        {room && permission !== room.permission && (
          // a template picked in 기본 정보 changes it out of sight
          <p role="status" className="cx-hint cc-room-note">
            저장하면 권한이 '{permOption(engine, room.permission)}'에서 <b>'{permOption(engine, permission)}'</b>(으)로 바뀌어요.
          </p>
        )}
        {exported && <p role="status" className="cx-hint cc-room-note">Markdown 파일로 저장했어요: {exported}</p>}
        {error && <p role="alert" className="cx-warn cc-room-error">{error}</p>}
        <div className="cc-dialog-foot">
          {room && (
            <button className="cx-btn danger" disabled={busy} onClick={() => void remove()}>
              {trashText(trash.list, 'moveButton')}
            </button>
          )}
          {room && (
            <button className="cx-btn" title="이 방의 대화를 .md 파일로 저장해요" onClick={() => void exportMd()}>
              Markdown으로 내보내기
            </button>
          )}
          <span style={{ flex: 1 }} />
          {!modelOk && (
            <button className="cx-btn cc-room-fix" onClick={goModel}>
              모델을 정해 주세요
            </button>
          )}
          <button className="cx-btn" onClick={onClose}>
            취소
          </button>
          <button className="cx-btn primary" disabled={busy || !name.trim() || !cwd || !modelOk} onClick={() => void save()}>
            {room ? '저장' : '만들기'}
          </button>
        </div>
      </div>
    </div>
  )
}

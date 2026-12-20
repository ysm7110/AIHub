// [cc] 방 설정 → AI 협업 (Claude Code · Codex rooms, the same look): 도우미 칩, 맡기는 정도, 잔여량 안내 (Claude), 자동
// 교차 검토. Only the draft is changed here; the room dialog saves it (cc:createRoom / cc:updateRoom roomOptions).
// Words: config/subagents.default.json "text" and config/review.default.json "text" (helperWords.ts).
import { useEffect, useState } from 'react'
import {
  CC_REVIEW_MODES, helpersOfEngine, type CcEngine, type CcHelper, type CcPermission,
  type CcReviewMode, type CcReviewSettings, type CcRoomInput
} from '../../shared/ipc'
import { REVIEW_ROOM_TITLE, reviewModeLabel, reviewRoomHelp } from './labels'
import { helperName, helperWords } from './helperWords'
import { useCc } from './store'

export type OptionDraft = NonNullable<CcRoomInput['roomOptions']>

interface Props {
  engine: CcEngine
  permission: CcPermission
  value: OptionDraft
  patch: (change: OptionDraft) => void
  folderChanged: boolean
  reread: number
}

/** Read the common default for display only. Changes are committed by the parent room save. */
export function RoomOptions({ engine, permission, value, patch, folderChanged, reread }: Props): React.JSX.Element {
  const [common, setCommon] = useState<CcReviewSettings>()
  // Antigravity on / off from the store (settings antigravity.enabled). cc:subagentStatus is not asked here: it runs
  // the CLIs' MCP lists, too heavy for opening a dialog. So the words are the default file's (helperWords.ts).
  const agyOn = useCc().agyEnabled
  useEffect(() => {
    if (engine === 'antigravity') return
    let alive = true
    void window.hub.invoke('cc:reviewSettings').then(
      (s) => { if (alive) setCommon(s) },
      () => { if (alive) setCommon(undefined) }
    )
    return () => { alive = false }
  }, [engine, reread])
  const w = helperWords()
  const agyRoom = engine === 'antigravity'

  const mode = value.reviewMode ?? 'auto'
  const enabled = mode === 'on' || (mode === 'auto' && !!common?.enabled)
  const plan = engine === 'claude' ? enabled && (mode === 'on' || !!common?.planReview) : undefined
  const choices = helpersOfEngine(engine)
  const helpers = value.helpers ?? []
  const toggle = (h: CcHelper): void => {
    const next = helpers.includes(h) ? helpers.filter((x) => x !== h) : choices.filter((x) => x === h || helpers.includes(x))
    patch({ helpers: next, ...(next.some((x) => x !== 'antigravity') ? {} : { delegate: 'advice' }) })
  }
  const showDelegate = helpers.some((h) => h !== 'antigravity')
  const canEdit = permission === 'edit'
  const delegate = value.delegate === 'edit' && canEdit ? 'edit' : 'advice'
  // a room with helpers gets the 잔여량 안내 anyway (main): shown on and fixed then
  const quotaFixed = helpers.length > 0

  return (
    <>
      <div className="cc-room-option cc-helpers">
        <div className="cc-helpers-row" role="group" aria-label={w('helpersTitle')}>
          <b>{w('helpersTitle')}</b>
          <span className="cc-helper-chips">
            {choices.map((h) => {
              const on = helpers.includes(h)
              const agy = h === 'antigravity'
              // a chosen Antigravity stays switchable off while Antigravity is off; only turning it on is blocked
              const blocked = folderChanged || (agy && !agyOn && !on)
              return (
                <span key={h} className={`cc-helper-item${agy && !agyOn ? ' dim' : ''}`}>
                  <button
                    type="button"
                    className={`cc-helper-chip${on ? ' on' : ''}`}
                    aria-pressed={on}
                    disabled={blocked}
                    title={agy && !agyOn ? w('agyOff') : undefined}
                    onClick={() => toggle(h)}
                  >
                    {helperName(h)}
                  </button>
                  {agy && <small className="cc-helper-ro">{w('agyReadOnly')}</small>}
                </span>
              )
            })}
          </span>
        </div>
        {choices.includes('antigravity') && !agyOn && <small>{w('agyOff')}</small>}
        {folderChanged && <p className="cx-warn">{w('folderReset')}</p>}
        {showDelegate && !folderChanged && (
          <>
            <div className="cc-helpers-row" role="group" aria-label={w('delegateTitle')}>
              <b>{w('delegateTitle')}</b>
              <span className="cx-seg cc-delegate">
                <button type="button" className={delegate === 'advice' ? 'on' : ''} aria-pressed={delegate === 'advice'}
                  onClick={() => patch({ delegate: 'advice' })}>
                  {w('delegateAdvice')}
                </button>
                <button type="button" className={delegate === 'edit' ? 'on' : ''} aria-pressed={delegate === 'edit'}
                  disabled={!canEdit} title={canEdit ? undefined : w('delegateEditOff')}
                  onClick={() => patch({ delegate: 'edit' })}>
                  {w('delegateEdit')}
                </button>
              </span>
            </div>
            {!canEdit && <small>{w('delegateEditOff')}</small>}
          </>
        )}
        {engine === 'claude' && (
          <label className="cc-helper-quota">
            <input
              type="checkbox"
              checked={quotaFixed || !!value.quotaNote}
              disabled={quotaFixed}
              onChange={(e) => patch({ quotaNote: e.target.checked })}
            />
            <span>{w('quotaNote')}</span>
          </label>
        )}
        <small>{w('sendNote')}{agyRoom && w('agyRoomNote') ? ` ${w('agyRoomNote')}` : ''}</small>
      </div>
      {!agyRoom && (
      <div className="cc-room-option">
        <label>
          <b>{REVIEW_ROOM_TITLE}</b>
          <select className="cx-select" value={mode} onChange={(e) => patch({ reviewMode: e.target.value as CcReviewMode })}>
            {CC_REVIEW_MODES.map((key) => (
              <option key={key} value={key}>{reviewModeLabel(key, common?.enabled)}</option>
            ))}
          </select>
        </label>
        <p className="cx-hint">
          {reviewRoomHelp(engine === 'claude' ? 'Codex' : 'Claude')}
          {common?.text?.separate ? ` ${common.text.separate}` : ''}
        </p>
        {common && (
          <small>저장 후 {enabled ? `변경 파일 검토${plan ? ' · 계획 검토' : ''} (최대 ${common.timeoutMin}분)` : '자동 검토 안 함'}</small>
        )}
      </div>
      )}
    </>
  )
}

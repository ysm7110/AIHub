import { useEffect, useState } from 'react'
import {
  CC_COLLAB_MODES, CC_REVIEW_MODES, type CcCollabMode, type CcEngine, type CcPermission,
  type CcReviewMode, type CcReviewSettings, type CcRoomInput
} from '../../shared/ipc'
import {
  COLLAB_MODE_LABEL, COLLAB_QUOTA_NOTE, COLLAB_ROOM_HELP,
  COLLAB_ROOM_TITLE, QUOTA_MODE_LABEL, QUOTA_ROOM_HELP, QUOTA_ROOM_TITLE,
  REVIEW_ROOM_TITLE, reviewModeLabel, reviewRoomHelp
} from './labels'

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
  useEffect(() => {
    if (engine === 'antigravity') return
    let alive = true
    void window.hub.invoke('cc:reviewSettings').then(
      (s) => { if (alive) setCommon(s) },
      () => { if (alive) setCommon(undefined) }
    )
    return () => { alive = false }
  }, [engine, reread])
  if (engine === 'antigravity') {
    return (
      <p className="cx-hint">
        Antigravity 방에서는 다른 AI에 작업을 맡기는 권한과 자동 교차 검토를 설정할 수 없어요.
        자동 교차 검토는 Claude Code와 Codex 방에서 지원해요.
      </p>
    )
  }
  const mode = value.reviewMode ?? 'auto'
  const enabled = mode === 'on' || (mode === 'auto' && !!common?.enabled)
  const plan = engine === 'claude' ? enabled && (mode === 'on' || !!common?.planReview) : undefined
  return (
    <>
      {engine === 'codex' ? (
        <div className="cc-room-option">
          <label>
            <b>{COLLAB_ROOM_TITLE}</b>
            <select className="cx-select" value={value.collab ?? 'off'} disabled={folderChanged}
              onChange={(e) => patch({ collab: e.target.value as CcCollabMode })}>
              {CC_COLLAB_MODES.map((key) => (
                <option key={key} value={key} disabled={key === 'dev' && permission !== 'edit'}>
                  {key === 'dev' ? '개발 맡기기 (폴더 내 수정)' : COLLAB_MODE_LABEL[key]}
                </option>
              ))}
            </select>
          </label>
          {folderChanged ? (
            <p className="cx-warn">폴더를 바꾸면 Claude 협업이 꺼져요. 저장 후 새 폴더에서 다시 허용해 주세요.</p>
          ) : permission !== 'edit' && <p className="cx-hint">개발을 맡기려면 위에서 작업 폴더 수정 권한을 선택해 주세요.</p>}
          <p className="cx-hint">{COLLAB_ROOM_HELP} {COLLAB_QUOTA_NOTE}</p>
        </div>
      ) : (
        <div className="cc-room-option">
          <label>
            <b>{QUOTA_ROOM_TITLE}</b>
            <select className="cx-select" value={value.collab ?? 'off'}
              onChange={(e) => patch({ collab: e.target.value === 'on' ? 'on' : 'off' })}>
              <option value="off">{QUOTA_MODE_LABEL.off}</option>
              <option value="on">{QUOTA_MODE_LABEL.on}</option>
            </select>
          </label>
          <p className="cx-hint">{QUOTA_ROOM_HELP}</p>
        </div>
      )}
      <div className="cc-room-option">
        <label>
          <b>{REVIEW_ROOM_TITLE}</b>
          <select className="cx-select" value={mode} onChange={(e) => patch({ reviewMode: e.target.value as CcReviewMode })}>
            {CC_REVIEW_MODES.map((key) => (
              <option key={key} value={key}>{reviewModeLabel(key, common?.enabled)}</option>
            ))}
          </select>
        </label>
        <p className="cx-hint">{reviewRoomHelp(engine === 'claude' ? 'Codex' : 'Claude')}</p>
        {common && (
          <small>저장 후 {enabled ? `변경 파일 검토${plan ? ' · 계획 검토' : ''} (최대 ${common.timeoutMin}분)` : '자동 검토 안 함'}</small>
        )}
      </div>
    </>
  )
}

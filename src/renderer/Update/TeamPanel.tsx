// [update] 설치 파일 방식(팀원용) 앱의 "앱 업데이트" 창. 문구는 config/app-update.default.json.
// 커밋·소스 폴더·폴더 바꾸기·단계·로그는 없다. 화면은 "확인"과 "페이지 열기"만 요청하고 주소·버전은 보내지 않는다(main 이 정한다).
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { UpdateStatus } from '../../shared/ipc'
import texts from '../../../config/app-update.default.json'

export function TeamPanel({ st }: { st: UpdateStatus }): React.JSX.Element {
  const [checking, setChecking] = useState(false)
  const [note, setNote] = useState('')
  const rel = st.release
  const busyCheck = checking || st.kind === 'checking'

  const check = async (): Promise<void> => {
    setChecking(true)
    setNote('')
    try {
      await window.hub.invoke('update:check')
    } finally {
      setChecking(false)
    }
  }
  const open = async (): Promise<void> => {
    setNote('')
    const r = await window.hub.invoke('update:openRelease')
    if (!r.ok) setNote(r.message)
  }
  const problem = st.openError || note

  return (
    <div className="up-body">
      <section className="up-card">
        <div className="up-kv">
          <span>지금 보는 앱</span>
          <b>{texts.appLabel.replace('{version}', st.build.version)}</b>
        </div>
        {st.build.releaseTest && <div className="cx-warn">{texts.testRepoHint}</div>}
      </section>

      {rel ? (
        <section className="up-card">
          <div className="up-title">{texts.newVersion.replace('{version}', rel.version)}</div>
          <div className="cx-hint">{texts.notesTitle}</div>
          <pre className="up-notes" aria-label={texts.notesTitle}>
            {rel.notes || texts.noNotes}
          </pre>
          <p className="up-guide">{texts.installGuide}</p>
          <div className="cx-hint">{texts.smartScreenGuide}</div>
          <div className="cx-hint">{texts.backupNote}</div>
        </section>
      ) : (
        <TeamStatus st={st} />
      )}

      <div className="up-row up-actions">
        {rel && problem && <div className="cx-warn up-problem">{problem}</div>}
        {rel && (
          <button className="cx-btn primary" disabled={st.opening} onClick={() => void open()}>
            {st.opening ? texts.openingButton : st.openError ? texts.retryButton : texts.openButton}
          </button>
        )}
        <button className="cx-btn" disabled={busyCheck} onClick={() => void check()}>
          <RefreshCw size={14} strokeWidth={1.75} className={busyCheck ? 'up-spin' : ''} aria-hidden />
          {!rel && st.kind === 'unavailable' ? texts.recheckButton : texts.checkButton}
        </button>
        {st.checkedAt && <span className="cx-hint">마지막 확인 {new Date(st.checkedAt).toLocaleTimeString('ko-KR')}</span>}
      </div>
    </div>
  )
}

function TeamStatus({ st }: { st: UpdateStatus }): React.JSX.Element {
  if (st.kind === 'latest') return <div className="cx-ok">{texts.latest}</div>
  if (st.kind === 'checking') return <div className="cx-hint">{texts.checking}</div>
  if (st.kind === 'unavailable') {
    return (
      <div className="cx-warn">
        {texts.checkFailed}
        {st.reason && <div className="cx-hint">{st.reason}</div>}
      </div>
    )
  }
  return <div className="cx-hint">{texts.unchecked}</div>
}

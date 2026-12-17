// [update] Always-visible version mark at the right end of the tab bar. Click = update panel.
import { useState } from 'react'
import { CircleArrowUp, Wrench } from 'lucide-react'
import { Modal } from '../Settings/Modal'
import { UpdatePanel } from './UpdatePanel'
import { shortDate, useUpdateStatus } from './useUpdate'
import './update.css'

export function UpdateBadge(): React.JSX.Element | null {
  const st = useUpdateStatus()
  const [open, setOpen] = useState(false)
  if (!st) return null

  const { build } = st
  const team = build.mode === 'team' // installer method: version only (no commit, no dev look)
  const installed = build.packaged || team
  const hash = build.shortCommit || '알 수 없음'
  const hasNew = st.kind === 'new-commits' || st.kind === 'rebuild-needed' || st.kind === 'new-release'
  const running = st.run.phase === 'running'
  const tip = team
    ? [`설치된 앱 v${build.version}`, st.release ? `새 버전 ${st.release.version}이 있어요` : '', '클릭: 업데이트 확인'].filter(Boolean).join('\n')
    : [
    build.packaged ? `설치된 앱 v${build.version}` : '개발 모드 (소스에서 바로 실행 중)',
    build.shortCommit ? `만들어진 커밋: ${build.shortCommit}${build.commitDate ? ` (${shortDate(build.commitDate)})` : ''}${build.dirty ? ' · 저장 안 한 변경 포함' : ''}` : '커밋 정보 없음',
    st.kind === 'new-commits' ? 'GitHub 에 새 커밋이 있어요' : st.kind === 'rebuild-needed' ? '소스는 최신이에요. 앱을 다시 만들어야 해요' : '',
    '클릭: 업데이트 확인'
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <>
      <button
        className={`up-badge${installed ? '' : ' dev'}${hasNew ? ' has-new' : ''}`}
        onClick={() => setOpen(true)}
        title={tip}
        data-testid="version-badge"
      >
        {installed ? null : <Wrench size={12} strokeWidth={1.75} aria-hidden />}
        <span className="up-badge-text">
          {installed ? `v${build.version}` : '개발 모드'}
          {/* the commit part is dropped on a narrow tab bar (styles.css .tabbar.compact) */}
          {!team && <span className="up-badge-hash"> · {hash}</span>}
        </span>
        {running ? (
          <span className="up-new">진행 중</span>
        ) : hasNew ? (
          <>
            <CircleArrowUp size={13} strokeWidth={1.75} aria-hidden />
            <span className="up-new">새 버전</span>
          </>
        ) : null}
      </button>
      {open && (
        <Modal title="앱 업데이트" onClose={() => setOpen(false)}>
          <UpdatePanel />
        </Modal>
      )}
    </>
  )
}

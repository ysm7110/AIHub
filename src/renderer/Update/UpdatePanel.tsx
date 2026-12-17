// [update] Update panel: where this app came from, what GitHub has, and the one-button update with live progress.
import { useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, CircleDashed, CircleX, Loader, RefreshCw, SkipForward } from 'lucide-react'
import type { UpdateStatus, UpdateStepState } from '../../shared/ipc'
import { TeamPanel } from './TeamPanel'
import { resetLogView, shortDate, useUpdateLog, useUpdateStatus } from './useUpdate'

const STEP_ICON: Record<UpdateStepState, React.JSX.Element> = {
  todo: <CircleDashed size={14} strokeWidth={1.75} aria-hidden />,
  running: <Loader size={14} strokeWidth={1.75} className="up-spin" aria-hidden />,
  done: <CircleCheck size={14} strokeWidth={1.75} aria-hidden />,
  skipped: <SkipForward size={14} strokeWidth={1.75} aria-hidden />,
  failed: <CircleX size={14} strokeWidth={1.75} aria-hidden />
}
const STEP_STATE_LABEL: Record<UpdateStepState, string> = { todo: '대기', running: '진행 중', done: '완료', skipped: '건너뜀', failed: '실패' }

type Ask = null | 'update' | 'install' | { busy: string[] }

/** Which panel is decided by the build (build.mode), not by guessing. */
export function UpdatePanel(): React.JSX.Element {
  const st = useUpdateStatus()
  if (!st) return <div className="up-body">불러오는 중…</div>
  if (st.build.mode === 'team') return <TeamPanel st={st} />
  return <SourcePanel st={st} />
}

function SourcePanel({ st }: { st: UpdateStatus }): React.JSX.Element {
  const log = useUpdateLog()
  const [ask, setAsk] = useState<Ask>(null)
  const [note, setNote] = useState('')
  const [checking, setChecking] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [log.length])

  const { build, run } = st
  const running = run.phase === 'running'
  const canUpdate = !running && (st.kind === 'new-commits' || (build.packaged && st.kind === 'rebuild-needed'))
  const showRun = run.phase !== 'idle'
  const busyAsk = ask !== null && typeof ask === 'object' ? ask : null

  const check = async (): Promise<void> => {
    setChecking(true)
    setNote('')
    try {
      await window.hub.invoke('update:check')
    } finally {
      setChecking(false)
    }
  }
  const start = async (): Promise<void> => {
    setAsk(null)
    setNote('')
    resetLogView()
    const r = await window.hub.invoke('update:run')
    if (!r.ok) setNote(r.message)
  }
  const install = async (force: boolean): Promise<void> => {
    setNote('')
    const r = await window.hub.invoke('update:installAndQuit', { force })
    if (r.ok) return
    if (r.busy) setAsk({ busy: r.busy.labels })
    else {
      setAsk(null)
      setNote(r.message)
    }
  }
  const pick = async (): Promise<void> => {
    const r = await window.hub.invoke('update:pickSourceDir')
    setNote(r.ok ? '' : r.message)
  }

  return (
    <div className="up-body">
      <section className="up-card">
        <div className="up-kv">
          <span>지금 보는 앱</span>
          <b>{build.packaged ? `설치된 앱 v${build.version}` : '개발 모드 (소스에서 바로 실행)'}</b>
          <span>만들어진 커밋</span>
          <b className="up-mono">
            {build.shortCommit || '알 수 없음'}
            {build.commitDate && <em> · {shortDate(build.commitDate)}</em>}
            {build.dirty && <em> · 저장 안 한 변경 포함</em>}
          </b>
          <span>소스 폴더</span>
          <b className="up-mono up-path">{st.sourceDir || '(없음)'}</b>
        </div>
        <div className="up-row">
          <button className="cx-btn cx-small" disabled={running} onClick={() => void pick()}>
            폴더 바꾸기
          </button>
          {st.sourceDirCustom && (
            <button className="cx-btn cx-small" disabled={running} onClick={() => void window.hub.invoke('update:resetSourceDir')}>
              기본 폴더로
            </button>
          )}
          <span className="cx-hint">{st.sourceDirCustom ? '내가 고른 폴더' : '이 앱을 만들 때 쓴 폴더'}</span>
        </div>
      </section>

      <StatusBlock st={st} />

      {st.kind === 'new-commits' && (
        <section className="up-card">
          <div className="up-title">GitHub 의 새 커밋 {st.behind}개</div>
          <ul className="up-commits">
            {st.commits.map((c) => (
              <li key={c.hash}>
                <code>{c.hash}</code> {c.subject}
              </li>
            ))}
            {st.behind > st.commits.length && <li className="cx-hint">… 외 {st.behind - st.commits.length}개</li>}
          </ul>
          {st.ahead > 0 && <div className="cx-warn">이 PC에만 있는 커밋이 {st.ahead}개 있어요. 그래서 자동 업데이트는 멈출 수 있어요.</div>}
        </section>
      )}

      <div className="up-row">
        <button className="cx-btn" disabled={running || checking || st.kind === 'checking'} onClick={() => void check()}>
          <RefreshCw size={14} strokeWidth={1.75} className={checking || st.kind === 'checking' ? 'up-spin' : ''} aria-hidden />
          지금 확인
        </button>
        <button className="cx-btn primary" disabled={!canUpdate} onClick={() => setAsk('update')}>
          {build.packaged ? (st.kind === 'rebuild-needed' ? '다시 만들어 업데이트' : '업데이트') : '새 코드 받기'}
        </button>
        {st.checkedAt && <span className="cx-hint">마지막 확인 {new Date(st.checkedAt).toLocaleTimeString('ko-KR')}</span>}
      </div>

      {ask === 'update' && (
        <section className="up-card up-confirm">
          <div className="up-title">업데이트를 시작할까요?</div>
          <p>
            {build.packaged
              ? '소스 폴더에서 새 코드를 받고(git pull), 필요하면 부품을 설치한 뒤(npm install), 새 설치 파일을 만들어요(npm run dist). 몇 분 걸릴 수 있어요. 지금 쓰는 앱은 설치 파일을 직접 실행하기 전까지 그대로예요.'
              : '소스 폴더에서 새 코드를 받고(git pull), 필요하면 부품을 설치해요(npm install). 끝나면 dev.bat 을 다시 실행해 주세요.'}
          </p>
          {build.packaged && <p className="cx-hint">참고: 소스 폴더에 저장 안 한 변경이 있으면 그 내용도 새 설치 파일에 들어가요.</p>}
          <div className="up-row">
            <button className="cx-btn primary" onClick={() => void start()}>
              시작
            </button>
            <button className="cx-btn" onClick={() => setAsk(null)}>
              취소
            </button>
          </div>
        </section>
      )}

      {note && <div className="cx-warn">{note}</div>}

      {showRun && (
        <section className="up-card">
          <div className="up-title">진행 상황</div>
          <ol className="up-steps">
            {run.steps.map((s) => (
              <li key={s.id} className={`up-step ${s.state}`}>
                {STEP_ICON[s.state]}
                <span>{s.label}</span>
                <em>{STEP_STATE_LABEL[s.state]}</em>
              </li>
            ))}
          </ol>
          {run.message && (
            <div className={run.phase === 'failed' || run.phase === 'blocked' ? 'cx-warn' : run.phase === 'done' ? 'cx-ok' : 'cx-hint'}>
              {run.phase === 'blocked' && <b>멈췄어요 (아무것도 바뀌지 않았어요). </b>}
              {run.phase === 'failed' && <b>실패했어요. </b>}
              {run.message}
            </div>
          )}
          {running && (
            <div className="up-row">
              <button className="cx-btn danger cx-small" onClick={() => void window.hub.invoke('update:cancel')}>
                중단
              </button>
            </div>
          )}
          <pre className="up-log" ref={logRef} aria-label="진행 로그">
            {log.length ? log.join('\n') : '(아직 로그가 없어요)'}
          </pre>
          {run.phase === 'done' && run.readyToInstall && ask === null && (
            <div className="up-row">
              <button className="cx-btn primary" onClick={() => setAsk('install')}>
                새 설치 파일 실행하고 앱 종료…
              </button>
            </div>
          )}
        </section>
      )}

      {ask === 'install' && (
        <section className="up-card up-confirm">
          <div className="up-title">설치 파일을 실행하고 AI Hub 를 종료할까요?</div>
          <p>설치 프로그램이 열리고 이 앱은 바로 꺼져요. 설치가 끝나면 AI Hub 를 다시 켜 주세요.</p>
          <div className="up-row">
            <button className="cx-btn primary" onClick={() => void install(false)}>
              실행하고 종료
            </button>
            <button className="cx-btn" onClick={() => setAsk(null)}>
              나중에
            </button>
          </div>
        </section>
      )}
      {busyAsk && (
        <section className="up-card up-confirm danger">
          <div className="up-title">
            <CircleAlert size={14} strokeWidth={1.75} aria-hidden /> 아직 AI 작업이 진행 중이에요
          </div>
          <ul className="up-commits">
            {busyAsk.busy.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <p>지금 종료하면 이 작업이 끊겨요. 그래도 종료할까요?</p>
          <div className="up-row">
            <button className="cx-btn danger" onClick={() => void install(true)}>
              그래도 종료
            </button>
            <button className="cx-btn" onClick={() => setAsk(null)}>
              기다릴게요
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

function StatusBlock({ st }: { st: UpdateStatus }): React.JSX.Element {
  let cls = 'cx-hint'
  let text = ''
  switch (st.kind) {
    case 'unchecked':
      text = '아직 확인하지 않았어요. "지금 확인"을 눌러 보세요.'
      break
    case 'checking':
      text = 'GitHub 에서 새 소식을 확인하는 중…'
      break
    case 'latest':
      cls = 'cx-ok'
      text = st.build.packaged ? '최신이에요. 이 앱은 소스 폴더의 최신 코드로 만들어졌어요.' : '최신이에요. GitHub 에 새 커밋이 없어요.'
      break
    case 'new-commits':
      cls = 'cx-warn'
      text = st.build.packaged
        ? 'GitHub 에 새 커밋이 있어요. 업데이트하면 새 설치 파일을 만들어요.'
        : 'GitHub 에 새 커밋이 있어요. "새 코드 받기"를 누르면 소스 폴더를 최신으로 만들어요.'
      break
    case 'rebuild-needed':
      cls = 'cx-warn'
      text = `소스 폴더(${st.headShort})는 최신인데, 설치된 앱은 예전 빌드예요(${st.build.shortCommit || '커밋 정보 없음'}). 새 코드를 받을 필요 없이 다시 만들기만 하면 돼요.`
      break
    case 'unavailable':
      cls = 'cx-warn'
      text = `확인할 수 없어요. ${st.reason}`
      break
  }
  return <div className={cls}>{text}</div>
}

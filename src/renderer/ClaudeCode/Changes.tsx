// [cc] "바뀐 파일 N개 (+a −b)" under a finished run's progress log: folded file list, per-file diff (fetched from
// main: cc:runDiff) and revert buttons (cc:revert; main shows the confirmation dialog and blocks while running):
// per file, "↩ 이 답변 전으로" (every file of this run) and, on older runs, "↩ 여기까지 되돌리기" (this run and all
// later runs of the room). What was reverted is reported in the chat by main (system line with 되돌리기 취소).
import { memo, useState } from 'react'
import { ChevronRight, Undo2 } from 'lucide-react'
import { Ic } from './icons'
import type { CcChangeStatus, CcFileChange, CcRunChanges } from '../../shared/ipc'

const STATUS_LABEL: Record<CcChangeStatus, string> = { A: '추가', M: '수정', D: '삭제', T: '형식 변경' }

const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

function DiffView({ text, truncated }: { text: string; truncated?: boolean }): React.JSX.Element {
  const lines = text.split('\n')
  // skip the "diff --git / index / --- / +++" header; keep hunks
  const first = lines.findIndex((l) => l.startsWith('@@'))
  const body = first >= 0 ? lines.slice(first) : lines
  if (body.length && body[body.length - 1] === '') body.pop() // git's final newline
  return (
    <pre className="cc-diff">
      {body.map((l, i) => (
        <span
          key={i}
          className={
            l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('\\') ? 'meta' : undefined
          }
        >
          {l || ' '}
          {'\n'}
        </span>
      ))}
      {truncated && <span className="meta">… 너무 길어서 앞부분만 보여 줘요 (200KB)</span>}
    </pre>
  )
}

type DiffState = { loading: true } | { loading: false; text: string; truncated?: boolean; binary?: boolean; error?: string }

interface RowProps {
  f: CcFileChange
  reverted: boolean
  open: boolean
  diff?: DiffState
  disabled: boolean
  onToggle: () => void
  onRevert: () => void
}

function FileRow({ f, reverted, open, diff, disabled, onToggle, onRevert }: RowProps): React.JSX.Element {
  const name = f.path.split('/').pop() ?? f.path
  const dir = f.path.slice(0, f.path.length - name.length)
  return (
    <div className={`cc-chg-file${open ? ' open' : ''}${reverted ? ' reverted' : ''}`}>
      <div className="cc-chg-row">
        <button className="cc-chg-path" onClick={onToggle} title={`${f.path}\n누르면 바뀐 내용을 보여 줘요`}>
          <span className={`cc-chg-st st-${f.status}`}>{STATUS_LABEL[f.status]}</span>
          <span className="cc-chg-dir">{dir}</span>
          <b>{name}</b>
          {f.binary ? (
            <span className="cc-chg-num dim">바이너리</span>
          ) : (
            <span className="cc-chg-num">
              <span className="add">+{f.add}</span> <span className="del">−{f.del}</span>
            </span>
          )}
        </button>
        {reverted ? (
          <span className="cc-chg-done">되돌림</span>
        ) : (
          <button
            className="cx-btn cc-chg-btn"
            disabled={disabled}
            title={disabled ? '실행 중에는 되돌릴 수 없어요' : f.status === 'A' ? '이 실행에서 새로 생긴 파일을 지워요' : '이 실행 전 내용으로 되돌려요'}
            onClick={onRevert}
          >
            되돌리기
          </button>
        )}
      </div>
      {open &&
        (!diff || diff.loading ? (
          <div className="cc-chg-note">불러오는 중…</div>
        ) : diff.error ? (
          <div className="cc-chg-note err">{diff.error}</div>
        ) : diff.binary ? (
          <div className="cc-chg-note">바이너리 파일이라 내용을 보여 줄 수 없어요.</div>
        ) : !diff.text.trim() ? (
          <div className="cc-chg-note">보여 줄 차이가 없어요.</div>
        ) : (
          <DiffView text={diff.text} truncated={diff.truncated} />
        ))}
    </div>
  )
}

interface Props {
  roomId: string
  runId: string
  changes: CcRunChanges
  /** a run is in progress in this room: revert is blocked (main checks too) */
  running: boolean
  /** a later run of this room also changed files: offer "여기까지 되돌리기" */
  hasLater?: boolean
}

export const RunChanges = memo(function RunChanges({ roomId, runId, changes, running, hasLater }: Props): React.JSX.Element | null {
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({})
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  if (changes.state === 'nogit')
    return <div className="cc-chg-info" data-run-changes={runId}>git 저장소가 아니라 변경 추적을 할 수 없어요</div>
  if (changes.state === 'nogitbin')
    return (
      <div className="cc-chg-info" data-run-changes={runId}>
        git 이 설치되어 있지 않아 되돌리기 지점을 만들지 못했어요 (git-scm.com 에서 Git 을 설치하면 쓸 수 있어요)
      </div>
    )
  if (changes.state === 'toobig')
    return <div className="cc-chg-info" data-run-changes={runId}>폴더가 너무 커서 되돌리기 지점을 만들지 않았어요 (파일 2만 개 또는 500MB 초과)</div>
  if (changes.state === 'error')
    return <div className="cc-chg-info" data-run-changes={runId} title={changes.error}>변경 추적을 하지 못했어요{changes.error ? `: ${changes.error}` : ''}</div>
  // nothing changed: no line at all (the progress log above already says what was done)
  if (!changes.total) return null

  const reverted = new Set(changes.reverted ?? [])
  const left = changes.files.filter((f) => !reverted.has(f.path)).length + (changes.total - changes.files.length)
  const disabled = running || busy

  const toggle = (path: string): void => {
    if (openPath === path) return setOpenPath(null)
    setOpenPath(path)
    if (diffs[path] && !diffs[path].loading && !(diffs[path] as { error?: string }).error) return
    setDiffs((d) => ({ ...d, [path]: { loading: true } }))
    window.hub
      .invoke('cc:runDiff', { roomId, runId, path })
      .then((r) =>
        setDiffs((d) => ({
          ...d,
          [path]: { loading: false, text: r.text, truncated: r.truncated, binary: r.binary, error: r.ok ? undefined : r.error }
        }))
      )
      .catch((e) => setDiffs((d) => ({ ...d, [path]: { loading: false, text: '', error: errMsg(e) } })))
  }

  const revert = async (paths?: string[], through = false): Promise<void> => {
    setBusy(true)
    setNote('')
    try {
      const r = await window.hub.invoke('cc:revert', through ? { roomId, runId, through: true } : { roomId, runId, paths })
      if (r.cancelled) return
      // success is reported in the chat by main (with [되돌리기 취소]); only problems are shown here
      if (r.error) setNote(r.error)
      else if (r.skipped.length) setNote(`${r.skipped.length}개는 건너뛰었어요.`)
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="cc-chg" data-run-changes={runId}>
      <summary className="cc-chg-head">
        <span className="cc-log-caret" aria-hidden>
          <Ic icon={ChevronRight} size="xs" />
        </span>
        <span>
          바뀐 파일 {changes.total}개 (<span className="add">+{changes.add}</span>{' '}
          <span className="del">−{changes.del}</span>)
        </span>
        {reverted.size > 0 && <span className="cc-chg-done">{left === 0 ? '모두 되돌림' : `${reverted.size}개 되돌림`}</span>}
      </summary>
      <div className="cc-chg-body">
        {changes.files.map((f) => (
          <FileRow
            key={f.path}
            f={f}
            reverted={reverted.has(f.path)}
            open={openPath === f.path}
            diff={diffs[f.path]}
            disabled={disabled}
            onToggle={() => toggle(f.path)}
            onRevert={() => void revert([f.path])}
          />
        ))}
        {changes.total > changes.files.length && (
          <div className="cc-chg-note">… 외 {changes.total - changes.files.length}개 (전체 되돌리기에는 포함돼요)</div>
        )}
        <div className="cc-chg-foot">
          {note && <span className="cc-chg-msg">{note}</span>}
          <span style={{ flex: 1 }} />
          {left > 0 && (
            <button
              className="cx-btn danger cc-chg-btn"
              disabled={disabled}
              title={running ? '실행 중에는 되돌릴 수 없어요' : '이 답변에서 바뀐 파일을 모두 이 답변 전 상태로 되돌려요'}
              onClick={() => void revert()}
            >
              <Ic icon={Undo2} />이 답변 전으로
            </button>
          )}
          {hasLater && (
            <button
              className="cx-btn danger cc-chg-btn"
              disabled={disabled}
              title={
                running
                  ? '실행 중에는 되돌릴 수 없어요'
                  : '이 답변과 그 뒤의 모든 실행에서 바뀐 파일을 이 답변 전 상태로 되돌려요 (실행이 바꾼 파일만 건드려요)'
              }
              onClick={() => void revert(undefined, true)}
            >
              <Ic icon={Undo2} />
              여기까지 되돌리기
            </button>
          )}
        </div>
      </div>
    </details>
  )
})

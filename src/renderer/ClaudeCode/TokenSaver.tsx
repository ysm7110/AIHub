// [cc] 토큰 절약: 간결 답변 / 긴 명령 결과 줄이기 (room settings, Claude Code rooms only) and 지침 파일 무게
// (cc:instructionWeight: the CLAUDE.md / memory files every request carries, sizes only).
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { CcEngine, CcInstructionWeight, CcRoom, CcSaverHints } from '../../shared/ipc'
import { FileWarning, Minimize2, Scissors } from 'lucide-react'
import { Ic } from './icons'

const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
const KIND_LABEL: Record<CcInstructionWeight['files'][number]['kind'], string> = {
  project: '프로젝트',
  user: '내 전체 지침',
  memory: '메모리'
}

// ---------- 입력창 안내 설정 (cc:saverHints): 다시 읽기 안내 기준, 모델 제안 ----------

let hints: CcSaverHints | null = null
let hintsAt = 0
const hintListeners = new Set<() => void>()
/** ask main again after this long (an edited token-saver.user.json applies without a restart) */
const HINTS_REASK_MS = 60_000

function setHints(h: CcSaverHints): void {
  hints = h
  hintsAt = Date.now()
  hintListeners.forEach((l) => l())
}

function loadHints(): void {
  if (hintsAt && Date.now() - hintsAt < HINTS_REASK_MS) return
  hintsAt = Date.now()
  window.hub
    .invoke('cc:saverHints')
    .then(setHints)
    .catch(() => {
      hintsAt = 0
    })
}

/** The input box's 토큰 절약 settings (null until loaded). */
export function useSaverHints(): CcSaverHints | null {
  const h = useSyncExternalStore(
    (l) => {
      hintListeners.add(l)
      return () => hintListeners.delete(l)
    },
    () => hints
  )
  useEffect(loadHints, [])
  return h
}

/** 모델 제안 on / off (saved in the user file; every room). */
export async function setModelHint(enabled: boolean): Promise<void> {
  setHints(await window.hub.invoke('cc:setModelHint', { enabled }))
}

/** Room dialog: the app-wide 모델 제안 switch (so it can be turned back on after "이 제안 끄기"). */
function ModelHintOption(): React.JSX.Element | null {
  const h = useSaverHints()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!h) return null
  const on = h.modelHint.enabled
  const toggle = (v: boolean): void => {
    setBusy(true)
    setError('')
    setModelHint(v)
      .catch((e: unknown) => setError(String((e as Error)?.message ?? e).replace(/^.*Error: /, '')))
      .finally(() => setBusy(false))
  }
  return (
    <label className={`cc-perm-opt cc-saver-opt${on ? ' on' : ''}`}>
      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
      <span>
        <b>짧은 질문에 작은 모델 제안 (모든 방 공통)</b>
        <small>
          큰 모델 방에 짧은 질문을 보낼 때 한 번 "작은 모델로 새 방"을 제안해요. 모델을 저절로 바꾸지는 않아요. 바로 저장돼요.
        </small>
        {error && <small className="cc-ctxpanel-err">{error}</small>}
      </span>
    </label>
  )
}

/** 지침 파일 무게 of a saved room (null while loading / on error). Re-read when the room or its folder changes. */
export function useInstructionWeight(roomId: string | undefined, cwd: string | undefined): CcInstructionWeight | null {
  const [w, setW] = useState<CcInstructionWeight | null>(null)
  useEffect(() => {
    setW(null)
    if (!roomId) return
    let alive = true
    window.hub
      .invoke('cc:instructionWeight', { roomId })
      .then((r) => alive && setW(r))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [roomId, cwd])
  return w
}

interface OptionsProps {
  engine: CcEngine
  concise: boolean
  trimOutput: boolean
  onConcise: (on: boolean) => void
  onTrimOutput: (on: boolean) => void
  /** more switches of this group that save at once (캐시 만료 전 안내, saved rooms only) */
  extra?: React.ReactNode
}

/** Room dialog: the two switches (Claude rooms) or why they are not there (Codex / Antigravity). */
export function SaverOptions({ engine, concise, trimOutput, onConcise, onTrimOutput, extra }: OptionsProps): React.JSX.Element {
  const claude = engine === 'claude'
  return (
    <div className="cc-field">
      <span>토큰 절약</span>
      <label className={`cc-perm-opt cc-saver-opt${claude && concise ? ' on' : ''}`}>
        <input type="checkbox" checked={claude && concise} disabled={!claude} onChange={(e) => onConcise(e.target.checked)} />
        <span>
          <b>간결 답변</b>
          <small>
            인사·질문 되풀이·반복 요약 같은 군말을 빼고 답하게 해요. 코드·명령·오류·파일 경로는 줄이지 않아요. (다음 메시지부터)
          </small>
        </span>
      </label>
      <label className={`cc-perm-opt cc-saver-opt${claude && trimOutput ? ' on' : ''}`}>
        <input type="checkbox" checked={claude && trimOutput} disabled={!claude} onChange={(e) => onTrimOutput(e.target.checked)} />
        <span>
          <b>긴 명령 결과 줄이기</b>
          <small>
            빌드·테스트·설치처럼 출력이 긴 명령은 전체 결과를 임시 로그 파일에 두고, Claude 에게는 오류·경고 줄과 마지막 줄들,
            로그 경로만 보여 줘요. 종료 코드는 그대로예요. 승인 카드에는 원래 명령이 보여요.
          </small>
        </span>
      </label>
      {claude && extra}
      {!claude && (
        <small className="cc-perm-note cc-plan-na">
          토큰 절약 설정은 Claude Code 방에서만 쓸 수 있어요. (이 AI 는 실행 설정을 안전하게 바꿀 수 없어요)
        </small>
      )}
      {engine !== 'antigravity' && <ModelHintOption />}
    </div>
  )
}

/** Room dialog: the files and their estimated total (saved rooms only: the path is the saved work folder's). */
export function InstructionWeightView({ room, cwdChanged }: { room: CcRoom; cwdChanged: boolean }): React.JSX.Element | null {
  const w = useInstructionWeight(room.id, room.cwd)
  if (!w) return null
  return (
    <div className="cc-field cc-weight">
      <span>
        지침 파일 무게 (요청마다 함께 읽혀요) · 약 {w.totalTokens.toLocaleString()} 토큰 (추정)
        {w.over && <b className="cc-weight-over"> · 기준 {w.warnTokens.toLocaleString()} 넘음</b>}
      </span>
      {w.files.length ? (
        <ul className="cc-weight-list">
          {w.files.map((f) => (
            <li key={f.path} title={f.path}>
              <span className="cc-weight-kind">{KIND_LABEL[f.kind]}</span>
              <span className="cc-weight-path">{f.path}</span>
              <span className="cc-weight-num">약 {fmtTokens(f.tokens)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <small className="cx-hint">이 폴더에는 CLAUDE.md 나 메모리 파일이 없어요.</small>
      )}
      {w.over && (
        <small className="cx-hint">
          지침 파일이 길면 보낼 때마다 그만큼 토큰을 써요. 자주 안 쓰는 내용은 다른 문서로 옮기고 필요할 때만 읽게 하면 아낄 수 있어요.
        </small>
      )}
      {cwdChanged && <small className="cx-hint">저장된 작업 폴더 기준이에요. 저장한 뒤 다시 열면 새 폴더 기준으로 보여요.</small>}
    </div>
  )
}

/** Room header: small chips while a switch is on (click = off), a yellow mark when the instruction files are heavy. */
export function SaverChips({ room, onOpenSettings }: { room: CcRoom; onOpenSettings: () => void }): React.JSX.Element | null {
  const claude = room.engine === 'claude'
  const w = useInstructionWeight(claude ? room.id : undefined, room.cwd)
  const [busy, setBusy] = useState(false)
  if (!claude) return null
  const off = (key: 'concise' | 'trimOutput'): void => {
    setBusy(true)
    void window.hub
      .invoke('cc:setSaver', { roomId: room.id, [key]: false })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  return (
    <>
      {room.concise && !room.teamId && (
        <button
          className="cc-chip cc-chip-btn cc-chip-saver on"
          disabled={busy}
          title="간결 답변: 켜짐. 군말 없이 답하게 해요 (코드·명령·오류는 그대로). 눌러서 끄기"
          onClick={() => off('concise')}
        >
          <Ic icon={Minimize2} size="xs" />
          간결
        </button>
      )}
      {room.trimOutput && !room.teamId && (
        <button
          className="cc-chip cc-chip-btn cc-chip-saver on"
          disabled={busy}
          title="긴 명령 결과 줄이기: 켜짐. 빌드·테스트처럼 긴 출력은 로그 파일에 두고 오류·끝부분만 Claude 에게 보여 줘요. 눌러서 끄기"
          onClick={() => off('trimOutput')}
        >
          <Ic icon={Scissors} size="xs" />
          출력 줄임
        </button>
      )}
      {w?.over && (
        <button
          className="cc-chip cc-chip-btn cc-chip-weight"
          title={`지침 파일(CLAUDE.md·메모리)이 약 ${w.totalTokens.toLocaleString()} 토큰(추정)으로 기준 ${w.warnTokens.toLocaleString()} 을 넘어요. 요청마다 함께 읽혀요. 눌러서 방 설정에서 파일 목록 보기`}
          onClick={onOpenSettings}
        >
          <Ic icon={FileWarning} size="xs" />
          지침 {fmtTokens(w.totalTokens)}
        </button>
      )}
    </>
  )
}

// [cc] AI 회의: create / edit a meeting room (name, folder, section, participants with model + effort, mode, rounds,
// pause after each round, writer). Only installed CLIs can take part.
import { useEffect, useState } from 'react'
import {
  AGY_OFF_MSG,
  CC_ENGINES,
  CC_TEAM_MODES,
  ccEnginesOn,
  TEAM_HANDLE,
  TEAM_MEMBERS_MIN,
  TEAM_ROUNDS_DEFAULT,
  TEAM_ROUNDS_MAX,
  type CcEngine,
  type CcTeam,
  type CcTeamMode
} from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { ENGINE_SPEAKER } from './labels'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { Ic } from './icons'
import { modelInput, ModelFields, modelProblem, type ModelValue } from './ModelFields'
import { ensureStatus, useCc } from './store'
import '../Settings/settings.css'

export const TEAM_MODE_LABEL: Record<CcTeamMode, string> = { discuss: '차례대로 토론', review: '만들고 검토', mention: '지목' }
export const TEAM_MODE_HELP: Record<CcTeamMode, string> = {
  discuss: '질문하면 참가자가 정해진 순서로 한 명씩 답해요. 각자 앞사람 말을 보고 동의·반박·보완해요. 라운드를 반복해요.',
  review: '첫 참가자(작성자)가 작업하고, 나머지가 검토 의견을 내면 작성자가 반영해요. 모두 [승인]하거나 최대 라운드에서 끝나요.',
  mention: '@claude, @codex, @agy 로 부른 참가자만 답해요. 답 안에서 다른 참가자를 부르면 그 참가자가 이어서 답해요(최대 라운드까지).'
}

interface Row {
  engine: CcEngine
  on: boolean
  mv: ModelValue
}

interface Props {
  team?: CcTeam
  onClose: () => void
  onSaved: (t: CcTeam) => void
  onDeleted?: () => void
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? ''
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

export function TeamDialog({ team, onClose, onSaved, onDeleted }: Props): React.JSX.Element {
  useOverlay(true)
  const cc = useCc()
  const [name, setName] = useState(team?.name ?? '')
  const [cwd, setCwd] = useState(team?.cwd ?? '')
  const [mode, setMode] = useState<CcTeamMode>(team?.mode ?? 'discuss')
  const [maxRounds, setMaxRounds] = useState(team?.maxRounds ?? TEAM_ROUNDS_DEFAULT)
  const [pause, setPause] = useState(team?.pauseEachRound ?? true)
  const [writer, setWriter] = useState<CcEngine | ''>(team?.writer ?? '')
  const [rows, setRows] = useState<Row[]>(() => {
    const first: Row[] = (team?.members ?? []).map((m) => ({
      engine: m.engine,
      on: true,
      mv: { model: m.model, modelSlug: m.modelSlug, effort: m.effort }
    }))
    const rest = CC_ENGINES.filter((e) => !first.some((r) => r.engine === e)).map((e) => ({
      engine: e,
      on: !team && e !== 'antigravity',
      mv: { model: 'default' as const, modelSlug: '', effort: 'default' as const }
    }))
    return [...first, ...rest]
  })
  const sections = cc.sections.filter((s) => s.engine === 'team')
  const [sectionId, setSectionId] = useState(team?.sectionId ?? '')
  const sectionOk = !sectionId || sections.some((s) => s.id === sectionId)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    for (const e of ccEnginesOn(cc.agyEnabled)) ensureStatus(e)
  }, [cc.agyEnabled])
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const installed = (e: CcEngine): boolean | null => {
    const s = cc.status[e]
    return s ? s.found : null
  }
  // Antigravity switched off: not offered; a meeting that already has it keeps its seat (skipped while off)
  const isMember = (e: CcEngine): boolean => !!team?.members.some((m) => m.engine === e)
  const offRow = (e: CcEngine): boolean => e === 'antigravity' && !cc.agyEnabled
  const active = rows.filter((r) => r.on && (offRow(r.engine) ? isMember(r.engine) : installed(r.engine) !== false))
  const problem =
    active.length < TEAM_MEMBERS_MIN
      ? `참가자를 ${TEAM_MEMBERS_MIN}명 이상 골라 주세요.`
      : active.map((r) => modelProblem(r.engine, r.mv)).find(Boolean) ?? null
  const writerOk = !writer || active.some((r) => r.engine === writer)

  const patch = (i: number, p: Partial<Row>): void => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)))
  const shift = (i: number, by: -1 | 1): void =>
    setRows((rs) => {
      const j = i + by
      if (j < 0 || j >= rs.length) return rs
      const next = [...rs]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  const pick = async (): Promise<void> => {
    const p = await window.hub.invoke('cc:pickFolder', { defaultPath: cwd || undefined })
    if (!p) return
    setCwd(p)
    if (!name.trim()) setName(`회의: ${baseName(p)}`)
  }

  const pickMode = (m: CcTeamMode): void => {
    setMode(m)
    // review: the first participant writes, so it usually needs to edit files
    if (m === 'review' && !writer && active[0]) setWriter(active[0].engine)
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const input = {
        name: name.trim(),
        cwd,
        mode,
        maxRounds,
        pauseEachRound: pause,
        writer: writerOk && writer ? writer : null,
        members: active.map((r) => ({ engine: r.engine, ...modelInput(r.engine, r.mv) })),
        sectionId: sectionOk && sectionId ? sectionId : null
      }
      const saved = team
        ? await window.hub.invoke('cc:teamUpdate', { id: team.id, ...input })
        : await window.hub.invoke('cc:teamCreate', input)
      onSaved(saved)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!team) return
    if (!window.confirm(`'${team.name}' 회의방과 대화 기록을 삭제할까요?\n(작업 폴더의 파일은 지워지지 않아요)`)) return
    try {
      await window.hub.invoke('cc:teamDelete', { id: team.id })
      onDeleted?.()
    } catch (e) {
      setError(errText(e))
    }
  }

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog team-dialog" role="dialog" aria-label={team ? '회의방 설정' : '새 회의방 만들기'}>
        <div className="cx-head">
          <h2>{team ? '회의방 설정' : '새 회의방 만들기'} · AI 회의</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <label className="cc-field">
            <span>회의방 이름</span>
            <input className="cx-input" value={name} maxLength={60} placeholder="예: 로그인 기능 설계 회의" onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="cc-field">
            <span>작업 폴더 (참가자들이 이 폴더를 보고 이야기해요)</span>
            <div className="cc-folder-row">
              <input className="cx-input" value={cwd} readOnly placeholder="폴더를 골라 주세요" title={cwd} />
              <button className="cx-btn" onClick={() => void pick()}>
                폴더 고르기…
              </button>
            </div>
            {team && cwd !== team.cwd && <p className="cx-hint">폴더를 바꾸면 참가자들은 새 대화로 시작해요.</p>}
          </div>
          {sections.length > 0 && (
            <label className="cc-field">
              <span>섹션</span>
              <select className="cx-select" value={sectionOk ? sectionId : ''} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">섹션 없음</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="cc-field">
            <span>참가자 (2~3명, 위에서부터 말하는 순서)</span>
            {rows.map((r, i) => {
              const off = offRow(r.engine)
              if (off && !isMember(r.engine)) return null
              const ok = off ? true : installed(r.engine)
              const sp = ENGINE_SPEAKER[r.engine]
              return (
                <div key={r.engine} className={`team-member-row team-${r.engine}${r.on && ok !== false ? ' on' : ''}`}>
                  <div className="team-member-head">
                    <label>
                      <input
                        type="checkbox"
                        checked={r.on && ok !== false}
                        disabled={ok === false}
                        onChange={(e) => patch(i, { on: e.target.checked })}
                      />
                      <span className="team-avatar" aria-hidden>
                        {sp.avatar}
                      </span>
                      <b>{sp.name}</b>
                      <small>@{TEAM_HANDLE[r.engine]}</small>
                    </label>
                    {off && <small className="team-dim">{AGY_OFF_MSG} · 회의에서 건너뛰어요</small>}
                    {ok === false && <small className="team-dim">설치되어 있지 않아요</small>}
                    {ok === null && <small className="team-dim">확인 중…</small>}
                    <span style={{ flex: 1 }} />
                    <button className="cc-icon" title="앞으로" aria-label="앞으로" disabled={i === 0} onClick={() => shift(i, -1)}>
                      <Ic icon={ArrowUp} size="md" />
                    </button>
                    <button className="cc-icon" title="뒤로" aria-label="뒤로" disabled={i === rows.length - 1} onClick={() => shift(i, 1)}>
                      <Ic icon={ArrowDown} size="md" />
                    </button>
                  </div>
                  {r.on && ok !== false && !off && (
                    <div className="team-member-model">
                      <ModelFields engine={r.engine} value={r.mv} onChange={(mv) => patch(i, { mv })} compact idSuffix="-team" />
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="cc-field">
            <span>진행 방식</span>
            {CC_TEAM_MODES.map((m) => (
              <label key={m} className={`cc-perm-opt${mode === m ? ' on' : ''}`}>
                <input type="radio" name="team-mode" checked={mode === m} onChange={() => pickMode(m)} />
                <span>
                  <b>{TEAM_MODE_LABEL[m]}</b>
                  <small>{TEAM_MODE_HELP[m]}</small>
                </span>
              </label>
            ))}
          </div>

          <div className="team-dialog-row">
            <label className="cc-field">
              <span>최대 라운드 (1~{TEAM_ROUNDS_MAX})</span>
              <input
                className="cx-input"
                type="number"
                min={1}
                max={TEAM_ROUNDS_MAX}
                value={maxRounds}
                onChange={(e) => setMaxRounds(Math.min(TEAM_ROUNDS_MAX, Math.max(1, Math.round(Number(e.target.value) || 1))))}
              />
            </label>
            <label className="team-check">
              <input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} />
              <span>라운드가 끝날 때마다 멈추고 기다리기 (추천: 사용량을 아껴요)</span>
            </label>
          </div>

          <label className="cc-field">
            <span>작성자 (파일 수정 권한, 한 명만)</span>
            <select className="cx-select" value={writerOk ? writer : ''} onChange={(e) => setWriter(e.target.value as CcEngine | '')}>
              <option value="">없음 — 모두 읽기만 (추천)</option>
              {active.map((r) => (
                <option key={r.engine} value={r.engine}>
                  {ENGINE_SPEAKER[r.engine].name}
                  {r.engine === 'claude' ? ' (고칠 때마다 승인 카드로 물어봐요)' : ' (작업 폴더 안에서 묻지 않고 고쳐요)'}
                </option>
              ))}
            </select>
            <p className="cx-hint">다른 참가자는 항상 읽기만 해요. 참가자는 한 명씩 차례로 일해서 같은 폴더를 동시에 고치지 않아요.</p>
          </label>

          {problem && <p className="cx-warn">{problem}</p>}
          {error && <p className="cx-warn">{error}</p>}
          <p className="cx-hint">
            참가자가 늘고 라운드가 길수록 사용량이 빠르게 늘어요. 각 참가자는 자기 대화를 이어가고 새 발언만 받아요.
          </p>
        </div>
        <div className="cc-dialog-foot">
          {team && (
            <button className="cx-btn danger" onClick={() => void remove()}>
              회의방 삭제
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            취소
          </button>
          <button className="cx-btn primary" disabled={busy || !name.trim() || !cwd || !!problem} onClick={() => void save()}>
            {team ? '저장' : '만들기'}
          </button>
        </div>
      </div>
    </div>
  )
}

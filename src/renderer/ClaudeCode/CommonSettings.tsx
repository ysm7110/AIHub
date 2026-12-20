// [cc] 방 공통 설정: the switches every Claude Code / Codex room shares, shown as one folded line in the app settings
// (설정 > 일반). They used to sit inside each room's dialog. Only the screen moved: the channels and the files they
// are saved in are the same (cc:reviewSettings, cc:setModelHint, cc:unityCheckSettings without a room id). The
// "도우미" group (each AI's model and 용도, cc:subagent*) came here from 도구 → 연결: HelperCommon.tsx.
// Also the folded line itself (Fold), which the room dialog uses for its own groups.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { CcReviewSettings, CcReviewSettingsPatch, CcUnityCheckSettings } from '../../shared/ipc'
import { Ic } from './icons'
import {
  commonFoldLabel,
  COMMON_FOLD_TIP,
  COMMON_INTRO,
  COMMON_MODEL_HINT,
  COMMON_MODEL_HINT_HELP,
  COMMON_REVIEW_ON,
  COMMON_REVIEW_ON_HELP,
  COMMON_REVIEW_PLAN,
  COMMON_REVIEW_PLAN_HELP,
  COMMON_UNITY,
  commonReviewFile,
  commonUnityFile,
  commonUnityHelp,
  FOLD_CLOSE,
  FOLD_OPEN
} from './labels'
import { ReviewModels } from './Review'
import { HelperCommon } from './HelperCommon'
import { helperWords } from './helperWords'
import { setModelHint, useSaverHints } from './TokenSaver'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

// ---------- saves on their way (so a window that shows these values can wait before reading them again) ----------

const saving = new Set<Promise<unknown>>()

function track<T>(p: Promise<T>): Promise<T> {
  saving.add(p)
  const done = (): void => void saving.delete(p)
  p.then(done, done)
  return p
}

/** Resolves when every 방 공통 설정 save that was started has got its answer (at once when there is none). */
export function commonSettingsIdle(): Promise<void> {
  return Promise.allSettled([...saving]).then(() => undefined)
}

// ---------- the folded line ----------

/** A group kept as one line ("승인 규칙 3개"); a click (or Enter / Space) opens it in place. Starts folded.
 *  Used by the room dialog (RoomDialog.tsx) and by the "방 공통 설정" line below. */
export function Fold({
  id,
  label,
  warn,
  tip,
  startOpen,
  lazy,
  onOpen,
  children
}: {
  id: string
  label: string
  /** shown after the label in the warning colour */
  warn?: string
  tip: string
  /** open until the user folds it (the weight group when it is over the limit: the head chip sends the user here) */
  startOpen?: boolean
  /** the content is not made until the line is opened for the first time (it asks main for things) */
  lazy?: boolean
  /** the user opened the line (every time, not only the first) */
  onOpen?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  // null = the user has not touched it yet, so it follows startOpen (which can arrive late, after the weight is read)
  const [picked, setPicked] = useState<boolean | null>(null)
  const open = picked ?? !!startOpen
  const seen = useRef(false)
  if (open) seen.current = true
  return (
    <div className="cc-fold">
      <button
        type="button"
        className="cc-fold-head"
        aria-expanded={open}
        aria-controls={id}
        title={tip}
        onClick={() => {
          if (!open) onOpen?.()
          setPicked(!open)
        }}
      >
        <Ic icon={open ? ChevronDown : ChevronRight} size="xs" />
        <span className="cc-fold-label">
          {label}
          {warn && <b className="cc-weight-over"> · {warn}</b>}
        </span>
        <span className="cc-fold-more">{open ? FOLD_CLOSE : FOLD_OPEN}</span>
      </button>
      {/* kept mounted while folded: a half-typed rule must survive folding */}
      <div id={id} className="cc-fold-body" hidden={!open}>
        {(!lazy || seen.current) && children}
      </div>
    </div>
  )
}

// ---------- 방 공통 설정 ----------

/** One switch in the app settings' own look (.cx-row / .cx-check) with its explanation under it. */
function Check({
  label,
  help,
  checked,
  disabled,
  onChange
}: {
  label: string
  help: string
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}): React.JSX.Element {
  return (
    <>
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
      </div>
      <p className="cx-hint">{help}</p>
    </>
  )
}

/** 자동 교차 검토: the default for rooms, 계획 검토, reviewer models / effort / focus.
 *  reread changes each time the line is opened again: the values are read anew. */
function ReviewCommon({ reread }: { reread: number }): React.JSX.Element {
  const [s, setS] = useState<CcReviewSettings | null>(null)
  const [error, setError] = useState('')
  // only the answer to the newest question is shown (an older read must not undo a newer save on screen)
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    window.hub.invoke('cc:reviewSettings').then(
      (v) => {
        if (n === seq.current) setS(v)
      },
      (e) => {
        if (n === seq.current) setError(errText(e))
      }
    )
  }, [reread])
  const save = (patch: CcReviewSettingsPatch): Promise<boolean> => {
    const n = ++seq.current
    setError('')
    return track(window.hub.invoke('cc:reviewSettings', patch)).then(
      (v) => {
        if (n === seq.current) setS(v)
        return true
      },
      (e) => {
        setError(errText(e))
        return false
      }
    )
  }
  return (
    <>
      <Check label={COMMON_REVIEW_ON} help={COMMON_REVIEW_ON_HELP} checked={!!s?.enabled} disabled={!s} onChange={(v) => void save({ enabled: v })} />
      <Check
        label={COMMON_REVIEW_PLAN}
        help={COMMON_REVIEW_PLAN_HELP}
        checked={!!s?.planReview}
        disabled={!s}
        onChange={(v) => void save({ planReview: v })}
      />
      {s && <ReviewModels s={s} save={save} />}
      {s?.userFile && <p className="cx-hint">{commonReviewFile(s.userFile)}</p>}
      {error && <p className="cx-warn">{error}</p>}
    </>
  )
}

/** 짧은 질문에 작은 모델 제안 (also turned off by "이 제안 끄기" above the input box; this is where it comes back on). */
function ModelHintCommon(): React.JSX.Element {
  const h = useSaverHints()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toggle = (v: boolean): void => {
    setBusy(true)
    setError('')
    track(setModelHint(v))
      .catch((e: unknown) => setError(errText(e)))
      .finally(() => setBusy(false))
  }
  return (
    <>
      <Check label={COMMON_MODEL_HINT} help={COMMON_MODEL_HINT_HELP} checked={!!h?.modelHint.enabled} disabled={!h || busy} onChange={toggle} />
      {error && <p className="cx-warn">{error}</p>}
    </>
  )
}

/** Unity 작업 후 자동 확인 for every Unity room (a room can leave itself out in its own dialog). */
function UnityCommon({ reread }: { reread: number }): React.JSX.Element {
  const [s, setS] = useState<CcUnityCheckSettings | null>(null)
  const [error, setError] = useState('')
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    window.hub.invoke('cc:unityCheckSettings').then(
      (v) => {
        if (n === seq.current) setS(v)
      },
      (e) => {
        if (n === seq.current) setError(errText(e))
      }
    )
  }, [reread])
  const save = (autoCheck: boolean): void => {
    const n = ++seq.current
    setError('')
    track(window.hub.invoke('cc:unityCheckSettings', { autoCheck })).then(
      (v) => {
        if (n === seq.current) setS(v)
      },
      (e) => setError(errText(e))
    )
  }
  return (
    <>
      <Check label={COMMON_UNITY} help={commonUnityHelp(s?.maxWaitSec ?? 90)} checked={!!s?.autoCheck} disabled={!s} onChange={save} />
      {s?.optionsFile && <p className="cx-hint">{commonUnityFile(s.optionsFile)}</p>}
      {error && <p className="cx-warn">{error}</p>}
    </>
  )
}

/** 설정 > 일반 의 접힌 줄. startOpen: opened from a room dialog's [열기] (shown opened and scrolled to). */
export function RoomCommonSettings({ startOpen }: { startOpen?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // opened again by hand: the shared values are read anew (the 작은 모델 제안 switch follows its own store)
  const [reread, setReread] = useState(0)
  useEffect(() => {
    if (startOpen) ref.current?.scrollIntoView({ block: 'start' })
  }, [startOpen])
  return (
    <div className="cc-common" ref={ref}>
      {/* lazy: nothing is asked of main until the line is opened */}
      <Fold id="cc-fold-common" label={commonFoldLabel(helperWords()('commonGroup'))} tip={COMMON_FOLD_TIP} startOpen={startOpen} lazy onOpen={() => setReread((n) => n + 1)}>
        <p className="cx-hint">{COMMON_INTRO}</p>
        <HelperCommon reread={reread} track={track} />
        <ReviewCommon reread={reread} />
        <ModelHintCommon />
        <UnityCommon reread={reread} />
      </Fold>
    </div>
  )
}

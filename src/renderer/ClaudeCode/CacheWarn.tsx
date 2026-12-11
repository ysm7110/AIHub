// [cc] 캐시 만료 전 안내 (Claude Code rooms; main: src/main/claudeCode/cacheWarn.ts). A strip above the chat when the
// room's prompt cache is about to go away (or is gone) and the conversation is big:
//   [정리해 두기] (추천) / [2시간만 유지] / [그냥 두기]; while keeping: "캐시 유지 중 · 다음 HH:MM · [그만]".
// Only the room id and a fixed action name go to main. Plus the room-settings switch (saved at once).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Minimize2, Timer } from 'lucide-react'
import type { CcCacheWarn, CcCacheWarnAction, CcRoom } from '../../shared/ipc'
import { Ic } from './icons'
import { useLimitTight } from './LimitAdvisor'
import { upsertRoom } from './store'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

// ---------- what main says (one subscription for every room) ----------

const infos = new Map<string, CcCacheWarn | null>()
const listeners = new Set<() => void>()
let subscribed = false

function put(roomId: string, info: CcCacheWarn | null): void {
  infos.set(roomId, info)
  listeners.forEach((l) => l())
}

function subscribe(): void {
  if (subscribed) return
  subscribed = true
  window.hub.on('cc:cacheWarnEvent', ({ roomId, info }) => put(roomId, info))
}

function useCacheWarn(roomId: string): CcCacheWarn | null {
  const info = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => infos.get(roomId) ?? null
  )
  useEffect(() => {
    subscribe()
    let alive = true
    window.hub
      .invoke('cc:cacheWarnGet', { roomId })
      .then((v) => alive && put(roomId, v))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [roomId])
  return info
}

/** Is the "캐시가 사라져요 … 대화 전체를 다시 읽어요" strip up for this room right now? (same conditions as
 *  CacheWarnBanner below; the store only, the strip itself asks main.) The line above the input leaves its own
 *  "다시 읽어요" notice out while this one says it (ContextMeter.tsx ContextHint). */
export function useCacheWarnShown(room: CcRoom): boolean {
  const info = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => infos.get(room.id) ?? null
  )
  return !!info && info.phase === 'warn' && room.engine === 'claude' && !room.teamId
}

// ---------- words ----------

/** 790000 -> "79만", 15000 -> "1.5만" */
function tokensKo(n: number): string {
  const v = Math.max(0, Math.round(n))
  if (v >= 100_000) return `${Math.round(v / 10_000)}만`
  if (v >= 10_000) return `${(v / 10_000).toFixed(1).replace(/\.0$/, '')}만`
  return v.toLocaleString('ko-KR')
}
const pad = (n: number): string => String(n).padStart(2, '0')
const hm = (t: number): string => {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const hoursLabel = (min: number): string => `${Math.round((min / 60) * 10) / 10}시간`

// ---------- the strip ----------

export function CacheWarnBanner({ room }: { room: CcRoom }): React.JSX.Element | null {
  const info = useCacheWarn(room.id)
  const tight = useLimitTight(room)
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!info) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 20_000)
    return () => window.clearInterval(t)
  }, [info])
  useEffect(() => setError(''), [room.id, info?.phase])
  if (!info || room.engine !== 'claude' || room.teamId) return null

  const run = async (action: CcCacheWarnAction): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const r = await window.hub.invoke('cc:cacheWarnAct', { roomId: room.id, action })
      if (!r.ok) setError(r.error ?? '하지 못했어요.')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const size = `${info.approx ? '약 ' : ''}${tokensKo(info.tokens)} 토큰`
  if (info.phase === 'keeping') {
    return (
      <div className="cc-cut cc-cache" role="status">
        <span className="cc-cut-icon">
          <Ic icon={Timer} size="md" />
        </span>
        <span className="cc-cut-text">
          <b>캐시 유지 중</b> ·{' '}
          {info.keepSending ? '지금 유지 메시지를 보내는 중' : info.keepNextAt ? `다음 ${hm(info.keepNextAt)}` : ''}
          <small>
            짧은 메시지를 자동으로 보내 대화({size})가 캐시에 남아 있게 해요.
            {info.keepUntil ? ` ${hm(info.keepUntil)} 뒤에는 새로 보내지 않아요.` : ''} 직접 메시지를 보내면 저절로 멈춰요.
          </small>
          {error && <em className="cc-cut-err"> {error}</em>}
        </span>
        <span className="cc-cut-btns">
          <button className="cx-btn" disabled={busy} title="더는 유지 메시지를 보내지 않아요" onClick={() => void run('stopKeep')}>
            그만
          </button>
        </span>
      </div>
    )
  }

  const left = Math.ceil((info.expiresAt - now) / 60_000)
  const expired = left <= 0
  const canKeep = !expired && !info.keepBlocked && !room.running
  return (
    <div className="cc-cut cc-cache" role="status">
      <span className="cc-cut-icon">
        <Ic icon={Timer} size="md" />
      </span>
      <span className="cc-cut-text">
        {expired ? (
          <>
            <b>이 방의 캐시 시간이 이미 지났어요.</b> 다음 메시지는 대화 전체({size})를 다시 읽어요.
          </>
        ) : (
          <>
            <b>이 방은 약 {left}분 뒤 캐시가 사라져요.</b> 그 뒤 다음 메시지는 대화 전체({size})를 다시 읽어요.
          </>
        )}
        <small>
          {expired
            ? '정리해 두면 그다음부터는 짧은 요약만 다시 읽어요.'
            : '정리해 두기는 대화를 짧게 요약해 둬요. 유지는 자리를 1~3시간 비울 때만 이득이에요. 더 오래면 정리해 두기가 싸요.'}
          {canKeep && tight && ' 지금은 사용 한도에 가까워서 유지 메시지는 쓰지 않는 게 좋아요.'}
          {info.note && ` ${info.note}`}
        </small>
        {error && <em className="cc-cut-err"> {error}</em>}
      </span>
      <span className="cc-cut-btns">
        <button
          className="cx-btn primary"
          disabled={busy || room.running}
          title="지금 대화를 요약해 줄여 둬요 (정리하기와 같아요). 이 작업도 사용량을 조금 써요"
          onClick={() => void run('compact')}
        >
          <Ic icon={Minimize2} />
          정리해 두기 <span className="cc-cache-rec">추천</span>
        </button>
        {canKeep && (
          <button
            className="cx-btn"
            disabled={busy || tight}
            title={
              tight
                ? '사용 한도에 가까워서 쓸 수 없어요. 유지 메시지도 사용량을 써요'
                : `약 ${info.keepIntervalMin}분마다 "확인"만 받는 짧은 메시지를 이 방에 자동으로 보내요. ${hoursLabel(info.keepMaxMin)} 뒤 저절로 멈춰요. 메시지마다 사용량을 조금 써요`
            }
            onClick={() => void run('keep')}
          >
            {hoursLabel(info.keepMaxMin)}만 유지
          </button>
        )}
        <button className="cx-btn" disabled={busy} title="이번에 쉬는 동안은 다시 묻지 않아요" onClick={() => void run('dismiss')}>
          그냥 두기
        </button>
      </span>
    </div>
  )
}

// ---------- room settings switch ----------

export function CacheWarnOption({ room }: { room: CcRoom }): React.JSX.Element | null {
  const [on, setOn] = useState(!room.cacheWarnOff)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setOn(!room.cacheWarnOff), [room.id, room.cacheWarnOff])
  if (room.engine !== 'claude' || room.teamId) return null
  const toggle = (v: boolean): void => {
    setBusy(true)
    setError('')
    window.hub
      .invoke('cc:setCacheWarn', { roomId: room.id, on: v })
      .then((r) => {
        setOn(!r.cacheWarnOff)
        upsertRoom(r) // the room dialog counts "이 방만 다르게 정한 것" from the store
      })
      .catch((e: unknown) => setError(errText(e)))
      .finally(() => setBusy(false))
  }
  return (
    <label className={`cc-perm-opt cc-saver-opt${on ? ' on' : ''}`}>
      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
      <span>
        <b>캐시 만료 전 안내</b>
        <small>
          대화가 큰 방을 한동안 쉬면, 캐시(약 1시간)가 사라지기 전에 알려 줘요. 사라진 뒤 첫 메시지는 대화 전체를 비싸게 다시
          읽어요. 그 전에 정리해 두거나 잠깐 유지할 수 있어요.
        </small>
        {error && <small className="cc-ctxpanel-err">{error}</small>}
      </span>
    </label>
  )
}

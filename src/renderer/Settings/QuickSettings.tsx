// [quick] Settings > 일반: "빠른 질문" block (folder for new rooms, open the main window after sending).
import { useEffect, useState } from 'react'
import type { QuickConfig } from '../../shared/ipc'

export function QuickSettings(): React.JSX.Element {
  const [cfg, setCfg] = useState<QuickConfig | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    void window.hub.invoke('quick:getConfig').then(setCfg)
  }, [])
  if (!cfg) return <></>
  const set = (v: Partial<QuickConfig>): void => {
    setErr('')
    window.hub.invoke('quick:setConfig', v).then(setCfg, (e: Error) => setErr(e.message))
  }
  return (
    <>
      <h3>빠른 질문</h3>
      <p className="cx-hint">단축키(설정 &gt; 단축키)를 누르면 어디서든 작은 질문 창이 열려요. 화면 캡처 질문도 같은 창으로 보내요.</p>
      <div className="cx-row">
        <div className="grow">
          &quot;새 방으로&quot; 보낼 때 쓸 작업 폴더
          <p className="cx-hint">{cfg.defaultCwd || '아직 고르지 않았어요. 고르기 전에는 새 방 만들기를 쓸 수 없어요.'}</p>
        </div>
        <button className="cx-btn" onClick={() => void window.hub.invoke('quick:pickFolder').then(setCfg)}>
          폴더 고르기
        </button>
        {cfg.defaultCwd && (
          <button className="cx-btn" onClick={() => set({ defaultCwd: '' })}>
            지우기
          </button>
        )}
      </div>
      {err && <p className="cx-warn">{err}</p>}
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={cfg.openAfterSend} onChange={(e) => set({ openAfterSend: e.target.checked })} />
          보낸 뒤 AI Hub 창을 열어서 그 방 보여주기
        </label>
      </div>
    </>
  )
}

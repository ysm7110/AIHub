// [custom] Site customization editor: per-service CSS/JS with CodeMirror 6.
import { useCallback, useEffect, useState } from 'react'
import { isCliKind, isExternalMode, type ServiceRow } from '../../shared/ipc'
import { Modal } from '../Settings/Modal'
import { CodeEditor } from './CodeEditor'

type Lang = 'css' | 'js'

export function CustomEditor({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [services, setServices] = useState<ServiceRow[]>([])
  const [serviceId, setServiceId] = useState('')
  const [lang, setLang] = useState<Lang>('css')
  const [code, setCode] = useState({ css: '', js: '' })
  const [saved, setSaved] = useState({ css: '', js: '' })
  const [enabled, setEnabled] = useState({ css: true, js: false })
  const [msg, setMsg] = useState('')
  // bump to remount the editor after a reset / service switch
  const [rev, setRev] = useState(0)

  useEffect(() => {
    void window.hub.invoke('custom:listServices').then((all) => {
      // Only websites can be customized (not in-app tabs like Claude Code / Codex)
      const rows = all.filter((r) => !isCliKind(r.kind) && !isExternalMode(r))
      setServices(rows)
      if (rows[0]) setServiceId(rows[0].id)
    })
  }, [])

  useEffect(() => {
    if (!serviceId) return
    void window.hub.invoke('custom:codeRead', { serviceId }).then((c) => {
      setCode({ css: c.css, js: c.js })
      setSaved({ css: c.css, js: c.js })
      setEnabled(c.enabled)
      setMsg('')
      setRev((r) => r + 1)
    })
  }, [serviceId])

  const dirty = code.css !== saved.css || code.js !== saved.js

  const save = useCallback(
    async (cur: { css: string; js: string }): Promise<void> => {
      if (!serviceId) return
      await window.hub.invoke('custom:codeWrite', { serviceId, css: cur.css, js: cur.js })
      setSaved(cur)
      setMsg('저장하고 적용했어요.')
    },
    [serviceId]
  )

  const toggle = async (l: Lang, on: boolean): Promise<void> => {
    setEnabled((e) => ({ ...e, [l]: on }))
    await window.hub.invoke('custom:codeEnable', { serviceId, [l]: on })
  }

  const reset = async (): Promise<void> => {
    if (!window.confirm('이 서비스의 CSS와 JS를 기본값으로 되돌릴까요? 직접 쓴 내용은 사라져요.')) return
    const d = await window.hub.invoke('custom:codeDefault', { serviceId })
    setCode(d)
    await save(d)
    setRev((r) => r + 1)
    setMsg('기본값으로 되돌렸어요.')
  }

  const closeUnsavedCheck = (): void => {
    if (dirty && !window.confirm('저장하지 않은 변경이 있어요. 그래도 닫을까요?')) return
    onClose()
  }

  return (
    <Modal title="사이트 커스텀 편집기" wide onClose={closeUnsavedCheck}>
      <div className="cx-ed">
        <div className="cx-ed-bar">
          <select className="cx-select" value={serviceId} onChange={(e) => setServiceId(e.target.value)} aria-label="서비스 선택">
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <div className="cx-seg" role="tablist">
            <button className={lang === 'css' ? 'on' : ''} onClick={() => setLang('css')}>
              CSS
            </button>
            <button className={lang === 'js' ? 'on' : ''} onClick={() => setLang('js')}>
              JS
            </button>
          </div>
          <label className="cx-check">
            <input type="checkbox" checked={enabled.css} onChange={(e) => void toggle('css', e.target.checked)} />
            CSS 켜기
          </label>
          <label className="cx-check">
            <input type="checkbox" checked={enabled.js} onChange={(e) => void toggle('js', e.target.checked)} />
            JS 켜기
          </label>
          <span style={{ flex: 1 }} />
          {msg && <span className="cx-ok">{msg}</span>}
          <button className="cx-btn" onClick={() => void window.hub.invoke('custom:codeDevtools', { serviceId })}>
            개발자도구 열기
          </button>
          <button className="cx-btn danger" onClick={() => void reset()}>
            기본값으로 되돌리기
          </button>
          <button className="cx-btn primary" onClick={() => void save(code)} title="Ctrl+S">
            저장
            {dirty && <span className="cx-dirty" title="저장하지 않은 변경" aria-label="저장하지 않은 변경" />}
          </button>
          <button
            className="cx-btn"
            title="저장하고 편집기를 닫아 사이트 화면에서 바로 확인해요"
            onClick={() => {
              void save(code).then(onClose)
            }}
          >
            적용 후 미리보기
          </button>
        </div>

        <div className="cx-cm">
          {serviceId && (
            <CodeEditor
              key={`${serviceId}-${lang}-${rev}`}
              language={lang}
              value={code[lang]}
              onChange={(v) => setCode((c) => ({ ...c, [lang]: v }))}
              onSave={(v) => void save({ ...code, [lang]: v })}
            />
          )}
        </div>

        <div className="cx-tips">
          {lang === 'css' ? (
            <>
              팁: 클래스 이름은 자주 바뀌니 <code>[aria-label=&quot;...&quot;]</code>, <code>[data-testid=&quot;...&quot;]</code> 같은 선택자를 먼저 써 보세요.
              예) <code>main .mx-auto {'{'} max-width: 95% !important; {'}'}</code>
            </>
          ) : (
            <>팁: JS는 사이트를 불러올 때 실행돼요. 잘 안 되면 &quot;개발자도구 열기&quot;로 요소를 확인하고, 오류는 탭 이름 옆 ⚠ 와 사용량 상세 패널에서 알려드려요.</>
          )}{' '}
          Ctrl+S 로 저장하면 바로 적용됩니다.
        </div>
      </div>
    </Modal>
  )
}

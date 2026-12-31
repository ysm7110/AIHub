// [phone] The attached pictures and files: in the input box (with their state), and as names in a sent message.
import { useEffect, useRef } from 'react'
import type { PhoneMessage } from '../../shared/phoneApi'
import { fill } from './core'
import { removeFiles, retryFile, sizeText, type Attached } from './files'
import text from './text.json'

const t = text.files

function Thumb({ of }: { of?: ImageBitmap }): React.JSX.Element {
  const el = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (of?.width) el.current?.getContext('2d')?.drawImage(of, 0, 0)
  }, [of])
  return <canvas ref={el} width={96} height={96} aria-hidden="true" />
}

export function FileChips({ files, still }: { files: Attached[]; still: boolean }): React.JSX.Element {
  return (
    <ul className="composer-files" aria-label={t.label}>
      {files.map((f) => {
        const image = f.kind === 'image'
        const up = f.state === 'up'
        const bad = f.state === 'error'
        return (
          <li key={f.id} className={`fchip${image ? ' img' : ''}${up ? ' up' : ''}${bad ? ' err' : ''}`}>
            {image ? (
              <span className="fchip-thumb">
                <Thumb of={f.thumb} />
                {up && <span className="fchip-spin" />}
              </span>
            ) : (
              <svg className="fchip-ico" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5.5 2.5h6l3 3v12h-9z" />
                <path d="M11.5 2.5v3h3" />
              </svg>
            )}
            {image && !bad ? (
              <span className="unseen">
                {f.name} {up ? t.up : t.ready}
              </span>
            ) : (
              <span className="fchip-meta">
                <span className="fchip-name cut">{f.name}</span>
                <span className="fchip-sub" role={bad ? 'alert' : undefined}>
                  {up ? t.up : bad ? f.problem : sizeText(f.size)}
                </span>
              </span>
            )}
            {!image && up && <span className="fchip-spin" />}
            {bad && f.retry && (
              <button type="button" className="fchip-act retry" aria-label={fill(t.again, f.name)} disabled={still} onClick={() => retryFile(f)}>
                <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14.5 9a5.5 5.5 0 1 1-1.4-3.7" />
                  <path d="M14.5 3.5v2.8h-2.8" />
                </svg>
              </button>
            )}
            <button type="button" className="fchip-act fchip-x" aria-label={fill(t.remove, f.name)} disabled={still} onClick={() => removeFiles(f.roomId, [f.id])}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
              </svg>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function SentFiles({ files }: { files: NonNullable<PhoneMessage['files']> }): React.JSX.Element {
  return (
    <div className="mfiles">
      {files.map((f, i) => (
        <span key={i} className="mchip">
          <span className="mchip-kind">{t[f.kind]}</span>
          <span className="cut">{f.name}</span>
        </span>
      ))}
    </div>
  )
}

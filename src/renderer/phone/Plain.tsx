// [phone] An answer as plain text: line breaks, code blocks and https links only. React writes every piece as text, never as HTML.
import { memo } from 'react'
import { blocks, pieces } from './core'
import text from './text.json'

export const Plain = memo(function Plain({ value }: { value: string }): React.JSX.Element {
  return (
    <>
      {blocks(value).map((b, i) =>
        b.code ? (
          <pre key={i} className="code" tabIndex={0}>
            <code>{b.text}</code>
          </pre>
        ) : (
          <p key={i} className="plain">
            {pieces(b.text, text.room.picture).map((p, k) =>
              p.kind === 'link' ? (
                <a key={k} href={p.text} target="_blank" rel="noopener noreferrer">
                  {p.text}
                </a>
              ) : p.kind === 'code' ? (
                <code key={k}>{p.text}</code>
              ) : (
                p.text
              )
            )}
          </p>
        )
      )}
    </>
  )
})

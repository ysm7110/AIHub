// [phone] Message texts. React writes every piece as text, never as HTML.
//  - Plain: as typed (the person's own words, notes): line breaks, code blocks and https links only.
//  - Rich: an AI answer, with headings, lists, tables and bold (./markdown.ts).
import { memo } from 'react'
import { blocks, pieces } from './core'
import { inline, parts, type Inline } from './markdown'
import text from './text.json'

function piece(p: Inline, k: number): React.ReactNode {
  const one =
    p.kind === 'link' ? (
      <a key={k} href={p.text} target="_blank" rel="noopener noreferrer">
        {p.text}
      </a>
    ) : p.kind === 'code' ? (
      <code key={k}>{p.text}</code>
    ) : (
      p.text
    )
  return p.bold ? <strong key={k}>{one}</strong> : one
}

const Code = ({ value }: { value: string }): React.JSX.Element => (
  <pre className="code" tabIndex={0}>
    <code>{value}</code>
  </pre>
)

export const Plain = memo(function Plain({ value }: { value: string }): React.JSX.Element {
  return (
    <>
      {blocks(value).map((b, i) =>
        b.code ? (
          <Code key={i} value={b.text} />
        ) : (
          <p key={i} className="plain">
            {pieces(b.text, text.room.picture).map(piece)}
          </p>
        )
      )}
    </>
  )
})

const rich = (value: string): React.ReactNode => inline(value, text.room.picture).map(piece)

export const Rich = memo(function Rich({ value }: { value: string }): React.JSX.Element {
  return (
    <div className="md">
      {parts(value).map((p, i) => {
        switch (p.kind) {
          case 'code':
            return <Code key={i} value={p.text} />
          case 'h': {
            // the speaker's name is the h2 above
            const H = p.level <= 2 ? 'h3' : 'h4'
            return (
              <H key={i} className={p.level === 1 ? 'plain top' : 'plain'}>
                {rich(p.text)}
              </H>
            )
          }
          case 'hr':
            return <hr key={i} />
          case 'quote':
            return (
              <blockquote key={i} className="plain">
                {rich(p.text)}
              </blockquote>
            )
          case 'list':
            return (
              <ul key={i} className="list" role="list">
                {p.items.map((it, k) => (
                  <li key={k} className={`d${it.depth}`}>
                    <span className="bullet">{it.mark || '•'}</span>
                    <span className="plain">{rich(it.text)}</span>
                  </li>
                ))}
              </ul>
            )
          case 'table':
            return (
              <div key={i} className="table" tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      {p.head.map((c, k) => (
                        <th key={k}>{rich(c)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {p.rows.map((r, n) => (
                      <tr key={n}>
                        {r.map((c, k) => (
                          <td key={k}>{rich(c)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          default:
            return (
              <p key={i} className="plain">
                {rich(p.text)}
              </p>
            )
        }
      })}
    </div>
  )
})

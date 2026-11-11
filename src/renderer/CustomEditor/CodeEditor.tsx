// [custom] Thin CodeMirror 6 wrapper. Remount (via key) to load a different document.
import { css } from '@codemirror/lang-css'
import { javascript } from '@codemirror/lang-javascript'
import { EditorState, Prec } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { useEffect, useRef } from 'react'

interface Props {
  language: 'css' | 'js'
  value: string
  onChange: (value: string) => void
  onSave: (value: string) => void
}

export function CodeEditor({ language, value, onChange, onSave }: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const cb = useRef({ onChange, onSave })
  cb.current = { onChange, onSave }

  useEffect(() => {
    if (!host.current) return
    const dark = document.documentElement.dataset.theme !== 'light'
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          language === 'css' ? css() : javascript(),
          ...(dark ? [oneDark] : []),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-s',
                preventDefault: true,
                run: (v) => {
                  cb.current.onSave(v.state.doc.toString())
                  return true
                }
              }
            ])
          ),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) cb.current.onChange(u.state.doc.toString())
          })
        ]
      })
    })
    view.focus()
    return () => view.destroy()
    // value is only the initial document; the parent remounts via key to change it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language])

  return <div ref={host} style={{ height: '100%' }} />
}

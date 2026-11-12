// [cc] Streamdown plugins. The heavy libraries (mermaid, shiki, KaTeX) are only downloaded as separate
// chunks the first time a message really needs them: the wrappers below import the official
// @streamdown/* plugins on demand.
import { useSyncExternalStore } from 'react'
import type { CodeHighlighterPlugin, DiagramPlugin, MathPlugin } from 'streamdown'

// ---------- mermaid ----------

let mermaidLoad: Promise<DiagramPlugin> | null = null

export const lazyMermaid: DiagramPlugin = {
  name: 'mermaid',
  type: 'diagram',
  language: 'mermaid',
  getMermaid(config) {
    return {
      initialize() {
        /* the config is applied on every render() below */
      },
      async render(id, source) {
        mermaidLoad ??= import('@streamdown/mermaid').then((m) => m.mermaid as DiagramPlugin)
        // @streamdown/mermaid defaults: securityLevel 'strict', suppressErrorRendering (errors are thrown,
        // Streamdown shows our fallback card instead)
        return (await mermaidLoad).getMermaid(config).render(id, source)
      }
    }
  }
}

// ---------- code highlight (shiki, JavaScript regex engine: no WebAssembly, no eval) ----------

const CODE_THEMES: [string, string] = ['github-light', 'github-dark']
let codePlugin: CodeHighlighterPlugin | null = null
let codeLoad: Promise<CodeHighlighterPlugin> | null = null

export const lazyCode: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  supportsLanguage: (lang) => (codePlugin ? codePlugin.supportsLanguage(lang) : true),
  getSupportedLanguages: () => (codePlugin ? codePlugin.getSupportedLanguages() : []),
  getThemes: () => CODE_THEMES,
  highlight(options, callback) {
    if (codePlugin) return codePlugin.highlight(options, callback)
    codeLoad ??= import('@streamdown/code').then((m) => (codePlugin = m.code as CodeHighlighterPlugin))
    void codeLoad
      .then((p) => {
        const ready = p.highlight(options, callback)
        if (ready) callback?.(ready)
      })
      .catch(() => {
        /* plain (unhighlighted) code stays */
      })
    return null
  }
}

// ---------- math (KaTeX) ----------

let mathPlugin: MathPlugin | null = null
let mathLoad: Promise<void> | null = null
const mathSubs = new Set<() => void>()

const subscribeMath = (l: () => void): (() => void) => {
  mathSubs.add(l)
  return () => mathSubs.delete(l)
}

/** The math plugin once loaded; loading starts the first time a text contains a `$`. */
export function useMathPlugin(text: string): MathPlugin | undefined {
  const plugin = useSyncExternalStore(subscribeMath, () => mathPlugin)
  if (!plugin && !mathLoad && text.includes('$')) {
    mathLoad = Promise.all([import('@streamdown/math'), import('katex/dist/katex.min.css')])
      .then(([m]) => {
        mathPlugin = m.createMathPlugin({ singleDollarTextMath: true, errorColor: 'var(--danger)' })
        mathSubs.forEach((l) => l())
      })
      .catch(() => {
        mathLoad = null
      })
  }
  return plugin ?? undefined
}

/**
 * `$…$` is math, but "$5 and $10" or "$HOME, $PATH" must stay text. Same rule as pandoc: an opening `$` is
 * followed by a non-space, a closing `$` follows a non-space and is not followed by a digit. Every single `$`
 * outside code that is not part of such a pair is escaped (`\$`). `$$…$$` is left alone.
 */
export function escapeLooseDollars(text: string): string {
  if (!text.includes('$')) return text
  let fence = ''
  return text
    .split('\n')
    .map((line) => {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
      if (f) {
        if (!fence) fence = f[1]
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = ''
        return line
      }
      if (fence || !line.includes('$')) return line
      return escapeLine(line)
    })
    .join('\n')
}

function escapeLine(line: string): string {
  // positions of single, unescaped `$` outside inline code
  const at: number[] = []
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\') i++
    else if (c === '`') {
      let n = 1
      while (line[i + n] === '`') n++
      const close = line.indexOf('`'.repeat(n), i + n)
      i = close < 0 ? i + n - 1 : close + n - 1
    } else if (c === '$') {
      if (line[i + 1] === '$') {
        while (line[i + 1] === '$') i++
      } else at.push(i)
    }
  }
  if (!at.length) return line
  const canOpen = (i: number): boolean => i + 1 < line.length && !/\s/.test(line[i + 1])
  const canClose = (i: number): boolean => i > 0 && !/\s/.test(line[i - 1]) && !/\d/.test(line[i + 1] ?? '')
  const loose: number[] = []
  for (let k = 0; k < at.length; k++) {
    if (canOpen(at[k])) {
      let j = k + 1
      while (j < at.length && !canClose(at[j])) j++
      if (j < at.length) {
        for (let x = k + 1; x < j; x++) loose.push(at[x])
        k = j
        continue
      }
    }
    loose.push(at[k])
  }
  if (!loose.length) return line
  let out = ''
  let from = 0
  for (const i of loose) {
    out += line.slice(from, i) + '\\$'
    from = i + 1
  }
  return out + line.slice(from)
}

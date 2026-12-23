// [cc] Assistant text -> Streamdown (markdown + mermaid diagrams / charts + KaTeX math + highlighted code + tables).
// Safety (same as the old react-markdown renderer):
//  - raw HTML is never parsed (no rehype-raw): it is shown as plain text
//  - links never navigate the app: a click opens http/https/mailto in the default browser via views:openLink (main re-checks);
//    unsafe / relative URLs become plain text through rehype-harden
//  - links to a file on this PC (C:/..., or docs/a.md from the room's folder) become a button: main opens pictures and the room folder's .html pages, shows text in Notepad, other files in Explorer
//  - images are never loaded (replaced by a text placeholder before rendering; harden + CSP img-src block the rest)
//  - mermaid runs with securityLevel 'strict'; shiki uses its JavaScript engine (no eval / WebAssembly)
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { harden } from 'rehype-harden'
import {
  defaultUrlTransform,
  Streamdown,
  type Components,
  type ControlsConfig,
  type MermaidErrorComponentProps,
  type MermaidOptions,
  type StreamdownProps,
  type StreamdownTranslations
} from 'streamdown'
import { cjk } from '@streamdown/cjk'
import { ChartBlocks, CHART_PALETTE, chartRenderer } from './Charts'
import { findChartBlocks } from './chartsCore'
import { escapeLooseDollars, lazyCode, lazyMermaid, useMathPlugin } from './plugins'
import { richPortal } from './portal'
import { fixWindowsLinks, localPathOf, relativePathOf, resolveInFolder } from './winLinks'
import './rich.css'

/** Tailwind prefix of Streamdown's classes (see rich.css): keeps them apart from the app's own class names. */
const PREFIX = 'smd'

interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  value?: string
}

/** rehype: every <img> becomes "[이미지: alt url]" text. Nothing is ever fetched. */
function blockImages() {
  const walk = (node: HastNode): void => {
    node.children?.forEach((c, i, list) => {
      if (c.type === 'element' && c.tagName === 'img') {
        const alt = typeof c.properties?.alt === 'string' ? c.properties.alt : ''
        const src = typeof c.properties?.src === 'string' ? c.properties.src : ''
        list[i] = {
          type: 'element',
          tagName: 'span',
          properties: { className: ['cc-img'] },
          children: [{ type: 'text', value: `[이미지${alt ? `: ${alt}` : ''}${src ? ` ${src.slice(0, 300)}` : ''}]` }]
        }
      } else walk(c)
    })
  }
  return (tree: HastNode): void => walk(tree)
}

const OPENED = {
  open: '그림을 열었어요.',
  web: '브라우저로 열었어요.',
  text: '메모장으로 열었어요.',
  folder: '폴더에서 위치를 보여 줬어요.'
}

const fileLinkProps = (path: string): Record<string, unknown> => ({
  className: ['cc-file-link'],
  dataFile: path,
  role: 'button',
  tabIndex: 0,
  title: `${path}\n(그림은 사진 앱, 이 방 폴더의 html 은 브라우저, 문서·코드는 메모장으로 열어요. 다른 파일은 폴더에서 위치만 보여 줘요)`
})

/** inline code that is nothing but an absolute Windows path to a file ("`C:\a\토끼 (최종).gif`"): that path, else
 *  null. It must end in a file extension, and a command ("C:\Tools\app.exe --help", "C:\a.exe C:\b.png") is not a
 *  path: no " -" / " /" option and no second drive inside. */
function inlineCodePath(node: HastNode): string | null {
  if (node.type !== 'element' || node.tagName !== 'code' || node.children?.length !== 1) return null
  const t = node.children[0]
  const v = t.type === 'text' ? (t.value ?? '').trim() : ''
  if (v.length >= 400 || !/^[A-Za-z]:[\\/][^\r\n<>|*?":]*\.[A-Za-z0-9]{1,8}$/.test(v)) return null
  return /\s[-/]/.test(v) ? null : v
}

/** rehype (before harden, which would drop them): links to local files become a button-like span; so does inline
 *  code holding only a Windows path (wrapped, the code look stays). Code blocks (<pre>) are left alone. */
function localLinks() {
  const walk = (node: HastNode): void => {
    node.children?.forEach((c, i, list) => {
      const href = c.type === 'element' && c.tagName === 'a' ? c.properties?.href : null
      const path = localPathOf(href) ?? relativePathOf(href)
      const codePath = path ? null : inlineCodePath(c)
      if (path) {
        c.tagName = 'span'
        c.properties = fileLinkProps(path)
      } else if (codePath) {
        list[i] = { type: 'element', tagName: 'span', properties: fileLinkProps(codePath), children: [c] }
      } else if (!(c.type === 'element' && (c.tagName === 'pre' || c.tagName === 'a'))) walk(c) // never a button inside a web link
    })
  }
  return (tree: HastNode): void => walk(tree)
}

const REHYPE = [
  blockImages,
  localLinks,
  [
    harden,
    {
      allowedLinkPrefixes: ['*'],
      allowedProtocols: [], // only harden's safe list: http, https, mailto, irc, xmpp
      linkBlockPolicy: 'text-only',
      allowedImagePrefixes: [], // no image source is allowed
      allowDataImages: false,
      imageBlockPolicy: 'indicator',
      blockedImageClass: 'cc-img'
    }
  ]
] as NonNullable<StreamdownProps['rehypePlugins']>

const hostOf = (s: string): string => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** Visible link text that itself looks like a web address ("github.com/x", "https://…"). */
const looksLikeUrl = (t: string): boolean => /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t.trim())

/**
 * Clicked link: opens in the default browser through main (views:openLink re-checks the scheme). The app window
 * itself never navigates. If the visible text is an address that points somewhere else than the real target
 * (a classic phishing trick in generated text), ask first and show both.
 */
async function openLink(href: string, shown: string): Promise<boolean> {
  if (looksLikeUrl(shown) && hostOf(shown) && hostOf(shown) !== hostOf(href)) {
    const ok = window.confirm(`표시된 주소와 실제로 열리는 주소가 달라요.\n\n표시: ${shown.trim()}\n실제: ${href}\n\n그래도 열까요?`)
    if (!ok) return true // the person's own choice, not a failure
  }
  return window.hub.invoke('views:openLink', { url: href }).then(
    (r) => r.ok,
    () => false
  )
}

// Links never navigate the app window: the box around the answer (openWeb) hands the address to the default browser.
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href ? `${href}\n(누르면 기본 브라우저에서 열려요 · 우클릭으로 복사)` : undefined}
      onClick={(e) => e.preventDefault()}
      onAuxClick={(e) => e.preventDefault()}
      draggable={false}
    >
      {children}
    </a>
  ),
  img: ({ alt }) => <span className="cc-img">[이미지{alt ? `: ${alt}` : ''}]</span>
}

const TRANSLATIONS: Partial<StreamdownTranslations> = {
  copyCode: '코드 복사',
  copied: '복사됨',
  downloadFile: '파일로 저장',
  downloadDiagram: '다이어그램 저장',
  downloadDiagramAsSvg: 'SVG 로 저장',
  downloadDiagramAsPng: 'PNG 로 저장',
  downloadDiagramAsMmd: 'Mermaid 코드(MMD)로 저장',
  viewFullscreen: '크게 보기',
  exitFullscreen: '크게 보기 닫기',
  zoomIn: '확대',
  zoomOut: '축소',
  resetView: '원래 크기로',
  mermaidAriaLabel: 'Mermaid 다이어그램',
  errorMermaid: '다이어그램을 그리지 못했어요',
  copyTable: '표 복사',
  copyTableAsMarkdown: 'Markdown 으로 복사',
  copyTableAsCsv: 'CSV 로 복사',
  copyTableAsTsv: 'TSV 로 복사',
  downloadTable: '표 저장',
  downloadTableAsCsv: 'CSV 로 저장',
  downloadTableAsMarkdown: 'Markdown 으로 저장',
  close: '닫기'
}

const CONTROLS: ControlsConfig = { table: true, code: true, mermaid: true }
const LINK_SAFETY = { enabled: false } // our <a> is inert: no "open link?" dialog

/** Friendly fallback when mermaid cannot parse the diagram: the message stays intact and the code is shown. */
function MermaidError({ chart, error, retry }: MermaidErrorComponentProps): React.JSX.Element {
  return (
    <div className="cc-rich-err">
      <div className="cc-rich-err-title">
        <span>다이어그램을 그리지 못했어요. 아래는 AI 가 보낸 원본 코드예요.</span>
        <button className="cx-btn" onClick={retry}>
          다시 그리기
        </button>
      </div>
      <pre>{chart}</pre>
      <details>
        <summary>오류 내용</summary>
        <div className="cc-rich-err-detail">{error}</div>
      </details>
    </div>
  )
}

// ---------- app theme (Settings > 테마 sets data-theme on <html>) ----------

const isDark = (): boolean => document.documentElement.dataset.theme !== 'light'
function subscribeTheme(l: () => void): () => void {
  const o = new MutationObserver(l)
  o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => o.disconnect()
}

// Chart colors (pie slices, xychart bars / lines): mermaid's built-in dark palette is nearly black on a dark app.
// One list for mermaid and ```aihub-chart: config/rich.default.json "palette".
const PALETTE = CHART_PALETTE

function mermaidOptions(dark: boolean): MermaidOptions {
  const pie: Record<string, string> = {}
  PALETTE.forEach((c, i) => (pie['pie' + (i + 1)] = c))
  const text = dark ? '#e6e6ec' : '#1d1e26'
  const dim = dark ? '#9a9bab' : '#6a6b7a'
  return {
    config: {
      theme: dark ? 'dark' : 'default',
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
      fontFamily: "'Segoe UI', 'Malgun Gothic', system-ui, sans-serif",
      themeVariables: {
        ...pie,
        pieTitleTextSize: '16px',
        pieSectionTextSize: '13px',
        pieLegendTextSize: '13px',
        pieStrokeColor: dark ? '#16171d' : '#ffffff',
        pieOuterStrokeColor: dark ? '#2f303b' : '#d5d6de',
        pieStrokeWidth: '1px',
        // xychart does not follow the dark theme by itself (white box, black text)
        xyChart: {
          backgroundColor: 'transparent',
          titleColor: text,
          xAxisLabelColor: text,
          xAxisTitleColor: text,
          xAxisTickColor: dim,
          xAxisLineColor: dim,
          yAxisLabelColor: text,
          yAxisTitleColor: text,
          yAxisTickColor: dim,
          yAxisLineColor: dim,
          plotColorPalette: PALETTE.join(', ')
        }
      }
    },
    errorComponent: MermaidError
  }
}
const MERMAID_DARK = mermaidOptions(true)
const MERMAID_LIGHT = mermaidOptions(false)

/** How long after the last text change a bubble still counts as "being written". */
const LIVE_MS = 1500

interface Props {
  text: string
  /** true = live bubble, false = finished message. Absent: decided by whether the text keeps changing. */
  streaming?: boolean
}

export const RichMarkdown = memo(function RichMarkdown({ text, streaming }: Props): React.JSX.Element {
  const dark = useSyncExternalStore(subscribeTheme, isDark)

  // A finished message never changes its text; the live bubble changes it many times a second.
  const last = useRef(text)
  const [changing, setChanging] = useState(false)
  useEffect(() => {
    if (streaming !== undefined || text === last.current) return
    last.current = text
    setChanging(true)
    const t = setTimeout(() => setChanging(false), LIVE_MS)
    return () => clearTimeout(t)
  }, [text, streaming])
  const live = streaming ?? changing
  const everLive = useRef(false)
  if (live) everLive.current = true

  const math = useMathPlugin(text)
  const plugins = useMemo(() => ({ cjk, code: lazyCode, mermaid: lazyMermaid, renderers: [chartRenderer], ...(math ? { math } : {}) }), [math])
  const source = useMemo(() => fixWindowsLinks(math ? escapeLooseDollars(text) : text), [math, text])
  // ```aihub-chart blocks: their order (auto-draw limit) and whether each one's closing ``` was written yet
  const chartBlocks = useMemo(
    () => ({ blocks: source.includes('aihub-chart') ? findChartBlocks(source) : [], live }),
    [source, live]
  )

  // what happened after a click, right under the link (the end of a long answer may be far out of view)
  const [fileNote, setFileNote] = useState<{ text: string; bad: boolean; top: number } | null>(null)
  useEffect(() => {
    if (!fileNote) return
    const t = setTimeout(() => setFileNote(null), fileNote.bad ? 8000 : 3000)
    return () => clearTimeout(t)
  }, [fileNote])
  const sayUnder = (link: HTMLElement, box: HTMLElement) => {
    const top = link.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 4
    return (text: string, bad: boolean): void => setFileNote({ text, bad, top })
  }
  /** a web link; one that cannot be opened says so instead of doing nothing */
  const openWeb = (target: EventTarget, box: HTMLElement): void => {
    const link = (target as HTMLElement).closest?.<HTMLElement>('a[href]')
    const href = link?.getAttribute('href')
    if (!link || !href || href.startsWith('#')) return
    const say = sayUnder(link, box)
    void openLink(href, link.textContent ?? '').then((ok) => {
      if (!ok) say(`열 수 없는 주소예요: ${href.slice(0, 200)}`, true)
    })
  }
  const openFile = (target: EventTarget, box: HTMLElement): boolean => {
    const link = (target as HTMLElement).closest?.<HTMLElement>('[data-file]')
    const file = link?.dataset.file
    if (!link || !file) return false
    const say = sayUnder(link, box)
    const cwd = link.closest<HTMLElement>('[data-cwd]')?.dataset.cwd
    const path = resolveInFolder(file, cwd)
    if (!path) {
      say('어느 폴더의 파일인지 알 수 없어 열지 못했어요.', true)
      return true
    }
    window.hub.invoke('cc:openLocalFile', { path, cwd }).then(
      (r) => {
        if (!r.ok) say(r.error ?? '파일을 열지 못했어요.', true)
        else say(OPENED[r.how ?? 'open'], false)
      },
      (e) =>
        say(
          /No handler registered/i.test(String(e))
            ? '앱이 업데이트되기 전 상태예요. AI Hub 를 완전히 껐다 켜면 열 수 있어요.'
            : '파일을 열지 못했어요.',
          true
        )
    )
    return true
  }

  return (
    <div
      className="cc-rich"
      onClick={(e) => {
        if (!openFile(e.target, e.currentTarget)) openWeb(e.target, e.currentTarget)
      }}
      onAuxClick={(e) => {
        if (e.button === 1) openWeb(e.target, e.currentTarget)
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && openFile(e.target, e.currentTarget)) e.preventDefault()
      }}
    >
      <ChartBlocks.Provider value={chartBlocks}>
        <Streamdown
          key={dark ? 'dark' : 'light'} // diagrams are redrawn in the new theme
          mode={everLive.current ? 'streaming' : 'static'}
          isAnimating={live}
          parseIncompleteMarkdown
          prefix={PREFIX}
          plugins={plugins}
          rehypePlugins={REHYPE}
          urlTransform={defaultUrlTransform}
          components={COMPONENTS}
          linkSafety={LINK_SAFETY}
          controls={CONTROLS}
          mermaid={dark ? MERMAID_DARK : MERMAID_LIGHT}
          portal={richPortal}
          translations={TRANSLATIONS}
          lineNumbers={false}
          codeBlockMaxHeight={0}
          tableMaxHeight={0}
        >
          {source}
        </Streamdown>
      </ChartBlocks.Provider>
      {fileNote && (
        <div className={`cc-file-note${fileNote.bad ? ' bad' : ''}`} role="status" style={{ top: fileNote.top }}>
          {fileNote.text}
        </div>
      )}
    </div>
  )
})

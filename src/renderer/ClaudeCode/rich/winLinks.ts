// [cc] Links to Windows paths in answers: [guide](C:\Users\me\.claude\a.md). In Markdown a "\" before punctuation is an
// escape, so "\.claude" would lose its "\" (and a path with spaces is no link at all). Before parsing, the target of
// such links is written the Markdown way: "/" instead of "\", and <...> around spaces. Nothing else is touched.

/** fenced blocks and inline code are shown as they are */
const CODE_RE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/
/** "](C:\..." target in <...>, or up to its closing ")" (brackets inside the path may be balanced: "image (1).png") */
/** Codex also writes "/C:/..." (one "/" before the drive): that "/" is dropped */
const LINK_RE = /\]\((?:<\/?([A-Za-z]:[\\/][^<>\r\n]*)>|\/?([A-Za-z]:[\\/](?:[^()<>\r\n]|\([^()<>\r\n]*\))*))(?=[)\s])/g

function fix(text: string): string {
  return text.replace(LINK_RE, (all, bracketed?: string, bare?: string) => {
    if (bracketed !== undefined) return `](<${bracketed.replace(/\\/g, '/')}>`
    if (bare === undefined) return all
    const title = /\s+(?:"[^"]*"|'[^']*')\s*$/.exec(bare)?.[0] ?? ''
    const path = bare.slice(0, bare.length - title.length).trim().replace(/\\/g, '/')
    return `](${/\s/.test(path) ? `<${path}>` : path}${title}`
  })
}

export function fixWindowsLinks(text: string): string {
  if (!/\]\(<?\/?[A-Za-z]:[\\/]/.test(text)) return text
  return text
    .split(CODE_RE)
    .map((part, i) => (i % 2 ? part : fix(part)))
    .join('')
}

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s // a bare % in a file name
  }
}

/** "C:/a/b.png", "/C:/a/b.png" or "file:///C:/a/b.png" (also %-encoded) -> the path; null = not on a drive of this PC. */
export function localPathOf(href: unknown): string | null {
  if (typeof href !== 'string') return null
  const p = decode(href.replace(/^file:\/\/\//i, '')).replace(/^\/(?=[A-Za-z]:[\\/])/, '')
  return /^[A-Za-z]:[\\/]/.test(p) ? p : null
}

/** "example.com", "www.a.co.kr/x.html": a web address written without https:// */
const SITE_RE = /^(?:www\.|[^\\/]+\.(?:com|net|org|io|kr|dev|ai|app)(?:$|[\\/:]))/i

/** "docs/a.md", "./a.ts:42", "../b.cs#L3": a file named from the room's folder. Never a web address, "#part" or
 *  "/root" path; the name must end in an extension. */
export function relativePathOf(href: unknown): string | null {
  if (typeof href !== 'string') return null
  const p = decode(href)
  if (SITE_RE.test(p)) return null
  return /^(?![\\/#])[^:?#"<>|*\r\n]*\.[A-Za-z0-9]{1,10}(?::\d+(?:[:-]\d+)?|#L?\d+(?:-L?\d+)?)?$/.test(p) ? p : null
}

/** The path to open: a relative one is taken from the room's folder; null = no folder known. */
export function resolveInFolder(path: string, folder: string | undefined): string | null {
  if (/^[A-Za-z]:[\\/]/.test(path)) return path
  return folder ? `${folder.replace(/[\\/]+$/, '')}/${path.replace(/^(?:\.[\\/])+/, '')}` : null
}

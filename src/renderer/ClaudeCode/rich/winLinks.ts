// [cc] Links to Windows paths in answers: [guide](C:\Users\me\.claude\a.md). In Markdown a "\" before punctuation is an
// escape, so "\.claude" would lose its "\" (and a path with spaces is no link at all). Before parsing, the target of
// such links is written the Markdown way: "/" instead of "\", and <...> around spaces. Nothing else is touched.

/** fenced blocks and inline code are shown as they are */
const CODE_RE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/
/** "](C:\..." target in <...>, or up to its closing ")" (brackets inside the path may be balanced: "image (1).png") */
const LINK_RE = /\]\((?:<([A-Za-z]:[\\/][^<>\r\n]*)>|([A-Za-z]:[\\/](?:[^()<>\r\n]|\([^()<>\r\n]*\))*))(?=[)\s])/g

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
  if (!/\]\(<?[A-Za-z]:[\\/]/.test(text)) return text
  return text
    .split(CODE_RE)
    .map((part, i) => (i % 2 ? part : fix(part)))
    .join('')
}

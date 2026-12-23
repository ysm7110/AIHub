// [cc] Links in answers that point at a file on this PC: pure checks (no Electron), testable without the app.

/** "a.cs:12", "a.cs:12:5", "a.cs:12-20", "a.md#L12" -> the file itself (Claude / Codex add the line to links) */
const LINE_RE = /(\.[A-Za-z0-9]{1,10})(?::\d+(?:[:-]\d+)?|#L?\d+(?:-L?\d+)?)$/

/** Only a plain absolute path on a drive letter. Network (\\server), device (\\?\) and stream (a.png:x) paths are
 *  refused before the disk is touched: the text was written by an AI. Null = not usable. */
export function cleanLocalPath(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < 4 || v.length > 1024) return null
  const p = v.replace(/\//g, '\\').replace(LINE_RE, '$1')
  if (!/^[A-Za-z]:\\[^\\]/.test(p)) return null
  if (/[\u0000-\u001f\u007f"<>|*?]/.test(p) || p.indexOf(':', 2) >= 0) return null
  return p
}

/** Extensions whose files may be opened, each with the kind its first bytes must show. */
const OPEN_EXT: Record<string, string> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp' }

export function sniffPicture(b: Buffer): string | null {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'gif'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return null
}

/** true = a real picture whose name and content agree: safe to hand to the photo viewer. */
export const isOpenablePicture = (ext: string, head: Buffer): boolean => {
  const want = OPEN_EXT[ext.toLowerCase()]
  return !!want && sniffPicture(head) === want
}

/** Documents and source code: shown in Notepad, which only displays text (never the program registered for the type). */
const TEXT_EXT = new Set(
  (
    '.md .markdown .txt .log .json .jsonl .yml .yaml .toml .ini .xml .csv .css .html .htm .js .mjs .cjs .ts .tsx .jsx .cs .py .sql ' +
    '.shader .hlsl .cginc .compute .uss .uxml .asmdef .asmref .sln .csproj .c .cpp .h .hpp .java .kt .go .rs .lua .sh'
  ).split(' ')
)
export const TEXT_MAX_BYTES = 20 * 1024 * 1024

/** A web page by name: may open in the browser, but only from inside the room's own folder (./localFile.ts). */
export const isWebPage = (ext: string): boolean => /^\.html?$/i.test(ext)

/** "Unicode" text of Windows programs (UTF-16, marked by its first two bytes): NUL bytes are normal in it */
const isUtf16 = (b: Buffer): boolean => b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))

/** true = a text file by name, size and content (otherwise a NUL byte means it is not text). */
export const isReadableText = (ext: string, size: number, head: Buffer): boolean =>
  TEXT_EXT.has(ext.toLowerCase()) && size <= TEXT_MAX_BYTES && (isUtf16(head) || !head.includes(0))

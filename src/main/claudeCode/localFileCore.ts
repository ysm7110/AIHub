// [cc] Links in answers that point at a file on this PC: pure checks (no Electron), testable without the app.

/** Only a plain absolute path on a drive letter. Network (\\server), device (\\?\) and stream (a.png:x) paths are
 *  refused before the disk is touched: the text was written by an AI. Null = not usable. */
export function cleanLocalPath(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < 4 || v.length > 1024) return null
  const p = v.replace(/\//g, '\\')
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

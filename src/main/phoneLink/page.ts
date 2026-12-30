// [phoneLink] The phone page's own files, read once into memory: phone.html and phone-assets\* (built apart from the app's own page, see
// electron.vite.config.ts). A request is only looked up in this list, it never becomes a path.
import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
}

export interface PageFile {
  type: string
  body: Buffer
}

/** address -> file; null = the page is not in this build */
export function loadPage(dir: string): Map<string, PageFile> | null {
  try {
    const files = new Map<string, PageFile>([['/', { type: 'text/html; charset=utf-8', body: readFileSync(join(dir, 'phone.html')) }]])
    for (const f of readdirSync(join(dir, 'phone-assets'), { withFileTypes: true })) {
      const type = TYPES[extname(f.name)]
      if (f.isFile() && type && /^[A-Za-z0-9_.-]+$/.test(f.name)) {
        files.set(`/phone-assets/${f.name}`, { type, body: readFileSync(join(dir, 'phone-assets', f.name)) })
      }
    }
    return files
  } catch (e) {
    console.warn('[phoneLink] no phone page:', (e as NodeJS.ErrnoException)?.code)
    return null
  }
}

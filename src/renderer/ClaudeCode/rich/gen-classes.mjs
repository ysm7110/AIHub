// [cc] Writes streamdown-classes.txt: every Tailwind class name Streamdown can put on an element, with the
// "smd:" prefix. rich.css lets Tailwind scan that file (Tailwind cannot find prefixed classes in Streamdown's own
// files, because Streamdown adds the prefix while running).
// Runs after every install (package.json postinstall), or by hand:  npm.cmd run rich:classes
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const modules = join(here, '..', '..', '..', '..', 'node_modules')
const PREFIX = 'smd' // same as PREFIX in RichMarkdown.tsx and prefix(smd) in rich.css
const PACKAGES = ['streamdown', '@streamdown/code', '@streamdown/math', '@streamdown/mermaid', '@streamdown/cjk']

try {
  const found = new Set()
  for (const pkg of PACKAGES) {
    const dist = join(modules, pkg, 'dist')
    if (!existsSync(dist)) continue
    for (const file of readdirSync(dist)) {
      if (!file.endsWith('.js')) continue
      const text = readFileSync(join(dist, file), 'utf8')
      // like Tailwind's own scanner: every word between spaces / quotes is a candidate (words that are not
      // Tailwind classes are simply ignored by Tailwind)
      for (const word of text.split(/[\s"'`]+/)) {
        if (word.length > 1 && word.length < 100 && /^[a-z!@*\-[]/.test(word) && !/[{};$\\]|[.,(=]$/.test(word)) found.add(word)
      }
    }
  }
  if (found.size) {
    const out = join(here, 'streamdown-classes.txt')
    const body = [...found].sort().map((w) => `${PREFIX}:${w}`).join('\n') + '\n'
    if (!existsSync(out) || readFileSync(out, 'utf8') !== body) writeFileSync(out, body)
    console.log(`[rich] ${found.size} class candidates -> streamdown-classes.txt`)
  } else console.warn('[rich] streamdown is not installed: streamdown-classes.txt left as it is')
} catch (e) {
  // never break npm install: the committed streamdown-classes.txt keeps working
  console.warn('[rich] could not refresh streamdown-classes.txt:', e?.message ?? e)
}

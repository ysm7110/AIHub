// 예전 설치 파일 정리: npm run dist / dist:team 이 성공한 뒤에 한 번 돌아요 (package.json).
// node scripts/clean-installers.mjs release|release/team [--dry]     --dry = 지울 것만 보여 줘요
// 지우는 것은 그 폴더 바로 아래의 AI-Hub-Setup-<버전>.exe / .exe.blockmap / .zip 뿐. 최신 버전 몇 개(clean-installers.json)와
// 방금 만든 버전(package.json)·가장 최근에 만든 버전은 남겨요. 정리에 실패해도 설치 파일 만들기는 성공으로 끝나요.
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FILE_RE = /^AI-Hub-Setup-(\d+)\.(\d+)\.(\d+)\.(?:exe|exe\.blockmap|zip)$/
export const FOLDERS = ['release', 'release/team']

/** the number of versions to keep, or null when the setting is not usable (then nothing is deleted) */
export const keepCount = (v) => (Number.isInteger(v) && v >= 1 && v <= 50 ? v : null)

/** files = [{ name, mtimeMs }] of one folder, current = the version just built -> names to delete. Names that are not exactly an installer are never returned. */
export function oldInstallers(files, keep, current = '') {
  if (keepCount(keep) === null) return []
  const versions = new Map()
  for (const f of files) {
    const m = FILE_RE.exec(f.name)
    if (!m) continue
    const key = `${+m[1]}.${+m[2]}.${+m[3]}`
    const v = versions.get(key) ?? { key, n: [+m[1], +m[2], +m[3]], names: [], built: 0 }
    v.names.push(f.name)
    if (f.name.endsWith('.exe')) v.built = Math.max(v.built, f.mtimeMs)
    versions.set(key, v)
  }
  const all = [...versions.values()].sort((a, b) => b.n[0] - a.n[0] || b.n[1] - a.n[1] || b.n[2] - a.n[2])
  // only versions that still have their .exe count as kept ones
  const kept = new Set(all.filter((v) => v.built).slice(0, keep))
  const last = all.reduce((a, b) => (b.built > (a?.built ?? 0) ? b : a), null)
  if (!last) return []
  kept.add(last)
  // anything newer than the oldest of the versions kept by number stays too (a newer .zip without its .exe)
  const top = all.filter((v) => v.built).slice(0, keep)
  const from = all.indexOf(top[top.length - 1])
  return all.filter((v, i) => i > from && !kept.has(v) && v.key !== current).flatMap((v) => v.names)
}

export function clean(root, folder, keep, { dry = false, current = '' } = {}) {
  if (!FOLDERS.includes(folder)) throw new Error(`정리할 수 없는 폴더예요: ${folder}`)
  const dir = join(root, folder)
  // a folder that is a link could point anywhere: leave it alone
  for (const d of new Set([join(root, 'release'), dir])) if (!lstatSync(d).isDirectory()) throw new Error(`진짜 폴더가 아니에요: ${d}`)
  const files = readdirSync(dir)
    .map((name) => ({ name, st: lstatSync(join(dir, name)) }))
    .filter((f) => f.st.isFile())
    .map((f) => ({ name: f.name, mtimeMs: f.st.mtimeMs, size: f.st.size }))
  const size = new Map(files.map((f) => [f.name, f.size]))
  const done = []
  const failed = []
  for (const name of oldInstallers(files, keep, current)) {
    try {
      if (!dry) rmSync(join(dir, name))
      done.push(name)
    } catch {
      failed.push(name) // in use (an installer running): next time
    }
  }
  return { done, failed, bytes: done.reduce((n, f) => n + size.get(f), 0) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const dry = process.argv.includes('--dry')
    const folder = process.argv[2] ?? ''
    const keep = keepCount(JSON.parse(readFileSync(join(here, 'clean-installers.json'), 'utf8')).keepVersions)
    if (keep === null) throw new Error('clean-installers.json 의 keepVersions 는 1~50 사이 숫자여야 해요')
    const current = String(JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version)
    const r = clean(join(here, '..'), folder, keep, { dry, current })
    if (dry) for (const f of r.done) console.log(`  ${f}`)
    console.log(
      r.done.length
        ? `예전 설치 파일 ${r.done.length}개(${Math.round(r.bytes / 1048576)}MB)를 ${dry ? '지울 거예요' : '지웠어요'} · ${folder} · 최신 ${keep}개 버전은 남김`
        : `지울 예전 설치 파일이 없어요 · ${folder}`
    )
    if (r.failed.length) console.log(`지우지 못한 파일(다음에 다시 시도): ${r.failed.join(', ')}`)
  } catch (e) {
    console.log(`예전 설치 파일 정리를 건너뛰었어요: ${e.message}`)
  }
}

// [update] The source folder (git work tree) the updater may touch. Checked every time before use.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { settings } from '../storage/settings'
import { getBuildInfo, isTeamBuild } from './buildInfo'

/** null = OK. Otherwise an easy Korean reason. */
export function checkSourceDir(dir: string): string | null {
  if (!dir) return '소스 폴더를 알 수 없어요. 설정에서 폴더를 골라 주세요.'
  if (!isAbsolute(dir)) return '소스 폴더 경로가 올바르지 않아요.'
  try {
    if (!statSync(dir).isDirectory()) return `소스 폴더가 아니에요: ${dir}`
  } catch {
    return `소스 폴더를 찾을 수 없어요: ${dir}`
  }
  if (!existsSync(join(dir, '.git'))) return `이 폴더는 git 저장소가 아니에요(.git 없음): ${dir}`
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string }
    if (pkg.name !== 'ai-hub') return `AI Hub 소스 폴더가 아니에요(package.json 이름이 ai-hub 가 아님): ${dir}`
  } catch {
    return `이 폴더에서 package.json 을 읽을 수 없어요: ${dir}`
  }
  return null
}

export interface SourceDir {
  dir: string
  custom: boolean
}

/** settings.json update.sourceDir, else the folder baked in at build time. */
export function effectiveSourceDir(): SourceDir {
  if (isTeamBuild()) return { dir: '', custom: false } // installer method: a saved update.sourceDir is ignored
  const custom = String(settings().get('update.sourceDir') ?? '').trim()
  if (custom) return { dir: custom, custom: true }
  return { dir: getBuildInfo().builtSourceDir, custom: false }
}

/** Normalised real path (so later commands use exactly what was verified). */
export function realDir(dir: string): string {
  try {
    return realpathSync.native(dir)
  } catch {
    return dir
  }
}

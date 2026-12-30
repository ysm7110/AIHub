// [cc/ext] Unity, the app's side: which project a room means, whether the CLI and the package are there, and one
// UnityLink per project. The CLI is looked up with the same code as the Unity 연결 window (../../claudeCode/unity.ts).
import defaults from '../../../../config/external-tools.default.json'
import type { ExtBlockReason, ExtLinkState } from '../../../shared/ipc'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { detectCwd, editorStatus, findExe, holdUnity, pipelineOf, unityEnv, unityUpdating } from '../../claudeCode/unity'
import { realFolder } from '../../claudeCode/roomHelpers'
import { projectKey } from '../gateCore'
import type { ExtProgram } from '../hub'
import { pickedMenus } from '../store'
import { stopNotes, unityCheck, unityPicture, unityPrepare, unityProved, unityRefuse, unitySaved, unityStage } from './unityCheck'
import { UNITY_TOOLS, busyText, failureOf, isUntouched, parseChange, parseMade, productGuid, shortConsole, statePasses, troubleOf, unityWord, type UnityTrouble } from './unityCore'
import { UnityLink, holderOf } from './unityLink'
import { withMenus } from './unityMenus'
import { withTests } from './unityTests'
import { unityOwn, unityReads } from './unityValues'

/** bytes of one imported file at most */
const IMPORT_MAX = defaults.importMaxMb * 1024 * 1024
/** The longest side (pixels) and the size of a picture for the AI. The gate sends at most 2 MB in one line (../pipe.ts). */
const within = (v: unknown, min: number, max: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : or)
const picture = unityPicture(defaults.capture, within(defaults.capture.maxEdge, 256, 1568, 1024), within(defaults.capture.maxKb, 64, 1500, 1024) * 1024)
const plain: ExtProgram = { name: 'Unity', tools: UNITY_TOOLS, busy: busyText, passing: statePasses, word: unityWord, result: parseChange, made: parseMade, reads: unityReads, own: unityOwn, prepare: unityPrepare(IMPORT_MAX), check: unityCheck(defaults.cards, IMPORT_MAX), untouched: isUntouched, stage: unityStage, proved: unityProved, saved: unitySaved, refuse: unityRefuse, failure: failureOf, picture, stopNotes: stopNotes(defaults.cards), shorten: (tool, text) => (tool === 'console_get' ? shortConsole(text) : null), calls: defaults.menu.run }
export const unityProgram = withTests(withMenus(plain, defaults.cards, defaults.menu.say, (project) => pickedMenus('unity', project)), defaults.tests)

/** cause and what to do, one line each */
const say = (t: UnityTrouble | 'again'): string => defaults.problems[t].join('\n')

/** The Unity project of a work folder: the real folder and its key, or null. */
export function unityProject(cwd: string): { folder: string; key: string } | null {
  try {
    const d = detectCwd(cwd)
    if (!d.isUnity) return null
    const folder = realFolder(d.projectPath)
    return { folder, key: projectKey(folder) }
  } catch {
    return null
  }
}

const SETTINGS_MAX = 4 * 1024 * 1024
/** Which project lies in this folder now: its productGUID, '' = it cannot be read. Never throws. */
export function unityGuid(folder: string): string {
  try {
    const p = join(folder, 'ProjectSettings', 'ProjectSettings.asset')
    const s = statSync(p)
    return s.isFile() && s.size <= SETTINGS_MAX ? productGuid(readFileSync(p, 'utf8')) : ''
  } catch {
    return ''
  }
}

/** the room's work folder with its links resolved, fixed when a run starts */
export const roomFolder = realFolder

/** Steps ① ② of the Unity window; null = ready. (Whether the editor is open is told by the link.) */
export async function unityNotReady(folder: string): Promise<{ reason: ExtBlockReason; text: string } | null> {
  const t = await missing(folder)
  return t ? { reason: 'not-ready', text: say(t) } : null
}
async function missing(folder: string): Promise<UnityTrouble | null> {
  if (holderOf(links.get(projectKey(folder)), folder) === 'other') return 'twin'
  // while the CLI is being replaced its file may be gone for a moment
  if (!(await findExe().catch(() => ''))) return unityUpdating(folder) ? 'updating' : 'noCli'
  return pipelineOf(folder) ? null : 'noPackage'
}
/** the same judgement as the Unity window's step ③ (`unity status`) */
async function whyNot(folder: string): Promise<UnityTrouble> {
  if (unityUpdating(folder)) return 'updating'
  return (await missing(folder)) ?? troubleOf((await editorStatus(await findExe(), folder)).state)
}

/** The editor makes this file when it opens a project and removes it when it closes: its time tells one start of the
 *  editor from the next (editor_status has no such number). '' = no editor, or not known. */
function editorMark(folder: string): string {
  try {
    const s = statSync(join(folder, 'Temp', 'UnityLockfile'))
    return `${s.birthtimeMs}:${s.mtimeMs}`
  } catch {
    return ''
  }
}

const links = new Map<string, UnityLink>()

export function unityLink(folder: string, key: string, changed: (key: string) => void, wanted: (key: string) => boolean): UnityLink {
  let l = links.get(key)
  const whose = holderOf(l, folder)
  // never the connection of the other one, and none of its own: locks and switches go by the key
  if (whose === 'other') return new UnityLink({ project: folder, real: realFolder, program: async () => ({ trouble: 'twin' }), why: async () => 'twin', say, wanted: () => false, mark: () => '', changed: () => undefined })
  if (!l || whose === 'none') {
    l?.dispose()
    l = new UnityLink({
      project: folder,
      real: realFolder,
      program: async () => {
        if (unityUpdating(folder)) return { trouble: 'updating' }
        const exe = await findExe()
        const env = await unityEnv()
        const release = holdUnity(folder)
        if (!release) return { trouble: 'updating' }
        if (exe) return { exe, env, release }
        release()
        return { trouble: 'noCli' }
      },
      why: () => whyNot(folder),
      say,
      wanted: () => wanted(key),
      mark: () => editorMark(folder),
      changed: () => changed(key)
    })
    links.set(key, l)
  }
  return l
}

export const unityLinkState = (key: string): { state: ExtLinkState; problem: string } => {
  const l = links.get(key)
  return { state: l?.state ?? 'off', problem: l?.problem ?? '' }
}

/** a run of the project ended, or a room does not use it any more */
export const settleUnityLink = (key: string): void => links.get(key)?.settle()

/** the project's link, or every one ('' = all) */
const some = (key: string): UnityLink[] => [...links].filter(([k]) => !key || k === key).map(([, l]) => l)
const keyOf = (root?: string): string => (root ? projectKey(realFolder(root)) : '')

/** For the Unity CLI / package update (../../claudeCode/unity.ts): is the gate using it, and end the idle connections. */
export const unityLinksUsed = (root?: string): boolean => some(keyOf(root)).some((l) => l.inUse)
export const restUnityLinks = async (root?: string): Promise<boolean> => (await Promise.all(some(keyOf(root)).map((l) => l.rest()))).every(Boolean)
export const unityProjectKey = keyOf
export const unitySeenReady = (root: string): void => some(keyOf(root)).forEach((l) => l.seenReady())

export function disposeUnityLinks(): void {
  for (const l of links.values()) l.dispose()
  links.clear()
}

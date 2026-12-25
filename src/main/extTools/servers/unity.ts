// [cc/ext] Unity, the app's side: which project a room means, whether the CLI and the package are there, and one
// UnityLink per project. The CLI is looked up with the same code as the Unity 연결 window (../../claudeCode/unity.ts).
import type { ExtBlockReason, ExtLinkState } from '../../../shared/ipc'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { detectCwd, findExe, holdUnity, pipelineOf, unityEnv } from '../../claudeCode/unity'
import { realFolder } from '../../claudeCode/roomHelpers'
import { projectKey } from '../gateCore'
import type { ExtProgram } from '../hub'
import { UNITY_TOOLS, busyText, parseChange, unityWord } from './unityCore'
import { UnityLink } from './unityLink'

export const unityProgram: ExtProgram = { name: 'Unity', tools: UNITY_TOOLS, busy: busyText, word: unityWord, result: parseChange }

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

/** Steps ① ② of the Unity window; null = ready. (Whether the editor is open is told by the link.) */
export async function unityNotReady(folder: string): Promise<{ reason: ExtBlockReason; text: string } | null> {
  if (!(await findExe().catch(() => ''))) return { reason: 'not-ready', text: '먼저 위의 ① 에서 Unity CLI 를 설치해 주세요.' }
  return pipelineOf(folder) ? null : { reason: 'not-ready', text: '먼저 위의 ② 에서 이 프로젝트에 연결 패키지를 설치해 주세요.' }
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

export function unityLink(folder: string, key: string, changed: (key: string) => void): UnityLink {
  let l = links.get(key)
  if (!l) {
    l = new UnityLink({
      project: folder,
      real: realFolder,
      program: async () => {
        const exe = await findExe()
        if (!exe) return { problem: 'Unity CLI 를 찾지 못했어요. Unity 창 ① 에서 설치해 주세요.' }
        const env = await unityEnv()
        const release = holdUnity()
        return release ? { exe, env, release } : { problem: 'Unity CLI 를 업데이트하는 중이에요. 잠시 뒤 다시 해 주세요.' }
      },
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

export function disposeUnityLinks(): void {
  for (const l of links.values()) l.dispose()
  links.clear()
}

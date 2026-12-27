// [cc/ext] Are two paths the very same folder? On most disks Game and game are one, on some they are two projects.
import { statSync } from 'node:fs'
import { projectKey } from './gateCore'

export function sameFolder(a: string, b: string): boolean {
  if (a === b) return true
  if (projectKey(a) !== projectKey(b)) return false
  try {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })]
    return x.dev === y.dev && x.ino === y.ino
  } catch {
    return false
  }
}

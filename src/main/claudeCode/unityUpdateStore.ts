// [cc/unity] Unity 도구 자동 업데이트: the small state file (userData/unity-update.json): last check, last result,
// the day an install failed, newest com.unity.pipeline. Written as temp file -> rename. Separate from
// ./unityUpdate.ts so ./unity.ts can read pipelineLatest without an import loop.
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { emptyState, parseState, type UpdateState } from './unityUpdateCore'

const file = (): string => join(app.getPath('userData'), 'unity-update.json')

let cache: UpdateState | null = null

export function readUpdState(): UpdateState {
  if (cache) return cache
  const p = file()
  try {
    cache = existsSync(p) && statSync(p).size < 256 * 1024 ? parseState(JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))) : emptyState()
  } catch {
    cache = emptyState() // broken file: start fresh (it is only bookkeeping)
  }
  return cache
}

export function writeUpdState(patch: Partial<UpdateState>): UpdateState {
  const next = { ...readUpdState(), ...patch }
  cache = next
  const p = file()
  const tmp = `${p}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(tmp, p)
  } catch {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    // kept in memory; the next write tries again
  }
  return next
}

// [cc/unity] Unity 도구 자동 업데이트 (IPC cc:unityUpd*; shown in 도구 점검, ../../renderer/ClaudeCode/UnityUpdate.tsx)
//  - CLI + skills (switch autoUpdate, default on): updateStartDelaySec after the app starts, then every
//    updateIntervalHours, `unity self-update --check`. A newer version is installed (`self-update -y`, then
//    `skill sync <client>` for every client that already has Unity skills) only when nothing uses Unity: no run in a
//    Unity project room, no Unity 작업 후 자동 확인, no Unity 연결 panel action, no unity command of the app.
//    Otherwise it waits (updateRetryBusyMin). A failed install is not tried again by itself that day.
//  - project packages (com.unity.pipeline): only compared and shown; [올리기] goes through cc:unityAction
//    'upgradePipeline' after a confirm box (it changes the project's files).
//  - Unity CLI not on this PC: nothing runs.
//  - every command: the found unity exe + a fixed argument array (./unity.ts runUnity: no shell, windowsHide,
//    time limit, UNITY_NO_AGENT_HINTS=1, stdout only parsed). The renderer sends no paths / commands.
// State: userData/unity-update.json (./unityUpdateStore.ts). Settings: config/unity.default.json + unity.user.json.
// Pure parts: ./unityUpdateCore.ts
import { readFileSync, existsSync, statSync } from 'node:fs'
import { app } from 'electron'
import defaults from '../../../config/unity.default.json'
import type { UnityUpdProject, UnityUpdView } from '../../shared/ipc'
import { notifyDone } from '../activity/notify'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import * as rooms from './rooms'
import { runs } from './runCore'
import {
  config as unityConfig,
  detectCwd,
  extRest,
  extUsing,
  findExe,
  pipelineOf,
  releaseUpdateLock,
  resetUnityCaches,
  setProjectBusyProbe,
  runUnity,
  tryUpdateLock,
  unityActivity,
  upgradeCommand,
  userPath
} from './unity'
import { activeChecks, saveUser } from './unityCheck'
import {
  busyReason,
  decide,
  installFlow,
  isBeta,
  isNewer,
  isVersion,
  localDay,
  mergeUpdateConfig,
  nextDue,
  parseChangelog,
  parseCheck,
  parsePipelineLatest,
  pipelineOutdated,
  resultLine,
  rollbackFlow,
  uniqueProjects,
  type FlowDeps,
  type UpdateConfig
} from './unityUpdateCore'
import { readUpdState, writeUpdState } from './unityUpdateStore'

// ---------- settings ----------

function readUser(): unknown {
  const p = userPath()
  try {
    if (!existsSync(p) || statSync(p).size > 1024 * 1024) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
  } catch {
    return null
  }
}

const updConfig = (): UpdateConfig => mergeUpdateConfig(defaults, readUser())

// ---------- what uses Unity now ----------

/** runs in rooms whose work folder is a Unity project (AI 회의 participant rooms too) */
function unityRunCount(): number {
  let n = 0
  for (const r of runs.values()) {
    const room = rooms.getRoom(r.roomId)
    if (room && detectCwd(room.cwd).isUnity) n++
  }
  return n
}

function busyNow(): string {
  const a = unityActivity()
  return extUsing() || busyReason({ unityRuns: unityRunCount(), checks: activeChecks(), helperBusy: a.helperBusy || a.updating, inflight: a.inflight })
}

/** Takes the update lock, or says what uses Unity. An idle connection of 외부 도구 does not hold the update up: it is ended
 *  first (while a run goes on it stays, the update waits anyway). */
async function claimCli(): Promise<string> {
  if (!busyNow()) await extRest()
  return busyNow() || (tryUpdateLock() ? '' : 'Unity 명령이 실행 중이에요.')
}

// ---------- state in memory ----------

const appStart = Date.now()
let running: UnityUpdView['running'] = ''
let waiting = ''
let cliFound = true
let timer: NodeJS.Timeout | undefined
let nextAt: number | null = null
let quitting = false
const changelogCache = new Map<string, string>()

const show = (a: string): string => (/[\s"]/.test(a) || !a ? `"${a}"` : a)
const cmdLine = (args: string[]): string => ['unity', ...args].map(show).join(' ')

function projects(latest: string): UnityUpdProject[] {
  const list: UnityUpdProject[] = []
  for (const room of rooms.listRooms()) {
    if (room.engine !== 'claude' && room.engine !== 'codex') continue
    let det
    try {
      det = detectCwd(room.cwd)
    } catch {
      continue
    }
    if (!det.isUnity) continue
    list.push({
      roomId: room.id,
      roomName: room.name,
      projectPath: det.projectPath,
      version: '',
      outdated: false,
      command: ''
    })
  }
  // every project is listed: reading one small manifest.json each is cheap
  return uniqueProjects(list).map((p) => {
      const version = pipelineOf(p.projectPath)
      return { ...p, version, outdated: !!version && pipelineOutdated(version, latest), command: upgradeCommand(p.projectPath) }
    })
}

function view(): UnityUpdView {
  const st = readUpdState()
  const cfg = updConfig()
  const flags = unityConfig().extraFlags
  const avail = isNewer(st.latest, st.current)
  return {
    cliFound,
    auto: cfg.autoUpdate,
    current: st.current,
    latest: st.latest,
    updateAvailable: avail,
    latestIsBeta: !!st.latest && isBeta(st.latest),
    lastCheckAt: st.lastCheckAt,
    checkError: st.checkError,
    waiting: avail ? waiting : '',
    failedToday: !!st.failedDay && st.failedDay === localDay(Date.now()),
    skipVersion: st.skipVersion,
    running,
    lastResult: st.lastResult,
    nextCheckAt: nextAt,
    intervalHours: cfg.intervalHours,
    commands: {
      install: cmdLine(['self-update', '-y', ...flags]),
      rollback: cmdLine(['self-update', '--rollback', '-y', ...flags])
    },
    pipelineLatest: st.pipelineLatest,
    projects: projects(st.pipelineLatest),
    optionsFile: userPath()
  }
}

// ---------- running ----------

function flowDeps(exe: string, manual: boolean): FlowDeps {
  let cur = exe
  return {
    run: (args, timeoutMs) => runUnity(cur, args, { timeoutMs }, true),
    refreshExe: async () => {
      resetUnityCaches()
      cur = await findExe(true).catch(() => '')
      return !!cur
    },
    flags: unityConfig().extraFlags,
    timeoutMs: updConfig().updateTimeoutSec * 1000,
    now: () => Date.now(),
    manual
  }
}

function toast(title: string): void {
  try {
    notifyDone('unity-update', 'Unity CLI', () => {
      const w = getMainWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
    }, title)
  } catch {
    /* a toast never breaks the update */
  }
}

/** install now. manual = [지금 업데이트] (also on a day that failed, also a version rolled back from). */
async function install(manual: boolean): Promise<void> {
  const exe = await findExe(true).catch(() => '')
  cliFound = !!exe
  if (!exe) {
    waiting = ''
    if (manual) throw new Error('Unity CLI 를 찾지 못했어요. 먼저 Unity 방의 Unity 연결 패널 ① 에서 설치해 주세요.')
    return
  }
  const reason = await claimCli()
  if (reason) {
    if (manual) throw new Error(`${reason} 끝난 뒤 다시 눌러 주세요.`)
    waiting = reason
    return
  }
  waiting = ''
  running = 'install'
  try {
    const st = readUpdState()
    const r = await installFlow(flowDeps(exe, manual), st.current)
    writeUpdState({
      lastResult: r,
      failedDay: r.ok ? '' : localDay(Date.now()),
      skipVersion: r.ok || manual ? '' : st.skipVersion,
      ...(r.to ? { current: r.to } : {})
    })
    if (r.ok) toast(resultLine(r).replace(/ \([^)]*\)$/, ''))
  } finally {
    releaseUpdateLock()
    running = ''
  }
}

/** `self-update --check` + `pipeline list-versions`; with auto on (and Unity free) the update follows. */
async function check(): Promise<void> {
  if (running) return
  running = 'check'
  let install_ = false
  try {
    const exe = await findExe(true).catch(() => '')
    cliFound = !!exe
    if (!exe) {
      // nothing to update: remember the time only (keeps the interval)
      writeUpdState({ lastCheckAt: Date.now(), checkError: '' })
      waiting = ''
      return
    }
    const flags = unityConfig().extraFlags
    const r = await runUnity(exe, ['self-update', '--check', '--format', 'json', ...flags], { timeoutMs: 60_000 })
    const c = parseCheck(r.stdout, r.code)
    if (!c.ok && r.startError) c.error = `unity 를 실행하지 못했어요: ${r.startError.slice(0, 200)}`
    const p = await runUnity(exe, ['pipeline', 'list-versions', '--format', 'json', ...flags], { timeoutMs: 60_000 })
    const pipe = parsePipelineLatest(p.stdout, p.code)
    const prev = readUpdState()
    const st = writeUpdState({
      lastCheckAt: Date.now(),
      current: c.current || prev.current,
      latest: c.ok ? c.latest : prev.latest,
      checkError: c.ok ? '' : c.error,
      ...(pipe ? { pipelineLatest: pipe } : {})
    })
    const d = decide({
      auto: updConfig().autoUpdate,
      check: c,
      failedDay: st.failedDay,
      today: localDay(Date.now()),
      skipVersion: st.skipVersion,
      busy: busyNow()
    })
    waiting = d === 'wait' ? busyNow() : ''
    install_ = d === 'install'
  } finally {
    running = ''
  }
  if (install_) await install(false)
}

function schedule(): void {
  clearTimeout(timer)
  if (quitting) return
  const cfg = updConfig()
  const st = readUpdState()
  const now = Date.now()
  nextAt = nextDue({
    now,
    appStart,
    startDelaySec: cfg.startDelaySec,
    intervalHours: cfg.intervalHours,
    lastCheckAt: st.lastCheckAt,
    waiting: !!waiting,
    retryMin: cfg.retryBusyMin
  })
  timer = setTimeout(() => void tick(), Math.min(2 ** 31 - 1, Math.max(1000, nextAt - now)))
}

async function tick(): Promise<void> {
  if (quitting) return
  try {
    if (running) return
    // waiting for Unity to be free: only try the install again (the check is still fresh)
    const st = readUpdState()
    if (waiting && updConfig().autoUpdate && isNewer(st.latest, st.current) && st.failedDay !== localDay(Date.now())) {
      await install(false)
    } else {
      waiting = ''
      await check()
    }
  } catch {
    /* next time */
  } finally {
    schedule()
  }
}

// ---------- IPC ----------

/** [올리기] of a project's package: refused while an AI works in that project or a compile check runs */
function projectBusy(root: string): string {
  const key = root.replace(/[\\/]+$/, '').toLowerCase()
  for (const r of runs.values()) {
    const room = rooms.getRoom(r.roomId)
    if (!room) continue
    try {
      const det = detectCwd(room.cwd)
      if (det.isUnity && det.projectPath.replace(/[\\/]+$/, '').toLowerCase() === key) return `'${room.name}' 방에서 AI 가 작업 중이에요.`
    } catch {
      /* not a project */
    }
  }
  return activeChecks() > 0 ? 'Unity 컴파일 자동 확인이 진행 중이에요.' : extUsing(root)
}

export function registerUnityUpdateIpc(): void {
  setProjectBusyProbe(projectBusy)
  app.once('before-quit', () => {
    quitting = true
    clearTimeout(timer)
  })
  schedule()
  handle('cc:unityUpdState', () => view())
  handle('cc:unityUpdSettings', (req) => {
    if (typeof req?.auto !== 'boolean') throw new Error('잘못된 값')
    saveUser({ autoUpdate: req.auto })
    if (!req.auto) waiting = ''
    schedule()
    return view()
  })
  handle('cc:unityUpdCheck', async () => {
    if (running) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    try {
      await check()
    } finally {
      schedule()
    }
    return view()
  })
  handle('cc:unityUpdInstall', async () => {
    if (running) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    try {
      await install(true)
    } finally {
      schedule()
    }
    return view()
  })
  handle('cc:unityUpdRollback', async () => {
    if (running) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    const exe = await findExe(true).catch(() => '')
    if (!exe) throw new Error('Unity CLI 를 찾지 못했어요.')
    const why = await claimCli()
    if (why) throw new Error(`${why} 끝난 뒤 다시 눌러 주세요.`)
    running = 'rollback'
    try {
      const r = await rollbackFlow(flowDeps(exe, true))
      const st = readUpdState()
      // the version rolled back from is not installed again by itself ([지금 업데이트] still can)
      writeUpdState({
        lastResult: r,
        ...(r.to ? { current: r.to } : {}),
        ...(r.ok && isVersion(r.from) ? { skipVersion: r.from } : { skipVersion: st.skipVersion })
      })
      waiting = ''
    } finally {
      releaseUpdateLock()
      running = ''
      schedule()
    }
    return view()
  })
  handle('cc:unityUpdChangelog', async () => {
    const st = readUpdState()
    const lr = st.lastResult
    const version = lr && lr.ok && lr.kind === 'update' && lr.to ? lr.to : st.latest
    const hit = version ? changelogCache.get(version) : undefined
    if (version && hit) return { version, text: hit }
    const exe = await findExe().catch(() => '')
    if (!exe) throw new Error('Unity CLI 를 찾지 못했어요.')
    const args = ['self-update', '--changelog', ...(isVersion(version) ? ['--target', version.replace(/^v/, '')] : []), '--format', 'json', ...unityConfig().extraFlags]
    const r = await runUnity(exe, args, { timeoutMs: 60_000 })
    const c = parseChangelog(r.stdout, r.code)
    if (!c.text) throw new Error(r.startError ? `unity 를 실행하지 못했어요: ${r.startError.slice(0, 200)}` : c.error)
    const v = c.version || version
    if (v) changelogCache.set(v, c.text)
    return { version: v, text: c.text }
  })
}

// [update] "앱 안에서 업데이트하기" + 버전/개발 모드 표시. Owner: electron-shell-dev (src/main/update, src/renderer/Update)

/** Baked in at build time (electron.vite.config.ts define) + runtime facts. */
export interface BuildInfo {
  /** true = installed app (app.isPackaged), false = dev mode (npm run dev / dev.bat) */
  packaged: boolean
  /** app version from package.json (shown as v0.1.0 in the installed app) */
  version: string
  /** git commit the build was made from ('' = unknown, e.g. built without git) */
  commit: string
  shortCommit: string
  /** ISO date of that commit ('' = unknown) */
  commitDate: string
  /** the work folder had uncommitted changes when it was built */
  dirty: boolean
  /** source folder baked in at build time ('' in a team build) */
  builtSourceDir: string
  /** fixed at build time: 'source' = npm run dev / npm run dist (git pull + rebuild), 'team' = npm run dist:team (installer download page) */
  mode: 'source' | 'team'
  /** team build made against a TEST release repository (never a real release) */
  releaseTest: boolean
}

export type UpdateKind =
  | 'unchecked' // not checked yet
  | 'checking'
  | 'latest' // GitHub has nothing new, and this app was built from the newest source
  | 'new-commits' // GitHub has newer commits than the source folder
  | 'rebuild-needed' // source folder is up to date, the installed app is an older build
  | 'unavailable' // could not check (see reason)
  | 'new-release' // team build: a newer installer version is published (see UpdateStatus.release)

export interface NewCommit {
  hash: string
  subject: string
}

export type UpdateStepId = 'check' | 'pull' | 'install' | 'dist'
export type UpdateStepState = 'todo' | 'running' | 'done' | 'skipped' | 'failed'

export interface UpdateStepInfo {
  id: UpdateStepId
  label: string
  state: UpdateStepState
}

/**
 * idle      nothing running
 * running   a step is running
 * blocked   stopped BEFORE changing anything (message explains why)
 * failed    a step failed (failedStep + log); the installed app is untouched
 * cancelled the user stopped it
 * done      finished. Installed app: installer is ready (readyToInstall). Dev mode: pulled, restart dev.bat
 */
export type UpdatePhase = 'idle' | 'running' | 'blocked' | 'failed' | 'cancelled' | 'done'

export interface UpdateRun {
  phase: UpdatePhase
  steps: UpdateStepInfo[]
  /** one-line explanation for blocked / failed / cancelled / done */
  message: string
  failedStep?: UpdateStepId
  /** done + installed app: the new installer file is ready to run */
  readyToInstall: boolean
}

/** team build: the newer version found on the release repository (text only; the page address is built in main) */
export interface UpdateRelease {
  /** digits only, e.g. 0.9.6 */
  version: string
  /** what changed (plain text, length-limited in main) */
  notes: string
}

export interface UpdateStatus {
  build: BuildInfo
  /** folder actually used (settings update.sourceDir, else the build-time folder) */
  sourceDir: string
  /** true = the user chose the folder (settings), false = build-time default */
  sourceDirCustom: boolean
  kind: UpdateKind
  /** why unavailable (easy Korean) */
  reason: string
  checkedAt: number | null
  /** short hash of the source folder's HEAD ('' = unknown) */
  headShort: string
  /** new commits on GitHub (newest first, max 20) */
  commits: NewCommit[]
  /** total new commits on GitHub */
  behind: number
  /** local commits GitHub does not have */
  ahead: number
  run: UpdateRun
  /** team build only: newer version found (kept when a later check fails). null = none */
  release: UpdateRelease | null
  /** team build only: backing up before opening the download page */
  opening: boolean
  /** team build only: why the page was not opened (backup failed ...). '' = none */
  openError: string
}

export interface UpdateBusy {
  /** labels of AI work in progress (working / waiting for approval) */
  labels: string[]
}

export type UpdateStartResult = { ok: true } | { ok: false; message: string }
export type UpdatePickResult = { ok: true } | { ok: false; message: string }
export type UpdateOpenResult = { ok: true } | { ok: false; message: string }
export type UpdateInstallResult = { ok: true } | { ok: false; message: string; busy?: UpdateBusy }

export interface UpdateInvoke {
  'update:getStatus': { req: void; res: UpdateStatus }
  'update:getLog': { req: void; res: string[] }
  /** "지금 확인" (git fetch + compare) */
  'update:check': { req: void; res: UpdateStatus }
  /** opens a folder picker in main; the renderer never sends a path */
  'update:pickSourceDir': { req: void; res: UpdatePickResult }
  /** back to the build-time folder */
  'update:resetSourceDir': { req: void; res: UpdateStatus }
  /** start the update (git pull -> npm install if needed -> dist). Renderer already asked the user to confirm */
  'update:run': { req: void; res: UpdateStartResult }
  'update:cancel': { req: void; res: void }
  /** team build: back up, then open the download page of the checked version. The renderer sends no address or version. */
  'update:openRelease': { req: void; res: UpdateOpenResult }
  /** run the new installer and quit. force = user confirmed even though AI work is in progress */
  'update:installAndQuit': { req: { force?: boolean }; res: UpdateInstallResult }
}

export interface UpdateEvents {
  'update:status': UpdateStatus
  /** new log lines of the running update (batched) */
  'update:log': { lines: string[] }
}

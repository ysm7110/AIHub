// [cc/ext] Blender, the app's side: what a room's work folder means, which open file the room works on, and asking that one Blender.
// The switch and permissions belong to the folder, the work to one open .blend: its real path + this connection + how often a file
// was opened there. Only the person picks it; when any of the three is another one, the room stops and it is picked again.
// A change also needs what `limit` asks for (saved, the app's own add-on, no folder of Blender or of this app in reach, and the
// person opened changing on both sides). Blender plans it, the card shows the plan, and that very plan is sent.
// An export is such a change too, though of the room's folder: its plan also holds the place of the new file (./blenderExport.ts).
// Connection: ./blenderLink.ts · what an answer becomes: ./blenderCore.ts · joins the gate in ../blenderIpc.ts.
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { app } from 'electron'
import more from '../../../../config/external-tools-blender-change.default.json'
import words from '../../../../config/external-tools-blender.default.json'
import type { ExtCardInfo, ExtFileRow, ExtFilesView } from '../../../shared/ipc'
import { realFolder } from '../../claudeCode/roomHelpers'
import { foldersOverlap } from '../../codex/collabCore'
import { sameFolder } from '../folder'
import { canChange, projectKey, type ExtRefuse } from '../gateCore'
import type { ExtHost, ExtPick, ExtPicks } from '../host'
import type { ExtLink, ExtPlanDone, ExtPlanned, ExtPlans, ExtProgram } from '../hub'
import { getFile, setFile } from '../store'
import { BLENDER_LABELS, BLENDER_OPS, BLENDER_TOOLS, EXPORT_TOOL, answerText, errorText, exportNames, fitCapture } from './blenderCore'
import { isBlenderMcp, blenderUse } from './blenderDirect'
import { findPlace, writeNew, type ExportPlace } from './blenderExport'
import { blenderProblem, blenders, callBlender, disposeBlender, planBlender, planExport, runBlenderPlan, runExport, type Blender, type BlenderExportPlan, type BlenderPlan, type PlanValue } from './blenderLink'
import { blenderReady } from './blenderSetup'
import { LinkSlow, NotSent, type McpAnswer } from './stdioClient'
import { quoted } from './toolCore'

const ID = 'blender'
const W = words.files
const C = more.card

/** 'Blender 5.3' */
export const blenderName = (version: string): string => `Blender ${version.split('.').slice(0, 2).join('.')}`

// ---------- the open file a room works on ----------

/** this very state of an open file: the connection, how often a file was opened there, and the file */
const markOf = (b: Blender): string => createHash('sha256').update(JSON.stringify([b.id, b.opens, b.file])).digest('hex').slice(0, 32)
/** … as the gate's key (../index.ts own()) */
const keyOf = (b: Blender): string => `${ID}\n${markOf(b)}`
const byKey = (key: string): Blender | undefined => blenders().find((b) => keyOf(b) === key)

/** is the real file in the real folder? */
function inside(folder: string, file: string): boolean {
  // not by the letters: Game and game may be two folders side by side
  for (let at = dirname(file); ; at = dirname(at)) {
    if (sameFolder(at, folder)) return true
    if (dirname(at) === at) return false
  }
}

/** why a room of the folder may not use it ('' = it may) */
function problemOf(b: Blender, all: readonly Blender[], folder: string): string {
  if (!b.trusted) return W.untrusted
  if (!b.file) return b.name === W.unsavedName ? '' : W.lost
  if (!inside(folder, b.file)) return W.outside
  return all.some((o) => o.id !== b.id && o.file && sameFolder(o.file, b.file)) ? W.twice : ''
}

/** room id -> the file it works on. Only in memory: a new start of the app means a new connection anyway */
interface Bound {
  folder: string
  mark: string
  id: string
  /** it was another state once: only the person's next choice counts, also when it looks the same again */
  over?: true
}
const bound = new Map<string, Bound>()

/** The room's file as it is now. auto = nothing was picked yet, but there is just one that can be meant */
function find(roomId: string, folder: string, on: boolean): { b: Blender; auto: boolean } | { problem: string } {
  const all = blenders()
  const mine = bound.get(roomId)
  if (mine?.folder === folder) {
    const b = all.find((x) => markOf(x) === mine.mark)
    if (!b) mine.over = true
    if (!b || mine.over) return { problem: all.some((x) => x.id === mine.id) ? W.moved : W.gone }
    const problem = problemOf(b, all, folder)
    return problem ? { problem } : { b, auto: false }
  }
  if (!all.length) return { problem: W.none }
  const saved = all.filter((b) => b.file && inside(folder, b.file))
  const last = getFile(roomId, ID)
  const wanted = saved.filter((b) => !last || sameFolder(b.file, last))
  // the only one in the folder, and not another one than the room had
  if (saved.length === 1 && wanted.length === 1) {
    const problem = problemOf(wanted[0], all, folder)
    if (problem) return { problem }
    if (on) bind(roomId, folder, wanted[0])
    return { b: wanted[0], auto: true }
  }
  if (last && !wanted.length) return { problem: W.closed.replace('{name}', () => basename(last)) }
  if (saved.length) return { problem: saved.every((b) => problemOf(b, all, folder)) ? problemOf(saved[0], all, folder) : W.pick }
  return { problem: all.some((b) => !b.file && !problemOf(b, all, folder)) ? W.pick : W.nothing }
}
function bind(roomId: string, folder: string, b: Blender): void {
  if (getFile(roomId, ID) !== b.file) setFile(roomId, ID, b.file)
  bound.set(roomId, { folder, mark: markOf(b), id: b.id })
}

export const blenderPicks: ExtPicks = {
  now: (roomId, folder, on): ExtPick => {
    const f = find(roomId, folder, on)
    return 'problem' in f ? f : { key: keyOf(f.b), file: f.b.file, name: f.b.name }
  },
  view: (roomId, folder, on): ExtFilesView => {
    const f = find(roomId, folder, on)
    const all = blenders()
    const list = all.map((b): ExtFileRow => {
      const text = problemOf(b, all, folder)
      const place = b.file && inside(folder, b.file) ? dirname(relative(folder, b.file)) : ''
      return { id: markOf(b), name: b.name === W.unsavedName ? '' : b.name, place: place === '.' ? '' : place, saved: !!b.file, edit: b.edit, program: blenderName(b.version), usable: !text, text: text || (b.file ? '' : W.unsaved) }
    })
    list.sort((a, b) => Number(b.saved) - Number(a.saved) || a.name.localeCompare(b.name, 'ko'))
    if ('problem' in f) return { picked: '', text: f.problem, list }
    return { picked: markOf(f.b), text: f.b.file ? '' : W.unsavedPicked, list }
  },
  choose: (roomId, folder, id): void => {
    const all = blenders()
    const b = all.find((x) => markOf(x) === id)
    const problem = b ? problemOf(b, all, folder) : W.changed
    if (!b || problem) throw new Error(problem)
    bind(roomId, folder, b)
  }
}

// ---------- why a room may only look ----------

/** a folder's real place, also when the last parts of it are not there (yet). Throws when it cannot be told */
function realPlace(path: string): string {
  if (!isAbsolute(path)) throw new Error('not a place')
  try {
    return realpathSync.native(path)
  } catch (e) {
    const up = dirname(path)
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || up === path) throw e
    return join(realPlace(up), basename(path))
  }
}
/** What a room that may write in its folder must not reach: the add-on, Blender's settings (it starts code from there) and the app's
 *  own data. The variables are the ones Blender itself goes by. */
function kept(b: Blender): string[] {
  const { env } = process
  const own = env.BLENDER_USER_RESOURCES || join(env.APPDATA || env.HOME || '', 'Blender Foundation', 'Blender', b.version.split('.').slice(0, 2).join('.'))
  return [b.addonDir, own, env.BLENDER_USER_CONFIG, env.BLENDER_USER_SCRIPTS, env.BLENDER_USER_EXTENSIONS, app.getPath('userData')].filter((p): p is string => !!p)
}

/** ../host.ts ExtHost.limit. Looked up on the disk and in the list each time: nothing of it is remembered */
function limit(roomId: string, folder: string): string {
  const f = find(roomId, folder, false)
  if ('problem' in f) return f.problem
  const { b } = f
  if (!b.file) return W.unsaved
  try {
    const room = realpathSync.native(folder)
    if (kept(b).some((p) => foldersOverlap(room, realPlace(p)))) return more.limits.overlap
    // still the very file, and still in the folder: a part of its path may be a link by now
    const file = realpathSync.native(b.file)
    if (!sameFolder(file, b.file) || !inside(room, file)) return W.outside
  } catch {
    return more.limits.unknown
  }
  return b.edit === 'open' ? '' : b.edit === 'view' ? more.limits.view : more.limits.checking
}

// ---------- changing it ----------

/** why nothing was done, for the gate. Only what is said before anything is changed: whatever is not here may have been done */
const NOT_DONE: Readonly<Record<string, ExtRefuse>> = {
  ...Object.fromEntries(['moved', 'stale', 'not-open', 'late'].map((w) => [w, 'changed-meanwhile'])),
  ...Object.fromEntries(['busy', 'checking', 'rendering', 'windows', 'not-object-mode', 'no-undo'].map((w) => [w, 'editor-busy'])),
  ...Object.fromEntries(['gone', 'aborted', 'untrusted'].map((w) => [w, 'not-connected'])),
  ...Object.fromEntries(['no-object', 'unsaved', 'linked', 'locked', 'animated', 'constrained', 'delta', 'rotation-mode', 'not-mesh', 'shared-mesh', 'slots', 'other-scene'].map((w) => [w, 'target'])),
  'bad-args': 'bad-args',
  'bad-op': 'unknown-tool'
}
/** … of a plan, which changes nothing whatever comes of it */
const NO_PLAN: Readonly<Record<string, ExtRefuse>> = { ...NOT_DONE, timeout: 'editor-busy' }

const shownValue = (key: string, v: PlanValue): string =>
  v === null ? C.none : Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? (key === 'kind' && (C.kinds as Record<string, string>)[v]) || quoted(v, 255) : String(v)

/** The whole plan as the card shows it: what it is about first, then each value, before and after. */
export function planCard(file: string, p: BlenderPlan): ExtCardInfo['values'] {
  const line = (key: string, value: string): ExtCardInfo['values'][number] => ({ label: (C.labels as Record<string, string>)[key] ?? key, value })
  const has = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key)
  const next: Record<string, PlanValue> = { ...p.names, ...p.after }
  const about = Object.keys(p.names).filter((k) => !has(p.before, k))
  const rest = [...new Set([...Object.keys(p.before), ...Object.keys(p.after)])].filter((k) => !about.includes(k))
  // the material that is taken off is not lost (the add-on sees to it)
  const kept = p.op === 'set_color' && typeof p.before.material === 'string' ? [{ label: C.oldMaterial, value: C.oldKept }] : []
  return [
    { label: C.file, value: quoted(file, 1000) },
    ...about.map((k) => line(k, quoted(p.names[k], 255))),
    ...rest.map((k) => {
      const to = has(next, k) ? shownValue(k, next[k]) : C.none
      return line(k, has(p.before, k) ? C.change.replace(/\{(before|after)\}/g, (_, w) => (w === 'before' ? shownValue(k, p.before[k]) : to)) : to)
    }),
    ...kept
  ]
}

/** where the file lies in the room's folder: two files of one name are told apart */
const placeIn = (folder: string, file: string): string => {
  const at = relative(folder, file)
  return !at || at.startsWith('..') || isAbsolute(at) ? file : at
}

// ---------- a copy of objects as a new .fbx ----------

const X = more.export
/** all of an approved export: what Blender will put into it, and where the app will write it */
interface ExportPlan {
  blender: BlenderExportPlan
  place: ExportPlace
}
const isExport = (plan: unknown): plan is ExportPlan => !!plan && typeof plan === 'object' && 'place' in plan
/** until the app writes, nothing was done whatever went wrong */
const exportRefused = (why: string): ExtRefuse => (Object.prototype.hasOwnProperty.call(NO_PLAN, why) ? NO_PLAN[why] : why === 'export-busy' ? 'editor-busy' : 'target')

export function exportCard(file: string, p: BlenderExportPlan, place: ExportPlace): ExtCardInfo['values'] {
  return [
    { label: C.file, value: quoted(file, 1000) },
    { label: C.labels.scene, value: quoted(p.scene, 255) },
    { label: X.card.objects.replace('{count}', String(p.objects.length)), value: p.objects.map((n) => quoted(n, 255)).join(', ') },
    { label: X.card.faces, value: p.faces.toLocaleString('en-US') },
    { label: X.card.made, value: quoted(place.file, 1000) },
    { label: X.card.holds, value: X.card.holdsText },
    { label: X.card.undo, value: X.card.undoText }
  ]
}

async function makeExport(b: Blender, args: Record<string, unknown>, signal: AbortSignal, folder: string): Promise<ExtPlanned> {
  const names = exportNames(args.names)
  if (!names) return { ok: false, why: 'bad-args', text: X.badNames }
  // the cheap look first: a place that is no good needs no work of Blender
  const at = findPlace(folder, String(args.path))
  if (!at.ok) return { ok: false, why: 'target', text: at.text }
  const got = await planExport(b.id, names, { file: b.file, opens: b.opens }, signal)
  if (!got.ok) return { ok: false, why: exportRefused(got.why), text: got.text }
  const plan: ExportPlan = { blender: got.plan, place: at.place }
  return { ok: true, plan, values: exportCard(placeIn(folder, b.file), got.plan, at.place) }
}

async function doExport(b: Blender, p: ExportPlan, signal: AbortSignal, still: () => (ExtPlanDone & { did: 'no' }) | null): Promise<ExtPlanDone> {
  const target = { file: b.file, opens: b.opens }
  const got = await runExport(b.id, p.blender, target, signal)
  if (!got.ok) return { did: 'no', why: exportRefused(got.why), text: got.text }
  // From here to the end nothing is waited for. Fetching took a while: may it still be done, and is it still that file?
  // (aborted = the room was told already that no answer came)
  if (signal.aborted) return { did: 'no', why: 'expired', text: '' }
  const no = still()
  if (no) return no
  const problem = blenderProblem(b.id, target)
  if (problem) return { did: 'no', why: exportRefused(problem), text: errorText(problem) }
  const written = writeNew(p.place, got.data)
  if (written.did === 'left') return { did: 'unsure', text: X.left.replace('{file}', () => quoted(p.place.file, 1000)) }
  if (written.did === 'no') return { did: 'no', why: 'target', text: written.text }
  const kb = Math.max(1, Math.round(got.data.length / 1024)).toLocaleString('en-US')
  // (in one go: the name itself may read "{size}")
  const text = X.done.replace(/\{(file|size)\}/g, (_, what) => (what === 'file' ? quoted(p.place.file, 1000) : `${kb}KB`))
  return { did: 'yes', text: p.blender.nested ? `${text} ${X.nested}` : text }
}

const plans: ExtPlans = {
  make: async (project, def, args, signal, folder) => {
    const b = byKey(project)
    if (!b) return { ok: false, why: 'not-connected', text: errorText('gone') }
    if (def.name === EXPORT_TOOL) return makeExport(b, args, signal, folder)
    const got = await planBlender(b.id, BLENDER_OPS[def.name], args, { file: b.file, opens: b.opens }, signal)
    if (!got.ok) return { ok: false, why: NO_PLAN[got.why] ?? 'target', text: got.text }
    try {
      return { ok: true, plan: got.plan, values: planCard(b.file ? placeIn(folder, b.file) : b.name, got.plan) }
    } catch {
      return { ok: false, why: 'target', text: more.badPlan }
    }
  },
  run: async (project, plan, signal, still) => {
    const b = byKey(project)
    if (!b) return { did: 'no', why: 'not-connected', text: errorText('gone') }
    if (isExport(plan)) return doExport(b, plan, signal, still)
    const p = plan as BlenderPlan
    const got = await runBlenderPlan(b.id, p, { file: b.file, opens: b.opens }, signal)
    if (!got.ok && got.why === 'undone') return { did: 'undone', text: got.text }
    if (!got.ok) return Object.prototype.hasOwnProperty.call(NOT_DONE, got.why) ? { did: 'no', why: NOT_DONE[got.why], text: got.text } : { did: 'unsure' }
    // it must say that this very thing was done
    const said = got.data as { done?: unknown; op?: unknown; object?: unknown } | null
    if (said?.done !== true || said.op !== p.op || said.object !== p.names.object) return { did: 'unsure' }
    return { did: 'yes', text: more.done.replace('{object}', () => quoted(p.names.object, 255)) }
  }
}

// ---------- asking it ----------

const none = { ok: false as const, why: 'not-connected' as const, text: errorText('gone') }
/** For looking (what changes goes by `plans`): there is no state or scene to keep. */
const linkTo = (key: string): ExtLink => ({
  ensure: async () => (byKey(key) ? { ok: true, gen: 1 } : none),
  verdict: (tool) => BLENDER_TOOLS.find((t) => t.name === tool)?.kind ?? null,
  editor: () => '',
  look: async () => none,
  menus: async () => none,
  where: async () => '',
  gone: async () => false,
  call: async (_gen, tool, args, _timeout, go): Promise<McpAnswer> => {
    const b = byKey(key)
    if (!b || (go && !go()) || BLENDER_TOOLS.find((t) => t.name === tool)?.kind !== 'read') throw new NotSent('not this file any more')
    const a = await callBlender(b.id, BLENDER_OPS[tool], args, undefined, { file: b.file, opens: b.opens })
    if (!a.ok) {
      if (a.why === 'timeout') throw new LinkSlow(a.text)
      return { text: a.text, isError: true }
    }
    // (a picture: checked by `picture` below)
    return tool === 'blender_capture' ? { text: JSON.stringify(a.data), isError: false } : answerText(a.data)
  },
  hold: () => ({ release: () => undefined })
})

const program: ExtProgram = {
  name: 'Blender',
  locks: '이 파일을',
  tools: BLENDER_TOOLS,
  plans,
  picture: (_tool, call) =>
    fitCapture(async (args) => {
      const a = await call(args)
      return a.isError ? { ok: false, why: 'failed', text: a.text } : { ok: true, data: JSON.parse(a.text) as unknown }
    }),
  refuse: () => '',
  // the other way to change something (Unity's): never asked
  busy: () => '',
  passing: () => false,
  word: (_field, value) => value,
  result: () => null,
  reads: () => undefined,
  prepare: async () => undefined,
  untouched: () => false,
  failure: () => null,
  stage: async () => null,
  proved: async () => false,
  saved: async () => 'no',
  made: () => null,
  stopNotes: [],
  check: () => ({ problem: errorText('bad-op') })
}

async function test(key: string, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
  const b = byKey(key)
  if (!b) return { ok: false, text: W.changed }
  try {
    const a = await callBlender(b.id, 'status', {}, signal, { file: b.file, opens: b.opens })
    if (!a.ok) return { ok: false, text: a.text }
    const count = (a.data as { objects?: unknown } | null)?.objects
    if (!Number.isInteger(count)) return { ok: false, text: words.testBad }
    return { ok: true, text: words.test.replace('{name}', () => b.name).replace('{count}', String(count)) }
  } catch {
    return { ok: false, text: words.testBad }
  }
}

// ---------- the program for the gate ----------

const lines = (list: readonly string[], values: Record<string, string>): string => list.join('\n').replace(/\{(project|why)\}/g, (_, k: string) => values[k] ?? '')

export const blenderHost: ExtHost = {
  id: ID,
  program,
  project: (cwd) => {
    try {
      if (!isAbsolute(cwd) || !statSync(cwd).isDirectory()) return null
      const folder = realFolder(cwd)
      return { folder, key: projectKey(folder) }
    } catch {
      return null
    }
  },
  // a folder has no number of its own; what may be opened is looked at file by file
  guid: () => 'folder',
  notReady: async () => {
    // a connected one proves more than what is installed where
    if (blenders().some((b) => b.trusted)) return null
    const r = blenderReady()
    return r.state === 'ready' || r.state === 'closed' ? null : { reason: 'not-ready', text: r.text }
  },
  link: (_folder, key) => linkTo(key),
  linkState: () => ({ state: 'off', problem: '' }),
  settle: () => undefined,
  dispose: disposeBlender,
  lead: (folder, access, why) => lines(canChange(access) ? words.hint.flatMap((l) => (l.includes('{why}') ? more.hint : [l])) : words.hint, { project: folder, why }),
  closed: (why) => lines(words.hintClosed, { why }),
  unpicked: (why) => lines(words.hintUnpicked, { why }),
  // every change has its card, also in a room with 수정 허용
  max: 'ask',
  limit,
  direct: { server: isBlenderMcp, use: blenderUse, deny: words.deny },
  picks: blenderPicks,
  test,
  words: (text) => text.replace(/Unity/g, 'Blender').replace(/(?:Blender|이) 프로젝트/g, (m) => (m.startsWith('이') ? '이 작업 폴더' : '작업 폴더')),
  labels: BLENDER_LABELS,
  reasons: { ...words.reasons, undone: more.undone },
  noProject: words.noProject
}

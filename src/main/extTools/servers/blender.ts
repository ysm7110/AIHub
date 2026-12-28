// [cc/ext] Blender, the app's side: what a room's work folder means, which open file the room works on, and asking that one Blender.
// The switch and permissions belong to the folder, the work to one open .blend: its real path + this connection + how often a file
// was opened there. Only the person picks it; when any of the three is another one, the room stops and it is picked again.
// Connection: ./blenderLink.ts · what an answer becomes: ./blenderCore.ts · joins the gate in ../blenderIpc.ts.
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative } from 'node:path'
import words from '../../../../config/external-tools-blender.default.json'
import type { ExtFileRow, ExtFilesView } from '../../../shared/ipc'
import { realFolder } from '../../claudeCode/roomHelpers'
import { sameFolder } from '../folder'
import { projectKey } from '../gateCore'
import type { ExtHost, ExtPick, ExtPicks } from '../host'
import type { ExtLink, ExtProgram } from '../hub'
import { getFile, setFile } from '../store'
import { BLENDER_LABELS, BLENDER_OPS, BLENDER_TOOLS, answerText, errorText, fitCapture } from './blenderCore'
import { isBlenderMcp, blenderUse } from './blenderDirect'
import { blenders, callBlender, disposeBlender, type Blender } from './blenderLink'
import { blenderReady } from './blenderSetup'
import { LinkSlow, NotSent, type McpAnswer } from './stdioClient'

const ID = 'blender'
const W = words.files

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
      return { id: markOf(b), name: b.name === W.unsavedName ? '' : b.name, place: place === '.' ? '' : place, saved: !!b.file, program: blenderName(b.version), usable: !text, text: text || (b.file ? '' : W.unsaved) }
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

// ---------- asking it ----------

const none = { ok: false as const, why: 'not-connected' as const, text: errorText('gone') }
/** Only looking so far: there is no state, scene or lock to keep. */
const linkTo = (key: string): ExtLink => ({
  ensure: async () => (byKey(key) ? { ok: true, gen: 1 } : none),
  verdict: (tool) => BLENDER_TOOLS.find((t) => t.name === tool)?.kind ?? null,
  look: async () => none,
  menus: async () => none,
  where: async () => '',
  gone: async () => false,
  call: async (_gen, tool, args, _timeout, go): Promise<McpAnswer> => {
    const b = byKey(key)
    if (!b || (go && !go())) throw new NotSent('not this file any more')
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
  tools: BLENDER_TOOLS,
  picture: (_tool, call) =>
    fitCapture(async (args) => {
      const a = await call(args)
      return a.isError ? { ok: false, why: 'failed', text: a.text } : { ok: true, data: JSON.parse(a.text) as unknown }
    }),
  refuse: () => '',
  // changes: there are none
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
  lead: (folder, _access, why) => lines(words.hint, { project: folder, why }),
  closed: (why) => lines(words.hintClosed, { why }),
  unpicked: (why) => lines(words.hintUnpicked, { why }),
  max: 'read',
  direct: { server: isBlenderMcp, use: blenderUse, deny: words.deny },
  picks: blenderPicks,
  test,
  words: (text) => text.replace(/Unity/g, 'Blender').replace(/(?:Blender|이) 프로젝트/g, (m) => (m.startsWith('이') ? '이 작업 폴더' : '작업 폴더')),
  labels: BLENDER_LABELS,
  reasons: words.reasons,
  noProject: words.noProject
}

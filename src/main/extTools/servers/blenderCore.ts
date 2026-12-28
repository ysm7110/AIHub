// [cc/ext] The Blender tools (pure): five that only look, three that change (make a basic object, move it, color it) and one that
// saves a copy of objects as a new .fbx in the room's folder (./blenderExport.ts).
// What the AI may ask, what goes to the add-on, what a plan of a change may look like, and how an answer becomes the text
// (or picture) the AI gets. Everything that comes from Blender is checked here; names in a file
// are data, never instructions. Numbers and words: config/blender.default.json.
import words from '../../../../config/blender.default.json'
import changeWords from '../../../../config/external-tools-blender-change.default.json'
import more from '../../../../config/external-tools-blender.default.json'
import type { BlenderExportPlan, BlenderPlan, PlanValue } from './blenderLink'
import { HIDDEN_RE, checkArgs, hasUnseen, type ExtArgs, type ExtToolDef } from './toolCore'

const look = (name: string, desc: string, fields: ExtToolDef['fields'] = {}, more: Partial<ExtToolDef> = {}): ExtToolDef => ({ name, kind: 'read', desc, fields, serverRequired: [], ...more })

const KINDS = ['cube', 'sphere', 'cylinder', 'cone', 'plane'] as const
const LOCATION_MAX = 100_000
const ROTATION_MAX = 36_000
const SCALE_MIN = 0.001
const SCALE_MAX = 1000

const change = (name: string, desc: string, fields: ExtToolDef['fields'], extra: Partial<ExtToolDef> = {}): ExtToolDef => ({ name, kind: 'change', desc, fields, serverRequired: [], ...extra })
const where = (required: boolean): ExtToolDef['fields'] => ({
  location: { type: 'vec3', limit: LOCATION_MAX, required, desc: 'Local location [x, y, z] in Blender units (Z is up)', label: '위치' },
  rotation: { type: 'vec3', limit: ROTATION_MAX, required, desc: 'Local XYZ rotation in degrees', label: '회전(도)' },
  scale: { type: 'vec3', limit: SCALE_MAX, required, desc: `Scale, each ${SCALE_MIN} to ${SCALE_MAX}`, label: '크기 배율' }
})

// ---------- what may be exported, and where to ----------

const X = changeWords.export
export const EXPORT_MAX = 20
export const EXPORT_FACES = 500_000
/** of the file */
export const EXPORT_BYTES = 64 * 1024 * 1024
/** of one part of it, as the add-on cuts it (fbx.py PART) */
export const EXPORT_PART = 3 * 1024 * 1024

/** the objects asked for: 1 to 20 names, each once. null = not so */
export function exportNames(raw: unknown): string[] | null {
  let list: unknown
  try {
    list = typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    return null
  }
  if (!Array.isArray(list) || !list.length || list.length > EXPORT_MAX || new Set(list).size !== list.length) return null
  return list.every((v) => typeof v === 'string' && v && v.length <= 255 && !HIDDEN_RE.test(v)) ? (list as string[]) : null
}

/** names Windows keeps for devices, with any ending */
const DEVICE_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i
/** the parts of a path below the room's folder to a new .fbx, by its letters alone, or what is wrong with it */
export function exportParts(path: string): string[] | { why: string } {
  const parts = path.split(/[\\/]/)
  // also a drive (C:), another stream of a file (a:b), an absolute path (an empty first part), and going up
  if (parts.some((p) => !p || p.length > 200 || /[<>:"|?*]/.test(p) || /^\s|[\s.]$/.test(p) || DEVICE_RE.test(p) || HIDDEN_RE.test(p) || hasUnseen(p))) return { why: X.badPath }
  if (parts.some((p) => p.toLowerCase() === '.git')) return { why: X.git }
  return /[^.\s].*\.fbx$/i.test(parts[parts.length - 1]) ? parts : { why: X.ending }
}

export const BLENDER_TOOLS: readonly ExtToolDef[] = [
  look('blender_status', 'The open Blender file: name, saved or not, version, mode, number of objects.'),
  look('blender_list_objects', 'The objects of the open scene (at most 500): name, type, parent, visible, selected.'),
  look('blender_get_object', 'One object of the open scene: location, rotation, scale, size, vertex and face counts, materials, modifiers.', {
    name: { type: 'string', max: 255, required: true, desc: 'The exact name of the object', label: '물체' }
  }),
  look('blender_list_materials', 'The materials of the file: name, base color (null = from a texture or nodes), objects that use it.'),
  look('blender_capture', 'A picture of one 3D view as the person has it now (not the whole window).', {}, { picture: true }),
  change('blender_create_object', 'Make one basic object (size 2) in the active collection. A name that is taken gets a number. The person approves it first; the file is not saved.', {
    kind: { type: 'string', max: 10, oneOf: KINDS, required: true, desc: 'What to make', label: '모양' },
    name: { type: 'string', max: 63, desc: 'Name of the new object', label: '이름' },
    ...where(false)
  }),
  change('blender_set_transform', 'Set the local location, XYZ rotation and / or scale of one object (absolute values, not added). The person approves it first; the file is not saved.', { name: { type: 'string', max: 255, required: true, desc: 'The exact name of the object', label: '물체' }, ...where(false) }, { anyOf: ['location', 'rotation', 'scale'] }),
  change('blender_set_color', 'Give one mesh object a NEW material with this color (an existing material is not edited). Not for meshes shared by several objects or with several material slots.', {
    name: { type: 'string', max: 255, required: true, desc: 'The exact name of the object', label: '물체' },
    color: { type: 'vec3', limit: 1, required: true, desc: 'Base color [r, g, b], each 0 to 1', label: '색' }
  }),
  change('blender_export_fbx', "Save mesh objects as ONE new .fbx file in this room's work folder, set up for Unity (shape with modifiers applied; no textures, rig or animation). Only the objects named: children are not added by themselves. Nothing in Blender changes. An existing file is never replaced. The person approves it first.", {
    names: { type: 'string', max: 12_000, required: true, test: (s) => (exportNames(s) ? null : X.badNames), desc: `The exact names of 1 to ${EXPORT_MAX} objects as a JSON array in one text, e.g. ["Body","Arm"]`, label: '물체' },
    path: { type: 'string', max: 300, required: true, test: (s) => ((p) => ('why' in p ? p.why : null))(exportParts(s)), desc: 'The new file: its path in the work folder of this room, e.g. models/robot.fbx. The folder must exist and must not be inside a Unity project (Assets …)', label: '만들 파일' }
  })
]

export const EXPORT_TOOL = 'blender_export_fbx'

export type BlenderOp = 'status' | 'list_objects' | 'get_object' | 'list_materials' | 'capture' | 'export_fbx' | BlenderChange
export type BlenderChange = BlenderPlan['op']
const CHANGES: readonly string[] = ['create_object', 'set_transform', 'set_color'] satisfies BlenderChange[]
export const isChange = (op: unknown): op is BlenderChange => typeof op === 'string' && CHANGES.includes(op)

/** tool name -> the add-on's op. There is no other. */
export const BLENDER_OPS: Readonly<Record<string, BlenderOp>> = {
  blender_status: 'status',
  blender_list_objects: 'list_objects',
  blender_get_object: 'get_object',
  blender_list_materials: 'list_materials',
  blender_capture: 'capture',
  blender_create_object: 'create_object',
  blender_set_transform: 'set_transform',
  blender_set_color: 'set_color',
  blender_export_fbx: 'export_fbx'
}

export const BLENDER_LABELS: Readonly<Record<string, string>> = { ...words.labels, ...more.edit.labels }

const ERRORS: Readonly<Record<string, string>> = { ...words.errors, ...more.edit.errors }
export const errorText = (why: string): string => (Object.prototype.hasOwnProperty.call(ERRORS, why) ? ERRORS[why] : ERRORS.failed)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** the values of a change, checked: a copy, or null */
export function changeArgs(op: string, args: unknown): ExtArgs | null {
  const def = isChange(op) ? BLENDER_TOOLS.find((d) => BLENDER_OPS[d.name] === op) : undefined
  if (!def) return null
  const got = checkArgs(def, args)
  if (!got.ok) return null
  const { scale, color } = got.args as { scale?: number[]; color?: number[] }
  if (scale && !scale.every((v) => v >= SCALE_MIN)) return null
  if (color && !color.every((v) => v >= 0)) return null
  return got.args
}

/** what goes to the add-on for one op that only looks: a copy with nothing but the known values, or null */
export function opArgs(op: string, args: unknown): ExtArgs | null {
  const def = BLENDER_TOOLS.find((d) => BLENDER_OPS[d.name] === op)
  if (def?.kind !== 'read') return null
  if (op === 'capture') {
    // the app's own value, never the AI's
    const edge = isObj(args) ? args.maxEdge : undefined
    if (isObj(args) && Object.keys(args).some((k) => k !== 'maxEdge')) return null
    if (edge === undefined) return { maxEdge: words.capture.maxEdge }
    return Number.isInteger(edge) && (edge as number) >= 64 && (edge as number) <= 1568 ? { maxEdge: edge } : null
  }
  // an object's name may hold anything Blender allows but control and invisible characters
  const got = checkArgs(def, args)
  return got.ok ? got.args : null
}

export interface BlenderFile {
  /** as Blender says it ('' = never saved) */
  file: string
  opens: number
  dirty: boolean
  mode: string
}

export interface BlenderHello extends BlenderFile {
  pid: number
  version: string
  /** the folder the running add-on was loaded from, as it says */
  dir: string
}

const MODE_RE = /^[A-Z_]{1,40}$/

export function parseState(raw: unknown): BlenderFile | null {
  if (!isObj(raw)) return null
  const { file, opens, dirty, mode } = raw
  if (typeof file !== 'string' || file.length > 1000 || file.includes('\0')) return null
  if (!Number.isInteger(opens) || (opens as number) < 0 || typeof dirty !== 'boolean' || typeof mode !== 'string' || !MODE_RE.test(mode)) return null
  return { file, opens: opens as number, dirty, mode }
}

export function parseHello(raw: unknown): BlenderHello | null {
  const state = parseState(raw)
  if (!state || !isObj(raw)) return null
  const { pid, version, dir } = raw
  if (typeof dir !== 'string' || !dir || dir.length > 1000 || dir.includes('\0') || /^[\\/]{2}/.test(dir)) return null
  if (!Number.isInteger(pid) || (pid as number) <= 0 || typeof version !== 'string' || !/^\d{1,2}\.\d{1,2}\.\d{1,3}$/.test(version)) return null
  return { ...state, pid: pid as number, version, dir }
}

const planValue = (v: unknown): v is PlanValue =>
  v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 255) || (Array.isArray(v) && v.length <= 4 && v.every((x) => typeof x === 'number' && Number.isFinite(x)))

const record = <T>(raw: unknown, keys: readonly string[], ok: (v: unknown) => v is T): Record<string, T> | null => {
  if (!isObj(raw) || Object.keys(raw).some((k) => !keys.includes(k)) || !Object.values(raw).every(ok)) return null
  return { ...raw } as Record<string, T>
}
const short = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= 255

/** the add-on's plan, checked against what was asked: what the card shows must be what was asked for. null = not so */
export function parsePlan(raw: unknown, op: string, args: ExtArgs): BlenderPlan | null {
  if (!isObj(raw) || !isChange(op) || raw.op !== op || typeof raw.mark !== 'string' || !/^[0-9a-f]{64}$/.test(raw.mark)) return null
  const before = record(raw.before, ['location', 'rotation', 'scale', 'material', 'color'], planValue)
  const after = record(raw.after, ['kind', 'location', 'rotation', 'scale', 'color'], planValue)
  const names = record(raw.names, ['object', 'collection', 'scene', 'material'], short)
  if (!before || !after || !names?.object) return null
  for (const [k, v] of Object.entries(args)) if (k !== 'name' && JSON.stringify(after[k]) !== JSON.stringify(v)) return null
  // nothing but what was asked for (a new object also says where it is put when that was left out)
  if (op !== 'create_object' && (Object.keys(after).some((k) => !(k in args)) || names.object !== args.name)) return null
  // everything the card must tell is there, and nothing else
  const has = (o: object, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k))
  const vec = (v: PlanValue): boolean => Array.isArray(v) && v.length === 3
  const spots = ['location', 'rotation', 'scale']
  if (op === 'create_object') {
    if (!has(names, ['object', 'collection', 'scene']) || !has(before, []) || !has(after, ['kind', ...spots]) || !spots.every((k) => k in args || JSON.stringify(after[k]) === JSON.stringify(k === 'scale' ? [1, 1, 1] : [0, 0, 0]))) return null
  } else if (op === 'set_transform') {
    if (!has(names, ['object', 'scene']) || !has(before, Object.keys(after)) || !Object.values(before).every(vec)) return null
  } else {
    if (!has(names, ['object', 'material', 'scene']) || !has(before, ['material', 'color']) || !has(after, ['color'])) return null
    if ((before.material !== null && typeof before.material !== 'string') || (before.color !== null && !vec(before.color))) return null
  }
  return { op, before, after, names, mark: raw.mark }
}

const whole = (v: unknown, low: number, high: number): v is number => Number.isInteger(v) && (v as number) >= low && (v as number) <= high

/** … and of an export: exactly the objects asked for */
export function parseExportPlan(raw: unknown, names: readonly string[]): BlenderExportPlan | null {
  if (!isObj(raw) || Object.keys(raw).length !== 6 || raw.op !== 'export_fbx' || typeof raw.mark !== 'string' || !/^[0-9a-f]{64}$/.test(raw.mark)) return null
  const { objects, faces, nested, scene, mark } = raw
  if (!Array.isArray(objects) || objects.length !== names.length || !names.every((n, i) => objects[i] === n)) return null
  if (!whole(faces, 0, EXPORT_FACES) || typeof nested !== 'boolean' || !short(scene)) return null
  return { op: 'export_fbx', objects: [...names], faces, nested, scene, mark }
}

export interface ExportFile {
  id: string
  size: number
  sha256: string
}
/** what the add-on says about the file it holds */
export function parseExported(raw: unknown): ExportFile | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !/^[0-9a-f]{32}$/.test(raw.id) || typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256) || !whole(raw.size, 1, EXPORT_BYTES)) return null
  return { id: raw.id, size: raw.size, sha256: raw.sha256 }
}
/** the part of it that starts at `at`: whole, and of this very file */
export function parsePart(raw: unknown, file: ExportFile, at: number): Buffer | null {
  if (!isObj(raw) || raw.id !== file.id || raw.at !== at || typeof raw.data !== 'string') return null
  const bytes = Buffer.from(raw.data, 'base64')
  return bytes.length === Math.min(EXPORT_PART, file.size - at) && bytes.toString('base64') === raw.data ? bytes : null
}

/** is version a ("5.3", "5.3.1") at least b? */
export function atLeast(a: string, b: string): boolean {
  const n = (s: string): number[] => s.split('.').map(Number)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < y.length; i++) if ((x[i] ?? 0) !== y[i]) return (x[i] ?? 0) > y[i]
  return true
}

/** names from the file without characters that hide or turn text, long ones cut */
function clean(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') {
    const s = v.replace(new RegExp(HIDDEN_RE, 'g'), '?')
    return s.length > 255 ? `${s.slice(0, 255)}…` : s
  }
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v
  if (depth >= 5) return null
  if (Array.isArray(v)) return v.slice(0, 500).map((x) => clean(x, depth + 1))
  if (isObj(v)) return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [String(clean(k)).slice(0, 40), clean(x, depth + 1)]))
  return null
}

/** what the gate passes on at most; a longer list loses its end, and says so */
const TEXT_MAX = 60_000

/** the text of an answer of a looking tool (not capture) */
export function answerText(data: unknown): { text: string; isError: boolean } {
  if (!isObj(data)) return { text: errorText('bad-answer'), isError: true }
  let body = JSON.stringify(clean(data))
  if (body.length > TEXT_MAX) body = `${body.slice(0, TEXT_MAX)}… (목록이 길어 뒤를 줄였어요)`
  return { text: `${words.dataNote}\n${body}`, isError: false }
}

const PNG_HEAD = Buffer.from('89504e470d0a1a0a', 'hex')

/** the add-on's picture, checked: a PNG of the size it says, within the edge asked for. null = not so */
export function parsePicture(data: unknown, maxEdge: number): { png: string; width: number; height: number; bytes: number } | null {
  if (!isObj(data) || typeof data.png !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.png)) return null
  const raw = Buffer.from(data.png, 'base64')
  if (raw.length < 33 || !raw.subarray(0, 8).equals(PNG_HEAD)) return null
  const width = raw.readUInt32BE(16)
  const height = raw.readUInt32BE(20)
  if (width !== data.width || height !== data.height || width < 1 || height < 1 || Math.max(width, height) > maxEdge) return null
  return { png: data.png, width, height, bytes: raw.length }
}

export type BlenderCalled = { ok: true; data: unknown } | { ok: false; why: string; text: string }

/** asks (call) until there is one checked picture that is small enough. image = base64 of a PNG */
export async function fitCapture(call: (args: ExtArgs) => Promise<BlenderCalled>): Promise<{ text: string; isError: boolean; image?: string }> {
  for (let i = 0, edge = words.capture.maxEdge; i < 4; i++, edge = Math.round(edge * 0.7)) {
    const a = await call({ maxEdge: edge })
    if (!a.ok) return { text: a.text, isError: true }
    const got = parsePicture(a.data, edge)
    if (!got) return { text: errorText('bad-answer'), isError: true }
    if (got.bytes <= words.capture.maxKb * 1024) return { text: words.captureNote.replace('{size}', `${got.width}×${got.height}`), isError: false, image: got.png }
  }
  return { text: errorText('too-big'), isError: true }
}

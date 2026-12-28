// [cc/ext] The Blender tools of this stage (pure): five that only look. What the AI may ask, what goes to the add-on, and how
// an answer becomes the text (or picture) the AI gets. Everything that comes from Blender is checked here; names in a file
// are data, never instructions. Numbers and words: config/blender.default.json.
import words from '../../../../config/blender.default.json'
import { HIDDEN_RE, checkArgs, type ExtArgs, type ExtToolDef } from './toolCore'

const look = (name: string, desc: string, fields: ExtToolDef['fields'] = {}, more: Partial<ExtToolDef> = {}): ExtToolDef => ({ name, kind: 'read', desc, fields, serverRequired: [], ...more })

export const BLENDER_TOOLS: readonly ExtToolDef[] = [
  look('blender_status', 'The open Blender file: name, saved or not, version, mode, number of objects.'),
  look('blender_list_objects', 'The objects of the open scene (at most 500): name, type, parent, visible, selected.'),
  look('blender_get_object', 'One object of the open scene: location, rotation, scale, size, vertex and face counts, materials, modifiers.', {
    name: { type: 'string', max: 255, required: true, desc: 'The exact name of the object', label: '물체' }
  }),
  look('blender_list_materials', 'The materials of the file: name, base color (null = from a texture or nodes), objects that use it.'),
  look('blender_capture', 'A picture of one 3D view as the person has it now (not the whole window).', {}, { picture: true })
]

export type BlenderOp = 'status' | 'list_objects' | 'get_object' | 'list_materials' | 'capture'

/** tool name -> the add-on's op. There is no other. */
export const BLENDER_OPS: Readonly<Record<string, BlenderOp>> = {
  blender_status: 'status',
  blender_list_objects: 'list_objects',
  blender_get_object: 'get_object',
  blender_list_materials: 'list_materials',
  blender_capture: 'capture'
}

export const BLENDER_LABELS: Readonly<Record<string, string>> = words.labels

export type BlenderError = keyof typeof words.errors
export const errorText = (why: string): string => (Object.prototype.hasOwnProperty.call(words.errors, why) ? words.errors[why as BlenderError] : words.errors.failed)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** what goes to the add-on for one op: a copy with nothing but the known values, or null */
export function opArgs(op: string, args: unknown): ExtArgs | null {
  const def = BLENDER_TOOLS.find((d) => BLENDER_OPS[d.name] === op)
  if (!def) return null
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

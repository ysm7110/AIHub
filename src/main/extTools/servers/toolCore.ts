// [cc/ext] What one tool of an external program looks like to AI Hub (pure: no electron, fs or child_process).
// A server module (./unityCore.ts, later others) lists its tools with this. Three things come from here, never from the
// server: what the AI is shown (description + input schema), which values are let through, and read / change.
// The server's own tool list is only used to make things STRICTER (./toolCore.ts serverVerdict).

/** read = looks only (runs at once), change = changes something in the program (asks, but for ExtToolDef.auto) */
export type ExtKind = 'read' | 'change'

export type ExtField = {
  /** what the AI is told about it */
  desc: string
  /** the card's Korean word */
  label: string
  required?: boolean
} & (
  /** none = what the server must say it uses when the value is left out */
  | { type: 'string'; max: number; oneOf?: readonly string[]; test?: (s: string) => string | null; none?: string }
  | { type: 'integer'; min: number; max: number }
  /** words = what the card says for [true, false] */
  | { type: 'boolean'; words?: readonly [string, string] }
  /** [x, y, z] */
  | { type: 'vec3'; limit: number }
  /** { name: number | true / false | text | 2 to 4 numbers }. The program takes it as one text (JSON). What the names mean is
   *  checked against the program itself; the card shows them there, before and after */
  | { type: 'values'; max: number }
)

export interface ExtToolDef {
  name: string
  kind: ExtKind
  desc: string
  fields: Record<string, ExtField>
  /** at least one of these must be given */
  anyOf?: readonly string[]
  /** fields that name an object of the scene: looked up and fixed before the card (./unityLink.ts look) */
  refs?: readonly string[]
  /** without this field the change lands in the active scene: then only one scene may be open */
  needsOneSceneWithout?: string
  /** the change always lands in the active scene: only one scene may be open */
  needsOneScene?: boolean
  /** filled in when the AI leaves them out: the card and the call then say them */
  fill?: ExtArgs
  /** values the server knows and the AI is neither told about nor can set (the app may fill one in itself), with what the
   *  server must say it does without them (its default; null = it names none) */
  withheld?: Readonly<Record<string, boolean | number | null>>
  /** the same, for values only some versions of the program have */
  newer?: Readonly<Record<string, boolean | number | null>>
  /** the server calls it destructive; offered all the same because what it could destroy is refused by our own checks
   *  (./unityCheck.ts) */
  destructive?: boolean
  /** needs a closer look before the card: the program's normal editing mode, and the first of `refs` with everything in it */
  closer?: boolean
  /** the change is about the whole active scene: everything in it must be the same as when the card was shown, and nothing
   *  else may have been changed in the project meanwhile */
  whole?: boolean
  /** its answer must name this very object (one of `refs`) */
  about?: string
  /** a tool of AI Hub itself: the program has none of this name, it is done with these tools of the program (all of them
   *  must be there as we know them) */
  uses?: readonly string[]
  /** what was done is read again with these: offered only while the program marks every one as read-only */
  asks?: readonly string[]
  /** of `uses`: the one the change itself is done with, with values the app makes up (Checked.send) */
  sends?: string
  /** its answer names a component (one of an object in a scene) / a material file; what was done is read again (Checked.after) */
  answer?: 'component' | 'material'
  /** its answer must name the file of this field (of the values as sent) */
  makes?: string
  /** … and call it this type (default: GameObject) */
  gives?: string
  /** the object of `about` is gone afterwards */
  removes?: boolean
  /** its answer is one picture. The server calls it a change only because it could also write the picture to a file: that
   *  value (output-path) is in `withheld`, so the AI cannot, and the app itself only names a file of its own
   *  (./unityCheck.ts unityPicture) */
  picture?: boolean
  /** answered by the app itself, nothing is sent (../hub.ts ExtProgram.local) */
  local?: boolean
  /** runs code of the project the person picked by name (the value `path`: ./unityMenus.ts). The program only says that it
   *  took the call, so this never counts as done; and after it, no card that is older is good any more */
  calls?: boolean
  /** runs the project's tests and waits for their end (../hub.ts runTests, ./unityTests.ts). Always with a card. It needs `closer`,
   *  as far as the program can tell (./unityLink.ts look) */
  tests?: boolean
  /** starts / stops the game in the editor (../hub.ts startPlay, stopPlay) */
  play?: 'start' | 'stop'
  /** may go without a card in a room with 일부 자동 허용 (../autoCore.ts): it makes one basic object, with none of `refs` given ·
   *  it only moves the first of `refs`, and that one was made by this very run */
  auto?: 'make' | 'move'
  /** arguments the SERVER calls required (its schema must say exactly this) */
  serverRequired: readonly string[]
}

export type ExtArgs = Record<string, unknown>

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

/** control characters, line separators, and the invisible / direction-changing ones that could make a card say
 *  something else than what is sent */
// eslint-disable-next-line no-control-regex
export const HIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/
/** Characters that draw nothing, turn the reading direction or are not text at all, and the marks quoted() puts around a name */
const UNSEEN = '\\p{C}\\p{Zl}\\p{Zp}\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u2800\\u3164\\ufe00-\\ufe0f\\uffa0'
const UNSEEN_RE = new RegExp(`[${UNSEEN}]`, 'u')
export const hasUnseen = (s: string): boolean => UNSEEN_RE.test(s)
/** a name from outside (an object, a file) for a card: such characters are shown as their code, long names are cut */
export const quoted = (s: string, max = 60): string => {
  const chars = [...s]
  const cut = chars.length > max ? [...chars.slice(0, max), '…'] : chars
  return `「${cut.join('').replace(new RegExp(`[${UNSEEN}「」]`, 'gu'), (c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`)}」`
}

/** no path into something (a.b, a[0]), not the script itself, nothing an object has of its own */
const VALUE_NAME_RE = /^[\p{L}_][\p{L}\p{N}_]{0,99}$/u
const NOT_A_VALUE = new Set(['m_Script', 'token', '__proto__', 'constructor', 'prototype'])
/** a copy, or what is wrong with it */
function valuesOf(raw: unknown, max: number): { values: ExtArgs } | { why: string } {
  let v = raw
  // some AIs send it as text, the way the program itself wants it
  if (typeof v === 'string' && v.length <= 8000) {
    try {
      v = JSON.parse(v)
    } catch {
      /* told below */
    }
  }
  if (!isObj(v)) return { why: '{ 이름: 값 } 모양이어야 해요' }
  const list = Object.entries(v)
  if (!list.length || list.length > max) return { why: `1~${max}개여야 해요` }
  const isNum = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e15
  for (const [k, x] of list) {
    if (!VALUE_NAME_RE.test(k) || hasUnseen(k) || NOT_A_VALUE.has(k)) return { why: `쓸 수 없는 이름이에요: ${quoted(k)}. 점(.)이나 대괄호([ ])가 든 이름과 스크립트 자체는 바꿀 수 없어요` }
    const ok = isNum(x) || typeof x === 'boolean' || (typeof x === 'string' && !!x && x.length <= 100 && !HIDDEN_RE.test(x) && !hasUnseen(x)) || (Array.isArray(x) && x.length >= 2 && x.length <= 4 && x.every(isNum))
    if (!ok) return { why: `${k}: 숫자, true/false, 선택지 이름, 숫자 2~4개, 색만 쓸 수 있어요` }
  }
  return { values: Object.freeze(Object.fromEntries(list.map(([k, x]) => [k, Array.isArray(x) ? Object.freeze([...x]) : x]))) as ExtArgs }
}

function fieldProblem(f: ExtField, v: unknown): string | null {
  if (f.type === 'values') {
    const got = valuesOf(v, f.max)
    return 'why' in got ? got.why : null
  }
  if (f.type === 'string') {
    if (typeof v !== 'string') return '글자여야 해요'
    if (!v || v.length > f.max) return `1~${f.max}자여야 해요`
    if (HIDDEN_RE.test(v)) return '보이지 않는 글자는 쓸 수 없어요'
    if (f.oneOf && !f.oneOf.includes(v)) return `${f.oneOf.join(', ')} 중 하나여야 해요`
    return f.test ? f.test(v) : null
  }
  if (f.type === 'integer') return Number.isInteger(v) && (v as number) >= f.min && (v as number) <= f.max ? null : `${f.min}~${f.max} 사이 정수여야 해요`
  if (f.type === 'boolean') return typeof v === 'boolean' ? null : 'true 또는 false 여야 해요'
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= f.limit)
    ? null
    : `숫자 세 개 [x, y, z] 여야 해요 (각각 ±${f.limit} 안)`
}

/** Checks what the AI sent against OUR shape and copies it (the copy is frozen: nothing can change it after the card). */
export function checkArgs(def: ExtToolDef, raw: unknown): { ok: true; args: ExtArgs } | { ok: false; why: string } {
  const src = raw === undefined || raw === null ? {} : raw
  if (!isObj(src)) return { ok: false, why: '값은 { 이름: 값 } 모양이어야 해요' }
  const args: ExtArgs = {}
  for (const k of Object.keys(src)) {
    if (!own(def.fields, k)) return { ok: false, why: `모르는 값이에요: ${k.replace(new RegExp(HIDDEN_RE, 'g'), '').slice(0, 40)}` }
    const f = def.fields[k]
    const problem = fieldProblem(f, src[k])
    if (problem) return { ok: false, why: `${k}: ${problem}` }
    const values = f.type === 'values' ? valuesOf(src[k], f.max) : null
    args[k] = values && 'values' in values ? values.values : Array.isArray(src[k]) ? Object.freeze([...(src[k] as unknown[])]) : src[k]
  }
  for (const [k, f] of Object.entries(def.fields)) if (f.required && !own(args, k)) return { ok: false, why: `${k} 이(가) 필요해요` }
  if (def.anyOf && !def.anyOf.some((k) => own(args, k))) return { ok: false, why: `${def.anyOf.join(', ')} 중 하나는 있어야 해요` }
  for (const [k, v] of Object.entries(def.fill ?? {})) if (!own(args, k)) args[k] = v
  return { ok: true, args: Object.freeze(args) }
}

/** The input schema the AI sees (ours, not the server's). */
export function inputSchema(def: ExtToolDef): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  for (const [k, f] of Object.entries(def.fields)) {
    properties[k] =
      f.type === 'vec3'
        ? { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: f.desc }
        : f.type === 'integer'
          ? { type: 'integer', minimum: f.min, maximum: f.max, description: f.desc }
          : f.type === 'boolean'
            ? { type: 'boolean', description: f.desc }
            : f.type === 'values'
              ? { type: 'object', additionalProperties: true, description: f.desc }
              : { type: 'string', maxLength: f.max, ...(f.oneOf ? { enum: [...f.oneOf] } : {}), description: f.desc }
  }
  const required = Object.entries(def.fields).flatMap(([k, f]) => (f.required ? [k] : []))
  return { type: 'object', properties, required, additionalProperties: false }
}

/** The card's values, in the order of the tool's fields. word = Korean for a fixed word. */
export function cardValues(def: ExtToolDef, args: ExtArgs, word: (field: string, value: string) => string = (_f, v) => v): { label: string; value: string }[] {
  return Object.entries(def.fields).flatMap(([k, f]) => {
    if (!own(args, k) || f.type === 'values') return []
    const v = args[k]
    const value = Array.isArray(v) ? `X ${v[0]} · Y ${v[1]} · Z ${v[2]}` : typeof v === 'boolean' ? ((f.type === 'boolean' && f.words) || ['예', '아니요'])[v ? 0 : 1] : word(k, String(v))
    return [{ label: f.label, value }]
  })
}

/** what a server's input may say about one value besides its type; anything else (pattern, const, anyOf …) is a rule we do not know */
const FIELD_KEYS = new Set(['type', 'description', 'title', 'default', 'examples', 'items', 'enum', 'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength'])
const num = (v: unknown, none: number): number => (v === undefined ? none : typeof v === 'number' ? v : NaN)

/** Does the server take every value we would let through? */
function sameField(f: ExtField, p: unknown): boolean {
  if (!isObj(p) || Object.keys(p).some((k) => !FIELD_KEYS.has(k))) return false
  if (p.type !== (f.type === 'vec3' ? 'array' : f.type === 'values' ? 'string' : f.type)) return false
  if (p.enum !== undefined) {
    const list = p.enum
    if (f.type !== 'string' || !f.oneOf || !Array.isArray(list) || !f.oneOf.every((x) => list.includes(x))) return false
  }
  // a comparison with NaN (a limit that is no number) is false
  if (f.type === 'integer') return num(p.minimum, -Infinity) <= f.min && num(p.maximum, Infinity) >= f.max
  if (f.type === 'values') return p.minLength === undefined && p.maxLength === undefined
  if (f.type === 'string') return num(p.minLength, 0) <= 1 && num(p.maxLength, Infinity) >= f.max && (f.none === undefined || p.default === f.none)
  if (f.type === 'vec3') {
    if (!(num(p.minItems, 0) <= 3 && num(p.maxItems, Infinity) >= 3) || !isObj(p.items) || p.items.type !== 'number') return false
    return num(p.items.minimum, -Infinity) <= -f.limit && num(p.items.maximum, Infinity) >= f.limit && Object.keys(p.items).every((k) => ['type', 'description', 'minimum', 'maximum'].includes(k))
  }
  return true
}

/**
 * What the server's own tool list says about one of our tools:
 *  - null: the tool is missing or its input is not what we know (another key, type, narrower limits or word list, a rule
 *    we do not know, another or broken required list): not offered
 *  - 'read' / 'change': the stricter of our class and the server's marks. A tool of ours the server does not call
 *    read-only counts as a change; a change the server calls destructive is not offered, unless we know it
 *    (ExtToolDef.destructive). The one exception is ExtToolDef.picture, whose only way to change something is withheld.
 */
export function serverVerdict(def: ExtToolDef, tool: unknown): ExtKind | null {
  if (!isObj(tool) || tool.name !== def.name || !isObj(tool.inputSchema)) return null
  const s = tool.inputSchema
  if (s.type !== 'object' || ['anyOf', 'oneOf', 'allOf', 'not', 'if', 'dependentRequired', 'dependentSchemas', 'dependencies', 'patternProperties', 'minProperties', 'maxProperties', 'propertyNames'].some((k) => own(s, k))) return null
  if (s.properties !== undefined && !isObj(s.properties)) return null
  const props = isObj(s.properties) ? s.properties : {}
  const keys = Object.keys(def.fields)
  const withheld = [...Object.entries(def.withheld ?? {}), ...Object.entries(def.newer ?? {}).filter(([k]) => own(props, k))]
  if (Object.keys(props).length !== keys.length + withheld.length || !withheld.every(([k, d]) => isObj(props[k]) && (props[k].default ?? null) === d)) return null
  if (!keys.every((k) => own(props, k) && sameField(def.fields[k], props[k]))) return null
  if (s.required !== undefined && !Array.isArray(s.required)) return null
  const req: unknown[] = s.required ?? []
  if (req.length !== def.serverRequired.length || !def.serverRequired.every((k) => req.includes(k))) return null
  const a = isObj(tool.annotations) ? tool.annotations : {}
  if (def.picture) return def.kind === 'read' && own(def.withheld ?? {}, 'output-path') ? 'read' : null
  if (a.destructiveHint === true && !def.destructive) return null
  return def.kind === 'read' && a.readOnlyHint === true ? 'read' : 'change'
}

// [cc/ext] Materials, components and their values (pure): what is read of the editor before the card, right before the change
// and after it, what may be changed, and the "before → after" lines of the card. Which tool: ./unityCore.ts; the files:
// ./unityCheck.ts. Unity answers a change it only half did with success (a value it does not take, a name it does not know),
// so what was changed is always read again.
import type { ExtCardInfo } from '../../../shared/ipc'
import type { Plain } from '../autoCore'
import { quoted, type ExtArgs, type ExtToolDef } from './toolCore'
import { MENU_TOOL, DRAWS, FLAT, FLAT_KINDS, RENDERER_KINDS, SOLID, SOLID_KINDS, mayRunCode, parentPath, parseFound, parseTree, words } from './unityCore'

export interface Query {
  tool: string
  args: ExtArgs
}
export interface Answer {
  text: string
  isError: boolean
}
/** the next question, from what was answered so far. null = that was all */
export type Queries = (got: readonly Answer[]) => Query | null
/** ok = it is as the card said; null = that cannot be told */
export type Told = { ok: boolean; text: string } | null
/** id = the component the program said it is about */
export interface After {
  next: (got: readonly Answer[], id: string) => Query | null
  tell: (got: readonly Answer[], id: string) => Told
}
type Notes = ExtCardInfo['values']
type Problem = { problem: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const json = (a: Answer | undefined): unknown => {
  if (!a || a.isError) return null
  try {
    return JSON.parse(a.text)
  } catch {
    return null
  }
}
/** these questions, one after another */
export const inOrder =
  (...list: Query[]): Queries =>
  (got) =>
    list[got.length] ?? null

// ---------- values ----------

/** paint = a colour of a material */
type Kind = 'bool' | 'int' | 'float' | 'choice' | 'vector' | 'color' | 'paint'
/** Unity keeps fractions in 32 bits: 0.05 comes back as 0.05000000074505806 */
const f32 = (a: unknown, b: unknown): boolean => typeof a === 'number' && typeof b === 'number' && Math.fround(a) === Math.fround(b)
/** Unity turns the colours of a material into another colour space and back when it is asked for them: 0.1 comes back as
 *  0.09999997. The file has them exactly: savedValues. Colours brighter than white (above 1): 32 bits hold about 7 digits in all,
 *  so the bigger the number the bigger the step (1000 came back 0.0004 off, 6000.3 URP) and the limit grows with it. */
const close = (a: unknown, b: unknown): boolean => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
const isColor = (k: Kind): boolean => k === 'color' || k === 'paint'
function same(kind: Kind, a: unknown, b: unknown): boolean {
  if (kind === 'float') return f32(a, b)
  if (kind === 'vector' || isColor(kind)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => (kind === 'paint' ? close : f32)(x, b[i]))
  return a === b
}
/** the shortest way to write what Unity keeps */
function short(n: number): number {
  for (let p = 1; p < 9; p++) if (f32(Number(n.toPrecision(p)), n)) return Number(n.toPrecision(p))
  return Number(n.toPrecision(9))
}
function hex(c: number[]): string {
  if (!c.every((x) => x >= 0 && x <= 1)) return ''
  const rgb = c.slice(0, 3).map((x) => Math.round(x * 255))
  return ` (${rgb.every((x, i) => close(x / 255, c[i])) ? '' : '약 '}#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()})`
}
/** num = how a number is written: as it is sent, or as Unity gave it */
function show(v: unknown, kind: Kind, num: (n: number) => number): string {
  if (typeof v === 'number') return kind !== 'int' ? String(num(v)) : Number.isSafeInteger(v) ? String(v) : `약 ${v}`
  if (typeof v === 'boolean') return v ? '켜짐' : '꺼짐'
  if (Array.isArray(v) && v.every((x) => typeof x === 'number')) return v.map((x: number, i) => `${(isColor(kind) ? 'RGBA' : 'XYZW')[i]} ${num(x)}`).join(' · ') + (isColor(kind) ? hex(v as number[]) : '')
  return typeof v === 'string' ? quoted(v, Infinity) : '알 수 없음'
}
export interface Change {
  name: string
  kind: Kind
  from: unknown
  to: unknown
}
const had = (c: Change, v = c.from): string => show(v, c.kind, short)
const wants = (c: Change): string => show(c.to, c.kind, (n) => n)
/** the card: what is sent, to the last digit */
export const changeNotes = (list: readonly Change[], label: string): Notes => list.map((c) => ({ label, value: `${c.name}: ${had(c)} → ${wants(c)}` }))
/** what the values are now against what was sent */
function compared(list: Change[], now: (c: Change) => unknown): Told {
  const got = list.map((c) => ({ c, v: now(c) }))
  if (got.some((x) => x.v === undefined)) return null
  const other = got.filter((x) => !same(x.c.kind, x.v, x.c.to))
  return other.length
    ? { ok: false, text: `Unity 가 보낸 값을 그대로 받지 않았어요. 지금 실제 값: ${other.map((x) => `${x.c.name} ${had(x.c, x.v)} (보낸 값 ${wants(x.c)})`).join(', ')}. 다시 보내지 말고 이 사실을 사용자에게 알려 주세요.` }
    : { ok: true, text: `다시 읽어 확인했어요. ${got.map((x) => `${x.c.name}: ${had(x.c)} → ${had(x.c, x.v)}`).join(', ')}` }
}
const COLOR_KO = '색은 [r, g, b, a] (0~1) 또는 "#RRGGBB" 로 적어요'
/** [r, g, b(, a)] or "#RRGGBB(AA)" -> four numbers. Above 1 = brighter than white (HDR) */
function colorOf(v: unknown): number[] | null {
  if (typeof v === 'string') return /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ? [1, 3, 5, 7].map((i) => (v.length > i ? short(parseInt(v.slice(i, i + 2), 16) / 255) : 1)) : null
  return Array.isArray(v) && (v.length === 3 || v.length === 4) && v.every((x) => x >= 0 && x <= 1000) ? [...v, 1].slice(0, 4) : null
}
const vector = (v: unknown, keys: readonly string[]): number[] | undefined => (isObj(v) && keys.every((k) => typeof v[k] === 'number') ? keys.map((k) => v[k] as number) : undefined)

// ---------- materials ----------

const MATERIAL_READ = 'material_get_properties'
export const readMaterial = (material: string): Query => ({ tool: MATERIAL_READ, args: { material } })
interface Material {
  shader: string
  values: Map<string, { type: string; value: unknown; min: number; max: number }>
}
/** the answer must be about this very file */
export function parseMaterial(a: Answer | undefined, path: string): Material | null {
  const j = json(a)
  if (!isObj(j) || typeof j.assetPath !== 'string' || j.assetPath.toLowerCase() !== path.toLowerCase() || typeof j.shader !== 'string' || !Array.isArray(j.properties)) return null
  const values: Material['values'] = new Map()
  for (const p of j.properties) {
    if (!isObj(p) || typeof p.name !== 'string' || typeof p.type !== 'string') return null
    const r = isObj(p.range) ? p.range : {}
    values.set(p.name, { type: p.type, value: p.value, min: typeof r.min === 'number' ? r.min : -Infinity, max: typeof r.max === 'number' ? r.max : Infinity })
  }
  return { shader: j.shader, values }
}
const NO_MATERIAL = 'Unity 가 그 파일을 재질로 읽지 못해 바꾸지 않았어요. 재질(.mat) 파일인지 asset_find 로 확인하세요.'
const names = (list: Iterable<string>): string => [...list].slice(0, 60).map((n) => n.replace(/[^\p{L}\p{N}_]/gu, '?')).join(', ')

export function materialChanges(a: Answer | undefined, path: string, want: ExtArgs): { list: Change[] } | Problem {
  const m = parseMaterial(a, path)
  if (!m) return { problem: NO_MATERIAL }
  const list: Change[] = []
  for (const [name, v] of Object.entries(want)) {
    const p = m.values.get(name)
    if (!p) return { problem: `이 재질의 셰이더에 ${name} 이(가) 없어요. 바꿀 수 있는 이름: ${names([...m.values].filter(([, x]) => ['Color', 'Float', 'Range', 'Int'].includes(x.type)).map(([n]) => n))}` }
    if (p.type === 'Color') {
      const to = colorOf(v)
      if (!to) return { problem: `${name}: ${COLOR_KO}` }
      list.push({ name, kind: 'paint', from: p.value, to })
    } else if (p.type === 'Float' || p.type === 'Range' || p.type === 'Int') {
      if (typeof v !== 'number' || (p.type === 'Int' && !Number.isSafeInteger(v))) return { problem: `${name}: ${p.type === 'Int' ? '정수' : '숫자'}여야 해요` }
      if (v < p.min || v > p.max) return { problem: `${name}: ${p.min}~${p.max} 사이여야 해요` }
      list.push({ name, kind: p.type === 'Int' ? 'int' : 'float', from: p.value, to: v })
    } else return { problem: `${name}: 숫자와 색만 바꿀 수 있어요. 그림(텍스처) 연결과 셰이더 바꾸기는 못 해요. 사용자에게 Unity 에서 해 달라고 하세요.` }
  }
  return changed(list)
}
const changed = (list: Change[]): { list: Change[] } | Problem => (list.every((c) => same(c.kind, c.from, c.to)) ? { problem: '이미 그 값이라 바꿀 것이 없어요.' } : { list })
export const materialAfter = (path: string, list: Change[]): After => ({
  next: inOrder(readMaterial(path)),
  tell: ([a]) => {
    const m = parseMaterial(a, path)
    return m && compared(list, (c) => m.values.get(c.name)?.value)
  }
})
/** Does the text of a material file hold these values? A name that is not there is not saved: Unity writes it the first time it
 *  is set, also one the shader got later (tried, 6000.3). null = another format, which is not read here */
export function savedValues(text: string, list: readonly Change[]): boolean | null {
  if (!text.startsWith('%YAML')) return null
  for (const c of list) {
    const all = [...text.matchAll(new RegExp(`^\\s+- ${c.name}: (.+)$`, 'gm'))].map((m) => m[1].trim())
    const is = (t: string): boolean => {
      if (c.kind !== 'paint') return same(c.kind, Number(t), c.to)
      const m = /^\{r: ([^,]+), g: ([^,]+), b: ([^,]+), a: ([^}]+)\}$/.exec(t)
      return !!m && same('color', m.slice(1).map(Number), c.to)
    }
    if (!all.some(is)) return false
  }
  return true
}
/** the ones nearly every look needs: the first of each that the shader has (the later ones are the older names) */
const USUAL = [['_BaseColor', '_Color'], ['_Metallic'], ['_Smoothness', '_Glossiness']]
export const materialMade = (path: string): After => ({
  next: inOrder(readMaterial(path)),
  tell: ([a]) => {
    const m = parseMaterial(a, path)
    return m && { ok: true, text: `새 재질 ${path} 을(를) 만들었어요. 셰이더: ${quoted(m.shader)}. 자주 쓰는 값: ${USUAL.flatMap((l) => l.find((n) => m.values.has(n)) ?? []).join(', ') || '없음'}` }
  }
})

// ---------- components ----------

const own = (id: string): Query => ({ tool: 'scene_get_hierarchy', args: { root: id, depth: 0, 'include-components': true } })
/** the component names of one object, each as often as it has it */
function partsOf(a: Answer | undefined, id: string): string[] | null {
  const tree = a && !a.isError ? parseTree(a.text) : null
  const j = json(a)
  const root = tree?.active && tree.roots.length === 1 && tree.roots[0].id === id && isObj(j) ? (j.roots as Record<string, unknown>[])[0].components : null
  return Array.isArray(root) && root.every((c) => typeof c === 'string') ? (root as string[]) : null
}
/** what is in `now` and was not before; null = something is gone */
function added(before: readonly string[], now: readonly string[]): string[] | null {
  const rest = [...now]
  for (const c of before) {
    const i = rest.indexOf(c)
    if (i < 0) return null
    rest.splice(i, 1)
  }
  return rest
}

/** an object may have more than one of these */
const MANY = new Set([...SOLID, ...FLAT, 'AudioSource'].filter((c) => !/^(?:Rigidbody|CharacterController)/.test(c)))
/** Unity says no to these with a window of its own, which nobody would answer: refused before it is asked */
function addProblem(type: string, has: readonly string[]): string | null {
  if (!MANY.has(type) && has.includes(type)) return `이 물체에 ${type} 이(가) 이미 있어요. 값은 component_set_properties 로 바꾸세요.`
  const other = SOLID.includes(type) ? FLAT_KINDS : FLAT.includes(type) ? SOLID_KINDS : null
  if (other && has.some((c) => other.has(c))) return '2D 물리와 3D 물리는 한 물체에 함께 붙일 수 없어요.'
  if (DRAWS.includes(type) && has.some((c) => RENDERER_KINDS.has(c))) return '이 물체에는 이미 그리는 컴포넌트(…Renderer)가 있어 하나 더 붙일 수 없어요. 빈 자식 물체를 만들어 거기에 붙이세요.'
  if ((type === 'SpriteRenderer' && has.includes('MeshFilter')) || (type === 'MeshFilter' && has.includes('SpriteRenderer'))) return 'SpriteRenderer 와 MeshFilter 는 한 물체에 함께 붙일 수 없어요.'
  return null
}
/** which component a number stands for now: the one that was added must still be there, on this very object. path = no other
 *  object has it (looked at before the card) */
const stillThere = (a: Answer | undefined, id: string, path: string): string => {
  const j = json(a)
  const who = identity(a)
  return who?.id === id && isObj(j) && isObj(j.component) && j.component.hierarchyPath === path ? who.type : ''
}
const UNREAD = '그 물체의 컴포넌트를 확인하지 못해 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'
/** type = what is added ('' = a script: Unity's answer says which) */
export function addition(got: readonly Answer[], id: string, path: string, type: string): { after: After } | Problem {
  const before = partsOf(got[0], id)
  if (!before) return { problem: UNREAD }
  const problem = type && addProblem(type, before)
  if (problem) return { problem }
  return {
    after: {
      next: (now, made) => [own(id), readProps(made)][now.length] ?? null,
      tell: ([a, b], made) => {
        const now = partsOf(a, id)
        const more = now && added(before, now)
        const is = stillThere(b, made, path)
        if (!now || !is || !more?.includes(is) || (type && is !== type)) return null
        const name = (c: string): string => quoted(c)
        const also = [...more.slice(0, more.indexOf(is)), ...more.slice(more.indexOf(is) + 1)]
        return { ok: true, text: `붙였고, 다시 읽어 확인했어요. 붙은 것: ${name(is)}.${also.length ? ` 함께 붙은 것: ${also.map(name).join(', ')}.` : ''} 지금 이 물체의 컴포넌트: ${now.map(name).join(', ')}` }
      }
    }
  }
}

interface Identity {
  id: string
  type: string
  properties: Record<string, unknown>
}
/** component_get_properties -> which component it is (its own number), and its values */
function identity(a: Answer | undefined): Identity | null {
  const j = json(a)
  const c = isObj(j) && isObj(j.component) ? j.component : null
  return isObj(j) && c && isObj(j.properties) && typeof c.instanceId === 'string' && /^-?\d{1,20}$/.test(c.instanceId) && typeof c.type === 'string' && !c.assetPath ? { id: c.instanceId, type: c.type, properties: j.properties } : null
}
interface Field {
  type: string
  value: unknown
}
const AXES: Record<string, readonly string[]> = { Vector2: ['x', 'y'], Vector3: ['x', 'y', 'z'], Vector4: ['x', 'y', 'z', 'w'], Color: ['r', 'g', 'b', 'a'] }
const PLAIN_TYPES = new Set(['Boolean', 'Integer', 'Float', 'Enum', ...Object.keys(AXES)])
/** component_get_fields -> the fields at the top, vectors and colours as lists */
function fieldsOf(a: Answer | undefined): Map<string, Field> | null {
  const j = json(a)
  if (!Array.isArray(j)) return null
  const out = new Map<string, Field>()
  for (const f of j) {
    if (!isObj(f) || typeof f.name !== 'string' || typeof f.propertyType !== 'string') return null
    const plain = f.isArray === false && f.path === f.name && PLAIN_TYPES.has(f.propertyType)
    out.set(f.name, plain ? { type: f.propertyType, value: AXES[f.propertyType] ? vector(f.value, AXES[f.propertyType]) : f.value } : { type: '', value: undefined })
  }
  return out
}
function fieldValue(name: string, f: Field, v: unknown): { to: unknown } | Problem {
  const no = (what: string): Problem => ({ problem: `${name}: ${what}` })
  if (f.type === 'Boolean') return typeof v === 'boolean' ? { to: v } : no('true 또는 false 여야 해요')
  if (f.type === 'Integer') return Number.isSafeInteger(v) ? { to: v } : no('정수여야 해요')
  if (f.type === 'Float') return typeof v === 'number' ? { to: v } : no('숫자여야 해요')
  if (f.type === 'Enum') return typeof v === 'string' ? { to: v } : no('선택지의 이름이어야 해요 (component_get_properties 에 보이는 글자)')
  if (f.type === 'Color') {
    const to = colorOf(v)
    return to ? { to } : no(COLOR_KO)
  }
  const n = AXES[f.type].length
  return Array.isArray(v) && v.length === n ? { to: v } : no(`숫자 ${n}개 [${AXES[f.type].join(', ')}] 여야 해요`)
}
const KIND: Record<string, Kind> = { Boolean: 'bool', Integer: 'int', Float: 'float', Enum: 'choice', Color: 'color' }
/** got = component_get_fields and component_get_properties of the object's component `type`, and (a name Unity's own components
 *  have too) the latter once more for Unity's own one. unitys = it is surely that one, so no code of the project runs */
export function componentChanges(got: readonly Answer[], type: string, want: ExtArgs): { list: Change[]; id: string; type: string; unitys: boolean } | Problem {
  const [f, p, u] = got
  if (f?.isError) {
    if (/has \d+ components of type/.test(f.text)) return { problem: `이 물체에 ${type} 이(가) 여러 개라 카드에서 어느 것인지 구별할 수 없어요. 사용자에게 Unity 에서 직접 바꿔 달라고 하세요.` }
    return { problem: `이 물체에서 ${type} 컴포넌트를 찾지 못했어요. scene_get_hierarchy 로 이름을 확인하세요. (같은 이름이 여럿이면 네임스페이스까지: UnityEngine.Light)` }
  }
  const fields = fieldsOf(f)
  const who = identity(p)
  if (!fields || !who || who.type !== type.split('.').pop()) return { problem: UNREAD }
  const list: Change[] = []
  for (const [name, v] of Object.entries(want)) {
    const x = fields.get(name)
    if (!x) return { problem: `${type} 에 ${name} 이(가) 없어요. 바꿀 수 있는 이름: ${names([...fields].filter(([, y]) => y.type).map(([n]) => n)) || '없음'}` }
    if (!x.type || x.value === undefined) return { problem: `${name} 은(는) 바꿀 수 없는 종류예요. 참/거짓, 숫자, 선택지, 벡터, 색만 돼요.${name === 'm_Materials' ? ' 재질은 material_apply 로 넣으세요.' : ' 글자, 연결(참조), 이벤트는 사용자에게 Unity 에서 해 달라고 하세요.'}` }
    const to = fieldValue(name, x, v)
    if ('problem' in to) return to
    list.push({ name, kind: KIND[x.type] ?? 'vector', from: x.value, to: to.to })
  }
  const more = changed(list)
  return 'problem' in more ? more : { list, id: who.id, type: who.type, unitys: !mayRunCode([who.type]) && identity(u)?.id === who.id }
}
const readFields = (id: string): Query => ({ tool: 'component_get_fields', args: { target: id } })
export const componentAfter = (id: string, list: Change[]): After => ({
  next: inOrder(readFields(id)),
  tell: ([a]) => {
    const now = fieldsOf(a)
    return now && compared(list, (c) => now.get(c.name)?.value)
  }
})

// ---------- the materials of a renderer ----------

const RENDERERS = words('MeshRenderer SkinnedMeshRenderer LineRenderer TrailRenderer')
const readProps = (id: string, type?: string): Query => ({ tool: 'component_get_properties', args: { target: id, ...(type ? { type } : {}) } })
type Slot = { path: string; guid: string; key: string } | null
/** one slot (null = empty). undefined = the answer does not tell which material it is */
function slotOf(x: Record<string, unknown> | null): Slot | undefined {
  if (x === null) return null
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  const path = text(x.assetPath)
  const guid = text(x.guid).toLowerCase()
  // a file: which one, and which of the things in it; else only the number of a thing in the editor tells
  const known = path || guid ? !!path && /^[0-9a-f]{32}$/.test(guid) && x.fileId !== null && x.fileId !== undefined : /^-?[1-9]\d*$/.test(text(x.instanceId))
  return known ? { path, guid, key: JSON.stringify([path, guid, x.fileId, x.instanceId, x.globalId]) } : undefined
}
/** its slots: what is in each */
function slotsOf(a: Answer | undefined): (Identity & { slots: Slot[] }) | null {
  const who = identity(a)
  const list = who?.properties.m_Materials
  if (!who || !Array.isArray(list) || list.some((x) => x !== null && !isObj(x))) return null
  const slots: Slot[] = []
  for (const x of list as (Record<string, unknown> | null)[]) {
    const s = slotOf(x)
    if (s === undefined) return null
    slots.push(s)
  }
  return { ...who, slots }
}
const slotText = (s: Slot): string => (!s ? '비어 있음' : s.path ? quoted(s.path, 200) : '파일이 아닌 재질')
/** got = the object's components, its renderer, the new material */
export function slotChange(got: readonly Answer[], material: string, guid: string, slot: number | undefined): { id: string; type: string; slot: number; key: string; from: string; after: After } | Problem {
  const r = slotsOf(got[1])
  if (!got[1]) return { problem: '이 물체에는 재질을 넣을 렌더러(MeshRenderer 등)가 없어요. 안의 자식 물체에 있을 수 있으니 scene_get_hierarchy 로 찾아보세요.' }
  if (!r || !RENDERERS.includes(r.type)) return { problem: UNREAD }
  if (!parseMaterial(got[2], material)) return { problem: NO_MATERIAL }
  const { slots } = r
  if (!slots.length) return { problem: '이 렌더러에는 재질 칸이 없어요. 사용자에게 Unity 에서 칸을 먼저 만들어 달라고 하세요.' }
  if (slot === undefined && slots.length > 1) return { problem: `재질 칸이 ${slots.length}개예요. slot 으로 어느 칸인지 정해 주세요: ${slots.map((s, i) => `${i} = ${slotText(s)}`).join(', ')}` }
  const at = slot ?? 0
  if (at >= slots.length) return { problem: `재질 칸은 0~${slots.length - 1} 뿐이에요.` }
  if (slots[at]?.guid === guid) return { problem: '그 칸에는 이미 이 재질이 들어 있어요.' }
  const key = (s: Slot): string => s?.key ?? ''
  return {
    id: r.id,
    type: r.type,
    slot: at,
    key: JSON.stringify([r.id, slots.map(key)]),
    from: slotText(slots[at]),
    after: {
      next: inOrder(readProps(r.id)),
      tell: ([a]) => {
        const now = slotsOf(a)
        if (!now || now.id !== r.id || now.type !== r.type) return null
        const kept = now.slots.length === slots.length && now.slots.every((s, i) => i === at || key(s) === key(slots[i]))
        return kept && now.slots[at]?.guid === guid
          ? { ok: true, text: `${r.type} 의 재질 칸 ${at} 에 ${material} 을(를) 넣었고, 다시 읽어 확인했어요.` }
          : { ok: false, text: `재질 칸이 보낸 대로 되지 않았어요. 지금: ${now.slots.map((s, i) => `${i} = ${slotText(s)}`).join(', ')}. 이 사실을 사용자에게 알려 주세요.` }
      }
    }
  }
}

// ---------- an object this run made (../autoCore.ts) ----------

/** What Unity puts on each basic shape (seen on 6000.3), the empty object ('') included. Anything more is not one any more. */
export const SHAPE_PARTS: Readonly<Record<string, readonly string[]>> = {
  '': ['Transform'],
  cube: ['Transform', 'MeshFilter', 'BoxCollider', 'MeshRenderer'],
  sphere: ['Transform', 'MeshFilter', 'SphereCollider', 'MeshRenderer'],
  capsule: ['Transform', 'MeshFilter', 'CapsuleCollider', 'MeshRenderer'],
  cylinder: ['Transform', 'MeshFilter', 'CapsuleCollider', 'MeshRenderer'],
  plane: ['Transform', 'MeshFilter', 'MeshCollider', 'MeshRenderer'],
  quad: ['Transform', 'MeshFilter', 'MeshCollider', 'MeshRenderer']
}
/** the tools `reads` needs. (component_get_properties does not tell how an object is turned: "<unsupported:Quaternion>") */
const OWN_TOOLS = ['scene_get_hierarchy', 'component_get_fields', 'gameobject_find']

export const unityOwn = {
  tools: OWN_TOOLS,
  reads: (id: string): Queries =>
    inOrder({ tool: 'scene_get_hierarchy', args: { root: id, 'include-components': true } }, { tool: 'component_get_fields', args: { target: id, component: 'UnityEngine.Transform' } }, SCRIPTS),
  /** The object as it is now. null = that cannot be told, or it is not (any more) the plain thing gameobject_create makes with these
   *  values: at the top of the scene `place`, nothing in it, exactly the parts of its shape and no script */
  look: (got: readonly Answer[], id: string, place: string, made: ExtArgs): Plain | null => {
    const [a, f, s] = got
    const tree = a && !a.isError ? parseTree(a.text) : null
    const j = json(a)
    if (!tree?.active || JSON.stringify([tree.name, tree.path]) !== place || tree.roots.length !== 1 || tree.roots[0].id !== id || !isObj(j)) return null
    const { path } = tree.roots[0]
    const node = (j.roots as Record<string, unknown>[])[0]
    const parts = node.components
    const shape = made.primitive === undefined ? '' : String(made.primitive)
    const want = Object.prototype.hasOwnProperty.call(SHAPE_PARTS, shape) ? SHAPE_PARTS[shape] : null
    if (!path || parentPath(path) || !Array.isArray(node.children) || node.children.length || node.childCount) return null
    if (!want || !Array.isArray(parts) || !parts.every((c) => typeof c === 'string') || JSON.stringify([...parts].sort()) !== JSON.stringify([...want].sort())) return null
    // the names above are short ones: a script may be called BoxCollider
    if (!noScripts(s, path)) return null
    const fields = json(f)
    const value = (name: string, keys: string): number[] | undefined => {
      const x = Array.isArray(fields) ? fields.filter((y) => isObj(y) && y.name === name) : []
      return x.length === 1 ? vector(x[0].value, keys.split('')) : undefined
    }
    const position = value('m_LocalPosition', 'xyz')
    const rotation = value('m_LocalRotation', 'xyzw')
    const scale = value('m_LocalScale', 'xyz')
    return position && rotation && scale ? { node: JSON.stringify(node), position, rotation, scale } : null
  }
}

// ---------- before the card ----------

/** every object with a script on it, whatever the script is called */
const SCRIPTS: Query = { tool: 'gameobject_find', args: { type: 'UnityEngine.MonoBehaviour' } }
/** Surely no script on this object or in it? (An object of the same name beside it counts too: then it is not sure.) */
export function noScripts(a: Answer | undefined, path: string): boolean {
  const found = a && !a.isError ? parseFound(a.text) : null
  return !!found && !!path && !found.some((o) => o.path === path || o.path.startsWith(`${path}/`))
}

/** What the editor is asked besides its state and the objects. id = the pinned object */
export function unityReads(def: ExtToolDef, args: ExtArgs, id: string): Queries | undefined {
  switch (def.name) {
    case 'gameobject_set_active':
      return args.active === true ? inOrder(SCRIPTS) : undefined
    case 'menu_run':
      // (without a path it only lists)
      return inOrder({ tool: MENU_TOOL, args: {} }, { tool: 'gameobject_get_selection', args: {} })
    case 'material_set_properties':
      return inOrder(readMaterial(String(args.material)))
    case 'component_add':
    case 'script_attach':
      return inOrder(own(id))
    case 'component_set_properties': {
      const short = String(args.type).split('.').pop() ?? ''
      return inOrder({ tool: 'component_get_fields', args: { target: id, component: args.type } }, readProps(id, String(args.type)), ...(mayRunCode([short]) ? [] : [readProps(id, `UnityEngine.${short}`)]))
    }
    case 'material_apply':
      return (got) => {
        if (!got.length) return own(id)
        const type = partsOf(got[0], id)?.find((c) => RENDERERS.includes(c))
        return !type ? null : got.length === 1 ? readProps(id, type) : got.length === 2 ? readMaterial(String(args.material)) : null
      }
    default:
      return undefined
  }
}

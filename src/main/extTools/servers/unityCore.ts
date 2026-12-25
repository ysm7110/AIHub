// [cc/ext] Unity: the tools AI Hub offers, which values they take, and how the editor's answers are read (pure).
// Everything else of `unity mcp` (193 tools: C# execution, jobs, prefabs, files, settings, packages …) is not offered,
// whatever the approval says. Offering another tool = a new entry here (code), never a config file.
import type { CcUnityEditorState } from '../../../shared/ipc'
import type { ExtRefuse } from '../gateCore'
import { HIDDEN_RE, type ExtToolDef } from './toolCore'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** "/Root/Child": a place in the scene. Asset-looking and odd paths are refused. */
function hierarchyProblem(s: string): string | null {
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\')) return '장면 안 경로여야 해요 (예: /Root/Child)'
  const parts = s.slice(1).split('/')
  if (parts.some((p) => !p || p === '..' || p === '.')) return '장면 안 경로가 올바르지 않아요 (예: /Root/Child)'
  if (/^(assets|packages|library|projectsettings)$/i.test(parts[0])) return '에셋이나 프로젝트 파일은 가리킬 수 없어요'
  return null
}
/** type 2 = an object in a scene (1 / 3 are assets: a change there would edit a file) */
const SCENE_ID_RE = /^GlobalObjectId_V1-2-[0-9a-f]{32}-\d{1,20}-\d{1,20}$/i
const sceneHandle = (s: string): string | null =>
  SCENE_ID_RE.test(s) || !hierarchyProblem(s) ? null : '장면 안 물체의 hierarchyPath(/Root/Child) 나 globalId(GlobalObjectId_V1-2-…) 여야 해요'
/** reading may also name an object by its instance id */
const readHandle = (s: string): string | null => (/^-?\d{1,20}$/.test(s) ? null : sceneHandle(s))
/** a scene that is not open is refused by Unity itself (tried) */
const scenePath = (s: string): string | null =>
  !/\.unity$/i.test(s) || /[\\:*?"<>|]/.test(s) || s.startsWith('/') || s.split('/').some((p) => !p || p === '..' || p === '.') ? '열린 장면의 경로여야 해요 (예: Assets/Scenes/Main.unity)' : null
const objectName = (s: string): string | null => (/[/\\]/.test(s) || !s.trim() ? '이름에 / 나 \\ 는 쓸 수 없어요' : null)

export const PRIMITIVES = ['cube', 'sphere', 'capsule', 'cylinder', 'plane', 'quad'] as const
const NUMBER_LIMIT = 1_000_000

export const UNITY_TOOLS: ExtToolDef[] = [
  {
    name: 'editor_status',
    kind: 'read',
    desc: 'State of the open Unity editor: play mode, compiling, unsaved scene, project path.',
    fields: {},
    serverRequired: []
  },
  {
    name: 'scene_list_open',
    kind: 'read',
    desc: 'The scenes open in the editor, with their active / unsaved state.',
    fields: {},
    serverRequired: []
  },
  {
    name: 'scene_get_hierarchy',
    kind: 'read',
    desc: 'The GameObject tree of an open scene (the active one when path is omitted) or of one GameObject. Use depth on big scenes.',
    fields: {
      path: { type: 'string', max: 300, test: scenePath, label: '장면', desc: 'An open scene, e.g. Assets/Scenes/Main.unity. Omit for the active scene.' },
      root: { type: 'string', max: 500, test: readHandle, label: '시작 물체', desc: 'hierarchyPath or globalId of a GameObject in an open scene. Not together with path.' },
      depth: { type: 'integer', min: 0, max: 100, label: '깊이', desc: 'Levels of children to return (0 = roots only). Omit for all.' },
      'include-components': { type: 'boolean', label: '컴포넌트 이름도', desc: 'List component type names too (default true).' }
    },
    serverRequired: []
  },
  {
    name: 'gameobject_find',
    kind: 'read',
    desc: 'Find GameObjects in the open scenes by exact name, tag, component type or hierarchy path. null = nothing found.',
    fields: {
      name: { type: 'string', max: 200, label: '이름', desc: 'Exact name.' },
      tag: { type: 'string', max: 100, label: '태그', desc: "Tag, e.g. 'Player'." },
      type: { type: 'string', max: 200, label: '컴포넌트', desc: "Component type name, e.g. 'Rigidbody'." },
      'hierarchy-path': { type: 'string', max: 500, test: hierarchyProblem, label: '경로', desc: "Exact hierarchy path, e.g. '/Root/Child'." },
      'include-inactive': { type: 'boolean', label: '꺼진 것도', desc: 'Include inactive GameObjects (default true).' }
    },
    serverRequired: []
  },
  {
    name: 'component_get_properties',
    kind: 'read',
    desc: 'The properties of one component of a GameObject (e.g. type Transform for its position).',
    fields: {
      target: { type: 'string', max: 500, test: readHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of the GameObject (with type), or globalId of the component.' },
      type: { type: 'string', max: 200, label: '컴포넌트', desc: "Component type name on that GameObject, e.g. 'Transform'." }
    },
    serverRequired: ['target']
  },
  {
    name: 'console_get',
    kind: 'read',
    desc: 'Recent entries of the Unity console.',
    fields: {
      tail: { type: 'integer', min: 1, max: 500, label: '개수', desc: 'How many of the newest entries (default 100).' },
      level: { type: 'string', max: 10, oneOf: ['log', 'warn', 'error'], label: '종류', desc: 'Least severity to include.' },
      since: { type: 'integer', min: -1, max: Number.MAX_SAFE_INTEGER, label: '이 번호 뒤', desc: "Only entries newer than this cursor ('cursor' of an earlier answer)." },
      'since-session': { type: 'string', max: 100, test: (s) => (/^[\w-]+$/.test(s) ? null : '앞 답의 session 값이어야 해요'), label: '세션', desc: "'session' of that earlier answer." }
    },
    serverRequired: []
  },
  {
    name: 'gameobject_create',
    kind: 'change',
    desc: 'Create an empty GameObject or a basic shape in the active scene. Its parent must be in the active scene; without a parent only one scene may be open. The user approves every call. It is created at the origin; move it with gameobject_set_transform.',
    fields: {
      name: { type: 'string', max: 100, test: objectName, required: true, label: '이름', desc: 'Name of the new GameObject.' },
      primitive: { type: 'string', max: 10, oneOf: PRIMITIVES, label: '모양', desc: 'Basic shape. Omit for an empty GameObject.' },
      parent: { type: 'string', max: 500, test: sceneHandle, label: '넣을 곳(부모)', desc: 'hierarchyPath or globalId of the parent GameObject.' }
    },
    refs: ['parent'],
    needsOneSceneWithout: 'parent',
    serverRequired: []
  },
  {
    name: 'gameobject_set_transform',
    kind: 'change',
    desc: 'Set the local position, rotation (Euler degrees) and / or scale of a GameObject in the active scene. Omitted ones stay. The user approves every call.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of the GameObject.' },
      position: { type: 'vec3', limit: NUMBER_LIMIT, label: '위치', desc: 'Local position [x, y, z].' },
      rotation: { type: 'vec3', limit: NUMBER_LIMIT, label: '회전(도)', desc: 'Local rotation [x, y, z] in degrees.' },
      scale: { type: 'vec3', limit: NUMBER_LIMIT, label: '크기', desc: 'Local scale [x, y, z].' }
    },
    anyOf: ['position', 'rotation', 'scale'],
    refs: ['target'],
    serverRequired: ['target']
  }
]

const SHAPE_KO: Record<string, string> = { cube: '정육면체', sphere: '공', capsule: '캡슐', cylinder: '원기둥', plane: '평면', quad: '사각판' }
/** card value in Korean, where a fixed word stands behind it */
export const unityWord = (field: string, value: string): string => (field === 'primitive' && SHAPE_KO[value] ? `${SHAPE_KO[value]} (${value})` : value)

// ---------- the editor's answers ----------

export interface UnityState {
  projectPath: string
  compiling: boolean
  reloading: boolean
  playMode: string
  ready: boolean
  /** goes up with every script reload: another number = not the same editor session any more. -1 = not told:
   *  nothing is changed then */
  loads: number
  /** an open scene has unsaved changes. null = not told: nothing is changed then */
  dirty: boolean | null
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** editor_status -> what a change needs to know. Anything missing or of another type = null (no change then). */
export function parseState(text: string): UnityState | null {
  const j = json(text) as Record<string, unknown> | null
  if (!j || typeof j !== 'object') return null
  if (typeof j.projectPath !== 'string' || !j.projectPath || typeof j.compiling !== 'boolean') return null
  if (typeof j.domainReloadInProgress !== 'boolean' || typeof j.playMode !== 'string' || typeof j.status !== 'string') return null
  return {
    projectPath: j.projectPath,
    compiling: j.compiling,
    reloading: j.domainReloadInProgress,
    playMode: j.playMode,
    ready: j.status === 'ready',
    loads: Number.isInteger(j.codeLoadCount) && (j.codeLoadCount as number) >= 0 ? (j.codeLoadCount as number) : -1,
    dirty: typeof j.sceneDirty === 'boolean' ? j.sceneDirty : null
  }
}

/** why the editor cannot be changed now ('' = it can) */
export function busyText(s: UnityState): string {
  if (s.playMode !== 'stopped') return 'Unity 가 재생(플레이) 중이라 바꾸지 않았어요. 재생을 멈춘 뒤 다시 해 주세요.'
  if (s.loads < 0 || s.dirty === null) return 'Unity 에디터의 상태를 다 확인하지 못해 바꾸지 않았어요. Unity CLI 와 연결 패키지를 새 버전으로 맞춰 주세요.'
  if (s.compiling || s.reloading) return 'Unity 가 스크립트를 컴파일하는 중이라 바꾸지 않았어요. 끝난 뒤 다시 해 주세요.'
  return s.ready ? '' : 'Unity 에디터가 아직 준비되지 않아 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'
}

// ---------- why there is no connection ----------

/** What stands in the way. The words (cause + what to do, for the AI and the screen alike): config/external-tools.default.json */
export const TROUBLES = ['closed', 'noPackage', 'safeMode', 'dialog', 'busy', 'pending', 'wrongProject', 'noCli', 'cannotRun', 'toolMismatch', 'slow', 'updating', 'lost', 'unknown'] as const
export type UnityTrouble = (typeof TROUBLES)[number]

/** `unity status` (../../claudeCode/unity.ts editorStatus) -> the trouble. ready = it answers again by now */
export const troubleOf = (state: CcUnityEditorState): UnityTrouble =>
  state === 'ready' ? 'lost' : state === 'pipelinePending' ? 'pending' : state === 'error' || state === 'unknown' ? 'unknown' : state

const WHY: Partial<Record<UnityTrouble, ExtRefuse>> = { wrongProject: 'wrong-project', toolMismatch: 'tool-changed', safeMode: 'editor-busy', dialog: 'editor-busy', busy: 'editor-busy', pending: 'editor-busy', slow: 'editor-busy' }
export const troubleWhy = (t: UnityTrouble): ExtRefuse => WHY[t] ?? 'not-connected'

/** ends by itself (compiling, a script reload, play mode starting, the project loading): not shown as broken */
export const passes = (t: UnityTrouble): boolean => t === 'busy' || t === 'pending' || t === 'lost'

/**
 * Did the CLI get no answer from the editor? Seen on 6000.3 / CLI 1.4.0 while scripts reload, when play mode starts and when
 * the editor is closed: `unity mcp` itself goes on and answers with one of these. What the editor refused says "Pipeline
 * server returned 4xx" instead.
 */
export const isOutage = (a: { text: string; isError: boolean }): boolean =>
  a.isError && /^Error: (?:Cannot connect to Unity Editor|No Pipeline instance found|Failed to execute command )/.test(a.text)

/** compiling, reloading scripts or loading: over by itself. Play mode is not: a person has to stop it. */
export const statePasses = (s: UnityState): boolean => s.playMode === 'stopped' && s.loads >= 0 && s.dirty !== null && (s.compiling || s.reloading || !s.ready)

const UNSAVED = '저장하지 않은 장면'
const clean = (s: string): string => s.replace(new RegExp(HIDDEN_RE, 'g'), '')

export interface OpenScenes {
  /** what the card says */
  label: string
  /** what must stay the same until the change runs */
  key: string
  /** the active one */
  name: string
  path: string
  count: number
}

/** scene_list_open -> the open scenes. null = the answer could not be read, or no scene is active. */
export function parseScenes(text: string): OpenScenes | null {
  const j = json(text)
  if (!Array.isArray(j) || !j.length) return null
  const list = j.map((x) => (isObj(x) ? x : {}))
  if (list.some((s) => typeof s.path !== 'string' || typeof s.name !== 'string')) return null
  const active = list.filter((s) => s.isActive === true)
  if (active.length !== 1) return null
  const name = active[0].name as string
  const path = active[0].path as string
  return {
    label: `${clean(path || name) || UNSAVED}${list.length > 1 ? ` (열린 장면 ${list.length}개 중)` : ''}`.slice(0, 300),
    key: JSON.stringify(list.map((s) => [s.name, s.path, s.isActive === true, s.isDirty === true])),
    name,
    path,
    count: list.length
  }
}

const ID_RE = /^-?\d{1,20}$/

export interface SceneTree {
  name: string
  path: string
  active: boolean
  roots: { id: string; path: string }[]
}

/** scene_get_hierarchy (depth 0) -> the scene and its top objects, or the one object that was asked for */
export function parseTree(text: string): SceneTree | null {
  const j = json(text)
  // a prefab file answers too, with no scene at all
  if (!isObj(j) || typeof j.sceneName !== 'string' || typeof j.scenePath !== 'string' || j.assetPath || !Array.isArray(j.roots)) return null
  const roots: SceneTree['roots'] = []
  for (const r of j.roots) {
    if (!isObj(r) || typeof r.instanceId !== 'string' || !ID_RE.test(r.instanceId) || typeof r.hierarchyPath !== 'string') return null
    roots.push({ id: r.instanceId, path: r.hierarchyPath })
  }
  return { name: j.sceneName, path: j.scenePath, active: j.isActive === true, roots }
}

/** gameobject_find -> the objects ([] = nothing found), null = not readable */
export function parseFound(text: string): { id: string; global: string; path: string }[] | null {
  const j = json(text)
  if (j === null) return text.trim() === 'null' ? [] : null
  if (!Array.isArray(j)) return null
  const out: { id: string; global: string; path: string }[] = []
  for (const r of j) {
    if (!isObj(r) || typeof r.instanceId !== 'string' || !ID_RE.test(r.instanceId) || typeof r.globalId !== 'string' || typeof r.hierarchyPath !== 'string') return null
    out.push({ id: r.instanceId, global: r.globalId, path: r.hierarchyPath })
  }
  return out
}

export interface PinnedObject {
  /** the editor's own number of this very object: another object, also one made at the same path, has another one.
   *  Works in scenes that were never saved, where every globalId is the same zeros. */
  id: string
  path: string
  key: string
}

/** Is a handle a globalId (else: a hierarchy path)? */
export const isGlobalId = (handle: string): boolean => SCENE_ID_RE.test(handle)

/**
 * One object of the ACTIVE scene, fixed, or why not. found = every object at `path` in all open scenes: there must be
 * exactly one, also when a globalId names it (the card shows the path and could not tell two of them apart); tree = the object asked for again by its number.
 */
export function pinObject(handle: string, found: { id: string; global: string; path: string }[], id: string, tree: SceneTree | null, scene: OpenScenes): PinnedObject | { problem: string } {
  const f = found.filter((o) => o.id === id)
  if (found.length > 1) return { problem: `그 경로에 물체가 ${found.length}개라 카드에서 어느 것인지 구별할 수 없어요. 사용자에게 이름을 다르게 해 달라고 하세요.` }
  if (f.length !== 1 || !tree || tree.roots.length !== 1 || tree.roots[0].id !== id || tree.roots[0].path !== f[0].path) return { problem: NO_OBJECT }
  if (isGlobalId(handle) ? f[0].global.toLowerCase() !== handle.toLowerCase() : f[0].path !== handle) return { problem: NO_OBJECT }
  if (!tree.active || tree.path !== scene.path || tree.name !== scene.name) return { problem: '활성 장면(지금 작업 중인 장면)에 있는 물체만 바꿀 수 있어요. 다른 장면이나 프리팹 편집 화면의 물체는 바꾸지 않아요.' }
  if (HIDDEN_RE.test(f[0].path) || f[0].path.length > 500) return { problem: '물체 이름에 보이지 않는 글자가 있거나 너무 길어 카드에 정확히 보여 줄 수 없어요.' }
  return { id, path: f[0].path, key: JSON.stringify([id, f[0].global, f[0].path, tree.name, tree.path]) }
}
/**
 * The answer of a change. Only the shapes Unity really gives count (seen on 6000.3): done = the object it changed, as JSON;
 * not done = an error that says the editor refused the request. Everything else = null: what happened is not known.
 */
export function parseChange(a: { text: string; isError: boolean }): { done: true; id: string } | { done: false } | null {
  if (a.isError) return /^Error: Pipeline server returned 4(?!08)\d\d\b/.test(a.text) ? { done: false } : null
  const j = json(a.text)
  if (!isObj(j) || typeof j.instanceId !== 'string' || !ID_RE.test(j.instanceId) || typeof j.globalId !== 'string' || typeof j.hierarchyPath !== 'string') return null
  return j.type === 'GameObject' && !j.assetPath ? { done: true, id: j.instanceId } : null
}

export const NO_OBJECT = '그 물체를 장면에서 찾지 못했어요. 먼저 조회해서 지금 있는 물체인지 확인하세요.'

// ---------- calls around the gate ----------

/** `unity` subcommands that drive the open editor (or start something that does). `status`, `--version`, `open` … stay. */
const DRIVES = new Set(['command', 'cmd', 'mcp', 'shell', 'job'])

/** Splits a command line into words the way a shell does (quotes keep spaces together); ';' = the end of one command. */
function shellWords(command: string): string[] {
  const s = command.replace(/[\\`^]\r?\n/g, ' ')
  const out: string[] = []
  let word = ''
  let open = false
  const push = (): void => {
    if (word || open) out.push(word)
    word = ''
    open = false
  }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"' || c === "'") {
      const end = s.indexOf(c, i + 1)
      // text inside quotes may itself be a command (cmd /c "unity mcp"): the caller looks into words with spaces
      word += end < 0 ? s.slice(i + 1) : s.slice(i + 1, end)
      open = true
      if (end < 0) break
      i = end
    } else if (c === '`' || c === '^') continue
    else if (/\s/.test(c)) {
      push()
      if (c === '\n' || c === '\r') out.push(';')
    } else if (/[;&|(){}<>,]/.test(c)) {
      push()
      out.push(';')
    } else word += c
  }
  push()
  return out
}

const RUNS_TEXT = /^(?:-[a-z]*c|\/[ck]|-command|iex|invoke-expression|eval|(?:.*[\\/])?(?:cmd|powershell|pwsh|bash|sh)(?:\.exe)?)$/i
const PROGRAM_RE = /(?:^|[\\/=])unity(?:\.exe|\.cmd|\.bat)?$/i
/** looking only, or not about the editor at all */
const HARMLESS = new Set(['status', '--version', '-v', 'version', '--help', '-h', 'help'])

/**
 * What a Bash / PowerShell command does with the Unity CLI:
 *  - 'drives': runs `unity command` / `unity mcp` (or their other names)
 *  - 'unsure': runs `unity` with something else, or the subcommand is not clear: never by an old allow rule, always a card
 *  - 'safe': only status / version / help; null = `unity` is not run at all
 * A check of the letters only: a command that builds the name in pieces gets through (the usual approval card is the last
 * guard there).
 */
export function unityUse(command: string, depth = 0): 'drives' | 'unsure' | 'safe' | null {
  const words = shellWords(command)
  let use: 'drives' | 'unsure' | 'safe' | null = null
  const worse = (u: typeof use): void => {
    const rank = [null, 'safe', 'unsure', 'drives']
    if (rank.indexOf(u) > rank.indexOf(use)) use = u
  }
  for (let i = 0; i < words.length; i++) {
    // a quoted text that a shell runs: cmd /c "unity mcp", bash -c '…', iex "…" (not a commit message or an echo)
    if (/\s/.test(words[i]) && depth < 3 && i > 0 && RUNS_TEXT.test(words[i - 1])) worse(unityUse(words[i], depth + 1))
    if (!PROGRAM_RE.test(words[i])) continue
    // `cd unity`, `ls ./unity`: a word that is not the start of a command and has nothing of the CLI after it
    const start = i === 0 || words[i - 1] === ';' || /^(?:start-process|start|exec|env|sudo|time|nohup|call|\/c|\/k|-c|-command|-filepath)$/i.test(words[i - 1]) || /^[A-Za-z_]\w*=/.test(words[i - 1])
    let end = i + 1
    while (end < words.length && words[end] !== ';') end++
    const rest = words.slice(i + 1, end).flatMap((w) => w.split(/\s+/)).map((w) => w.toLowerCase())
    // an option's value may stand before the subcommand, and which options take one is not known: every word counts
    if (rest.some((w) => DRIVES.has(w))) worse('drives')
    else if (start) worse(rest.length && HARMLESS.has(rest[0]) ? 'safe' : 'unsure')
  }
  return use
}
export const drivesUnity = (command: string): boolean => unityUse(command) === 'drives'

/** Is a registered MCP server (command + args of a settings file) the Unity CLI's own `unity mcp`, whatever its name? */
export function isUnityMcp(command: unknown, args: unknown): boolean {
  if (typeof command !== 'string') return false
  const list = Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : []
  const words = [command, ...list].flatMap((w, i) => [...(i === 0 ? [w] : []), ...w.replace(/["'`^]/g, '').split(/[\s;&|]+/)]).filter(Boolean)
  const at = words.findIndex((w) => /(?:^|[\\/])unity(?:\.exe|\.cmd|\.bat)?$/i.test(w))
  return at >= 0 && words.slice(at + 1).some((w) => w.toLowerCase() === 'mcp')
}

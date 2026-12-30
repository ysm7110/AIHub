// [cc/ext] Unity: the tools AI Hub offers, which values they take, and how the editor's answers are read (pure).
// Everything else of `unity mcp` (193 tools: C# execution, jobs, deleting, files, settings, packages …) is not offered,
// whatever the approval says. Offering another tool = a new entry here (code), never a config file.
import type { CcUnityEditorState } from '../../../shared/ipc'
import { crc32, inflateSync } from 'node:zlib'
import type { ExtRefuse } from '../gateCore'
import { HIDDEN_RE, hasUnseen, type ExtArgs, type ExtToolDef } from './toolCore'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The id Unity gives a project when it is made (ProjectSettings/ProjectSettings.asset, a text file). '' = not certain: it must
 *  stand in the file exactly once, in the one PlayerSettings block, and the file has no merge conflict */
export function productGuid(text: string): string {
  const lines = text.split(/\r?\n/)
  if (lines.some((l) => /^(?:<{7}|={7}|>{7})/.test(l)) || text.split('productGUID').length !== 2) return ''
  const start = lines.indexOf('PlayerSettings:')
  if (start < 0 || lines.indexOf('PlayerSettings:', start + 1) >= 0) return ''
  const end = lines.findIndex((l, i) => i > start && /^\S/.test(l))
  const all = lines.slice(start + 1, end < 0 ? undefined : end).flatMap((l) => /^ {2}productGUID: ([0-9a-f]{32})[ \t]*$/.exec(l)?.[1] ?? [])
  return all.length === 1 && !/^0+$/.test(all[0]) ? all[0] : ''
}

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
/** names Windows gives to devices, whatever their ending */
const DEVICE_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|$)/i
/**
 * "Assets/Folder/Name.ext" of the project, in the one spelling we accept (the disk itself: ./unityCheck.ts). Names Windows
 * reads as something else, and names Unity skips (.x, x~), are refused.
 */
export function assetPathProblem(s: string): string | null {
  const parts = s.split('/')
  if (parts[0] !== 'Assets' || parts.length < 2) return 'Assets/ 로 시작하는 프로젝트 안 경로여야 해요 (예: Assets/Prefabs/Robot.prefab)'
  const bad = parts.some((p) => !p.trim() || p.startsWith('.') || /[\\:*?"<>|]|[ .~]$/.test(p) || DEVICE_RE.test(p))
  return bad ? '프로젝트 안 경로가 올바르지 않아요 (예: Assets/Prefabs/Robot.prefab)' : null
}
const folderPath = (s: string): string | null => (s === 'Assets' ? null : assetPathProblem(s))
const MODEL_RE = /[^/]\.(?:fbx|obj|blend|dae|3ds|dxf|ma|mb|max|c4d|skp)$/i
/** Unity's own tool takes only .prefab files (tried with an FBX, 6000.3 / package 1.2.0): told here instead of a useless card */
const NO_MODEL = '모델 파일(FBX 등)은 model_place 로 놓으세요.'
const modelPath = (s: string): string | null => assetPathProblem(s) ?? (MODEL_RE.test(s) ? null : '모델 파일(FBX, OBJ 등)이어야 해요. 프리팹은 prefab_instantiate 로 놓으세요.')
const newPrefab = (s: string): string | null => assetPathProblem(s) ?? (/[^/]\.prefab$/i.test(s) ? null : '.prefab 으로 끝나야 해요')
const prefabPath = (s: string): string | null => (!assetPathProblem(s) && MODEL_RE.test(s) ? NO_MODEL : newPrefab(s))
const sceneFile = (s: string): string | null => assetPathProblem(s) ?? (!/[^/]\.unity$/i.test(s) ? '.unity 로 끝나는 장면 파일이어야 해요 (예: Assets/Scenes/Main.unity)' : hasUnseen(s) ? UNSEEN_KO : null)
const ending = (re: RegExp, why: string) => (s: string): string | null => assetPathProblem(s) ?? (!re.test(s) ? why : hasUnseen(s) ? UNSEEN_KO : null)
const materialFile = ending(/[^/]\.mat$/i, '.mat 으로 끝나는 재질 파일이어야 해요 (예: Assets/Materials/Red.mat)')
const scriptFile = ending(/[^/]\.cs$/i, '.cs 로 끝나는 스크립트 파일이어야 해요 (예: Assets/Scripts/Player.cs)')
const UNSEEN_KO = '보이지 않는 글자는 쓸 수 없어요'

/** what may be brought into a project, and what Unity must call it afterwards. No code, no archives, no Unity files. */
const IMPORTS: Record<string, string> = { fbx: 'GameObject', obj: 'GameObject', png: 'Texture2D', jpg: 'Texture2D', tga: 'Texture2D', wav: 'AudioClip', mp3: 'AudioClip', ogg: 'AudioClip' }
/** the ending of a file we may import, or '' */
export const importType = (path: string): string => {
  const ext = /[^/\\]\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? ''
  return Object.prototype.hasOwnProperty.call(IMPORTS, ext) ? ext : ''
}
const IMPORT_KO = `가져올 수 있는 파일은 ${Object.keys(IMPORTS).join(', ')} 뿐이에요`
/** only its spelling: where it really leads is looked at on the disk (./unityCheck.ts) */
const sourcePath = (s: string): string | null => {
  const rest = s.replace(/^[a-z]:(?=[\\/])/i, '')
  if (/[:*?"<>|]/.test(rest) || rest.split(/[\\/]/).some((p) => DEVICE_RE.test(p))) return '파일 경로가 올바르지 않아요 (예: models/robot.fbx)'
  return hasUnseen(s) ? UNSEEN_KO : importType(s) ? null : IMPORT_KO
}
const newImport = (s: string): string | null => assetPathProblem(s) ?? (hasUnseen(s) ? UNSEEN_KO : importType(s) ? null : IMPORT_KO)
const objectName = (s: string): string | null => (/[/\\]/.test(s) || !s.trim() ? '이름에 / 나 \\ 는 쓸 수 없어요' : null)

export const MENU_PATH_MAX = 200
/** a menu as Unity lists it: "Tools/Plant trees". Without a path Unity would list its menus instead */
export const menuPathProblem = (s: string): string | null => (s.length <= MENU_PATH_MAX && s === s.trim() && s.includes('/') && s.split('/').every((p) => p.trim()) ? null : 'menu_list 가 알려 준 메뉴 경로를 글자 그대로 적어요 (예: Tools/나무 심기)')

const testFilter = (s: string): string | null => (!s.trim() ? '빈칸만으로는 안 돼요. 모두 돌리려면 이 값을 빼세요' : hasUnseen(s) ? UNSEEN_KO : null)

export const PRIMITIVES = ['cube', 'sphere', 'capsule', 'cylinder', 'plane', 'quad'] as const
const NUMBER_LIMIT = 1_000_000

export const words = (s: string): string[] => s.split(' ')
export const SOLID = words('Rigidbody BoxCollider SphereCollider CapsuleCollider MeshCollider CharacterController HingeJoint FixedJoint SpringJoint')
export const FLAT = words('Rigidbody2D BoxCollider2D CircleCollider2D CapsuleCollider2D PolygonCollider2D')
export const DRAWS = words('MeshRenderer SpriteRenderer LineRenderer TrailRenderer ParticleSystem')
/** Every component of these three kinds that Unity 6000.3 has (its own list: UnityEngine.*Module.xml). By name, not by the end
 *  of a name: "HealthBarRenderer" is a script and in nobody's way */
export const RENDERER_KINDS = new Set(words('MeshRenderer SkinnedMeshRenderer SpriteRenderer LineRenderer TrailRenderer ParticleSystemRenderer BillboardRenderer SpriteMask TilemapRenderer SpriteShapeRenderer VFXRenderer'))
export const SOLID_KINDS = new Set([...SOLID, ...words('ArticulationBody TerrainCollider WheelCollider CharacterJoint ConfigurableJoint ConstantForce Cloth')])
export const FLAT_KINDS = new Set([...FLAT, ...words('EdgeCollider2D CompositeCollider2D CustomCollider2D TilemapCollider2D DistanceJoint2D FixedJoint2D FrictionJoint2D HingeJoint2D RelativeJoint2D SliderJoint2D SpringJoint2D TargetJoint2D WheelJoint2D AreaEffector2D BuoyancyEffector2D PlatformEffector2D PointEffector2D SurfaceEffector2D ConstantForce2D')])
/** All of them Unity's own, in the namespace UnityEngine, and none runs code of the project. Offering another one = here. */
export const COMPONENTS: readonly string[] = [...SOLID, ...FLAT, 'MeshFilter', ...DRAWS, ...words('Light Camera AudioSource AudioListener ReflectionProbe LODGroup Animator')]
/** a type name as Unity writes it: Rigidbody, Game.Player */
const typeName = (s: string): string | null => (/^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(s) && !hasUnseen(s) ? null : '컴포넌트 이름만 적어요 (예: Rigidbody)')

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
    desc: 'Recent entries of the Unity console, oldest first. Stack traces are shortened; when it is too much the oldest entries are left out.',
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
    desc: 'Create an empty GameObject or a basic shape in the active scene. Its parent must be in the active scene; without a parent only one scene may be open. The user may be asked to approve it. It is created at the origin; move it with gameobject_set_transform.',
    fields: {
      name: { type: 'string', max: 100, test: objectName, required: true, label: '이름', desc: 'Name of the new GameObject.' },
      primitive: { type: 'string', max: 10, oneOf: PRIMITIVES, label: '모양', desc: 'Basic shape. Omit for an empty GameObject.' },
      parent: { type: 'string', max: 500, test: sceneHandle, label: '넣을 곳(부모)', desc: 'hierarchyPath or globalId of the parent GameObject.' }
    },
    refs: ['parent'],
    needsOneSceneWithout: 'parent',
    auto: 'make',
    serverRequired: []
  },
  {
    name: 'gameobject_set_transform',
    kind: 'change',
    desc: 'Set the local position, rotation (Euler degrees) and / or scale of a GameObject in the active scene. Omitted ones stay. The user may be asked to approve it.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of the GameObject.' },
      position: { type: 'vec3', limit: NUMBER_LIMIT, label: '위치', desc: 'Local position [x, y, z].' },
      rotation: { type: 'vec3', limit: NUMBER_LIMIT, label: '회전(도)', desc: 'Local rotation [x, y, z] in degrees.' },
      scale: { type: 'vec3', limit: NUMBER_LIMIT, label: '크기', desc: 'Local scale [x, y, z].' }
    },
    anyOf: ['position', 'rotation', 'scale'],
    refs: ['target'],
    auto: 'move',
    serverRequired: ['target']
  },
  {
    name: 'asset_find',
    kind: 'read',
    desc: 'Find project assets by type, name part and / or label. Models and prefabs are type GameObject. null = nothing found.',
    fields: {
      name: { type: 'string', max: 200, label: '이름', desc: 'Part of the name.' },
      type: { type: 'string', max: 200, label: '종류', desc: 'Type name, e.g. GameObject, Material.' },
      label: { type: 'string', max: 100, label: '라벨', desc: 'Asset label.' },
      'search-in': { type: 'string', max: 300, test: folderPath, label: '폴더', desc: 'Folder, e.g. Assets/Models.' },
      limit: { type: 'integer', min: 1, max: 100, label: '개수', desc: 'Most results (default 30).' }
    },
    anyOf: ['name', 'type', 'label'],
    fill: { limit: 30 },
    serverRequired: []
  },
  {
    name: 'prefab_instantiate',
    kind: 'change',
    desc: 'Place a .prefab file into the active scene (only one scene may be open). For model files (FBX …) use model_place. The user approves every call.',
    fields: {
      prefab: { type: 'string', max: 300, test: prefabPath, required: true, label: '프리팹', desc: 'e.g. Assets/Prefabs/Robot.prefab' },
      name: { type: 'string', max: 100, test: objectName, label: '놓을 이름', desc: 'Name of the new object.' }
    },
    withheld: { 'scene-path': null },
    needsOneScene: true,
    closer: true,
    serverRequired: ['prefab']
  },
  {
    name: 'prefab_unpack',
    kind: 'change',
    desc: 'Cut a placed prefab or model in the active scene from its file, so its parts can be moved to other parents. The file stays as it is. The user approves every call.',
    fields: {
      instance: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of its top object.' },
      completely: { type: 'boolean', label: '안쪽 프리팹까지', desc: 'Also the prefabs and models inside it (default false). true is needed to take the parts of a model apart.' }
    },
    refs: ['instance'],
    fill: { completely: false },
    destructive: true,
    closer: true,
    about: 'instance',
    serverRequired: ['instance']
  },
  {
    name: 'gameobject_set_parent',
    kind: 'change',
    desc: 'Move a GameObject of the active scene under another one, or to the top level without parent. The user approves every call.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId.' },
      parent: { type: 'string', max: 500, test: sceneHandle, label: '넣을 곳(부모)', desc: 'hierarchyPath or globalId. Omit for the top level.' },
      'world-position-stays': { type: 'boolean', words: ['그대로', '새 부모 기준으로 바뀜'], label: '보이는 위치', desc: 'Keep where it is in the world (default true).' }
    },
    refs: ['target', 'parent'],
    fill: { 'world-position-stays': true },
    closer: true,
    about: 'target',
    serverRequired: ['target']
  },
  {
    name: 'gameobject_set_active',
    kind: 'change',
    desc: 'Switch a GameObject of the active scene on or off. The user approves every call.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId.' },
      active: { type: 'boolean', words: ['켜기', '끄기'], required: true, label: '켜기·끄기', desc: 'true = on.' }
    },
    refs: ['target'],
    closer: true,
    about: 'target',
    serverRequired: ['target', 'active']
  },
  {
    name: 'prefab_create',
    kind: 'change',
    desc: 'Save a GameObject of the active scene as a NEW .prefab file (an existing file is never replaced). The user approves every call.',
    fields: {
      source: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId.' },
      path: { type: 'string', max: 200, test: newPrefab, required: true, label: '새 파일', desc: 'e.g. Assets/Prefabs/Robot.prefab' }
    },
    refs: ['source'],
    destructive: true,
    closer: true,
    makes: 'path',
    serverRequired: ['source', 'path']
  },
  {
    name: 'model_place',
    kind: 'change',
    desc: 'Place a model file (FBX, OBJ …) of the project into the active scene. Makes one small .prefab next to it that only points to the model (used again next time). To take its parts apart: prefab_unpack with completely true. The user approves every call.',
    fields: {
      model: { type: 'string', max: 300, test: modelPath, required: true, label: '모델', desc: 'e.g. Assets/Models/Robot.fbx' },
      name: { type: 'string', max: 100, test: objectName, label: '놓을 이름', desc: 'Name of the new object (default: the name of the file).' }
    },
    uses: ['asset_write_text', 'prefab_instantiate'],
    needsOneScene: true,
    closer: true,
    serverRequired: []
  },
  {
    name: 'asset_import',
    kind: 'change',
    desc: "Copy a model, picture or sound file (fbx, obj, png, jpg, tga, wav, mp3, ogg) from this room's work folder into the Unity project as a NEW asset (an existing file is never replaced). Files outside the work folder are refused. The user approves every call.",
    fields: {
      source: { type: 'string', max: 500, test: sourcePath, required: true, label: '원본', desc: 'The file: its path in the work folder of this room, e.g. models/robot.fbx (or absolute).' },
      path: { type: 'string', max: 200, test: newImport, required: true, label: '넣을 곳', desc: 'The new asset, with the same ending, e.g. Assets/Models/robot.fbx' }
    },
    withheld: { confirm: false, 'dry-run': false },
    destructive: true,
    closer: true,
    makes: 'path',
    serverRequired: ['source', 'path']
  },
  {
    name: 'gameobject_delete',
    kind: 'change',
    desc: 'Delete a GameObject of the active scene, with everything in it. No file is deleted. The user approves every call.',
    fields: { target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '지울 물체', desc: 'hierarchyPath or globalId.' } },
    refs: ['target'],
    destructive: true,
    closer: true,
    about: 'target',
    removes: true,
    serverRequired: ['target']
  },
  {
    name: 'asset_copy',
    kind: 'change',
    desc: 'Copy a scene file (.unity) to a NEW .unity file (an existing file is never replaced). Copies the saved file: unsaved changes of an open scene are not in the copy. Does not open the copy. The user approves every call.',
    fields: {
      asset: { type: 'string', max: 300, test: sceneFile, required: true, label: '장면 파일', desc: 'e.g. Assets/Scenes/Main.unity' },
      destination: { type: 'string', max: 200, test: sceneFile, required: true, label: '새 파일', desc: 'e.g. Assets/Scenes/Main_copy.unity' }
    },
    withheld: { confirm: false, 'dry-run': false },
    destructive: true,
    closer: true,
    makes: 'destination',
    gives: 'SceneAsset',
    serverRequired: ['asset', 'destination']
  },
  {
    name: 'scene_save',
    kind: 'change',
    desc: "Save the active scene to its own file, with ALL its unsaved changes (the user's too). A scene that was never saved is refused. The user approves every call.",
    fields: {},
    // the app itself names the file: the one on the card
    withheld: { path: null },
    closer: true,
    whole: true,
    makes: 'path',
    gives: 'SceneAsset',
    serverRequired: []
  },
  {
    name: 'material_get_properties',
    kind: 'read',
    desc: 'The shader of a material file and all its values (name, type, range).',
    fields: { material: { type: 'string', max: 300, test: materialFile, required: true, label: '재질', desc: 'e.g. Assets/Materials/Red.mat' } },
    serverRequired: ['material']
  },
  {
    name: 'material_create',
    kind: 'change',
    desc: "Make a NEW material file (.mat) with the project's usual lit shader (an existing file is never replaced). Then material_set_properties, then material_apply. The user approves every call.",
    fields: { path: { type: 'string', max: 200, test: materialFile, required: true, label: '새 파일', desc: 'e.g. Assets/Materials/Red.mat' } },
    uses: ['asset_create'],
    asks: ['material_get_properties'],
    sends: 'asset_create',
    closer: true,
    makes: 'path',
    gives: 'Material',
    serverRequired: []
  },
  {
    name: 'material_set_properties',
    kind: 'change',
    desc: 'Set number and colour values of a material file. Saved to the file at once; every object with this material changes. Not possible: textures, another shader, keywords (so no emission and no transparency). The user approves every call.',
    fields: {
      material: { type: 'string', max: 300, test: materialFile, required: true, label: '재질', desc: 'e.g. Assets/Materials/Red.mat' },
      properties: { type: 'values', max: 12, required: true, label: '값', desc: 'Shader property name -> number or colour ([r,g,b,a] 0-1 or "#RRGGBB"), e.g. {"_BaseColor":[1,0,0,1],"_Smoothness":0.8}. Names: material_get_properties.' }
    },
    withheld: { shader: null, 'render-queue': null, 'enable-keywords': null, 'disable-keywords': null, confirm: false, 'dry-run': false },
    destructive: true,
    closer: true,
    asks: ['material_get_properties'],
    answer: 'material',
    serverRequired: ['material']
  },
  {
    name: 'material_apply',
    kind: 'change',
    desc: 'Put a material file on a GameObject of the active scene (one slot of its MeshRenderer, SkinnedMeshRenderer, LineRenderer or TrailRenderer; the other slots stay). The user approves every call.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of the GameObject with the renderer.' },
      material: { type: 'string', max: 300, test: materialFile, required: true, label: '새 재질', desc: 'e.g. Assets/Materials/Red.mat' },
      slot: { type: 'integer', min: 0, max: 63, label: '재질 칸', desc: 'Which slot, from 0. Needed only when it has more than one.' }
    },
    refs: ['target'],
    uses: ['component_set_properties'],
    asks: ['scene_get_hierarchy', 'component_get_properties', 'material_get_properties'],
    sends: 'component_set_properties',
    closer: true,
    answer: 'component',
    serverRequired: []
  },
  {
    name: 'component_add',
    kind: 'change',
    desc: "Add one of Unity's own components to a GameObject of the active scene. Scripts of the project: script_attach. Components cannot be removed here. The user approves every call.",
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId.' },
      type: { type: 'string', max: 40, oneOf: COMPONENTS, required: true, label: '붙일 컴포넌트', desc: 'Which component.' }
    },
    refs: ['target'],
    closer: true,
    asks: ['scene_get_hierarchy', 'component_get_properties'],
    answer: 'component',
    serverRequired: ['target', 'type']
  },
  {
    name: 'component_set_properties',
    kind: 'change',
    desc: 'Set simple values of one component of a GameObject in the active scene, scripts too: true/false, numbers, choices, vectors, colours. Not possible: texts, references to other objects or files, events, lists, fields inside other fields. The user approves every call.',
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId of the GameObject.' },
      type: { type: 'string', max: 200, test: typeName, required: true, label: '컴포넌트', desc: "Its type name, e.g. 'Rigidbody'." },
      properties: { type: 'values', max: 12, required: true, label: '값', desc: 'Name -> value, names as component_get_properties gives them, e.g. {"m_Mass":2,"m_UseGravity":false}.' }
    },
    refs: ['target'],
    closer: true,
    asks: ['component_get_fields', 'component_get_properties'],
    answer: 'component',
    serverRequired: ['target', 'properties']
  },
  {
    name: 'script_attach',
    kind: 'change',
    desc: "Add a script of the project (a compiled MonoBehaviour) to a GameObject of the active scene. The project's code may run at that moment. The user approves every call.",
    fields: {
      target: { type: 'string', max: 500, test: sceneHandle, required: true, label: '물체', desc: 'hierarchyPath or globalId.' },
      script: { type: 'string', max: 300, test: scriptFile, required: true, label: '스크립트', desc: 'e.g. Assets/Scripts/Player.cs' }
    },
    withheld: { type: null },
    refs: ['target'],
    closer: true,
    asks: ['scene_get_hierarchy', 'component_get_properties'],
    answer: 'component',
    serverRequired: ['target']
  },
  {
    name: 'capture_game_view',
    kind: 'read',
    desc: 'A picture of what the Game view of the editor shows, also while the game is playing.',
    fields: {},
    withheld: { width: 1280, height: 720, camera: null, 'output-path': null, 'include-inline-image': false, 'max-resolution': 0, source: null, overlay: null },
    picture: true,
    serverRequired: []
  },
  {
    name: 'capture_scene_view',
    kind: 'read',
    desc: 'A picture of the scene as the Scene view of the editor looks at it (the scene only: no grid, handles or toolbars), also while the game is playing.',
    fields: {},
    withheld: { width: 1280, height: 720, 'output-path': null, 'include-inline-image': false, 'max-resolution': 0, source: null },
    picture: true,
    serverRequired: []
  },
  {
    name: 'editor_playmode_start',
    kind: 'change',
    desc: "Start the game in the editor (play mode). Runs the project's code. While it plays nothing can be changed; look with the capture tools, console_get and the other reading tools. What the game changes in the scene is gone when it stops. Stop it with editor_playmode_stop when you are done. The user approves every call.",
    fields: {},
    withheld: { 'run-in-background': true },
    closer: true,
    play: 'start',
    serverRequired: []
  },
  {
    name: 'editor_playmode_stop',
    kind: 'change',
    desc: 'Stop the game that plays in the editor. What the game changed in the scene is gone then. The user approves every call.',
    fields: {},
    play: 'stop',
    serverRequired: []
  },
  {
    name: 'menu_list',
    kind: 'read',
    desc: "The menus of the project's own editor scripts that the user allows you to ask for.",
    fields: {},
    uses: ['editor_invoke_menu'],
    local: true,
    serverRequired: []
  },
  {
    name: 'menu_run',
    kind: 'change',
    desc: "Run one menu that menu_list shows (code of the project; it can do anything). The answer only says that it was called, never what it did: look with the reading tools and console_get. The user approves every call.",
    fields: { path: { type: 'string', max: MENU_PATH_MAX, test: menuPathProblem, required: true, label: '메뉴', desc: 'Exactly as menu_list gives it, e.g. Tools/Plant trees' } },
    uses: ['editor_invoke_menu'],
    asks: ['gameobject_get_selection'],
    sends: 'editor_invoke_menu',
    closer: true,
    calls: true,
    serverRequired: []
  },
  {
    name: 'test_start',
    kind: 'change',
    desc: "Run the project's edit mode tests with the code Unity has loaded NOW (it does not compile), wait for the end (3 minutes at most) and get the result. No play mode tests, none marked [Explicit]. Look up test names in the project's test code files. Refused while a scene is unsaved or scripts have compile errors. The user approves every call.",
    fields: { filter: { type: 'string', max: 200, test: testFilter, label: '테스트', desc: 'Part of the full test name (upper / lower case does not count), e.g. Inventory. Omit to run all of them.' } },
    uses: ['test_run', 'test_cancel', 'test_status', 'script_recompile_status', 'test_list'],
    asks: ['test_status', 'script_recompile_status', 'test_list'],
    sends: 'test_run',
    tests: true,
    serverRequired: []
  }
]

export const MENU_TOOL = 'editor_invoke_menu'
/** Tools of the program that only the app itself uses, inside one of the above. The AI is never shown them and a call of
 *  them is refused as unknown. asset_write_text imports only the file it writes (no asset_refresh, so no compile starts)
 *  and does not replace a file without `confirm`, which is never sent. */
const INNER_TOOLS: ExtToolDef[] = [
  {
    name: 'asset_write_text',
    kind: 'change',
    desc: '',
    fields: { path: { type: 'string', max: 400, label: '', desc: '' }, contents: { type: 'string', max: 2000, label: '', desc: '' } },
    withheld: { confirm: false, 'dry-run': false },
    destructive: true,
    serverRequired: ['path', 'contents']
  },
  // only for material_create: the app names the type, and never sends confirm (which would replace a file)
  {
    name: 'asset_create',
    kind: 'change',
    desc: '',
    fields: { path: { type: 'string', max: 400, label: '', desc: '' }, type: { type: 'string', max: 100, label: '', desc: '' } },
    withheld: { shader: null, confirm: false, 'dry-run': false },
    destructive: true,
    serverRequired: ['path', 'type']
  },
  // runs ANY menu of the editor; without a path it lists them. The path it gets is one the person picked (./unityMenus.ts)
  {
    name: MENU_TOOL,
    kind: 'change',
    desc: '',
    fields: { path: { type: 'string', max: MENU_PATH_MAX, none: '', label: '', desc: '' } },
    destructive: true,
    serverRequired: []
  },
  { name: 'gameobject_get_selection', kind: 'read', desc: '', fields: {}, serverRequired: [] },
  // tells what kind each field is, which component_get_properties does not
  {
    name: 'component_get_fields',
    kind: 'read',
    desc: '',
    fields: { target: { type: 'string', max: 500, label: '', desc: '' }, component: { type: 'string', max: 200, label: '', desc: '' } },
    withheld: { field: null, detail: null },
    serverRequired: ['target']
  },
  // only for test_start (./unityTests.ts): always edit mode, by name, without [Explicit], and without waiting for the end. test_list runs code
  // of the project ([TestCaseSource] …), so it is only asked after the card was allowed
  { name: 'test_list', kind: 'read', desc: '', fields: { mode: { type: 'string', max: 10, oneOf: ['editor'], label: '', desc: '' } }, serverRequired: [] },
  {
    name: 'test_run',
    kind: 'change',
    desc: '',
    fields: {
      mode: { type: 'string', max: 10, oneOf: ['editor'], label: '', desc: '' },
      filter: { type: 'string', max: 200, label: '', desc: '' },
      'filter-type': { type: 'string', max: 10, oneOf: ['TestName'], label: '', desc: '' },
      'include-explicit': { type: 'boolean', label: '', desc: '' },
      'async-tests': { type: 'boolean', label: '', desc: '' }
    },
    withheld: { timeout: 600 },
    newer: { save: false }, // 1.2.0: never sent, so it refuses what is not saved
    serverRequired: []
  },
  { name: 'test_cancel', kind: 'change', desc: '', fields: {}, serverRequired: [] },
  { name: 'test_status', kind: 'read', desc: '', fields: {}, withheld: { detail: null }, newer: { id: null }, serverRequired: [] },
  { name: 'script_recompile_status', kind: 'read', desc: '', fields: {}, newer: { id: null }, serverRequired: [] }
]
/** what `unity mcp` is asked for and compared with */
export const SERVER_TOOLS: ExtToolDef[] = [...UNITY_TOOLS.filter((t) => !t.uses), ...INNER_TOOLS]
/** scene_get_hierarchy as com.unity.pipeline 1.0.1 has it: only a whole scene, so nobody can ask what is needed for a change. Tests go without
 *  it there, and with no other shape (./unityLink.ts look) */
export const OLD_TREE: ExtToolDef = { name: 'scene_get_hierarchy', kind: 'read', desc: '', fields: { path: { type: 'string', max: 500, label: '', desc: '' } }, serverRequired: [] }

/** The whole content of the file model_place makes: a prefab that is nothing but the model. Only a guid gets into it. */
export function modelPrefab(guid: string): string {
  if (!/^[0-9a-f]{32}$/.test(guid)) throw new Error('not a guid')
  const none = ['Modifications', 'RemovedComponents', 'RemovedGameObjects', 'AddedGameObjects', 'AddedComponents'].map((k) => `    m_${k}: []\n`).join('')
  return `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!1001 &1000000000000000001\nPrefabInstance:\n  m_ObjectHideFlags: 0\n  serializedVersion: 2\n  m_Modification:\n    serializedVersion: 3\n    m_TransformParent: {fileID: 0}\n${none}  m_SourcePrefab: {fileID: 100100000, guid: ${guid}, type: 3}\n`
}

/** The answer of asset_write_text: 'made' = this file is there and Unity reads it as a prefab, 'odd' = there but not that,
 *  'no' = refused, nothing written, null = not known. */
export function parseMade(a: { text: string; isError: boolean }, path: string): 'made' | 'odd' | 'no' | null {
  if (a.isError) return failureOf(a) === 'refused' ? 'no' : null
  const j = json(a.text)
  if (!isObj(j) || typeof j.assetPath !== 'string' || j.assetPath.toLowerCase() !== path.toLowerCase()) return null
  return j.type === 'GameObject' ? 'made' : 'odd'
}
/** Surely nothing was done */
export const isUntouched = (a: { text: string; isError: boolean }): boolean => failureOf(a) === 'refused'

// ---------- pictures ----------

/**
 * What a capture is asked for: a picture that comes back in the answer itself, without a path, so it is never written to the
 * disk. The sources are named, and both only read what Unity drew itself (seen in com.unity.pipeline 1.2.0): 'screen' of the
 * GAME view is that view's own render target, 'camera' of the SCENE view draws its camera off-screen. Never used: 'screen' of
 * the scene view and capture_editor_window, which copy an editor window as it stands on the screen.
 */
const captureSource = (tool: string): string => (tool === 'capture_game_view' ? 'screen' : 'camera')
export interface Size {
  width: number
  height: number
}
/** view = the real size of what is shown (else 16:9): Unity stretches the picture to the size asked for. Never made bigger. */
export function captureArgs(tool: string, edge: number, view: Size | null): ExtArgs {
  const v = view ?? { width: 16_000, height: 9000 }
  const f = Math.min(1, edge / Math.max(v.width, v.height))
  return { width: Math.max(1, Math.round(v.width * f)), height: Math.max(1, Math.round(v.height * f)), source: captureSource(tool) }
}
/** The only call with a path (a new file of ours: ./unityCheck.ts unityPicture): a tiny picture, whose answer tells the size of
 *  the Game view. Nothing else tells it (seen on 1.2.0). */
export const sizeArgs = (tool: string, path: string): ExtArgs => ({ width: 16, height: 9, source: captureSource(tool), 'output-path': path })
export function parseSize(text: string): Size | null {
  const j = json(text)
  if (!isObj(j)) return null
  const ok = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 32_768
  return ok(j.gameViewWidth) && ok(j.gameViewHeight) ? { width: j.gameViewWidth, height: j.gameViewHeight } : null
}

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Reads a PNG to its last byte: every part with its checksum, the pixels in one row of IDAT parts and unpacked to exactly as
 *  many bytes as its size asks for (never more). Extra parts that a reader may skip are fine. Only the
 *  kind every capture of Unity is (com.unity.pipeline 1.2.0: EncodeToPNG of RGB24): 8 bits, RGB, not interlaced.
 *  About 15 ms for 1024x1024. most = no bigger than this. */
function pngSize(png: Buffer, most: Size): Size | null {
  if (!png.subarray(0, 8).equals(PNG_START)) return null
  const pixels: Buffer[] = []
  let size: Size | null = null
  let row = 0
  let before = ''
  for (let at = 8; ; ) {
    if (at + 12 > png.length) return null
    const length = png.readUInt32BE(at)
    const end = at + 12 + length
    if (end > png.length || crc32(png.subarray(at + 4, end - 4)) !== png.readUInt32BE(end - 4)) return null
    const type = png.toString('latin1', at + 4, at + 8)
    const data = png.subarray(at + 8, end - 4)
    if (!/^[A-Za-z]{4}$/.test(type) || (type === 'IHDR') !== (at === 8)) return null
    if (type === 'IHDR') {
      if (length !== 13) return null
      size = { width: data.readUInt32BE(0), height: data.readUInt32BE(4) }
      if (!size.width || !size.height || size.width > most.width || size.height > most.height) return null
      if (data[8] !== 8 || data[9] !== 2 || data[10] || data[11] || data[12]) return null
      row = 1 + size.width * 3
    } else if (type === 'IDAT') {
      if (pixels.length && before !== 'IDAT') return null
      pixels.push(data)
    } else if (type === 'IEND') {
      if (length || end !== png.length || !size) return null
      const all = row * size.height
      try {
        const raw = inflateSync(Buffer.concat(pixels), { maxOutputLength: all })
        if (raw.length !== all) return null
        for (let i = 0; i < all; i += row) if (raw[i] > 4) return null
      } catch {
        return null
      }
      return size
    } else if (/^[A-Z]/.test(type)) return null // needed for reading it, and not known
    before = type
    at = end
  }
}
export interface Picture extends Size {
  /** base64 of a PNG */
  data: string
}
/** The one PNG of an answer, no bigger than asked for. 'big' = too many bytes, null = not such a picture. */
export function parsePicture(pictures: readonly { data: string; mimeType: string }[] | undefined, args: ExtArgs, maxBytes: number): Picture | 'big' | null {
  const p = pictures?.length === 1 ? pictures[0] : undefined
  if (p?.mimeType !== 'image/png' || !p.data || p.data.length % 4) return null
  // its size is looked at before anything is read of it
  if ((p.data.length / 4) * 3 - (p.data.endsWith('==') ? 2 : p.data.endsWith('=') ? 1 : 0) > maxBytes) return 'big'
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(p.data)) return null
  const size = pngSize(Buffer.from(p.data, 'base64'), { width: args.width as number, height: args.height as number })
  return size && { data: p.data, ...size }
}

// ---------- what an error means ----------

/** How the server names what it refuses before anything is done. "Not Found" = no such object or name, found while it reads the
 *  values (package 1.2.0 BasePipelineServer.cs, seen on 6000.3) */
const BEFORE = new Set(['Parameter Validation Failed', 'Not Found', 'Command Not Found', 'Invalid Request', 'Invalid JSON', 'Bad Request'])
/** … and what ended while it was at work: some of it may be done (tried: a component was gone after such an error) */
const DURING = new Set(['Command Execution Failed', 'Command Cancelled', 'Request Timed Out'])
/** an error of a change: refused = nothing was done; during = it was at work; lost = no answer came (in time), it may be done;
 *  unknown = the answer does not say */
export type Failure = 'refused' | 'during' | 'lost' | 'unknown'
export function failureOf(a: { text: string; isError: boolean }): Failure | null {
  if (!a.isError) return null
  const m = /^Error: Pipeline server returned (\d{3})\b[ \w]*(?:: ([A-Za-z ]+)\.)?/.exec(a.text)
  if (!m) return isOutage(a) || /^Error: fetch failed\b/.test(a.text) ? 'lost' : 'unknown'
  if (m[1] === '408' || m[1] === '504') return 'lost'
  // too big, or too many are waiting already: not even begun
  if (m[1] === '413' || m[1] === '429') return 'refused'
  if (m[1] !== '400') return 'unknown'
  return BEFORE.has(m[2]) ? 'refused' : DURING.has(m[2]) ? 'during' : 'unknown'
}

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
  /** frames of the game that plays, from 0 at its start. -1 = not told, or nothing plays */
  frame: number
}
/** the game plays, also when it is paused */
export const isPlaying = (s: UnityState): boolean => s.playMode !== 'stopped'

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
    dirty: typeof j.sceneDirty === 'boolean' ? j.sceneDirty : null,
    frame: Number.isInteger(j.frameCount) && (j.frameCount as number) >= 0 ? (j.frameCount as number) : -1
  }
}

export const TEST_UNSAVED = '저장하지 않은 장면이 있어 테스트를 돌리지 않았어요. 그대로 돌리면 Unity 에 저장 창이 떠서 멈춰요. 사용자에게 Unity 에서 장면을 저장한 뒤 다시 말해 달라고 하세요.'
/** Not told whether something is unsaved: only running tests may go on then, because every open scene is looked at on its own there
 *  (./unityTests.ts). Unsaved for certain: no tests (Unity would ask in a window of its own) */
const dirtyKnown = (s: UnityState, def?: ExtToolDef): boolean => (def?.tests ? s.dirty !== true : s.dirty !== null)

/** why the editor cannot be changed now ('' = it can) */
export function busyText(s: UnityState, def?: ExtToolDef): string {
  if (s.playMode !== 'stopped') return 'Unity 가 재생(플레이) 중이라 바꾸지 않았어요. 재생을 멈춘 뒤 다시 해 주세요.'
  if (def?.tests && s.dirty) return TEST_UNSAVED
  if (s.loads < 0 || !dirtyKnown(s, def)) return 'Unity 에디터의 상태를 다 확인하지 못해 바꾸지 않았어요. Unity CLI 와 연결 패키지를 새 버전으로 맞춰 주세요.'
  if (s.compiling || s.reloading) return 'Unity 가 스크립트를 컴파일하는 중이라 바꾸지 않았어요. 끝난 뒤 다시 해 주세요.'
  return s.ready ? '' : 'Unity 에디터가 아직 준비되지 않아 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.'
}

// ---------- why there is no connection ----------

/** What stands in the way. The words (cause + what to do, for the AI and the screen alike): config/external-tools.default.json */
export const TROUBLES = ['closed', 'noPackage', 'safeMode', 'dialog', 'busy', 'pending', 'wrongProject', 'noCli', 'cannotRun', 'toolMismatch', 'slow', 'menu', 'twin', 'updating', 'lost', 'unknown'] as const
export type UnityTrouble = (typeof TROUBLES)[number]

/** `unity status` (../../claudeCode/unity.ts editorStatus) -> the trouble. ready = it answers again by now */
export const troubleOf = (state: CcUnityEditorState): UnityTrouble =>
  state === 'ready' ? 'lost' : state === 'pipelinePending' ? 'pending' : state === 'error' || state === 'unknown' ? 'unknown' : state

const WHY: Partial<Record<UnityTrouble, ExtRefuse>> = { wrongProject: 'wrong-project', twin: 'wrong-project', toolMismatch: 'tool-changed', safeMode: 'editor-busy', dialog: 'editor-busy', busy: 'editor-busy', pending: 'editor-busy', slow: 'editor-busy', menu: 'editor-busy' }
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
export const statePasses = (s: UnityState, def?: ExtToolDef): boolean => s.playMode === 'stopped' && s.loads >= 0 && dirtyKnown(s, def) && (s.compiling || s.reloading || !s.ready)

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
  /** every open one; dirty = has unsaved changes, null = not told */
  open: { path: string; dirty: boolean | null }[]
  /** the paths of the other loaded ones ('' = never saved) */
  others: string[]
}

const dirtyOf = (s: Record<string, unknown>): boolean | null => (typeof s.isDirty === 'boolean' ? s.isDirty : null)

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
    key: JSON.stringify(list.map((s) => [s.name, s.path, s.isActive === true, dirtyOf(s)])),
    name,
    path,
    count: list.length,
    open: list.map((s) => ({ path: s.path as string, dirty: dirtyOf(s) })),
    others: list.filter((s) => s !== active[0] && s.isLoaded !== false).map((s) => s.path as string)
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
  /** only when a closer look was asked for (ExtToolDef.closer), for the first object */
  inside?: Inside
}
export interface Inside {
  /** GameObjects in it, without itself */
  count: number
  /** the names of the first INSIDE_NAMES of them, as the hierarchy lists them */
  names: string[]
  /** component type names in it and on it */
  components: string[]
  /** linkOf() of itself and of the object above it (null = it is at the top) */
  link: string
  above: string | null
}

/** Which placed prefab / model an object belongs to: '0' = none, the same number = the same one, '' = not known (a scene
 *  that was never saved) */
export const linkOf = (global: string): string => (SCENE_ID_RE.test(global) ? (global.split('-').pop() as string) : '')
export const parentPath = (path: string): string => path.slice(0, path.lastIndexOf('/'))

export const INSIDE_NAMES = 20
/** scene_get_hierarchy of one object with everything in it. text = the same as long as nothing in it is another one,
 *  moved, renamed, switched or got other components */
export function parseInside(answer: string): { count: number; names: string[]; components: string[]; text: string } | null {
  const j = json(answer)
  if (!isObj(j) || !Array.isArray(j.roots) || j.roots.length !== 1) return null
  const parts = new Set<string>()
  const names: string[] = []
  let count = -1
  const open: unknown[] = [j.roots[0]]
  while (open.length) {
    const o = open.pop()
    if (!isObj(o) || !Array.isArray(o.children) || !Array.isArray(o.components) || o.childCount) return null
    for (const c of o.components) {
      if (typeof c !== 'string') return null
      parts.add(c)
    }
    if (typeof o.name !== 'string') return null
    if (++count > 0 && names.length < INSIDE_NAMES) names.push(o.name)
    for (let i = o.children.length - 1; i >= 0; i--) open.push(o.children[i])
  }
  return { count, names, components: [...parts].sort(), text: JSON.stringify(j.roots) }
}

/** Unity's own components that run no project code. Everything else may be a script. */
const PLAIN = new Set(
  'Transform RectTransform MeshFilter MeshRenderer SkinnedMeshRenderer SpriteRenderer LineRenderer TrailRenderer ParticleSystem ParticleSystemRenderer LODGroup Light Camera AudioSource AudioListener ReflectionProbe Animator Animation Rigidbody Rigidbody2D BoxCollider SphereCollider CapsuleCollider MeshCollider TerrainCollider BoxCollider2D CircleCollider2D PolygonCollider2D Terrain Canvas CanvasGroup CanvasRenderer'.split(' ')
)
export const mayRunCode = (components: readonly string[]): boolean => components.some((c) => !PLAIN.has(c))

/** Is a handle a globalId (else: a hierarchy path)? */
export const isGlobalId = (handle: string): boolean => SCENE_ID_RE.test(handle)

/** "❤️", "1️⃣": here the unseen character belongs to the picture and changes it. Only in the exact spelling Unicode lists; behind
 *  any other character it is one nobody sees. (Emoji joined with U+200D stay refused, as in every value: HIDDEN_RE.) */
const EMOJI_RE = new RegExp('\\p{RGI_Emoji}', 'gv')
const unseenIn = (path: string): boolean => HIDDEN_RE.test(path) || hasUnseen(path.replace(EMOJI_RE, (e) => e.replace(/\ufe0f/g, '')))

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
  if (unseenIn(f[0].path) || f[0].path.length > 500) return { problem: '물체 이름에 보이지 않는 글자가 있거나 너무 길어 카드에 정확히 보여 줄 수 없어요.' }
  return { id, path: f[0].path, key: JSON.stringify([id, f[0].global, f[0].path, tree.name, tree.path]) }
}
/** the two reasons Unity gives for not starting the game, both before it does anything (package 1.2.0 PlayModeCommands.cs) */
const NO_START_RE = /^Error: Pipeline server returned 400 [\w ]+: Command Execution Failed\. (?:System\.InvalidOperationException: )?Cannot enter play mode(?: while scripts have compile errors\b|: the Play Mode Scenario )/
/**
 * The answer of a change. Only the shapes Unity really gives count (seen on 6000.3): done = the object it changed, as JSON;
 * not done = an error that says the editor refused the request. sent = the tool and the values as sent: some answers must
 * name this very object or file. Everything else = null: what happened is not known.
 * Which errors are refusals: failureOf.
 * guid = what Unity says it gave the file. odd = a file was brought in, but Unity does not read it as what its ending says,
 * or a material did not take every value.
 */
export function parseChange(a: { text: string; isError: boolean }, sent?: { def: ExtToolDef; args: ExtArgs }): { done: true; id: string; guid?: string; odd?: true } | { done: false } | null {
  if (a.isError) {
    // any other error while the game is started: the editor's state tells whether it plays (../hub.ts startPlay)
    return failureOf(a) === 'refused' || (sent?.def.play && NO_START_RE.test(a.text)) ? { done: false } : null
  }
  const j = json(a.text)
  // it was called; code that failed in it answers the same (tried)
  if (sent?.def.calls) return isObj(j) && j.path === sent.args.path ? { done: true, id: '' } : null
  // no object to name: the state of the editor tells whether it did it (../hub.ts)
  if (sent?.def.play) return a.text.trim() === 'null' ? { done: true, id: '' } : null
  if (sent?.def.makes) {
    // the answer names the file; the object it was made of (when there is one) stands for the scene
    const file = sent.args[sent.def.makes]
    const from = sent.def.refs ? sent.args[sent.def.refs[0]] : ''
    const ext = sent.def.name === 'asset_import' ? importType(String(file)) : ''
    const odd = !!ext && isObj(j) && j.type !== IMPORTS[ext]
    if (!isObj(j) || (!ext && j.type !== (sent.def.gives ?? 'GameObject')) || typeof j.assetPath !== 'string' || typeof j.guid !== 'string' || !/^[0-9a-f]{32}$/i.test(j.guid)) return null
    return typeof file === 'string' && typeof from === 'string' && j.assetPath.toLowerCase() === file.toLowerCase() ? { done: true, id: from, ...(sent.def.refs ? {} : { guid: j.guid.toLowerCase() }), ...(odd ? { odd } : {}) } : null
  }
  if (sent?.def.answer === 'material') {
    const file = sent.args.material
    if (!isObj(j) || j.type !== 'Material' || typeof j.assetPath !== 'string' || j.assetPath.toLowerCase() !== String(file).toLowerCase() || !Array.isArray(j.unknown) || typeof j.guid !== 'string') return null
    return { done: true, id: '', guid: j.guid.toLowerCase(), ...(j.unknown.length ? { odd: true } : {}) }
  }
  if (sent?.def.answer === 'component') {
    const c = isObj(j) && isObj(j.component) ? j.component : j
    const want = typeof sent.args.type === 'string' ? sent.args.type.split('.').pop() : null
    if (!isObj(c) || typeof c.instanceId !== 'string' || !ID_RE.test(c.instanceId) || c.assetPath || typeof c.type !== 'string' || (want && c.type !== want)) return null
    // values are set on a component named by its own number
    return sent.args.properties !== undefined && c.instanceId !== sent.args.target ? null : { done: true, id: c.instanceId }
  }
  if (!isObj(j) || typeof j.instanceId !== 'string' || !ID_RE.test(j.instanceId) || typeof j.globalId !== 'string' || typeof j.hierarchyPath !== 'string') return null
  if (sent?.def.about && j.instanceId !== sent.args[sent.def.about]) return null
  return j.type === 'GameObject' && !j.assetPath ? { done: true, id: j.instanceId } : null
}

// ---------- the console ----------

/** One entry is some 1500 characters in Unity's own form, nearly all of it stack trace: 100 of them are far more than an AI
 *  needs, and what it looks for is at the end. This many hold about 40 shortened entries */
export const CONSOLE_MAX = 12_000
const MESSAGE_MAX = 2000
/** `at`, or a little before it: never between the parts of one letter or emoji */
function edge(s: string, at: number): number {
  let i = at
  for (let n = 0; n < 20 && i > 0 && i < s.length && (/[\udc00-\udfff\u0300-\u036f\u1160-\u11ff\u200d\ufe0f]/.test(s[i]) || s[i - 1] === '\u200d'); n++) i--
  return i
}
export const headOf = (s: string, max: number): string => (s.length > max ? `${s.slice(0, edge(s, max))}… (${s.length - max}자 더)` : s)
/** a line of the project's own code, not of Unity or a downloaded package */
const isOwnLine = (l: string): boolean => /(?:^|[\s\\/])(?:Assets|Packages)[\\/]/.test(l) && !/PackageCache/.test(l)
/** a longer stack is not counted to its end */
const STACK_LINES_MAX = 2000
/** Its first lines, those of the project's own code before any other. Goes through it once and keeps no more than it shows */
export function shortStack(stack: string, keep: number, max: number): string {
  const own: [number, string][] = []
  const any: [number, string][] = []
  let n = 0
  let at = 0
  for (; at < stack.length && n < STACK_LINES_MAX; ) {
    const nl = stack.indexOf('\n', at)
    const end = nl < 0 ? stack.length : nl
    const line = stack.slice(at, Math.min(end, at + 2000))
    at = end + 1
    if (!line.trim()) continue
    const to = isOwnLine(line) ? own : any
    if (to.length < keep) to.push([n, headOf(line, max)])
    n++
  }
  const show = [...own, ...any].slice(0, keep).sort((x, y) => x[0] - y[0])
  const more = n - show.length
  return [...show.map((l) => l[1]), ...(at < stack.length ? [`(+${more}줄 넘게)`] : more ? [`(+${more}줄)`] : [])].join('\n')
}
const isEntry = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
/** one entry as JSON, no text in it longer than max */
const entryOf = (e: Record<string, unknown>, max: number): string => {
  const short: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(e)) {
    if (typeof v === 'string') short[k] = k === 'message' ? headOf(v, max) : k === 'stackTrace' ? shortStack(v, e.level === 'log' ? 1 : 3, Math.min(max, 300)) : headOf(v, Math.min(max, 200))
    else if (!v || typeof v !== 'object') short[k] = v
  }
  return JSON.stringify(short)
}
/** The answer of console_get, never longer than CONSOLE_MAX, with the newest entries for certain. What cannot be read keeps its end. */
export function shortConsole(text: string): string {
  const tail = (): string => {
    if (text.length <= CONSOLE_MAX) return text
    const from = edge(text, text.length - CONSOLE_MAX + 100)
    return `[앞의 ${from}자를 뺐어요. 아래는 가장 최근 쪽이에요]\n${text.slice(from)}`
  }
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    return tail()
  }
  if (!isEntry(j) || !Array.isArray(j.entries) || !j.entries.every(isEntry)) return tail()
  const { entries, ...rest } = j as { entries: Record<string, unknown>[] }
  // cursor, session, counts …: always whole
  const end = JSON.stringify(rest)
  const room = CONSOLE_MAX - end.length - 200
  if (room < CONSOLE_MAX / 2) return tail()
  const shown: string[] = []
  let used = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    let one = entryOf(entries[i], MESSAGE_MAX)
    // the newest one is always there: shorter, when what it holds grows a lot as JSON
    for (const max of shown.length ? [] : [800, 200, 50]) if (one.length > room) one = entryOf(entries[i], max)
    if (used + one.length > room) break
    shown.push(one)
    used += one.length + 2
  }
  if (entries.length && !shown.length) return tail()
  const out = { all: entries.length - shown.length, error: 0, warn: 0 }
  for (let i = 0; i < out.all; i++) if (entries[i].level === 'error' || entries[i].level === 'warn') out[entries[i].level as 'error' | 'warn']++
  const note = out.all ? `"omitted":${JSON.stringify(`오래된 기록 ${out.all}개를 뺐어요 (error ${out.error}, warn ${out.warn}). 오류만 보려면 level 을 error 로 하세요.`)},` : ''
  return `{${note}"entries":[${shown.reverse().join(',\n')}]${end === '{}' ? '}' : `,${end.slice(1)}`}`
}

/** Unity has about 700 menus of its own */
const MENUS_MAX = 5000
const ANSWER_MAX = 4 * 1024 * 1024
/** MENU_TOOL without a path -> every menu of the editor, null = not readable */
export function parseMenus(text: string): string[] | null {
  const j = text.length <= ANSWER_MAX ? json(text) : null
  return Array.isArray(j) && j.length > 0 && j.length <= MENUS_MAX && j.every((x) => isObj(x) && typeof x.path === 'string') ? j.map((x) => x.path as string) : null
}
/** gameobject_get_selection (objects of the scene and files alike; "null" = nothing, tried). names = the first ones, the active
 *  one first; key = another one when anything else is selected. null = not readable */
export function parseSelection(text: string): { count: number; names: string[]; key: string } | null {
  if (text.trim() === 'null') return { count: 0, names: [], key: '[]' }
  const j = text.length <= ANSWER_MAX ? json(text) : null
  if (!Array.isArray(j) || !j.length) return null
  const list: { name: string; active: boolean; is: unknown }[] = []
  for (const o of j) {
    if (!isObj(o) || typeof o.globalId !== 'string' || typeof o.type !== 'string' || typeof o.active !== 'boolean') return null
    const name = o.assetPath ?? o.hierarchyPath
    if (typeof name !== 'string' || !name) return null
    list.push({ name, active: o.active, is: [o.globalId, o.instanceId ?? null, name, o.type, o.active] })
  }
  return { count: list.length, names: [...list].sort((a, b) => +b.active - +a.active).slice(0, INSIDE_NAMES).map((o) => o.name), key: JSON.stringify(list.map((o) => o.is)) }
}

/** scene_get_hierarchy of a whole scene -> everything the editor lists of it, as one text ('' = not readable). Not in it: the
 *  values of the components (positions, colours …) */
export function parseWhole(answer: string, scene: { name: string; path: string }): string {
  const j = json(answer)
  return isObj(j) && j.sceneName === scene.name && j.scenePath === scene.path && j.isActive === true && !j.assetPath && Array.isArray(j.roots) ? JSON.stringify(j.roots) : ''
}

/** asked for one object by its number: the editor says there is none */
export const isNotThere = (a: { text: string; isError: boolean }): boolean => a.isError && /^Error: Pipeline server returned 400\b[^\n]*\bNot Found\. Could not resolve 'root'/.test(a.text)

export const PREFAB_MODE = 'Unity 에 프리팹 편집 화면이 열려 있어 바꾸지 않았어요. 사용자에게 그 화면을 닫고(장면으로 돌아가기) 다시 말해 달라고 하세요.'
export const NO_OBJECT = '그 물체를 장면에서 찾지 못했어요. 먼저 조회해서 지금 있는 물체인지 확인하세요.'

// ---------- calls around the gate ----------

/** `unity` subcommands that drive the open editor (or start something that does). `status`, `--version`, `open` … stay. */
const DRIVES = new Set(['command', 'cmd', 'mcp', 'shell', 'job'])

/** Splits a command line into words the way a shell does (quotes keep spaces together); ';' = the end of one command, ',' = between the values of a list. */
export function shellWords(command: string): string[] {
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
      out.push(c === ',' ? c : ';')
    } else word += c
  }
  push()
  return out
}

export const RUNS_TEXT = /^(?:-[a-z]*c|\/[ck]|-command|iex|invoke-expression|eval|(?:.*[\\/])?(?:cmd|powershell|pwsh|bash|sh)(?:\.exe)?)$/i

/** starts what is named after it, with options of its own in between */
const PASS_ON = /^(?:.*[\\/])?(?:start-process|saps|start|start-job|sajb|invoke-item|ii|invoke-command|icm|call|wmic|runas|psexec(?:64)?|powershell|pwsh|exec|env|sudo|doas|time|timeout|nice|nohup|setsid|stdbuf|winpty|xvfb-run|xargs|uvx?|pipx)(?:\.exe)?$/i
const SHELL = /^(?:.*[\\/])?(?:cmd|bash|sh|zsh)(?:\.exe)?$/i
/** … and with a whole command line as one of its values */
const TAKES_TEXT = /^(?:.*[\\/])?(?:start-process|saps|wmic|powershell|pwsh|cmd)(?:\.exe)?$/i
/** what follows is a command of its own: anywhere · only at the start of a command */
const NEW_COMMAND = /^(?:\/[ck]|-c|-command|iex|invoke-expression|eval)$/i
const KEYWORD = /^(?:do|then|else|elif|if|while|until|!|\.)$/i
const SETS = /^(?:|[A-Za-z_]\w*=.*)$/
const OPTION = /^(?:[-/].*|\d+\w?)$/

export interface CommandWord {
  /** as shellWords gives it; ';' and ',' are kept */
  word: string
  /** is it started as a program? yes · maybe = something started may be this word, or one before it · null = it is only a word
   *  (`cd unity`, `ls ./unity`) */
  start: 'yes' | 'maybe' | null
  /** the command line this word itself is (cmd /c "unity mcp", bash -c '…', Start-Process cmd '/c …'), '' = it is none (a commit
   *  message, an echo) */
  inside: string
}
/** The words of a command line, looked at once from left to right: however long or deep it is, each word is looked at once. */
export function commandWords(command: string): CommandWord[] {
  /** what stands before this word, but for values that are set: the start of a command, ',', '=', a launcher, or something else */
  let before: 'start' | ',' | '=' | 'launcher' | '' = 'start'
  /** a launcher of this command: only its options since then, or other words as well */
  let pass: 'plain' | 'others' | null = null
  /** … that launcher is PowerShell, which may be given a command of its own */
  let passShell = false
  let shell = false
  let text = false
  let last = ''
  return shellWords(command).map((word): CommandWord => {
    if (word === ';') {
      before = 'start'
      pass = null
      shell = text = false
      last = word
      return { word, start: null, inside: '' }
    }
    if (word === ',') {
      before = ','
      if (pass) pass = 'others'
      shell = false
      last = word
      return { word, start: null, inside: '' }
    }
    const start = before === '=' ? 'maybe' : before || pass === 'plain' || shell ? 'yes' : pass ? 'maybe' : null
    const inside = /^\/[ck]\S/i.test(word) ? word.slice(2) : /[\s(]/.test(word) && (text || RUNS_TEXT.test(last)) ? word : ''
    last = word
    if (TAKES_TEXT.test(word)) text = true
    if (NEW_COMMAND.test(word)) {
      before = 'start'
      shell = false
      if (passShell) pass = null
    } else if (before === 'start' && KEYWORD.test(word)) {
      // still at the start
    } else if (PASS_ON.test(word)) {
      before = 'launcher'
      if (start) {
        pass = 'plain'
        passShell = /(?:powershell|pwsh)(?:\.exe)?$/i.test(word)
      } else if (pass) pass = 'others'
    } else if (SHELL.test(word)) {
      before = ''
      shell = true
      if (pass) pass = 'others'
    } else if (word === '=') before = '='
    else if (!SETS.test(word)) {
      before = ''
      if (!OPTION.test(word)) {
        shell = false
        if (pass) pass = 'others'
      }
    }
    return { word, start, inside }
  })
}
export type CommandUse = 'drives' | 'unsure' | 'safe' | null
const USES: CommandUse[] = [null, 'safe', 'unsure', 'drives']
export const stricter = (a: CommandUse, b: CommandUse): CommandUse => (USES.indexOf(a) >= USES.indexOf(b) ? a : b)
/** a command in a command in a command …: deeper than this it is not looked into */
const DEPTH_MAX = 3
/** a longer command is not taken apart: a program's name in it is enough */
const COMMAND_MAX = 100_000

/** Is the program (or an MCP server of it) named as a word anywhere in this text, before any reading of it: comments, quotes and
 *  all? Not: a folder on the way (Unity/Assets), a part of another name (robot.blend, AIHub-UnityTest, Main.unity, unity를). */
export function names(text: string, name: string): boolean {
  const word = new RegExp(`(?:(?<![\\p{L}\\p{N}_.-])|(?<=/[ck]|(?:^|\\s)-[a-z]))${name}(?:-launcher)?(?:\\.(?:exe|cmd|bat))?(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_]|/|\\\\[^\\s"'\\\\])|${name}[\\w-]{0,30}mcp|mcp[\\w-]{0,30}${name}`, 'iu')
  // something is put in, unfolded or handed on to another program here ("${BIN:-unity}", $'unity\t…', "\$(unity)", … | bash): what
  // looks like a folder or a part of a name may be the program
  if (/[$`%|<]/.test(text) && new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, 'iu').test(text)) return true
  // … also when it was cut up: 'bl'+'ender', un''ity, un`ity, un^ity, un\ity
  const joined = text.replace(/["']\s{0,9}\+\s{0,9}["']/g, '').replace(/["'`^]/g, '')
  return [text, joined, joined.replace(/\\/g, '')].some((t) => word.test(t))
}
/** One command and nothing else, whichever shell reads it: no line end, chain, pipe, redirect, comment, substitution or block, and
 *  every quote closed by itself. A $ only between '…' */
const SINGLE = /^(?:[^\r\n\v\f\u0085\u2028\u2029\u2018-\u201f;&|`<>(){}#"'\\$]|\\(?!["'\r\n]|$)|'[^'\r\n\u2018-\u201f]*'|"(?:[^"\\$`\r\n\u2018-\u201f]|\\[^"$`\r\n])*")*$/
/** commands that only read, or only write their own text (git: no other subcommand) … */
const READS = /^(?:git(?:\.exe)? (?:status|log|diff|show|blame|ls-files|grep|branch|add|commit|checkout|switch|restore)|command -v|(?:rg|grep|egrep|fgrep|ls|dir|cat|type|head|tail|wc|echo|pwd|stat|file|du|tree|which|where|findstr)(?:\.exe)?|cd|pushd|get-content|gc|get-childitem|gci|select-string|sls|test-path|set-location|get-command|gcm|get-item|gi|write-output|write-host)(?= |$)/i
/** … but for the options with which they start a program */
const READS_NOT = /(?:^|\s)(?:-O|--op|--pre(?:[\s=]|$)|--ext|--hostname-bin|--exec)/
const onlyReads = (line: string): boolean => SINGLE.test(line) && READS.test(line) && !READS_NOT.test(line.replace(/["'\\^`]/g, ''))

/**
 * The strictest of what every part of a command line does with a program (name = as it is called, in small letters).
 * one = what the words of one line say; a word that is a command line itself is looked into here.
 * Whatever shape it has: where the program is named at all, it is 'unsure' at least. Only what is proven is less: the whole line is
 * one harmless call of it ('safe'), or one command that only reads (null).
 */
export function useOf(command: string, name: string, one: (words: readonly CommandWord[]) => CommandUse): CommandUse {
  // (`unity status 2>&1` and `& "…/unity.exe" status` are still one command)
  const line = command.trim().replace(/ 2>&1$/, '').replace(/^& /, '')
  const named = names(line, name)
  if (line.length > COMMAND_MAX) return named ? 'unsure' : null
  if (onlyReads(line)) return null
  const look = (text: string, depth: number): CommandUse => {
    const words = commandWords(text)
    let use = one(words)
    for (const { inside } of words) if (inside && depth < DEPTH_MAX) use = stricter(use, look(inside, depth + 1))
    return use
  }
  let use = look(line, 0)
  // `C:/Program\ Files/x`: a space that belongs to the word in bash, and a folder's last \ elsewhere. Both ways are looked at
  if (/\\ /.test(line)) use = stricter(use, look(line.replace(/\\ /g, '_'), 0))
  // run in the middle of a text: "$(…)"
  for (const m of line.matchAll(/\$\(([^)\r\n]*)/g)) use = stricter(use, look(m[1], 1))
  const first = commandWords(line)[0]?.word.toLowerCase() ?? ''
  if (use === 'safe' && !(SINGLE.test(line) && new RegExp(`${name}(?:-launcher)?(?:\\.(?:exe|cmd|bat))?$`).test(first))) use = 'unsure'
  return named ? stricter(use, use === 'safe' ? 'safe' : 'unsure') : use
}

const PROGRAM_RE = /(?:^|[\\/=:])unity(?:\.exe|\.cmd|\.bat)?$/i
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
export const unityUse = (command: string): CommandUse => useOf(command, 'unity', unityWords)
function unityWords(words: readonly CommandWord[]): CommandUse {
  let use: CommandUse = null
  /** a subcommand that drives the editor stands somewhere after this word, in the same command */
  let drives = false
  for (let i = words.length - 1; i >= 0; i--) {
    const { word, start } = words[i]
    // `cd unity`, `ls ./unity`: a word that is not started and has nothing of the CLI after it
    if (word === ';') drives = false
    else if (PROGRAM_RE.test(word)) {
      // an option's value may stand before the subcommand, and which options take one is not known: every word counts
      if (drives) return 'drives'
      if (start) use = stricter(use, start === 'yes' && HARMLESS.has((/^\S*/.exec(words[i + 1]?.word ?? '')?.[0] ?? '').toLowerCase()) ? 'safe' : 'unsure')
    }
    drives ||= word.toLowerCase().split(/\s+/).some((w) => DRIVES.has(w))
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

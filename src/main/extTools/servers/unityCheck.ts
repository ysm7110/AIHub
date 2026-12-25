// [cc/ext] What a Unity change must meet besides its objects: files of the project (looked at on the disk, links resolved)
// and what an object belongs to. Asked before the card and again right before the change is sent (../hub.ts base): what it
// gives as `key` must be the same both times. No electron here. The card's lines: config/external-tools.default.json "cards".
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, statSync, type BigIntStats } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtCardInfo } from '../../../shared/ipc'
import { projectKey } from '../gateCore'
import type { Checked, ExtProgram } from '../hub'
import type { ExtArgs, ExtToolDef } from './toolCore'
import { mayRunCode, modelPrefab, type PinnedObject } from './unityCore'

export type CardWords = Record<
  'undo' | 'undoYes' | 'undoUnpack' | 'undoCreate' | 'code' | 'codeScript' | 'codeUnsure' | 'parent' | 'parentTop' | 'inside' | 'insideCount' | 'file' | 'fileKept' | 'fileNew' | 'fileNewFolder' | 'modelFile' | 'modelNew' | 'modelAgain' | 'undoModel',
  string
>

const OUTSIDE = '프로젝트의 Assets 폴더 밖을 가리키는 경로라 쓰지 않았어요. 폴더 링크(바로 가기)로 밖에 이어진 폴더일 수 있어요.'
const UNREADABLE = '그 파일을 확인하지 못해 실행하지 않았어요. asset_find 로 있는 파일인지 먼저 확인하세요.'
const MOVING = '그 파일이 방금 바뀌었거나 아직 다 확인하지 못해 실행하지 않았어요. 잠시 뒤 다시 해 주세요.'

const within = (real: string, folder: string): boolean => projectKey(real).startsWith(`${projectKey(folder)}/`)
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? ''
const sha = (x: Buffer | string): string => createHash('sha256').update(x).digest('hex')
/** also a link that leads nowhere counts as being there; throws when the disk does not tell */
function there(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return false
    throw e
  }
}

class Outside extends Error {}
/** The real Assets folder. The project's own real path is the base: a project reached through a link is fine, an Assets
 *  folder that leads out of the project is not. */
function assetsOf(project: string): string {
  const root = realpathSync.native(join(realpathSync.native(project), 'Assets'))
  if (!within(root, realpathSync.native(project))) throw new Outside()
  return root
}
function realAsset(project: string, asset: string, root = assetsOf(project)): string {
  const file = realpathSync.native(join(root, ...asset.split('/').slice(1)))
  if (!within(file, root)) throw new Outside()
  return file
}

// ---------- the content of a file, whole, without holding up the app ----------

type Scripts = 'none' | 'some' | 'unsure'
interface Print {
  /** this very state of this very file */
  id: string
  hash: string
  scripts: Scripts
}
/** real path -> what was read last */
const prints = new Map<string, Print>()
const PRINTS_MAX = 40
const CHUNK = 4 * 1024 * 1024
/** Another content always has another id: besides number, size and time of writing it holds the time of the last change of
 *  any kind (NTFS), which stays new when a program puts the time of writing back. */
const idOf = (s: BigIntStats): string => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')

/** Reads the file in pieces, unless this state of it was read before. Throws when it changes meanwhile. */
async function readPrint(file: string, signal: AbortSignal): Promise<void> {
  const h = await open(file, 'r')
  try {
    const id = idOf(await h.stat({ bigint: true }))
    if (prints.get(file)?.id === id) return
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(CHUNK)
    let yaml: boolean | null = null
    let some = false
    let nested = false
    let tail = ''
    for (;;) {
      if (signal.aborted) return
      const { bytesRead } = await h.read(buf, 0, CHUNK, null)
      if (!bytesRead) break
      const piece = buf.subarray(0, bytesRead)
      hash.update(piece)
      yaml ??= piece.subarray(0, 5).toString('latin1') === '%YAML'
      if (!yaml) continue
      // 114 = a script; 1001 = another prefab or model inside, whose own content is not here
      const text = tail + piece.toString('latin1')
      some ||= /^--- !u!114 /m.test(text)
      nested ||= /^--- !u!1001 /m.test(text)
      tail = text.slice(-32)
    }
    if (idOf(await h.stat({ bigint: true })) !== id) throw new Error('changed while it was read')
    prints.delete(file)
    prints.set(file, { id, hash: hash.digest('hex'), scripts: some ? 'some' : nested || !yaml ? 'unsure' : 'none' })
    for (const k of prints.keys()) if (prints.size > PRINTS_MAX) prints.delete(k)
  } finally {
    await h.close()
  }
}

/** Before every check of a change (and outside its time limit: a big model takes a moment). What goes wrong here is told by
 *  the check, which finds nothing read. */
export async function unityPrepare(def: ExtToolDef, args: ExtArgs, project: string, signal: AbortSignal): Promise<void> {
  const asset = def.name === 'prefab_instantiate' ? args.prefab : def.name === 'model_place' ? args.model : undefined
  if (typeof asset !== 'string') return
  try {
    await readPrint(realAsset(project, asset), signal)
  } catch {
    /* told by the check */
  }
}

interface AssetFile {
  /** another one with another file, content, guid or import settings */
  key: string
  guid: string
  meta: string
}
const problemOf = (e: unknown, other: string): { problem: string } => ({ problem: e instanceof Outside ? OUTSIDE : other })

/** An asset file that is there and that Unity knows: hash = of its content. */
function known(root: string, file: string, hash: string): AssetFile | { problem: string } {
  // the .meta may not lead out of the project either: Unity would read and write it there
  const at = realpathSync.native(`${file}.meta`)
  if (!within(at, root)) throw new Outside()
  const meta = readFileSync(at, 'utf8')
  const guid = /^guid: ([0-9a-f]{32})\s*$/m.exec(meta)?.[1]
  if (!guid) return { problem: 'Unity 가 아직 가져오지 않은 파일이라 놓지 않았어요. 잠시 뒤 다시 해 주세요.' }
  return { key: JSON.stringify([file, guid, hash, sha(meta)]), guid, meta }
}

/** The asset a change names. Only stats it: the content was read by unityPrepare, and must still be in that state. */
export function assetFile(project: string, asset: string): (AssetFile & { scripts: Scripts }) | { problem: string } {
  try {
    const root = assetsOf(project)
    const file = realAsset(project, asset, root)
    const s = statSync(file, { bigint: true })
    if (!s.isFile()) return { problem: UNREADABLE }
    const p = prints.get(file)
    if (p?.id !== idOf(s)) return { problem: MOVING }
    const f = known(root, file, p.hash)
    return 'problem' in f ? f : { ...f, scripts: p.scripts }
  } catch (e) {
    return problemOf(e, UNREADABLE)
  }
}

/**
 * A place for a new file: nothing is there yet (Unity's tool would replace it without a word), and every folder on the way
 * is really inside Assets. folder = the first folder that will be made ('' = all are there).
 * Accepted limit: prefab_create itself has no "only when new" option, so a file that appears after the last check, while
 * Unity works on the request, is replaced. That check is the last thing before the request is sent (../hub.ts send).
 */
export function newFile(project: string, asset: string): { key: string; folder: string } | { problem: string; taken?: boolean } {
  try {
    const root = assetsOf(project)
    const parts = asset.split('/').slice(1)
    let at = root
    for (let i = 0; i < parts.length - 1; i++) {
      const next = join(at, parts[i])
      if (!there(next)) {
        // of the folders that will be made only this one can have a .meta already: the others would lie inside it
        if (there(`${next}.meta`)) return { problem: '새로 만들 폴더의 .meta 파일이 이미 있어 만들지 않았어요. 이미 있는 폴더 안의 경로로 하세요.' }
        return { key: JSON.stringify([asset, at, i]), folder: ['Assets', ...parts.slice(0, i + 1)].join('/') }
      }
      at = realpathSync.native(next)
      if (projectKey(at) !== projectKey(root) && !within(at, root)) return { problem: OUTSIDE }
      if (!statSync(at).isDirectory()) return { problem: '경로의 폴더 자리에 파일이 있어 만들 수 없어요. 다른 경로로 하세요.' }
    }
    const file = join(at, parts[parts.length - 1])
    if (there(file) || there(`${file}.meta`)) return { problem: '그 경로에 이미 파일(또는 .meta)이 있어요. 덮어쓰지 않으니 다른 이름으로 하세요.', taken: true }
    return { key: JSON.stringify([asset, at]), folder: '' }
  } catch (e) {
    return problemOf(e, '그 경로를 확인하지 못해 만들지 않았어요. 다른 경로로 하세요.')
  }
}

/** ours is a few hundred bytes: a bigger file is somebody else's and is not read */
const OURS_MAX = 4096
/** the file of ours with exactly this text that is there already (its key), or null */
function ours(project: string, asset: string, text: string): string | null {
  try {
    const root = assetsOf(project)
    const file = realAsset(project, asset, root)
    const s = statSync(file)
    if (!s.isFile() || s.size > OURS_MAX) return null
    const now = readFileSync(file, 'latin1')
    const f = now.replace(/\r\n/g, '\n') === text ? known(root, file, sha(now)) : null
    return f && !('problem' in f) ? f.key : null
  } catch {
    return null
  }
}

/** how many names are tried for the file next to a model */
const NAMES = 20
/** The prefab that only points to a model: next to it, under a name one can tell. Ours with the same content is used again,
 *  any other file is left alone (the next name). key = '' while it is not there. */
function modelSpot(project: string, model: string, text: string): { path: string; key: string } | { problem: string } {
  const stem = model.replace(/\.[^./]+$/, '')
  for (let i = 1; i <= NAMES; i++) {
    const path = `${stem}_배치${i > 1 ? ` ${i}` : ''}.prefab`
    const free = newFile(project, path)
    if (!('problem' in free)) return free.folder ? { problem: UNREADABLE } : { path, key: '' }
    if (!free.taken) return free
    const key = ours(project, path, text)
    if (key) return { path, key }
  }
  return { problem: '모델 옆에 만들 파일 이름이 모두 쓰이고 있어요. 사용자에게 "_배치" 로 끝나는 프리팹을 정리해 달라고 하세요.' }
}

/** Is it the top of a placed prefab / no part of one ('free'), a part of one, or is that not known (a scene never saved)? */
function belongs(o: PinnedObject | undefined): 'free' | 'part' | 'unknown' {
  const i = o?.inside
  if (!i) return 'unknown'
  if (i.above === null) return 'free' // nothing is above it
  if (!i.link || !i.above) return 'unknown'
  return i.link !== '0' && i.link === i.above ? 'part' : 'free'
}
const UNKNOWN = '어느 프리팹에 속한 물체인지 확인하지 못해 실행하지 않았어요. 장면을 저장한 뒤 다시 해 달라고 사용자에게 알려 주세요.'
const PART = '프리팹이나 모델에 연결된 부품이라 따로 떼거나 저장할 수 없어요. 먼저 맨 위 물체를 prefab_unpack 하세요. 모델의 부품이면 completely 를 true 로 하세요.'

export function unityCheck(w: CardWords): ExtProgram['check'] {
  return (def, args, targets, project): Checked => {
    const notes: ExtCardInfo['values'] = []
    const note = (label: string, value: string): unknown => notes.push({ label, value })
    const first = targets[def.refs?.[0] ?? '']
    const inside = (): unknown => first?.inside?.count && note(w.inside, w.insideCount.replace('{n}', String(first.inside.count)))
    if (def.name === 'prefab_instantiate') {
      const f = assetFile(project, String(args.prefab))
      if ('problem' in f) return f
      if (f.scripts !== 'none') note(w.code, f.scripts === 'some' ? w.codeScript : w.codeUnsure)
      note(w.file, w.fileKept)
      note(w.undo, w.undoYes)
      return { key: [f.key], notes }
    }
    if (def.name === 'model_place') {
      const model = String(args.model)
      const f = assetFile(project, model)
      if ('problem' in f) return f
      // other importers (glTF packages …) name the object inside differently: the pointer would lead nowhere
      if (!/^ModelImporter:/m.test(f.meta)) return { problem: 'Unity 가 모델로 가져온 파일이 아니라 놓을 수 없어요.' }
      const contents = modelPrefab(f.guid)
      const spot = modelSpot(project, model, contents)
      if ('problem' in spot) return spot
      note(w.modelFile, spot.path)
      note(w.file, spot.key ? w.modelAgain : w.modelNew)
      note(w.undo, w.undoModel)
      const name = args.name ?? model.slice(model.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
      return { key: [f.key, spot.path], notes, file: { ...spot, write: { tool: 'asset_write_text', args: { path: spot.path, contents } }, then: { tool: 'prefab_instantiate', args: { prefab: spot.path, name } } } }
    }
    if (def.name === 'prefab_unpack') {
      // Unity unpacks the whole placed prefab a part belongs to: the card must name that one
      if (belongs(first) === 'unknown') return { problem: UNKNOWN }
      if (first?.inside?.link === '0') return { problem: '프리팹이나 모델에 연결된 물체가 아니라 풀 것이 없어요.' }
      if (belongs(first) === 'part') return { problem: '프리팹이나 모델의 부품이에요. 그 맨 위 물체를 instance 로 다시 요청하세요.' }
      inside()
      note(w.file, w.fileKept)
      note(w.undo, w.undoUnpack)
    }
    if (def.name === 'gameobject_set_parent') {
      const mine = belongs(first)
      if (mine !== 'free') return { problem: mine === 'part' ? PART : UNKNOWN }
      const to = targets.parent
      if (first && to && (to.id === first.id || to.path.startsWith(`${first.path}/`))) return { problem: '자기 자신이나 자기 안의 물체 아래로는 넣을 수 없어요.' }
      if (!to) note(w.parent, w.parentTop)
      inside()
      note(w.undo, w.undoYes)
    }
    if (def.name === 'gameobject_set_active') {
      inside()
      if (args.active === true && (!first?.inside || mayRunCode(first.inside.components))) note(w.code, w.codeUnsure)
      note(w.undo, w.undoYes)
    }
    if (def.name === 'prefab_create') {
      const mine = belongs(first)
      if (mine !== 'free') return { problem: mine === 'part' ? PART : UNKNOWN }
      const f = newFile(project, String(args.path))
      if ('problem' in f) return f
      inside()
      note(w.file, f.folder ? w.fileNewFolder.replace('{folder}', () => f.folder) : w.fileNew)
      note(w.undo, w.undoCreate)
      return { key: [f.key], notes }
    }
    return { key: [], notes }
  }
}

// [cc/ext] What a Unity change must meet besides its objects: files of the project (looked at on the disk, links resolved)
// and what an object belongs to. Asked before the card and again right before the change is sent (../hub.ts base): what it
// gives as `key` must be the same both times. No electron here. The card's lines: config/external-tools.default.json "cards".
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, statSync, type BigIntStats } from 'node:fs'
import { lstat, mkdtemp, open, readFile, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { ExtCardInfo } from '../../../shared/ipc'
import { firstLine, projectKey } from '../gateCore'
import type { Checked, ExtPlace, ExtProgram, FileProof, SourceFile, Staged } from '../hub'
import { hasUnseen, quoted, type ExtArgs } from './toolCore'
import { addition, changeNotes, componentAfter, componentChanges, materialAfter, materialChanges, materialMade, noScripts, savedValues, slotChange, type Change } from './unityValues'
import { assetPathProblem, captureArgs, importType, mayRunCode, modelPrefab, parsePicture, parseSize, sizeArgs, type PinnedObject, type Size } from './unityCore'

export type CardWords = Record<
  'undo' | 'undoYes' | 'undoUnpack' | 'undoCreate' | 'code' | 'codeScript' | 'codeUnsure' | 'parent' | 'parentTop' | 'inside' | 'insideCount' | 'file' | 'fileKept' | 'fileNew' | 'fileNewFolder' | 'modelFile' | 'modelNew' | 'modelAgain' | 'undoModel' | 'deleteInside' | 'deleteMore' | 'size' | 'sourceReal' | 'importNew' | 'importNewFolder' | 'copyNew' | 'copyNewFolder' | 'copyUnsaved' | 'copyUnsure' | 'saveFile' | 'saveAll' | 'saveOne' | 'undoSave' | 'playCode' | 'playRefresh' | 'playUnsavedLabel' | 'playUnsaved' | 'playUnsure' | 'playNoName' | 'undoPlay' | 'value' | 'materialNew' | 'materialNewFolder' | 'materialSaved' | 'materialShared' | 'materialSlot' | 'materialOld' | 'attachCode' | 'valueCode' | 'undoScene' | 'stopNow' | 'stopLost',
  string
>

const OUTSIDE = '프로젝트의 Assets 폴더 밖을 가리키는 경로라 쓰지 않았어요. 폴더 링크(바로 가기)로 밖에 이어진 폴더일 수 있어요.'
const OUT_OF_ROOM = '이 방의 폴더 안에 있는 파일이 아니라 가져오지 않았어요. (폴더 링크로 밖에 이어진 파일도 안 돼요) 사용자에게 이렇게 부탁하세요: Unity 에 직접 끌어다 넣은 뒤 다시 말해 주세요.'
const NO_SOURCE = '이 방의 폴더에서 그 파일을 찾거나 읽지 못해 가져오지 않았어요. 파일 이름과 경로를 다시 확인하세요.'
const UNREADABLE = '그 파일을 확인하지 못해 실행하지 않았어요. asset_find 로 있는 파일인지 먼저 확인하세요.'
const NOT_IMPORTED = '파일은 있지만 Unity 가 아직 읽어 들이지 않아 실행하지 않았어요. 사용자에게 이렇게 부탁하세요: Unity 창을 한 번 눌러 앞으로 가져오고, 아래쪽 진행 표시가 끝나면 다시 말해 주세요.'
const LINKED = '그 파일은 다른 파일을 가리키는 링크라 쓰지 않아요. 가리키는 원래 파일의 경로로 하세요.'
const MOVING = '그 파일이 방금 바뀌었거나 아직 다 확인하지 못해 실행하지 않았어요. 잠시 뒤 다시 해 주세요.'

/** Both as the disk itself spells them (realpathSync.native): letter by letter, because in some folders "Room" and "room" are
 *  two folders. */
export const within = (real: string, folder: string): boolean => real.startsWith(folder.endsWith(sep) ? folder : folder + sep)
/** which file or folder it is, whatever its name and content (with when it was made: some disks give the number of a removed
 *  file to the next one) */
const nodeOf = (s: BigIntStats): string => `${s.dev}:${s.ino}:${s.birthtimeNs}`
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
/** a material or script file that is itself a link: the .meta beside it is not the one of the file it leads to */
class Linked extends Error {}
/** The real Assets folder. The project's own real path is the base: a project reached through a link is fine, an Assets
 *  folder that leads out of the project is not. */
function assetsOf(project: string): string {
  const root = realpathSync.native(join(realpathSync.native(project), 'Assets'))
  if (!within(root, realpathSync.native(project))) throw new Outside()
  return root
}
export function realAsset(project: string, asset: string, root = assetsOf(project)): string {
  const at = join(root, ...asset.split('/').slice(1))
  const file = realpathSync.native(at)
  if (!within(file, root)) throw new Outside()
  if (/\.(?:mat|cs)$/i.test(asset) && lstatSync(at).isSymbolicLink()) throw new Linked()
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
export const idOf = (s: BigIntStats): string => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')

/** Reads the file in pieces, unless this state of it was read before. Throws when it changes meanwhile or is too big. */
async function readPrint(file: string, signal?: AbortSignal, max = Infinity): Promise<void> {
  const h = await open(file, 'r')
  try {
    const s = await h.stat({ bigint: true })
    const id = idOf(s)
    if (prints.get(file)?.id === id) return
    if (!s.isFile() || s.size > max) throw new Error('not read')
    let left = Number(s.size)
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(CHUNK)
    let yaml: boolean | null = null
    let some = false
    let nested = false
    let tail = ''
    for (;;) {
      if (signal?.aborted) return
      const { bytesRead } = await h.read(buf, 0, CHUNK, null)
      if (!bytesRead) break
      if ((left -= bytesRead) < 0) throw new Error('grows while it is read')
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
export const unityPrepare =
  (importMax: number): ExtProgram['prepare'] =>
  async (def, args, place, signal) => {
    const asset = def.name === 'prefab_instantiate' ? args.prefab : def.name === 'model_place' ? args.model : def.name === 'asset_copy' ? args.asset : def.name === 'material_set_properties' || def.name === 'material_apply' ? args.material : def.name === 'script_attach' ? args.script : undefined
    try {
      if (typeof asset === 'string') await readPrint(realAsset(place.project, asset), signal)
      if (def.name === 'asset_import') await readPrint(realSource(place, String(args.source)), signal, importMax)
    } catch {
      /* told by the check */
    }
  }

// ---------- a file of the room's folder that goes into the project ----------

/** The real file behind what the AI wrote. Outside by its spelling = the disk (or a network address) is not even asked. */
function realSource(place: ExtPlace, source: string): string {
  const asked = resolve(place.folder, source)
  // only the spelling, so upper / lower case does not count yet
  if (![place.folder, place.cwd].some((f) => `${projectKey(asked)}/`.startsWith(`${projectKey(f)}/`))) throw new Outside()
  const file = realpathSync.native(asked)
  if (!within(file, place.folder)) throw new Outside()
  return file
}
const sizeText = (n: number): string => (n < 1024 ? `${n}바이트` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`)

/** real = shown when a link leads to a file elsewhere in the room's folder */
function sourceFile(place: ExtPlace, source: string, target: string, max: number): (SourceFile & { real: string }) | { problem: string } {
  try {
    const file = realSource(place, source)
    const ext = importType(target)
    if (!ext || importType(source) !== ext || importType(file) !== ext) return { problem: '원본과 넣을 곳의 확장자가 같아야 해요. 확장자를 바꿔 넣지 않아요.' }
    const s = statSync(file, { bigint: true })
    if (!s.isFile()) return { problem: NO_SOURCE }
    if (!s.size) return { problem: '빈 파일이라 가져오지 않았어요.' }
    if (s.size > max) return { problem: `파일이 너무 커요(${sizeText(Number(s.size))}). ${sizeText(max)}까지만 가져올 수 있어요. 사용자에게 Unity 에 직접 끌어다 넣어 달라고 하세요.` }
    const p = prints.get(file)
    if (p?.id !== idOf(s)) return { problem: MOVING }
    if (hasUnseen(file)) return { problem: '파일이나 폴더 이름에 보이지 않는 글자가 있어 카드에 정확히 보여 줄 수 없어요.' }
    const plain = [place.folder, place.cwd].some((f) => resolve(f, source) === file)
    return { file, hash: p.hash, size: Number(s.size), real: plain ? '' : file }
  } catch (e) {
    return { problem: e instanceof Outside ? OUT_OF_ROOM : NO_SOURCE }
  }
}

/** a copy of ours on the disk: which folder and which file it was when it was made */
interface Left {
  dir: string
  dirNode: string
  path: string
  /** '' = not made yet */
  node: string
}
/** copies that could not be removed yet (still open in Unity): tried again later */
const left = new Set<Left>()
const AGAIN_MS = 60_000

/** Removes exactly our file, and the folder only when it is empty then. A folder or a file that is another one by now is left
 *  alone. true = nothing more to do. */
async function clear(l: Left): Promise<boolean> {
  try {
    const d = await lstat(l.dir, { bigint: true })
    if (!d.isDirectory() || nodeOf(d) !== l.dirNode) return true
    if (l.node) {
      const f = await lstat(l.path, { bigint: true }).catch((e: unknown) => {
        if (codeOf(e) === 'ENOENT') return null
        throw e
      })
      if (f && (!f.isFile() || nodeOf(f) !== l.node)) return true
      if (f) await unlink(l.path)
    }
    await rmdir(l.dir)
    return true
  } catch (e) {
    return ['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(codeOf(e))
  }
}
async function sweep(): Promise<void> {
  for (const l of [...left]) if (await clear(l)) left.delete(l)
  if (left.size) setTimeout(() => void sweep(), AGAIN_MS).unref()
}
async function remove(l: Left): Promise<void> {
  for (let i = 0; i < 5; i++) {
    if (await clear(l)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  left.add(l)
  if (left.size === 1) setTimeout(() => void sweep(), AGAIN_MS).unref()
}

/** The app's own copy in a new folder, both with names nobody can know before; it has exactly the content of the card, or
 *  there is none. */
export async function unityStage(f: SourceFile, signal: AbortSignal): Promise<Staged | null> {
  let l: Left | null = null
  try {
    const dir = await mkdtemp(join(realpathSync.native(tmpdir()), 'aihub-import-'))
    const d = lstatSync(dir, { bigint: true })
    if (!d.isDirectory()) return null // already another thing
    const mine: Left = (l = { dir, dirNode: nodeOf(d), path: join(dir, `${randomBytes(12).toString('hex')}.${importType(f.file)}`), node: '' })
    const from = await open(f.file, 'r')
    try {
      const to = await open(mine.path, 'wx', 0o600)
      try {
        mine.node = nodeOf(await to.stat({ bigint: true }))
        const buf = Buffer.allocUnsafe(CHUNK)
        for (let rest = f.size; ; ) {
          if (signal.aborted) throw new Error('withdrawn')
          const { bytesRead } = await from.read(buf, 0, CHUNK, null)
          if (!bytesRead) break
          if ((rest -= bytesRead) < 0) throw new Error('another file')
          await to.appendFile(buf.subarray(0, bytesRead))
        }
      } finally {
        await to.close()
      }
    } finally {
      await from.close()
    }
    // the finished copy itself is read once more: what counts is what is in it, not what was meant to be written
    await readPrint(mine.path, signal, f.size)
    const p = prints.get(mine.path)
    prints.delete(mine.path)
    if (signal.aborted || p?.hash !== f.hash) throw new Error('another content')
    const same = (): boolean => {
      try {
        const s = lstatSync(mine.path, { bigint: true })
        return s.isFile() && nodeOf(s) === mine.node && idOf(s) === p.id && nodeOf(lstatSync(mine.dir, { bigint: true })) === mine.dirNode
      } catch {
        return false
      }
    }
    if (!same()) throw new Error('another file')
    return { path: mine.path, same, drop: () => remove(mine) }
  } catch {
    if (l) await remove(l)
    return null
  }
}

// ---------- pictures ----------

/** a picture with too many bytes is asked for again this much smaller, this many times in all */
const SMALLER = 0.7
const PICTURE_TRIES = 4
const NO_PICTURE = 'Unity 가 준 그림을 읽을 수 없어 넘기지 않았어요. 잠시 뒤 다시 해 보세요.'
const BIG_PICTURE = '그림이 줄여도 너무 커서 넘기지 않았어요.'

/** An empty file of ours in a new folder, both with names nobody can know before. It is there before the program writes into
 *  it, so exactly this file can be removed again. */
async function pictureFile(): Promise<Left | null> {
  let l: Left | null = null
  try {
    const dir = await mkdtemp(join(realpathSync.native(tmpdir()), 'aihub-shot-'))
    const d = lstatSync(dir, { bigint: true })
    if (!d.isDirectory()) return null
    l = { dir, dirNode: nodeOf(d), path: join(dir, `${randomBytes(12).toString('hex')}.png`), node: '' }
    const h = await open(l.path, 'wx', 0o600)
    try {
      l.node = nodeOf(await h.stat({ bigint: true }))
    } finally {
      await h.close()
    }
    return l
  } catch {
    if (l) await remove(l)
    return null
  }
}

export interface PictureWords {
  game: string
  gameUnsure: string
  scene: string
}
/** One picture for the AI. It goes from the program's answer to the AI's and is kept nowhere. */
export const unityPicture =
  (w: PictureWords, maxEdge: number, maxBytes: number): ExtProgram['picture'] =>
  async (tool, call) => {
    const isGame = tool === 'capture_game_view'
    let view: Size | null = null
    const file = isGame ? await pictureFile() : null
    if (file) {
      try {
        const a = await call(sizeArgs(tool, file.path))
        if (a.isError) return { text: firstLine(a.text), isError: true }
        view = parseSize(a.text)
      } finally {
        await remove(file)
      }
    }
    for (let i = 0, edge = maxEdge; i < PICTURE_TRIES; i++, edge = Math.round(edge * SMALLER)) {
      const args = captureArgs(tool, edge, view)
      const a = await call(args)
      if (a.isError) return { text: firstLine(a.text), isError: true }
      const got = parsePicture(a.pictures, args, maxBytes)
      if (!got) return { text: NO_PICTURE, isError: true }
      if (got !== 'big') return { text: (!isGame ? w.scene : view ? w.game : w.gameUnsure).replace('{size}', `${got.width}×${got.height}`), isError: false, image: got.data }
    }
    return { text: BIG_PICTURE, isError: true }
  }

/** a model with very many animations has a .meta of some MB */
const META_MAX = 16 * 1024 * 1024
const guidIn = (meta: string): string => /^guid: ([0-9a-f]{32})\s*$/m.exec(meta)?.[1] ?? ''

/** Where an asset really lies now, which state of which file it is, and the guid in the .meta right beside it ('' = none, or
 *  it is somewhere else). Waits for the disk without holding up the app, so a time limit works. */
async function placed(project: string, asset: string): Promise<{ file: string; id: string; size: bigint; guid: string }> {
  const base = await realpath(project)
  const root = await realpath(join(base, 'Assets'))
  const file = await realpath(join(root, ...asset.split('/').slice(1)))
  if (!within(root, base) || !within(file, root)) throw new Outside()
  const meta = `${file}.meta`
  let guid = ''
  if ((await realpath(meta)) === meta) {
    const h = await open(meta, 'r')
    try {
      const m = await h.stat()
      if (m.isFile() && m.size <= META_MAX) guid = guidIn(await h.readFile('utf8'))
    } finally {
      await h.close()
    }
  }
  const s = await stat(file, { bigint: true })
  return { file, id: idOf(s), size: s.size, guid }
}

/** Looked at after the program said it is done (tried again a moment later: it may still be open there). */
export async function unityProved(project: string, p: FileProof, guid: string, signal: AbortSignal): Promise<boolean> {
  for (let i = 0; i < 5 && !signal.aborted; i++) {
    try {
      const now = await placed(project, p.path)
      if (now.file !== p.real || !guid || now.guid !== guid) return false
      let id = now.id
      if ('was' in p) {
        if (guid !== p.guid || id === p.was) return false
      } else {
        if (now.size !== BigInt(p.size)) return false
        await readPrint(now.file, signal, p.size)
        const read = prints.get(now.file)
        if (signal.aborted || read?.hash !== p.hash) return false
        id = read.id
      }
      // while that was looked at, the folder may have been led elsewhere or the file replaced: the path must still end at the
      // very file that was read
      const after = await placed(project, p.path)
      if (after.file !== p.real || after.guid !== guid) return false
      if (after.id === id) return !signal.aborted
    } catch (e) {
      if (e instanceof Outside) return false
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

/** The file of the open scene that is saved in place. */
function sceneInPlace(project: string, path: string): { id: string; real: string; guid: string; key: string } | { problem: string } {
  if (!path) return { problem: '한 번도 저장하지 않은 새 장면이라 저장할 파일이 없어요. 사용자에게 Unity 에서 Ctrl+S 로 이름과 위치를 정해 먼저 저장해 달라고 하세요.' }
  if (assetPathProblem(path) || !/\.unity$/i.test(path) || hasUnseen(path)) return { problem: '프로젝트의 Assets 폴더 안에 있는 장면만 저장할 수 있어요.' }
  try {
    const root = assetsOf(project)
    const real = realAsset(project, path, root)
    const s = statSync(real, { bigint: true })
    if (!s.isFile()) return { problem: UNREADABLE }
    const f = known(root, real, '')
    if ('problem' in f) return { problem: '장면 파일의 .meta 를 확인하지 못해 저장하지 않았어요. 잠시 뒤 다시 해 주세요.' }
    // Unity would ask in a window of its own and answer nobody
    if (!(s.mode & 0o222n)) return { problem: '장면 파일이 읽기 전용으로 잠겨 있어 저장하지 않았어요. 사용자에게 파일의 읽기 전용을 풀어 달라고 하세요.' }
    return { id: idOf(s), real, guid: f.guid, key: f.key }
  } catch (e) {
    return problemOf(e, '장면 파일을 확인하지 못해 저장하지 않았어요. 사용자에게 Unity 에서 직접 저장해 달라고 하세요.')
  }
}

/** Who started the game is not known for certain, so the card does not say it. */
export const stopNotes = (w: CardWords): ExtCardInfo['values'] => [
  { label: w.code, value: w.stopNow },
  { label: w.code, value: w.stopLost }
]

interface AssetFile {
  /** where it really lies */
  file: string
  /** another one with another file, content, guid or import settings */
  key: string
  hash: string
  /** bytes */
  size: number
  guid: string
  meta: string
}
const problemOf = (e: unknown, other: string): { problem: string } => ({ problem: e instanceof Outside ? OUTSIDE : e instanceof Linked ? LINKED : other })

/** An asset file that is there and that Unity knows: hash = of its content. */
function known(root: string, file: string, hash: string): AssetFile | { problem: string } {
  // the .meta may not lead out of the project either: Unity would read and write it there
  if (!there(`${file}.meta`)) return { problem: NOT_IMPORTED }
  const at = realpathSync.native(`${file}.meta`)
  if (!within(at, root)) throw new Outside()
  const s = statSync(at)
  if (!s.isFile() || s.size > META_MAX) return { problem: `그 파일의 설정 파일(.meta)을 읽을 수 없거나 너무 커서(${sizeText(META_MAX)} 초과) 실행하지 않았어요.` }
  const meta = readFileSync(at, 'utf8')
  const guid = guidIn(meta)
  if (!guid) return { problem: NOT_IMPORTED }
  return { file, key: JSON.stringify([file, guid, hash, sha(meta)]), hash, size: 0, guid, meta }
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
    return 'problem' in f ? f : { ...f, size: Number(s.size), scripts: p.scripts }
  } catch (e) {
    return problemOf(e, UNREADABLE)
  }
}

/** Asked right before Unity is made to read a material: Unity itself follows links that lead out of the project. '' = fine */
export const unityRefuse: ExtProgram['refuse'] = (def, args, place) => {
  if (!def.fields.material || typeof args.material !== 'string') return ''
  try {
    return statSync(realAsset(place.project, args.material)).isFile() ? '' : UNREADABLE
  } catch (e) {
    return problemOf(e, UNREADABLE).problem
  }
}

/** Is it in the file by now? Unity writes it before it answers (6000.3); looked at again for a moment all the same (a virus
 *  scanner or a sync program may hold the file). */
export const unitySaved: ExtProgram['saved'] = async (project, p, guid, signal) => {
  for (let i = 0; i < 10 && !signal.aborted; i++) {
    if (i) await new Promise((r) => setTimeout(r, 200))
    try {
      const now = await placed(project, p.path)
      if (now.file !== p.real || !guid || now.guid !== guid || (p.guid && guid !== p.guid) || !now.size) continue
      if (!p.values) return 'yes'
      if (now.size > BigInt(META_MAX)) return 'no'
      const content = await readFile(now.file)
      const says = savedValues(content.toString('utf8'), p.values)
      if (signal.aborted) return 'no'
      if (says) return 'yes'
      if (says === null && sha(content) !== p.was) return 'changed'
    } catch (e) {
      if (e instanceof Outside) return 'no'
    }
  }
  return 'no'
}

/**
 * A place for a new file: nothing is there yet (Unity's tool would replace it without a word), and every folder on the way
 * is really inside Assets. folder = the first folder that will be made ('' = all are there); real = where the file will lie.
 * Accepted limit: prefab_create itself has no "only when new" option, so a file that appears after the last check, while
 * Unity works on the request, is replaced. That check is the last thing before the request is sent (../hub.ts send).
 * asset_import and asset_copy refuse an existing file themselves, but not a lone .meta that appears in that moment: importing
 * uses it, copying replaces it (both tried, 6000.3). A file the app puts there itself (only when new) is no way out: only
 * asset_refresh makes Unity see it, and that reads the whole project again and may start a compile.
 */
export function newFile(project: string, asset: string): { key: string; folder: string; real: string } | { problem: string; taken?: boolean } {
  try {
    const root = assetsOf(project)
    const parts = asset.split('/').slice(1)
    let at = root
    for (let i = 0; i < parts.length - 1; i++) {
      const next = join(at, parts[i])
      if (!there(next)) {
        // of the folders that will be made only this one can have a .meta already: the others would lie inside it
        if (there(`${next}.meta`)) return { problem: '새로 만들 폴더의 .meta 파일이 이미 있어 만들지 않았어요. 이미 있는 폴더 안의 경로로 하세요.' }
        return { key: JSON.stringify([asset, at, i]), folder: ['Assets', ...parts.slice(0, i + 1)].join('/'), real: join(at, ...parts.slice(i)) }
      }
      at = realpathSync.native(next)
      if (at !== root && !within(at, root)) return { problem: OUTSIDE }
      if (!statSync(at).isDirectory()) return { problem: '경로의 폴더 자리에 파일이 있어 만들 수 없어요. 다른 경로로 하세요.' }
    }
    const file = join(at, parts[parts.length - 1])
    if (there(file) || there(`${file}.meta`)) return { problem: '그 경로에 이미 파일(또는 .meta)이 있어요. 덮어쓰지 않으니 다른 이름으로 하세요.', taken: true }
    return { key: JSON.stringify([asset, at]), folder: '', real: file }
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

/** Does the editor hold unsaved changes of this scene file, whatever path it was opened by? null = not certain */
function unsavedOf(project: string, file: string, open: readonly { path: string; dirty: boolean | null }[]): boolean | null {
  let sure = true
  for (const o of open) {
    if (!o.path || o.dirty === false) continue // never saved: no file yet
    try {
      const other = realpathSync.native(join(project, o.path))
      if (other !== file && nodeOf(statSync(other, { bigint: true })) !== nodeOf(statSync(file, { bigint: true }))) continue
      if (o.dirty) return true
      sure = false
    } catch {
      sure = false
    }
  }
  return sure ? false : null
}

/** the values of the card, as Unity wants them */
const sent = (list: readonly Change[]): string => JSON.stringify(Object.fromEntries(list.map((c) => [c.name, c.to])))

export function unityCheck(w: CardWords, importMax: number): ExtProgram['check'] {
  return (def, args, targets, place, scene, got): Checked => {
    const { project } = place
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
      if (args.active === true && (!first?.inside || mayRunCode(first.inside.components) || !noScripts(got[0], first.path))) note(w.code, w.codeUnsure)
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
    if (def.name === 'gameobject_delete') {
      const i = first?.inside
      if (!i) return { problem: '안에 무엇이 있는지 확인하지 못해 지우지 않았어요.' }
      if (i.count) {
        const more = i.count - i.names.length
        note(w.inside, w.deleteInside.replace('{n}', String(i.count)).replace('{names}', () => `${i.names.map((n) => quoted(n)).join(', ')}${more > 0 ? w.deleteMore.replace('{n}', String(more)) : ''}`))
      }
      if (i.link && i.link !== '0') note(w.file, w.fileKept)
      note(w.undo, w.undoYes)
    }
    if (def.name === 'asset_import') {
      const s = sourceFile(place, String(args.source), String(args.path), importMax)
      if ('problem' in s) return s
      const f = newFile(project, String(args.path))
      if ('problem' in f) return f
      if (s.real) note(w.sourceReal, s.real)
      note(w.size, sizeText(s.size))
      note(w.file, f.folder ? w.importNewFolder.replace('{folder}', () => f.folder) : w.importNew)
      note(w.undo, w.undoCreate)
      return { key: [JSON.stringify([s.file, s.hash]), f.key], notes, source: { file: s.file, hash: s.hash, size: s.size }, proof: { path: String(args.path), real: f.real, hash: s.hash, size: s.size } }
    }
    if (def.name === 'asset_copy') {
      const from = String(args.asset)
      const s = assetFile(project, from)
      if ('problem' in s) return s
      const f = newFile(project, String(args.destination))
      if ('problem' in f) return f
      const unsaved = unsavedOf(project, s.file, scene.open)
      if (unsaved !== false) note(w.code, unsaved ? w.copyUnsaved : w.copyUnsure)
      note(w.file, f.folder ? w.copyNewFolder.replace('{folder}', () => f.folder) : w.copyNew)
      note(w.undo, w.undoCreate)
      return { key: [s.key, f.key], notes, proof: { path: String(args.destination), real: f.real, hash: s.hash, size: s.size } }
    }
    if (def.name === 'scene_save') {
      const f = sceneInPlace(project, scene.path)
      if ('problem' in f) return f
      // Unity would write the file again all the same, maybe in a newer form
      const dirty = scene.open.find((o) => o.path === scene.path)?.dirty
      if (dirty === false) return { problem: '활성 장면에 저장할 변경이 없어요. 이미 저장돼 있어요.' }
      if (dirty !== true || !scene.whole) return { problem: '장면에 저장하지 않은 변경이 있는지 확인하지 못해 저장하지 않았어요. 사용자에게 Unity 에서 직접 저장해 달라고 하세요.' }
      note(w.saveFile, scene.path)
      note(w.code, scene.count > 1 ? `${w.saveAll} ${w.saveOne}` : w.saveAll)
      note(w.undo, w.undoSave)
      return { key: [JSON.stringify([scene.path, f.id]), f.key, scene.whole], notes, send: { path: scene.path }, proof: { path: scene.path, real: f.real, was: f.id, guid: f.guid } }
    }
    if (def.name === 'material_create') {
      const path = String(args.path)
      const f = newFile(project, path)
      if ('problem' in f) return f
      note(w.file, f.folder ? w.materialNewFolder.replace('{folder}', () => f.folder) : w.materialNew)
      note(w.undo, w.undoCreate)
      return { key: [f.key], notes, send: { path, type: 'UnityEngine.Material' }, after: materialMade(path), saved: { path, real: f.real } }
    }
    if (def.name === 'material_set_properties') {
      const path = String(args.material)
      const f = assetFile(project, path)
      if ('problem' in f) return f
      if (!(statSync(f.file).mode & 0o222)) return { problem: '재질 파일이 읽기 전용으로 잠겨 있어 바꾸지 않았어요. 사용자에게 파일의 읽기 전용을 풀어 달라고 하세요.' }
      const c = materialChanges(got[0], path, args.properties as ExtArgs)
      if ('problem' in c) return c
      notes.push(...changeNotes(c.list, w.value))
      note(w.code, w.materialShared)
      note(w.undo, w.materialSaved)
      return { key: [f.key, sha(got[0].text)], notes, send: { properties: sent(c.list) }, after: materialAfter(path, c.list), saved: { path, real: f.file, guid: f.guid, was: f.hash, values: c.list } }
    }
    if (def.name === 'material_apply') {
      const path = String(args.material)
      const f = assetFile(project, path)
      if ('problem' in f) return f
      const c = slotChange(got, path, f.guid, args.slot as number | undefined)
      if ('problem' in c) return c
      if (args.slot === undefined) note(w.materialSlot, String(c.slot))
      note(w.materialOld, c.from)
      note(w.undo, w.undoYes)
      return { key: [f.key, c.key], notes, send: { target: c.id, type: c.type, properties: JSON.stringify({ [`m_Materials.Array.data[${c.slot}]`]: path }) }, after: c.after }
    }
    if (def.name === 'component_add') {
      const c = addition(got, first?.id ?? '', first?.path ?? '', String(args.type))
      if ('problem' in c) return c
      note(w.undo, w.undoYes)
      // the whole name: a class of the project may have the short one too
      return { key: [], notes, send: { type: `UnityEngine.${args.type}` }, after: c.after }
    }
    if (def.name === 'component_set_properties') {
      const c = componentChanges(got, String(args.type), args.properties as ExtArgs)
      if ('problem' in c) return c
      notes.push(...changeNotes(c.list, w.value))
      if (!c.unitys) note(w.code, w.valueCode)
      note(w.undo, c.unitys ? w.undoYes : w.undoScene)
      return { key: [JSON.stringify([c.id, c.type, c.list.map((x) => [x.name, x.from])])], notes, send: { target: c.id, properties: sent(c.list) }, after: componentAfter(c.id, c.list) }
    }
    if (def.name === 'script_attach') {
      const f = assetFile(project, String(args.script))
      if ('problem' in f) return f
      const c = addition(got, first?.id ?? '', first?.path ?? '', '')
      if ('problem' in c) return c
      note(w.code, w.attachCode)
      note(w.undo, w.undoScene)
      return { key: [f.key], notes, after: c.after }
    }
    if (def.name === 'editor_playmode_start') {
      note(w.code, w.playCode)
      for (const o of scene.open) if (o.dirty !== false) note(w.playUnsavedLabel, `${o.path ? quoted(o.path, 200) : w.playNoName}: ${o.dirty ? w.playUnsaved : w.playUnsure}`)
      note(w.file, w.playRefresh)
      note(w.undo, w.undoPlay)
    }
    return { key: [], notes }
  }
}

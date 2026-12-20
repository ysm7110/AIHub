// [cc/templates] 방 만들기 템플릿: named sets of new-room settings, kept as JSON the user can edit by hand:
// %APPDATA%\ai-hub\room-templates.json (built-in examples: config/room-templates.default.json, shown until the first
// save). Every read checks each field (missing folder / model not allowed -> dropped with a note). Writes go to a
// temp file first, then replace the file. IPC cc:template*. Pure parts: ./templatesCore.ts
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import examples from '../../../config/room-templates.default.json'
import { CC_TEMPLATES_MAX, type CcRoomTemplate, type CcTemplateList } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import * as rooms from './rooms'
import { cleanName, cleanTemplate, idsOf, listOf, newId, storedForm, withMovedHelpers, type TemplateDeps } from './templatesCore'
import type { CcDelegate, CcHelper, CcPermission } from '../../shared/ipc'

const FILE = 'room-templates.json'
const filePath = (): string => join(app.getPath('userData'), FILE)

const deps: TemplateDeps = {
  isDir: (p) => {
    try {
      return statSync(p).isDirectory()
    } catch {
      return false
    }
  },
  model: (engine, o) => rooms.checkModelEffort(o, engine, rooms.checkModel(o.model, engine))
}

interface Raw {
  /** the whole file object (other keys such as _help are kept on save) */
  base: Record<string, unknown>
  list: unknown[]
  examples: boolean
  /** the user file exists but is not usable JSON: shown as examples, never overwritten */
  broken: boolean
}

function readRaw(): Raw {
  const p = filePath()
  const ex = (): Raw => ({ base: { ...(examples as Record<string, unknown>) }, list: listOf(examples) ?? [], examples: true, broken: false })
  if (!existsSync(p)) return ex()
  try {
    if (statSync(p).size > 2 * 1024 * 1024) return { ...ex(), broken: true }
    const json = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
    const list = listOf(json)
    if (!list) return { ...ex(), broken: true }
    const base = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {}
    return { base, list, examples: false, broken: false }
  } catch {
    return { ...ex(), broken: true }
  }
}

function listTemplates(): CcTemplateList {
  const raw = readRaw()
  const ids = idsOf(raw.list)
  const notes: string[] = []
  if (raw.broken) notes.push(`${filePath()} 파일을 읽지 못해 기본 예시를 보여 줘요. 파일을 고치거나 지우면 돼요. (그동안 저장은 막아 둬요)`)
  const templates: CcRoomTemplate[] = []
  raw.list.slice(0, CC_TEMPLATES_MAX).forEach((r, i) => {
    const { t, notes: n } = cleanTemplate(r, ids[i], deps)
    notes.push(...n)
    if (t) templates.push(t)
  })
  return { templates, notes: notes.slice(0, 20), file: filePath(), examples: raw.examples }
}

/** Change the raw list and write it (examples become the user's file on the first change). */
function writeRaw(change: (list: unknown[], ids: string[]) => unknown[]): CcTemplateList {
  const raw = readRaw()
  if (raw.broken) throw new Error(`${filePath()} 파일 내용이 올바른 JSON 이 아니라 저장하지 않았어요. 파일을 고치거나 지워 주세요.`)
  const ids = idsOf(raw.list)
  // every entry keeps an id in the file, so the same template has the same id after the user edits it by hand
  const withIds = raw.list.map((r, i) => (r && typeof r === 'object' && !Array.isArray(r) ? { ...(r as object), id: ids[i] } : r))
  const list = change(withIds, ids)
  if (list.length > CC_TEMPLATES_MAX) throw new Error(`템플릿은 ${CC_TEMPLATES_MAX}개까지 저장할 수 있어요.`)
  const p = filePath()
  const tmp = `${p}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify({ ...raw.base, version: 1, templates: list }, null, 2)}\n`, 'utf8')
    renameSync(tmp, p)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    throw new Error(`템플릿을 저장하지 못했어요 (기존 파일은 그대로예요): ${String((e as Error).message).slice(0, 150)}`)
  }
  return listTemplates()
}

/** 처음 켤 때 한 번 옮기기 (./roomHelpers.ts): Claude templates of the person's own file get helpers. Only an
 *  existing, readable file is changed (the built-in examples never). Returns how many templates changed. */
export function moveTemplateHelpers(moved: (permission: CcPermission) => { helpers: CcHelper[]; delegate: CcDelegate }): number {
  const raw = readRaw()
  if (raw.examples || raw.broken || !withMovedHelpers(raw.list, moved).n) return 0
  let n = 0
  writeRaw((list) => {
    const r = withMovedHelpers(list, moved)
    n = r.n
    return r.list
  })
  return n
}

const checkTplId = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(v)) throw new Error('잘못된 템플릿')
  return v
}

const nameKey = (o: unknown): string =>
  o && typeof o === 'object' ? cleanName((o as Record<string, unknown>).name).toLowerCase() : ''

export function registerTemplateIpc(): void {
  handle('cc:templates', () => listTemplates())
  handle('cc:templateSave', (req) => {
    // strict: what the screen sends must be fully valid (a missing folder is an error here, not dropped)
    const { t } = cleanTemplate(req?.template, 'new', deps, true)
    if (!t) throw new Error('잘못된 템플릿')
    const { id: _drop, ...input } = t
    void _drop
    const want = req.id === undefined ? undefined : checkTplId(req.id)
    return writeRaw((list, ids) => {
      let at = want ? ids.indexOf(want) : -1
      if (want && at < 0) throw new Error('템플릿을 찾을 수 없어요. (파일에서 지워졌을 수 있어요)')
      if (at < 0) at = list.findIndex((o) => nameKey(o) === t.name.toLowerCase())
      const id = at >= 0 ? ids[at] : newId(ids, () => randomBytes(4).toString('hex'))
      const row = storedForm(id, input)
      return at >= 0 ? list.map((o, i) => (i === at ? row : o)) : [...list, row]
    })
  })
  handle('cc:templateRename', (req) => {
    const id = checkTplId(req?.id)
    const name = cleanName(req?.name)
    if (!name) throw new Error('템플릿 이름을 입력해 주세요.')
    return writeRaw((list, ids) => {
      const at = ids.indexOf(id)
      if (at < 0) throw new Error('템플릿을 찾을 수 없어요.')
      if (list.some((o, i) => i !== at && nameKey(o) === name.toLowerCase())) throw new Error('같은 이름의 템플릿이 이미 있어요.')
      return list.map((o, i) => (i === at && o && typeof o === 'object' ? { ...(o as object), name } : o))
    })
  })
  handle('cc:templateDelete', (req) => {
    const id = checkTplId(req?.id)
    return writeRaw((list, ids) => {
      const at = ids.indexOf(id)
      if (at < 0) throw new Error('템플릿을 찾을 수 없어요.')
      return list.filter((_, i) => i !== at)
    })
  })
}

// [cc] 기능 A: compare send. The same question goes to several engines at once, each in its own room working in the
// same folder. Rooms are linked by cc_rooms.compare_group_id (0011): the origin room + one room per other engine,
// created on first use in that engine's "비교" section. Runs use a per-run permission (default read: several CLIs
// editing one folder at the same time would collide). One engine failing never stops the others.
import { randomUUID } from 'node:crypto'
import {
  AGY_OFF_MSG,
  CC_ENGINES,
  type CcCompareColumn,
  type CcCompareTarget,
  type CcEngine,
  type CcPermission,
  type CcRoom
} from '../../shared/ipc'
import { agyAllowed, getAgyStatus } from '../antigravity/exe'
import { getCodexStatus } from '../codex/exe'
import { getStatus } from './exe'
import * as rooms from './rooms'
import { emitRoom, send } from './runCore'
import { startRun } from './runner'

export const COMPARE_SECTION = '비교'
const MAX_TEXT = 100_000

const ENGINE_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

export function isInstalled(engine: CcEngine): Promise<boolean> {
  const s = engine === 'codex' ? getCodexStatus() : engine === 'antigravity' ? getAgyStatus() : getStatus()
  return s.then((x) => x.found).catch(() => false)
}

interface Checked {
  origin: CcRoom
  text: string
  permission: CcPermission
  targets: CcCompareTarget[]
}

/** IPC input of cc:compareSend -> validated values (throws a Korean message). */
export function checkCompare(req: unknown): Checked {
  const o = (req && typeof req === 'object' ? req : {}) as Record<string, unknown>
  const origin = rooms.getRoom(rooms.checkId(o.roomId))
  if (!origin) throw new Error('방을 찾을 수 없어요.')
  const text = typeof o.text === 'string' ? o.text.trim() : ''
  if (!text) throw new Error('보낼 내용을 입력해 주세요.')
  if (text.length > MAX_TEXT) throw new Error('메시지가 너무 길어요.')
  if (o.permission !== 'read' && o.permission !== 'edit') throw new Error('비교 보내기 권한은 읽기만 / 수정 허용 중에서 골라 주세요.')
  if (!Array.isArray(o.targets) || !o.targets.length || o.targets.length > CC_ENGINES.length)
    throw new Error('비교할 AI를 하나 이상 골라 주세요.')
  const seen = new Set<CcEngine>()
  const targets: CcCompareTarget[] = []
  for (const t of o.targets) {
    const x = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>
    const engine = rooms.checkEngine(x.engine)
    if (seen.has(engine)) throw new Error('같은 AI를 두 번 고를 수 없어요.')
    seen.add(engine)
    const model = rooms.checkModel(x.model ?? 'default', engine)
    const m = rooms.checkModelEffort(x, engine, model)
    targets.push({ engine, model: m.model, modelSlug: m.modelSlug, effort: m.effort })
  }
  return { origin, text, permission: o.permission, targets }
}

/** The room of `engine` in the origin's compare group (created in the engine's "비교" section when missing). */
function roomFor(origin: CcRoom, groupId: string, engine: CcEngine): CcRoom {
  if (origin.engine === engine) return origin
  const linked = rooms.compareRooms(groupId).find((r) => r.engine === engine)
  if (linked && linked.cwd.toLowerCase() === origin.cwd.toLowerCase()) return linked
  if (linked) rooms.setCompareGroup(linked.id, null) // folder changed since: unlink, make a new one
  const section = rooms.sectionByName(engine, COMPARE_SECTION)
  send({ roomId: '', type: 'sections', engine, sections: rooms.listSections(engine) })
  const room = rooms.createRoom({
    name: `비교: ${origin.name}`.slice(0, 60),
    cwd: origin.cwd,
    model: 'default',
    permission: engine === 'claude' ? 'ask' : 'read',
    engine,
    effort: 'default',
    modelSlug: '',
    sectionId: section.id
  })
  rooms.setCompareGroup(room.id, groupId)
  rooms.addMessage(room.id, 'system', `${ENGINE_NAME[origin.engine]} '${origin.name}' 방과 비교하려고 만든 방이에요.`)
  emitRoom(room.id)
  return rooms.getRoom(room.id)!
}

export async function compareSend(c: Checked): Promise<{ groupId: string; columns: CcCompareColumn[] }> {
  let groupId = c.origin.compareGroupId
  if (!groupId) {
    groupId = randomUUID()
    rooms.setCompareGroup(c.origin.id, groupId)
    emitRoom(c.origin.id)
  }
  const gid = groupId
  // every engine is prepared and started independently; errors stay in that column
  const columns = await Promise.all(
    c.targets.map(async (t): Promise<CcCompareColumn> => {
      let roomId = ''
      try {
        // Antigravity off: refused here (no room is created, nothing is looked up)
        if (t.engine === 'antigravity' && !agyAllowed()) return { engine: t.engine, roomId: '', ok: false, error: AGY_OFF_MSG }
        if (!(await isInstalled(t.engine))) {
          return { engine: t.engine, roomId: '', ok: false, error: `${ENGINE_NAME[t.engine]} 가 설치되어 있지 않아요.` }
        }
        const room = roomFor(c.origin, gid, t.engine)
        roomId = room.id
        const r = await startRun(room.id, c.text, null, {
          override: { permission: c.permission, model: t.model, modelSlug: t.modelSlug ?? '', effort: t.effort }
        })
        return { engine: t.engine, roomId, runId: r.runId, ok: r.ok, error: r.error }
      } catch (e) {
        return { engine: t.engine, roomId, ok: false, error: (e as Error).message || String(e) }
      }
    })
  )
  return { groupId: gid, columns }
}

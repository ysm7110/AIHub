// One-off: copy Claude Code/Codex rooms from the Claude desktop app's virtual AppData copy
// (where an AI Hub launched from inside Claude saved them) into the real %APPDATA%\ai-hub\hub.db.
// Rooms already present (same id) are skipped. Run via merge-rooms.bat, with AI Hub closed.
import Database from 'better-sqlite3'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execSync } from 'node:child_process'

let running = ''
try {
  running = execSync('tasklist /fi "imagename eq electron.exe" /fo csv /nh', { encoding: 'utf8' })
} catch {
  /* tasklist unavailable: skip the check */
}
if (running.toLowerCase().includes('electron.exe')) {
  console.log('AI Hub 가 켜져 있습니다. 앱 창과 dev.bat 검은 창을 모두 닫은 뒤 다시 실행하세요.')
  process.exit(1)
}

const real = join(process.env.APPDATA, 'ai-hub', 'hub.db')
const pkgs = join(process.env.LOCALAPPDATA, 'Packages')
const sources = existsSync(pkgs)
  ? readdirSync(pkgs)
      .filter((d) => d.startsWith('Claude_'))
      .map((d) => join(pkgs, d, 'LocalCache', 'Roaming', 'ai-hub', 'hub.db'))
      .filter((p) => existsSync(p))
  : []

if (!existsSync(real)) {
  console.log('AI Hub 데이터가 없습니다. dev.bat 으로 앱을 한 번 켰다 끈 뒤 다시 실행하세요.')
  process.exit(1)
}
if (!sources.length) {
  console.log('옮길 방이 없습니다 (Claude 가상 폴더에 hub.db 없음).')
  process.exit(0)
}

const dst = new Database(real)
const cols = (db) => db.prepare('PRAGMA table_info(cc_rooms)').all().map((c) => c.name)
let rooms = 0
let msgs = 0
for (const path of sources) {
  const src = new Database(path, { readonly: true })
  const shared = cols(src).filter((c) => cols(dst).includes(c))
  const insRoom = dst.prepare(
    `INSERT INTO cc_rooms (${shared.join(',')}) VALUES (${shared.map((c) => '@' + c).join(',')})`
  )
  const insMsg = dst.prepare(
    'INSERT INTO cc_messages (room_id, role, content, created_at) VALUES (@room_id, @role, @content, @created_at)'
  )
  const has = dst.prepare('SELECT 1 FROM cc_rooms WHERE id = ?')
  dst.transaction(() => {
    for (const r of src.prepare('SELECT * FROM cc_rooms').all()) {
      if (has.get(r.id)) continue
      const row = Object.fromEntries(shared.map((c) => [c, r[c]]))
      insRoom.run(row)
      rooms++
      console.log(`  + ${r.name}  (${r.cwd})`)
      for (const m of src.prepare('SELECT * FROM cc_messages WHERE room_id = ? ORDER BY id').all(r.id)) {
        insMsg.run(m)
        msgs++
      }
    }
  })()
  src.close()
}
dst.close()
console.log(`완료: 방 ${rooms}개, 메시지 ${msgs}개를 옮겼습니다.`)

// Blender 추가 기능의 판정(대상 대조, 경로 변화, 수집 상한, 확인 숫자와 두 번째 열쇠, 바꾸기 거절)을 Blender 없이: node scripts/blender-addon.test.mjs
// PC 에 python 이 있어야 해요(가짜 bpy). 첫 인자로 다른 추가 기능 폴더를 줄 수 있어요.
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const addon = resolve(process.argv[2] ?? join(here, '../resources/blender-addon'))
if (spawnSync('python', ['-I', '-c', 'import _winapi'], { timeout: 30_000 }).status !== 0) {
  console.log('blender-addon: python 이 없어 건너뜀')
  process.exit(0)
}
let failed = 0
for (const name of ['target', 'path_change', 'materials', 'vectors', 'edit', 'changes', 'late_confirm', 'late_change', 'after_card', 'put_back', 'create', 'color', 'scenes', 'welcome', 'export', 'export_link']) {
  const r = spawnSync('python', ['-I', join(here, 'blender-addon-fake.py'), addon, name], { encoding: 'utf8', timeout: 60_000 })
  if (r.status !== 0) failed++
  console.log(`${r.status === 0 ? '통과' : '실패'}: ${name}${r.status === 0 ? '' : ` - ${(r.stderr || String(r.error)).trim().split('\n').at(-1)}`}`)
}
process.exit(failed ? 1 : 0)

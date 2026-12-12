// MCP 목록 글자 풀이 시험 (앱 없이): node scripts/mcp-core.test.mjs
import assert from 'node:assert/strict'
import { formatGet, koStatusText, parseClaudeList } from '../src/main/claudeCode/mcpCore.ts'

const rows = parseClaudeList("a: npx foo - ✔ Connected\nb: node x.js - ? checked (folder not trusted; run 'claude' here)\nc: y - ! Weird English state\n")
assert.equal(rows.length, 3)
assert.equal(rows[0].statusText, '연결됨')
assert.match(rows[1].statusText, /^확인 건너뜀 \(이 폴더를 아직 믿는 폴더로/)
assert.match(koStatusText('Not checked (folder not trusted; run `claude` here)'), /^확인 건너뜀 \(이 폴더/)
assert.equal(koStatusText('skipped'), '확인 건너뜀')
assert.equal(rows[2].statusText, '확인 안 됨')
assert.equal(koStatusText('이미 한국어'), '이미 한국어')

// 연결 정보 창 글자 (claude mcp get)
const got = formatGet(
  'claude',
  'serena:\n  Scope: Local config (private to you in this project)\n  Status: ✗ Not checked (folder not trusted; run `claude` here)\n  Type: stdio\n  Command: uvx\n  Args: serena start\n  Environment:\n    API_KEY=abc123\n\nTo remove this server, run: claude mcp remove "serena" -s local\n'
)
assert.match(got, /범위: 이 프로젝트에서 나만 씀/)
assert.match(got, /상태: 확인 건너뜀 \(이 폴더/)
assert.match(got, /방식: stdio/)
assert.match(got, /프로그램: uvx/)
assert.match(got, /환경 값:/)
assert.doesNotMatch(got, /abc123|To remove|Status|Scope/)
assert.match(formatGet('claude', 'x:\n  Status: ✓ Connected\n'), /상태: 연결됨/)
// 서버 이름 줄과 환경 값·헤더 안쪽 이름은 그대로, 평범한 이름의 환경 값도 가려짐
const got2 = formatGet('claude', 'status:\n  Status: ✓ Connected\n  Headers:\n    Command: zzz111\n  Environment:\n    REGION=private-region\n')
assert.match(got2, /^status:/)
assert.match(got2, /\n    Command:/)
assert.doesNotMatch(got2, /zzz111|private-region/)
console.log('mcp-core ok')

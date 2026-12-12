// MCP 목록 글자 풀이 시험 (앱 없이): node scripts/mcp-core.test.mjs
import assert from 'node:assert/strict'
import { koStatusText, parseClaudeList } from '../src/main/claudeCode/mcpCore.ts'

const rows = parseClaudeList("a: npx foo - ✔ Connected\nb: node x.js - ? checked (folder not trusted; run 'claude' here)\nc: y - ! Weird English state\n")
assert.equal(rows.length, 3)
assert.equal(rows[0].statusText, '연결됨')
assert.match(rows[1].statusText, /^확인 건너뜀 \(이 폴더를 아직 믿는 폴더로/)
assert.match(koStatusText('Not checked (folder not trusted; run `claude` here)'), /^확인 건너뜀 \(이 폴더/)
assert.equal(koStatusText('skipped'), '확인 건너뜀')
assert.equal(rows[2].statusText, '확인 안 됨')
assert.equal(koStatusText('이미 한국어'), '이미 한국어')
console.log('mcp-core ok')

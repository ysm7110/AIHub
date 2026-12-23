// 답변 속 파일 링크 시험 (앱 없이): node scripts/file-links.test.mjs
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { fixWindowsLinks, localPathOf, relativePathOf, resolveInFolder } from '../src/renderer/ClaudeCode/rich/winLinks.ts'
import { cleanLocalPath, isReadableText, isWebPage } from '../src/main/claudeCode/localFileCore.ts'
import { isInside } from '../src/main/claudeCode/folderCommands.ts'

// Codex: "/C:/..." (실제로 눌리지 않던 모양)
assert.equal(localPathOf('/C:/Users/me/sidey%EA%B0%99%EC%9D%80%20방/초안.md'), 'C:/Users/me/sidey같은 방/초안.md')
assert.equal(localPathOf('C:/a/b.md'), 'C:/a/b.md')
assert.equal(localPathOf('file:///C:/a/b.md'), 'C:/a/b.md')
for (const no of ['https://a.com/C:/x.md', '//server/C:/x.md', '/etc/a.md', undefined]) assert.equal(localPathOf(no), null)
assert.equal(fixWindowsLinks('[a](/C:/my dir/a.md)'), '[a](<C:/my dir/a.md>)')
assert.equal(fixWindowsLinks('[a](</C:/my dir/a.md:3>)'), '[a](<C:/my dir/a.md:3>)')
assert.equal(fixWindowsLinks('[a](C:\\x\\.claude\\a.md)'), '[a](C:/x/.claude/a.md)')
assert.equal(fixWindowsLinks('`[a](/C:/my dir/a.md)`'), '`[a](/C:/my dir/a.md)`')

// 방 폴더 기준 짧은 경로
for (const yes of ['docs/a.md', './a.ts:42', '../b.cs#L3', 'a.ts:1-9', '.claude/x.md']) assert.equal(relativePathOf(yes), yes)
for (const no of ['https://a.com/a.md', 'javascript:a.md', 'mailto:a@b.com', '#a.md', '/a.md', '\\\\server\\a.md', '//server/a.md', '%2F%2Fserver/a.md', 'docs/', 'example.com', 'www.a.co.kr/x.html', 'a.com/b.html'])
  assert.equal(relativePathOf(no), null, no)
assert.equal(cleanLocalPath(resolveInFolder('./docs/a.md:42', 'C:\\work\\')), 'C:\\work\\docs\\a.md')
assert.equal(resolveInFolder('C:/a.md', undefined), 'C:/a.md')
assert.equal(resolveInFolder('a.md', undefined), null)
assert.equal(cleanLocalPath(resolveInFolder('a.md', '\\\\server\\share')), null)
// html 만 브라우저 대상, 방 폴더 안쪽만
for (const yes of ['.html', '.HTM']) assert.ok(isWebPage(yes) && isReadableText(yes, 10, Buffer.from('<html>')))
for (const no of ['.hta', '.mht', '.xhtml', '.svg', '.js', '']) assert.ok(!isWebPage(no), no)
// (GitHub 검사는 Linux 라 그 PC 의 경로 모양으로)
const work = resolve('/work')
assert.ok(isInside(work, join(work, '관전-1.html')))
for (const no of [resolve('/work2/a.html'), resolve('/a.html'), work]) assert.ok(!isInside(work, no), no)
if (process.platform === 'win32') assert.ok(!isInside('C:\\work', 'D:\\work\\a.html'))
console.log('ok - 파일 링크')

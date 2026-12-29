// AI 회의 발언에서 끝맺음 표시 빼기 시험 (앱 없이): node scripts/team-text.test.mjs
import assert from 'node:assert/strict'
import { remarkText } from '../src/shared/teamText.ts'

assert.equal(remarkText('모아를 추천해요. [끝]'), '모아를 추천해요.')
assert.equal(remarkText('좋아요.\n\n**[끝]**\n'), '좋아요.')
assert.equal(remarkText('**결론**[끝]'), '**결론**')
assert.equal(remarkText('[끝]'), '더 할 말이 없어요.')
assert.equal(remarkText('마지막 줄에 [끝] 이라고 써요'), '마지막 줄에 [끝] 이라고 써요')
assert.equal(remarkText('`[끝]`'), '`[끝]`')
assert.equal(remarkText('문제 없어요. [승인]'), '문제 없어요. [승인]')
assert.equal(remarkText('그냥 답\n'), '그냥 답\n')
console.log('ok - team text')

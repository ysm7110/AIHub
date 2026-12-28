// 점검용: 지금 열린 방 제목이 맞을 때만, 입력창에 초점을 확인하고 보내요. node send-room.mjs "<방 제목>" "<글>"
import { execFileSync } from 'node:child_process'
const [room, text] = process.argv.slice(2)
const run = (...a) => execFileSync('node', ['cdp.mjs', ...a], { encoding: 'utf8' }).trim()
const state = run(
  'eval',
  `(()=>{if(document.querySelector('[role=dialog]'))return 'dialog open';const t=document.querySelector('textarea[placeholder^="메시지"]');if(!t)return 'no textarea';if(!document.body.innerText.includes(${JSON.stringify(room)}))return 'no room';const title=[...document.querySelectorAll('b,h2,h3,span,div')].find(e=>{const r=e.getBoundingClientRect();return e.childElementCount===0&&r.x>230&&r.y>60&&r.y<95&&e.textContent.trim()===${JSON.stringify(room)}});if(!title)return 'another room is open';t.focus();return document.activeElement===t&&!t.value?'ok':'not focused or not empty'})()`
)
if (state !== 'ok') {
  console.log('NOT SENT:', state)
  process.exit(1)
}
run('type', text)
const p = JSON.parse(
  run('eval', `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='보내기'&&!b.disabled);if(!b)return null;const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
)
run('click', p[0], p[1])
console.log('sent to', room)

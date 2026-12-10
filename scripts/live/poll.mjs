// 작업실 점검용: N초 동안 1초마다 main 의 그림(cc:workroom)과 화면 글자를 읽어, 바뀔 때만 적어요.
// node poll.mjs <초> [캡처 접두어]
import { execFileSync } from 'node:child_process'
const secs = +(process.argv[2] ?? 60)
const pre = process.argv[3]
const expr = `(async()=>{const s=await window.hub.invoke('cc:workroom',{});const f=n=>n.name+'['+n.state+(n.progress?' '+n.progress.done+'/'+n.progress.total:'')+'] '+(n.task?'<'+n.task.slice(0,20)+'> ':'')+n.text.slice(0,50)+(n.children.length?' {'+n.children.map(f).join(' | ')+'}':'');const p=document.querySelector('.cc-workroom');return {main:s.rooms.map(r=>r.name+' ('+r.state+') :: '+f(r.root)+(r.moreAgents?' +'+r.moreAgents:'')).join('\\n')+'\\nwaits='+JSON.stringify(s.waits.map(w=>w.roomName+'/'+w.who+'/'+w.text))+' problems='+JSON.stringify(s.problems.map(w=>w.roomName+'/'+w.text))+' working='+s.working+' hidden='+s.hiddenIdle,head:p?(p.querySelector('.wr-now')?.innerText||'').replace(/\\n/g,' / '):'(닫힘)'}})()`
let last = ''
let n = 0
const t0 = Date.now()
while (Date.now() - t0 < secs * 1000) {
  let out
  try {
    out = JSON.parse(execFileSync('node', ['cdp.mjs', 'eval', expr], { encoding: 'utf8' }))
  } catch (e) {
    console.log('ERR', String(e).slice(0, 200))
    break
  }
  const key = out.main + '\n화면 머리: ' + out.head
  if (key !== last) {
    last = key
    n++
    console.log(`\n=== +${Math.round((Date.now() - t0) / 1000)}초 (#${n}) ===\n${key}`)
    if (pre) execFileSync('node', ['cdp.mjs', 'shot', `${pre}-${String(n).padStart(2, '0')}.png`])
  }
  await new Promise((r) => setTimeout(r, 1000))
}

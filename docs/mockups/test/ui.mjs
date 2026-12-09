// 작업실 점검용: 글자·선택자로 찾아 "진짜 마우스 클릭"을 보내요.
// node ui.mjs click "<css>" ["포함 글자"] | rect "<css>" ["포함 글자"] | state
import { execFileSync } from 'node:child_process'
const [cmd, sel, text] = process.argv.slice(2)
const run = (...a) => execFileSync('node', ['cdp.mjs', ...a], { encoding: 'utf8' }).trim()
if (cmd === 'state') {
  console.log(
    run(
      'eval',
      `(()=>{const p=document.querySelector('.cc-workroom');const h=document.querySelector('.cc-head, .cc-chat-head, header');const sc=document.querySelector('.cc-messages, .cc-scroll, .cc-chat-body');return {win:[innerWidth,innerHeight],panel:p?{w:Math.round(p.getBoundingClientRect().width),over:p.classList.contains('over'),tree:[...p.querySelectorAll('.wr-t2')].map(e=>e.className),list:!!p.querySelector('.wr-tl'),rooms:[...p.querySelectorAll('.wr-room-head')].map(b=>b.innerText.replace(/\\n/g,' ')+' ['+(b.getAttribute('aria-expanded')??'-')+']')}:null,roomTitle:document.querySelector('.cc-workroom')?.parentElement?.querySelector('b, h2, h3')?.innerText}})()`
    )
  )
} else {
  const r = JSON.parse(
    run(
      'eval',
      `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>!${JSON.stringify(text ?? '')}||(e.innerText||e.title||'').includes(${JSON.stringify(text ?? '')}));if(!e)return null;e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2),w:Math.round(b.width),h:Math.round(b.height),l:Math.round(b.x),t:Math.round(b.y)}})()`
    ) || 'null'
  )
  if (!r) {
    console.log('NOT FOUND', sel, text ?? '')
    process.exit(1)
  }
  if (cmd === 'click') run('click', r.x, r.y)
  console.log(cmd, JSON.stringify(r))
}

#!/bin/bash
# usage: collab-set.sh <off|review|dev>  — 열려 있는 Codex 방의 방 설정에서 Claude 협업 선택을 바꾸고 닫는다(시험용)
cd "$(dirname "$0")"
node cdp.mjs click 1240 90; sleep 1
node ui.mjs click ".cc-dialog-body button" "바꾸면 바로 적용되는 설정" >/dev/null; sleep 1
node cdp.mjs eval "(()=>{const s=[...document.querySelectorAll('.cc-dialog-body select')].pop();const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'$1');s.dispatchEvent(new Event('change',{bubbles:true}));return s.value})()"
sleep 1; node cdp.mjs key Escape

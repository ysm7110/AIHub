;(async () => {
  const A = '590f6f0b-3603-4a6f-9a61-6c8bfd3de507'
  const f = (n) => n.name + '[' + n.state + '] ' + n.text + (n.children.length ? ' {' + n.children.map(f).join(' | ') + '}' : '')
  const pic = async () => {
    const s = await window.hub.invoke('cc:workroom', { keep: A })
    const r = s.rooms.find((x) => x.roomId === A)
    return r.name + ' (' + r.state + ') :: ' + f(r.root) + ' / 문제 ' + s.problems.length + ' / 내 답 ' + s.waits.length
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  await window.hub.invoke('cc:send', { roomId: A, text: 'Agent 도구로 보조 Agent 1명을 불러 이 폴더의 파일 수를 세게 해 주세요. 설명은 "파일 세기".' })
  await wait(6000)
  const during = await pic()
  await window.hub.invoke('cc:stop', { roomId: A })
  await wait(3000)
  const after = await pic()
  // 화면에 그려진 글자도 같이
  const card = [...document.querySelectorAll('.wr-room')].find((e) => e.innerText.includes('시험 가'))
  return { during, after, screen: card ? card.innerText.replace(/\n/g, ' / ') : '(안 보임)' }
})()

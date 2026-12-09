;(async () => {
  const A = '590f6f0b-3603-4a6f-9a61-6c8bfd3de507'
  const BAD = '6cf475bf-01dd-480d-8b02-452d0757b2d6'
  const f = (n) => n.name + '[' + n.state + '] ' + n.text + (n.children.length ? ' {' + n.children.map(f).join(' | ') + '}' : '')
  const pic = async () => {
    const s = await window.hub.invoke('cc:workroom', { allIdle: true })
    const row = (id) => {
      const r = s.rooms.find((x) => x.roomId === id)
      return r ? r.name + ' (' + r.state + ') :: ' + f(r.root) : '(없음)'
    }
    return { a: row(A), bad: row(BAD), waits: s.waits.map((w) => w.who + ' / ' + w.text), problems: s.problems.map((w) => w.text) }
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const atStart = await pic() // 재시작 직후: 지난번에 실패한 방
  await window.hub.invoke('cc:send', { roomId: BAD, text: '안녕' })
  await window.hub.invoke('cc:send', { roomId: A, text: 'Agent 도구로 보조 Agent 2명을 한 번에 불러 주세요. 한 명은 이 폴더의 파일 수를 세고(설명 "파일 세기"), 다른 한 명은 이 폴더 이름을 알려 줘요(설명 "이름 확인"). 둘 다 PowerShell 명령을 써야 해요.' })
  let during = null
  for (let i = 0; i < 20 && !during; i++) {
    await wait(1000)
    const p = await pic()
    if (p.waits.length) during = p
  }
  return { atStart, during: during ?? (await pic()) }
})()

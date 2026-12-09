;(async () => {
  const bs = String.fromCharCode(92)
  const base = 'C:/Users/ysm71/AppData/Local/Temp/wr-test/'
  const mk = (name, dir) => window.hub.invoke('cc:createRoom', { name, cwd: (base + dir).replaceAll('/', bs), model: 'haiku', permission: 'read', engine: 'claude' })
  const step = window.__wrStep ?? 0
  if (step === 0) {
    const room = await mk('시험 마 (문제)', 'e')
    window.__wrErr = room.id
    for (let i = 1; i <= 7; i++) await mk('쉬는 방 ' + i, 'c')
    window.__wrStep = 1
    return { made: room.id }
  }
  const sent = await window.hub.invoke('cc:send', { roomId: window.__wrErr, text: '안녕' })
  const stopRoom = await window.hub.invoke('cc:send', { roomId: '091ab36f-1c4c-43bd-85ea-8c15053fc489', text: 'Bash 로 sleep 60 을 실행해 주세요.' })
  return { sent, stopRoom }
})()

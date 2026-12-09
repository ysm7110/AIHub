;(async () => {
  const B = 'e9fc2bdf-1536-4f77-b526-2faa8e0ce0bc' // 시험 나 (지금 보는 방이 아님)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const screen = () => [...document.querySelectorAll('.cc-workroom .wr-room-head')].map((b) => b.innerText.replace(/\n/g, ' ')).join(' | ') + ' || ' + (document.querySelector('.wr-more')?.innerText ?? '(더 보기 없음)')
  const start = screen()
  await window.hub.invoke('cc:send', { roomId: B, text: '"네" 라고만 답해 주세요.' })
  await wait(1500)
  const working = screen()
  for (let i = 0; i < 30; i++) {
    await wait(1000)
    const s = await window.hub.invoke('cc:workroom', {})
    if (!s.working) break
  }
  await wait(5000)
  const justDone = screen()
  // 그 방을 보러 갔다가 다른 방으로 돌아오기
  ;[...document.querySelectorAll('.cc-workroom .wr-room-head')].find((b) => b.innerText.includes('시험 나'))?.click()
  await wait(300)
  document.querySelector('.cc-workroom .wr-room.open .wr-card')?.click()
  await wait(5000)
  const viewing = screen()
  return { start, working, justDone, viewing }
})()

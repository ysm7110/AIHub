;(async () => {
  const A = '590f6f0b-3603-4a6f-9a61-6c8bfd3de507' // 시험 가: 허락 대기 만들기
  const BAD = '6cf475bf-01dd-480d-8b02-452d0757b2d6' // 시험 바: 오류 만들기
  const C = '914c4194-80d1-443f-ac74-cff2ede1da0e' // 시험 다 (Codex): 일하는 중
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  await window.hub.invoke('cc:send', { roomId: BAD, text: '안녕' })
  await window.hub.invoke('cc:send', { roomId: A, text: '이 폴더에 note.txt 파일을 만들고 "시험" 이라고 써 주세요. 다른 일은 하지 마세요.' })
  await window.hub.invoke('cc:send', { roomId: C, text: '1부터 300까지 숫자를 한 줄에 하나씩 써 주세요.' })
  // 25초 안에 허락 대기·오류가 둘 다 생겨야 시험이 성립함. 안 생기면 ok=false 로 알려 줌(칩이 없어도 '정상'으로 보이지 않게)
  let s = null
  for (let i = 0; i < 25; i++) {
    await wait(1000)
    s = await window.hub.invoke('cc:workroom', { looking: [] })
    if (s.waits.length && s.problems.length) break
  }
  const ready = !!(s && s.waits.length && s.problems.length)
  await wait(1500)
  const chip = document.querySelector('.cc-head .wr-alert, .cc-noroom-tools .wr-alert, .wr-alert')
  const chipText = chip ? chip.innerText.replace(/\n/g, ' ') : ''
  return {
    ok: ready && !!chip && /\d/.test(chipText),
    why: !ready
      ? `준비 안 됨: 허락 대기 ${s ? s.waits.length : 0}개 · 오류 ${s ? s.problems.length : 0}개 (둘 다 1개 이상이어야 함)`
      : !chip
        ? '허락 대기·오류는 생겼는데 알림 칩이 없음'
        : '',
    chip: chip ? chip.innerText.replace(/\n/g, ' ') : '(칩 없음)',
    chipWhere: chip?.parentElement?.className,
    marks: [...document.querySelectorAll('.cc-room')].map((r) => r.innerText.replace(/\n/g, ' ').slice(0, 40) + ' [' + [...r.querySelectorAll('.cc-room-mark')].map((m) => m.className.replace('cc-room-mark', '').trim() + ':' + (m.innerText || m.title)).join(',') + ']'),
    todoBtn: (() => { const b = document.querySelector('.cc-todo-only'); return b ? b.innerText + ' disabled=' + b.disabled + ' pressed=' + b.getAttribute('aria-pressed') : '(없음)' })(),
    sidePanel: !!document.querySelector('.wr-resize')
  }
})()

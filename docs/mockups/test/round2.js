;(async () => {
  const s = (roomId, text) => window.hub.invoke('cc:send', { roomId, text })
  // 없는 모델 방: 다시 실패 / 보조 AI 방: 한글 이름 확인 / 허락 방: 오래 걸리는 일(뒤에 [그만] 시험)
  const bad = await s('6cf475bf-01dd-480d-8b02-452d0757b2d6', '안녕')
  const sub = await s('590f6f0b-3603-4a6f-9a61-6c8bfd3de507', 'Agent 도구로 보조 Agent 1명을 불러 이 폴더의 파일 수를 세게 해 주세요. 설명은 "파일 세기". 끝나면 한 줄로 보고해요.')
  const slow = await s('e9fc2bdf-1536-4f77-b526-2faa8e0ce0bc', '1부터 400까지 숫자를 한 줄에 하나씩, 각 숫자 옆에 그 숫자를 한글로 읽은 말을 붙여서 모두 써 주세요. 도구는 쓰지 마세요.')
  return { bad, sub, slow }
})()

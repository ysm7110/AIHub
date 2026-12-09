;(async () => {
  const s = (roomId, text) => window.hub.invoke('cc:send', { roomId, text })
  const a = await s(
    '590f6f0b-3603-4a6f-9a61-6c8bfd3de507',
    '시험이에요. 순서대로 해 주세요. 1) TodoWrite 로 할 일 4개를 만들어요(폴더 살피기, 보조 Agent 3명에게 맡기기, 결과 모으기, 한 줄 보고). 2) Agent 도구로 보조 Agent 3명을 한 번에 불러요. 각자 Bash 로 "sleep 20" 을 실행한 뒤 "끝" 이라고만 답하게 해요. 설명은 각각 "숫자 세기 1", "숫자 세기 2", "숫자 세기 3". 3) 단계가 끝날 때마다 TodoWrite 를 고쳐요. 4) 마지막에 한 줄로 보고해요.'
  )
  const b = await s('e9fc2bdf-1536-4f77-b526-2faa8e0ce0bc', '이 폴더에 hello.txt 파일을 만들고 안에 "안녕" 이라고 써 주세요. 다른 일은 하지 마세요.')
  const c = await s('914c4194-80d1-443f-ac74-cff2ede1da0e', '이 폴더에 어떤 파일이 있는지 확인하고 한 줄로 알려 주세요.')
  return { a, b, c }
})()

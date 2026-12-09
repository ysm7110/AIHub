;(async () => {
  return await window.hub.invoke('cc:send', {
    roomId: '590f6f0b-3603-4a6f-9a61-6c8bfd3de507',
    text: '한 번 더 시험이에요. 1) TaskCreate 로 할 일 5개를 만들어요(준비, 조사 맡기기, 정리, 검토, 보고). 2) "준비"를 끝냄으로 바꿔요. 3) Agent 도구로 보조 Agent 2명을 한 번에 불러요. 각자 Bash 로 "sleep 25" 를 실행한 뒤 "끝" 이라고만 답하게 해요. 설명은 "자료 조사", "문서 확인". 4) 끝나면 나머지 할 일을 끝냄으로 바꾸고 한 줄로 보고해요.'
  })
})()

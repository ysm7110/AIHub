---
name: broadcast-injection
description: |
  같은 질문을 여러 AI 사이트 입력창에 넣고 전송하는 주입 스크립트 규칙.
  사용 시점: 한 번에 보내기 구현, 특정 사이트에서 입력·전송이 안 될 때 수리.
---

## 절차 (서비스별, 격리 world에서 실행)
1. selectors.input 후보로 입력 요소 찾기 → 없으면 { ok:false, reason:'input-not-found' }
2. focus 후 입력:
   - contenteditable: document.execCommand('insertText', false, text) (사이트의 입력 이벤트가 정상 발생)
   - textarea: 네이티브 value setter 호출 + input 이벤트 dispatch
3. 300ms 대기 → selectors.send 버튼이 활성화되면 click, 없으면 Enter keydown dispatch
4. 2초 안에 userMessage 개수가 늘면 { ok:true }, 아니면 { ok:false, reason:'send-not-confirmed' }

## 원칙
- 사용자가 누른 한 번의 전송에 대해서만 실행 (반복·예약 자동 전송 금지)
- 결과를 서비스별로 표시: ✅ Claude ✅ Gemini ❌ ChatGPT(입력창 못 찾음 → 선택자 확인 필요)

## 예제
입력: broadcast({ text: "이 문장 영어로 번역해줘", targets: ["claude","chatgpt","gemini"] })
출력: [{id:"claude",ok:true},{id:"chatgpt",ok:true},{id:"gemini",ok:false,reason:"input-not-found"}]

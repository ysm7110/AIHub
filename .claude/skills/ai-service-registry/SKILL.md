---
name: ai-service-registry
description: |
  AI 서비스(탭)를 JSON으로 정의하는 스키마. 새 AI 추가나 선택자 수리는 이 파일만 고치면 되게 한다.
  사용 시점: 서비스 추가·삭제, 입력창/전송 버튼 선택자 수정, 사용량 페이지 설정 변경 시.
---

## 스키마 (config/services.default.json, 사용자 덮어쓰기: services.user.json)
{
  "version": 1,
  "services": [
    {
      "id": "claude",
      "name": "Claude",
      "url": "https://claude.ai/new",
      "allowedHosts": ["claude.ai", "*.claude.ai", "*.anthropic.com"],
      "permissions": ["clipboard-sanitized-write", "notifications"],
      "selectors": {
        "input": ["div[contenteditable='true']"],
        "send": ["button[aria-label*='Send']"],
        "userMessage": ["[data-testid='user-message']"],
        "limitText": ["limit", "한도"]
      },
      "usage": { "mode": "official-page", "url": "https://claude.ai/settings/usage" }
    },
    { "id": "chatgpt", "name": "ChatGPT", "url": "https://chatgpt.com/", "usage": { "mode": "count" }, "selectors": { } },
    { "id": "gemini",  "name": "Gemini",  "url": "https://gemini.google.com/app", "usage": { "mode": "count" }, "selectors": { } }
  ]
}

## 규칙
- selectors 값은 배열: 앞에서부터 시도해 처음 찾은 요소 사용 (사이트 변경 대비 후보 여러 개)
- 위 선택자는 예시다. 구현 시 실제 사이트 DOM을 확인해 채우고, 확인 날짜를 "verifiedAt" 에 기록
- usage.mode: "official-page" | "count" | "none"
- 병합: user 파일의 같은 id 항목은 필드 단위로 덮어씀, 새 id는 추가

## 예제
입력: "Perplexity 탭 추가해줘"
출력: services.user.json 에 { "id": "perplexity", "name": "Perplexity", "url": "https://www.perplexity.ai/", "usage": {"mode":"count"}, "selectors": {...확인 후} } 추가 → 앱 재시작 없이 탭 생성

## openMode (열기 방식)
- `"openMode": "embedded" | "external"` (없으면 embedded). external 이면 앱 안에 WebContentsView 를 만들지 않고
  탭 클릭 시 기본 브라우저로 url(http/https)을 연다. 한 번에 보내기·주입·사용량 감지·커스텀 편집기 대상에서도 빠진다.
- 기본값: chatgpt, gemini = external (Google 로그인이 내장 브라우저에서 막혀서). 우회는 하지 않는다.
- 바꾸기: 설정 > 서비스의 "열기" 선택, 또는 services.user.json 에 `{ "id": "gemini", "openMode": "embedded" }`.

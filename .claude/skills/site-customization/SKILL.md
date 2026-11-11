---
name: site-customization
description: |
  각 AI 사이트에 사용자 CSS/JS를 주입해 겉모습을 바꾸는 방법과 파일 형식.
  사용 시점: 사이트 화면 숨기기·넓히기·색 변경, 커스텀 편집기 구현, 커스텀이 깨졌을 때 수리.
---

## 파일
%APPDATA%\ai-hub\custom\<serviceId>.css, <serviceId>.js, custom.json ({ "<serviceId>": { "css": true, "js": false } })

## 주입 방식
- CSS: webContents.insertCSS(css) → 반환 key 보관, 수정/끄기 시 removeInsertedCSS(key) 후 재주입
- JS: webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }]) → 사이트 자체 스크립트와 충돌 방지
- 시점: did-finish-load + did-navigate-in-page (SPA 이동). 중복 주입 방지 플래그 사용
- 실패 시 hubSite.report('inject-error', {serviceId, message}) → 상태바에 ⚠ 표시

## 작성 요령 (사용자 안내용)
- class 이름이 무작위 문자열인 요소는 자주 바뀐다 → aria-label, data-testid, 태그 구조 우선
- 기본 제공 예시 스니펫: 대화 폭 넓히기, 사이드바 숨기기, 글꼴 변경

## 예제
입력: "ChatGPT 대화창 폭 넓혀줘"
출력 (chatgpt.css):
main .mx-auto { max-width: 95% !important; }
→ 저장 즉시 적용, 안 맞으면 개발자도구(Ctrl+Shift+I, 해당 뷰)로 요소 확인 후 선택자 수정

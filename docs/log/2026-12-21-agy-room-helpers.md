# Antigravity 방에서 Claude·Codex 도우미 부르기 (2026-12-21)

## 무엇을
- Antigravity 방도 방 설정의 도우미 칩(Claude·Codex)으로 고른 AI 를 승인 카드 없이 부른다(Claude·Codex 방과 같은 방식).
- agy 는 실행마다 MCP 서버를 받을 수 없어서, 처음 보낼 때 앱이 `agy mcp add` 로 Antigravity 설정에 "aihub-room" 을 한 번 등록하고 방에 안내 한 줄을 남긴다. 실행마다 --settings 허용 규칙(mcp(aihub-room/ask_*))과 실행 id 를 넘기고, 스크립트는 매 호출 rooms.live.json 을 다시 확인한다. 앱 밖 agy 에서는 도구 0개.
- 등록이 남의 것·예전 위치·꺼짐·설정 파일 읽기 실패·작업 폴더 설정과 충돌이면 도우미 없이 진행(안내 한 줄).
- 방 설정 창: Antigravity 방에 도우미 칩 표시, 자동 검토 칸은 숨김. 저장 때 Antigravity 방은 helpers/delegate 만 보냄.
- Codex 코드 검토(높음) 반영: 폴더를 바꾸면 Antigravity 방도 도우미 꺼짐, 실행 시작 폴더와 지금 폴더가 다르면 거절, 중지 요청 즉시 실행 목록에서 뺌, 등록 직후 작업 폴더 충돌 재확인, 지우는 곳 안내 문구 수정. 안 받은 것과 이유는 기획서 끝.
- 파일: src/main/antigravity/{roomServer,roomServerCore,flagsCore,runner}.ts, src/main/claudeCode/{roomHelpers,rooms,runCore,runner,mcp}.ts, src/main/codex/collabCore.ts, resources/aihub-agents-mcp.cjs, src/shared/ipc/cc.ts, RoomOptions.tsx, RoomDialog.tsx, config/subagents.default.json, 시험 2개.

## 확인한 것
- 빌드 통과, scripts/*.test.mjs 전부 통과(폴더 이동·시작 폴더 시험 추가).
- 실제 앱(시험 프로필): 방 설정 창 칩·안내, [Codex] 칩 켜고 "1+1" → 카드 없이 Codex 답 "2", 첫 등록 안내 한 줄, `agy mcp list` 에 aihub-room. 칩 끄면 부르지 않음. 앱 밖 agy 에서는 aihub-room 도구 없음. 도구 → 양쪽 비교에 aihub-room 줄과 [Antigravity 에서 빼기]. 시험 뒤 등록과 agy 도구 캐시 폴더 정리(사용자 agy 설정은 처음 상태).

## 못 본 것
- docs/UNVERIFIED.md 의 2026-12-21 Antigravity 방 도우미 줄.

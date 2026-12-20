# 작업실 도우미 카드가 안 뜨던 문제 (2026-12-21)

## 무엇을
- 도우미 연결 이름이 aihub-agents → aihub-room(실행마다 앱이 넘기는 연결)으로 바뀐 뒤, 작업실이 도우미 호출을 알아보지 못해 "연결 도구(aihub-room) 쓰는 중"만 보이고 도우미 카드가 안 떴음(오늘 도우미 설정 통일 때 생긴 회귀).
- workroomCore.ts helperOf: aihub-agents·aihub-room 둘 다, Antigravity 의 call_mcp_tool 도 알아봄. antigravity/runner.ts: call_mcp_tool 의 대상(ServerName·ToolName)을 "server.tool" 로 기록(agy 1.6.1 stream-json 에서 실제 모양 확인).
- scripts/live/cdp.mjs: 점검 도구가 CDP_PORT 로 포트를 바꿀 수 있게(점검 담당).

## 확인한 것
- 빌드, scripts/*.test.mjs 전부(새 모양 시험 추가).
- 실제 앱(시험 프로필): Codex 방·Claude 방(Haiku)에서 Antigravity 도우미 호출 중 주 AI 카드 "Antigravity 도우미의 답을 기다리는 중" + "Antigravity 도우미" 카드, 끝나면 "답을 보냈어요".

## 못 본 것
- Antigravity 방에서 Claude·Codex 를 부를 때의 카드(시험 앱 위치가 등록과 달라 못 함, 순수 시험만).

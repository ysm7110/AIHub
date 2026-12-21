# 2026-12-21 도구 로그인 상태: 실제 로그인 오류를 "로그인 필요"로

## 무엇을
- 문제: 설정 > 서비스의 상태는 공식 상태 명령만 봐서(로컬 로그인 파일), 서버에서 취소된 Codex 로그인도 "준비됨".
- 방식(사용자 승인, Codex 의견 반영, 기억 20261221-369a): 방·검토·도우미·연결 시험·예약 실행에서 그 도구가 낸 로그인 오류를 `cli:run-outcome` 으로 모아 `userData/cli-login-state.json` 에 저장 → "로그인 필요" + 이유 한 줄 + 기존 [로그인 창 열기]. 해제는 로그인 창의 로그인 명령 성공(종료 코드 17로 전달, 성공 즉시 창 닫힘) 또는 그 뒤 시작한 실행의 성공.
- 판정 한곳: cliSetup/authCore.ts(상태 규칙), claudeCode/runAuth.ts·runAuthCore.ts(실행 쪽), 낱말은 config/cli-setup.default.json authWords. 흩어져 있던 로그인 정규식 6곳 정리, 방 오류 문장 하나(error-explain notices.loginLost).
- Codex 검토·도우미는 `--experimental-json` 으로 Codex 자신의 오류 이벤트만 판정(AI 답 오탐 방지). 한도+로그인 문구가 같이 있으면 한도 우선.
- 기획 검토·코드 검토: Codex(보통/높음). 코드 검토 8개 중 7개 반영, 예약 실행 제외안은 버림(실제 도구 실행이라 반영이 맞음).

## 확인한 것
- typecheck, 시험: cli-login 12, cli-setup 27, run-login 12, run-login-flow 7, codex-collab 38, claude-once, claude-review-flow, subagents-core.
- 설치된 Codex 0.179.0 에서 새 인자(--experimental-json + -o)로 실제 짧은 질문: 정상.
- 가짜 .cmd 로 로그인 창 스크립트 종료 코드(성공 17 / 실패 0 / 강제 닫기 0).
- 실제 앱(시험 프로필, 1280×672): 평소 준비됨, Codex 만 만료, 세 도구 만료(겹침 없음), 기록 지우면 원래대로.

## 못 본 것
- 실제 로그인 오류가 난 실행에서 자동으로 "로그인 필요"로 바뀌는 흐름(실제 Claude 401·Codex token_revoked·agy 오류 출력 모양).
- 로그인 창에서 실제 로그인 후 해제, X 로 닫았을 때 유지.
- Codex 방에서 늦게 안 로그인 오류로 오류 칸이 두 개 보이는 모양.

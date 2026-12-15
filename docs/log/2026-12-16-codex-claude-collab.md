# Claude 협업: Codex 방이 스스로 Claude 에게 요청 (2026-12-16)

총괄: Claude Code (Codex 한도 부족으로 이어받음). 기획서: docs/plans/2026-12-16-codex-claude-collab.md

## 무엇을
- 원인: Codex 는 읽기 전용 표시가 없는 MCP 도구에 승인을 요구하고, 앱이 쓰는 승인 정책 `never` 에서는 묻지 않고 거절한다.
- 해결: Codex 공식 설정 `mcp_servers.aihub-agents.tools.ask_claude.approval_mode = "approve"` 를, 사용자가 방 설정에서 허용한 Codex 방의 그 실행에만 넘긴다. 승인 정책·샌드박스는 그대로, `~/.codex/config.toml` 은 쓰지 않는다.
- 방 설정(Codex 방만) "Claude 협업": 끔(기본) / 검토만 / 개발 맡기기(방 권한이 수정 허용일 때만).
- 대상은 사람이 보낸 일반 실행뿐(예약·AI 회의·비교·단발 검토 제외).
- 도우미 스크립트의 협업 모드: `ask_claude` 만, 폴더는 방 폴더로 고정, 검토만은 전역 "수정 허용"과 상관없이 읽기 전용, 개발 맡기기는 파일 수정만(명령 실행 불가), 한 턴 최대 3번(config/subagents.default.json `collabMaxCalls`, 1~10)·동시 1개, API 키 계열 환경값 제거(구독 로그인만).
- Claude 원문은 방에 "Claude 답변"으로 남고, 그 실행은 자동 교차 검토를 건너뛴다. 실패는 원인별 한국어 한 줄, 재시도 없음.
- 기존 `/claude-review`, ⋯ → Claude 검토는 그대로.

## 바뀐 파일
- 계약: src/shared/ipc/cc.ts (CcRoom.collab, CcCollabMode, cc:setCollab)
- 실행: src/main/codex/collabCore.ts(새), src/main/codex/runner.ts, src/main/claudeCode/{rooms,index,review,runCore,subagents,subagentsCore}.ts, src/main/storage/migrations/0023_cc_collab.sql, resources/aihub-agents-mcp.cjs, config/subagents.default.json
- 화면: src/renderer/ClaudeCode/{Review,RoomDialog}.tsx, labels.ts
- 시험: scripts/codex-collab.test.mjs(새), scripts/subagents-core.test.mjs, scripts/live/collab-set.sh(점검 보조)

## 확인한 것
실제 AI 연결(성공):
- 명령창 1회: 승인 정책 never + 읽기 전용에서 Codex 가 `ask_claude` 를 불러 "연결 확인 7319" 수신.
- Claude 단독 1회: 검토 모드 인자로 폴더 안 파일은 읽고 폴더 밖 파일은 권한 거절.
- 시험용 앱 창(Codex 전송 5번, Claude 4번): 끔 방은 거절 + 안내 / 기존 방에서 켠 뒤 연결 / 새 방에서 경로만 주고 기존 문서 검토(파일 그대로) / 개발 맡기기로 방 폴더 파일 수정 + 변경 파일 표시 / 중지 3초 안에 Claude·도우미·Codex 종료.
- `~/.codex/config.toml` 해시 시험 전후 동일, 다른 Codex 방 설정 그대로.

AI 호출 없이:
- 타입 검사, 빌드, scripts/*.test.mjs 전부(협업 18개 포함): 설정 모양 검사(한 글자 다른 키 거부), 대상 판정, 폴더 고정, 호출 한도, 환경값 제거, 실패 분류, 협업이 없을 때 기존과 동일.
- 방 설정 화면 1280×672, 밝은·어두운 테마.

## 못 본 것 (docs/UNVERIFIED.md 에도 있음)
- 호출 한도 초과, 로그인·사용량 한도 안내를 실제 호출로 본 것은 아니다(모의 시험만).
- 자동 교차 검토가 켜진 상태에서 "건너뛴다"는 것(따로 시작되지 않은 것만 봄).
- 설치본에서의 동작, 실제 프로필의 기존 방, AI게임방에서의 실제 기획 검토.
- Codex 의 Codex 기획·코드 검토는 사용자 지시로 생략(총괄이 직접 코드 검토).

## 보안 검토
- 승인 정책 never·샌드박스 유지, bypass 계열 없음. 허용은 도구 하나(`ask_claude`)이며 서버 전체 허용(`default_tools_approval_mode`)은 쓰지 않는다.
- `assertSafeCodexOptions` 는 Windows 샌드박스 값과 협업 객체(키·값 전부 검사)만 통과시킨다.
- 재귀: Claude 는 MCP 없이 실행(--strict-mcp-config) + 깊이 표시로 도우미 안에서 도구 없음.
- 남는 위험: Codex 가 읽은 내용을 prompt(최대 2만 자)에 담아 Claude 로 보낼 수 있다. 허용한 방의 자료가 두 계정에 모두 전달되므로 회사 자료 폴더에서는 사용자가 판단해야 한다(방 설정 안내 글).
- 개발 맡기기: 같은 폴더를 다른 방이 동시에 고치는 것은 막지 않는다.

## 적용 방법
트레이에서 AI Hub 를 완전히 끄고 프로젝트 폴더의 `dev.bat` 로 실행(설치본에는 아직 없음). 방 설정 → "바꾸면 바로 적용되는 설정" → Claude 협업. 다음 메시지부터 적용.

## 다음 총괄에게
- 변경은 커밋·푸시 전(사용자가 요청할 때 올리기). 올린 뒤 `gh workflow run check --ref main`.
- 사용자가 AI게임방에서 실제로 써 본 결과를 USABILITY 에 반영.
- 후보: 진행 기록의 `aihub-agents.ask_claude` 를 알아보기 쉬운 이름으로, 작업실에 협업 표시, 설치 파일 만들기.

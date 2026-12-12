# Codex 읽기 전용 한글 깨짐 안내, 자동 검토·도우미에도 Windows 실행 제한 장치 (2026-12-12)

## 확인한 사실 (터미널의 Codex 로 직접)
- 네트워크 명령(npm view 등)은 실행 제한 장치 안에서 막힘(Codex 기본 동작) → 고치지 않음.
- 자동 검토(review.ts)와 도우미(aihub-agents-mcp.cjs)의 Codex 는 방과 같은 이유로 명령이 전부 거절돼 파일을 직접 못 읽었음.
- 한글 깨짐: unelevated 샌드박스의 읽기 전용에서는 PowerShell 이 ConstrainedLanguage 모드로 돌아 Codex 가 붙이는
  UTF-8 출력 설정이 실패(출력이 CP949). 수정 허용에서는 정상. 읽기 전용에서도 `cmd /c type`, `rg --files`, `rg` 는 정상.

## 무엇을
- 자동 검토·도우미의 Codex 에도 `-c windows.sandbox="unelevated"` (방과 같은 규칙: Windows 만, 누가 이미 정했거나 못 읽으면 안 넘김).
- Windows 읽기 전용으로 돌릴 때 Codex 에 보내는 글 앞에 짧은 안내(파일 내용은 cmd /c type·rg, 목록·검색은 rg). 방은 매 메시지,
  사용자 대화에는 안 보임. 문구: config/subagents.default.json 의 codexWinReadOnlyHint (빈 글이면 안 붙임).
- 검토 지시문: "명령을 실행하지 말고" → "무언가를 바꾸는 명령을 실행하지 말고 … (파일을 읽는 명령은 괜찮아)".
- 파일: src/main/codex/winSandbox.ts(새 파일)·winSandboxCore.ts·runner.ts, claudeCode/review.ts·reviewCore.ts,
  resources/aihub-agents-mcp.cjs(같은 판정을 옮겨 적음 — 시험이 두 구현을 비교), scripts/codex-win-sandbox.test.mjs(12개).

## Codex 보안 검토(높음) — 2026-12-12-codex-win-hint.review.codex.txt
- 반영: 위 폴더 탐색 12단계 제한 없앰(드라이브 뿌리까지), [profiles.x.windows] 같은 표도 "정했다"로 봄, CODEX_HOME 이 상대 경로면 안 넘김.
- 반영 안 함: 유니코드 이스케이프로 쓴 키("windows"), 사용자가 자기 설정 JSON 의 안내 문구를 바꿔 Codex 를 유도하는 경우(자기 PC 의 자기 설정), cjs/TS 기본값 차이(작음).

## 확인한 것 (실제 앱 창, 시험 프로필, 1280×672)
- Codex 읽기만 방: 파일 목록·README·한글 파일 내용이 정확, 실행 기록에 rg --files / cmd /c type, 깨진 글자 없음, 내 말풍선에 안내 안 보임, 이어 보내기
- 수정 허용 방 정상 / 자동 검토: "Codex 검토: 문제 없음" 이 오류 없이 뜸
- 도우미: 연결 스크립트를 직접 실행해 ask_codex 가 README 를 실제로 읽고 한글 요약을 돌려줌

## 못 본 것
- Claude 방에서 ask_codex 를 승인해 쓰는 흐름(시험하려면 사용자 실제 등록을 덮어써야 해서 안 함), 설정 파일에 이미 샌드박스 설정이 있는 PC,
  자동 검토에서 지적이 나오는 경우, main 로그, 까만 창 번쩍임

# 2026-12-21 작업 중 내려받은 변경을 AI 변경·검토·되돌리기에서 빼기

## 무엇을
- 원인: 변경 추적이 작업 시작/끝 폴더 스냅샷을 통째로 비교해, 작업 중 앱 밖 `git pull` 로 들어온 팀원 커밋(7개)이 AI 변경으로 잡힘. AI가 .gitignore 된 `.claude/` 에 쓴 패치는 빠짐. Codex 자동 검토가 엉뚱한 지적을 했고 되돌리기는 팀원 파일까지 건드릴 위험이 있었음.
- 시작 HEAD 저장 + 끝에서 reflog 로 HEAD 이동 종류를 가림(pull/merge/checkout/reset/rebase = 들어온 것, commit 류 = 이 폴더 작업).
  - 들어온 그대로인 파일 = excluded(목록·diff·검토·되돌리기에서 뺌, 회색 한 줄).
  - 들어온 위에 AI가 또 고친 파일 = mixed(목록에 남김, diff 는 들어온 결과 커밋 기준, 자동 되돌리기 안 함).
  - 판별 못 하면 head_check='unknown' → 그 실행 되돌리기 전부 막음, 검토에 "섞였을 수 있음".
  - 여러 실행 되돌리기는 뒤 실행의 excluded/mixed 경로를 건너뜀(planRevert).
- AI가 편집 도구(Claude)·file_change(Codex)로 git 무시 경로에 쓴 파일은 검토 프롬프트에 목록으로 넣음.
- AI가 바꾼 것이 없으면 검토를 돌리지 않음(토큰 절약, 사용자 요청).
- 파일: src/main/claudeCode/changesCore.ts(새), changes.ts, git.ts, review.ts, reviewCore.ts, claudeCode/runner.ts·codex/runner.ts(기록 줄만), config/review.default.json, migrations/0026_cc_changes_pulled.sql, scripts/changes-core.test.mjs.
- Codex 코드 검토 3번(높음·높음·보통): docs/plans/2026-12-21-review-pulled.codex*.txt. 마지막 "고치면 통과" 3개(reflog 비었을 때 unknown, created_at=시작 시각, 잘린 raw diff)는 총괄이 반영.

## 확인한 것
- scripts/changes-core.test.mjs 22개, 기존 review·once 시험, typecheck, build 통과.
- 실제 앱(test2 프로필, haiku): 작업 중 pull → 바뀐 파일 2개(팀원 파일 빠짐), 회색 줄, shared.txt diff 에 AI 줄만, 파일 하나 되돌리기 거절, "이 답변 전으로" 확인 창 문구·되돌린 뒤 팀원 줄 유지, pull 없는 일반 실행 회귀 없음, 재시작 뒤 유지. 캡처 scripts/live/out/p5~p12.png.

## 못 본 것
- docs/UNVERIFIED.md 의 2026-12-21 작업 중 pull 제외 줄(검토 프롬프트 안 글, 바뀐 것 없을 때 검토 안 돎, checkout·merge 이동).
- 남은 한계: 같은 폴더의 다른 방·사용자가 작업 중 만든 커밋/직접 편집은 구분 못 함. Bash 로 쓴 무시 파일은 검토 목록에 안 들어감.
- 시험 프로필 ai-hub-test 는 이전 판 0026 이 적용돼 있어 빠진 칸 3개를 손으로 더함(0026 은 이번이 첫 커밋이라 다른 PC 영향 없음).

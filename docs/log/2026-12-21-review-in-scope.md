# 2026-12-21 자동 검토를 요청 범위 안으로 묶기, 이미 검토받은 턴은 건너뛰기

## 무엇을
- 원인: 검토자 지시에 범위 제한이 없어 요청하지 않은 부분까지 지적하고, [반영해 줘]가 그걸 고치게 함 → 사용자가 자동 검토를 끄고 씀.
- config/review.default.json: instructions/format 을 "요청 범위 안만", 범위 밖 위험은 "- 참고: " 최대 2개. applyTemplate 에 "범위 밖은 고치지 말고 알려만". skippedLine 추가. 문서·메모 diff 는 코드 뒤(diffLast, 앞 커밋).
- reviewCore.ts parseReview: 참고 항목은 반영 항목에서 분리(자르기 전에 분리, 불릿 없는 경우 포함). 참고만 있으면 "문제 없음 · 참고 N개"(기존 카드 모양).
- 작업 중 이미 검토받은 턴은 결과 검토를 건너뛰고 회색 한 줄: 계획 검토 답을 받음 / 도우미 ask_codex·ask_claude(collabUsed) / Claude 방이 Bash·PowerShell 로 codex exec·review 를 성공 실행(asksCodexByShell, changes.ts 기록).
- Codex 코드 검토(보통): docs/plans/2026-12-21-review-in-scope.codex.txt, "고치면 통과" 4개(정규식 오탐, askPending 메모리, 참고 분리 순서, 불릿 없는 참고) 반영. 설계 의견: docs/plans/2026-12-21-review-scope.codex.txt.

## 확인한 것
- scripts/changes-core.test.mjs 25개, review·once·collab 시험, typecheck, build.
- 실제 앱(test2, haiku): 평범한 요청 검토 "문제 없음", Bash 로 codex exec 한 턴 → 회색 줄, 계획 먼저 → 계획 검토 뒤 구현 끝에 회색 줄, 1280×672 밝은 테마. 캡처 scripts/live/out/q_*.png.

## 못 본 것
- [확인 필요] 카드의 [반영해 줘] 끝 문구, "참고 N개" 카드, ask_codex 턴의 회색 줄(UNVERIFIED.md).
- 보류: 방별 편집 기록으로 파일 범위 나누기(같은 폴더 동시 작업용) — 써 본 뒤 결정.

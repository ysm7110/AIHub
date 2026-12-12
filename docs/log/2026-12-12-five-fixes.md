# 2026-12-12 점검에서 나온 문제 5건 수리 (총괄 직접)

## 무엇을
1. 승인 카드 이유 줄: Claude Code 가 영어로 주는 "왜 물어보는지"를 한국어로 바꿔 보여 줌. 표는 config/permission-explain.default.json 의 reasons, 맞는 것이 없으면 reasonFallback 문구. (explain.ts reasonKo, explainRules.ts reasonFor)
2. 작업실 머리: "AI N명 작업 중" 뒤에 "· 앱 밖 M명"을 덧붙임. 방 안은 쉬고 앱 밖만 일하면 "방 안에서 일하는 AI 는 없어요 (앱 밖에서만 일하는 중)". (workroom.default.json workingOutside / nowNoneOutside)
3. 조사 이/가: 이름 끝의 괄호 묶음·문장부호는 건너뛰고 그 앞 낱말로 정함 → "다른 프로그램(자동 실행)이 맡김".
4. 오류 3겹: CLI 가 API 오류를 답 글로도 내보내는 것을 따로 들고 있다가 오류 카드 하나로만 보여 줌. 오류 카드가 이미 나간 뒤의 "Claude Code 실행 오류" 카드는 내지 않음. (runner.ts heldError)
5. 답변 비용: 비용을 "그 실행이 쓴 가장 새 답"에만 묶음(store.ts costAnswerId). 답 없이 끝난 실행은 앞 답의 비용을 건드리지 않음.

## 확인한 것 (qa-checker, 시험 프로필 실제 창, 1384 폭. 캡처 scripts/live/out/v-*.png)
- 1: "미리 허용해 둔 명령이 아니라서 실행 전에 물어봐요." (v-7)
- 2·3: 앱 밖 인원이 세어짐, "…(자동 실행)이 맡김" (v-8)
- 4: 새 오류는 빨간 카드 하나만, [다시 시도] 동작 (v-10, v-11)
- 5: 답 없이 중지한 뒤 앞 답의 비용이 엉뚱한 값으로 바뀌지 않음 (v-12 → v-14)
- 타입 검사, scripts/*.test.mjs 전부 통과. Codex 코드 검토(보통): 고치면 통과 → 4건 모두 코드에서 확인하고 반영(2026-12-12-five-fixes.review.codex.txt).

## 못 본 것 (점검 뒤에 더 고친 부분 — 화면 미확인, UNVERIFIED.md 에 적음)
- 작업실 "· 앱 밖 M명" 과 "방 안에서 일하는 AI 는 없어요…" 문구(점검 때는 합친 숫자였음).
- 답 없이 끝난 실행 뒤 앞 답의 원래 비용이 그대로 남는지(점검 때는 사라졌음).
- 오류 뒤 CLI 가 다시 시도해 성공했을 때 오류 글이 안 남는지, 한글 파일 이름이 섞인 영어 이유.
- 1280×672 는 다시 보지 않음.

## 점검에서 새로 눈에 띈 것 (아직 안 고침)
- 승인 카드 위쪽의 AI 가 쓴 영어 설명 줄("Run npm test once …")은 그대로 영어. (chat-ui-dev·run-dev)
- 오류 뒤에 답 글 없는 "Claude · 모델명" 머리와 진행 로그만 붙음. (chat-ui-dev)
- "시험 나" 방 머리에 "문제 1" 칩이 남아 있음(원인 미확인). (run-dev)

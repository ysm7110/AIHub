# 한도 풀리는 시각 · 모델 바뀜 알림 (2026-12-12)

기획서: docs/plans/2026-12-12-limit-reset-and-actual-model.md (Codex 기획 검토 "고친 뒤 통과" → 범위를 줄여 반영)

## 무엇을
- A. Claude 실행 중 SDK 가 "한도에 걸렸다(rejected) + 풀리는 시각(resetsAt)"을 알려 주면, 그 한도를 "다 씀 + 풀리는 시각"으로 잡아 둠.
  입력창 위 한도 줄·아래 사용량 표시·[초기화 뒤에 보내기]가 같은 시각을 씀. 그 시각이 지나거나 같은 한도에 allowed 가 오면 풂.
  시각이 없거나 8일보다 먼 값은 잡아 두지 않음. 앱을 다시 켜면 사라짐(메모리에만).
  (src/main/usage/limitHintCore.ts 새 파일, limits.ts)
- B. Claude 가 스스로 다른 모델로 바꿔 답하면(model_refusal_fallback, 하위 Agent 것은 제외) 대화에 알림 한 줄. 같은 실행·같은 모델은 한 번.
  방 설정·이름표·DB 는 그대로. 문구는 config/error-explain.default.json 의 notices.modelSwitch (빈 글이면 안 씀).
  (src/main/claudeCode/modelSwitchCore.ts 새 파일, runner.ts)
- 한도 줄이 "다 썼어요"일 때는 "추정이에요" 풍선말을 뺌(LimitAdvisor.tsx).
- 개발 전용 가짜 입력(devFake.ts): 설치본이 아니고 AIHUB_CC_FAKE=1 + AIHUB_PROFILE=test 일 때만, 방에 `#한도` / `#모델바뀜` 을 보내면 가짜 SDK 메시지를 흘려 넣음. claude.exe 를 띄우지 않음.
- 순수 시험: scripts/limit-hint.test.mjs, scripts/model-switch.test.mjs

## Codex 코드 검토(높음) — 2026-12-12-limit-reset-model-switch.review.codex.txt
- 반영: 가짜 입력 꼬리표 판정(`constructor` 같은 글이 가짜로 처리되던 것), 한도 키 판정(Object.hasOwn), 가짜 입력을 시험 프로필로만 제한.
- 코드에서 확인해 문제 없던 것: SDK 값이 applyHint 까지 전달됨(hubEvents 가 값을 그대로 넘김), getLimits 가 원본을 복사해서 씀.
- 반영 안 함: 여러 방이 동시에 돌 때 늦게 온 allowed 가 잡아 둔 한도를 풀 수 있음(그러면 공식 수치로 돌아갈 뿐), 모델 id 를 120자로 잘라 비교.

## 확인한 것 (실제 앱 창, 시험 프로필, 1280×672, 가짜 입력)
- `#한도`: 오류 카드 + 한도 줄 "5시간 한도를 다 썼어요 · (90분 뒤) 초기화" + [초기화 뒤에 보내기], 다른 방·아래 사용량 표시도 같은 시각, 예약에 들어감, [닫기], 다시 켜면 원래 수치
- `#모델바뀜`: 알림 줄이 한 줄만, 방 머리 칩·이름표 그대로, 밝은 테마, 가짜를 끄면 보통 실행, 렌더러 콘솔 오류 없음

## 못 본 것
- 진짜 한도 오류·진짜 모델 바뀜(일부러 일으킬 수 없음), 예약이 그 시각에 실제로 보내지는지, main 쪽 로그
- 알아 둘 것: 가짜 입력에서는 원래 모델이 별칭(haiku)으로 보임(가짜가 방의 별칭을 넣어서). 아래 사용량 툴팁은 잡아 둔 값도 "공식 수치" 머리말 아래에 보임.

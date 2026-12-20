# 2026-12-21 답변 안 차트 + 요약 한도 검사

## 무엇을
- 답변의 ```aihub-chart 블록(앱 전용 작은 JSON: bar/line/pie)을 ECharts 로 그림. 앱이 옵션을 직접 만들고 AI 입력은 정리 함수(chartsCore.ts)만 통과.
  기획: docs/plans/2026-12-21-answer-charts.md (Codex·Antigravity 기획 검토 → Markmap 제외, 전용 JSON 으로 단순화).
  코드 검토: Codex(높음)·Antigravity 모두 "고치면 통과" → 11개 지적 모두 반영(위험한 이름, 스트리밍 판정, 점 상한 우회, 예외 정리, 자동 3개 세기, 테마, 포커스 가둠, richHint 파일 크기).
- 안내 문구·색·상한은 config/rich.default.json (사용자 rich.user.json 은 hint 만). 오늘 요약 차트의 세로축 제목 삭제.
- handoff.ts claudeLimitOk: 한 모델 전용 한도(Fable·Opus 주간)와 지난 한도는 빼고 공통 한도만 봄 → Fable 0% 일 때 업데이트 요약이 막히던 문제.
- Compare.tsx 진행 중 답변에 streaming 전달(총괄 한 줄).

## 확인한 것 (qa-checker, AIHUB_PROFILE=test, haiku)
- 평범한 요청 "최근 6개월 비용을 그래프로" → 막대 차트, 칸 너비 맞춤. 틀린 JSON 안내 + 접힌 원본. 밝은 테마 다시 그리기. 1280×672 가로 스크롤 없음.
- 크게 보기 Esc 닫힘, 웹 탭 분할에서도 안 가려짐. 오늘 요약 세로축 글자 없음. 기존 mermaid·표·수식 정상. line 차트 범례 정상.
- 업데이트 소식 [쉬운 말로 요약] 한국어 요약 나옴. typecheck, scripts/rich-charts.test.mjs 21개 통과.

## 못 본 것
- docs/UNVERIFIED.md "답변 안 차트" 줄. Fable 전용 한도가 실제로 꽉 찬 상태에서의 요약은 시험 PC 에서 구분 못 함.

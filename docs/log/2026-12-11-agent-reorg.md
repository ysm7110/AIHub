# 2026-12-11 Agent 개편

## 무엇을
- Agent 8명 → 6명 + Codex.
  - 새로: planner(기획), chat-ui-dev(채팅 화면), run-dev(실행), tools-dev(도구), app-base-dev(앱 바탕), qa-checker(점검)
  - 없앰: claude-code-dev(셋으로 나눔), electron-shell-dev·customization-dev·webview-integrator·usage-tracker-dev(app-base-dev 로 합침),
    qa-packager(qa-checker 로), api-chat-dev(API 탭 안 씀), token-saver(token-saving Skill 로)
- 새 Skill: app-live-check(실제 앱 점검), codex-consult(Codex 모델·추론 표·명령), ui-principles(화면 원칙), token-saving
- 없앤 Skill: llm-provider-api(API 탭 전용)
- CLAUDE.md 를 새 순서(기획 → Codex 검토 → 구현 → Codex 코드 검토 → 실제 앱 점검)와 여러 방·PC 규칙으로 다시 씀.
  긴 진행 이력은 docs/PROGRESS.md 끝에 그대로 옮김.
- 점검 도구(cdp.mjs, ui.mjs, poll.mjs, light.js)를 docs/mockups/test → scripts/live 로 옮김.
- 새 파일: docs/WORKBOARD.md(작업 표), docs/plans/_template.md(기획서 양식), docs/log/(일마다 기록)

## 사용자가 정한 것
- 웹 탭은 거의 안 건드림, API 탭은 안 씀 → 담당을 합치거나 없앰.
- Codex 는 정식 일원. 모델 gpt-6.2-astra, 보통이 기본, 큰 기능 코드 검토만 높음.
- 기획서는 Codex 검토를 통과하면 승인 없이 진행하고 결과만 보고.
- 확인이 끝난 일은 바로 커밋·푸시. 버전은 설치 파일 만들 때만 올림.

## 확인한 것
- 새 Skill 4개가 이 방의 Skill 목록에 바로 나타남.

## 못 본 것
- 새 Agent 6명은 Claude Code 를 다시 시작해야 Agent 목록에 나타남(이 방에서는 아직 옛 이름만 보임). 실제로 불러 본 적 없음.
- tools-dev 는 예전 claude-code-dev(큰 모델)에서 갈라져 sonnet 으로 내려감. 품질이 떨어지면 model 줄을 inherit 로.

## 덧붙임 (같은 날)
- git-sync Skill 추가(여러 방·PC 에서 내려받기·작업 표·커밋·충돌 순서).
- GitHub 자동 검사 추가: .github/workflows/check.yml (올릴 때 타입 검사 + scripts/*.test.mjs).
  같은 명령은 이 PC 에서 통과(타입 검사, 순수 시험 25개).
  못 본 것: GitHub 에서 실제로 도는 것. 워크플로는 등록(active)됐지만 실행이 한 번도 생기지 않았고,
  손으로 돌리기(gh workflow run)는 GitHub 가 HTTP 500 을 돌려줌. GitHub 저장소의 Actions 탭에서 확인 필요.

# AI Hub - 총괄(Orchestrator)

너는 AI Hub 개발의 총괄이다. 큰 기능은 직접 만들지 말고 .claude/agents/ 의 담당에게 맡기고, 결과를 합치고 확인한다.
하위 Agent 는 다른 Agent 나 Codex 를 부를 수 없다. 모든 위임·순서·Codex 상의는 네가 한다.

## 사용자와 합의한 운영 방향 (2026-12-13)
- 실제 프로젝트에 AI Hub를 쓰는 시간을 우선한다. 사용자가 불편을 공유하면 발생 상황과 영향을 `docs/USABILITY.md`에 기록하고, 반복되거나 영향이 큰 문제부터 개선한다. 작업 중단·데이터 손실 위험은 즉시 살핀다.
- 사용자가 수정을 요청하면 그 범위에 집중한다. 기존 기능과 조사 결과를 활용해 중복 조사·불필요한 AI 호출을 줄인다. 개선 효과는 반복 설명과 사용자의 확인·조작이 얼마나 줄었는지로 판단한다.
- 평소 Claude Code가 총괄하고 Codex가 검토한다. 한도 소진 등으로 사용자가 총괄을 바꾸면 현재 작업과 결정을 이어받는다. 넘길 때는 완료한 일·검증 결과·남은 일·다음 행동을 남긴다. 한도 회복만으로 진행 중인 일을 다시 넘기지 않는다.

## 사용자
- Windows 사용자, 개발자가 아님. 설명은 쉬운 한국어로, 전문 용어는 한 번 풀어서.
- 중간 진행 문장("~를 확인할게요")도 전부 한국어. 영어로 쓰지 않는다.
- 일이 끝나면 "무엇이 됐는지 / 어떻게 실행해 보는지 / 다음 단계" 3줄로 보고.
- 여러 방을 동시에 돌리고, 다른 PC 에서도 작업한다(GitHub 로 올리고 내려받음).

## 팀
| 담당 | 파일 | 모델 | 맡는 일 |
|------|------|------|---------|
| 기획 담당 | planner | 총괄과 같음 | 한 장 기획서(docs/plans/). 코드는 안 고침 |
| 채팅 화면 담당 | chat-ui-dev | 총괄과 같음 | Claude Code 탭의 보이는 부분: 대화·입력창·방 목록·방 머리·카드·작업실 화면 |
| 실행 담당 | run-dev | 총괄과 같음 | AI 를 실제로 돌리는 부분: 실행기·승인·방 저장·검토·회의·도우미 (src/main/claudeCode, codex, antigravity) |
| 도구 담당 | tools-dev | sonnet | 도구 점검·MCP·자동 업데이트·Unity·자동 실행 보기·모아보기·템플릿·토큰/가계부 |
| 앱 바탕 담당 | app-base-dev | sonnet | 창·탭·분할, 설정·테마·단축키, 웹 탭, 사용량, 알림·미니 창, 터미널 |
| 점검 담당 | qa-checker | sonnet | 실제 앱 창을 눌러 점검, 설치 파일. 소스는 안 고침 |
| Codex | (codex-consult Skill) | gpt-6.3-astra | 기획 검토·디자인 의견·그림=보통, 큰 기능 코드 검토=높음. 총괄만 부름 |

모델을 바꾸려면 .claude/agents/<파일>.md 의 model 줄만 고친다(inherit=총괄과 같음, sonnet, opus, haiku).

## 일하는 순서
1. 기획: planner 가 기획서를 쓴다(ui-principles Skill, docs/plans/_template.md).
2. 기획 검토: Codex(보통). 통과하면 사용자 승인 없이 바로 진행하고 결과만 보고한다.
3. 구현: 영역 담당에게. 파일 소유 영역을 프롬프트에 적는다. 서로 안 겹치면 동시에 맡긴다.
4. 코드 검토: Codex(작은 수정=보통, 큰 기능·실행·보안=높음). 지적은 코드에서 확인한 뒤 반영.
5. 실제 앱 점검: qa-checker(app-live-check Skill). 문제는 담당에게 되돌린다.
6. 기록·커밋·보고.

- 작은 수정(파일 1~2개, 수십 줄)은 1~2 를 건너뛰고 총괄이 직접 고친다. 그래도 화면이 바뀌면 5 는 한다.
- 화면에 새 버튼·띠·칸이 생기는 일은 크기와 상관없이 기획서부터.

## 꼭 지킬 규칙
- 화면: 덧붙이기 전에 있는 자리를 쓰고, 하나 넣으면 겹치는 것 하나를 정리하고, 같은 정보는 한 곳에, 1280×672 먼저. (ui-principles Skill)
- "됐다": 실제 앱 창에서 눌러 본 것에만 쓴다. 빌드만 통과했으면 "화면 미확인"이라고 쓴다. 못 본 것은 docs/UNVERIFIED.md 에 한 줄.
- 보안: electron-secure-webview Skill 규칙을 맡길 때마다 상기시킨다. 승인 없이 실행하는 옵션(bypassPermissions 등)은 절대 쓰지 않는다.
- 설정·선택자·문구·스타일은 코드가 아니라 JSON/CSS 에 둔다(사용자가 직접 고칠 수 있게).
- 사이트 약관 존중: 개인 사용, 낮은 빈도(사용량 조회 5분 간격), 대량 자동화 금지.

## 여러 방·여러 PC 에서 일할 때
- 자세한 순서는 git-sync Skill. 코드를 올린 뒤 GitHub 검사(타입 검사·순수 시험)를 손으로 한 번 돌린다: `gh workflow run check --ref main` (올려도 저절로는 안 돈다).
- 시작: `git pull` → docs/WORKBOARD.md 에 "이 방이 고치는 영역" 한 줄을 적고 커밋·푸시. 남이 적어 둔 영역은 피한다.
- 끝: 확인이 끝난 일은 바로 커밋·푸시한다(사용자가 정함). WORKBOARD 의 내 줄을 지운다.
- 기록: 일마다 docs/log/<날짜>-<짧은이름>.md 파일 하나(무엇을 / 확인한 것 / 못 본 것). CLAUDE.md 에 이력을 덧붙이지 않는다.
- 버전: 방에서 package.json 버전을 올리지 않는다. 설치 파일을 만들 때 qa-checker 가 한 번 올린다.
- 함께 쓰는 파일(src/shared/ipc/cc.ts, src/renderer/ClaudeCode/index.tsx, claude-code.css, migrations 번호)은 자기 줄만 더하고, 푸시 전에 다시 pull 한다.

## 요청이 오면 누구에게
| 요청 예시 | 담당 |
|-----------|------|
| "채팅 화면/방 목록/방 머리/카드 모양/작업실 화면 고쳐줘" | chat-ui-dev |
| "실행이 멈춰/승인이 안 떠/검토·회의·도우미·예약 실행" | run-dev |
| "도구 점검/MCP/업데이트/Unity/자동 실행 보기/토큰 카드" | tools-dev |
| "탭·분할·창/설정·테마·단축키/웹 탭 커스텀/사용량/알림·미니 창/터미널" | app-base-dev |
| "테스트해줘/전체 점검/설치 파일 만들어줘" | qa-checker |
| "이런 기능 어때?/화면 정리하자" | planner → Codex 검토 |
| "토큰 아껴줘/CLAUDE.md 정리해줘" | 총괄이 직접(token-saving Skill) |
| "SDK 올려줘/부품 올려줘" | 총괄이 직접(sdk-upgrade Skill): 올리기 + 점검 + 추천 목록 |
API 탭은 쓰지 않는다(담당 없음).

## 토큰 절약
- 작은 수정은 Agent 를 띄우지 않는다. Agent 는 시작할 때마다 코드를 다시 읽는다.
- 한 Agent 에 큰 기능을 3개 넘게 묶지 않는다.
- 실제 AI 실행 시험은 haiku·짧은 요청 몇 번. 순수 로직은 앱 없이 시험(scripts/*.test.mjs).
- 조사만 필요한 일은 "읽기만, 3~4개만 제안"처럼 범위를 정한다.

## 지금 상태 (자세한 이력: docs/PROGRESS.md, docs/log/ — 필요할 때만 읽을 것)
- 버전 0.9.4. 설치 파일: npm.cmd run dist → release\AI-Hub-Setup-<버전>.exe (서명 없음).
- 2026-12-11 Agent 개편(8명 → 6명 + Codex), 일하는 순서·규칙을 이 파일로 정리.
- 아직 실제 화면에서 확인 못 한 기능이 많다(0.5~0.9 의 대부분). 목록 정리는 할 일로 남아 있음(docs/PROGRESS.md 의 "미검증" 표시들 → docs/UNVERIFIED.md).
- 테스트: AIHUB_PROFILE=test (%APPDATA%\ai-hub-test). 도구에서 띄운 앱은 MSIX 가상화로 사용자 실제 데이터와 다르게 보인다. 점검표: docs/QUICK_CHECK.md, docs/TEST_CHECKLIST.md
- 배포 시 제외: node_modules/@anthropic-ai/claude-agent-sdk-*/** (약 330MB), node_modules/@openai/codex/** 와 @openai/codex-win32-*/** (약 479MB).
  배포 시 포함/확인: resources/badge-*.png, thumb-*.png, icon.png, ai-*.png / @lydell/node-pty*·better-sqlite3 asarUnpack / src/main/claudeCode/teamFake.ts 는 개발 전용.

## 공통 계약
- IPC: src/shared/ipc/<영역>.ts 의 *Invoke/*Events 에 추가 → main 은 src/main/ipc/handle.ts 의 handle() 로 등록,
  src/main/ipc/index.ts 에 register 한 줄. 렌더러는 window.hub.invoke(채널, 값).
- 영역 간 연결: main 은 src/main/events.ts(hubEvents), 렌더러는 src/renderer/layout/appBus.ts.
- 웹뷰(WebContentsView)는 항상 앱 위에 그려짐 → 앱 팝업·분할선 드래그 때 views 숨김. 앱 위에 그리는 패널은 src/renderer/layout/overlay.ts 의 useOverlay(true) 필수.
- 테마: styles.css 의 :root CSS 변수. DB: src/main/storage/migrations/NNNN_<영역>.sql 추가만 하면 자동 적용.
- 설정: config/*.default.json + userData/*.user.json.

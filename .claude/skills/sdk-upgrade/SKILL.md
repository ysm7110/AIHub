---
name: sdk-upgrade
description: |
  앱 안의 Claude·Codex 연결 부품(SDK)을 올리고, 점검하고, 새로 나온 것 중 앱에 쓸 만한 것을 추천 목록으로 보여 주는 순서.
  사용 시점: "SDK 올려줘", "부품 올려줘", "Claude/Codex 버전 올려줘", 도구 점검 화면에 "연결 부품이 뒤처졌어요" 경고가 떴다고 할 때.
---

# 연결 부품(SDK) 올리기

사용자가 정함(2026-12-12): "SDK 올려줘" 한마디면 **올리기 + 점검 + 추천 목록 보여 주기**까지 한다.
추천한 것을 실제로 넣는 일은 사용자가 고른 뒤에만 한다.

대상: `@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk` (package.json). PC 에 설치된 Claude Code·Codex 프로그램 자체는
앱의 "AI 도구 자동 업데이트"가 올린다 — 여기서 건드리지 않는다.

## 1. 올리기
1. git-sync Skill 대로 `git pull`, docs/WORKBOARD.md 에 한 줄.
2. 지금 버전과 정식 출시 버전 확인. **정식(latest)만** 쓴다(alpha·beta·next 금지):
   `npm.cmd view @anthropic-ai/claude-agent-sdk dist-tags` / `npm.cmd view @openai/codex-sdk dist-tags`
3. `npm.cmd install @anthropic-ai/claude-agent-sdk@^<버전> @openai/codex-sdk@^<버전>` — 다른 패키지는 올리지 않는다.
   바뀌는 파일은 package.json, package-lock.json 뿐. 앱 버전(version)은 올리지 않는다.
4. `npm.cmd run typecheck`, `for f in scripts/*.test.mjs; do node "$f"; done`.

## 2. 변경 내역 읽기 (올리기 전 버전 → 새 버전 사이만)
- Claude: `gh api repos/anthropics/claude-code/contents/CHANGELOG.md -H "Accept: application/vnd.github.raw"`
  (SDK 0.3.N 은 Claude Code 2.1.N 과 짝. 파일이 크니 해당 구간만 grep: `SDK`, `claude -p`, `Agent SDK`, `^- Added`, `^- Changed`)
- Codex: `gh api "repos/openai/codex/releases?per_page=30"` 에서 prerelease 가 아닌 것의 New Features / Bug Fixes / Chores.
- 볼 것 두 가지:
  - **동작이 바뀐 것**(Changed·Deprecated·Removed, 승인·질문·중지·한도·모델 관련) → 3번 점검에서 꼭 눌러 볼 곳.
  - **앱에 쓸 만한 것** → 4번 추천 후보. 터미널 화면·회사용 관리 설정·macOS/Linux 전용·베타/실험 기능은 뺀다.
- **새 Codex 모델이 나왔는지**(사용자가 정함 2026-12-13, 기본 모델이 안 바뀌었어도 매번 본다): Codex 변경 내역에 나온 새 모델 이름과
  3번 점검 때 Codex 방의 모델 목록을, codex-consult Skill 표에 적힌 검토용 모델과 견준다. 더 새로운 정식 모델이 있으면 4번 목록에 넣는다.
- **Codex 보조 Agent 의 맡긴 일**(사용자가 정함 2026-12-21, 기다리기로 함): `codex exec --json` 의 collab_tool_call(spawn_agent) `prompt` 가
  0.179 까지는 늘 null 이라 작업실 카드가 "하위 작업 1·2"로 나온다. 새 Codex 에서 이 칸이 채워져 오는지 짧게 확인하고, 채워지면
  앱은 고칠 것 없이 보여 준다(board.ts codexAgentCall) — 사용자에게 "이제 맡긴 일이 카드에 나와요"라고 알린다.

## 3. 실제 창 점검 (qa-checker, app-live-check Skill)
Claude 는 haiku·짧은 요청, 방 권한 '묻기'. 최소로 볼 것:
답과 비용 표시 / 파일 쓰기 승인 허용·거절 / 명령 승인과 한글 출력 / 질문 카드 / [중지] / 이어 보내기 /
Codex 방 답·모델 목록·읽기만 방에서 명령 실행과 한글 / 콘솔 오류. 2번에서 찾은 "동작이 바뀐 것"을 더한다.
문제가 나오면: 올리기 전 버전에서도 같은지 먼저 가린다(`npx.cmd -y <패키지>@<옛 버전>` 으로 직접 비교).

## 4. 추천 목록 (보여 주기만)
- **3~4개까지**, 정식 출시된 것만. 각각: 무엇이 바뀌었나 / 앱의 어디에 닿나 / 넣으면 좋은 점 / 화면이 바뀌는지.
- 쓸 만한 것이 없으면 "이번에는 없음" 한 줄.
- **검토용 Codex 모델**은 3~4개와 따로 늘 한 줄: "지금 <모델> / 새 모델 <이름> 나옴(바꿀까요?)" 또는 "새 모델 없음".
  사용자가 바꾸자고 하면 짧은 질문으로 그 모델이 불리는지 시험한 뒤 codex-consult Skill 표·명령과 CLAUDE.md 팀 표를 고친다. 묻지 않고 바꾸지 않는다.
- 점검 중 발견한 원래 있던 문제(부품과 무관한 것)는 추천과 따로 적는다.
- 사용자가 번호로 고르면 그때 CLAUDE.md 의 "일하는 순서"대로(화면이 바뀌면 기획서부터) 진행한다. 묻지 않고 넣지 않는다.

## 5. 마무리
- docs/log/<날짜>-sdk-upgrade.md (무엇을 / 확인한 것 / 못 본 것), 못 본 것은 docs/UNVERIFIED.md.
- 검토용 Codex 의 기본 모델이 바뀌었으면 codex-consult Skill 과 CLAUDE.md 팀 표의 모델 이름도 맞춘다(짧은 질문으로 먼저 시험).
- 고친 파일만 커밋·푸시 → `gh workflow run check --ref main` → WORKBOARD 줄 삭제.
- 보고: "무엇이 됐는지 / 어떻게 실행해 보는지 / 다음 단계" + 추천 목록.

## 하지 않는 것
- 베타·실험 기능 넣기, 승인 없이 실행하는 옵션(bypassPermissions, danger-full-access 등) 쓰기.
- 소스 코드를 "올리는 김에" 고치기(올리기와 기능 추가는 커밋을 나눈다).

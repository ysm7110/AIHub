---
name: git-sync
description: |
  여러 방·여러 PC 가 같은 저장소(GitHub)에서 일할 때 내려받기·작업 표·커밋·올리기·충돌 처리 순서.
  사용 시점: 일을 시작할 때, 확인이 끝나 커밋·푸시할 때, push 가 거절되거나 충돌이 났을 때, 다른 PC 에서 이어서 할 때.
---

# 여러 방·여러 PC 에서 같이 일하기

저장소: origin(GitHub, 비공개), 브랜치는 main 하나. 사용자가 "확인이 끝난 일은 바로 커밋"으로 정했다.

## 시작할 때
1. `git status --short` 로 남은 변경이 있는지 본다. 내 것이 아닌 변경이 있으면 건드리지 않고 사용자에게 알린다.
2. `git pull --ff-only`
3. docs/WORKBOARD.md 를 읽는다. 남이 적어 둔 영역과 겹치면 그 영역은 피하거나 사용자에게 묻는다.
4. 내 줄을 적고 그 파일만 커밋·푸시한다.

## 커밋할 때
- 확인이 끝난 일만. 무엇을 확인했는지(실제 앱/순수 시험/빌드만)를 docs/log/<날짜>-<이름>.md 에 적어 함께 커밋한다.
- `git add -A` 로 통째로 넣지 않는다. 내가 고친 파일만 이름을 적어 넣는다(다른 방의 변경이 섞이지 않게).
- 넣으면 안 되는 것: .env, 인증 파일, .claude/settings.local.json, *.db, release/, out/, 캡처(scripts/live/out).
- 메시지: 첫 줄에 무엇을 했는지 한국어 한 줄. 버전 번호는 적지 않는다(버전은 설치 파일 만들 때만 올린다).
- 끝에 CLAUDE.md·시스템이 정한 서명 줄을 붙인다.

## 올릴 때
1. `git pull --rebase` (다른 방이 먼저 올렸을 수 있다)
2. 충돌이 없으면 `npm.cmd run typecheck` 를 한 번 더 돌린 뒤 `git push`
3. WORKBOARD 의 내 줄을 지워 함께 올린다.
4. 올린 뒤 GitHub 자동 검사를 손으로 한 번 돌린다(올려도 저절로 안 도는 것을 2026-12-12 확인, 원인 미확인).
   코드(src, scripts, config)를 올렸을 때만: `gh workflow run check --ref main` → 잠시 뒤 `gh run list --limit 1` 로 run id 확인 →
   `gh run watch <id> --exit-status` (실패면 `gh run view <id> --log-failed`). 문서만 올렸으면 안 돌린다.

## 충돌이 났을 때
- 함께 쓰는 파일(src/shared/ipc/cc.ts, src/renderer/ClaudeCode/index.tsx, claude-code.css, config/*.json)은 대개 "양쪽 줄을 다 살린다"가 답이다.
- 마이그레이션 번호가 겹치면 내 것을 다음 번호로 바꾼다(이미 올라간 남의 파일은 고치지 않는다).
- package.json 버전 줄이 겹치면 원격 것을 따른다.
- 뜻을 모르는 충돌은 추측으로 풀지 않는다. `git rebase --abort` 로 되돌리고 사용자에게 어느 방의 변경인지 묻는다.
- 금지: `git push --force`, `git reset --hard`, 남의 커밋 되돌리기. 필요해 보이면 먼저 사용자에게 설명하고 확인받는다.

## 다른 PC 에서 이어갈 때
- `git pull` 뒤 package-lock.json 이 바뀌었으면 `npm.cmd install`.
- 앱 데이터(%APPDATA%\ai-hub), userData 의 *.user.json 은 PC 마다 따로다. 저장소로 옮겨지지 않는다.

---
name: windows-packaging
description: |
  electron-builder로 Windows 설치 파일을 만들고 시작 시 실행, 아이콘을 설정하는 방법.
  사용 시점: 설치 파일 빌드, 아이콘·앱 이름 변경, 설치 오류 해결 시.
---

## 설정 파일: electron-builder.yml (package.json 에는 "build" 키를 두지 않는다 - 둘 다 있으면 혼란)
- appId `com.personal.aihub` = src/main/index.ts 의 setAppUserModelId 와 같아야 함 (알림 버튼 동작)
- productName `AI Hub`, 결과물 `release\AI-Hub-Setup-<버전>.exe` (release/ 는 .gitignore 에 있음)
- NSIS: oneClick false, perMachine false(관리자 권한 불필요), 설치 폴더 변경 가능, 바탕화면/시작 메뉴 바로가기,
  runAfterFinish, deleteAppDataOnUninstall false (%APPDATA%\ai-hub 유지), 한국어(1042)
- 아이콘: resources/icon.png (256x256) -> electron-builder 가 .ico 로 변환. 트레이/창/알림도 같은 파일(?asset, asar 안 resources/)
- 서명 없음 (개인용)

## 명령 (Windows: 항상 npm.cmd)
- `npm.cmd run dist`      : build(타입검사 포함) + 설치 파일
- `dist`·`dist:team` 은 성공한 뒤 `scripts/clean-installers.mjs` 로 그 폴더의 옛 AI-Hub-Setup 파일을 지운다(최신 3개 버전과 방금 만든 버전은 남김, 개수는 scripts/clean-installers.json). 미리 보기: `node scripts/clean-installers.mjs release --dry`
- `npm.cmd run dist:dir`  : 설치 없이 release\win-unpacked\AI Hub.exe 만 만든다 (빠른 테스트)

## 팀원용 설치 파일 (사용자용과 섞지 않는다)
- `npm.cmd run dist` = 사용자 PC 용(소스 폴더에서 업데이트). 팀원에게 보내지 않는다.
- `npm.cmd run dist:team` = 팀원용 → `release\team\AI-Hub-Setup-<버전>.exe`. 새 버전 알림 + 내려받기 페이지 방식이 빌드에 고정된다. 설정은 electron-builder.team.yml(기본 설정을 이어 씀), 배포 저장소는 scripts/release-repo.json.
- 순서: 버전 올리기·커밋 → dist:team → `npm.cmd run release:check` 통과 → 바뀐 점을 사용자에게 보여 줌 → 사용자가 "올려"라고 한 뒤에만 공개 저장소에 올린다. 설명 틀: docs/release-notes-template.md
- 자동 올리기: 바뀐 점을 `release\team\changes-<버전>.txt`("- " 줄 1~5개)에 쓰고 `npm.cmd run release:publish`(미리보기 + 확인값) → 미리보기를 사용자에게 보여 주고 "올려"를 받음 → `npm.cmd run release:publish -- --confirm=<확인값>`. gh 로그인(사용자 계정) 필요. 설치 파일 복사본을 검사·업로드 → 초안 대조(설명·파일 1개·크기·지문) → 공개 직전 최신 버전 재확인 → 공개·최신 지정 → 로그인 없이 다시 확인까지 한다. 중간에 멈춘 초안이 있으면 GitHub 화면에서 지우고 다시.
- AIHUB_RELEASE_REPO=owner/repo 는 시험용 빌드에만 쓴다(release:check 가 막는다).
- dist:team 뒤에는 out/ 이 팀원용으로 남는다. `npm.cmd run build` 로 되돌린다.

## 설치 파일에서 뺀 것 (files 의 ! 패턴)
앱은 사용자 PC 의 claude.exe / codex.exe 를 직접 실행한다(pathToClaudeCodeExecutable, codexPathOverride). 번들 복사본은 안 씀.
- node_modules/@anthropic-ai/claude-agent-sdk-*/**  (~331 MB claude.exe; SDK JS 자체는 남김)
- node_modules/@openai/codex/** , @openai/codex-{win32,linux,darwin}-*/**  (~479 MB; @openai/codex-sdk 는 남김!)
- 다른 OS 의 node-pty, 렌더러에 이미 번들된 @codemirror/@lezer/codemirror/@xterm, *.map, *.d.ts, *.md, test 폴더
## asarUnpack (asar 안에서는 .node/.exe/.dll 을 못 읽음)
better-sqlite3, @lydell/node-pty, @lydell/node-pty-win32-x64, resources/ (알림 아이콘 등 경로 문자열로 읽는 파일)
- main 번들에서 external 인 패키지(better-sqlite3, node-pty)는 electron.vite.config.ts 와 항상 같이 관리

## 시작 시 실행
app.setLoginItemSettings({ openAtLogin: settings.startup }) - app.isPackaged 일 때만 (src/main/custom/index.ts)

## 안내 사항
- 코드 서명이 없으므로 처음 실행 시 SmartScreen "Windows의 PC 보호" 경고 -> "추가 정보 > 실행"
- 빌드 중 winCodeSign 압축 해제에서 "Cannot create symbolic link" 오류가 나면: Windows 설정 > 개발자용 > 개발자 모드 켜기, 또는 관리자 터미널에서 다시 실행
- 사용자 데이터(%APPDATA%\ai-hub)는 제거해도 남음 (로그인·설정 보존)
- 설치·실행·제거 시험: 설치 -> 실행 -> 로그인 유지 확인 -> 설정에서 '시작 시 실행' -> 앱 닫고 재실행 -> 제거 -> 데이터 폴더 남는지

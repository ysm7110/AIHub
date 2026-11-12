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
- `npm.cmd run dist:dir`  : 설치 없이 release\win-unpacked\AI Hub.exe 만 만든다 (빠른 테스트)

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

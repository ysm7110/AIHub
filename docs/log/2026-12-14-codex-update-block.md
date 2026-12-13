# Codex 업데이트가 "실행 중인 프로그램 2개"로 막히던 것 (2026-12-14)

사용자 말: "실행 중인 프로그램이 2개 있어요 (터미널·도우미 포함). 끝난 뒤 다시 눌러 주세요. 이렇게 떠서 코덱스 업데이트가 안돼"

## 원인
- 업데이트 전 확인이 PC 전체의 codex.exe 를 이름만으로 셌다(tasklist).
- 2개의 정체: Codex 데스크톱 앱의 백그라운드 프로그램 `~/.codex/packages/app-server-daemon/releases/0.177.4-…/bin/codex.exe`
  (app-server, pid-update-loop). npm 전역 설치본(`%APPDATA%\npm\node_modules\@openai\codex`)과 다른 복사본이라 npm 설치를 막지 않는데도 늘 돌아서 업데이트가 영영 막혔다.

## 무엇을
- src/main/claudeCode/toolUpdate.ts `codexProcesses`: PowerShell `Get-CimInstance Win32_Process` 로 실행 파일 경로를 읽어
  `npm root -g` 안(\@openai\ 아래, junction 이면 실제 경로도)에서 실행된 것만 센다. 경로를 못 읽은 프로세스는 센다(안전 쪽).
  조회가 조용히 실패하면(끝 표시 'AIHUB-END' 없음) 예전 방식(tasklist, 이름만)으로.
- src/main/claudeCode/toolUpdateCore.ts `countNpmCodex` (순수 함수).

## Codex 코드 검토 (docs/log/2026-12-14-codex-update-block.codex*.txt)
- gpt-6.3-astra 는 이 계정(ChatGPT 로그인)에서 "지원 안 함" 오류 → 기본 모델(gpt-6-luna, medium)로 검토. codex-consult Skill 의 모델 표 확인 필요.
- "고치면 통과": 조용한 조회 실패를 0개로 보는 문제 → 끝 표시로 고침. junction 경로 → 실제 경로도 비교. node.exe 로 도는 codex.js 는 파일을 잠그지 않아 그대로.

## 확인한 것
- 이 PC 실제 프로세스로 같은 명령 실행: 데몬 2개 → 0개, 끝 표시 정상. npm 안 경로·빈 경로 2개 + 다른 곳 1개 → 2개. 타입 검사 통과.

## 못 본 것
- 앱 화면에서 [지금 업데이트]를 눌러 실제 Codex 설치가 끝까지 되는 것(docs/UNVERIFIED.md).

## 2차 Codex 검토 반영
- npm 설치 위치를 앱 실행 중 바꿀 수 있어 `npm root -g` 를 기억하지 않고 매번 묻는다.
- 실행 중 프로그램 경로도 실제 위치(연결 폴더 풀기)로 바꿔, npm 폴더의 적힌 경로·실제 경로 둘 다와 비교한다.
- docs/USABILITY.md 의 같은 날 줄을 실제 원인(데스크톱 배경 프로그램 2개)과 고친 내용으로 바꿨다(앞선 추정 "앱이 잠깐 켜는 조회"는 남은 경우로 적음).

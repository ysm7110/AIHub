# 2026-12-21 agy 로그인 오류 · Antigravity 업데이트 표시

## 무엇을
- 원인: agy 1.5.25 에는 `login` 하위 명령이 없어 로그인 창에서 "unexpected argument 'login'". 앱은 "Antigravity 는 스스로 업데이트한다"고 가정해 최신 버전을 안 봤는데 실제로는 스스로 안 올라갔음.
- 이 PC agy 를 `agy update` 로 1.5.25 → 1.6.1.
- 로그인 창(setupCore.ts): agy 의 --help 에 login 이 없으면 먼저 `agy update`. 실패(종료 코드 또는 여전히 login 없음)면 멈추고 안내.
- 도구 업데이트(toolUpdate.ts 등): 공식 manifest(설치 스크립트가 쓰는 주소, 고정 https, version 만 읽음)로 최신 버전 확인 → "새 버전 있음"과 [지금 업데이트](`agy update`, exe.ts 의 spawn 정보로 shell 없이). 업데이트 중엔 toolGate 잠금으로 Antigravity 방·도우미·시험 시작을 막음. 자동 설치는 안 함(auto = 버전 바뀌면 소식).
- 코드 검토: Codex 로그인 만료(token_revoked)로 독립 Agent 검토로 대신. 지적 5개(.cmd 실행, 실행 잠금, 이중 실행, 로그인 창 업데이트 실패, 이미 최신일 때 상태) 모두 코드에서 확인 후 반영.

## 확인한 것
- 시험: cli-setup 26개, tool-update-agy, typecheck 통과.
- 로그인 창 스크립트를 가짜 옛 agy 로 실제 PowerShell 실행: 업데이트 실패 → 멈춤, 성공 → 로그인 진행.
- 실제 앱(시험 프로필, 1280×672): Antigravity 카드 "지금 1.6.1 · 최신", 꺼짐 상태, 상태를 1.5.25 로 바꾼 뒤 "새 버전 1.6.1 있음"·[지금 업데이트]·확인창(`agy update`)·눌러서 최신으로 복귀.

## 못 본 것
- 실제로 새 버전이 나온 상황에서 [지금 업데이트]로 내려받기.
- 앱의 로그인 버튼으로 옛 agy 를 실제 업데이트하는 흐름(가짜 agy 로만 확인).
- 도우미가 별도 프로세스로 띄우는 agy 는 업데이트 도중 새 시작을 막지 못함(시작 시점에 도는 agy.exe 수로만 막음).

## 추가(14:40): 업데이트 뒤에도 카드가 "지금 1.5.25"
- 원인: 카드의 지금 버전은 하루 한 번 확인 때만 저장되고, 화면을 열 때 다시 읽는 refreshCurrent 가 claude·codex 만 봤음.
- 고침: refreshCurrent 에 Antigravity 추가(켜져 있을 때만, 로컬 --version 만).
- 확인: 시험 프로필에서 상태를 1.5.25 로 두고 화면만 열어 5초 안에 "지금 1.6.1 · 최신", 마지막 확인 시각은 그대로.

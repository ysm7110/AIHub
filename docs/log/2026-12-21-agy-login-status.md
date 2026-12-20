# Antigravity 로그인 상태도 공식 명령으로 (2026-12-21)

## 무엇을
- 설정 > 서비스의 Antigravity 줄이 Claude·Codex 처럼 `agy login --status`(0=로그인됨, 1+"not signed in"=로그인 필요, 그 밖=확인 못 함)로 로그인 상태를 읽음. 준비됨이면 버튼 없음(전에는 늘 [로그인 창 열기]).
- 약관: 앱이 로그인 파일을 읽지 않고 공식 프로그램을 그대로 부르는 것(agy -p 실행과 같은 범위). 출력은 판단에만 쓰고 저장·표시 안 함.
- 파일: src/main/cliSetup/setupCore.ts(statusArgs, agyLogin, foundStatus), setup.ts(loginOf), SettingsPanel.tsx(ready 버튼 제거), scripts/cli-setup.test.mjs.

## 확인한 것
- agy 1.6.1 에서 명령 출력 모양(로그인됨 exit 0 / 빈 홈 exit 1 "not signed in").
- 빌드, scripts/*.test.mjs 전부. 실제 앱: 세 줄 모두 "준비됨", 버튼 없음.

## 못 본 것
- 로그인 안 된 Antigravity 의 "로그인 필요" 화면(순수 시험만).

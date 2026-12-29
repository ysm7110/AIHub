---
name: app-live-check
description: |
  시험용 프로필로 AI Hub 를 띄워 실제 창을 누르고 캡처해 점검하는 방법(원격 조작 포트 + scripts/live 도구).
  사용 시점: 기능을 만든 뒤 화면 확인, "테스트해줘", 미검증 항목 확인, 화면 버그를 다시 일으켜 볼 때.
---

# 실제 앱 점검

빌드 통과는 "됐다"가 아니다. 아래 방법으로 실제 창을 눌러 본 것만 "확인됨"이라고 쓴다.

## 1. 띄우기 (프로젝트 폴더에서, Bash)
```
npm.cmd run build
AIHUB_PROFILE=test ./node_modules/.bin/electron.cmd . --remote-debugging-port=9333
```
- 두 번째 줄은 백그라운드로 실행한다. 나중에 앱을 끄면 "exit 127" 알림이 오는데 정상이다.
- AIHUB_PROFILE=test 는 %APPDATA%\ai-hub-test 를 쓴다. 사용자의 실제 프로필(%APPDATA%\ai-hub)은 절대 쓰지 않는다.
- 도구에서 띄운 앱은 MSIX 가상화 때문에 사용자의 실제 데이터와 다르게 보인다. 사용자 데이터로만 볼 수 있는 것은 "사용자 확인 필요"로 적는다.

## 2. 조종하기 (scripts/live 폴더 안에서 실행 — ui.mjs·poll.mjs 가 옆의 cdp.mjs 를 부른다)
```
node cdp.mjs targets                      # 열린 창 목록
node cdp.mjs eval "<자바스크립트>"          # 창 안에서 실행하고 값 받기
node cdp.mjs evalfile <파일.js>            # 긴 스크립트는 파일로(Write 도구로 만든다. heredoc 은 깨진다)
node cdp.mjs shot <그림.png>               # 캡처
node cdp.mjs click <x> <y> | dbl <x> <y> | drag <x1> <y1> <x2> <y2> | key <Key> | type <글자>
node ui.mjs click "<css 선택자>" ["포함 글자"]   # 선택자·글자로 찾아 진짜 마우스 클릭
node ui.mjs rect  "<css 선택자>" ["포함 글자"]   # 위치·크기만
node poll.mjs <초> [캡처 접두어]            # 1초마다 작업실 스냅숏을 읽어 바뀔 때만 적기
node cdp.mjs evalfile light.js             # 밝은 테마로 바꾸기
```
- 창 크기: `node cdp.mjs eval "window.resizeTo(1280,672)"` (Browser.getWindowForTarget 은 Electron 에서 안 된다. 최소 폭 784).
- cdp.mjs 는 주소가 index.html 로 끝나는 본 창만 잡는다(#mini 알림 창, #quick 창 제외). 다른 창을 보려면 targets 로 확인.
- main 에 물어보기: `window.hub.invoke('cc:workroom', {})` 처럼 IPC 를 직접 부를 수 있다.
- 캡처는 Read 도구로 열어 눈으로 확인한다. 글자만 읽고 "보인다"고 하지 않는다.
- 캡처·일회용 스크립트는 scripts/live/out/ 에 둔다(.gitignore 됨). 다시 쓸 스크립트만 scripts/live/ 에 남긴다.
- 점검과 기록이 끝나면 **이번에 내가 만든** 캡처·일회용 파일을 이름으로 지운다. 처음부터 out/<일 이름>/ 폴더 하나에 모으면 쉽다. 다른 방이 만든 것과 누가 만들었는지 모르는 것은 두고, 문서가 가리키는 캡처도 둔다.

## 3. 꼭 볼 것
- 폭 약 1384 와 1280×672 두 가지, 밝은 테마
- 옆에 붙은 옛 화면(방 머리 줄, 방 목록, [⋯] 메뉴)이 밀리거나 잘리지 않는지
- 껐다 켠 뒤(기억할 것·기억하면 안 되는 것)
- 글자가 영어로 새지 않는지

## 4. 실제 AI 실행이 필요할 때
- haiku·짧은 요청 몇 번만. 시험 방의 작업 폴더는 %LOCALAPPDATA%\Temp\wr-test\ 아래에 매번 만들고 끝나면 지운다.
- 오류 상태는 없는 모델 이름을 가진 방으로 만들 수 있다. 허락 대기는 권한 'ask' 방에서 파일 쓰기를 시키면 된다.

## 5. 끄기 (PowerShell) — 시험용 앱만
```
Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
  Where-Object { $_.CommandLine -match 'remote-debugging-port=9333|ai-hub-test' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```
사용자가 쓰고 있는 AI Hub 는 건드리지 않는다.

## 6. 보고
| 항목 | 결과(확인됨/문제/못 봄) | 캡처 파일 |
못 본 것은 못 봤다고 쓰고 이유를 적는다.

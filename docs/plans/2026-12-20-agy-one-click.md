# Antigravity [설치하고 켜기] 기획서

- 날짜: 2026-12-20 / 쓴 이: planner / 상태: 초안
- 바뀌는 결정: 지금까지는 "설치·로그인은 사용자가 터미널에서 하고, 앱은 절대 실행하지 않는다"(NotFound.tsx 의 AgySteps 주석, exe.ts 머리 주석). 이번부터 **사용자가 누르고 약관을 확인했을 때만, 보이는 PowerShell 창에서 공식 설치 명령을 앱이 대신 띄운다.** 두 주석도 같이 고친다.

## 1. 누가 언제 쓰나
다른 PC 에서 AI Hub 를 처음 켜고 Antigravity 를 쓰려 할 때. 지금은 설치 명령 복사 → 로그인 → 설정 켜기 → 다시 찾기를 손으로 해야 한다(docs/USABILITY.md 2026-12-20).

## 2. 화면 어디에
새 띠·칸 없음. 이미 있는 두 자리를 **역할을 나눠** 쓴다.
- **설정 > 서비스 > Antigravity 칸**(SettingsPanel.tsx 의 `AntigravitySwitch`, 약관 창 `AgyConfirm`) = 켜는 곳. 꺼져 있으면 탭이 숨겨져 있어 새 PC 에서 들어갈 수 있는 곳은 여기뿐이다.
  - 꺼짐: 체크칸 대신 버튼 **[설치하고 켜기]** 하나 + 설명 한 줄.
  - 누르면 지금의 약관 창이 뜨고, 그 창의 단추 이름을 "켜기" → "설치하고 켜기"로 바꾼다.
  - 켜짐: 지금처럼 "Antigravity 사용" 체크칸(끄기 용도). 버전·찾음 여부는 여기 쓰지 않는다(도구 점검에 이미 있음).
- **Antigravity 탭의 못 찾음 화면**(NotFound.tsx, 켜졌는데 agy 가 없을 때만 보임) = 진행·실패를 보는 곳. 긴 AgySteps 대신 상태 한 줄 + **[설치 창 열기]**.

순서(추천): 약관 확인 → 바로 `antigravity.enabled=true` → 찾기. 이유: 켜기 전에는 `where agy` 조차 돌리지 않는 지금의 약속(exe.ts `agyAllowed`)을 지키면서 "이미 설치됨"을 알 수 있다.
- 찾았으면 창을 띄우지 않고 끝(설치 건너뜀).
- 못 찾았으면 설치 창을 띄운다. 탭이 나타나고 탭에 진행 상태가 보인다.

## 3. 대신 뺄 것 · 합칠 것
- AgySteps 의 3단계 설치 글을 뺀다. 남기는 것은 "이 PC 에 agy 가 없어요. [설치 창 열기]를 누르면 PowerShell 창에서 설치와 Google 로그인을 해요." 한 줄이다. 직접 경로 넣기 칸과 [다시 찾기]는 그대로 둔다(공통 부분).
- 설정 칸의 "꺼짐 체크칸 → 약관 → 켜기" 흐름을 [설치하고 켜기] 하나로 합친다. 따로 있던 켜기 길은 없앤다.
- SettingsPanel.tsx 에 박혀 있는 약관 글 `AGY_TERMS` 를 설정 파일로 옮긴다(아래 5).

## 4. 같은 정보가 두 곳에 나오지 않나
- 진행 상태(설치 창 열림·실패)는 못 찾음 화면에만 나온다. 설정 칸은 누른 직후 "설치 창을 열었어요. Antigravity 탭에서 이어져요." 한 줄을 잠깐 보여 줄 뿐이다.
- 버전은 도구 점검에만 나온다. 상태값은 main 한 곳에서 관리한다(CcStatus 에 `installing` 추가). 두 화면은 그 값을 보여 주기만 한다.

## 5. 1280×672 에서
설정 칸은 버튼 1개 + 한 줄이라 지금보다 짧아진다. 못 찾음 화면은 설치 글 3단계가 빠져 세로로 약 8줄 줄어든다. 672 높이에서도 스크롤 없이 보인다(추측: 지금 AgySteps 가 가장 긴 경우). 좁을 때 접히는 것은 없다. 방 머리 칩을 건드리지 않아 narrow.config.json 도 바꾸지 않는다.

## 상태와 끝 감지
| 상태 | 못 찾음 화면 문구 | 버튼 |
|---|---|---|
| 설치 전(켜짐·없음) | 이 PC 에 agy 가 없어요 | [설치 창 열기] |
| 설치 창 열림 | PowerShell 창에서 설치와 Google 로그인을 마친 뒤 그 창을 닫아 주세요 (내 답을 기다림 색) | [다시 찾기] |
| 찾음 | (못 찾음 화면이 사라지고 평소 탭) | - |
| 실패(창이 닫혔는데 없음) | 설치가 끝나지 않았어요. 창에 나온 오류를 확인해 주세요 (문제 생김 색) | [설치 창 다시 열기] |

- 끝 감지(추천): **창 닫힘을 감지하면 저절로 다시 찾고, [다시 찾기]도 남긴다.** 이유: 로그인 후 창을 열어 둔 채 돌아오는 경우가 있기 때문이다.
- 오류를 읽을 수 있게 창은 저절로 닫히지 않게 한다(`-NoExit`).
- 설치 창은 한 번에 하나만 연다. 열려 있는데 또 누르면 "이미 열려 있어요"만 보여 준다.

## 보안 (Codex 높음 검토 대상)
- IPC 는 `cc:agyInstall`(값 없음) 하나와, 창이 닫힐 때 알리는 이벤트 하나뿐이다. **렌더러는 명령·주소·경로를 넘기지 못한다.**
- main 이 켜짐(`agyAllowed`)을 다시 확인한다.
- 실행: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` 전체 경로를 쓴다. `shell:false` 와 인자 배열 `-NoLogo -NoProfile -NoExit -Command <고정 틀>` 로 띄운다.
- 보이는 창으로 띄운다(`windowsHide:false`). 숨김 실행과 `-WindowStyle Hidden` 은 쓰지 않는다.
- 고정 틀은 코드에 둔다: `irm '<주소>' | iex; & "$env:LOCALAPPDATA\agy\bin\agy.exe"`. 설정에서 바꿀 수 있는 것은 주소 하나뿐이다.
- 주소 검사: `^https://antigravity\.google/[A-Za-z0-9/._-]+\.ps1$` 만 받는다. 따옴표·공백·`;`·다른 호스트(`antigravity.google.evil.com` 포함)는 거부하고 창을 띄우지 않는다.
- 승인 없이 실행하는 옵션은 쓰지 않는다. `~/.gemini` 는 읽지 않는다. 로그인 여부도 검사하지 않는다(약관상 로그인 정보를 건드리지 않음).
- 설정 파일 `config/antigravity.default.json`(새 파일, 사용자 덮어쓰기는 `antigravity.user.json`)에 둘 것: `installScriptUrl`, 약관 글, 버튼·상태 문구. main 이 읽어 `cc:agyEnabled` 응답에 문구를 실어 보낸다.

## 6. 고칠 영역과 담당 (2명)
| 영역·파일 | 담당 | 다른 방과 겹칠 수 있나 |
|---|---|---|
| src/main/antigravity/install.ts(새), exe.ts 주석, config/antigravity.default.json(새), scripts/agy-install.test.mjs(새) | run-dev | 아니오 |
| src/main/claudeCode/index.ts(등록 몇 줄), src/shared/ipc/cc.ts(자기 줄만) | run-dev | 예. 함께 쓰는 파일이니 푸시 전 pull |
| src/renderer/ClaudeCode/NotFound.tsx | chat-ui-dev | 낮음 |
| SettingsPanel.tsx 의 `[cc] Antigravity switch` 부분(`AntigravitySwitch`·`AgyConfirm`)만 | chat-ui-dev(app-base-dev 파일이지만 cc 표시 구역이라 한 담당으로 묶음) | 예. 설정 화면을 고치는 다른 방과 겹칠 수 있음 |

순서: run-dev(IPC 모양 확정) → chat-ui-dev.

## 7. "됐다"의 기준 (이 PC 는 agy 미설치. AIHUB_PROFILE=test)
1. 설정 > 서비스 > Antigravity: 꺼짐이면 [설치하고 켜기] 버튼 하나만 있고 체크칸은 없다. 약관 글이 config 의 글과 같다.
2. 누르고 약관 창에서 [설치하고 켜기] → 화면에 PowerShell 창이 뜬다. Antigravity 탭이 나타나고 "PowerShell 창에서 설치와 Google 로그인을…" 이 보인다.
3. 창에서 설치·브라우저 로그인을 마치고 창을 닫는다 → 몇 초 안에 탭이 평소 화면이 된다. 도구 점검에 agy 버전이 보이고 짧은 질문 1번에 답이 온다.
4. 설정에서 끈 뒤 다시 [설치하고 켜기] → 창이 뜨지 않고 바로 켜진다(설치 건너뜀).
5. (새로 설치하기 전 한 번) 설치 창을 아무것도 안 하고 닫는다 → "설치가 끝나지 않았어요" + [설치 창 다시 열기]가 보인다.
6. `antigravity.user.json` 의 주소를 `https://example.com/x.ps1` 로 바꾼다 → 창이 뜨지 않고 오류 문구가 보인다. 순수 시험(`node scripts/agy-install.test.mjs`)으로 주소 검사·인자 배열을 확인한다.

## 8. 하지 않을 것
- 로그인 여부 검사·자동 로그인·로그인 정보 복사(약관 금지, PC 마다 로그인 1회는 남는다).
- 도구 점검 화면·방 머리에 설치 버튼 추가.
- 숨김 설치, 앱 안 터미널 탭에서 설치.
- agy 업데이트(agy 가 스스로 한다)와 Claude Code·Codex 설치 버튼(이번 범위 아님).

## 검토 반영 (Codex, 고치면 통과 — 2026-12-20-agy-one-click.codex.txt)
위 본문보다 이 목록이 우선한다.
1. 로그인: 설치 뒤 `agy` 대신 `agy login` 을 띄운다. 단 `agy login` 이 실제로 있는지 설치 후 `agy --help` 로 확인(미확인). 없으면 `agy`. "이미 설치됨" 경로에서도 못 찾음 화면/설정 칸에서 [로그인 창 열기](같은 창, 설치 생략)를 고를 수 있게 한다 — 버튼은 새로 만들지 않고 실패·첫 실행 오류 문구 옆 기존 버튼 자리를 쓴다.
2. 설치 주소는 **코드에 고정**(`https://antigravity.google/cli/install.ps1`). 사용자 덮어쓰기 없음 → 본문의 `installScriptUrl` 설정·주소 검사 시험(7-6)은 없앤다. 약관 핵심 글은 `config/antigravity.default.json` 에만 두고 `.user.json` 덮어쓰기 대상에서 뺀다(버튼·상태 문구만 덮어쓰기 가능). `irm` 에 `-MaximumRedirection 0`.
3. IPC: 기존 handle() 이 이미 앱 화면만 받는다(src/main/ipc/handle.ts). 추가로 약관 확인 시 main 이 `antigravity.termsAcceptedAt` 를 기록하고, `cc:agyInstall` 은 enabled && termsAcceptedAt 둘 다 있을 때만 창을 연다.
4. 명령 틀: `try { irm ... -MaximumRedirection 0 | iex } catch { 오류 출력; return }` → `agy.exe` 있는지 확인·`--version` 출력 → 있으면 login. 실패 시 바로 멈춘다(`;` 로 그냥 잇지 않음). 창 안의 안내(Write-Host)는 한글이 깨질 수 있어 짧은 영어(ASCII) 한두 줄로 최소화하고, 한국어 안내는 앱 화면에서 한다.
5. 종료 감지: spawn 의 'error' 와 'exit' 둘 다 처리, 다시 찾기 전 `resetAgyCache()`. 중복 실행 방지(한 번에 하나). 앱이 꺼질 때 창은 그대로 둔다(사용자 창).
6. 설정 exePath 가 있는데 그 파일이 없으면 자동 탐색을 안 한다(exe.ts resolve). 이 경우 실패 문구에 "경로 칸을 비우고 [경로 저장]" 안내. MSIX 로 앱과 창이 보는 %LOCALAPPDATA% 가 다를 수 있으니 설치 후 못 찾으면 `where agy` 결과도 쓴다(이미 resolve 에 있음). 점검은 설치본에서.
7. 1280×672 에서 약관 창·실패 안내까지 실제 확인.

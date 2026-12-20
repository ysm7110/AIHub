# AI 프로그램 설치·로그인 공통화 (Claude Code · Codex · Antigravity) 기획서

- 날짜: 2026-12-21 / 쓴 이: planner / 상태: 초안
- 바탕: Antigravity 한 번에 설치(docs/plans/2026-12-20-agy-one-click.md + 검토 반영 7개). 그 방식(숨긴 PowerShell 이 보이는 PowerShell 창을 띄워 공식 설치 → `--version` → 로그인, 창을 닫으면 다시 찾기)을 세 프로그램이 같이 쓰게 한다.
- 코드에서 확인한 사실: 배포본은 `electron-builder.yml` 24~27줄에서 `@anthropic-ai/claude-agent-sdk-*`(claude.exe 약 331MB)와 `@openai/codex`, `@openai/codex-win32-*`(codex.exe 약 479MB)를 뺀다. 앱은 `runner.ts` 의 `pathToClaudeCodeExecutable`, `codex/runner.ts` 의 `codexPathOverride` 로 **사용자가 설치한** claude.exe / codex.exe 만 실행한다. 그래서 새 PC 는 두 프로그램 설치가 꼭 필요하다(맞음).

## 1. 누가 언제 쓰나
다른 PC 에 AI Hub 를 처음 깔고 Claude Code 탭을 열었는데 "찾지 못했어요"와 명령어 3단계가 나올 때. 또는 로그인이 풀려 방에서 "로그인이 필요해요" 오류를 본 뒤 다시 로그인하려 할 때.

## 2. 화면 어디에
새 칸·띠 없음. **이미 있는 서비스 목록의 세 줄**(SettingsPanel.tsx `Services`, config/services.default.json 의 `claude-code`·`codex`·`antigravity` 줄)을 쓴다. 지금 이 줄들은 웹 서비스 줄에 있는 "열기 방식" 고르기 자리가 비어 있다(`!isCliKind`). 그 자리에 **상태 한 낱말 + 버튼 하나**를 넣는다.

```
[v] Claude Code  [↑][↓]   준비됨
[v] Codex        [↑][↓]   로그인 필요        [로그인 창 열기]
[v] Antigravity  [↑][↓]   꺼짐               [설치하고 켜기]
```
| 상태 낱말(색) | 버튼 | 아래 한 줄(있을 때만) |
|---|---|---|
| 확인 중(대기) | 없음 | - |
| 설치 안 됨(대기) | [설치하기] | - |
| 로그인 필요(내 답을 기다림) | [로그인 창 열기] | - |
| 창 열림(내 답을 기다림) | 없음 | PowerShell 창에서 설치와 로그인을 마친 뒤 그 창을 닫아 주세요 |
| 준비됨(완료) | Claude·Codex: 없음 / Antigravity: [로그인 창 열기](로그인 확인을 약관상 안 하므로 지금처럼 남김) | - |
| 실패(문제 생김) | [창 다시 열기] | 이유 한 줄(설치 안 끝남 / 경로 칸 문제 / 다른 방식 설치 있음 / 창 못 엶) |
| 로그인 확인 못 함(대기) | [로그인 창 열기] | - |
| 꺼짐(Antigravity 만) | [설치하고 켜기] → 지금의 약관 창 `AgyConfirm` 그대로 | - |

- 버전·경로는 여기 쓰지 않는다(도구 → 점검·업데이트에 있음).
- Antigravity 켜짐일 때 끄는 길: 줄 아래 한 줄 "끄면 탭이 숨고 앱이 agy 를 실행하지 않아요. 방·설정은 남아요. [끄기]". 약관 동의·기본 꺼짐은 그대로.
- **탭의 "찾지 못했어요" 화면**(NotFound.tsx)은 Claude·Codex 도 Antigravity 와 같은 모양으로: 상태 한 줄 + [설치 창 열기] + 경로 칸 + [다시 찾기]. 새 PC 에서 사용자가 제일 먼저 보는 곳이라 남긴다.
- 로그인 상태는 **서비스 화면을 열 때와 창이 닫힌 뒤에만** 공식 명령으로 읽는다(저절로 반복하지 않음): `claude auth status --json` 의 `loggedIn` 하나, `codex login status` 의 끝 코드. 출력(계정·메일)은 화면에도 기록에도 남기지 않는다. 로그인 정보 파일은 읽지 않는다. Antigravity 는 읽지 않는다(약관).

## 3. 대신 뺄 것 · 합칠 것
- **뺀다**: 서비스 화면 아래의 따로 있는 "Antigravity" 제목 칸(`AntigravitySwitch`: 체크칸 "Antigravity 사용", 3줄 설명, [로그인 창 열기]). Antigravity 줄 안으로 합친다. 지금은 Antigravity 체크칸이 두 개(줄의 "표시", 칸의 "사용")라 헷갈린다 → 줄의 "표시"만 남고, 꺼져 있을 땐 흐리게.
- **뺀다**: NotFound.tsx 의 `ClaudeSteps`·`CodexSteps`(명령어 3단계 글). Codex 글의 "Node.js 가 필요해요"는 공식 단독 설치에는 틀린 말이다.
- **고친다**: config/health.default.json 의 claude·codex·antigravity `hint`("npm install -g …" 등) → "설정 > 서비스에서 [설치하기]를 눌러 주세요." 점검 화면에 설치 버튼은 넣지 않는다.
- **합친다(코드)**: src/main/antigravity/install.ts·installCore.ts 를 세 프로그램 공통 `src/main/cliSetup/`(setup.ts·setupCore.ts)로 옮긴다. 프로그램마다 다른 것(공식 주소·설치 위치·로그인 명령·상태 명령)은 코드 상수 표 하나. IPC 는 `cc:cliSetup`(값: `{ tool, mode }` 만) / `cc:cliSetupInfo` / `cc:cliSetupEvent` 셋으로 합치고 `cc:agyInstall`·`cc:agyInstallEvent` 는 없앤다. `cc:agyEnabled`·`cc:agyAcceptTerms`(켜기·약관)는 남긴다.
- **문구**: config/antigravity.default.json 의 버튼·상태 문구는 새 config/cli-setup.default.json(공통, `{name}` 자리)로 옮긴다. 약관 글과 확인 창 문구는 antigravity.default.json 에 남기고 지금처럼 덮어쓰기 금지.

## 4. 같은 정보가 두 곳에 나오지 않나
- 상태는 main 한 곳(setup.ts)에만 있고, 서비스 줄과 못 찾음 화면은 보여 주기만 한다. 못 찾음 화면은 "설치 안 됨"일 때만 보이고, 설정 창은 그 위를 덮으므로 동시에 보이지 않는다.
- 버전·경로 = 점검 화면만. 로그인 여부 = 서비스 줄만. 새 버전·업데이트 = 점검 화면의 "AI 도구 업데이트"만(이번에 안 건드림).

## 5. 1280×672 에서
설정 창은 720×624. 세 줄은 원래 있던 줄이고 "열기 방식" 자리를 바꿔 쓰므로 줄 수가 늘지 않는다. 따로 있던 Antigravity 칸(제목+체크칸+설명 3줄)이 빠져 세로 약 5줄 줄어든다. 긴 글은 줄 아래 한 줄로만(창 열림·실패·Antigravity 켜짐일 때). 좁아도 접히는 것 없음. 상태 낱말은 6글자 이내로 문구 파일에서 정한다. 방 머리 칩을 안 건드려 narrow.config.json 변화 없음.

## 보안·설치 규칙 (Codex 높음 검토 대상)
- 주소는 코드 상수만(설정으로 못 바꿈): `https://claude.ai/install.ps1`, `https://chatgpt.com/codex/install.ps1`, `https://antigravity.google/cli/install.ps1`. 렌더러는 `tool`(세 값 중 하나)·`mode`(install|login)만 보낸다.
- 창은 한 번에 하나(세 프로그램 통틀어). 실행은 지금 Antigravity 와 같은 틀: powershell.exe 전체 경로, `shell:false`, `-NoLogo -NoProfile -NoExit -EncodedCommand`, 창 안 글은 짧은 영어, 실패하면 바로 멈춤.
- 로그인 명령: `claude auth login`, `codex login`, `agy login`. 로그인 창은 **앱이 찾은 그 실행 파일**로 띄운다(값은 환경 변수로 전달, 지금 agy 방식). 승인 없이 실행하는 옵션(`--dangerously-skip-permissions`, bypassPermissions 등)은 어디에도 없다.
- **이미 있을 때(두 개 생기는 것 막기)**: [설치하기]는 다시 찾아본 뒤 아래면 설치 창을 열지 않는다.
  1) 찾음 → 설치 건너뜀, 로그인 필요면 로그인 창으로. 2) 설정에 경로가 적혀 있는데 파일 없음 → "경로 칸을 비워 주세요". 3) `where claude`/`where codex` 에 .cmd·.ps1 등 다른 방식 설치가 보이는데 쓸 수 있는 .exe 가 없음 → "다른 방식으로 설치된 것이 있어요" 안내만(덮어쓰지 않음).
- **어느 파일을 쓰나**: 지금 순서를 바꾸지 않는다. Claude = 설정 경로 → PATH 의 .exe → `%USERPROFILE%\.local\bin\claude.exe`(공식 설치 위치, 이미 들어 있음). Codex = 설정 경로 → `%APPDATA%\npm` 설치 → PATH. 즉 npm Codex 가 있으면 그것을 계속 쓴다.
- **Codex 단독 설치 위치는 미확인**: 구현 첫 일로 공식 스크립트를 내려받아(빈 새 폴더, 실행하지 않고 읽기만) 설치 위치·PATH 등록 방법을 적는다. 앱은 켜진 뒤 바뀐 PATH 를 못 보므로(`where.exe` 가 앱의 옛 PATH 사용) codex/exe.ts 에 그 기본 위치를 찾는 줄을 더한다(Claude 의 `.local\bin` 과 같은 방식). 단독 Codex 의 rg.exe 등 곁 폴더(`codexPathDirs`)도 확인.
- Codex 공식 명령의 `-ExecutionPolicy ByPass` 는 Codex 창에만, 그 창 한정으로 붙인다(추천: 공식 안내와 같게 해야 설치가 막히지 않음. 검토 질문 2).

## 6. 고칠 영역과 담당
| 영역·파일 | 담당 | 다른 방과 겹칠 수 있나 |
|---|---|---|
| src/main/cliSetup/(새, antigravity/install.ts·installCore.ts 옮김), codex/exe.ts(단독 설치 위치 한 줄), config/cli-setup.default.json(새), config/antigravity.default.json(문구 이동), scripts/cli-setup.test.mjs(agy-install.test.mjs 를 넓힘) | run-dev | 낮음 |
| src/shared/ipc/cc.ts(자기 줄), src/main/claudeCode/index.ts(등록) | run-dev | 예. 함께 쓰는 파일, 푸시 전 pull |
| SettingsPanel.tsx `Services` 의 CLI 세 줄 + `AntigravitySwitch` 정리(`AgyConfirm` 은 그대로 씀) | app-base-dev | 예. 설정 화면 고치는 방 |
| NotFound.tsx, store.ts(창 닫힘 이벤트 → 세 엔진 상태 다시 읽기) | chat-ui-dev | 낮음(store.ts 는 함께 쓰는 편) |
| config/health.default.json hint 3줄 | tools-dev 영역이나 글 3줄이라 총괄 직접 추천 | 낮음 |

순서: run-dev(IPC 모양 확정) → app-base-dev·chat-ui-dev 동시에.

## 7. "됐다"의 기준 (이 PC: Claude·Codex 설치·로그인됨, agy 없음. AIHUB_PROFILE=test)
1. 설정 > 서비스: Claude Code·Codex 줄에 "준비됨", 버튼 없음. 따로 있던 "Antigravity" 제목 칸이 없다. Antigravity 줄은 "꺼짐" + [설치하고 켜기], 누르면 지금 약관 창이 뜬다.
2. 앱을 `CODEX_HOME`·`CLAUDE_CONFIG_DIR` 를 빈 임시 폴더로 정해 띄운다(진짜 로그인을 안 건드리려는 것. 이 두 변수로 로그인이 분리된다는 건 추측 → 첫 점검 때 확인) → 두 줄이 "로그인 필요" + [로그인 창 열기].
3. Codex [로그인 창 열기] → PowerShell 창이 뜨고 `codex --version` 뒤 로그인 안내가 나온다. 로그인 없이 창을 닫으면 몇 초 안에 다시 "로그인 필요". 창이 열린 동안 Claude 줄 버튼을 누르면 "창이 이미 열려 있어요".
4. 설정 경로 칸에 없는 codex.exe 경로를 넣는다 → Codex 탭 못 찾음 화면에 [설치 창 열기]; 누르면 창이 뜨지 않고 "경로 칸을 비워 주세요"(이 PC 에 두 번째 Codex 가 깔리지 않음). 명령어 3단계 글은 없다.
5. 도구 → 점검·업데이트: claude/codex 를 못 찾았을 때 설명이 "설정 > 서비스에서 [설치하기]…"이다. 설치 버튼은 없다.
6. `node scripts/cli-setup.test.mjs` 통과(주소 고정, 잘못된 tool/mode 거부, 이미 있음·경로 문제·다른 방식 설치 → 창 안 엶, 상태 출력 읽기). **처음부터 설치**는 다른 PC 나 Windows 샌드박스에서 설치본으로 한 번 — 못 하면 docs/UNVERIFIED.md 에 한 줄.

## 8. 하지 않을 것
- 로그아웃·계정 바꾸기 버튼, 로그인 정보 파일 읽기·복사, 계정 이름·메일 표시.
- 점검 화면·방 머리·방 목록에 설치 버튼, 저절로 반복하는 로그인 확인.
- npm Codex 를 단독 설치로 바꾸거나 지우기, 설치 방식 고르기 화면.
- 단독 설치 Codex 의 앱 자동 업데이트(지금 `toolUpdate.ts` 는 npm Codex 만 올림 → 단독은 "새 버전 있음" 알림만. 단독 Codex 가 스스로 업데이트하는지는 미확인).
- Git for Windows·Node 설치(Claude 는 Git 선택, Codex 단독은 Node 불필요).

## Codex 검토 때 물을 것
1. claude.ai·chatgpt.com 설치 주소가 다른 주소로 넘겨주면(redirect) 지금 틀의 `-MaximumRedirection 0` 이 설치를 막는다. 넘겨받는 주소를 정해 둔 공식 도메인으로만 허용하는 게 맞나, 아니면 넘겨주기 0 을 지키고 실패를 받아들이나?
2. Codex 창에만 `-ExecutionPolicy Bypass`(그 창 한정)를 붙이는 것이 안전 규칙에 맞나?
3. "다른 방식 설치(.cmd 등)가 보이면 설치하지 않음" 규칙이 두 개 생기는 문제를 충분히 막나? 놓친 경우(예: winget·scoop 설치)는?
4. `claude auth status --json`·`codex login status` 를 서비스 화면 열 때 실행하는 것이 "로그인 정보는 공식 상태 명령으로만" 원칙과 약관에 맞나? 실행 시간이 길면 화면이 늦어지는데 제한 시간은 몇 초가 적당한가?
5. agy 전용 IPC(`cc:agyInstall`·`cc:agyInstallEvent`)를 없애고 공통 채널로 합칠 때 어제 만든 Antigravity 흐름(약관 → 켜기 → 설치)에서 깨질 수 있는 곳은?

## 검토 반영 (Codex)
- 

## 총괄이 확인한 사실 (기획 뒤 추가, 2026-12-21)
- 넘겨주기: `https://claude.ai/install.ps1` → 302 → `https://downloads.claude.ai/claude-code-releases/bootstrap.ps1`. `https://chatgpt.com/codex/install.ps1` → 302 → `https://releases.openai.com/codex/install.ps1`. Antigravity 는 200(넘겨주기 없음). → "넘겨주기 0번" 규칙은 Claude·Codex 에 못 씀. 프로그램마다 "허용하는 최종 주소(정확히 1개)"를 고정해 두고, 넘겨주기는 최대 1번·그 주소일 때만 허용하는 쪽으로.
- Claude 스크립트(3KB): downloads.claude.ai 에서 claude.exe 를 받아 SHA256 확인 뒤 `claude.exe install` 실행 → %USERPROFILE%\.local\bin\claude.exe. 내려받기 임시 폴더 %USERPROFILE%\.claude\downloads.
- Codex 스크립트(71KB): 설치 위치 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, 사용자 PATH 에 추가(SetEnvironmentVariable User). releases.openai.com 우선, 실패 시 GitHub Releases, 체크섬 확인. 기존 npm/bun 설치를 찾으면 **"Uninstall the existing npm-managed Codex now? [y/N]" 를 Read-Host 로 묻는다**(창에서 사용자가 답함). 앱은 npm 설치가 있으면 설치 창을 아예 열지 않기로 했으므로 보통은 안 나오지만, 보이는 창이라 나와도 사용자가 답할 수 있다.
- 앱이 Codex 를 찾는 순서에 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 를 넣어야 설치 직후(앱 재시작 없이) 찾는다.

## 검토 반영 (Codex 보통, 고치면 통과 → 아래대로. 본문과 다르면 이 절이 우선)
1. 넘겨주기: Antigravity 는 0번 유지. Claude·Codex 는 첫 요청을 -MaximumRedirection 0 으로 보내 Location 을 받고, 그 값이 고정된 최종 주소(Claude `https://downloads.claude.ai/claude-code-releases/bootstrap.ps1`, Codex `https://releases.openai.com/codex/install.ps1`)와 정확히 같을 때만 그 주소를 다시 -MaximumRedirection 0 으로 받는다(최대 1번, https 만). 다르면 실패(이유: 설치 주소가 바뀜). 스크립트 내용 자체가 바뀌는 위험은 남는다(공식 방법과 같은 수준).
2. -ExecutionPolicy Bypass 쓰지 않음. 받은 글을 Invoke-Expression 하는 방식은 실행 정책과 무관(지금 Antigravity 와 같음). 막히면 이유를 안내.
3. 바꿔치기: where.exe 는 %SystemRoot%\System32\where.exe 전체 경로로 부르고, 작업 폴더(현재 폴더)에서 찾은 결과는 버린다. 설치 직후에는 정해진 설치 경로(Claude %USERPROFILE%\.local\bin\claude.exe, Codex %LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe)를 먼저 본다. 설치·로그인 요청은 앱 본창(신뢰하는 앱 화면)에서만 받는다.
4. 중복 설치: npm·bun·Scoop·winget·.ps1/.cmd 흔적과 사용자 PATH(레지스트리의 최신 값)를 확인해 하나라도 있으면 설치 창을 열지 않고 "이미 다른 방식으로 설치돼 있어요" 로 안내. 찾기 실패(시간 초과·오류)와 "없음"을 구분: 실패면 설치를 막는다. 설치 스크립트의 "기존 설치 지울까요?" 질문에는 앱이 자동으로 답하지 않는다.
5. 로그인 상태: Claude `claude auth status`(기본 JSON), Codex `codex login status` 는 종료 코드 0 만 로그인됨, 실행 오류는 "확인 못 함"(미로그인으로 단정하지 않음). 화면을 먼저 그리고 각 명령 5초 제한.
6. Antigravity 꺼짐·약관 미동의면 공통 요청·상태 조회 모두 main 에서 막는다. 창을 닫은 것만으로 로그인 성공 처리하지 않고 다시 상태를 읽는다(설치 후 로그인 취소 → "로그인 필요"). 경로가 틀렸으면 [경로 고치기](기존 경로 설정 자리로) 제공. 점검 화면의 Antigravity 안내 문구도 [설치하고 켜기]에 맞춘다. 문구는 JSON.
7. 시험 추가: Codex 경로는 "유효한 경로 저장 뒤 파일이 사라짐"으로, 잘못된 넘겨주기·찾기 시간 초과·동시 클릭·설치 중 창 닫기·재시작 없는 첫 설치(가능하면 Windows 샌드박스)·1280×672 에서 세 줄 모두 오류 화면.

## 코드 검토 반영 (Codex 높음, 고치면 통과)
- 받음: P1-1 꺼진 Antigravity 줄을 설정 목록에 보이게(off, 탭 줄은 그대로 숨김) / P1-2 Claude·Codex 는 302+정확한 Location+200 만 / P1-3 찾기 결과 found·none·error, error 면 설치 막음 / P1-4 경로가 바뀌면 판단 폐기, 창 직전 재확인 / P1-5 cc:setExePath·setAgyEnabled·agyAcceptTerms 도 본창 최상위 프레임만 / Codex 로그인 "Not logged in" 구분 / 창 잠금은 main 의 busy 필드 / 오류 한 번만 / 한 프로그램만 다시 읽기 / TLS 1.2·1.3 만 / CODEX_INSTALL_* 등 환경 변수 지움 / 코드 문구 JSON 으로.
- 안 받음: [경로 고치기]가 경로를 비우는 것(badPath = 파일 없음이라 잃는 것 없음, 비운 뒤 그 프로그램만 다시 찾음) / PATH 의 .exe 정품 확인(기존과 같은 수준) / 숨긴 PowerShell 강제 종료 시 잠금 유지(드묾).

## 바뀐 결정 (2026-12-21, 사용자 요청)
- Antigravity 도 공식 확인 명령 `agy login --status`(0=로그인됨, 1+"not signed in"=필요, 그 밖=확인 못 함)로 로그인 상태를 읽는다. 앱이 로그인 파일을 읽지 않고 공식 프로그램을 그대로 부르는 것이라 `agy -p` 실행과 같은 범위(약관 문제 없음). 준비됨이면 버튼 없음, 세 줄 같은 규칙.

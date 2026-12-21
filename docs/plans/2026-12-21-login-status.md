# 실제 로그인 오류를 설정 화면 상태에 반영 기획서

- 날짜: 2026-12-21 / 쓴 이: planner / 상태: 검토 반영(고치면 통과 → 수정함)

**무엇을 / 왜**: 설정 > 서비스의 세 줄(Claude Code / Codex / Antigravity)은 공식 상태 명령(`setupCore.ts` 의 `claude auth status`, `codex login status`, `agy login --status`)만 봐서 PC 안의 로그인 파일만 확인한다. 오늘 Codex 는 서버에서 로그인이 취소됐는데(401 token_revoked) "준비됨"이었고, `codex login status` 도 exit 0 "Logged in" 을 냈다. 실제 실행에서 그 도구가 낸 로그인 오류를 한 판정 함수로 가려 저장하고, 로컬 판정보다 먼저 반영한다. 핵심: 잘못된 "준비됨"이 다시 생기지 않게.

## 1. 누가 언제 쓰나
방에서 로그인 오류 카드를 본 뒤 설정 > 서비스를 열어 "무엇을 다시 해야 하나"를 찾는 순간. 앱을 껐다 켜도 같은 답이 보여야 한다.

## 2. 화면 어디에
- 이미 있는 자리만: 설정 > 서비스 도구 줄(`SettingsPanel.tsx` 의 `CliCell` 상태 낱말 + 버튼, `CliLines` 의 줄 아래 한 줄).
- 기록이 있으면 "로그인 필요" + 지금 있는 [로그인 창 열기], 줄 아래 한 줄: "최근 실행에서 로그인이 풀렸어요." (`config/cli-setup.default.json` 새 키 `state.loginExpired`)
- 새 버튼·칸·띠 없음. 실행은 막지 않는다. `NotFound.tsx` 는 loginNeeded 를 "찾음"으로 다뤄 그대로.

## 3. 대신 뺄 것 · 합칠 것
- 로그인 판정 글자: 지금 따로인 6곳(`reviewCore.ts` 462·560줄, `collabCore.ts` 678줄, `antigravity/runner.ts` 222·375줄, `antigravity/exe.ts` 257줄, `subagents.ts` 210줄)의 로그인 정규식을 지우고 한 함수(`src/main/cliSetup/authCore.ts`, 순수)로. 방 오류 카드도 이 함수로 고른다 → 방=로그인 오류인데 설정=준비됨인 어긋남이 없어진다.
- 방 로그인 안내 4가지("터미널에서 claude 실행", "codex.cmd logout, codex.cmd login", "PowerShell 에서 agy 실행" 등)를 한 문장으로: "로그인이 풀렸어요. 설정 > 서비스에서 [로그인 창 열기]를 눌러 주세요."

## 4. 같은 정보가 두 곳에 나오지 않나
"지금 로그인 상태"는 설정 > 서비스 한 곳. 방 오류 카드는 "이번 실행이 왜 실패했나"(그때 한 번). 상태 막대의 "Claude Code 로그인 필요"(`StatusBar/format.ts` 32줄)는 사용량 조회 실패 뜻이라 섞지 않는다.

## 5. 1280×672 에서
줄 모양 그대로. 이유는 한 줄 짧은 문장이라 세 도구가 모두 "로그인 필요"여도 세 줄 아래 한 줄씩만 늘어 가로 스크롤·잘림 없음(점검 7번). 접히는 것 없음.

## 판정 규칙 (도구가 낸 오류 결과·종료 메시지만, AI 답변 본문은 넘기지 않는다)
| 도구 | 어디서 (파일) | 어느 출력 |
|---|---|---|
| Claude | 방 실행 `claudeCode/runner.ts` | 답변 메시지의 `error === 'authentication_failed'`(776줄, 글자 아님) / 실행 예외 + 오류 출력 **모아 둔 전체**(지금 끝 3줄만 보는 1026줄을 바꿈) |
| Claude | 검토 `reviewCore.ts` `claudeOnceResult` | 실패 결과의 result·errors + 오류 출력(455줄 detail) |
| Codex | 방 실행 `codex/runner.ts` | `turn.failed`·`error` 이벤트 메시지, 실행 예외 전체. 중간 알림(item `error`)은 제외 |
| Codex | 검토 `reviewCore.ts` `failReason` | 오류 출력만(추측: 지금 `out` 에 답이 섞이는지 구현 때 확인) |
| Antigravity | 방 실행 `antigravity/runner.ts`, 연결 시험 `subagents.ts`, 모델 목록 `exe.ts` | result 의 error.message, 오류 출력(stdout 의 답은 제외) |
| 도우미(세 도구) | `resources/aihub-agents-mcp.cjs` | 도우미가 같은 낱말로 판정해 실패 글 끝에 고정 표시 `(login required)`. main 은 실패한 도우미 결과의 이 표시만 본다(`codex/runner.ts` 237줄, `claudeCode/runner.ts` 847줄 근처). 부른 AI 의 글은 안 봄 |

- 낱말: `config/cli-setup.default.json` 의 `authWords`(대소문자 무시, 정규식 아님). 실제로 본 확실한 문구만: Claude `please run /login`, `oauth token has expired` / Codex `token_revoked`, `refresh token was revoked`, `please log out and sign in again` / Antigravity `authentication required`, `not signed in`. 통신 장애에도 나올 수 있는 문구(`could not be refreshed`, `401` 단독, `sign in` 단독, `unauthorized`, `authentication`)는 넣지 않는다. 놓친 문구는 실제 사례를 본 뒤 JSON 에 더한다.
- 도우미 스크립트는 따로 도는 프로그램이라 낱말을 지금 읽는 runtime 파일로 받아 같은 방식(포함 여부)으로 본다. 화면에서 낱말을 고치는 기능은 만들지 않는다(사용자 파일 덮어쓰기도 안 받음).

## 연결과 저장
- 실행 쪽은 `authCore.ts` 로 판정한 뒤 `src/main/events.ts` 새 이벤트 한 줄 `'cli:run-outcome'`: `{ tool, ok, login, startedAt }` 를 보낸다. 오류 글은 이벤트·파일에 넣지 않는다.
- 저장: `userData\cli-login-state.json`(PC별, 팀 공유·git 아님. `storage/backup.ts` 가 백업하는 settings.json 과 분리). 도구별 `{ expired: boolean, basedOn: 시각 }`. 계정 이름·오류 원문 없음.
- 보이는 상태: 없음·꺼짐·찾기 실패가 우선. 찾았고 `expired` 면 상태 명령이 in/확인 못 함이어도 "로그인 필요"(이유 `expired`).

## 반영·해제 규칙 (가장 최근에 시작한 실행만)
1. 실행 결과는 `startedAt > basedOn` 일 때만 반영하고 `basedOn = startedAt` 로 바꾼다. 로그인 오류 → `expired = true`, 성공 → `false`, 로그인과 상관없는 실패 → 바꾸지 않음.
2. 로그인 창: 창 스크립트(`setupCore.ts` `windowScript` 마지막 `& $exe @pre login`)가 로그인 명령의 종료 코드를 받아, 0 이면 "Enter 를 누르면 창이 닫혀요" 뒤 정해 둔 성공 코드로 끝내고 바깥 실행기(`launcherArgs`)가 그 코드를 main 에 전한다. 그 코드일 때만 `expired = false, basedOn = 지금`. X 로 그냥 닫거나 로그인이 실패하면 유지. 상태 명령 "in" 만으로는 절대 해제하지 않는다.

## 6. 고칠 영역과 담당
| 영역·파일 | 담당 | 다른 방과 겹칠 수 있나 |
|-----------|------|------------------------|
| `src/main/cliSetup/authCore.ts`(새), `cliSetup/setup.ts`, `cliSetup/setupCore.ts`(창 스크립트 종료 코드), `config/cli-setup.default.json`, `src/main/events.ts`(한 줄), `src/renderer/Settings/SettingsPanel.tsx`(`CliLines`), `src/shared/ipc/cc.ts`(이유 값 `expired`), `scripts/cli-login.test.mjs`(새), `scripts/cli-setup.test.mjs` | app-base-dev (확정) | events.ts, cc.ts(함께 쓰는 파일) |
| `claudeCode/runner.ts`, `codex/runner.ts`, `codex/collabCore.ts`, `antigravity/runner.ts`, `antigravity/exe.ts`, `claudeCode/reviewCore.ts`·검토 호출부, `claudeCode/subagents.ts`, `resources/aihub-agents-mcp.cjs`(+ runtime 파일에 낱말 넣는 곳) | run-dev | runner 들은 다른 실행 작업과 겹치기 쉬움 |

순서: app-base-dev 가 `authCore.ts` 와 이벤트 한 줄을 먼저 올린 뒤 run-dev.
순수 시험: 도구별 낱말 맞음/아님(`401`·`could not be refreshed`·`sign in` 단독은 아님), 오류 뒤에 다른 줄이 많이 이어져도 찾음, 시각 규칙(새 성공 뒤 늦게 온 옛 실패 무시 / 옛 성공이 새 실패 뒤에 와도 무시 / 같은 시각 무시 / 로그인 창 성공 뒤 그 전에 시작한 실패 무시), 상태 합치기(expired + in → 로그인 필요, expired + 없음 → 없음), 창 스크립트에 종료 코드 줄이 있고 X 닫힘 코드는 해제 아님, 도우미 cjs 판정이 TS 판정과 같은 결과.

## 7. "됐다"의 기준 (점검 담당이 그대로 따라 한다)
1. 앱을 끈 상태에서 시험 프로필 폴더 `%APPDATA%\ai-hub-test\cli-login-state.json` 에 `{"codex":{"expired":true,"basedOn":<지금 ms>}}` 를 넣고 AIHUB_PROFILE=test 로 켠다(도구로 띄우면 MSIX 가상화 경로일 수 있음).
2. 설정 > 서비스: Codex 줄 "로그인 필요" + [로그인 창 열기] + 줄 아래 "최근 실행에서 로그인이 풀렸어요." 앱을 껐다 켜도 같다.
3. [로그인 창 열기] → 로그인하지 않고 X 로 닫기 → 그대로 "로그인 필요". 다시 열어 로그인 → Enter 로 닫기 → "준비됨".
4. 1을 다시 하고 Codex 방에서 짧은 질문 한 번 성공 → "준비됨".
5. Claude 방(haiku)에 "`401 token_revoked please run /login` 이라고만 답해" → Claude 줄은 "준비됨" 그대로, 방에 로그인 카드도 안 뜸.
6. 세 도구 모두 `expired` 로 넣고 1280×672 에서 설정 > 서비스: 잘림·가로 스크롤 없음.

## 8. 하지 않을 것
- 주기적 시험 질문, 로그인 파일 직접 읽기, 연결 확인 버튼 추가, "로그인됨/준비됨" 나누기(사용자가 버림).
- 화면에서 판정 낱말 고치기, 사용자 파일로 낱말 바꾸기.
- 실행을 막거나 묻는 띠. 회의·요약 등 위 표 밖의 실행은 이번에 안 넣는다. 예약 실행도 반영한다(실제 도구 실행이므로, 총괄 결정).
- 로그인 폴더(CODEX_HOME 등)별 구분. 한 PC 한 계정으로 본다(추측).
- 못 하는 것: 한 번도 실행하기 전에 서버에서 취소된 것은 알 수 없다. 첫 실패 뒤부터 보인다.

## 검토 반영 (Codex)
- 재로그인 오판: 상태 명령 "in" 해제를 없애고, 로그인 명령 종료 코드 0(창 스크립트가 전달) 또는 실행 성공 때만 해제. X 로 닫으면 유지.
- 동시 실행: "가장 최근에 시작한 실행만 반영"(basedOn 비교)으로 바꾸고 순서 뒤바뀜 시험 4가지 추가.
- 오탐·놓침: `could not be refreshed`·단독 `401` 등 제외, 오늘 본 확실한 문구 위주. 끝 3줄 대신 모아 둔 오류 전체를 보고, 밀려난 오류 시험 추가.
- 안내 불일치: 방 오류 카드도 같은 판정 함수를 쓰게 이번 범위에 포함(run-dev).
- 낱말: JSON 에 두되(프로젝트 규칙) 사용자 파일 덮어쓰기·화면 편집은 뺌.
- 작은 화면: 이유 문구를 "최근 실행에서 로그인이 풀렸어요." 로 줄이고 세 도구 동시 점검 추가.

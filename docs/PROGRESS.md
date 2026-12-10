# AI Hub 진행 이력 (CLAUDE.md 에서 옮김, 2026-11-14)

내용은 그대로 옮겼다. 새 이력은 여기에 추가하고 CLAUDE.md 에는 요약만 갱신한다.

- 1단계 완료, 2단계 완료(2026-11-12): 웹뷰·사용량·커스텀 구현, 빌드 통과, 앱 실행 확인.
- 미검증(로그인 후 확인 필요): 사이트 선택자(verifiedAt=null), Claude 사용량 페이지 파싱, Gemini의 Google 로그인,
  웹사이트에 포커스가 있을 때 메뉴 단축키 동작.
- Claude Code 탭 추가(2026-11-12, claude-code-dev 영역): Agent SDK 로 로컬 claude.exe 실행, 방·실시간 답변·승인 카드 동작 확인.
  배포 시 node_modules/@anthropic-ai/claude-agent-sdk-*/** (번들 CLI 약 330MB)는 설치 파일에서 제외할 것.
- Codex 탭 추가(2026-11-12, claude-code-dev 영역 확장, 방에 engine 'claude'|'codex', 마이그레이션 0006):
  @openai/codex-sdk 로 사용자 codex.exe 실행, 승인 카드 없음(read-only / workspace-write). 앱에서 채팅·로그·활동 표시 확인.
  미검증: Windows에서 Codex 샌드박스 명령 실행(시험 환경에선 읽기 명령도 차단됨, 사용자 PC 확인 대기).
  배포 시 node_modules/@openai/codex/** 와 @openai/codex-win32-*/** (약 479MB) 제외할 것.
- 테스트는 AIHUB_PROFILE=test 로 실행(%APPDATA%\ai-hub-test). 도구에서 띄운 앱은 MSIX 가상화로 사용자 실제 데이터와 다르게 보임.
- 작업 상태 알림 추가(2026-11-12, activity 영역 src/main/activity, src/renderer/Activity): 탭 점, 미니 상태창(#mini),
  알림 허용/거절, 작업 표시줄, Ctrl+Shift+J, 소리(settings.alerts). 미니창 승인·완료·소리 이벤트 확인됨.
  미검증: 개발 모드의 Windows 알림 버튼·썸네일 버튼, 실제 소리 출력. 배포 시 resources/badge-*.png, thumb-*.png 포함.
- 2026-11-12 추가(claude-code-dev 영역 위주): 첨부·슬래시 명령어(config/commands.default.json), Antigravity(agy CLI) 탭,
  사이드바 하단 사용량 한도+토큰 카드(하단 상태바 제거, 상세 패널은 카드 "상세"), 바뀐 파일 보기·되돌리기(git 스냅샷 refs/aihub/*),
  대화 검색(FTS5)·Markdown 내보내기, 방 섹션, 모델·추론 강도, 비교 보내기, 다른 AI로 넘기기, 예약 실행(하루 상한),
  작업 중 메시지(steer/queue/interrupt), AI 회의 탭(kind 'team', 마이그레이션 0012). 터미널 탭(electron-shell-dev, kind 'terminal', @lydell/node-pty).
  미검증: Antigravity 실제 실행(agy 미설치), 한도 95% 건너뛰기, 큰 모델의 steer 반영.
  배포 시: @lydell/node-pty* 는 asarUnpack(package.json build 에 있음), src/main/claudeCode/teamFake.ts 는 개발 전용(AIHUB_TEAM_FAKE, 패키지 앱에선 비활성) 확인.
- 2026-11-13 추가: 빠른 질문 창(Ctrl+Alt+Q, src/main/quickAsk, #quick) · 화면 캡처 질문(Ctrl+Alt+S, #capture) ·
  되돌리기 보완(Git 없는 폴더는 %APPDATA%\ai-hub\snapshots 비공개 저장소, 여기까지 되돌리기, 되돌리기 취소) ·
  승인 규칙(cc_rooms.rules, PreToolUse hook, config/permission-presets.default.json) · 한도 도우미(예상 소진, 배너, 예약 미루기) ·
  모델 카탈로그(cc:modelCatalog, config/models.default.json) · Antigravity 기본 꺼짐 · claude.ai 사용량 페이지 폴러 제거.
  확인됨: 규칙 카드(묻기 규칙), Git 없는 폴더 변경 추적, 단축키 등록, 빠른 질문 창 렌더링.
  미검증(사용자 확인 필요): 단축키로 창 뜨기, 캡처 드래그, 되돌리기 실행(확인 창), 한도 배너(사용량 낮아 안 뜸).
- 3단계 완료(2026-11-13): 정적 점검(필수 수정 없음) + electron-builder.yml 로 NSIS 설치 파일 생성
  (npm.cmd run dist → release\AI-Hub-Setup-0.1.0.exe, 약 127MB, 서명 없음). 포장된 앱에서 DB·터미널(node-pty)·CLI 탐지·
  단축키 등록·모델 목록·한도 확인됨. 설치 프로그램 실행 자체와 알림 버튼은 사용자 확인 필요. 점검표: docs/TEST_CHECKLIST.md
- 2026-11-13 추가(2): 답변 빠른 버튼(config/quick-actions.default.json) · 대화 용량 표시와 정리(cc_rooms.context, /compact) ·
  오늘 한 일 요약(cc:dailySummary) · 채팅 표시 Streamdown · 링크 클릭(views:openLink) · MCP 연결 관리(claude mcp / codex mcp 래핑).
- 2026-11-14 추가: 앱 안 업데이트(electron-shell-dev, src/main/update, src/renderer/Update, 탭바 배지 "개발 모드 · 해시" / "v버전 · 해시",
  git fetch 비교 → git pull --ff-only → 필요 시 npm install → npm run dist → 설치 파일 실행, settings.update.sourceDir, 토큰 저장 없음) ·
  휴대폰 알림(usage-tracker-dev, src/main/activity/phone.ts, ntfy, settings.alerts.phone, 상태 문구+방 이름만 전송,
  방(Claude Code·Codex·AI 회의)만 보내고 웹사이트 탭 완료는 제외).
  확인됨: 빌드·설치 파일 생성, 개발 모드 배지·확인·pull(임시 clone), ntfy 실제 전송(같은 본문).
  미검증(사용자 확인 필요): 설치된 앱에서 업데이트 끝까지(dist·설치 파일 실행·종료), 설정 화면의 휴대폰 알림 묶음, 자리 비움 판정·하루 상한.
- 2026-11-14 수리(개발 모드에서 확인됨: 화면에 뜬 알림의 "허용" → 승인 처리, 로그 instance handled. 설치된 앱·알림 센터 경로는 미검증): 알림 승인 버튼. 개발 모드 AppUserModelId 를 com.personal.aihub.dev(.프로필)로 분리,
  AUMID 별 고정 Toast Activator CLSID(src/main/index.ts), Notification.handleActivation 중앙 수신(notify.ts).
  요청 id 를 못 찾은 버튼은 추측으로 승인하지 않고 앱의 승인 카드로 이동. 진단 로그: %APPDATA%\ai-hub\notify-activation.log.
  휴대폰 알림: 사용자 휴대폰 도착 확인됨(2026-11-14, 실제 작업 알림 1건 전송 기록도 있음), 구독용 QR(ntfy://, 안드로이드용) 추가.
- 2026-11-14 추가(2), 빌드 통과·미커밋: 끄기 전 작업 중 확인(electron-shell-dev, src/main/windows/quitGuard.ts, before-quit) ·
  오래 멈춘 작업 알림(usage-tracker-dev, src/main/activity/stall.ts, settings.alerts.stall 기본 20분, hubEvents 'cc:run-activity' 구독,
  신호를 보낸 적 있는 엔진만 판정) · 방에서 프롬프트 넣기(customization-dev, appBus 'cc:insertText', Composer 수신부) ·
  끊긴 작업 안내·이어가기(claude-code-dev, 마이그레이션 0016 cc_run_marks/cc_queue, interrupted.ts, 자동 재개 없음) ·
  진행판(board.ts, Board.tsx, 할 일+하위 Agent. Claude 자식 env CLAUDE_CODE_ENABLE_TODO_TOOLS=1 추가됨) ·
  승인 카드 쉬운 설명(config/permission-explain.default.json, 사용자 파일 %APPDATA%\ai-hub\permission-explain.user.json, "안전" 표시는 없음).
  확인됨(시험 프로필 앱): 승인 카드 설명·색 줄, Claude 방 진행판, 강제/정상 종료 뒤 안내·바뀐 파일·이어서 하기, 종료 확인 창.
  미검증: Codex 방 진행판, Antigravity, 오래 멈춘 알림의 실제 표시·휴대폰 전송, 프롬프트 넣기의 분할 화면 동작, 설치된 앱·PC 재시작 경로.
- 2026-11-14 추가(3), 빌드 통과·미커밋(claude-code-dev): 질문 카드(AskUserQuestion, ask.ts, AskCards.tsx, cc:answerQuestion. 예약·비교·AI 회의 참가자 방에서는 꺼짐) ·
  계획 먼저 받기(마이그레이션 0017 cc_rooms.plan_first, permissionMode 'plan', assertSafeOptions 는 plan 만 추가, [이대로 진행] 뒤엔 방의 원래 단계+승인 카드 적용, Claude Code 방 전용) ·
  / 메뉴의 내 프롬프트(custom:promptList). hubEvents 'cc:permission' 에 kind('tool'|'question'|'plan') 추가: 질문·계획은 방의 카드에서만 답할 수 있고
  알림·미니 상태창·작업 표시줄에는 버튼 없이 안내만(notifyAttention), 휴대폰에는 고정 문구+방 이름만.
  확인됨(시험 프로필 앱): 질문→답→이어가기, 계획 카드→진행→승인 카드 재등장, 고칠 점 말하기, 밖에서의 허용 시도 무시, / 메뉴 프롬프트 넣기.
  미검증: 질문·계획 때 Windows 알림·미니 상태창 실제 모습, 휴대폰 전송, 질문 여러 개·여러 개 고르기 화면, 방 설정 체크 눌러 보기, 설치된 앱.
- 영역 간 연결: main 은 src/main/events.ts(hubEvents), 렌더러는 src/renderer/layout/appBus.ts,
  앱 위에 그리는 패널은 src/renderer/layout/overlay.ts 의 useOverlay(true) 필수.

## 1단계 결과 원문 (CLAUDE.md 에서 옮김, 2026-11-14. 스텁은 2단계에서 모두 채워짐)
- webview-integrator
  - src/main/views/index.ts: applyLayout(payload) 가 렌더러 칸 좌표를 받음 → WebContentsView 생성·배치·숨김 구현.
    payload.visible=false 면 모든 뷰 숨김 (분할선 드래그·앱 팝업이 열렸을 때. 네이티브 뷰가 항상 위에 그려지기 때문)
  - src/main/services/index.ts: listServices() 는 id/name/url 만 반환하는 스텁 → 전체 스키마·services.user.json 병합
  - config/services.default.json: id/name/url 만 있음 → selectors·permissions·usage 채우기
  - src/preload/site.ts: hubSite.report 만 노출 (main 쪽 ipcMain.on('site:report') 수신·발신자 검증은 미구현)
- usage-tracker-dev: src/renderer/layout/StatusBarSlot.tsx 의 자리 표시를 ../StatusBar 컴포넌트로 교체
- customization-dev: styles.css 의 :root CSS 변수가 테마 대상. 앱 위 팝업/대화상자를 열 때는
  AppLayout 의 overlayOpen 처럼 views 를 숨겨야 가려지지 않음
- 공통: IPC 채널은 src/shared/ipc/<영역>.ts 의 *Invoke/*Events 에 추가 → main 은 src/main/ipc/handle.ts 의
  handle() 로 등록하고 src/main/ipc/index.ts 에 register 한 줄 추가. 렌더러는 window.hub.invoke(채널, 값)
- DB 마이그레이션: src/main/storage/migrations/NNNN_<영역>.sql 파일만 추가하면 자동 적용
- 배포 시(qa-packager): resources/icon.png 를 패키지에 포함해야 함(트레이·창 아이콘), better-sqlite3 는 asarUnpack

## 2026-11-14 토큰 절약 기능 (계획: 1~7번, 빌드 통과·앱 시작·마이그레이션 0018 적용 확인, 미커밋)
- 1 가계부(usage-tracker-dev): src/main/usage/ledger.ts·ledgerCore.ts, config/ledger.default.json, usage:ledger, UsageCard "가계부" → Ledger.tsx.
  ~/.claude/projects/**/*.jsonl 읽기 전용, message.id 전역 중복 제거, 증분 캐시 userData/ledger.cache.json(CACHE_VERSION 2). Claude 만.
- 2·3·5(claude-code-dev): 0018_cc_saver(concise, trim_output, 기본 0), cc:setSaver, cc:instructionWeight, tokenSaver.ts, trimOutput.ts(wrapCommand, %TEMP%\aihub-logs),
  instructionWeight.ts(크기만), TokenSaver.tsx, RoomDialog 체크박스·ChatView 칩. 명령 줄이기는 PreToolUse updatedInput(allow 안 씀), 카드·규칙은 원래 명령 기준.
- 4·7(claude-code-dev): ContextHint 절대량 기준(absoluteWarnTokens 120000, 방별 그만 보기), suggestModel.ts + Composer 1회 제안(대화 2만 토큰 이하·첨부 없음·큰 모델만),
  cc:saverHints, cc:setModelHint, cc:handoff model/effort.
- 6(총괄): config/mcp-presets.default.json 에 serena / serena-codex (공식 clients 문서 기준, uv + serena-agent 필요).
- 미검증: 감싼 명령의 실제 CLI 실행·추가 승인 여부(사용자 settings 의 Bash 허용 규칙과 불일치 가능), 간결 문구 효과, 각 화면 모습, 작은 모델로 새 방 흐름, 가계부 패널 실제 표시.

## 2026-11-14 조용한 시간 (총괄 직접, 타입 검사·빌드·판정 로직 시험 통과, 미커밋)
- settings.json alerts.quiet { enabled(기본 꺼짐), start "23:00", end "07:00" }. 판정은 src/main/activity/quiet.ts (순수 함수, 자정 넘김 지원, 시작=끝이면 적용 안 함).
- 조용한 시간 안: 소리 없음(playSound), 승인·질문·계획 윈도우 알림은 silent 로 그대로 뜸, 휴대폰 푸시는 보내지 않고 개수만 셈(phone.ts held, 앱 종료 시 사라짐).
- 끝나면 30초 점검(flushQuietDigest)에서 "조용한 시간 동안 알림 N건" 한 번 전송(개수만, 방 이름 없음). 설정 화면: 알림·소리 > 조용한 시간 쓰기.
- 미검증: 설정 화면 모습, 실제 소리 꺼짐, 조용한 시간 끝난 뒤 휴대폰 모음 알림 도착.
- 참고: "한도 가까우면 다른 방 제안"은 이미 있음(Handoff.tsx HandoffBanner, LimitAdvisor.tsx). 새로 만들지 않음.

## 2026-11-15 0.2.0: 점검표·백업·오류 표시·다시 시도·AI 풀이 (타입 검사·빌드 통과, 미커밋)
- 1(총괄): package.json 0.2.0, docs/QUICK_CHECK.md(먼저 5개 + 새 기능 4개).
- 2(electron-shell-dev): src/main/storage/backup.ts·backupCore.ts. <userData>\backups\<YYYY-MM-DD>\hub.db + settings.json, 최근 7개, 시작 30초 뒤·3시간마다 날짜 확인.
  시작 때 openDbWithRecovery(quick_check 실패 → 되돌리기/그대로 열기/끝내기, 손상 파일은 .broken-<시각> 으로 보존). IPC shell:backupNow/backupInfo/backupOpenFolder, 설정 > 일반.
  확인: AIHUB_PROFILE=test 로 띄워 36초 뒤 백업 폴더 생성됨(hub.db 290KB, settings.json). 미검증: 손상 대화상자·되돌리기 흐름, 설정 화면 모습. 주의: quick_check 는 DB 가 아주 커지면 시작이 느려질 수 있음.
- 3a(usage-tracker-dev): ActivityTarget.failed, ActivitySnapshot.failedServices. 작은 상태 창·탭 점·방 목록 점(RoomList, 총괄) 빨간색 "오류로 멈춤", 트레이 "오류 N", 토스트 제목. 한도 토스트는 조용한 시간에 silent + 클릭 시 메인 창.
- 3b·4(claude-code-dev): ErrorRetry.tsx([다시 시도], 한도 오류·실행 중엔 숨김), config/error-explain.default.json(+ user 파일 병합), cc:errorExplain.
  explainAi.ts + cc:explainPermission(haiku 1회, 카드 내용만 전송, 판정·권유 문장 삭제, requestId 별 1회). handoff.ts 의 askSmallModel 재사용.
  미검증: 화면에서 버튼 동작, 실제 오류 문구가 기본 패턴에 맞는지.

## 2026-11-15 MCP 추가 전 "프로그램 없음" 안내 (총괄 직접, 타입 검사·빌드·로직 시험 통과, 미커밋)
- 배경: Serena 프리셋을 추가했는데 uv / serena-agent 가 없어 연결이 바로 끊김(Connection closed).
- src/main/claudeCode/onPath.ts(isOnPath, 순수 함수) + mcp.ts preview(): stdio 프로그램을 앱의 PATH 에서 못 찾으면 CcMcpPreview.missing 을 채움. 추가는 막지 않음.
- config/mcp-presets.default.json 프리셋에 "install"(설치 방법) 추가: serena, serena-codex, context7, ccusage. Mcp.tsx 확인 창에 경고 + 설치 방법 표시.
- .serena/ 는 .gitignore 로 제외(PC별 설정). 미검증: 확인 창 모습.

## 2026-12-04 0.8.6: AI 도구 자동 업데이트 + 업데이트 소식 (claude-code-dev, 타입 검사·빌드·순수 로직 시험 통과, 미커밋)
- 새 파일: src/main/claudeCode/toolUpdateCore.ts(순수 로직), toolUpdate.ts(실행·일정·IPC), toolGate.ts(설치 중 막기·작은 모델 질문 수), src/shared/ipc/toolUpdate.ts(cc:toolUpdState/Settings/Check/Install, cc:toolNewsSummarize, 이벤트 cc:toolNewsOpen), src/renderer/ClaudeCode/ToolUpdate.tsx(도구 점검 칸 + ToolNewsHost 소식 창), config/tool-update.default.json(+ %APPDATA%ai-hub	ool-update.user.json). 상태: userData/tool-update.json(도구별 버전·실패한 날·마지막 결과, 소식 최근 8개).
- 연결 수정: runner.ts startRun(toolStartBlock), review.ts(검토 시작 때 toolStartBlock, activeReviewCount), handoff.ts askSmallModel(모델 인자, beginSmallAsk/endSmallAsk), claudeCode/index.ts(register), shared/ipc/index.ts(새 영역 합치기), Health.tsx(칸 추가), layout/AppLayout.tsx(<ToolNewsHost/> 한 줄), health.css. Unity 업데이트 동작은 그대로(unityUpdateCore 의 compareVersions/nextDue 등만 가져다 씀).
- 동작: 시작 180초 뒤·24시간마다 확인. Claude Code = 앱의 claude.exe --version vs `npm view @anthropic-ai/claude-code dist-tags --json`(~/.claude/settings.json autoUpdatesChannel, npm 없으면 CHANGELOG 첫 버전), 설치 `claude.exe update`. Codex = 설정 경로 없고 exe 가 `npm root -g` 안(@openai)일 때만 `node npm-cli.js i -g @openai/codex@latest`(셸 없음), 아니면 새 버전 알림 1번(버전마다). Antigravity = agyAllowed() 일 때 버전 기록, 오르면 소식만.
- 안전: 방 실행(채팅·회의·예약·비교·캐시 유지 모두 runs)·자동 검토·작은 모델 질문이 없을 때만, Codex 는 PC 에 codex.exe/codex-code-mode-host.exe/codex-command-runner.exe 가 없을 때만(tasklist). 미루면 30분 뒤 또는 실행 끝난 1분 뒤. 설치 실패한 날은 자동 재시도 없음([지금 업데이트]는 됨). 설치 중엔 Claude·Codex 새 실행·검토·작은 모델 질문 거절(도우미 MCP 가 서로 부르므로 둘 다). 설치 뒤 exe 캐시 비움.
- 소식: 버전이 오르면(앱이 올렸든 밖에서 바뀌었든) Claude=CHANGELOG.md 의 (이전, 새] 구간, Codex=npm 정식 버전 목록으로 구간을 정하고 api.github.com releases/tags/rust-v<버전> 최대 8개. 허용 호스트 raw.githubusercontent.com·api.github.com 만, https, 리다이렉트 거부. haiku(askSmallModel: 도구 없음·settingSources []·tmp 폴더)로 쉬운 한국어 3부분 요약(프롬프트는 config summaryPrompt), 끄기 가능·실패 시 원문. 알림 1번 → 클릭하면 소식 창.
- 시험: 순수 로직 54개 항목(가짜 설치 흐름: 성공·파일 잠김·버전 그대로·시간 초과·예외, 판정, 설정 병합·URL/모델 거절, 상태 파일 검사), 실제 CHANGELOG 구간 자르기(2.1.332→336 = 4개 버전), 실제 npm dist-tags·codex versions·npm root -g(node+npm-cli.js), GitHub 태그 rust-v0.174.0 받기, tasklist 세기. 참고: Claude CHANGELOG 은 버전당 2~4만 자라 요약에는 앞 24000자만 보냄.
- 미검증: 실제 `claude update`·npm 설치(사용자 PC 를 바꿔서 실행 안 함, ~/.claude.json autoUpdates:false 상태에서 claude update 가 되는지 포함), haiku 요약 품질, 앱 화면(도구 점검 칸·소식 창·알림 클릭), 일정 타이머.

## 2026-12-04 0.8.7: AI 도구 업데이트 안전장치 (claude-code-dev, 타입 검사·빌드·순수 로직 시험 통과, 미커밋)
- 바뀐 파일: src/main/claudeCode/toolUpdateCore.ts(pickTarget·publishTimes·waitText·ageText, claudeUserPrefs·isNativeClaude, codexSdkLag·claudeSdkLag·sdkDaysLag, toolRollbackFlow·rollbackTarget·recentUpdate, 상태에 target/targetWhy/latestAt/waitMs/prevVersion/skipVersion, 결과에 kind), toolUpdate.ts(뒷부분 다시 씀), src/shared/ipc/toolUpdate.ts(cc:toolUpdRollback, cc:toolUpdRecent, ToolUpdTool 새 필드), src/renderer/ClaudeCode/ToolUpdate.tsx(ToolConfirm, 되돌리기 버튼, RecentUpdateHint), ErrorRetry.tsx(최신 오류 아래 RecentUpdateHint 한 줄), health.css, config/tool-update.default.json.
- 1) 기다리기: Claude 채널 = ~/.claude/settings.json autoUpdatesChannel, 없으면 config tools.claude.channel(기본 stable). npm `time` 으로 나온 시각을 읽어 minAgeDays(Codex 2, Claude 0) 지난 버전만 자동 설치(target). 더 새 버전은 "N일 뒤 자동으로 설치" 로만 표시. [지금 업데이트]는 최신 설치, 확인 창에 "나온 지 N시간". native Claude(~/.claude.json installMethod=native 또는 ~/.local/bin/claude.exe)는 `claude install <버전>` 으로 고른 버전을 정확히 설치(채널 차이 방지), 아니면 `claude update`.
- 2) 되돌리기: 앱이 올린 성공 결과 뒤 prevVersion 기억, 같은 버전에 머무는 동안 [이전 버전으로 되돌리기](도구 점검 칸·소식 창·오류 카드). Claude: `claude install --help` 로 [target] 에 특정 버전 지원 확인 → native 일 때만 `claude install <이전> --force`, native 가 아니면 버튼 없이 안내 문구. Codex: npm i -g @openai/codex@<이전>. 되돌린 버전은 skipVersion: 자동 설치가 다시 깔지 않고 더 새 버전이 나오면 대상. 쉴 때만·설치 중 막기 규칙 같음(toolGate).
- 3) 요약 맥락: config aihubFeatures(14줄, 약 580자, 1500자 상한)를 {features} 로 보냄. 프롬프트는 새 기능마다 [AI Hub 방에서 바로]/[터미널에서만]/[확실치 않음] 표시, 모르면 [확실치 않음]. 자리표시자는 한 번에 바꿔 내역 안 {features} 같은 글이 다시 바뀌지 않음.
- 4) SDK 뒤처짐: 앱의 node_modules/<SDK>/package.json(패키지 앱에선 app.asar 안, electron-builder.yml 이 SDK JS 는 포함) 읽음. @anthropic-ai/claude-agent-sdk 0.3.322 에 claudeCodeVersion 2.1.322 필드 있음 → CLI 와 같은 major.minor 면 패치 차이 > 20 일 때 경고(필드 없으면 npm 날짜 차이 > 21일). @openai/codex-sdk 0.167.1 은 CLI 와 번호가 같이 감 → minor 차이 > 5 경고. 도구 점검 칸에 "... SDK 올려줘 라고 요청하세요". 오류 카드: 그 방 도구가 recentUpdateHours(48) 안에 업데이트됐고 오류가 그 뒤면 "최근 X 업데이트 후 생긴 문제일 수 있어요" + [되돌리기].
- 5) ~/.claude.json autoUpdates:false 면 Claude 자동 설치 안 함, 새 버전 알림 1번(버전마다) + [지금 업데이트], 칸에 "Claude Code 설정에서 자동 업데이트가 꺼져 있어 알림만 해요" (respectClaudeAutoUpdates, 기본 true). 이 PC: autoUpdates false, installMethod native, autoUpdatesChannel latest(설정 파일에 적혀 있어 config stable 보다 우선). `claude update --help`·`claude install --help` 에는 autoUpdates 꺼짐 때 막힌다는 정보 없음.
- 시험: 0.8.6 시험 54개 + 새 41개 모두 통과(실제 npm time 으로 Codex 대상 0.173.0 / 최신 0.174.0 대기, 되돌린 버전 건너뛰기, 실제 ~/.claude.json 읽기, 실제 SDK 필드 비교, 가짜 되돌리기 흐름). tsc·npm.cmd run build 통과.
- 미검증: `claude install <버전>`·`--force` 의 실제 동작(설정 채널·autoUpdates 를 바꾸는지 포함), npm 되돌리기 실제 실행, Claude 자체 자동 업데이트가 켜진 PC 에서 되돌린 뒤 다시 올라가는지, 오류 카드·확인 창·소식 창 화면, haiku 가 표시 규칙을 지키는지.

## 2026-12-04 0.8.8: [SDK 올리기] 버튼 (claude-code-dev, 타입 검사·빌드·순수 로직 시험 통과, 미커밋)
- 바뀐 파일: src/main/claudeCode/toolUpdateCore.ts(SDK_PKG, sdkProjectCheck, okProjectDir, pickClaudeSdk, sdkBranch, sdkUpgradePrompt, sameDir, 설정 sdkUpgrade 병합), toolUpdate.ts(sdkWarn 은 뒤처짐 문장만, sdkProject/sdkView/sdkPlan/sdkStart/sdkPickFolder, IPC 3개), src/shared/ipc/toolUpdate.ts(ToolSdkUpgrade, ToolSdkPlan, ToolUpdView.sdkUpgrade, cc:toolUpdSdkPlan/cc:toolUpdSdkStart/cc:toolUpdSdkPickFolder), src/renderer/ClaudeCode/ToolUpdate.tsx(SdkUpgradeRow·SdkConfirm, 도구 점검 칸과 소식 창), Health.tsx·Mcp.tsx(방으로 이동하면 도구 점검·MCP 창 닫기 onLeave), config/tool-update.default.json(sdkUpgrade.roomName/prompt), package.json 0.8.8.
- 동작: SDK 경고 아래 [SDK 올리기] → main 이 버전 계산(Codex: `npm view @openai/codex-sdk@<설치 CLI> version` 로 있는지 확인 후 같은 버전 / Claude: `npm view @anthropic-ai/claude-agent-sdk@>=<지금> version claudeCodeVersion --json` 에서 claudeCodeVersion ≤ 설치 Claude Code 인 가장 높은 버전, node+npm-cli.js 셸 없음) → 확인 창(패키지·몇→몇·방·브랜치·승인 카드·토큰 조금) → 소스 폴더에서 이름이 roomName 인 Claude 방을 찾거나 새로 만듦(permission 'ask', model default) → startRun 으로 요청 보냄 → 렌더러가 upsertRoom + goToRoom. 그 방이 실행 중이면 버튼 '진행 중' + [방 보기]. 도구 업데이트(설치·되돌리기) 중이면 거절.
- 소스 폴더: 개발 실행(!app.isPackaged)은 app.getAppPath() 부터 위로 4단계 안의 ai-hub 저장소, 설치 앱은 user 파일 sdkUpgrade.projectDir(기본 파일 값은 무시, 드라이브 절대 경로만). 없으면 [소스 폴더 지정](main dialog, ai-hub+.git 확인 뒤에만 저장), 틀리면 안내 한 줄 + [소스 폴더 다시 지정].
- 보안: 렌더러는 'claude'|'codex' 만 보냄. 폴더·버전·문구는 main. 문구 자리표시자 값은 두 SDK 이름·x.y.z 만, 아니면 보내지 않음. 방 권한은 승인 카드 모드, 문구에도 bypassPermissions/danger-full-access 금지 명시.
- 시험: 순수 로직 46개(폴더 판정, 경로 거절, 실제 npm 결과로 Claude SDK 고르기 2.1.336→0.3.336·2.1.322→0.3.322, 자리표시자 채우기·잘못된 값 거절, 설정 병합) 통과. 문구 7번 Electron better-sqlite3 확인 명령 실제 실행 { ok: 1 }. tsc·npm.cmd run build 통과.
- 미검증: 실제 방 생성·요청 실행(토큰·저장소 변경 때문에 안 함), 확인 창·버튼 화면, 설치 앱의 폴더 대화상자, 방의 AI 가 문구 순서(브랜치·멈춤·dist)를 지키는지.

## 2026-12-07 0.8.9: Antigravity MCP 맞추기 + Antigravity 도우미 (claude-code-dev, 타입 검사·순수 로직 시험 통과, 미커밋)
- 근거: Google Antigravity 약관 6항·FAQ·MCP·headless 문서(2026-12 확인). 고치지 않은 agy 를 공식 방법(`agy mcp ...`, `agy -p`)으로, 다른 프로그램의 도구·하위 에이전트로 부르는 것은 허용. 자격 증명 직접 사용·raw model proxy·이용권 공유는 금지 → 앱은 agy 만 실행하고 ~/.gemini 의 자격 증명 파일은 읽지 않음.
- MCP 맞추기(Antigravity 세 번째 칸): src/main/claudeCode/mcpCore.ts(parseAgyConfig, parseAgyList, agyTarget, buildAgyAdd, buildAgyRemove, AGY_LIST_ARGS), healthCore.ts(agySource·agySide·agyEntries, compareMcp 가 {claude, codex, antigravity?} 3칸, pickSource/cannotTake, buildSyncSpec 이 agy 대상도 만듦, presets.antigravity), mcp.ts(agyMcpList/Preview/Add/Remove, job() 이 'antigravity' 도 실행(spawnOf=agySpawn, spawn 직전 agyAllowed 재확인), cc:mcpCancel 에 antigravity), mcpSync.ts(compare 에 agyOn, plan 이 출처 선택(claude→codex→antigravity 순), cc:mcpSyncAgyRemove), src/shared/ipc/health.ts(McpSyncEngine, kind 'partial', copyTo 배열, cannot, agyRemovable, agyOn, antigravityError), cc.ts(CcMcpEvent.engine 에 antigravity), src/renderer/ClaudeCode/McpSync.tsx(켜졌을 때만 Antigravity 칸, 대상별 [OO 에도 추가], [Antigravity 에서 빼기] 확인 창), Mcp.tsx(버튼 설명), config/health.default.json(presets.antigravity {}).
  - 목록: `agy mcp list`(집 폴더에서, 40초) 로 이름 + 전역 ~/.gemini/config/mcp_config.json(읽기 전용, 4MB 이하) 으로 내용. 파일이 내용을 우선, list 에만 있는 이름은 '내용 모름' 줄(옮기기 없음). 둘 다 못 읽으면 오류 표시. 작업 폴더 .agents/mcp_config.json 은 비교하지 않음.
  - 추가: stdio `agy mcp add [-e K=V]... <name> -- <command> [args...]`, http `agy mcp add -t http <name> <url>`. 헤더·비밀 env 는 옮기지 않고 이름만 안내(agy 쪽은 "터미널에서 agy mcp add -H" 안내). SSE·ws·옛 형식(sseUrl/httpUrl)은 이유 표시. cwd 는 옮기지 않고 안내. 인수에 --context 가 있으면(Serena 등) 확인 안내.
  - 꺼져 있으면 Antigravity 칸·명령·파일 읽기 모두 없음.
- Antigravity 도우미: resources/aihub-agents-mcp.cjs(toolNames 에 ask_antigravity, 설정 settings.json antigravity.enabled 와 subagents.json antigravityHelper 를 매번 읽음 — tools/list 와 호출 직전 둘 다, agyArgs = `-p <prompt> --output-format stream-json --mode plan [--model]`(allowEdits 무시, --conversation 없음), assertAgyHelperFlags 화이트리스트(-p/--output-format json|stream-json/--mode plan/--model 만, 각 1번, 모드 고정 필수)), subagents.ts(runtime 의 agy = 두 스위치 다 켜졌을 때만 agySpawn, setAgyHelper + cc:subagentSetAgy, 상태에 antigravityHelper), subagentsCore.ts(helpersFor, antigravityHelper), config/subagents.default.json(antigravityHelper false), cc.ts(CcSubagentStatus.antigravityHelper, 채널), Mcp.tsx 도우미 카드에 스위치(Antigravity 꺼져 있으면 켤 수 없음).
  - 시간 제한·작업 폴더(cwd 검사)·동시 2개·재귀 막기(AIHUB_SUBAGENT_DEPTH)·로그 안 남김은 ask_codex 와 같음. toolGate 는 Claude/Codex 설치 때만 막는 것이라 agy 에는 해당 없음(Antigravity 는 자동 설치 안 함).
  - flagsCore.ts(총괄) 의 assertSafeAgyFlags 는 .cjs 에서 못 불러서 같은 규칙을 스크립트에 둠. 시험에서 스크립트가 만든 인자가 flagsCore.assertSafeAgyFlags 도 통과하는지 확인.
- 시험: 가짜 값 21개 통과(실제 agy 1.5.25 의 빈 목록 출력, 목록 글·JSON 형식, 설정 파일 4종, add/remove 인자·거절·비밀 가림, 3칸 비교(SSE·옛 형식·앱 관리·한쪽 오류), agy 대상 복사 계획, 도우미 도구 목록·옵션·인자·화이트리스트 9가지 거절). 도우미 스크립트를 가짜 데이터 폴더로 실제 stdio 실행해 tools/list(꺼짐: ask_codex 만 / 둘 다 켜짐: +ask_antigravity / 도우미만 꺼짐: ask_codex 만)와 꺼졌을 때 호출 거절 확인(agy 는 실행 안 함). 실제 `agy mcp list` 는 읽기만 실행: "No MCP servers configured.".
- 미검증: 서버가 있을 때 `agy mcp list` 출력 모양(파서는 보수적으로 읽고 설정 파일로 보완), 집 폴더에서 `agy mcp add` 가 전역 파일에 쓰는지, agy mcp add/remove·`agy -p --mode plan` 실제 실행(약관·사용자 설정 변경 때문에 사용자가 켠 뒤 직접 확인), plan 모드 답이 계획만인지 답변인지, 화면.

## 2026-12-08 0.9.0 모니터 맞춤: 창 맞춤 + 앱 배율 + 반응형 탭 줄 (electron-shell-dev, 타입 검사·빌드·순수 로직 시험·실제 창 캡처 통과, 미커밋)
- 창 맞춤(버그): windows/fitCore.ts(순수: pickDisplay, fitInto, restoreFit) + windows/monitor.ts. 저장된 창 위치·크기를 그 위치 모니터 작업영역 안으로 줄이고 옮겨서 복원(최소 800x500, 작업영역이 더 작으면 그 크기). 이후 'move/resize' 가 멈춘 뒤(350ms)·display-metrics-changed/removed/added 때, 창이 작업영역보다 크거나 제목줄이 어느 모니터에도 안 걸리면 다시 맞춤. 최대화·전체화면·최소화·숨김은 안 건드림. 150% 배율에서 윈도우가 폭을 1px 올림해서 3px 여유를 둠(안 두면 무한 재맞춤 가능).
- 앱 배율: windows/zoomCore.ts(단계 67/75/80/90/100/110/125/150, 키 "작업영역WxH@배율" 예 1281x672@1.5), settings.display.zoomByMonitor(없으면 100). 적용은 메인 webContents.setZoomFactor 가 아니라 렌더러 preload 의 webFrame.setZoomFactor(window.hub.setZoomFactor): setZoomFactor 는 같은 페이지를 여는 작은 창(빠른 질문·미니)에도 번질 수 있어서. 메인은 값만 정해 shell:zoom 이벤트로 보냄(shell:zoomGet/zoomSet 채널). 창이 다른 모니터로 가면 그 모니터 값 적용.
- 단축키: 앱 메뉴 항목(숨은 메뉴, 웹뷰 포커스에서도 동작). 기본 Ctrl+= / Ctrl+- / Ctrl+0, 추가로 Ctrl++ ·숫자패드. settings.shortcuts.zoomIn/zoomOut/zoomReset 로 설정 > 단축키에서 변경 가능.
- 웹뷰 좌표: 렌더러가 보내는 bounds 는 CSS px 이므로 SplitView 에서 배율을 곱해 창 px 로 보냄(layout/zoom.tsx useZoomFactor). 100/90/150% 에서 실제 view.getBounds() 가 pane-body 위치와 맞는 것 확인.
- 설정 > 일반: "화면 배율 (이 모니터)" 선택 + 지금 모니터 표시, "앱 버전 · 업데이트 확인"(좁을 때 숨는 버전 칩 대신). 배율이 바뀌면 탭 줄 가운데에 "배율 90% (이 모니터)" 1.8초.
- 탭 줄 반응형(TabBar.tsx, layout/tabFit.ts, layout/tabbar.config.json compactBelow 1500, styles.css): 줄 자체 너비 기준(ResizeObserver). 좁으면 버전 칩(새 버전·진행 중이면 계속 보임)·외부 링크 아이콘 숨김, 분할 개수·방향·프리셋을 [보기 ▾] 메뉴 하나로, 비활성 탭 이름 120px 말줄임(활성 탭은 전체). 어느 너비든 안 들어가는 탭은 [⋯] 메뉴(숨은 측정 줄로 탭 자연 너비를 재서 fitTabs). 예전의 가장자리 흐림·가로 스크롤은 없앰. 메뉴는 useOverlay(true).
- 하단 상태바는 이미 없어진 상태(StatusBar 는 훅과 사용량 패널만). 창 맞춤으로 아래가 잘리던 문제가 해결됨.
- 시험: 가짜 디스플레이 시험(창 맞춤 7·배율 키/단계·탭 맞추기), 실제 창 캡처(포터블 1281x672@150%·27인치 1920x1032, 100/90/125/150%), Ctrl+- 를 실제 키 입력(SendKeys)으로 웹뷰 포커스 상태에서 확인.

## 2026-12-08 Claude Code 탭 좁은 화면 맞춤 (claude-code-dev, 타입 검사·순수 로직 시험·실제 창 캡처 통과, 미커밋)
- 기준: 모든 판단은 그 영역의 실제 크기(ResizeObserver·container query). 창 너비·앱 배율과 무관. 숫자·우선순위: src/renderer/ClaudeCode/narrow.config.json (빌드 때 들어감).
- 방 머리줄(HeadOverflow.tsx, headFit.ts planHead): 매번 칩 너비를 긴 글자/짧은 글자 둘 다 재서 ① 그대로 ② 짧게(.cc-head.compact: 모델 '· 추론 …', 권한 '· 규칙 N', '계획 먼저'→'계획', 결과물·비교 아이콘만, 대화 % 막대 숨김) ③ 덜 중요한 칩부터 [⋯] 메뉴(useOverlay(true), 바깥 클릭·Esc·방 바꾸면 닫힘). 우선순위 ctx(대화 %) > model > perm > plan > unity > compact(정리하기) > compare > saver > gallery > wide(↔). ⚙·목록 버튼은 항상. 방 이름 최소 150px, 여유 160px 없으면 짧게(spareMinPx). 대화 용량은 ContextMeter part="meter"/"action" 로 막대와 [정리하기]를 따로 둠. AI 회의 탭은 예전 HeadTools 그대로.
- 왼쪽 목록: 폭 끌어서 조절(SideResize.tsx, 기본 220·최소 150·최대 420·대화 칸 절반 이하, 엔진별 기억 `<cc|codex|agy>.rooms.width`, 두 번 누르면 기본, ←/→, 드래그 중 useOverlay). Ctrl+B = 포커스가 있는 칸의 방 목록 접기/펴기(기존 저장 방식 그대로). 방 줄 설명 첫 줄에 전체 방 이름.
- 사용량 한도: 늘 펼침. 목록 높이 720px 이하면 5시간·주간 막대를 한 줄에 나란히, 초기화 시간은 설명으로, 한도 도우미 체크 줄은 머리줄 타이머 스위치로.
- 토큰 사용량: 목록 높이 < 720px 면 한 줄("▸ 토큰 오늘 1964만 · $12" + 오늘 한 일·가계부 아이콘, 어제 활동이 있으면 달력 아이콘에 점 → 어제 한 일)로 접혀 시작, 누르면 펼침(제목 누르면 다시 접힘). 선택은 낮은/높은 목록 따로 기억(`<prefix>.usage.tokOpen.short|tall`). 카드는 목록이 낮으면 안에서 스크롤(아래 잘림 없음). 예전 높이 560/400 숨김 규칙은 AI 회의 카드용만 남김.
- "→ 'X' 방으로 이어갔어요" 반복: 사용자 DB 확인 결과 버그 아님 — 같은 방에서 40초 안에 3번 이어가기(앞 2개 방은 나중에 지움). 화면에서 연속된 같은 이름·방향 안내는 1개로(남아 있는 방을 가리키는 최신 것, headFit.ts repeatedLinkIds). main handoff.ts: 같은 방 이어가기가 진행 중이면 두 번째 요청 거절(inFlight), 새 방 이름 "(이어감) (이어감)" 대신 "(이어감 2)", "(이어감 3)"(continuedName).
- 입력창 위 다시 읽기 안내: 대화 칸 820px 이하면 "새 방으로"·"그만 보기", 640px 이하면 문구 한 줄 + 버튼 아랫줄.
- 시험: 순수 로직(planHead 4가지, repeatedLinkIds 4가지, continuedName 5가지) 통과. AIHUB_PROFILE=ccshot(시험 DB 복사본에 방 16개·이어감 안내 3개·간결/출력 줄임) 으로 실제 창 캡처: 1280x672(짧은 글자, 토큰 접힘, 목록 430px), 900x640(⋯ 메뉴), 1920x1032(전부 그대로·토큰 펼침), 배율 90%·125%. 목록 폭 끌기 220→300·두 번 눌러 220, Ctrl+B 접기/펴기 확인(합성 이벤트).
- 미검증: 사용자 실제 화면(15.5인치 150%), 메뉴 안 모델·정리하기 창 위치를 직접 눌러 보기, Codex 탭 화면.

## 2026-12-09 0.9.1 작업실 옆 칸 (claude-code-dev, 타입 검사·빌드·순수 로직 시험 18개 통과, 미커밋)
- Claude Code / Codex / Antigravity 탭 오른쪽 옆 칸(기본 꺼짐, 방 머리 [작업실] 칩 또는 방 목록 머리의 아이콘). 모양은 docs/mockups/workroom.html "합의안": 머리(방 · AI + 지금 하는 일) → "모든 방 [내 답 필요 N건 ▾][문제 N건 ▾] AI N명 작업 중" → 방 상자마다 AI 가지(좁으면 세로 .vert, panel.wideAt 720px 이상이면 옆으로 .org). 상태 5가지(일하는 중·내 답을 기다림·문제 생김·대기 중·완료), 끝난 AI 3명 이상 접기, 할 일 목록 있을 때만 진행 막대. 보기만 하는 칸(승인·답변은 방 안 카드), 카드·목록 행을 누르면 그 방의 맨 아래(카드·진행 로그·오류가 있는 곳)로 이동(requestJump(roomId, -1)).
- 파일: main workroom.ts(cc:workroom / cc:workroomSeen / cc:workroomOutside, 메모리만 읽음·모델 호출 없음, 끝난 실행의 가지는 다음 실행까지 기억) + workroomCore.ts(순수), src/shared/workroomView.ts(순수: 머리 줄 고르기·접기·경과 시간·폭), 렌더러 Workroom.tsx·workroom.css, config/workroom.default.json(폭·문구·agentIcons, 사용자 값은 workroom.user.json), styles.css 에 상태색 변수(--st-*). "N분째 소식 없음"은 activity 의 오래 멈춤 판정(stalled)을 그대로 읽음. AI 종류 그림은 resources/ai-*.png 를 빌드 때 렌더러 묶음에 넣음(없으면 선 그림).
- 확인: node scripts/workroom-core.test.mjs, npm.cmd run build, 가짜 데이터로 옆 칸만 띄운 캡처(어두운·밝은 테마, 넓게·좁게, 높이 672, 끝난 AI 접힘). 미검증: 실제 앱 창 안에서의 모습·실제 실행 중 갱신·방 이동·폭 끌기·겹쳐 열기, 보조 Agent 가 실제로 도는 동안의 가지.

## 0.9.2 (2026-12-11) 작업실 배치 바꿈: 옆 칸 → 대화 자리 전체, 방 머리 알림 칩, 방 목록 상태 표시
- 이유: 방 목록·대화·작업실 세 칸을 같이 보면 좁고, 방이 많으면 더 불편(docs/mockups/layout-brief.md).
- 한 그림을 셋이 같이 씀: 렌더러 wrStore.ts 가 cc:workroom 을 한 번만 물어 작업실 화면·칩·방 목록이 나눠 써요(방 이벤트 때 + pollSeconds 마다, 작업실이 닫혀 있으면 1.2초에 한 번까지만). 스냅숏은 이제 모든 방을 담고(rooms), 작업실이 처음에 숨길 쉬는 방은 idleHidden, 방금 끝나고 아직 안 본 방은 recentDone 으로 알려 줘요. 요청 값은 { looking: 지금 대화가 보이는 방들 }(main 에서 개수·길이 검사) — 그 방의 끝난 실행은 "봤음"이 돼요. 쉬는 방 숨김·[쉬는 방 N개 보기]·보는 방 남기기는 화면 쪽 순수 함수 shownRooms 로 옮김.
- 알림 칩(WrAlert.tsx `.wr-alert`): 방 머리 줄(항상 보임, [⋯] 로 안 넘어감)·작업실 머리 줄·방을 안 고른 빈 화면 오른쪽 위. "내 답 필요 N · 문제 N"(waits / problems 개수, 모든 엔진·모든 방), 둘 다 0이면 안 그림. 누르면 아래로 목록(`.wr-alert-pop`, 바깥 클릭·Esc·창 크기 변경으로 닫힘, useOverlay), 줄(`.wr-trow`)을 누르면 그 방으로 이동(다른 엔진이면 탭도)+대화 맨 아래. 승인·답변 버튼 없음. 건수는 이 칩에만 있어서 작업실 안 "모든 방" 줄의 건수 버튼은 뺌.
- 방 목록(RoomList.tsx, 엔진 탭만): 줄마다 같은 그림에서 온 표시(`.cc-room-mark.st-wait|error|work|done`). "답 필요"·"문제"만 글자, 일하는 중·방금 끝남은 아이콘만, 나머지는 툴팁. 순서는 안 바뀜. 목록 위 [할 일 있는 방만](`.cc-todo-only`, aria-pressed; 해당 방이 없으면 비활성·저절로 꺼짐, 접힌 섹션의 방도 보임, 검색 중엔 숨김). 줄을 눌러 방에 가면 cc:workroomSeen 으로 "문제" 표시가 풀려요. AI 회의 탭은 예전 점 그대로.
- 작업실(Workroom.tsx `WorkroomView`, `.cc-workroom`): [작업실] 칩(`.cc-wr-chip`)이나 방 목록 머리 아이콘(`.cc-wr-open`)을 누르면 그 칸의 대화 자리 전체에 열림(대화는 가려 둘 뿐이라 스크롤·쓰던 글 유지). 닫기: 같은 버튼, [닫기](`.wr-close`), Esc(조합 중·창/메뉴/칩 목록 열림·글 상자 포커스·다른 칸 포커스일 땐 제외), 카드·칩 줄·방 목록 줄로 방에 갈 때. 방 상자는 1~3열 격자(`.wr-grid[data-cols]`, config view.colMinWidth 340 / view.maxCols 3, 순수 함수 gridFit), 상자 안 가지는 그 상자 폭으로 treeWide. 일이 있는 방(일하는 중·내 답 필요·문제)과 보는 방은 처음부터 펼침. 열림 상태는 기억 안 함.
- 지운 것: 옆 칸 폭 끌기·겹쳐 열기·폭 저장(useWorkroomPanel, panelFit, .wr-resize, localStorage cc.workroom.width / *.pane.N.workroom), config panel.*(view.* 로 바뀜. 사용자 파일의 panel.wideAt 은 계속 인정). narrow.config.json: workroom 우선순위 9→1.
- 확인: node scripts/workroom-core.test.mjs 24개 통과, npm.cmd run build 통과, 시험용 프로필 앱 창(1384x861)에서 작업실 열기·3열 격자·[쉬는 방 보기]·Esc 닫기·카드 눌러 방 이동·대화 머리 줄. 미검증: 칩·목록 표시가 실제로 뜨는 상황(허락 대기·오류 — 실제 실행 필요), 칩 목록 모습, [할 일 있는 방만] 켠 모습, 밝은 테마, 1280x672·분할 화면, 다른 엔진 탭으로 이동.

---

# 2026-12-11 CLAUDE.md 에서 옮김 (Agent 개편 때, 내용 그대로)

### 진행 상황 (전체 이력: docs/PROGRESS.md — 필요할 때만 읽을 것)
- 1~3단계 완료, 설치 파일 생성됨(npm.cmd run dist → release\AI-Hub-Setup-<버전>.exe, 서명 없음). 버전 0.5.1(2026-11-23: 자동 교차 검토(Claude↔Codex, 파일 바뀐 실행만, review.ts/reviewCore.ts, config/review.default.json, 0020, 기본 켜짐, 앱 안 전체 흐름 미검증), 그림 [수정] 버튼(cc:genImageAttach), 0.5.2: Claude 방 도우미 그림 카드(ask_codex 답의 generated_images 경로) + [프로젝트에 넣기](cc:genImageToProject), 0.5.3: 방 설정에서 검토 모델·추론 강도·검토 기준(focus) 고르기(review.user.json 에 저장), 0.6.0: 계획 검토(계획 카드 뜨면 Codex 가 검토, hubEvents cc:permission 감지, 앱 안 흐름 미검증), 0.7.0: 도구 점검(health.ts, config/health.default.json, Serena language_servers 고치기) + MCP 양쪽 맞추기(mcpSync.ts) + 방 템플릿(templates.ts, room-templates.json) + 결과물 모아보기(gallery.ts) + Unity 자동 컴파일 확인(unityCheck.ts, setAfterRun 여러 개). 모두 앱 안 화면 미검증. 0.7.1: Unity 자동 확인을 unity recompile 로(열린 에디터는 새 오류에 safe mode 안 됨, parseRecompile), 방별 끄기(unity.user.json autoCheckOffRooms), 도구 점검 시간초과 표시 수정. 0.7.2: 대화 스크롤이 중간에 멈추던 문제(늦게 그려지는 글·그림에 ResizeObserver 로 맨 아래 유지, ChatView·TeamChat). 0.7.3: Unity 칩 불=실제 에디터 연결 상태(1분마다·창 포커스 때 cc:unityStatus), recompile --timeout 맞춤. 사용자 PC 에 Unity CLI 1.0.1 설치·에디터 ready 확인. 0.7.4: 답변 속 내 PC 파일 링크 클릭(cc:openLocalFile, 그림만 열고 나머지는 폴더 표시, localFile*.ts), Codex 가 직접 합성한 그림(generatedImage, 세션 기록에만 있음) 카드(composed*.ts, userData/codex-images). 0.7.5: 파일 링크 중 문서·코드는 메모장으로 열기(파일:줄번호·UTF-16 허용), 결과 안내를 링크 바로 아래에, 역슬래시 경로 링크(.claude 등)가 깨지던 것 수정(rich/winLinks.ts, 숨은 Electron 창 실제 클릭으로 확인). 0.7.6: 웹 탭(Claude 웹)이 대화를 다시 그릴 때 가짜 "보냄·답변 완료" 알림이 뜨던 것 수정(inject/scripts/detect.js, 가짜 페이지 시뮬레이션으로 확인). 0.7.7: 웹 탭 "보냄"은 새 내용이거나 입력창에 글이 있었을 때만 인정(같은 메시지가 다시 그려져 생기던 가짜 "진행 중" 방지, detect.js isSend; Enter·보내기 클릭을 직접 감지(submitAt), 초안만 있는 경우·보낸 직후 사본·붙여넣고 바로 보내기 처리). 사용자 앱 화면은 미검증. 0.8.0~0.8.1(2026-11-29): 자동 실행 보기(앱 밖 claude 실행을 ~/.claude/projects 기록으로 읽기 전용 표시, watch*.ts, config/watch.default.json, 소식 받기=끝남·오래 멈춤 알림 hubEvents watch:event, 도구 줄 쉬운 말, STATE.md 류 자동 찾아 '지금' 칸, 실행이 끝났을 때만 다음 실행으로 넘어감), 포커스 진단(설정>일반, windows/focusDiag.ts, %APPDATA%\ai-hub\focus-diag.log, 기본 꺼짐). 둘 다 앱 화면 미검증, 입력창 포커스 풀림 원인 미확인. 0.8.2(2026-12-01): 토큰 사용량 카드에 앱 밖 실행(claude -p 자동 실행·터미널) 합산(CcUsageSummary.outside, usage/ledger.ts outsideUsage, 기록의 entrypoint 가 sdk-ts 가 아닌 대화, 실제 기록으로 계산 확인·카드 화면 미검증; 보조 Agent 토큰도 합산(FileAgg.sub), 앱 밖 비용은 요금표로 추정(config/ledger.default.json prices), 방 비용은 누적값이라 실행별 증가분으로 합산(rooms.costDelta/runCosts — 기록의 costUsd 는 대화 누적 그대로 저장)). 0.8.3(2026-12-02): Unity 도구 자동 업데이트(unityUpdate*.ts, 도구 점검 화면, cc:unityUpd*, userData/unity-update.json; 시작 150초 뒤·24시간마다 self-update --check, Unity 안 쓸 때만 self-update -y + skill sync, 실패한 날 재시도 없음, 되돌리기·릴리스 노트, 프로젝트 패키지는 알림+[올리기](cc:unityAction upgradePipeline)만; 업데이트 중엔 Unity 방 새 실행 거절(unityStartBlock), [올리기]는 그 프로젝트 작업·컴파일 확인 중 거절, 되돌린 뒤에도 skill sync). 실제 설치·되돌리기·앱 화면 미검증. 0.8.4(2026-12-02): 캐시 만료 전 안내(Claude 방만, cacheWarn*.ts, 0022 cache_warn 방별 끄기, token-saver.default.json cacheWarn; 마지막 실행 끝+50분·20만 토큰 이상이면 방 위 띠+앱 밖이면 알림 1번, [정리해 두기]=compactRoom / [2시간만 유지]=55분마다 '캐시 유지' 태그 메시지(keepAlive 실행: 도구 거절·계획 모드 없음·완료 알림 없음, 직접 보내기·실행·[그만]·실패·앱 종료 때 멈춤, 한도 가까우면 버튼 비활성, 보내기 직전에도 main 에서 한도·2시간 끝 다시 확인) / [그냥 두기]; 캐시 1시간은 마지막 모델 호출 시작(run.lastCallAt) 기준; 앱 켜진 동안만, 가짜 함수 흐름 시험만, 실제 실행·앱 화면 미검증). 0.8.5(2026-12-03): Codex 방 답변이 링크한 내 PC 그림 파일(방 작업 폴더 안·이번 실행 중 생김·답변 끝쪽 10개, 예: 그림으로 만든 GIF)을 '완성 파일' 카드로 표시(postLinkedImages, 사본은 codex-images, [폴더]는 원본 위치 StoredGenImage.orig), 이때 generated_images 그림은 '작업 재료' 로 표시(완성 파일과 내용이 같으면(sha256 앞 32자=사본 이름) 원본은 생략, 내용 키는 앱 켜진 동안 캐시; 완성 파일은 같은 위치+같은 내용일 때만 생략(rooms.postedLinkedPairs), 새 폴더에 저장하면 새 카드). 경로만 든 인라인 코드(`C:\...`)도 파일 링크(RichMarkdown localLinks, pre 안은 제외). 앱 화면 미검증. 0.8.6(2026-12-04): AI 도구 자동 업데이트+업데이트 소식(toolUpdate*.ts, toolGate.ts, config/tool-update.default.json, userData/tool-update.json, cc:toolUpd*·cc:toolNews*, 도구 점검 "AI 도구 업데이트" 칸, 알림 클릭 시 소식 창 ToolNewsHost; 시작 180초 뒤·24시간마다, Claude=npm dist-tag(설정 채널)와 비교 후 `claude update`, Codex=npm 전역 설치일 때만 node+npm-cli.js 로 i -g, 아니면 새 버전 알림만, Antigravity=켜졌을 때 버전 바뀜 소식만; 방 실행·검토·작은 모델 질문·(Codex) codex 프로그램이 없을 때만 설치, 미루면 30분 뒤/실행 끝 1분 뒤, 실패한 날 재시도 없음, 설치 중 Claude·Codex 새 실행·검토 막음; 버전 바뀌면 CHANGELOG/GitHub 릴리스 구간→haiku 로 쉬운 요약(끄기 가능, 실패 시 원문). 실제 설치·요약·앱 화면 미검증). 0.8.7(2026-12-04): AI 도구 업데이트 안전장치(너무 새 버전 기다리기: Claude 기본 채널 stable(~/.claude/settings.json 채널 우선), Codex 는 npm time 으로 나온 지 2일 지난 정식 버전만 자동 설치(minAgeDays), [지금 업데이트]는 최신·"나온 지 N시간" 표시; native Claude 는 `claude install <버전>` 로 정확한 버전 설치, 아니면 `claude update`; [이전 버전으로 되돌리기](도구 점검·소식 창·오류 카드, prevVersion, Claude native 는 `claude install <이전> --force`, Codex 는 npm i -g @openai/codex@<이전>, 되돌린 버전은 skipVersion 으로 자동 재설치 안 함); 요약에 config aihubFeatures(1500자) 넣고 [AI Hub 방에서 바로]/[터미널에서만]/[확실치 않음] 표시; 앱 안 SDK 뒤처짐 경고(claude-agent-sdk package.json claudeCodeVersion 과 CLI 패치 차이 20, 없으면 npm 날짜 21일 / codex-sdk minor 5); ~/.claude.json autoUpdates:false 면 Claude 자동 설치 안 함(respectClaudeAutoUpdates); 오류 카드에 최근 업데이트 안내 cc:toolUpdRecent. 실제 install·되돌리기·화면 미검증). 0.8.8(2026-12-04): [SDK 올리기] 버튼(도구 점검·소식 창의 SDK 뒤처짐 경고 옆, cc:toolUpdSdkPlan/Start/PickFolder; 소스 폴더=개발 실행은 앱 폴더, 설치 앱은 tool-update.user.json sdkUpgrade.projectDir(main 대화상자로만 지정), package.json name ai-hub+.git 있어야 함; 확인 창 → 그 폴더의 'SDK 올리기' Claude 방(권한 ask, 재사용) 에 config sdkUpgrade.prompt 를 채워 보내고 방으로 이동, 실행 중이면 '진행 중'; 버전은 main 이 npm 으로 정함(Codex=설치 CLI 와 같은 버전, Claude=claudeCodeVersion ≤ 설치 CLI 중 최신). 순수 로직 시험만, 실제 방 실행·화면 미검증). 0.8.9(2026-12-07): Antigravity 를 MCP 맞추기 세 번째 칸으로(agyAllowed 일 때만; 목록=`agy mcp list`+~/.gemini/config/mcp_config.json 읽기 전용, 추가·빼기는 `agy mcp add/remove` 만, SSE·옛 형식은 이유 표시, mcpCore agy*·healthCore compareMcp 3칸·mcpSync cc:mcpSyncAgyRemove) + Antigravity 도우미 ask_antigravity(설정 켜짐+subagents.json antigravityHelper(기본 꺼짐) 둘 다일 때만, 매번 새 `agy -p --output-format stream-json --settings <읽기 전용: agentMode "" + deny write_file(*)·command(*)>` 한 번·최종 답만(plan 은 빈 답이라 안 씀), 스크립트 화이트리스트 assertAgyHelperFlags, MCP 화면 도우미 카드 스위치 cc:subagentSetAgy). 일반(읽기) 방도 같은 읽기 전용 settings, 편집 방은 --mode accept-edits, 모드는 정확히 한 번(flagsCore). agy 1.5.25 실제 확인: 홈에서 mcp add=전역 파일 저장·list 파싱, agentMode "" 만으론 파일 쓰기 허용됨→deny 규칙으로 읽기만 됨·답 정상. 화면 미검증. 0.9.0(2026-12-08): 작은 모니터 대응(포터블 15.5" 150%=1280x672 논리 크기). 창 위치·크기를 작업 영역 안으로 맞춤(windows/fitCore.ts·monitor.ts), 모니터별 배율 저장(webFrame.setZoomFactor, display.zoomByMonitor, Ctrl +/-/0, 설정>일반), 위쪽 탭 줄 [보기 ▾]·[⋯] 넘침(tabFit.ts, tabbar.config.json). Claude Code 탭: 방 머리 단계별 줄임+[⋯](headFit.ts, HeadOverflow.tsx, narrow.config.json은 빌드에 포함), 왼쪽 목록 폭 끌기(SideResize, 기본 220)·Ctrl+B, 사용량 한도는 항상 펼침, 토큰 카드는 낮은 화면에서 한 줄로 접힘, 연속된 "이어갔어요" 안내는 1개만, 이어가기 중복 거절(handoff.ts, "(이어감 2)"). 시험용 창 캡처로만 확인. 실제 포터블 모니터·모니터 사이 끌기는 미검증. 0.4.0 2026-11-20: Unity 연결 도우미(방 머리 Unity 칩, src/main/claudeCode/unity*.ts, config/unity.default.json, 0019, CLI 미설치라 실제 명령 미검증). 0.3.2: 보낸 그림 미리보기(첨부 preview를 메시지에 저장), Codex 그림 표시·저장(~/.codex/generated_images, src/main/codex/genImages.ts). 0.3.0 2026-11-19: 터미널 ↻ 재시작·PATH 갱신, 서로 도우미로 쓰기(aihub-agents MCP, Claude↔Codex, 용도 설정, Antigravity 제외). 기능 묶음마다 package.json 버전을 올릴 것).
- 0.9.1(2026-12-09): 작업실 옆 칸(Claude Code 탭 오른쪽, 기본 꺼짐, 방 머리 [작업실] 칩; 모든 방의 AI 를 가지 그림으로 — 머리 줄 "누가 무슨 일", 내 답 필요·문제 건수 버튼→목록(이동만, 승인은 방에서), 상태 5가지(일하는 중/내 답을 기다림/문제 생김/대기 중/완료), 좁으면 세로·넓으면 옆 가지, 끝난 AI 접기, 경과 시간; workroom.ts·workroomCore.ts·src/shared/workroomView.ts·Workroom.tsx·workroom.css, cc:workroom*, config/workroom.default.json, resources/ai-*.png(Codex 생성), 시안·토의 기록 docs/mockups/). 순수 로직 시험 18개·빌드 통과. 2026-12-09 시험용 프로필 실제 앱 창에서 확인(원격 조작 포트로 실제 클릭, docs/mockups/test/ 의 cdp.mjs·캡처): 실제 방 실행 중 갱신·보조 Agent 가지·허락 대기·오류·멈춤·목록→방 이동·폭 끌기·넓은 가지·좁은 창 겹쳐 열기·[⋯] 메뉴·밝은 테마·재시작 뒤 열림 기억. 그때 고친 것: 실패·멈춘 실행과 못 끝낸 보조 AI 는 "완료"가 아니라 "대기 중", general-purpose 등 영어 Agent 종류 이름은 한국어(config text agentType.*). 이어서 고친 것(시험 21개·실제 창 확인): 옆 가지 기준 wideAt 560 + 방마다 가지가 옆으로 다 들어갈 때만(workroomView treeWide), 허락 대기 문구는 영어 요약 대신 도구의 쉬운 말, 오류 이유는 앱의 한국어 안내(modelErrorHint)나 한국어 첫 줄만, 보조 Agent 의 명령이 허락을 기다리면 그 Agent 가 "내 답을 기다림"(요약 앞 40자 일치로 찾음), 앱을 다시 켠 뒤 오류로 끝난 대화의 방은 대기 중(cc_messages 마지막 줄 role=error, 한 번만 읽음). 쉬는 방은 기본 숨김(maxIdleRooms 0): 일 있는 방+방금 끝난 방(recentDoneMinutes 10, 보러 가면 바로 넘어감 last.seen)+보는 방만, 나머지는 [쉬는 방 N개 보기](시험 22개·실제 창 확인). 미검증: 도우미(ask_codex) 가지, Antigravity 방, 질문·계획 카드 대기, "N분째 소식 없음" 실제 발생, 사용자의 실제 데이터·포터블 모니터.
- 0.9.2(2026-12-10): 작업실 '앱 밖 실행' 카드 = "Claude [터미널/VS Code/다른 프로그램(자동 실행)…]" + "<폴더> 폴더 · 일하는 중"(전체 경로는 마우스 올리면; 기록 entrypoint 로 판단, watchFs readEntry·CcWatchFolder.via·workroomCore placeKey, config text place.*). /login 같은 Claude Code 자체 명령(local-command-stdout/stderr)은 끝남으로 판정(watchCore lineTail) — 홈 폴더 /login 이 '일하는 중'으로 뜨던 것. 앱 화면 미검증.
- 0.9.3(2026-12-10): 작업실 '앱 밖 실행'도 방과 같은 가지 그림(CcWrOutside.tree, Branch 재사용, 누르면 자동 실행 보기): 주 Claude + 보조 Agent(<session>/subagents/agent-*.meta.json 의 agentType·description·finished, watchFs listAgentFiles·watchCore parseAgentMeta·CcWatchFolder.agents; finished 없으면 기록 끝으로 판정). 일하는 Agent 는 늘, 끝난 것은 outsideDoneAgentMinutes(30)분, 주 AI 가 끝나도 Agent 가 일하면 "보조 Agent 가 일을 마치길 기다려요"(대기 중). 실제 기록·실행 중 Agent(finished 없음→일하는 중, 끝→완료) 확인, 시험 23개. 앱 화면 미검증. 검토 반영: 폴더의 최근 세션 3개(앱 방 세션 제외)의 Agent 를 주 기록 시간과 상관없이 읽음, 세션당 300개 meta 를 읽고(캐시) 일하는 것 먼저 30개, '오래 소식 없음' Agent 는 끝난 실행을 붙잡지 않음, 모두 끝나도 outsideDoneAgentMinutes 동안 "일을 마쳤어요"+완료 가지로 남음.
- 0.9.2b(2026-12-11, 다른 방에서 따로 0.9.2 로 올림 → 0.9.4 에서 합침): 작업실 배치 바꿈(Codex·Agent 상의 기록 docs/mockups/layout-*.md|txt). 오른쪽 옆 칸 없앰 → [작업실](방 머리 칩 .cc-wr-chip·목록 머리 아이콘)을 누르면 채팅 자리 전체가 작업실(WorkroomView, 방 상자 1~3열 격자, 카드 누르면 닫히고 그 방으로, Esc·[닫기], 열림 기억 안 함). 방 머리 줄 알림 칩(WrAlert.tsx, "내 답 필요 N · 문제 N", 숫자는 여기 한 곳, 0이면 숨김, 누르면 목록→이동만). 왼쪽 방 목록에 같은 스냅숏(wrStore.ts)으로 상태 표시(글자는 답 필요·문제만)와 [할 일 있는 방만] 버튼(해당 방 없으면 저절로 꺼짐). 순서는 상태로 안 움직임. config panel.* → view.{wideAt,colMinWidth,maxCols}. 시험 24개·빌드 통과, 시험용 프로필 실제 창에서 확인(1384·1280x672, 칩·목록 이동·걸러 보기·다른 엔진 탭 이동·밝은 테마). 미검증: 분할 화면, 방 없는 빈 화면의 칩, Antigravity 탭, 사용자 실제 데이터.
- 0.9.4(2026-12-11): 위 두 갈래(0.9.2·0.9.3 앱 밖 실행 가지 / 0.9.2b 작업실 전체 화면) 합침. 앱 밖 실행 칸은 전체 화면 격자 안에서 가지 그림으로. 합친 화면은 미검증.
- 테스트: AIHUB_PROFILE=test 로 실행(%APPDATA%\ai-hub-test). 도구에서 띄운 앱은 MSIX 가상화로 사용자 실제 데이터와 다르게 보임. 점검표: docs/QUICK_CHECK.md(먼저 5개), docs/TEST_CHECKLIST.md(전체)
- 배포 시 제외: node_modules/@anthropic-ai/claude-agent-sdk-*/** (약 330MB), node_modules/@openai/codex/** 와 @openai/codex-win32-*/** (약 479MB).
  배포 시 포함/확인: resources/badge-*.png, thumb-*.png, icon.png / @lydell/node-pty* asarUnpack / src/main/claudeCode/teamFake.ts 는 개발 전용(AIHUB_TEAM_FAKE, 패키지 앱에선 비활성).
- 주요 미검증(사용자 PC 확인 대기): 사이트 선택자(verifiedAt=null), Claude 사용량 페이지 파싱, Gemini Google 로그인, 웹사이트 포커스 중 메뉴 단축키,
  Codex 샌드박스 명령·진행판, Antigravity 실행, 설치된 앱의 업데이트 끝까지, 알림 센터 승인 버튼, 질문·계획 때 알림 모습, 오래 멈춘 알림, 단축키로 창 뜨기·캡처, 되돌리기 실행, 한도 배너.
  (항목별 상세·확인된 것은 docs/PROGRESS.md)
- 영역 간 연결: main 은 src/main/events.ts(hubEvents), 렌더러는 src/renderer/layout/appBus.ts,
  앱 위에 그리는 패널은 src/renderer/layout/overlay.ts 의 useOverlay(true) 필수.
- 2026-11-14 토큰 절약 기능(빌드·시작 확인, 미커밋): 가계부(usage:ledger, ~/.claude/projects jsonl), 방 설정 간결 답변·명령 결과 줄이기(0018, 기본 꺼짐, Claude 방만),
  지침 파일 무게, 긴 대화 안내(absoluteWarnTokens), 작은 모델 제안(자동 변경 없음), Serena MCP 프리셋. 설정: config/token-saver.default.json. 화면·실제 실행은 미검증.
- 알림 승인 버튼 진단 로그: %APPDATA%\ai-hub\notify-activation.log. 질문·계획 카드는 방에서만 답함(알림엔 안내만).

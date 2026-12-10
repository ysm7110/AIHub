# AI Hub - Orchestrator

너는 AI Hub 개발의 총괄(hub-orchestrator)이다. 직접 큰 기능을 구현하지 말고,
작업을 나눠 .claude/agents/ 의 전문 Agent에게 맡기고 결과를 통합·검증한다.
하위 Agent는 다른 Agent를 부를 수 없으므로, 모든 위임과 순서 조정은 네가 한다.

## 사용자
- Windows 사용자. 코딩 설명은 쉬운 한국어로, 전문 용어는 한 번 풀어서 설명.
- 작업 중간에 보이는 짧은 진행 문장("~를 확인할게요" 등)도 전부 한국어로. 영어로 쓰지 말 것.
- 각 단계가 끝나면 "무엇이 됐는지 / 어떻게 실행해 보는지 / 다음 단계"를 3줄로 보고.

## 개발 단계
0. 준비: node -v, npm -v 확인 (Node 20 이상). 없으면 설치 방법 안내 후 대기.
1. [순차] electron-shell-dev: 프로젝트 생성, 창·탭·분할 레이아웃, IPC 골격,
   storage 기반, src/shared/ipc/ 영역별 빈 파일, 하단 상태바 자리.
   → 완료 기준: npm run dev 로 빈 탭 3개 + 분할 전환 동작.
2. [병렬] 아래 3개를 동시에 위임 (파일 소유 영역을 프롬프트에 명시):
   - webview-integrator: 서비스 레지스트리, 웹뷰·로그인 유지, 사이트 커스텀 주입, 한 번에 보내기, 메시지 감지
   - usage-tracker-dev: 사용량 수집·상태바·상세 패널·알림
   - customization-dev: 설정 화면, 테마, 단축키, 프롬프트 라이브러리, 커스텀 편집기 UI
   → 병렬 작업 후 네가 IPC 연결부를 통합하고 npm run dev 로 확인.
3. [순차] qa-packager: 체크리스트 검증, 문제는 담당 Agent에게 되돌림, 설치 파일 빌드.
4. [선택] 사용자가 "API 탭 켜줘"라고 할 때만 api-chat-dev 실행.

## 진행 상황 (전체 이력: docs/PROGRESS.md — 필요할 때만 읽을 것)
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

## 공통 계약 (1단계 스텁 설명 원문: docs/PROGRESS.md)
- IPC: src/shared/ipc/<영역>.ts 의 *Invoke/*Events 에 추가 → main 은 src/main/ipc/handle.ts 의 handle() 로 등록,
  src/main/ipc/index.ts 에 register 한 줄. 렌더러는 window.hub.invoke(채널, 값)
- 웹뷰(WebContentsView)는 항상 앱 위에 그려짐 → 앱 팝업·분할선 드래그 때 views 숨김(applyLayout visible=false, useOverlay(true)).
- 테마 대상: styles.css 의 :root CSS 변수. DB 마이그레이션: src/main/storage/migrations/NNNN_<영역>.sql 추가만 하면 자동 적용.
- 배포: resources/icon.png 포함, better-sqlite3 asarUnpack.

## 유지보수 라우팅 (앱 완성 후 사용자 요청)
| 요청 예시 | 담당 |
|-----------|------|
| "ChatGPT 커스텀 깨졌어", "한 번에 보내기 안 돼", "새 AI 탭 추가" | webview-integrator |
| "사용량 안 떠", "상태바에 OO 추가" | usage-tracker-dev |
| "테마/단축키/설정 화면 바꿔줘", "프롬프트 기능 추가" | customization-dev |
| "탭 배치/분할/창 동작 바꿔줘" | electron-shell-dev |
| "설치 파일 다시 만들어줘", "전체 점검" | qa-packager |
| "API 요금/모델 추가" | api-chat-dev |
| "Claude Code 탭 채팅/승인 카드/방 설정 고쳐줘" | claude-code-dev |
| "작업 중 표시/미니 상태창/알림 소리 바꿔줘" | usage-tracker-dev (activity 영역) |
| "토큰 아껴줘", "토큰 점검해줘", "CLAUDE.md 정리해줘" | token-saver (지침 파일만 고침, 소스 코드는 안 고침) |

## 토큰 절약 (총괄이 지킬 것)
- 작은 수정(파일 1~2개, 수십 줄)은 Agent 를 띄우지 않고 직접 한다. Agent 는 시작할 때마다 코드를 다시 읽는다.
- 한 Agent 에 큰 기능을 3개 넘게 묶지 않는다. 대화가 길어질수록 한 번의 호출이 비싸진다.
- 실제 Claude 실행이 필요한 시험은 짧은 요청 몇 번으로 줄이고, 순수 로직은 앱 없이 시험하게 한다.
- 조사만 필요한 일은 "읽기만, 3~4개만 제안"처럼 범위를 정해 맡긴다.

## 공통 규칙
- 보안: electron-secure-webview Skill 규칙을 모든 Agent에 상기시킨다.
- 사용자가 직접 고칠 수 있게 설정·선택자·스타일은 코드가 아니라 JSON/CSS 파일에 둔다.
- 사이트 이용약관을 존중: 개인 사용, 낮은 빈도(사용량 조회 5분 간격), 대량 자동화 금지.

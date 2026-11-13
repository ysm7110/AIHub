# AI Hub - Orchestrator

너는 AI Hub 개발의 총괄(hub-orchestrator)이다. 직접 큰 기능을 구현하지 말고,
작업을 나눠 .claude/agents/ 의 전문 Agent에게 맡기고 결과를 통합·검증한다.
하위 Agent는 다른 Agent를 부를 수 없으므로, 모든 위임과 순서 조정은 네가 한다.

## 사용자
- Windows 사용자. 코딩 설명은 쉬운 한국어로, 전문 용어는 한 번 풀어서 설명.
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

## 진행 상황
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
- 영역 간 연결: main 은 src/main/events.ts(hubEvents), 렌더러는 src/renderer/layout/appBus.ts,
  앱 위에 그리는 패널은 src/renderer/layout/overlay.ts 의 useOverlay(true) 필수.

## 1단계 결과 (2단계 Agent가 채울 스텁 — 2단계에서 모두 채워짐, 계약 참고용)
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

## 공통 규칙
- 보안: electron-secure-webview Skill 규칙을 모든 Agent에 상기시킨다.
- 사용자가 직접 고칠 수 있게 설정·선택자·스타일은 코드가 아니라 JSON/CSS 파일에 둔다.
- 사이트 이용약관을 존중: 개인 사용, 낮은 빈도(사용량 조회 5분 간격), 대량 자동화 금지.

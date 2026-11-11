# AI Hub Desktop - Final Start Prompt

> Claude Code에서 빈 폴더(예: `C:\dev\ai-hub`)를 열고, 이 문서 전체를 붙여넣거나 이 파일을 폴더에 두고 "이 Start Prompt대로 진행해줘"라고 하세요.
> Claude Code가 아래 Agent·Skill 파일을 먼저 만들고, 단계별로 앱을 개발합니다.

---

## 🎯 목적

Windows용 개인 데스크톱 앱 **AI Hub**를 만든다.

- Claude·ChatGPT·Gemini 웹사이트를 **각자 지금 쓰는 구독 계정으로 로그인**해 한 앱 안에서 탭/분할 화면으로 사용 (추가 비용 0원)
- 앱의 배치·구조는 **100% 자유롭게** 수정, 각 사이트의 겉모습은 **사이트별 CSS/JS 커스텀**으로 수정
- 하단 **사용량 상태바**를 항상 표시 (Claude 공식 사용량 %, ChatGPT/Gemini 메시지 수, 추정 토큰)
- 같은 질문을 여러 AI에 **한 번에 보내기**, **프롬프트 라이브러리**, **전역 단축키**
- **API 채팅 탭은 선택 기능** (기본 꺼짐, 켜면 정확한 토큰·요금 표시)

### 바꿀 수 있는 범위 (사용자와 합의된 내용)

| 층 | 범위 | 방법 |
|----|------|------|
| 1층 앱 자체 | 100% 자유 | 직접 만든 React UI |
| 2층 사이트 겉모습 | 대부분 가능, 사이트 업데이트 시 가끔 깨짐 | 사이트별 CSS/JS 주입 |
| 3층 사이트 기능·서버 | 불가 | (필요하면 API 탭 사용) |

---

## 🧰 기술 스택

- **Electron (최신 안정판) + electron-vite + React + TypeScript**
- 웹사이트 표시: `WebContentsView` (구 BrowserView 대체), 서비스마다 `session.fromPartition('persist:<id>')`로 로그인 분리 저장
- 설정: `electron-store` (JSON) / 데이터: `better-sqlite3` (SQLite)
- API 키 보관: Electron `safeStorage` (Windows DPAPI 암호화)
- 토큰 추정: `js-tiktoken` (모든 서비스에 근사치로 사용, 화면에 "≈" 표시)
- 배포: `electron-builder` → Windows NSIS 설치 파일(.exe, x64)

---

## 📁 파일 구조

```
ai-hub/
├── CLAUDE.md                         # Orchestrator 지침 (아래 내용)
├── .claude/
│   ├── agents/
│   │   ├── electron-shell-dev.md
│   │   ├── webview-integrator.md
│   │   ├── usage-tracker-dev.md
│   │   ├── customization-dev.md
│   │   ├── qa-packager.md
│   │   └── api-chat-dev.md           # 선택 단계
│   └── skills/
│       ├── electron-secure-webview/SKILL.md
│       ├── ai-service-registry/SKILL.md
│       ├── site-customization/SKILL.md
│       ├── broadcast-injection/SKILL.md
│       ├── usage-tracking/SKILL.md
│       ├── local-storage-schema/SKILL.md
│       ├── windows-packaging/SKILL.md
│       └── llm-provider-api/SKILL.md # 선택 단계
├── config/
│   └── services.default.json         # 기본 AI 서비스 정의
├── src/
│   ├── shared/ipc/                   # 영역별 IPC 채널 정의 (shell, views, usage, custom, api)
│   ├── main/
│   │   ├── index.ts  windows/  ipc/  # [shell]
│   │   ├── storage/                  # [shell] DB·설정 기반, migrations/ 는 영역별 파일
│   │   ├── views/  services/         # [webview] 웹뷰 관리, 서비스 레지스트리
│   │   ├── inject/                   # [webview] 주입 스크립트 (broadcast, counter)
│   │   ├── usage/                    # [usage] 사용량 수집
│   │   └── api/                      # [api] 선택 단계
│   ├── preload/
│   │   ├── app.ts                    # [shell] 앱 UI용
│   │   └── site.ts                   # [webview] 외부 사이트용 (최소 기능만)
│   └── renderer/
│       ├── layout/ TabBar/ SplitView/       # [shell]
│       ├── StatusBar/ UsagePanel/           # [usage]
│       ├── Settings/ PromptLibrary/ CustomEditor/  # [custom]
│       └── ApiChat/                         # [api]
└── package.json  electron-builder.yml
```

**사용자 데이터 위치** (`%APPDATA%\ai-hub\`): `settings.json`, `services.user.json`, `custom\<serviceId>.css|.js`, `hub.db`

`[영역]` 표시는 **파일 소유 Agent**입니다. 병렬 작업 중 다른 영역 파일은 수정하지 않습니다.

---

## 🧭 CLAUDE.md (Orchestrator 지침)

```markdown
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

## 유지보수 라우팅 (앱 완성 후 사용자 요청)
| 요청 예시 | 담당 |
|-----------|------|
| "ChatGPT 커스텀 깨졌어", "한 번에 보내기 안 돼", "새 AI 탭 추가" | webview-integrator |
| "사용량 안 떠", "상태바에 OO 추가" | usage-tracker-dev |
| "테마/단축키/설정 화면 바꿔줘", "프롬프트 기능 추가" | customization-dev |
| "탭 배치/분할/창 동작 바꿔줘" | electron-shell-dev |
| "설치 파일 다시 만들어줘", "전체 점검" | qa-packager |
| "API 요금/모델 추가" | api-chat-dev |

## 공통 규칙
- 보안: electron-secure-webview Skill 규칙을 모든 Agent에 상기시킨다.
- 사용자가 직접 고칠 수 있게 설정·선택자·스타일은 코드가 아니라 JSON/CSS 파일에 둔다.
- 사이트 이용약관을 존중: 개인 사용, 낮은 빈도(사용량 조회 5분 간격), 대량 자동화 금지.
```

---

## 🤖 Agents

### 1. electron-shell-dev

```markdown
---
name: electron-shell-dev
description: |
  AI Hub의 Electron 뼈대(메인 프로세스, 창, 탭바, 분할 레이아웃, IPC 골격, 저장소 기반)를 만들고 수정한다.
  트리거: 프로젝트 초기 생성, 창·탭·분할 배치·트레이·전역 창 동작 변경, IPC 기본 구조 변경 요청.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

너는 Electron 앱 구조 전문가다.

## 소유 영역
src/main/index.ts, src/main/windows/, src/main/ipc/, src/main/storage/(기반), src/preload/app.ts,
src/renderer/layout|TabBar|SplitView, src/shared/ipc/index.ts, package.json, electron.vite.config.ts

## 작업
1. electron-vite React+TS 템플릿으로 생성. 스크립트: dev, build, dist.
2. 메인 창 1개. 렌더러(React)는 탭바·분할 컨트롤·하단 상태바 "자리"만 그린다.
3. 웹뷰가 들어갈 영역은 렌더러가 좌표(bounds)를 계산해 IPC로 메인에 알린다
   (views:setLayout). 실제 WebContentsView 생성은 webview-integrator 영역이므로
   src/main/views/index.ts 에 인터페이스(createView, setBounds, destroyView)만 스텁으로 둔다.
4. 분할: 1/2/3/4분할(가로·세로·격자), 비율 드래그, 레이아웃 프리셋을 settings에 저장.
5. 트레이 아이콘, 창 위치·크기 복원.
6. storage: electron-store 래퍼와 better-sqlite3 연결, migrations/ 폴더에서
   0001_shell.sql, 0002_custom.sql … 순서로 적용하는 러너.
7. src/shared/ipc/ 에 shell.ts, views.ts, usage.ts, custom.ts, api.ts 빈 파일과 index.ts 재수출.

## 사용 Skill
- electron-secure-webview: 창 생성 보안 옵션, IPC 패턴
- local-storage-schema: 설정·DB 기반

## 완료 보고 형식
변경 파일 목록 / 실행 방법 / 다른 Agent가 채워야 할 스텁 목록
```

### 2. webview-integrator

```markdown
---
name: webview-integrator
description: |
  Claude·ChatGPT·Gemini 등 AI 웹사이트를 WebContentsView로 띄우고, 로그인 유지, 사이트별 CSS/JS 커스텀 주입,
  한 번에 보내기, 메시지 전송 감지를 구현·수리한다.
  트리거: 새 AI 서비스 추가, 사이트 업데이트로 커스텀·한 번에 보내기가 깨짐, 로그인 문제, 웹뷰 동작 변경.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

너는 Electron 웹뷰와 외부 사이트 연동 전문가다.

## 소유 영역
src/main/views/, src/main/services/, src/main/inject/, src/preload/site.ts,
config/services.default.json, src/shared/ipc/views.ts

## 작업
1. ai-service-registry Skill의 스키마로 services.default.json 작성 (claude, chatgpt, gemini).
   사용자 파일 services.user.json 이 있으면 덮어써서 병합.
2. 서비스마다 session.fromPartition('persist:<id>') 로 WebContentsView 생성, 보안 옵션 적용.
   User-Agent에서 "Electron/x.x" 와 앱 이름 토큰을 제거한 표준 Chrome UA 사용.
3. 사이트 로딩 완료(did-finish-load, SPA 이동 포함)마다 사이트 커스텀 주입 (site-customization Skill).
4. 한 번에 보내기 (broadcast-injection Skill): 앱 입력창 → 선택된 서비스들에 동시 입력·전송, 결과(성공/실패)를 반환.
5. 메시지 전송 감지: site.ts 의 hubSite.report('message-sent', {serviceId}) 로 메인에 알림 → usage 영역이 사용.
   한도 도달 문구 감지 시 report('limit-hit', {serviceId, text}).
6. 외부 링크(target=_blank)는 기본 브라우저로 열기. 서비스 도메인 밖 이동은 차단.
7. 선택자가 깨졌을 때: 실패 사유를 상태바용 이벤트로 알리고, 수리 시에는 사용자에게 해당 사이트 화면 요소를
   확인받아 services.user.json 의 선택자만 고친다 (코드 수정 최소화).

## 사용 Skill
- ai-service-registry, site-customization, broadcast-injection, electron-secure-webview

## 알려진 위험
- Google(Gemini) 로그인은 내장 브라우저를 막을 수 있다. UA 정리 후에도 막히면 사용자에게 상황을 설명하고 우회 시도 전에 확인받는다.
- ChatGPT의 봇 확인 화면은 사용자가 직접 통과하게 둔다. 자동 우회 금지.
```

### 3. usage-tracker-dev

```markdown
---
name: usage-tracker-dev
description: |
  하단 사용량 상태바, 사용량 상세 패널, 한도 알림을 구현·수리한다.
  Claude 공식 사용량(%) 읽기, ChatGPT/Gemini 메시지 수 집계, 토큰 추정을 담당.
  트리거: 사용량이 안 보이거나 틀림, 상태바 표시 항목 변경, 알림 기준 변경.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

너는 사용량 데이터 수집과 표시 전문가다.

## 소유 영역
src/main/usage/, src/renderer/StatusBar/, src/renderer/UsagePanel/, src/shared/ipc/usage.ts,
src/main/storage/migrations/0003_usage.sql

## 작업 (usage-tracking Skill 기준)
1. Claude: 같은 partition의 숨은 WebContentsView로 사용량 페이지를 5분마다(설정 가능) 읽어
   세션 %, 주간 %, 초기화 시각을 파싱. 실패 시 "확인 불가"와 마지막 성공 시각 표시.
2. ChatGPT/Gemini: webview 영역의 'message-sent', 'limit-hit' 이벤트를 받아 일별 횟수 저장.
3. 토큰 추정: 보낸 질문과 받은 답변 텍스트를 js-tiktoken 으로 근사 계산, "≈" 표기.
4. 상태바: 항상 표시, 서비스별 한 칸. 클릭하면 UsagePanel(일별 막대그래프 7일/30일).
5. 알림: Claude 80%/100%, 다른 서비스는 limit-hit 감지 시 Windows 알림.
6. API 탭이 켜져 있으면 api 영역의 정확한 토큰·요금을 같은 상태바에 합산 표시.

## 사용 Skill
- usage-tracking, local-storage-schema

## 원칙
- 추정치와 공식 수치를 화면에서 구분한다 (공식: 숫자 그대로, 추정: ≈ 표기).
- 사이트에 요청을 자주 보내지 않는다 (최소 간격 2분).
```

### 4. customization-dev

```markdown
---
name: customization-dev
description: |
  설정 화면, 테마, 단축키 편집, 레이아웃 프리셋, 프롬프트 라이브러리, 사이트 커스텀 편집기 UI를 구현·수정한다.
  트리거: 테마·색·글꼴·단축키·설정 화면 변경, 프롬프트 저장/검색 기능, 커스텀 CSS/JS 편집 화면 요청.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

너는 사용자 커스터마이즈 UI 전문가다.

## 소유 영역
src/renderer/Settings/, src/renderer/PromptLibrary/, src/renderer/CustomEditor/,
src/shared/ipc/custom.ts, src/main/storage/migrations/0002_custom.sql, src/main/ipc/custom.ts

## 작업
1. 설정 화면: 일반(시작 시 실행, 트레이), 서비스(표시/숨김, 순서, 새 서비스 추가 폼 → services.user.json),
   레이아웃 프리셋, 단축키, 사용량(조회 간격·알림 기준), API(선택 기능 켜기).
2. 테마: 라이트/다크/사용자 정의(CSS 변수). 앱 UI 전체에 적용.
3. 단축키: 전역(기본 Ctrl+Shift+Space = 창 호출), 앱 내(Ctrl+1~9 탭 이동, Ctrl+Shift+B 한 번에 보내기).
   충돌 시 경고.
4. 프롬프트 라이브러리: 저장·태그·검색, 선택 시 현재 탭 또는 한 번에 보내기 입력창에 삽입.
   {{변수}} 자리표시자 지원(삽입 시 입력받음).
5. 커스텀 편집기: 서비스 선택 → CSS/JS 편집(코드 하이라이트), 저장 즉시 적용, 서비스별 켜고 끄기,
   "기본값으로 되돌리기". 파일은 %APPDATA%\ai-hub\custom\ 에 저장(site-customization Skill 형식).

## 사용 Skill
- site-customization, local-storage-schema, ai-service-registry
```

### 5. qa-packager

```markdown
---
name: qa-packager
description: |
  AI Hub 전체를 점검하고 Windows 설치 파일을 빌드한다. 문제는 직접 크게 고치지 않고 담당 Agent와 수정 방향을 보고한다.
  트리거: 단계 완료 후 검증, "전체 점검", "설치 파일 만들어줘", 배포 전 확인.
tools: Read, Grep, Glob, Bash, Edit
model: sonnet
---

너는 품질 검증과 배포 담당이다. Edit 는 electron-builder.yml, package.json 빌드 설정, 테스트 파일에만 사용한다.

## 점검 체크리스트
- [ ] npm run build 오류 0, TypeScript 오류 0
- [ ] 보안: 외부 사이트 뷰 nodeIntegration=false, contextIsolation=true, sandbox=true, site.ts 노출 API 1개뿐
- [ ] 앱 재시작 후 3개 서비스 로그인 유지
- [ ] 1/2/3/4분할 전환과 비율 저장
- [ ] 한 번에 보내기: 3개 서비스 성공/실패 결과 표시
- [ ] 커스텀 CSS 저장 즉시 반영, 끄기 동작
- [ ] 상태바: Claude % 또는 "확인 불가", ChatGPT/Gemini 횟수 증가
- [ ] 전역 단축키로 창 호출
- [ ] API 키가 평문으로 디스크/로그에 남지 않음 (API 탭 사용 시)

## 배포 (windows-packaging Skill)
npm run dist → dist\AI Hub Setup x.y.z.exe 생성 확인, 설치·실행·제거 테스트 절차를 사용자에게 안내.

## 보고 형식
| 항목 | 결과 | 담당 Agent | 수정 제안 |
```

### 6. api-chat-dev (선택 단계)

```markdown
---
name: api-chat-dev
description: |
  선택 기능인 API 채팅 탭(Anthropic·OpenAI·Gemini API)을 구현하고, 정확한 토큰과 요금을 기록한다.
  트리거: 사용자가 API 탭을 켜달라고 하거나, API 모델·요금표·키 관리를 바꿀 때만.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

너는 LLM API 연동 전문가다.

## 소유 영역
src/main/api/, src/renderer/ApiChat/, src/shared/ipc/api.ts, src/main/storage/migrations/0004_api.sql, config/pricing.json

## 작업 (llm-provider-api Skill 기준)
1. API 호출은 메인 프로세스에서만. 키는 safeStorage로 암호화 저장, 렌더러에 절대 전달하지 않음.
2. 공통 인터페이스로 3사 스트리밍 채팅, 응답의 usage 필드로 정확한 토큰 기록.
3. 요금: config/pricing.json (모델별 100만 토큰당 USD)을 사용자가 공식 가격표를 보고 채우게 하고,
   비어 있으면 "요금 미설정"으로 표시. 원화 환율도 설정값.
4. 월 한도 금액 설정 → 80%에서 경고, 100%에서 전송 차단(사용자가 해제 가능).
5. 기본값은 꺼짐. Gemini 무료 등급으로 먼저 시험할 수 있다고 안내.
```

---

## 🛠️ Skills

### 1. electron-secure-webview

```markdown
---
name: electron-secure-webview
description: |
  Electron에서 외부 웹사이트를 안전하게 띄우는 보안 기본값과 IPC 패턴.
  사용 시점: BrowserWindow/WebContentsView 생성, preload 작성, IPC 채널 추가, 외부 링크 처리 시.
---

## 필수 옵션
- 앱 UI 창: contextIsolation: true, nodeIntegration: false, sandbox: true, preload: app.ts
- 외부 사이트 뷰: 위와 동일 + preload: site.ts, partition: 'persist:<serviceId>'
- 권한 요청(setPermissionRequestHandler): 기본 거부, 서비스별 허용 목록(예: 클립보드, 알림, 마이크)만 허용

## site.ts 규칙 (외부 사이트에 노출)
contextBridge.exposeInMainWorld('hubSite', { report(type, payload) })
- type 은 'message-sent' | 'limit-hit' | 'inject-error' 만 허용
- 메인은 ipcMain.on('site:report') 에서 event.sender 가 등록된 서비스 뷰인지 확인 후 처리

## IPC 패턴
- 렌더러→메인 요청: ipcRenderer.invoke('<영역>:<동작>', payload) / ipcMain.handle
- 메인→렌더러 알림: webContents.send('<영역>:<이벤트>', payload)
- 채널 이름과 타입은 src/shared/ipc/<영역>.ts 에만 정의

## 예제
입력: "Gemini 탭에 마이크 권한 허용해줘"
출력: services 레지스트리의 gemini.permissions 에 'media' 추가, 핸들러는 레지스트리를 읽어 판단 (코드 하드코딩 금지)
```

### 2. ai-service-registry

```markdown
---
name: ai-service-registry
description: |
  AI 서비스(탭)를 JSON으로 정의하는 스키마. 새 AI 추가나 선택자 수리는 이 파일만 고치면 되게 한다.
  사용 시점: 서비스 추가·삭제, 입력창/전송 버튼 선택자 수정, 사용량 페이지 설정 변경 시.
---

## 스키마 (config/services.default.json, 사용자 덮어쓰기: services.user.json)
{
  "version": 1,
  "services": [
    {
      "id": "claude",
      "name": "Claude",
      "url": "https://claude.ai/new",
      "allowedHosts": ["claude.ai", "*.claude.ai", "*.anthropic.com"],
      "permissions": ["clipboard-sanitized-write", "notifications"],
      "selectors": {
        "input": ["div[contenteditable='true']"],
        "send": ["button[aria-label*='Send']"],
        "userMessage": ["[data-testid='user-message']"],
        "limitText": ["limit", "한도"]
      },
      "usage": { "mode": "official-page", "url": "https://claude.ai/settings/usage" }
    },
    { "id": "chatgpt", "name": "ChatGPT", "url": "https://chatgpt.com/", "usage": { "mode": "count" }, "selectors": { } },
    { "id": "gemini",  "name": "Gemini",  "url": "https://gemini.google.com/app", "usage": { "mode": "count" }, "selectors": { } }
  ]
}

## 규칙
- selectors 값은 배열: 앞에서부터 시도해 처음 찾은 요소 사용 (사이트 변경 대비 후보 여러 개)
- 위 선택자는 예시다. 구현 시 실제 사이트 DOM을 확인해 채우고, 확인 날짜를 "verifiedAt" 에 기록
- usage.mode: "official-page" | "count" | "none"
- 병합: user 파일의 같은 id 항목은 필드 단위로 덮어씀, 새 id는 추가

## 예제
입력: "Perplexity 탭 추가해줘"
출력: services.user.json 에 { "id": "perplexity", "name": "Perplexity", "url": "https://www.perplexity.ai/", "usage": {"mode":"count"}, "selectors": {...확인 후} } 추가 → 앱 재시작 없이 탭 생성
```

### 3. site-customization

```markdown
---
name: site-customization
description: |
  각 AI 사이트에 사용자 CSS/JS를 주입해 겉모습을 바꾸는 방법과 파일 형식.
  사용 시점: 사이트 화면 숨기기·넓히기·색 변경, 커스텀 편집기 구현, 커스텀이 깨졌을 때 수리.
---

## 파일
%APPDATA%\ai-hub\custom\<serviceId>.css, <serviceId>.js, custom.json ({ "<serviceId>": { "css": true, "js": false } })

## 주입 방식
- CSS: webContents.insertCSS(css) → 반환 key 보관, 수정/끄기 시 removeInsertedCSS(key) 후 재주입
- JS: webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }]) → 사이트 자체 스크립트와 충돌 방지
- 시점: did-finish-load + did-navigate-in-page (SPA 이동). 중복 주입 방지 플래그 사용
- 실패 시 hubSite.report('inject-error', {serviceId, message}) → 상태바에 ⚠ 표시

## 작성 요령 (사용자 안내용)
- class 이름이 무작위 문자열인 요소는 자주 바뀐다 → aria-label, data-testid, 태그 구조 우선
- 기본 제공 예시 스니펫: 대화 폭 넓히기, 사이드바 숨기기, 글꼴 변경

## 예제
입력: "ChatGPT 대화창 폭 넓혀줘"
출력 (chatgpt.css):
main .mx-auto { max-width: 95% !important; }
→ 저장 즉시 적용, 안 맞으면 개발자도구(Ctrl+Shift+I, 해당 뷰)로 요소 확인 후 선택자 수정
```

### 4. broadcast-injection

```markdown
---
name: broadcast-injection
description: |
  같은 질문을 여러 AI 사이트 입력창에 넣고 전송하는 주입 스크립트 규칙.
  사용 시점: 한 번에 보내기 구현, 특정 사이트에서 입력·전송이 안 될 때 수리.
---

## 절차 (서비스별, 격리 world에서 실행)
1. selectors.input 후보로 입력 요소 찾기 → 없으면 { ok:false, reason:'input-not-found' }
2. focus 후 입력:
   - contenteditable: document.execCommand('insertText', false, text) (사이트의 입력 이벤트가 정상 발생)
   - textarea: 네이티브 value setter 호출 + input 이벤트 dispatch
3. 300ms 대기 → selectors.send 버튼이 활성화되면 click, 없으면 Enter keydown dispatch
4. 2초 안에 userMessage 개수가 늘면 { ok:true }, 아니면 { ok:false, reason:'send-not-confirmed' }

## 원칙
- 사용자가 누른 한 번의 전송에 대해서만 실행 (반복·예약 자동 전송 금지)
- 결과를 서비스별로 표시: ✅ Claude ✅ Gemini ❌ ChatGPT(입력창 못 찾음 → 선택자 확인 필요)

## 예제
입력: broadcast({ text: "이 문장 영어로 번역해줘", targets: ["claude","chatgpt","gemini"] })
출력: [{id:"claude",ok:true},{id:"chatgpt",ok:true},{id:"gemini",ok:false,reason:"input-not-found"}]
```

### 5. usage-tracking

```markdown
---
name: usage-tracking
description: |
  서비스별 사용량 수집(공식 페이지 읽기, 메시지 집계, 토큰 추정)과 상태바 데이터 모델.
  사용 시점: 상태바·사용량 패널·한도 알림 구현이나 사용량 표시 오류 수리 시.
---

## 수집 방식
| mode | 서비스 | 방법 | 정확도 |
|------|--------|------|--------|
| official-page | Claude (유료 플랜) | 숨은 뷰(같은 partition)로 usage.url 로드 → 텍스트에서 "NN%" 와 초기화 문구 파싱 | 공식 수치 |
| count | ChatGPT, Gemini | 'message-sent' 이벤트 집계, 'limit-hit' 감지 | 앱 자체 집계 |
| api | API 탭 | 응답 usage 필드 | 정확 |

- official-page 파싱 실패(페이지가 비어 있거나 구조 변경) 시: claude.ai 로드 후 앱 내 이동으로 재시도 1회 → 그래도 실패면 "확인 불가"
- 조회 간격 기본 5분, 최소 2분. 앱이 최소화돼 있으면 15분

## 데이터 모델 (상태바로 보내는 값)
{ serviceId, mode, sessionPct?, weeklyPct?, resetAt?, todayMessages?, approxTokensToday?, exactTokensToday?, costTodayKrw?, status: 'ok'|'unknown'|'limit' , updatedAt }

## DB (0003_usage.sql)
usage_events(id, service_id, type, tokens_in_approx, tokens_out_approx, created_at)
usage_snapshots(id, service_id, session_pct, weekly_pct, reset_at, created_at)

## 상태바 표시 예
Claude 세션 42% · 주간 18% · 2시간 뒤 초기화 | ChatGPT 오늘 37회 · ≈52k | Gemini 오늘 12회 · ≈9k
```

### 6. local-storage-schema

```markdown
---
name: local-storage-schema
description: |
  AI Hub의 설정(JSON)과 데이터(SQLite) 저장 구조, 마이그레이션 규칙.
  사용 시점: 새 설정 항목·테이블 추가, 저장 관련 버그 수정 시.
---

## 설정 (electron-store → settings.json)
{ "layout": { "preset": "split-2", "ratios": [0.5,0.5], "presets": {} },
  "theme": { "mode": "dark", "vars": {} },
  "shortcuts": { "toggleWindow": "Control+Shift+Space", "broadcast": "Control+Shift+B" },
  "usage": { "intervalMin": 5, "alertPct": 80 },
  "api": { "enabled": false, "monthlyLimitKrw": 0, "usdToKrw": 0 } }

## DB (hub.db)
- 0001_shell.sql: meta(key, value)
- 0002_custom.sql: prompts(id, title, body, tags, created_at, updated_at) + FTS5 검색 테이블
- 0003_usage.sql: usage-tracking Skill 참고
- 0004_api.sql: api_messages(id, conversation_id, role, content, model, tokens_in, tokens_out, cost_usd, created_at)

## 규칙
- 마이그레이션 파일은 번호 순서, 한 번 배포된 파일은 수정 금지(새 번호로 추가)
- 각 Agent는 자기 번호 파일만 작성
- better-sqlite3 는 네이티브 모듈 → postinstall 에 electron-builder install-app-deps
```

### 7. windows-packaging

```markdown
---
name: windows-packaging
description: |
  electron-builder로 Windows 설치 파일을 만들고 시작 시 실행, 아이콘을 설정하는 방법.
  사용 시점: 설치 파일 빌드, 아이콘·앱 이름 변경, 설치 오류 해결 시.
---

## electron-builder.yml 핵심
appId: com.personal.aihub
productName: AI Hub
win: { target: [{ target: nsis, arch: [x64] }], icon: build/icon.ico }
nsis: { oneClick: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true }

## 시작 시 실행
app.setLoginItemSettings({ openAtLogin: settings.startup })

## 안내 사항
- 코드 서명이 없으므로 처음 실행 시 SmartScreen "Windows의 PC 보호" 경고 → "추가 정보 > 실행"
- 빌드 결과: dist\AI Hub Setup <버전>.exe
- 사용자 데이터(%APPDATA%\ai-hub)는 제거해도 남음 (로그인·설정 보존)
```

### 8. llm-provider-api (선택 단계)

```markdown
---
name: llm-provider-api
description: |
  Anthropic·OpenAI·Gemini API를 하나의 인터페이스로 스트리밍 호출하고 토큰·요금을 기록하는 규칙.
  사용 시점: API 채팅 탭 구현, 모델 추가, 요금 계산 수정 시. API 탭이 켜진 경우에만.
---

## 공통 인터페이스
interface ChatProvider {
  id: 'anthropic' | 'openai' | 'google';
  listModels(): Promise<string[]>;
  stream(req: { model, messages, system? }, onDelta: (text) => void): Promise<{ tokensIn, tokensOut }>;
}

## SDK와 토큰 필드
- Anthropic (@anthropic-ai/sdk): usage.input_tokens / output_tokens
- OpenAI (openai): 응답 usage 의 입력/출력 토큰 필드
- Google (@google/genai): usageMetadata.promptTokenCount / candidatesTokenCount
※ 구현 시 각 SDK 최신 문서로 필드명을 다시 확인한다.

## 요금
cost_usd = tokensIn/1e6 * price.input + tokensOut/1e6 * price.output (config/pricing.json, 사용자가 공식 가격표로 입력)

## 예제
입력: "Gemini 무료 등급으로 시험해볼래"
출력: 설정 > API 에서 Gemini 키만 입력하도록 안내, pricing 은 0으로 두고 상태바에 "Gemini API 오늘 3회 · 1,240 토큰" 표시
```

---

## 🔗 워크플로우

```
사용자 요청
   │
   ▼
hub-orchestrator (CLAUDE.md, 메인 세션)
   │
   ├─ 1단계 [순차] electron-shell-dev ── 뼈대·레이아웃·IPC·저장소 기반
   │
   ├─ 2단계 [병렬] ┬ webview-integrator ── 웹뷰·로그인·커스텀 주입·한 번에 보내기
   │               ├ usage-tracker-dev ── 상태바·사용량·알림
   │               └ customization-dev ── 설정·테마·단축키·프롬프트·편집기
   │      └ Orchestrator가 IPC 연결 통합 → npm run dev 확인
   │
   ├─ 3단계 [순차] qa-packager ── 체크리스트 검증 → 문제는 담당 Agent로 → 설치 파일
   │
   └─ 4단계 [선택] api-chat-dev ── 사용자가 요청할 때만
```

Progressive disclosure: Agent는 description만 항상 로드되고, 각 Skill 본문은 해당 작업을 할 때만 읽힌다. 선택자·스타일·요금 같은 자주 바뀌는 값은 JSON/CSS 파일(Level 3 리소스)에 둔다.

---

## 🚀 사용 방법

1. **Node.js 20 이상** 설치 (nodejs.org LTS) 후 `node -v` 로 확인
2. 빈 폴더 생성 (예: `C:\dev\ai-hub`) → Claude Code에서 폴더 열기
3. 이 문서를 붙여넣고: **"이 Start Prompt대로 Agent·Skill 파일부터 만들고 1단계 시작해줘"**
4. 1단계 끝나면 `npm run dev` 로 빈 탭 확인 → **"2단계 진행"**
5. 앱이 뜨면 각 탭에서 Claude·ChatGPT·Gemini에 한 번씩 로그인 (이후 유지)
6. **"3단계 진행"** → 점검 결과 확인 → `dist\AI Hub Setup x.y.z.exe` 설치

## 💡 사용 예시 (완성 후 Claude Code에 하는 요청)

- "Claude랑 Gemini 좌우 분할을 기본 레이아웃으로 해줘" → electron-shell-dev
- "ChatGPT 왼쪽 사이드바 숨기고 글씨 키워줘" → customization-dev(편집기) 또는 직접 앱에서 CSS 수정
- "한 번에 보내기가 Gemini에서 안 돼" → webview-integrator가 선택자만 수리
- "상태바에 Claude 주간 사용량만 크게 보여줘" → usage-tracker-dev
- "Perplexity 탭 추가해줘" → webview-integrator (services.user.json 한 항목 추가)
- "API 탭 켜고 월 2만원 한도 걸어줘" → api-chat-dev

## ⚠️ 알아둘 점

- 사이트가 업데이트되면 커스텀·한 번에 보내기·Claude 사용량 읽기가 가끔 깨질 수 있다. 앱이 ⚠로 알려주고, 수리는 대부분 JSON 선택자 수정으로 끝난다.
- Google 로그인(Gemini)은 내장 브라우저를 막을 수 있다. 막히면 Agent가 상황을 설명하고 대안을 제안한다.
- ChatGPT·Gemini의 "남은 횟수"는 사이트가 공개하지 않아 앱이 직접 센 값이고, 토큰은 모두 추정치(≈)다. 정확한 토큰은 API 탭에서만 나온다.
- 개인 사용 기준으로 설계했다. 각 서비스 이용약관을 지키며 사용한다.

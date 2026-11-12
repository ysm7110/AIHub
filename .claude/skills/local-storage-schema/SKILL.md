---
name: local-storage-schema
description: |
  AI Hub의 설정(JSON)과 데이터(SQLite) 저장 구조, 마이그레이션 규칙.
  사용 시점: 새 설정 항목·테이블 추가, 저장 관련 버그 수정 시.
---

## 설정 (electron-store → settings.json)
코드 기준: src/main/storage/settings.ts 의 AppSettings + defaults (새 항목은 여기에 타입·기본값 추가)
{ "window": { "x", "y", "width", "height", "maximized" },
  "general": { "closeToTray": true, "startup": false },
  "layout": {
    "current": { "count": 1|2|3|4, "direction": "row"|"column"|"grid", "ratios": [..], "panes": ["claude","chatgpt","gemini",""], "focused": 0 },
    "ratiosByMode": { "2-row": [0.5,0.5], "4-grid": [0.5,0.5] },
    "presets": { "<이름>": <current 와 같은 형태> } },
  "theme": { "mode": "dark", "vars": {} },
  "shortcuts": { "toggleWindow": "Control+Shift+Space", "broadcast": "Control+Shift+B", "jumpNext": "Control+Shift+J" },  // toggleWindow, jumpNext = 전역 단축키
  "usage": { "intervalMin": 5, "alertPct": 80 },
  "api": { "enabled": false, "monthlyLimitKrw": 0, "usdToKrw": 0 },
  "claudeCode": { "exePath": "" },   // [cc] 비어 있으면 자동 찾기(PATH → %USERPROFILE%\.local\bin\claude.exe)
  "codex": { "exePath": "" },        // [cc] Codex 탭. 비어 있으면 자동 찾기(%APPDATA%\npm 의 @openai\codex vendor codex.exe → `where codex` 옆 npm 패키지). .cmd 는 안 됨
  "antigravity": { "exePath": "", "enabled": false },  // [cc] Antigravity 탭. enabled 기본 false (키가 없어도 꺼짐, 정확히 true 일 때만 켜짐).
                                     // 꺼져 있으면 agy 를 어떤 경우에도 실행하지 않음 (where agy·--version·models·채팅·비교·예약·AI 회의·이어가기 모두).
                                     // 탭·선택지도 숨김. 설정 > 서비스 > Antigravity 에서 약관 경고 확인 후 켬 (IPC cc:agyEnabled / cc:setAgyEnabled).
                                     // exePath '' = 자동 찾기 (%LOCALAPPDATA%\agy\bin → `where agy`)
  "alerts": {                        // [activity] 작은 상태 창, 알림, 작업 표시줄, 소리. 빠진 키는 기본값으로 채워 읽음 (src/main/activity/alerts.ts)
    "miniWindow": true, "notifyDone": true, "notifyApproval": true, "taskbar": true,
    "sound": { "enabled": true, "volume": 0.6,                      // volume 0~1
      "done": { "builtin": "chime", "file": "" },                   // builtin: chime|ding|pop|double|none
      "approval": { "builtin": "double", "file": "" } },            // file: %APPDATA%\ai-hub\sounds\ 안의 파일 이름 (wav/mp3/ogg, 5MB 이하). 있으면 builtin 대신 재생
    "miniPos": null } }              // 작은 창 위치 {x,y}, null = 주 화면 오른쪽 아래

## DB (hub.db)
- 0001_shell.sql: meta(key, value)
- 0002_custom.sql: prompts(id, title, body, tags, created_at, updated_at) + FTS5 검색 테이블
- 0003_usage.sql: usage-tracking Skill 참고
- 0004_cc.sql: Claude Code 탭. cc_rooms(id TEXT PK, name, cwd, model, permission, allowed_tools JSON, session_id, created_at, updated_at),
  cc_messages(id INTEGER PK, room_id → cc_rooms ON DELETE CASCADE, role 'user'|'assistant'|'tool'|'system'|'error'|'log', content JSON {text, tool?, log?}, created_at) + room_id 인덱스
  ('log' = 한 턴의 진행 로그 CcRunLog, 그 턴 답변 뒤에 저장. role 은 TEXT 라 새 마이그레이션 없이 추가함)
- (API 탭용, 아직 없음) 0005_api.sql 예정: api_messages(id, conversation_id, role, content, model, tokens_in, tokens_out, cost_usd, created_at)
- 0006_cc_engine.sql: Codex 탭. cc_rooms 에 engine TEXT NOT NULL DEFAULT 'claude' ('claude'|'codex'),
  effort TEXT NOT NULL DEFAULT 'default' (codex 추론 강도 'default'|'low'|'medium'|'high', claude 방은 항상 'default') 추가 + (engine, updated_at) 인덱스.
  기존 방은 그대로 Claude Code 방. codex 방: model 은 항상 'default', permission 은 'read'(read-only 샌드박스)|'edit'(workspace-write),
  session_id = Codex thread id, allowed_tools 미사용. 메시지/로그(cc_messages)는 두 엔진 공용.
  (0005 는 API 탭 예약이라 비워 둠. 러너는 이름 기준으로 안 적용된 파일을 모두 적용하므로 0005 가 나중에 생겨도 적용됨)

## 규칙
- 마이그레이션 파일은 번호 순서, 한 번 배포된 파일은 수정 금지(새 번호로 추가)
- 각 Agent는 자기 번호 파일만 작성
- better-sqlite3 는 네이티브 모듈 → postinstall 에 electron-builder install-app-deps

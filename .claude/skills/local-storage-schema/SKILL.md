---
name: local-storage-schema
description: |
  AI Hub의 설정(JSON)과 데이터(SQLite) 저장 구조, 마이그레이션 규칙.
  사용 시점: 새 설정 항목·테이블 추가, 저장 관련 버그 수정 시.
---

## 어디가 기준인가
- 설정(electron-store → settings.json): src/main/storage/settings.ts 의 AppSettings + defaults. 새 항목은 여기에 타입·기본값 추가.
  옛 settings.json 에 없는 키는 기본값으로 채워 읽게 한다(예: shortcuts.quickAsk, alerts.* — src/main/custom/index.ts, src/main/activity/alerts.ts).
- DB(hub.db): src/main/storage/migrations/NNNN_<영역>.sql (현재 0001~0017, 0005 없음). 테이블 구조는 해당 .sql 을 직접 읽는다.
- 항목별 설명(설정 키 의미, cc_rooms·cc_messages·되돌리기·승인 규칙 컬럼 해설): docs/STORAGE_SCHEMA.md — 필요할 때만 읽기.

## 놓치기 쉬운 것
- 0005 는 API 탭(api_messages) 예약 번호라 비워 둠. 러너는 이름 기준으로 안 적용된 파일을 모두 적용하므로 나중에 생겨도 적용됨.
- cc_messages.role 은 TEXT 라 새 role('log' 등)은 마이그레이션 없이 추가 가능. cc_messages 는 claude·codex·agy 엔진 공용.
- settings.antigravity.enabled 는 정확히 true 일 때만 켜짐. 꺼져 있으면 agy 를 어떤 경로로도 실행하지 않음.
- 되돌리기 스냅샷: git 저장소가 아닌 폴더는 %APPDATA%\ai-hub\snapshots\<경로 해시>\ 전용 git 폴더 사용(사용자 폴더에 .git 생성 금지).
- cc_rooms.rules 가 NULL 이면 allowed_tools 를 허용 규칙으로 읽음(allowed_tools 도 계속 같이 기록).

## 규칙
- 마이그레이션 파일은 번호 순서, 한 번 배포된 파일은 수정 금지(새 번호로 추가)
- 각 Agent는 자기 번호 파일만 작성
- better-sqlite3 는 네이티브 모듈 → postinstall 에 electron-builder install-app-deps

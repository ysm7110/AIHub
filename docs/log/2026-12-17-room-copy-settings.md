# 2026-12-17 새 방이 원래 방의 설정을 이어받기

## 무엇을
- 사용자 불편: Codex 방에서 새 방(같은 AI로 이어가기)을 만들면 Claude 협업 같은 방별 설정이 안 따라옴.
- 같은 AI·같은 작업 폴더로 새 방을 만들 때 방별 스위치를 모두 복사: Claude 협업(개발 맡기기는 수정 허용 방만, 아니면 검토만으로), 자동 교차 검토, Unity AI 안내, 캐시 만료 안내, 계획 먼저 받기, 간결 답변·긴 결과 줄이기, 승인 규칙과 "계속 허용" 도구(사용자가 함께 따라오게 해 달라고 함, 규칙 id 는 새로).
- 적용 경로: "새 방으로 이어가기"(handoff same), "작은 모델로 새 방"(대화 있는 방 = handoff, 대화 없는 방 = cc:createRoom copyFrom).
- 빈 "새 방 만들기"와 다른 AI로 이어가기는 그대로(기본값으로 시작).
- 파일: src/main/claudeCode/rooms.ts(copyRoomSettings, createRoomFrom, sameRoomPlace), handoff.ts, index.ts(cc:createRoom copyFrom), src/shared/ipc/cc.ts(CcRoomInput.copyFrom), Composer.tsx.

## Codex 검토 (high, docs/log/codex/2026-12-17-room-copy.*)
- 고치면 통과. 3개 모두 코드로 확인 후 반영: 요약 중 원래 방이 바뀌면 최신 값으로 만들고 폴더가 바뀌었으면 중단 / 없는 방·다른 엔진·다른 폴더 copyFrom 은 오류로 거절 / 방 만들기와 복사를 한 트랜잭션으로.

## 확인한 것
- 타입 검사 통과.
- 시험용 앱(qa-checker): Codex 방 이어가기 → 새 방 설정 창에 검토만·검토 안 함 그대로. Claude 방 이어가기 → 계획 먼저·간결·출력 줄임·캐시 안내 끔·승인 규칙 1개 그대로. copyFrom 같은 곳은 복사, 다른 곳은 안 됨. dev→review 강등 확인.
- 검토 반영 뒤 재점검: 없는 방 copyFrom → "방을 찾을 수 없어요" 오류·방 안 생김 / 다른 폴더·엔진 → 거절·방 안 생김 / copyFrom 없는 보통 새 방은 기본값으로 정상.

## 못 본 것
- Unity AI 안내 복사(시험 폴더가 Unity 프로젝트가 아님).
- "작은 모델로 새 방" 버튼을 직접 누르지는 않음(같은 IPC 로 대신 확인).

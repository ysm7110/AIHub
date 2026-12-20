# 2026-12-20 도우미 설정 한 곳으로 정리

## 무엇을
- 방 설정 → AI 협업을 Claude·Codex 방 같은 모양으로: "이 방에서 부를 수 있는 AI" 칩 + "맡기는 정도"(의견만/수정 맡기기) + Claude 방 잔여량 안내 체크 + 자동 교차 검토. Antigravity 방은 안내 한 줄.
- 도우미 모델·추론 강도·용도는 설정 → 일반 → 방 공통 설정으로 이동(검토 모델 칸은 뺌). 도구 → 연결은 "앱 밖(터미널)에서 쓸 때" 접힌 줄로.
- 실행: 앱이 실행마다 MCP `aihub-room` 을 넘긴다(Claude: SDK mcpServers, Codex: 협업 경로 일반화). 앱 안에서 사용자 등록 `aihub-agents` 는 막음. Claude 방 도우미 호출은 매번 승인 카드(계속 허용 없음), 출처 dynamic 만 허용. Codex 는 TOML 파서(smol-toml 1.9.1 추가, asarUnpack 한 줄)로 사용자·프로젝트 설정을 읽고 불확실하면 도우미를 붙이지 않음. rooms.live.json 은 run id·버전·5분 시각 확인, 쓰기 실패 시 무효화.
- 저장: 0024_cc_helpers(helpers·delegate·quota_note, 권한 넓어지지 않게 옮김), 0025_cc_helper_move(첫 시작 옮기기 대상 표시, 등록 경로가 정확히 같을 때만).
- 기획·검토: docs/plans/2026-12-20-helper-settings.md, .codex.txt(기획, 고치면 통과), .code.codex.txt(코드 높음, 고치면 통과).
- 받지 않은 검토 지적: 사용자 본인 PermissionRequest 훅 격리(사용자 설정, 다른 도구와 같음), 같은 사용자 프로세스의 상태 파일 위조(앱 설정·DB 도 바꿀 수 있는 범위), 수정 도우미 실행 도중 폴더 잠금(기존 Codex 협업과 같은 한계, roomHelpers.ts 주석).

## 확인한 것
- 빌드, scripts/*.test.mjs 19개 파일.
- 시험용 앱(1280×672, 어두운·밝은 테마): Claude 방 Codex 칩 → 승인 카드(허용·거절만, 상세에 수정 여부·전문) → Codex 답. 칩 끄면 안 부름(사용자 등록 aihub-agents 가 있는 상태). Codex 방 Claude 칩 → Claude 답(도우미 모델 Haiku). AI 협업 묶음·숨김 규칙·읽기만 방 흐림·Antigravity 방 안내, 방 공통 설정 도우미 묶음, 도구 → 연결 접힌 줄, 껐다 켜도 저장 유지.

## 못 본 것
- 폴더 바꿀 때 folderReset 문구(폴더 창 자동 조작 불가, IPC 로 도우미 비워짐만 확인), 폴더 정해진 템플릿 + 폴더 변경.
- [해제] 상태에서 도우미, 잔여량 안내만 켠 기존 방, 권한 바꾼 뒤 이어 대화, 두 방 같은 폴더 동시 수정 맡기기, 0.9.4 DB 옮기기, Antigravity 칩·응답, 설치본의 smol-toml.
- 점검 메모: 도우미 Claude 기본 모델이 Opus 라 한도 찬 계정에서는 Codex 방이 Claude 를 못 부름(오류 문구는 전달됨). 방 공통 설정의 모델 칸이 앱 켠 직후 몇 초 늦게 뜸.
- 배포 때 소식 한 줄: "예약 실행·비교·회의에서는 사용자 등록 도우미가 빠지고, 방 설정 → AI 협업에서 고른 도우미만 쓰여요."

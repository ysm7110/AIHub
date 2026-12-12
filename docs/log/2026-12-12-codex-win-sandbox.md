# Codex 방 명령 실행: Windows 실행 제한 장치 켜기 (2026-12-12)

## 원인
- 앱은 Codex 를 "승인 묻지 않음(never) + 읽기 전용/작업 폴더만 수정"으로 돌림. Windows 에서는 Codex 의 실행 제한 장치(샌드박스)가
  꺼져 있으면 가둘 방법이 없어 모든 명령이 "blocked by policy" 로 거절됨. Codex 0.174.0·0.177.x 모두 같음(부품 올리기와 무관).

## 무엇을
- 앱이 Codex 를 돌릴 때 설정 `windows.sandbox = "unelevated"` 하나만 넘김(Codex 자체 기능, 관리자 설치 필요 없음).
  (src/main/codex/winSandboxCore.ts 새 파일, runner.ts, scripts/codex-win-sandbox.test.mjs)
- 안전 검사(assertSafeCodexOptions)는 정확히 그 객체 하나만 허용. 그 밖의 config·configOverrides 는 전처럼 모두 막음.
- 누군가 이미 Windows 샌드박스를 정해 둔 경우(사용자 ~/.codex/config.toml, 작업 폴더나 위 폴더의 .codex/config.toml)나
  그 파일을 못 읽은 경우에는 아무것도 넘기지 않음(더 강한 "elevated" 를 약한 값으로 덮어쓰지 않게, 애매하면 건드리지 않음).
- 승인 정책·읽기 전용/수정 허용은 그대로. 승인 없이 실행하는 옵션은 쓰지 않음.

## Codex 코드 검토(높음, 보안) — 2026-12-12-codex-win-sandbox.review.codex.txt
- 반영: TOML 판정이 좁아 elevated 를 놓칠 수 있던 것(넓게 판정), 프로젝트 설정 파일도 확인, 못 읽으면 넘기지 않음, Windows 가 아니면 파일을 읽지 않음, 주석의 "더 좁히기만 한다"는 틀린 말 수정.
- 반영 안 함: Windows 시스템 전체 설정 파일 위치(모름), getter·Proxy 로 검사를 속이는 경우(앱이 매번 새 고정 객체를 만듦).

## 확인한 것
- 터미널의 Codex 로 직접: 읽기 전용에서 dir 실행됨·쓰기 막힘, 수정 허용에서 폴더 안 쓰기 됨·폴더 밖(홈 폴더) 쓰기 막힘
- 실제 앱 창(시험 프로필, 1280×672): 읽기만 방에서 dir 실행·쓰기 거절, 수정 허용 방에서 파일 만들기, 홈 폴더 쓰기 거절, 이어 보내기, main 로그 오류 없음

## 알아 둘 것 / 못 본 것
- 수정 허용 방은 임시 폴더(%TEMP%)에도 쓸 수 있음(Codex 의 기본 동작으로 보임 — 문서로 확인하지는 않음).
- 명령 출력의 한글이 가끔 깨짐(Codex 가 스스로 UTF-8 로 다시 실행해 결과는 정상).
- 못 본 것: 까만 창 번쩍임, 설정 파일에 이미 Windows 샌드박스가 있는 PC, 네트워크 명령, 자동 검토·도우미로 도는 Codex(다른 실행 경로).

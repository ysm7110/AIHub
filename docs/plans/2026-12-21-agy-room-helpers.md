# Antigravity 방에서도 다른 AI 를 도우미로 부르기 기획서

- 날짜: 2026-12-21 / 쓴 이: planner / 상태: 초안
- 앞 기획: docs/plans/2026-12-20-helper-settings.md(8번에서 미룬 일), docs/log/2026-12-21-helper-no-card.md(칩을 켠 도우미는 카드 없이)

## 1. 누가 언제 쓰나
Antigravity 방에서 일을 시키다가 "이건 Codex(또는 Claude)한테도 물어보게 하자"고 생각한 순간. 지금은 방 설정에 "아직 다른 AI 를 부를 수 없어요" 한 줄만 있어서 방을 옮겨야 한다.

## 2. 화면 어디에 (새 자리 없음)
- **방 설정 → AI 협업 묶음 재사용**(RoomOptions.tsx 40줄의 Antigravity 방 분기를 없애고 Claude·Codex 방과 같은 그리기를 탄다):
  - 줄 1 "이 방에서 부를 수 있는 AI": 칩 [Claude] [Codex](다른 방과 같은 이름, 자기 자신은 없음. "(읽기만)" 글자도 없음).
  - 줄 2 "맡기는 정도" [의견만] [수정 맡기기]: 지금 규칙 그대로(도우미가 없으면 숨김, 방 권한이 수정 허용이 아니면 흐림 + 이유 한 줄).
  - 안내 한 줄: 기존 sendNote 를 쓰고, Antigravity 방에서만 끝에 한 문장을 붙인다 → "처음 보낼 때 Antigravity 설정에 AI Hub 연결을 하나 등록해요(앱 밖에서는 아무 도구도 안 보여요)." 문구는 config/subagents.default.json `text`.
  - 잔여량 안내 체크·자동 교차 검토 줄은 Antigravity 방에 없다(지금도 저장에서 거절).
- 뒤에서 하는 일(사용자는 안 봄):
  - **등록 = 실행 직전, `agy mcp add` 로만**(추천. 이유: 칩을 켠 뒤 Antigravity 를 껐다 켜거나 앱을 다시 설치해도 저절로 맞춰지고, 등록하는 곳이 한 군데다). 칩이 켜진 방에서 사람이 보낸 첫 실행 때만, ~/.gemini/config/mcp_config.json 을 **읽어서** aihub-room 이 없으면 add. 파일을 직접 쓰지 않는다. 두 방이 동시에 시작해도 한 번만 하게 앱 안에서 줄을 세운다. 등록 뒤 다시 읽어 확인한다.
  - 등록 내용: 이 앱 실행 파일 + aihub-agents-mcp.cjs + `--for antigravity`, 환경 값 ELECTRON_RUN_AS_NODE=1 하나. **데이터 경로는 넣지 않고 실행마다 환경 변수로** 넘긴다(이유: 시험 프로필과 실제 프로필이 agy 등록 하나를 같이 쓴다).
  - 이미 있을 때: 앱이 만든 모양(스크립트 이름 aihub-agents-mcp.cjs + `--for antigravity`)인데 경로만 다르면 옛 설치의 것이므로 remove 후 add. 그 밖의 같은 이름(사용자가 따로 만든 것)은 건드리지 않고 이번 실행에 붙이지 않는다 + 방에 회색 한 줄(기존 tell 규칙: 같은 이유는 앱을 켠 동안 방마다 한 번).
  - 작업 폴더 `<폴더>/.agents/mcp_config.json` 에 aihub-room 이 있으면 어느 쪽이 뜰지 확실하지 않으므로 붙이지 않는다(회색 한 줄). **작업 폴더 파일 방식은 쓰지 않는다**: 폴더를 신뢰하기 전엔 막히고, 사용자 프로젝트 폴더에 앱 파일을 남기게 된다.
  - 실행: 고른 도우미만 `--settings` 의 permissions.allow 에 `mcp(aihub-room/ask_claude)`·`mcp(aihub-room/ask_codex)` 를 넣는다(`*` 안 씀). 읽기 전용 방은 지금 deny(write_file·command) 와 agentMode "" 그대로. 수정 허용 방은 `--mode accept-edits` + allow 만 든 `--settings`(아래 6 의 시험 1 에서 확인).
  - assertSafeAgyFlags: `--settings` 값이 순수 함수가 만든 정해진 문자열 목록(권한 2가지 × 도우미 조합 3가지 + 기존 읽기 전용) 중 하나와 **글자 그대로 같을 때만** 통과. 수정 허용 방은 `--mode accept-edits` 하나 + 그 목록의 `--settings` 0~1개. 나머지 규칙(위험 낱말, `=` 붙인 형태 거절)은 그대로.
  - agy 프로세스 환경 변수로 AIHUB_COLLAB_MODE·CWD·ROOM·RUN·HELPERS·MAX + 데이터 경로를 넘긴다(agy 가 MCP 자식까지 그대로 전한다: 총괄 확인 4). 서버는 지금처럼 매번 rooms.live.json 으로 이 실행·방·도우미를 다시 검사. **`--for antigravity` 는 이 환경 변수가 없으면 도구 0개**(터미널 agy, Claude·Codex 방이 부른 ask_antigravity 안의 agy 모두 해당. 후자는 AIHUB_COLLAB_* 를 지우고 깊이 1 이라 이중으로 0개).
  - 고르는 규칙은 collabPlanFor 그대로(사람이 방 채팅에서 보낸 것만, 예약·비교·회의·팀 방 제외). Antigravity 가 Antigravity 를 부르는 일은 없다.

## 3. 대신 뺄 것 · 합칠 것
- 뺌: Antigravity 방 전용 안내 한 줄(agyRoom 문구)과 RoomOptions 의 Antigravity 분기. 세 종류 방이 한 그리기를 쓴다.
- 뺌: rooms.ts 의 "Antigravity 방에서는 아직…" 거절. **새 migration 은 필요 없다**(helpers·delegate 칸은 0024 에 이미 있고 방 종류와 무관. ENGINE_HELPERS.antigravity 를 ['claude','codex'] 로 바꾸면 저장·읽기가 그대로 통한다).
- 새로 더하는 화면 요소 없음.

## 4. 같은 정보가 두 곳에 나오지 않나
켜고 끄기는 방 설정 칩 한 곳. 등록 상태는 따로 보여 주지 않는다. 도구 → 연결의 Antigravity MCP 목록(기존)에 aihub-room 이 보이면 "앱이 관리"로 표시되게 config/health.default.json `appManaged` 에 이름만 더한다(지울 수 있는 곳도 여기 하나).

## 5. 1280×672 에서
지금 한 줄 → 칩 줄 + (수정 허용 방이면) 맡기는 정도 줄 + 안내 한 줄. Codex 방보다 짧다(검토 줄 없음). 칩 2개라 한 줄에 들어간다. 좁을 때 규칙은 다른 방과 같다.

## 6. 고칠 영역과 담당 (순서: run-dev 시험 1 → run-dev 나머지 → chat-ui-dev)
| 영역·파일 | 담당 | 겹칠 수 있나 |
|-----------|------|--------------|
| 시험 1(먼저, 결과를 총괄에 보고): 수정 허용 방 `--mode accept-edits --settings {"permissions":{"allow":["mcp(aihub-room/ask_codex)"]}}` 에서 도구가 불리고 파일 수정이 여전히 되는지, 모드가 auto 로 바뀌지 않는지. 안 되면 수정 허용 방은 이번에 도우미 없이(회색 한 줄) | run-dev | - |
| antigravity/flagsCore.ts(설정 문자열 만들기·검사), antigravity/runner.ts(agyArgs·childEnv 에 도우미 값), 새 antigravity/roomServer.ts(등록 확인·add·옛 등록 교체, mcpCore 의 buildAgyAdd·parseAgyConfig 재사용, mcp.ts 는 안 고침) | run-dev | 없음 |
| codex/collabCore.ts(ENGINE_HELPERS, collabPlanFor 에 antigravity, 등록 모양 비교 순수 함수), claudeCode/roomHelpers.ts(prepareHelpers 의 agy 분기, writeLive 에 agy 방 포함), claudeCode/runner.ts(driveAgy 에 도우미 넘기기), rooms.ts(거절 문구 제거), resources/aihub-agents-mcp.cjs(side antigravity, 데이터 경로 환경 변수, 환경 변수 없으면 0개), config/health.default.json(appManaged) | run-dev | claudeCode/runner.ts·rooms.ts 는 다른 방과 겹치기 쉬움. WORKBOARD 확인 |
| RoomOptions.tsx(Antigravity 분기 제거), config/subagents.default.json(agy 안내 문장) | chat-ui-dev | claude-code.css 는 손대지 않는 것이 목표 |
- 시험: scripts/codex-collab.test.mjs 에 설정 문자열 목록·assertSafeAgyFlags 통과/거절·등록 모양 비교·side antigravity 도구 목록(환경 없음=0) 추가.
- 보안 검토: Codex 높음(실행 인자·사용자 전역 설정 등록). 승인 없이 도는 옵션은 쓰지 않는다. ~/.gemini 는 mcp_config.json 만 읽는다.

## 7. "됐다"의 기준 (AIHUB_PROFILE=test, Antigravity 로그인된 PC)
1. 설정에서 Antigravity 를 켠다. 읽기만 Antigravity 방 → 방 설정 → AI 협업에 [Claude] [Codex] 칩과 안내 한 줄이 보이고, 맡기는 정도는 칩을 켜기 전엔 숨겨져 있다.
2. [Codex] 를 켜고 저장, "Codex 에게 1+1 물어봐 줘"를 보낸다 → 카드 없이 Codex 답이 방에 온다. 실행 기록에 aihub-room 도구가 보인다.
3. [Codex] 를 끄고 같은 요청 → 부르지 않는다(도구 호출 없음).
4. PowerShell 에서 `agy mcp list` 에 aihub-room 이 있고, 터미널 agy 에서 그 서버 도구가 0개다. 도구 → 연결 Antigravity 목록에 "앱이 관리"로 보인다.
5. 수정 허용 방(시험 1 이 통과한 경우)에서 [수정 맡기기]를 고를 수 있고 읽기만 방에서는 흐리다. 같은 이름을 다른 내용으로 등록해 두면 회색 한 줄과 함께 도우미 없이 답한다.
6. 1280×672 에서 묶음에 가로 스크롤·넘침이 없다. 순수 시험 통과.

## 8. 하지 않을 것
- Antigravity 를 끄거나 앱을 지울 때 등록 자동 삭제: 하지 않는다. 끄면 agy 를 부를 수 없고(agyAllowed), 남아 있어도 도구 0개라 무해하다. 지우려면 도구 → 연결 Antigravity 목록의 기존 [지우기]. 추측: 앱을 지운 뒤에는 agy 가 시작할 때 이 서버를 못 띄웠다는 알림을 낼 수 있다.
- 작업 폴더 .agents 파일 방식, `mcp(aihub-room/*)` 같은 넓은 허용, agy 전역 설정 파일 직접 쓰기.
- Antigravity 방의 잔여량 안내·자동 교차 검토, 예약 실행·회의·비교에서 도우미.
- Antigravity 방에서 도우미 모델·용도 따로 두기(방 공통 설정의 기존 도우미 묶음을 그대로 따른다).

## 검토 반영 (Codex, 고치면 통과 — 2026-12-21-agy-room-helpers.codex.txt) — 본문보다 우선
1. 첫 등록 때 방에 안내 한 줄: "Antigravity 설정에 AI Hub 도우미 연결을 등록했어요. 앱 밖 Antigravity 에도 보이고, 앱을 지워도 남아요. 빼려면 도구 → 연결." 문구는 JSON. 빼는 곳은 기존 도구 → 연결 목록.
2. 소유권: 앱이 등록할 때 등록 내용(명령·인자·env)을 userData 에 기록하고, mcp_config 의 aihub-room 이 그 기록과 정확히 같을 때만 "앱이 관리"로 본다. **옛 등록 자동 교체·삭제는 첫 버전에서 뺀다** — 다르면 건드리지 않고 그 실행엔 붙이지 않으며 회색 안내(도구 → 연결에서 정리).
3. 읽기 실패·손상·등록 실패·충돌이면 도우미 없이 진행하고 허용 규칙도 협업 환경 변수도 넘기지 않는다.
4. 협업 환경 변수는 run id·방 id 만(비밀 없음). 스크립트는 환경 변수만 믿지 않고 rooms.live.json(run id·버전·시각·실행 중·방 권한)으로 매 호출 재검사, 실행 끝나면 거절. 사용자의 agy 허용·거부 규칙이 그대로 유지되는지 시험.
5. 시험 추가: 두 방 동시 실행, 실행 취소 뒤 호출 거절, 시험·실제 프로필 동시, 앱 업데이트 후 동작(경로 바뀜 → 안내), (가능하면) 앱 밖 agy 에서 도구 0개.
6. 수정 허용 방 시험(run-dev 첫 일)이 실패하면 그 방에서는 칩을 흐리게 + 이유 한 줄. 

## 코드 검토 반영 (Codex 높음, 고치면 통과 → 총괄 반영)
- 반영 1: 폴더를 바꾸면 Antigravity 방도 도우미·수정 맡기기를 끈다(rooms.ts updateRoom, 모든 엔진). 시험 추가.
- 반영 2: Antigravity 쪽 스크립트는 실행 시작 폴더와 지금 방 폴더가 다르면 거절(agyCollabFrom). 시험 추가.
- 반영 5: 중지 요청 즉시 rooms.live.json 에서 그 실행을 뺀다(stopRun·killRun → writeLive, stopping 제외).
- 반영 6 일부: 등록 직후 작업 폴더 설정(.agents\mcp_config.json) 충돌을 다시 확인.
- 반영 7 일부: 지우는 곳 안내를 "도구 → 양쪽 비교 → [Antigravity 에서 빼기]"로 고침.
- 안 받음 3: 같은 사용자 권한의 다른 MCP 서버·프로그램이 실행 id 를 받아 쓰는 것은 막을 수 없다(이전 검토와 같은 판단). 사용자가 직접 설치한 MCP 서버는 이미 사용자 권한으로 도는 코드다. 호출 한도는 프로세스마다 센다(알려진 한계, UNVERIFIED 아님·기록만).
- 안 받음 4: 기록이 없어도 지금 앱이 등록할 것과 "완전히 같은" 등록이면 앱 것으로 본다(시험·실제 프로필 공유). 앱은 그 등록을 바꾸거나 지우지 않으므로 넓어지는 권한이 없다.
- 안 받음 6 일부: 빈 mcp_config.json 은 agy 가 다루는 파일이고 앱은 agy mcp add 로만 등록하므로 "없음"으로 본다. 두 프로필 동시 첫 등록은 드묾 → 기록만.
- 안 받음 7 일부: health.default.json appManaged 에 aihub-room 을 넣으면 같은 이름 사용자 연결의 [빼기]까지 사라짐 → 그대로 둠(다른 프로그램에 복사돼도 환경 변수가 없어 도구 0개).

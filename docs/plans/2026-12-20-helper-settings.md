# 도우미 설정 한 곳으로 정리 기획서

- 날짜: 2026-12-20 / 쓴 이: planner / 상태: 초안
- 불편: docs/USABILITY.md 2026-12-20 "AI 종류·방마다 도우미 설정이 달라 쓰기 어렵다"

## 1. 누가 언제 쓰나
방에서 일을 시키다가 "이건 Codex(또는 Claude)한테 물어보게 하자"고 생각한 순간. 지금은 도구 → 연결의 [연결], 방 설정의 "Claude 협업"/"AI 잔여량 안내", 설정 → Antigravity 켜기, 도우미 체크까지 네 곳을 거쳐야 하고 방 종류마다 칸 이름과 뜻이 다르다.

## 2. 화면 어디에 (새 자리 없음)
- **켜는 곳 = 방 설정 → "AI 협업" 한 곳** (RoomOptions.tsx). Claude·Codex 방이 같은 모양:
  - 줄 1 "이 방에서 부를 수 있는 AI": 켜고 끄는 칩 2개(자기 자신 뺌). Claude 방 [Codex] [Antigravity], Codex 방 [Claude] [Antigravity]. Antigravity 칩 옆에는 늘 "(읽기만)".
  - 줄 2 "맡기는 정도": [의견만] [수정 맡기기]. 수정 맡기기는 위 권한이 "작업 폴더 수정 허용"일 때만 고를 수 있고, 아니면 흐리게 + 이유 한 줄(지금 Codex 방 규칙 그대로). Antigravity 에는 적용 안 됨(늘 읽기만).
  - 줄 3 "자동 교차 검토": 지금 칸 그대로.
  - 안내 한 줄: "고른 AI 에게 이 폴더 내용이 보내지고 그 AI 사용량도 들어요."
- **앱 전체 기본값 = 설정 → 일반 → 방 공통 설정** (CommonSettings.tsx, 이미 자동 검토 기본값·검토 모델이 있는 곳)에 "도우미" 묶음: AI 별 모델·추론 강도, AI 별 용도. 추천 이유: 검토 모델이 이미 여기 있어서 모델을 한 곳으로 합칠 수 있다.
- **새 방의 기본 도우미**는 새 칸을 만들지 않고, 오늘 생긴 방 설정 맨 위 "이 AI의 새 방 기본값"(Templates.tsx)에 도우미·맡기는 정도를 함께 담는다.
- Antigravity 방: 지금 안내 글을 한 줄로 줄임 "Antigravity 방에서는 아직 다른 AI 를 부를 수 없어요."
- 뒤에서 하는 일(사용자는 안 봄): 앱이 실행할 때마다 도우미 연결(MCP)을 직접 넘긴다. Codex 방은 이미 이렇게 한다(src/main/codex/collabCore.ts). Claude 방도 같은 방식으로 바꾼다. 설치된 SDK 의 Options 에 `mcpServers` 가 있다(node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts 2174). 그래서 **[연결]을 누르지 않아도 방에서 켜기만 하면 된다.**

## 3. 대신 뺄 것 · 합칠 것
| 지금 | 바뀜 |
|------|------|
| Codex 방 "Claude 협업"(끔/검토만/개발 맡기기) + Claude 방 "AI 잔여량 안내"(끔/켬) | 위 줄 1·2 로 합침. 잔여량 안내는 따로 칸을 두지 않고 "도우미를 하나라도 켜면 같이 켜짐"(지금 Codex 방이 이미 이렇다: COLLAB_QUOTA_NOTE). 잔여량은 '누구에게 맡길지' 판단용이라 도우미 없이는 쓸모가 없다 |
| 도구 → 연결 → 서로 도우미로 쓰기(Mcp.tsx 773-887): [연결]·Antigravity 체크·모델·용도·allowEdits 안내 | 모델·용도는 방 공통 설정으로 옮김. [연결]/[해제], Antigravity 도우미 체크, allowEdits·timeoutMin 안내는 접힌 줄 "앱 밖(터미널)에서 쓸 때" 하나로. Antigravity [연결 시험]은 도구 점검이라 그 줄에 남김 |
| 모델 두 벌: 검토 모델(review.json, ReviewModels) + 도우미 모델(subagents.json) | 화면에는 AI 별 모델 하나("다른 AI 가 부를 때·검토할 때 쓰는 모델"). 검토 모델 고르는 칸은 뺀다. 지금도 비어 있으면 도우미 모델을 따르므로(review.ts 118-130) 그 규칙은 그대로. review 파일에 값이 따로 적혀 있을 때만 "자동 검토는 따로 정한 모델(이름)을 써요 [도우미 모델 따르기]" 한 줄을 보인다 |
| 수정 권한 두 벌: allowEdits(전체) + 방 collab | 앱 안의 방에서는 **방의 "맡기는 정도"만** 따른다(mcp.cjs 204-205·535 의 협업 규칙을 모든 방에 넓힘). allowEdits 는 앱 밖 터미널용으로만 남음 |
| Antigravity 스위치 둘·이름 셋 | 앱 안: 설정 → Antigravity 켜기(약관 동의, 그대로) + 방 칩. antigravityHelper 체크는 "앱 밖에서 쓸 때" 접힌 줄 안으로. 화면 이름은 "Antigravity (읽기만)" 하나로 통일 |
| timeoutMin 두 개 | 합치지 않음. 도우미 한 번 부르기(subagents)와 자동 검토 실행(review)은 다른 일이다. 각 config 의 `_help` 에 무슨 시간인지 한 줄씩 적는다 |

## 4. 같은 정보가 두 곳에 나오지 않나
켜고 끄기는 방 설정에만, 모델·용도는 방 공통 설정에만, 앱 밖 등록은 도구 → 연결에만 둔다. 방 설정의 "모든 방 공통 설정은 …" 줄(COMMON_LINK_TEXT)에 "도우미 모델"을 한 단어 더하고, 도구 → 연결에는 "모델·용도는 설정 → 일반 → 방 공통 설정에 있어요" 한 줄만 둔다.

## 5. 1280×672 에서
지금 Codex 방 AI 협업은 선택 칸 + 긴 안내 3문장 + 검토 칸이다. 바뀐 뒤에는 칩 줄 + 두 단추 줄 + 안내 1줄 + 검토 칸이라 더 짧다(Claude 방의 잔여량 칸과 그 긴 안내 QUOTA_ROOM_HELP 가 빠짐). 칩 두 개는 1280 폭에서 한 줄. 창이 좁으면 칩 옆 "(읽기만)" 글자를 칩 아래로 내린다. 방 공통 설정은 접힌 줄이라 평소 길이는 그대로.

## 6. 고칠 영역과 담당 (2명, 순서대로)
| 영역·파일 | 담당 | 겹칠 수 있나 |
|-----------|------|--------------|
| ① 저장: migrations/0024_cc_helpers.sql(새 칸 `helpers`, 추가만), rooms.ts, templatesCore.ts, src/shared/ipc/cc.ts(CcRoom.helpers, roomOptions.helpers) | run-dev | cc.ts 는 함께 쓰는 파일: 자기 줄만, 푸시 전 pull |
| ② 실행: Claude runner.ts 에 방별 MCP 넘기기 + 끈 방은 `mcp__aihub-agents__*` 를 disallowedTools 로 막기, codex/collabCore.ts·runner.ts 를 "방 도우미 목록" 기준으로 넓히기(ask_antigravity 도 미리 허락할 도구 목록에 추가), aihub-agents-mcp.cjs(협업 모드를 방 목록·맡기는 정도로 일반화), subagents.ts, quotaNoteCore.ts | run-dev | 실행 쪽이라 다른 방과 겹칠 위험 큼. WORKBOARD 에 이미 적어 둠 |
| ③ 화면: RoomOptions.tsx, RoomDialog.tsx, Templates.tsx, CommonSettings.tsx, Review.tsx(ReviewModels 모델 칸 빼기), Mcp.tsx(모델·용도 옮기고 접힌 줄로), 문구는 config/subagents.default.json 의 `text` 묶음 | chat-ui-dev | Mcp.tsx 는 원래 tools-dev 영역이지만 옮기는 작업이라 한 담당이 함께 하는 게 낫다(담당 수 줄임). claude-code.css 는 자기 줄만 |

이전 저장값 옮기기(①, 넓어지지 않게):
- Codex 방: collab 검토만 → helpers=claude·의견만, 개발 맡기기 → helpers=claude·수정 맡기기, 끔 → 없음.
- Claude 방: collab=on(잔여량 안내) → helpers=codex·의견만. 끔 → 없음. 단, 앱을 처음 켰을 때 한 번, Claude 사용자 설정에 aihub-agents 가 이 앱을 가리키며 등록돼 있으면(지금은 모든 Claude 방에서 ask_codex 가 됨) 팀 방이 아닌 Claude 방을 helpers=codex(+Antigravity 도우미가 켜져 있었으면 antigravity), 맡기는 정도 = allowEdits 이고 방이 수정 허용이면 수정 맡기기, 아니면 의견만으로 맞춘다. 지금 되던 것이 갑자기 안 되지 않게.
- 수정 맡기기는 방 권한이 수정 허용일 때만 저장된다(rooms.ts 139 규칙 유지). 승인 없이 실행하는 옵션은 쓰지 않는다. Claude 방은 도우미 호출마다 승인 카드가 그대로 뜬다. Codex 방은 지금처럼 그 도구들만 미리 허락하고, 다른 도구·서버는 허락하지 않는다. Antigravity 는 늘 읽기만 한다.
- 검토: 실행·보안이므로 Codex 높음.

## 7. "됐다"의 기준 (AIHUB_PROFILE=test, 모델은 haiku·짧은 요청)
1. 도구 → 연결에서 Claude·Codex 를 [해제]한 상태. Claude 방 설정 → AI 협업에서 [Codex] 칩을 켜고 저장한다. "Codex 에게 1+1 을 물어봐 줘"를 보내면 승인 카드가 뜨고, 허락하면 Codex 답이 온다.
2. Codex 방에서 [Claude] 칩을 켜고 같은 요청을 보내면 Claude 답이 온다. 칩을 끄고 다시 보내면 부르지 않는다(도구 → 연결이 [연결] 상태여도 같다).
3. 읽기만 하는 방에서는 [수정 맡기기]가 흐리고 이유 한 줄이 보인다. 설정에서 Antigravity 를 끄면 Antigravity 칩이 흐리고 "설정에서 Antigravity 를 켜면 고를 수 있어요"가 보인다.
4. 설정 → 일반 → 방 공통 설정을 펼치면 "도우미" 묶음에 AI 별 모델·용도가 있다. 도구 → 연결에는 모델·용도가 없고 "앱 밖(터미널)에서 쓸 때" 접힌 줄만 있다.
5. 0.9.4 시험 프로필 DB 를 복사해 켠다. Codex 방(검토만)은 Claude 칩 켬·의견만, 끔이던 방은 칩이 모두 꺼져 있다.
6. 1280×672 에서 방 설정 AI 협업 묶음에 가로 스크롤과 두 줄 넘침이 없다. 순수 시험(scripts/codex-collab.test.mjs 확장 + 옮기기 규칙·도구 목록·설정 검사 시험)을 통과한다.

## 8. 하지 않을 것
- **Antigravity 방에서 다른 AI 부르기: 다음으로 미룬다.** agy 는 `agy mcp add/remove` 가 있어 MCP 를 지원한다(src/main/claudeCode/mcp.ts 534-542). 하지만 앱은 agy 실행 인자를 `--settings` 읽기 전용 / `--mode accept-edits` 하나로 묶어 검사한다(antigravity/flagsCore.ts). 실행마다 MCP 를 넘기려면 이 묶음을 풀거나 agy 사용자 설정을 고쳐야 한다. 비대화 실행(-p)에서 MCP 도구 승인이 어떻게 되는지도 확인되지 않았다(추측: 막힘). 범위와 보안 검토가 함께 커진다.
- Codex 방에서 Antigravity 를 부를 때 쓰는 Codex 측 도구 허락은 이번에 넣지만, Antigravity 의 실제 응답은 로그인한 PC 에서만 확인한다(시험 PC 에서는 "화면 미확인"으로 남긴다).
- [연결](사용자 설정 등록) 자체를 없애기: 앱 밖 터미널에서 쓰는 사람을 위해 남긴다.
- 팀 방·비교 보내기·AI 회의·예약 실행에서 도우미 쓰기: 지금 Codex 규칙(collabModeFor: 사람이 보낸 메시지만)을 Claude 방에도 똑같이 적용한다. Claude 방의 예약 실행에서는 도우미가 빠져 좁아지는 쪽이라 허용한다.
- timeoutMin·collabMaxCalls·allowEdits 를 화면에 올리기(파일로만 둔다).

## 검토 반영 (Codex, 고치면 통과 — 2026-12-20-helper-settings.codex.txt) — 본문보다 우선
1. **잔여량 안내는 권한으로 바꾸지 않는다.** Claude 방 collab=on → helpers 없음 + 잔여량 안내 유지. 잔여량 안내는 Claude 방 AI 협업 묶음 안의 작은 체크 한 줄로 남긴다(긴 안내 QUOTA_ROOM_HELP 는 한 줄로 줄임). 도우미를 켠 방은 지금처럼 저절로 같이 켜짐.
2. **실행마다 넘기는 서버 이름은 `aihub-room`(새 이름)** 으로 하고, 앱 안 Claude 방에서는 사용자 등록 `aihub-agents` 의 도구(`mcp__aihub-agents__*`)를 늘 disallowedTools 로 막는다. 같은 이름 충돌 추측에 기대지 않는다. Codex 방도 같은 원칙(앱이 넘긴 서버 도구만 미리 허락, 사용자 등록 aihub-agents 는 허락 안 함).
3. **처음 켤 때 옮기기는 확실할 때만:** 사용자 등록 aihub-agents 가 이 앱의 실행 파일·스크립트·데이터 경로와 정확히 같을 때만 Claude 방에 helpers 를 채운다. 불확실하면 채우지 않는다. 기존 템플릿에도 같은 규칙.
4. **Claude 방 승인 카드 보장:** `mcp__aihub-room__*` 는 사용자 허용 규칙과 상관없이 매번 승인 카드가 뜨게 한다(SDK 권한 순서를 run-dev 가 확인, 막을 수 없으면 보고). 실제 시험 필수.
5. **서버에서도 다시 막기:** aihub-agents-mcp.cjs 는 방이 고른 AI 외의 도구를 목록에서 빼고, 불려도 거부. 수정 맡기기는 부를 때마다 방 권한·작업 폴더 범위·같은 폴더의 다른 방 동시 수정을 다시 검사(기존 Codex 동시 수정 방지 규칙을 Claude 방에도).
6. **화면:** 도우미가 하나도 없거나 Antigravity 만 켰으면 "맡기는 정도" 줄을 숨긴다. "자동 교차 검토는 도우미와 따로 동작해요" 를 검토 칸 설명에 넣는다.
7. timeoutMin 은 앱 안에서도 적용되므로 `_help` 설명을 앱 안 기준으로 쓴다(화면엔 안 올림).
8. 예약 실행 등에서 사용자 등록 도우미가 빠지는 변경은 업데이트 소식(기존 소식 자리)에 한 줄.
9. "됐다" 추가: 같은 이름 외부 서버가 등록된 상태, 잔여량 안내만 켠 기존 방, 권한 바꾼 뒤 이어서 대화, 두 방이 같은 폴더를 동시에 수정 맡기기.

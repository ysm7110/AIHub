# 2026-12-21 Claude 방 도우미도 승인 카드 없이 (Codex 방식으로 통일)

## 무엇을
- 사용자 결정: 방 설정 → AI 협업에서 칩을 켠 도우미는 Claude 방에서도 카드 없이 부른다(Codex 방과 같음).
- runner.ts canUseTool: 앱 서버(aihub-room·source dynamic)의 고른 도우미 호출은 거절 규칙·중지 확인 뒤 바로 허용. 사용자 등록 aihub-agents 차단, 고르지 않은 도우미·다른 출처 거절, 도우미 서버의 방 권한 재검사는 그대로.
- 방 설정 안내 한 줄(config/subagents.default.json sendNote): "고른 AI 는 묻지 않고 바로 불러요. …"
- Codex 검토(보통): 통과 (docs/plans/2026-12-21-helper-no-card.code.codex.txt).

## 확인한 것
- 빌드, scripts/*.test.mjs 전부.
- 시험용 앱(haiku 3회): 칩 켬 → 카드 없이 Codex 답(로그에 mcp__aihub-room__ask_codex), 칩 끔 → 부르지 않음, 일반 파일 쓰기는 여전히 승인 카드.

## 못 본 것
- 사용자 실제 프로필. 칩을 끈 뒤 Claude 가 앞 대화를 보고 "도구가 거부됐다"고 지어 말하는 경우가 있음(실제로는 부르지 않음) — 거슬리면 개선 후보.

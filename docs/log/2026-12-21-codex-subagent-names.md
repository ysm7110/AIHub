# Codex 보조 Agent 카드 이름 (2026-12-21)

## 무엇을
- 작업실의 Codex 보조 Agent 카드가 실제 앱(시험 프로필, Codex 0.179.0)에서 뜨는지 확인: 카드 2장, 시작 → 완료, 진행 기록 Agent 줄 모두 정상.
- 카드 이름이 "하위 작업 1·2"로만 나오는 원인: codex exec --json 의 collab_tool_call(spawn_agent) `prompt` 가 started·completed 모두 null(원본 확인). sub_agent_activity 에도 맡긴 일 없음.
- 사용자 결정: 기다리기(① 안). Codex 대화 기록 파일(~/.codex/sessions)을 읽는 방법(②)은 하지 않음. sdk-upgrade Skill 에 "Codex 올릴 때 prompt 가 채워지는지 확인" 한 줄 추가.

## 확인한 것
- 실제 앱 점검(qa) + codex exec --json 원본 한 번(읽기 전용, 임시 폴더).

## 못 본 것
- 보조 Agent 3개 이상일 때 접히는 모습.

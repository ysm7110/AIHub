# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-13 | Claude Code 총괄(Codex 에서 이어받음) | 도우미 기본 모델·추론 강도 설정 화면 점검 후 올리기 | src/main/claudeCode/(models, subagents, subagentsCore, toolUpdate).ts, src/renderer/ClaudeCode/(Mcp, ModelPicker, HelperModelField, Review, models, suggestModel), resources/aihub-agents-mcp.cjs, config/subagents.default.json |

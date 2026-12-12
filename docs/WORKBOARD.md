# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-12 | 총괄 방 (집 PC) | Duet 탭 추가, ChatGPT 로그인 안내, Codex 로그인 끊김 안내 | config/services.default.json, config/error-explain.default.json, src/renderer/Settings/SettingsPanel.tsx, src/renderer/ClaudeCode/ErrorRetry.tsx, src/main/claudeCode/reviewCore.ts, src/main/ipc/custom.ts, src/shared/ipc/custom.ts, src/main/services/index.ts |

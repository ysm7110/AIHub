# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-13 | / 목록 방(총괄) | 입력창 / 목록에 작업 폴더의 스킬·명령 보이기 | src/main/claudeCode/commands.ts·folderCommands*.ts(새 파일), src/main/claudeCode/index.ts(cc:commands 등록 줄), src/shared/ipc/cc.ts(자기 줄), src/renderer/ClaudeCode/Composer.tsx, claude-code.css(자기 줄), config/commands.default.json, scripts/folder-commands.test.mjs |

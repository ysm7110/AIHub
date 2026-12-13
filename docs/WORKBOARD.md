# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-13 | 이 방(총괄) | 작업실 카드에 맡긴 일·지금 하는 일 보이기(주 AI·보조 Agent·앱 밖 실행) | src/main/claudeCode/workroom*.ts·watch*.ts·runner.ts·runCore.ts(자기 줄), src/shared/ipc/cc.ts·workroom.ts(자기 줄), src/shared/workroomView.ts, src/renderer/ClaudeCode/Workroom.tsx, workroom.css, config/workroom.default.json, scripts/workroom-core.test.mjs |

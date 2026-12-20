# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-21 | 이 PC·설치 공통 | Claude Code·Codex 도 설정에서 설치·로그인 버튼 | src/main/antigravity/install*.ts, src/main/claudeCode(설치·실행 파일 찾기), SettingsPanel.tsx(서비스 부분), config/antigravity.default.json·새 설치 설정 JSON |
| 2026-12-21 | 이 PC·답변 차트 | 답변 안 ECharts 차트 그리기 | src/renderer/ClaudeCode/rich/*, Daily.tsx(세로축 제목), src/main/claudeCode/richHint.ts, config/rich.default.json(새)·quick-actions.default.json, package.json(echarts 추가) |

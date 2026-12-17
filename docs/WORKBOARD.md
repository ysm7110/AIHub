# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-17 | 총괄 방 · guest00 PC | 팀원용 새 버전 알림 1차 | src/main/update, src/shared/ipc/update.ts, src/renderer/Update, config/app-update.default.json, electron.vite.config.ts, electron-builder*.yml, package.json, scripts/(배포 검사), .gitignore |

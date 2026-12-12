# 작업 표

여러 방·여러 PC 가 같은 파일을 동시에 고치지 않게 하는 표예요.
일을 시작할 때 한 줄을 적어 커밋·푸시하고, 끝나면 그 줄을 지워요. 남이 적어 둔 영역은 피해요.

| 시작한 날 | 어느 방·PC | 하는 일 | 고치는 영역(폴더·파일) |
|-----------|------------|---------|------------------------|
| 2026-12-12 | 총괄 방 (집 PC) | Claude·Gemini 탭 noInject, 사용량 패널에서 안 세는 탭 빼기 | config/services.default.json, src/main/usage/index.ts, src/shared/ipc/usage.ts, src/renderer/UsagePanel/index.tsx, src/renderer/Broadcast/index.tsx |

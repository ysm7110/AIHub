---
name: usage-tracking
description: |
  서비스별 사용량 수집(공식 페이지 읽기, 메시지 집계, 토큰 추정)과 상태바 데이터 모델.
  사용 시점: 상태바·사용량 패널·한도 알림 구현이나 사용량 표시 오류 수리 시.
---

## 수집 방식
| mode | 서비스 | 방법 | 정확도 |
|------|--------|------|--------|
| plan-limits | Claude (유료 플랜) | Claude Code 로그인(Agent SDK 사용량 호출 + rate-limit 힌트, limits.ts)으로만 읽음. claude.ai 페이지는 자동으로 열지 않음(약관) | 공식 수치 |
| count | ChatGPT, Gemini | 'message-sent' 이벤트 집계, 'limit-hit' 감지 | 앱 자체 집계 |
| api | API 탭 | 응답 usage 필드 | 정확 |

- Claude Code CLI가 없거나 읽기 실패 시: "Claude Code 로그인 필요" 힌트, 이전 값은 ⟳(오래됨)으로 표시
- 사이트 페이지를 자동 로드하는 숨은 창/타이머/새로고침은 금지. 구 값 "official-page"는 plan-limits 로 취급

## 데이터 모델 (상태바로 보내는 값)
{ serviceId, mode, sessionPct?, weeklyPct?, resetAt?, todayMessages?, approxTokensToday?, exactTokensToday?, costTodayKrw?, status: 'ok'|'unknown'|'limit' , updatedAt }

## DB (0003_usage.sql)
usage_events(id, service_id, type, tokens_in_approx, tokens_out_approx, created_at)
usage_snapshots(id, service_id, session_pct, weekly_pct, reset_at, created_at)

## 상태바 표시 예
Claude 세션 42% · 주간 18% · 2시간 뒤 초기화 | ChatGPT 오늘 37회 · ≈52k | Gemini 오늘 12회 · ≈9k

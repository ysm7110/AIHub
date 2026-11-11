---
name: usage-tracking
description: |
  서비스별 사용량 수집(공식 페이지 읽기, 메시지 집계, 토큰 추정)과 상태바 데이터 모델.
  사용 시점: 상태바·사용량 패널·한도 알림 구현이나 사용량 표시 오류 수리 시.
---

## 수집 방식
| mode | 서비스 | 방법 | 정확도 |
|------|--------|------|--------|
| official-page | Claude (유료 플랜) | 숨은 뷰(같은 partition)로 usage.url 로드 → 텍스트에서 "NN%" 와 초기화 문구 파싱 | 공식 수치 |
| count | ChatGPT, Gemini | 'message-sent' 이벤트 집계, 'limit-hit' 감지 | 앱 자체 집계 |
| api | API 탭 | 응답 usage 필드 | 정확 |

- official-page 파싱 실패(페이지가 비어 있거나 구조 변경) 시: claude.ai 로드 후 앱 내 이동으로 재시도 1회 → 그래도 실패면 "확인 불가"
- 조회 간격 기본 5분, 최소 2분. 앱이 최소화돼 있으면 15분

## 데이터 모델 (상태바로 보내는 값)
{ serviceId, mode, sessionPct?, weeklyPct?, resetAt?, todayMessages?, approxTokensToday?, exactTokensToday?, costTodayKrw?, status: 'ok'|'unknown'|'limit' , updatedAt }

## DB (0003_usage.sql)
usage_events(id, service_id, type, tokens_in_approx, tokens_out_approx, created_at)
usage_snapshots(id, service_id, session_pct, weekly_pct, reset_at, created_at)

## 상태바 표시 예
Claude 세션 42% · 주간 18% · 2시간 뒤 초기화 | ChatGPT 오늘 37회 · ≈52k | Gemini 오늘 12회 · ≈9k

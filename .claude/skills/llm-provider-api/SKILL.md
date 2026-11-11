---
name: llm-provider-api
description: |
  Anthropic·OpenAI·Gemini API를 하나의 인터페이스로 스트리밍 호출하고 토큰·요금을 기록하는 규칙.
  사용 시점: API 채팅 탭 구현, 모델 추가, 요금 계산 수정 시. API 탭이 켜진 경우에만.
---

## 공통 인터페이스
interface ChatProvider {
  id: 'anthropic' | 'openai' | 'google';
  listModels(): Promise<string[]>;
  stream(req: { model, messages, system? }, onDelta: (text) => void): Promise<{ tokensIn, tokensOut }>;
}

## SDK와 토큰 필드
- Anthropic (@anthropic-ai/sdk): usage.input_tokens / output_tokens
- OpenAI (openai): 응답 usage 의 입력/출력 토큰 필드
- Google (@google/genai): usageMetadata.promptTokenCount / candidatesTokenCount
※ 구현 시 각 SDK 최신 문서로 필드명을 다시 확인한다.

## 요금
cost_usd = tokensIn/1e6 * price.input + tokensOut/1e6 * price.output (config/pricing.json, 사용자가 공식 가격표로 입력)

## 예제
입력: "Gemini 무료 등급으로 시험해볼래"
출력: 설정 > API 에서 Gemini 키만 입력하도록 안내, pricing 은 0으로 두고 상태바에 "Gemini API 오늘 3회 · 1,240 토큰" 표시

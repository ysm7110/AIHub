# 답변 안 차트(ECharts)·마인드맵(Markmap) 기획서

- 날짜: 2026-12-21 / 쓴 이: planner / 상태: 초안

## 1. 누가 언제 쓰나
"월별 비용 비교해 줘", "이 구조를 한눈에 정리해 줘"처럼 숫자 비교나 가지치기 정리를 물었을 때, 답변 안에서 바로 막대·선·원 차트나 마인드맵을 본다. 지금은 mermaid 차트(xychart·pie)뿐이라 축 글자가 깨지고 모양이 단순하다.

## 2. 화면 어디에
- 새 자리 없음. 답변 안 ```echarts / ```markmap 코드 블록 자리에 그대로 그린다(지금 mermaid 블록이 그려지는 자리).
- 겉모양은 mermaid 블록을 따른다: 테두리 칸 + 왼쪽 위 작은 이름("차트"/"마인드맵") + 오른쪽 위 버튼(PNG 로 저장 / 코드 복사 / 크게 보기). 버튼은 mermaid 확대 버튼처럼 마우스를 올릴 때만 보인다(rich.css 의 기존 규칙과 같은 방식).
- 연결 방법(타입으로 확인함): `node_modules/streamdown/dist/index.d.ts` 의 `PluginConfig.renderers?: CustomRenderer[]` (`{ language: string | string[], component }`, component 는 `{ code, isIncomplete, language, meta }` 를 받음). Streamdown 은 언어가 맞으면 블록 전체를 우리 component 로 바꾸고 `Suspense`(기본 뼈대 그림)로 감싼다. components 의 code 덮어쓰기는 필요 없다.
- 주의(코드 확인): renderers 로 바꾼 블록에는 Streamdown 의 머리 줄·버튼이 붙지 않는다. 그래서 머리 줄은 우리가 만든다. 복사는 export 된 `CodeBlockCopyButton` 을 쓰고, 크게 보기는 `rich/portal.ts` 의 `richPortal()` 에 띄운다(웹뷰 숨김이 저절로 됨, Esc 로 닫힘).

## 3. 대신 뺄 것 · 합칠 것
- 합침: 차트 색 목록(지금 RichMarkdown.tsx 안 `PALETTE`, 코드에 박혀 있음)을 `config/rich.default.json` 하나로 옮겨 mermaid·ECharts 가 같이 쓴다.
- 합침: AI 안내 문구(지금 `src/main/claudeCode/richHint.ts` 의 `RICH_HINT` 문자열, 코드 안)를 같은 JSON 의 `hint` 로 옮기고 echarts·markmap 한 줄을 더한다. 사용자 고침은 `%APPDATA%\ai-hub\rich.user.json` (tokenSaver.ts 와 같은 방식).
- 뺌: 오늘 요약(Daily.tsx `chartsMarkdown`)의 xychart 세로축 제목 `"실행"` 을 지운다. 차트 제목 "시간대별 실행 수"와 같은 말이 두 번 나오고, 이 세로 글자가 깨져 보이는 자리다.

## 4. 같은 정보가 두 곳에 나오지 않나
- 차트 칸 안에 원문 코드를 같이 펼쳐 두지 않는다(원문은 [코드 복사]로만). 원문을 보여 주는 것은 그리기 실패·스트리밍 중일 때뿐.
- ECharts 자체의 도구 상자(toolbox: 저장·데이터 보기)는 꺼서, 우리 머리 줄 버튼과 겹치지 않게 한다.

## 5. 1280×672 에서
- 너비는 채팅 칸 너비에 맞춤(ResizeObserver 로 `resize()`), 가로 스크롤 없음. 높이는 기본 280px, JSON 의 상한(480px) 안에서만. 채팅 칸이 좁아지면 범례(legend)를 아래로 내리고(너비 기준은 JSON), 더 좁으면 범례를 숨긴다.
- 마인드맵은 칸 높이 안에서 전체 맞춤(fit). 크면 "크게 보기"에서 끌기·확대.

## 6. 고칠 영역과 담당 (모두 chat-ui-dev, richHint.ts 만 실행 영역 파일)
| 영역·파일 | 할 일 | 다른 방과 겹칠 수 있나 |
|-----------|-------|------------------------|
| rich/chartsCore.ts (새) | 순수 함수: JSON 읽기·검사·정리, 마인드맵 크기 검사. 실행 import 없음(시험용) | 없음 |
| rich/Charts.tsx (새) | EChartsBlock·MarkmapBlock, 머리 줄, 오류 칸. `import('echarts/core')`+막대·선·원·산점도·히트맵·필요 부품만, `import('markmap-lib')`·`markmap-view` 도 블록이 나올 때만 | 없음 |
| rich/RichMarkdown.tsx | `plugins` 에 `renderers` 한 줄, PALETTE 를 JSON 에서 | 낮음 |
| rich/rich.css | 차트 칸·머리 줄·오류 칸, xychart 글꼴 지정 | 낮음 |
| config/rich.default.json (새) | 아래 항목 | 없음 |
| claudeCode/richHint.ts (run-dev 파일, 몇 줄) | 문구를 JSON 에서 읽기. runner.ts 는 안 건드림 | 낮음(WORKBOARD 확인) |
| Daily.tsx | 세로축 제목 지우기 | 낮음 |
| config/quick-actions.default.json | "그림으로" 문구에 "숫자 비교는 echarts" 덧붙임 | 낮음 |
| package.json | echarts, markmap-lib, markmap-view 추가 | 다른 방도 부품 추가 시 충돌(푸시 전 pull) |
- `src/shared/ipc/cc.ts` 는 건드리지 않는다(상한·색은 렌더러가 JSON 을 직접 import. 사용자 고침은 안내 문구만).

설정 JSON (`config/rich.default.json`): `hint`(안내 전문), `palette`(색 8개), `echarts`: `height` 280, `maxHeight` 480, `maxJsonChars` 20000, `maxSeries` 8, `maxPoints` 2000(모든 시리즈 합), `allowedTypes` ["bar","line","pie","scatter","heatmap"], `legendBottomBelowPx` 520, `legendHideBelowPx` 380; `markmap`: `maxChars` 8000, `maxNodes` 200, `height` 320; `text`: `badJson` "차트 내용을 읽지 못했어요. 아래는 AI 가 보낸 원본이에요.", `tooBig` "차트가 너무 커서 그리지 않았어요(점 N개, 최대 M개).", `badType` "이 앱이 그리지 않는 차트 종류예요.", `loadFail` "차트 부품을 불러오지 못했어요.", 이름표 "차트"/"마인드맵". 추가 hint 한 줄(안): "숫자 비교는 ```echarts 에 ECharts option 을 JSON 으로(함수·이미지·주소 없이, 막대·선·원·산점도·히트맵만), 가지치기 정리는 ```markmap 에 마크다운 제목·목록으로 쓴다. 세로축 제목은 쓰지 말고 단위는 차트 제목에 적는다."

보안
- ECharts: `JSON.parse` 만(함수·eval 없음, CSP `script-src 'self'` 그대로). formatter 는 문자열 템플릿만 남기고, 툴팁은 `renderMode: 'richText'` 로 고정(HTML 해석 금지). `toolbox`·`graphic` 제거, 어느 깊이든 `image://`·`http(s)://`·`url(`·`data:` 로 시작하는 문자열 값 제거, `allowedTypes` 밖 시리즈는 거부. 상한 넘으면 그리지 않고 안내.
- Markmap: 외부 자원(CDN 의 KaTeX·코드 색칠 등) 부르는 플러그인을 끄고, 마크다운 안 HTML 은 글자로(추측: markmap-lib 의 markdown-it 이 기본으로 HTML 을 허용할 수 있음 → 구현 때 확인 필수). 이미지·링크는 글자만.

## 7. "됐다"의 기준 (점검 담당이 그대로 따라 한다, AIHUB_PROFILE=test, haiku)
1. "월별 매출 4개월을 echarts 막대 차트로 보여줘" → 답변 안에 어두운 테마·한글 글꼴 막대 차트가 칸 너비에 맞게 나온다. 답이 오는 동안은 원본 코드, 끝나면 차트로 바뀐다.
2. 차트 위에 마우스를 올리면 [PNG 로 저장][코드 복사][크게 보기]가 보이고, 크게 보기는 Esc 로 닫힌다. 웹 탭이 열린 분할 화면에서도 크게 보기가 가려지지 않는다.
3. "이 앱 구조를 markmap 으로" → 마인드맵이 칸 안에 맞춰 나온다.
4. 일부러 틀린 JSON(예: 쉼표 빠짐)을 보내게 하면 원본 코드 + "차트 내용을 읽지 못했어요" 가 나오고 나머지 답변은 멀쩡하다.
5. 설정에서 밝은 테마로 바꾸면 차트가 밝은 색으로 다시 그려진다. 창을 1280×672 로 줄여도 가로 스크롤이 없다.
6. 오늘 요약 화면의 시간대별 차트에 세로 글자가 없다.

## 8. 하지 않을 것
- HTML 미리보기 칸, 바깥 MCP(AntV 등), CDN, 3D·지도·관계도 등 다른 ECharts 차트.
- Codex·Antigravity 방에 안내 문구 넣기(지금도 Claude 실행에만 붙음). 그려 주는 것은 모든 방 답변에서 된다.
- 오늘 요약의 mermaid 차트를 ECharts 로 바꾸기(동작하므로 이번엔 세로축 제목만 정리).
- 안내 끄고 켜기 화면 버튼(이미 settings.json `chat.richHint` 가 있음).
- 상한·색의 사용자 고침 파일(rich.user.json 은 hint 만 읽음. 상한은 안전 장치라 기본 JSON 으로만).

## 위험·미확인
- mermaid 세로축 글자 깨짐의 원인은 추측(회전한 SVG 글자의 글꼴 대체). CSS 로 xychart 글꼴을 'Malgun Gothic' 으로 지정해 보고, 안 되면 회전 자체를 CSS 로 바꾸는 것은 위치가 틀어져 하지 않는다 → 세로축 제목을 안 쓰게(Daily 삭제 + 안내 문구) 하는 것이 주된 해결.
- markmap-lib·markmap-view 의 정확한 옵션 이름(HTML 끄기, 플러그인 끄기)은 이 기획에서 확인하지 못함. 구현 담당이 문서로 확인.
- 설치 크기 증가(echarts 부분 import 수백 KB, markmap+d3 추측 수백 KB). 동적 import 라 첫 화면 속도엔 영향 없음.
- 시험: `scripts/rich-charts.test.mjs`(chartsCore.ts: 틀린 JSON, 상한 초과, 허용 안 된 종류, image://·http 제거, toolbox·graphic 제거, 툴팁 richText 강제, 마인드맵 노드 수) + `npm run typecheck`.

## 검토 반영 (Codex + Antigravity, 둘 다 "고치면 통과") — 위 내용보다 이 절이 우선
원문: 2026-12-21-answer-charts.codex.txt (Antigravity 답은 대화 기록). 총괄이 코드로 확인한 뒤 정한 것:
1. **ECharts 옵션 전체를 AI 에게 받지 않는다.** 코드 블록 이름 ```aihub-chart, 앱 전용 작은 JSON 만 받는다:
   `{"type":"bar|line|pie","title":"…","unit":"…","labels":["…"],"series":[{"name":"…","data":[숫자…]}]}`.
   앱이 이 데이터만 읽어 ECharts 옵션을 새로 만든다(축·색·범례·툴팁·글꼴·테마 모두 앱이 정함). 모르는 키는 버림.
   문자열은 일반 글자·길이 상한, 숫자는 유한한 수만, `__proto__`/`constructor`/`prototype` 거부. formatter·HTML·URL·이미지 입력 없음.
   툴팁은 `renderMode:'richText'`(앱이 만든 옵션 어디에도 HTML 없음). 산점도·히트맵은 보류.
2. **Markmap 은 이번에 넣지 않는다.** 마인드맵은 이미 있는 mermaid `mindmap` 으로 먼저 쓴다(안내 문구에 한 줄). 새 부품은 echarts 하나.
3. 스트리밍 중(블록 미완성 또는 답변 진행 중이라 아직 안 닫힘)은 원문을 펼치지 않고 한 줄 "차트 준비 중…". 완성 후 한 번만 그리고, 이후 글자가 더 와도 다시 만들지 않는다.
   JSON 오류·상한 초과는 짧은 안내 + 접힌 [원본 보기](details). 중단된 미완성 블록도 같은 처리.
4. 한 답변에 자동으로 그리는 차트는 3개까지(JSON `maxAutoPerAnswer`), 나머지는 [차트 펼치기] 한 번 눌러 그림. 화면 근처에 올 때만 생성(IntersectionObserver), 너비 0(숨은 방)일 때는 만들지 않음.
5. 해제: 언마운트·테마 변경(Streamdown key 재생성)·크게 보기 닫기 때 `chart.dispose()`, ResizeObserver/IntersectionObserver `disconnect()`. 늦게 끝난 동적 import 가 이미 사라진 칸에 그리지 않게 막는다.
6. 크게 보기: `richPortal()` 은 Esc 를 처리하지 않으므로 직접 keydown Escape 로 닫고, 닫은 뒤 포커스를 버튼으로 돌린다. 복사는 `CodeBlockCopyButton` 에 `code={code}` 를 명시.
7. 높이: 기본 280px, 상한 `min(480px, 60vh)`. 범례는 숨기지 않고 좁으면 아래로·스크롤형(`type:'scroll'`).
8. 버튼은 마우스를 올리거나 키보드 포커스(:focus-within) 때 보인다. [PNG 로 저장]은 현재 테마 배경색으로.
9. 안내 문구: "숫자 2~3개 비교는 문장이나 표로, 여러 항목·기간 비교만 차트로" 기준을 넣는다.
10. 시험 추가: 위 1번 정리 함수(위험 키·이상한 값·상한·모르는 키), 오프라인(외부 요청 0건), 차트 10개 답변 스크롤, 테마 전환·크게 보기 20회 뒤 인스턴스 누수 없음, "최근 6개월 비용을 그래프로" 같은 평범한 요청으로 차트가 나오는지.

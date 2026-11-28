-- [custom] Sample prompts for the prompt library. Added once; the user can edit or delete them in the app
-- (a deleted sample does not come back). Skipped when a prompt with the same title already exists.
-- All carry the tag '샘플'. updated_at is spread by a few ms so the list keeps this order (newest first).
INSERT INTO prompts (title, body, tags, created_at, updated_at)
SELECT s.title, s.body, s.tags, t.now, t.now + s.ord
FROM (
  SELECT 8 AS ord, '쉬운 말로 설명' AS title, '샘플,설명,공부' AS tags,
'{{주제}}에 대해 처음 듣는 사람도 이해할 수 있게 쉬운 말로 설명해줘.
- 전문 용어는 한 번 풀어서 설명
- 일상에서 볼 수 있는 예시 1개
- 마지막에 핵심 3줄 요약' AS body
  UNION ALL SELECT 7, '긴 글 요약', '샘플,요약',
'아래 글을 요약해줘.
- 핵심 3~5줄
- 내가 해야 할 일이나 결정할 것이 있으면 따로 정리
- 글에 없는 내용은 덧붙이지 말 것

{{내용}}'
  UNION ALL SELECT 6, '번역', '샘플,번역',
'아래 글을 {{언어}}로 자연스럽게 번역해줘.
직역보다 뜻이 잘 통하게 하고, 이름·숫자·코드는 그대로 둬.

{{내용}}'
  UNION ALL SELECT 5, '글 다듬기', '샘플,글쓰기',
'아래 글을 {{말투}} 말투로 다듬어줘.
내용은 바꾸지 말고 어색한 문장과 맞춤법만 고쳐. 고친 곳은 끝에 짧게 알려줘.

{{내용}}'
  UNION ALL SELECT 4, '이메일·메시지 쓰기', '샘플,글쓰기,업무',
'{{받는 사람}}에게 보낼 {{글 종류}}를 써줘.
- 전할 내용: {{전할 내용}}
- 정중하지만 짧게
- 제목이 필요한 글이면 제목도 함께'
  UNION ALL SELECT 3, '비교해서 골라주기', '샘플,비교,결정',
'{{선택지}} 중에서 고민하고 있어.
내 상황: {{내 상황}}

- 장단점을 표로 비교
- 내 상황에 맞는 것 하나를 추천하고 이유를 설명
- 확실하지 않은 내용은 확실하지 않다고 표시'
  UNION ALL SELECT 2, '오류 원인 찾기', '샘플,코딩,오류',
'아래 오류가 났어. 바로 고치지 말고 먼저 원인부터 찾아줘.
1. 오류가 무슨 뜻인지 쉬운 말로
2. 가장 가능성 높은 원인과 근거
3. 고치는 방법과 바뀌는 파일 목록

{{오류 내용}}'
  UNION ALL SELECT 1, '고치기 전에 계획부터', '샘플,코딩,계획',
'{{하고 싶은 일}}

코드를 고치기 전에 계획부터 보여줘.
- 바꿀 파일과 이유
- 영향받을 수 있는 다른 기능
- 확인하는 방법
내가 좋다고 하면 그때 시작해.'
) AS s
CROSS JOIN (SELECT CAST(strftime('%s', 'now') AS INTEGER) * 1000 AS now) AS t
WHERE NOT EXISTS (SELECT 1 FROM prompts p WHERE p.title = s.title);

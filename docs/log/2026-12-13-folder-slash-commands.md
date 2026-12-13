# `/` 목록에 폴더 명령 보이기 (2026-12-13)

## 무엇을
- 신고: Claude Code 에 등록된 `/work-open` 스킬이 앱 입력창의 `/` 목록에 안 보임.
- 원인: `/` 목록이 앱 자체 명령(config/commands.default.json + commands.user.json)과 내 프롬프트만 읽고, 방 폴더의 `.claude` 스킬·명령 파일은 읽지 않았음.
- 고친 것: Claude 방에서 `/` 를 치면 방 작업 폴더(위쪽은 `.git` 이 있는 폴더까지)와 `~/.claude` 의 `skills/*/SKILL.md`, `commands/*.md` 를 읽어 "폴더 명령" 묶음으로 보여 줌. 고르면 `/이름 ` 이 입력창에 들어가고 보내지는 않음.
- 겹침: 스킬 > 명령 파일, 사용자 폴더 > 프로젝트, 가까운 폴더 > 먼 폴더. 앱 기본 명령(예: review)은 같은 이름의 폴더 명령이 있으면 그 방에서 숨음. commands.user.json 에 직접 만든 명령은 남고 폴더 것이 숨음. compare 는 앱 것.
- 파일: src/main/claudeCode/folderCommands.ts·folderCommandsCore.ts(새), commands.ts(listRoomCommands), index.ts(cc:commands), src/shared/ipc/cc.ts(CcCommand.source, roomId), src/renderer/ClaudeCode/Composer.tsx, claude-code.css, config/commands.default.json(text, limits), scripts/folder-commands.test.mjs.
- 기획서·검토: docs/plans/2026-12-13-folder-slash-commands.md (+ .codex.txt 기획 검토, .review.txt 코드 검토).

## 확인한 것
- 타입 검사, 순수 시험 21개(node scripts/folder-commands.test.mjs), 빌드 통과.
- 실제 앱 창(시험용 프로필, 1280×672, qa-checker): 폴더 명령 묶음·설명 표시, `/review` 한 줄, `<b>` 글자 그대로, Enter/Tab/↑↓/마우스 고르기, 위쪽 폴더(.git 까지) 스킬, Codex 방에는 없음, 13개 스킬 폴더에서 스크롤·가로 넘침 없음, 방 전환 뒤 이전 방 것 안 남음, `/work-open` 실제 실행(haiku 1회), 밝은 테마. 캡처: scripts/live/out/fc-*.png.

## 코드 검토에서 받아들이지 않은 것
- 검사와 읽기 사이의 링크 바꿔치기 경쟁, 대소문자 구별 폴더, 긴 UNC 경로의 공유 뿌리, .git 접근 오류: 한 사람이 자기 폴더를 읽기만 하는 기능이라 범위 밖.
- 기획 검토의 "폴더 명령을 내 프롬프트 뒤에": 프롬프트 30개에 묻혀 신고된 문제가 남으므로 앱 명령 → 폴더 명령 → 내 프롬프트.

## 못 본 것 / 남은 일
- `~/.claude` 에 바로 놓인 사용자 공통 스킬이 "폴더 명령"에 뜨는지(이 PC 의 사용자 폴더에는 그런 스킬이 없어 화면에서 못 봄. 순수 시험으로만 확인).
- 방 전환 순간 이전 방 목록이 잠깐 비치는지, 이름이 24자보다 긴 명령의 말줄임.
- 하위 폴더 명령(`.claude/commands/하위/파일.md`)과 플러그인 스킬은 목록에 넣지 않음(손으로 치면 동작).
- 목록은 "파일에서 찾은 것"이라 꺼 둔 스킬·정책은 반영 안 됨. 나중에 SDK 가 알려 주는 목록으로 보정할 것(runner.ts 작업이 끝난 뒤).

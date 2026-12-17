# 2026-12-17 팀원용 릴리스 자동 올리기

## 무엇을
- `npm.cmd run release:publish`: 미리보기만 한다(로그인 확인 → 올릴 복사본으로 release:check → 바뀐 점 검사 → 같은 태그 없음·버전 더 높음 → 릴리스 설명과 확인값 출력).
- `npm.cmd run release:publish -- --confirm=<확인값>`: 실제로 올린다. 사용자가 미리보기를 보고 "올려"라고 한 뒤에만 쓴다.
  - 순서: 초안(draft)으로 올림 → 번호로 다시 읽어 태그·설명·파일 1개·크기·지문 대조(늦게 반영될 수 있어 되풀이) → 공개 직전 다시 대조 → 공개 + 최신 지정 → 팀원 앱처럼 로그인 없이 확인.
  - 초안은 자동으로 지우지 않는다. 맞지 않으면 공개하지 않고 멈춘다(초안은 팀원 앱에 보이지 않음).
- 바뀐 점: `release\team\changes-<버전>.txt` 에 "- " 줄 1~5개. 설명의 나머지(설치 순서·SHA256·직전 버전)는 docs/release-notes-template.md 에서 채운다.
- release-check.mjs 에 `--exe=<경로>` 를 더했다(올릴 복사본을 직접 검사).
- 이 PC 에 GitHub CLI(gh 2.108.0)를 winget 으로 설치했다. 로그인(`gh auth login`)은 사용자가 한다.
- 새 파일: scripts/release-publish.mjs, scripts/releasePublishCore.mjs, scripts/release-publish.test.mjs (test:update 에 포함).

## Codex 검토
- 1차(높음): 고치면 통과, 13개 + 낮음 3개 → 모두 반영. 다만 "지난 초안에서 이어서 하기"는 만들지 않고 "초안 지우고 다시"로 안내.
- 2차(보통): 고치면 통과. 새로 생긴 "정상 초안 자동 삭제" 위험 → 자동 삭제를 없앰. 검사기에 복사본 직접 넘김, 공개 직전 재대조, 응답 200,000바이트 제한을 앱과 같게, gh 는 설치 경로만·api 는 github.com 고정·배포 저장소 이름 고정, 제어 글자 검사 강화.
- 여러 PC 에서 동시에 올리는 경우의 잠금은 만들지 않았다(올리는 사람이 한 명). 같은 PC 에서는 release\team\.publish.lock 으로 막는다.
- 질문·답: 2026-12-17-release-publish.codex-q.txt / .codex.txt / .codex-q2.txt / .codex2.txt

## 확인한 것
- 순수 시험 11개(release-publish), release-check 11개, team-update 33개 통과. tsc(node) 통과.
- 로그인 전 실행: "GitHub 에 로그인되어 있지 않아요"로 멈추고 잠금 파일이 남지 않음.

## 못 본 것
- 실제로 올리기(초안 → 대조 → 공개 → 로그인 없이 확인)는 아직 한 번도 안 돌렸다. 다음 버전을 낼 때 처음 쓴다. → docs/UNVERIFIED.md

## v0.9.8 첫 실제 사용 (같은 날)
- 커밋 1c7185a 로 dist:team → 미리보기(확인값 747062838757) → 사용자 "올려" → --confirm 실행. 1~9단계 모두 통과.
- 공개: https://github.com/ysm7110/AIHub-releases/releases/tag/v0.9.8 · AI-Hub-Setup-0.9.8.exe 134,033,161 바이트 · SHA256 876af25d26f2d400c590c8b0ff56f0b905d47a84f66e147fc2ae310113673ff3
- 로그인 없이 받은 releases/latest = v0.9.8, 설명·파일 지문 같음, 태그 있음. GitHub check 워크플로 통과(run 50002078168).
- 앱 코드는 0.9.7 과 같다(이번 버전은 올리기 시험용). 다른 PC 의 0.9.7 에서 "새 버전" 알림은 사용자 확인 대기.

# Claude Code·Codex·Antigravity 설치·로그인 공통화 (2026-12-21)

## 무엇을
- 설정 > 서비스의 세 CLI 줄에 상태 한 낱말 + 버튼 하나(설치하기 / 로그인 창 열기 / 설치하고 켜기 / 창 다시 열기 / 다시 찾기 / 경로 고치기). 따로 있던 "Antigravity" 칸은 Antigravity 줄로 합침(꺼진 줄도 흐리게 보임, 탭 줄에서는 숨김).
- 탭의 "찾지 못했어요" 화면도 세 프로그램 같은 모양(명령어 3단계 글 뺌). 점검 화면 설치 안내 문구를 설정 화면 버튼으로 안내.
- main: src/main/cliSetup/(setup.ts, setupCore.ts; antigravity/install*.ts 를 옮겨 넓힘). 공식 주소 고정(Claude·Codex 는 정해진 302 한 번 + 200 만, Antigravity 200 만), 보이는 PowerShell 창에서 설치 → --version → 로그인, 창은 하나만, 이미 설치·다른 방식 설치·경로 문제·찾기 실패면 창 안 엶, 로그인 상태는 claude auth status / codex login status 로만(5초), 설치 IPC 는 앱 본창 최상위 프레임만, TLS 1.2·1.3 만, 실행 정책 우회 없음. Codex 단독 설치 위치(%LOCALAPPDATA%\Programs\OpenAI\Codex\bin) 찾기 추가, where.exe 전체 경로·현재 폴더 결과 버림.
- 문구: config/cli-setup.default.json(새), antigravity.default.json 은 약관·확인 창만.
- Codex 기획 검토(보통)·코드 검토(높음) 반영, 안 받은 것과 이유는 기획서 끝.

## 확인한 것
- 빌드, scripts/*.test.mjs 전부(cli-setup 25개).
- 실제 앱(시험 프로필): 세 줄 상태·1280×672, 따로 있던 칸 없음, Antigravity 끄기 → 흐린 줄+[설치하고 켜기]+탭 사라짐 → 약관 창 → 동의 → 설치 창 없이 준비됨. CODEX_HOME·CLAUDE_CONFIG_DIR 를 빈 폴더로 띄우면 두 줄 "로그인 필요", Codex [로그인 창 열기] → 창 열림·다른 줄 흐림, 창 종료 → 2초 안에 다시 "로그인 필요".

## 못 본 것 / 다음
- docs/UNVERIFIED.md 의 2026-12-21 설치·로그인 공통화 줄.
- 약관 확인 창 모양이 어색함(본문 좁고 버튼이 오른쪽 세로) — 어제부터 있던 AgyConfirm 모양, 고칠지 사용자에게 물을 것.

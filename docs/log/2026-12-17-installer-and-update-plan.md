# 0.9.5 설치 파일 + 팀원용 자동 업데이트 기획

## 무엇을
- 팀원에게 보낼 설치 파일 0.9.5 를 만듦(커밋 6d57e1b, SHA256 5620ee92e6211ff0fd7c1912f00c2e236e9a17ef1871b1e489a773cf3aa445b0).
- 기획서 docs/plans/2026-12-17-team-auto-update.md. Codex 검토 "고치면 통과"를 반영해 1차=알림+내려받기 페이지, 2차=앱 안 설치로 나눔. 구현은 시작하지 않음.
- 발견: electron-vite 가 빌드 중 만드는 `electron.vite.config.ts.*.mjs` 때문에 깨끗한 코드도 dirty:true 로 찍힘. 이 PC 만 `.git/info/exclude` 로 피해 둠. `.gitignore` 반영은 기획서에 넣음.

## 확인한 것 (점검 담당)
- 설치 파일의 sha512 가 latest.yml 과 일치, 빌드 정보 dirty:false.
- 배포 내용물(app.asar)을 시험용 프로필에서 띄워 창·탭·설정·터미널 입력·방 저장과 재시작 확인.

## 못 본 것
- 설치 파일의 설치·실행·제거, 패키지된 `AI Hub.exe` 단독 실행, 1280×672(docs/UNVERIFIED.md 의 설치 프로그램 줄 참고).
- 점검 중 작업 폴더의 package.json 에서 scripts·devDependencies 가 사라져 되돌림. 원인 모름.
- 기획서 수정본은 Codex 에 다시 보내지 않음.

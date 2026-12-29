# 옛 설치 파일 자동 정리

사용자가 "좋아넣어줘"로 정함. AIHub 폴더에서만, 화면에 새로 생기는 것은 없음.

## 무엇을
- 설치 파일 만들기(`dist`, `dist:team`, 앱 안 업데이트)가 성공하면 그 폴더의 옛 `AI-Hub-Setup-<버전>` 파일(.exe·.blockmap·.zip)을 지움.
- 남기는 것: 최신 3개 버전, 방금 만든 버전(package.json), 가장 최근에 만든 버전. 개수는 `scripts/clean-installers.json`.
- 빌드가 실패하면 정리는 안 돌고, 정리가 실패해도 빌드는 성공으로 끝남. 다른 이름·다른 폴더·링크 폴더는 안 건드림.
- 쌓여 있던 것 정리: release 45개(2,941MB), release/team 14개(1,024MB).
- 점검 캡처는 끝나면 만든 방이 지우도록 app-live-check Skill 에 적음. 이 방이 만든 캡처·임시 파일(look1, look2 포함)을 지움.

## 확인한 것
- 순수 시험(`scripts/clean-installers.test.mjs`), `--dry` 목록, 실제로 지운 뒤 남은 파일(0.9.13·0.9.21·0.9.22 / 팀 0.9.11~0.9.13).
- 실패 흡수: 없는 스크립트를 부르는 작은 npm 명령으로 종료 코드 확인.
- Codex 검토(보통) "고치면 통과" 3개 반영: 더 새 버전의 zip 보호, 방금 만든 버전 보호, 정리 실패 흡수.

## 못 본 것
- 실제 `npm run dist` 나 앱 업데이트 뒤에 저절로 도는 모습.
- 그대로 둔 것: 두 win-unpacked 폴더, 다른 방이 만든 캡처, Antigravity 에 보낸 캡처(agyview, agyreview).

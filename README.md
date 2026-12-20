# AI Hub

여러 AI를 한 창에서 쓰는 Windows 데스크톱 앱입니다. Claude 웹, Claude Code, Codex, Antigravity를 탭과 분할 화면으로 나란히 띄우고, 내 구독 계정 그대로 사용합니다. 방마다 다른 AI를 도우미로 불러 함께 일하게 할 수도 있습니다.

지금 버전: **0.9.9**

> 개인용으로 만든 앱입니다. 다른 사람에게 배포해서 구독 계정으로 쓰게 하는 용도가 아닙니다. 아래 [사용 시 주의](#사용-시-주의)를 꼭 읽어 주세요.

## 주요 기능

| 구분 | 기능 |
|---|---|
| **탭과 화면** | 탭 전환, 2~4분할 화면, 레이아웃 프리셋, 트레이로 숨기기 |
| **웹 탭** | claude.ai·Duet을 앱 안에 표시, 로그인 유지, 사이트 꾸미기(CSS/JS), 한 번에 보내기. ChatGPT·Gemini는 기본 브라우저로 열기 |
| **Claude Code·Codex·Antigravity 탭** | 설치된 CLI를 채팅 화면으로 사용. 방(작업 폴더·모델·권한), 실시간 답변, 진행 기록, 승인·질문 카드, 방 템플릿 |
| **방 도우미** | 방 설정의 칩으로 고른 다른 AI(Claude·Codex·Antigravity)를 승인 카드 없이 불러 의견을 듣거나 수정을 맡김. Antigravity 도우미는 늘 읽기만 |
| **작업실** | 방마다 지금 일하는 AI 카드(주 AI·도우미·보조 Agent·앱 밖 실행), 맡긴 일과 지금 하는 일 |
| **검토** | 자동 교차 검토(Claude ↔ Codex), 답변의 ⋯ → Claude 검토 |
| **설치·로그인** | 설정 > 서비스에서 Claude Code·Codex·Antigravity를 버튼 하나로 설치·로그인(공식 설치 스크립트, 로그인 상태 표시) |
| **도구 관리** | 도구 점검, AI 도구 자동 업데이트, MCP 연결 관리·양쪽 비교, Unity 연결 |
| **모델 선택** | 실시간 모델 목록, 버전 표시(예: Opus 5.5, Fable 5.2), 모델별 추론 강도 |
| **안전장치** | 승인 규칙(허용/묻기/거절), 바뀐 파일 추적과 되돌리기, Codex Windows 실행 제한 장치 |
| **편의 기능** | 빠른 질문 창, 화면 캡처 질문, 답변 빠른 버튼, `/` 명령(앱·폴더 스킬), 프롬프트 라이브러리, 대화 검색, 비교, 예약 실행, 새 방으로 이어가기 |
| **표시** | 다이어그램(Mermaid), 차트(답변 안 막대·선·원 차트), 수식, 코드 색칠, 표 |
| **사용량** | 5시간·주간 한도, 소진 예상, AI 잔여량 안내(AI에게 남은 양을 알려 일을 나누게 함), 대화 용량 표시와 정리, 토큰 가계부, 오늘 한 일 요약 |
| **알림** | 탭 상태 점, 미니 상태창, Windows 알림, 소리(변경 가능) |
| **업데이트** | 팀원용 설치본은 새 버전을 알려 주고 내려받기 페이지를 엶 |

## 필요한 것

- Windows 10/11 (64비트)
- 소스로 실행할 때만: [Node.js](https://nodejs.org) 20 이상, [Git](https://git-scm.com)
- 쓰려는 AI 도구. 앱을 켠 뒤 **설정 > 서비스**에서 [설치하기] / [로그인 창 열기]를 누르면 공식 설치 스크립트로 설치하고 로그인합니다. 없는 것은 해당 탭만 "찾지 못했어요"로 표시됩니다.
  - **Claude Code**: 공식 설치 `irm https://claude.ai/install.ps1 | iex`, 로그인 `claude auth login`
  - **Codex**: 공식 설치 `irm https://chatgpt.com/codex/install.ps1 | iex` (또는 `npm.cmd install -g @openai/codex`), 로그인 `codex login`
  - **Antigravity**(선택, 기본 꺼짐): 설정 > 서비스의 [설치하고 켜기]에서 약관을 확인한 뒤 설치·로그인

## 설치와 실행

```bash
git clone https://github.com/ysm7110/AIHub.git
cd AIHub
npm.cmd install
```

**개발 모드로 실행**: `dev.bat`을 더블클릭하거나 아래 명령을 씁니다.

```bash
npm.cmd run dev
```

**설치 파일 만들기**: `release` 폴더에 `AI-Hub-Setup-<버전>.exe`가 생깁니다(서명 없음). 팀원용(새 버전 알림 포함)은 `npm.cmd run dist:team`.

```bash
npm.cmd run dist
```

**시험**: `for f in scripts/*.test.mjs; do node --experimental-strip-types "$f"; done` (GitHub 의 check 작업도 같은 시험과 타입 검사를 돌립니다)

PowerShell에서 `npm`이 "스크립트를 실행할 수 없습니다" 오류를 내면 `npm.cmd`처럼 뒤에 `.cmd`를 붙이면 됩니다.

## 기본 단축키

| 단축키 | 동작 |
|---|---|
| `Ctrl+Shift+Space` | AI Hub 창 보이기/숨기기 |
| `Ctrl+Alt+Q` | 빠른 질문 창 |
| `Ctrl+Alt+S` | 화면 캡처해서 질문 |
| `Ctrl+Shift+J` | 승인 대기 중이거나 방금 끝난 방으로 이동 |
| `Ctrl+Shift+B` | 한 번에 보내기 |
| `Ctrl+1` ~ `Ctrl+9` | 탭 이동 |

설정 > 단축키에서 바꿀 수 있습니다.

## 폴더 구조

```
src/main/       앱 본체 (창, 저장, CLI 실행, 사용량, 알림)
src/renderer/   화면 (React)
src/preload/    화면과 본체를 잇는 안전한 다리
src/shared/     본체와 화면이 함께 쓰는 타입 (IPC 채널)
config/         사용자가 고칠 수 있는 기본 설정과 문구 (*.default.json — 서비스, 모델, 승인 규칙, 빠른 버튼, 도우미, 설치 안내 등)
resources/      아이콘, 방 도우미 연결 스크립트(aihub-agents-mcp.cjs)
scripts/        앱 없이 도는 순수 시험(*.test.mjs), 실제 창 점검 도구(scripts/live), 릴리스 도구
docs/           기획서(plans), 작업 기록(log), 점검표, 아직 화면에서 확인 못 한 것(UNVERIFIED.md)
.claude/        Claude Code용 작업 지시서 (Agent, Skill)
```

## 데이터 저장 위치

- 방, 대화, 설정, 로그인 정보는 `%APPDATA%\ai-hub`에 저장됩니다. 이 저장소에는 올라가지 않습니다.
- Claude Code·Codex·Antigravity의 로그인 정보는 각 프로그램이 따로 보관합니다. 앱은 그 파일을 읽지 않고, 로그인 여부는 각 프로그램의 공식 확인 명령으로만 묻습니다.
- 앱은 API 키를 받거나 저장하지 않습니다.

## 사용 시 주의

- **개인용**: 내 PC에서 내 계정으로 쓰는 용도입니다. 각 서비스의 이용약관은 구독 로그인을 다른 사람에게 제공하는 것을 금지합니다.
- **자동 실행은 적게**: 예약 실행과 AI 회의는 금지된 기능은 아니지만, 과하게 쓰면 "평범한 개인 사용" 범위를 벗어날 수 있습니다.
- **Antigravity**: 기본으로 꺼져 있고, 설정에서 안내를 확인한 뒤 켤 수 있습니다. Google 약관(2026-12 확인)은 고치지 않은 `agy` 를 화면 없이 실행하거나 다른 프로그램이 도구·도우미로 부르는 것을 허용합니다. 로그인 정보를 다른 도구에서 쓰기, 모델 중계기로 쓰기, 계정 공유는 금지이며, 어기면 Antigravity 사용만 정지됩니다. 앱은 Antigravity 로그인 정보를 읽지 않습니다. Antigravity 방에서 도우미를 처음 쓸 때 Antigravity 설정에 `aihub-room` 연결을 한 번 등록합니다(앱 밖에서는 도구가 보이지 않음, 도구 → 양쪽 비교에서 뺄 수 있음).
- **ChatGPT·Gemini**: Google 로그인이 앱 안 브라우저에서 막혀서 기본 브라우저로 엽니다.
- **사이트 자동 접속 없음**: 사용량은 Claude Code와 Codex가 직접 알려주는 값만 씁니다.
- **승인 규칙은 편의 기능**입니다. 완벽한 보안 장치로 믿으면 안 됩니다. 방 도우미는 방 설정에서 고른 AI만, 그 방 폴더 안에서만 승인 없이 부릅니다.
- **승인 없이 실행하는 옵션**(bypassPermissions, `--dangerously-skip-permissions` 등)은 어디에도 쓰지 않습니다.

## 기술

Electron 45 · electron-vite 6 · React 19 · TypeScript 6 · better-sqlite3 · Claude Agent SDK · Codex SDK · Streamdown · ECharts · xterm.js · smol-toml · electron-builder

## 만든 방법

[Claude Code](https://claude.com/claude-code)가 총괄을 맡고 담당 Agent(기획·채팅 화면·실행·도구·앱 바탕·점검)에게 나눠 맡겨 만들었습니다. 기획과 코드 검토는 Codex가, 일부 검토는 Antigravity가 함께했습니다. 작업 지시서는 `CLAUDE.md`, `docs/OPERATING.md`, `.claude/` 폴더에 있습니다.

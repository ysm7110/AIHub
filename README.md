# AI Hub

여러 AI를 한 창에서 쓰는 Windows 데스크톱 앱입니다. Claude 웹, Claude Code, Codex를 탭과 분할 화면으로 나란히 띄우고, 내 구독 계정 그대로 사용합니다.

> 개인용으로 만든 앱입니다. 다른 사람에게 배포해서 구독 계정으로 쓰게 하는 용도가 아닙니다. 아래 [사용 시 주의](#사용-시-주의)를 꼭 읽어 주세요.

## 주요 기능

| 구분 | 기능 |
|---|---|
| **탭과 화면** | 탭 전환, 2~4분할 화면, 레이아웃 프리셋, 트레이로 숨기기 |
| **Claude 웹 탭** | claude.ai를 앱 안에 표시, 로그인 유지, 사이트 꾸미기(CSS/JS), 한 번에 보내기 |
| **Claude Code 탭** | 설치된 Claude Code를 채팅 화면으로 사용. 방(작업 폴더·모델·권한), 실시간 답변, 진행 로그, 승인 카드 |
| **Codex 탭** | 설치된 Codex를 같은 화면으로 사용 |
| **그 밖의 탭** | AI 회의(여러 AI가 한 방에서 대화), 터미널, ChatGPT·Gemini(기본 브라우저로 열기) |
| **모델 선택** | 실시간 모델 목록, 버전 표시(예: Opus 5.5, Fable 5.2), 모델별 추론 강도 |
| **안전장치** | 승인 규칙(허용/묻기/거절), 바뀐 파일 추적과 되돌리기 |
| **편의 기능** | 빠른 질문 창, 화면 캡처 질문, 답변 빠른 버튼, 프롬프트 라이브러리, 대화 검색, 비교, 예약 실행 |
| **표시** | 다이어그램·그래프(Mermaid), 수식, 코드 색칠, 표 |
| **사용량** | 5시간·주간 한도, 소진 예상, 대화 용량 표시와 정리, 오늘 한 일 요약 |
| **알림** | 탭 상태 점, 미니 상태창, Windows 알림, 소리(변경 가능) |
| **연결** | MCP 연결 관리(추가·삭제·로그인) |

## 필요한 것

- Windows 10/11 (64비트)
- [Node.js](https://nodejs.org) 20 이상
- [Git](https://git-scm.com)
- 쓰려는 AI 도구 (없는 것은 해당 탭만 "찾지 못했어요"로 표시됩니다)
  - **Claude Code**: 설치 후 터미널에서 `claude`를 실행해 로그인
  - **Codex**: `npm.cmd install -g @openai/codex` 후 `codex.cmd login`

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

**설치 파일 만들기**: `release` 폴더에 `AI-Hub-Setup-<버전>.exe`가 생깁니다.

```bash
npm.cmd run dist
```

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
config/         사용자가 고칠 수 있는 기본 설정 (서비스, 모델, 승인 규칙, 빠른 버튼, MCP 추천)
resources/      아이콘
docs/           수동 점검표
.claude/        Claude Code용 작업 지시서 (Agent, Skill)
```

## 데이터 저장 위치

- 방, 대화, 설정, 로그인 정보는 `%APPDATA%\ai-hub`에 저장됩니다. 이 저장소에는 올라가지 않습니다.
- Claude Code와 Codex의 로그인 정보는 각 프로그램이 따로 보관합니다.
- 앱은 API 키를 받거나 저장하지 않습니다.

## 사용 시 주의

- **개인용**: 내 PC에서 내 계정으로 쓰는 용도입니다. 각 서비스의 이용약관은 구독 로그인을 다른 사람에게 제공하는 것을 금지합니다.
- **자동 실행은 적게**: 예약 실행과 AI 회의는 금지된 기능은 아니지만, 과하게 쓰면 "평범한 개인 사용" 범위를 벗어날 수 있습니다.
- **Antigravity**: 기본으로 꺼져 있고, 설정에서 안내를 확인한 뒤 켤 수 있습니다. Google 약관(2026-12 확인)은 고치지 않은 `agy` 를 화면 없이 실행하거나 다른 프로그램이 도구·도우미로 부르는 것을 허용합니다. 로그인 정보를 다른 도구에서 쓰기, 모델 중계기로 쓰기, 계정 공유는 금지이며, 어기면 Antigravity 사용만 정지됩니다. 앱은 Antigravity 로그인 정보를 읽지 않습니다.
- **ChatGPT·Gemini**: Google 로그인이 앱 안 브라우저에서 막혀서 기본 브라우저로 엽니다.
- **사이트 자동 접속 없음**: 사용량은 Claude Code와 Codex가 직접 알려주는 값만 씁니다.
- **승인 규칙은 편의 기능**입니다. 완벽한 보안 장치로 믿으면 안 됩니다.

## 기술

Electron 45 · electron-vite 6 · React 19 · TypeScript 6 · better-sqlite3 · Claude Agent SDK · Codex SDK · Streamdown · xterm.js · electron-builder

## 만든 방법

[Claude Code](https://claude.com/claude-code)와 함께 만들었습니다. 작업 지시서는 `CLAUDE.md`와 `.claude/` 폴더에 있습니다.

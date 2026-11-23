---
name: electron-secure-webview
description: |
  Electron에서 외부 웹사이트를 안전하게 띄우는 보안 기본값과 IPC 패턴.
  사용 시점: BrowserWindow/WebContentsView 생성, preload 작성, IPC 채널 추가, 외부 링크 처리 시.
---

## 필수 옵션
- 앱 UI 창: contextIsolation: true, nodeIntegration: false, sandbox: true, preload: app.ts
- 외부 사이트 뷰: 위와 동일 + preload: site.ts, partition: 'persist:<serviceId>'
- 권한 요청(setPermissionRequestHandler): 기본 거부, 서비스별 허용 목록(예: 클립보드, 알림, 마이크)만 허용

## site.ts 규칙 (외부 사이트에 노출)
contextBridge.exposeInMainWorld('hubSite', { report(type, payload) })
- type 은 'message-sent' | 'limit-hit' | 'inject-error' 만 허용
- 메인은 ipcMain.on('site:report') 에서 event.sender 가 등록된 서비스 뷰인지 확인 후 처리

## IPC 패턴
- 렌더러→메인 요청: ipcRenderer.invoke('<영역>:<동작>', payload) / ipcMain.handle
- 메인→렌더러 알림: webContents.send('<영역>:<이벤트>', payload)
- 채널 이름과 타입은 src/shared/ipc/<영역>.ts 에만 정의

## 예제
입력: "Gemini 탭에 마이크 권한 허용해줘"
출력: services 레지스트리의 gemini.permissions 에 'media' 추가, 핸들러는 레지스트리를 읽어 판단 (코드 하드코딩 금지)

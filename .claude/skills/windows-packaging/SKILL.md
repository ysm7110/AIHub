---
name: windows-packaging
description: |
  electron-builder로 Windows 설치 파일을 만들고 시작 시 실행, 아이콘을 설정하는 방법.
  사용 시점: 설치 파일 빌드, 아이콘·앱 이름 변경, 설치 오류 해결 시.
---

## electron-builder.yml 핵심
appId: com.personal.aihub
productName: AI Hub
win: { target: [{ target: nsis, arch: [x64] }], icon: build/icon.ico }
nsis: { oneClick: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true }

## 시작 시 실행
app.setLoginItemSettings({ openAtLogin: settings.startup })

## 안내 사항
- 코드 서명이 없으므로 처음 실행 시 SmartScreen "Windows의 PC 보호" 경고 → "추가 정보 > 실행"
- 빌드 결과: dist\AI Hub Setup <버전>.exe
- 사용자 데이터(%APPDATA%\ai-hub)는 제거해도 남음 (로그인·설정 보존)

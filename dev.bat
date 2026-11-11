@echo off
rem AI Hub 개발 모드 실행 (더블클릭). PowerShell 실행 정책과 상관없이 동작합니다.
chcp 65001 >nul
cd /d "%~dp0"
call npm.cmd run dev
pause

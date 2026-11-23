@echo off
chcp 65001 >nul
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" merge-rooms.mjs
echo.
pause

# 점검용: 클립보드의 종류만 말해요(내용은 출력하지 않아요). -Clear 면 비워요.
param([switch]$Clear)
Add-Type -AssemblyName System.Windows.Forms
$t = [string](Get-Clipboard -Raw)
if (-not $t) { 'empty' }
elseif (($t -replace '[\s-]', '') -match '^[0-9A-Za-z]{26}$') { 'looks like a connect code' }
else { 'other text' }
if ($Clear) { [System.Windows.Forms.Clipboard]::Clear(); 'cleared' }

# 점검용: 지정한 PID(내가 띄운 시험 프로그램만)의 창 안 x,y 를 진짜 마우스로 눌러요. 끝나면 마우스를 제자리로.
param([int]$ProcId, [int]$X, [int]$Y)
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref PT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
'@
[void][W]::SetProcessDPIAware()
$h = (Get-Process -Id $ProcId).MainWindowHandle
if ($h -eq 0) { 'no window'; exit 1 }
# Alt 한 번: 다른 창이 앞에 있어도 앞으로 가져올 수 있게
[W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][W]::ShowWindow($h, 5); [void][W]::SetForegroundWindow($h); Start-Sleep -Milliseconds 300
$p = New-Object W+PT; $p.X = $X; $p.Y = $Y; [void][W]::ClientToScreen($h, [ref]$p)
$owner = 0; [void][W]::GetWindowThreadProcessId([W]::WindowFromPoint($p), [ref]$owner)
if ($owner -ne $ProcId) { 'another window is on top: not clicked'; exit 1 }
$old = New-Object W+PT; [void][W]::GetCursorPos([ref]$old)
[void][W]::SetCursorPos($p.X, $p.Y); Start-Sleep -Milliseconds 250
[W]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [W]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 250
[void][W]::SetCursorPos($old.X, $old.Y)
'clicked'

param([string]$Exe,[string]$ConfigRoot,[string]$Output,[string]$ExpectedVersion='0.15.0')
$ErrorActionPreference='Stop'
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class NativeSmoke {
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb,IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int command);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 public static List<string> Find(uint pid) {var found=new List<string>();EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid){var b=new StringBuilder(1024);GetWindowText(h,b,1024);found.Add(h.ToInt64()+"|"+IsWindowVisible(h)+"|"+b);}return true;},IntPtr.Zero);return found;}
}
"@
$Exe=[IO.Path]::GetFullPath($Exe);$ConfigRoot=[IO.Path]::GetFullPath($ConfigRoot)
New-Item -ItemType Directory -Force -Path $ConfigRoot | Out-Null
$priorAppData=$env:LOCALAPPDATA
try {
 $env:LOCALAPPDATA=$ConfigRoot
 $app=Start-Process -FilePath $Exe -PassThru -WindowStyle Hidden
} finally {$env:LOCALAPPDATA=$priorAppData}
$timer=[Diagnostics.Stopwatch]::StartNew();$foundMain=$null
$titlePattern='\|(True|False)\|洗衣机管理器 v'+[regex]::Escape($ExpectedVersion)+'$'
while($timer.Elapsed.TotalSeconds -lt 45 -and !$app.HasExited) {
 $nativeWindows=@([NativeSmoke]::Find($app.Id))
 $foundMain=$nativeWindows | Where-Object {$_ -match $titlePattern} | Select-Object -First 1
 if($foundMain){break};Start-Sleep -Milliseconds 200
}
if(!$foundMain){throw ('No visible native window; PID='+$app.Id+'; windows='+($nativeWindows -join '; '))}
$visibleStartupSeconds=[Math]::Round($timer.Elapsed.TotalSeconds,3)
$hiddenLaunch=$foundMain.Contains('|False|')
$handle=[IntPtr]::new([long]($foundMain.Split('|')[0]))
if($hiddenLaunch){[void][NativeSmoke]::ShowWindowAsync($handle,5)}
Start-Sleep -Seconds 3
$visibleAfterRestore=[NativeSmoke]::IsWindowVisible($handle)
if(!$visibleAfterRestore){throw 'Test window could not be made visible'}
$processes=Get-CimInstance Win32_Process
$family=[Collections.Generic.HashSet[int]]::new();[void]$family.Add($app.Id)
do {$added=$false;foreach($p in $processes){if($family.Contains([int]$p.ParentProcessId)-and !$family.Contains([int]$p.ProcessId)){[void]$family.Add([int]$p.ProcessId);$added=$true}}}while($added)
$webviews=@($processes | Where-Object {$family.Contains([int]$_.ProcessId)-and $_.Name -eq 'msedgewebview2.exe'})
$webviewWorkingSet=0L;foreach($child in $webviews){$webviewWorkingSet += (Get-Process -Id $child.ProcessId).WorkingSet64}
$app.Refresh();$mainWorkingSet=$app.WorkingSet64
$version=[Diagnostics.FileVersionInfo]::GetVersionInfo($Exe)
$handle=[IntPtr]::new([long]($foundMain.Split('|')[0]))
[void][NativeSmoke]::PostMessage($handle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)
if(!$app.WaitForExit(30000)){throw 'WM_CLOSE did not exit within 30 seconds'}
$result=[ordered]@{exe=$Exe;pid=$app.Id;enumWindow=$foundMain;visibleStartupSeconds=$visibleStartupSeconds;fileVersion=$version.FileVersion;productVersion=$version.ProductVersion;hiddenLaunchRestored=$hiddenLaunch;visibleAfterRestore=$visibleAfterRestore;memorySnapshot='idle startup after 3 seconds; working set, not peak';mainWorkingSetBytes=$mainWorkingSet;webviewProcessCount=$webviews.Count;webviewWorkingSetBytes=$webviewWorkingSet;combinedWorkingSetBytes=$mainWorkingSet+$webviewWorkingSet;close='WM_CLOSE';exitCode=$app.ExitCode;isolatedLocalAppData=$ConfigRoot;startupErrorExists=(Test-Path -LiteralPath (Join-Path $ConfigRoot 'Pianji/startup-error.log'))}
$result | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 $Output
$result | ConvertTo-Json -Depth 4
if($app.ExitCode -ne 0 -or $version.ProductVersion -ne $ExpectedVersion -or $result.startupErrorExists){exit 1}

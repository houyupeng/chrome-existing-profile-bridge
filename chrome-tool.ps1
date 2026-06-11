Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Show-Usage {
  @'
Usage:
  pwsh -File .\chrome-tool.ps1 launch [--url https://example.com] [--chrome-path path] [--port 0] [--user-data-dir path | --use-default-profile] [--timeout-ms 15000]
  pwsh -File .\chrome-tool.ps1 list
  pwsh -File .\chrome-tool.ps1 activate (--hwnd 0x12345 | --pid 12345) [--timeout-ms 15000]
  pwsh -File .\chrome-tool.ps1 screenshot (--hwnd 0x12345 | --pid 12345) [--out path]
  pwsh -File .\chrome-tool.ps1 click (--hwnd 0x12345 | --pid 12345) --x 100 --y 200
  pwsh -File .\chrome-tool.ps1 type (--hwnd 0x12345 | --pid 12345) --text "hello"
  pwsh -File .\chrome-tool.ps1 key (--hwnd 0x12345 | --pid 12345) (--keys Ctrl+L | --key Enter)
  pwsh -File .\chrome-tool.ps1 scroll (--hwnd 0x12345 | --pid 12345) --delta -360 [--x 300 --y 500]
  pwsh -File .\chrome-tool.ps1 devtools-version --port 9222
  pwsh -File .\chrome-tool.ps1 eval --port 9222 --js "document.title"
  pwsh -File .\chrome-tool.ps1 wait-selector --port 9222 --selector "#ready"

Notes:
  - Use a dedicated --user-data-dir for automation so the returned PID/HWND belongs to your session.
  - Use list first when targeting an already-open daily Chrome window; prefer --hwnd when one PID owns multiple windows.
  - The activate command only foregrounds the window. It does not click, type, key, or scroll.
  - The screenshot command captures the target HWND directly through Windows.Graphics.Capture.
  - The click command uses the same window-rectangle coordinate space as screenshot output.
  - The type, key, and scroll commands refuse to act on a background window.
  - The eval and wait-selector commands connect to the first type=page DevTools target on the given port.
'@
}

function Parse-Options {
  param([string[]]$Tokens)

  $options = @{}
  $i = 0
  while ($i -lt $Tokens.Count) {
    $token = $Tokens[$i]
    if (-not $token.StartsWith('--')) {
      throw "Unexpected argument: $token"
    }

    $key = $token.Substring(2)
    $value = $true
    if (($i + 1) -lt $Tokens.Count -and -not $Tokens[$i + 1].StartsWith('--')) {
      $value = $Tokens[$i + 1]
      $i++
    }

    $options[$key] = $value
    $i++
  }

  return $options
}

function Get-Opt {
  param(
    [hashtable]$Options,
    [string]$Name,
    $Default = $null
  )

  if ($Options.ContainsKey($Name)) {
    return $Options[$Name]
  }

  return $Default
}

function Require-Opt {
  param(
    [hashtable]$Options,
    [string]$Name
  )

  if (-not $Options.ContainsKey($Name)) {
    throw "Pass --$Name."
  }

  return $Options[$Name]
}

function Find-ChromePath {
  param([string]$PreferredPath)

  $candidates = @()
  if ($PreferredPath) {
    $candidates += $PreferredPath
  }

  $candidates += @(
    'C:\Program Files\Google\Chrome\Application\chrome.exe',
    'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )

  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return $candidate
    }
  }

  throw 'chrome.exe not found. Pass --chrome-path explicitly.'
}

function Ensure-Win32Types {
  if ('ChromeTool.NativeMethods' -as [type]) {
    return
  }

  $code = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace ChromeTool {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)]
    public MOUSEINPUT mi;

    [FieldOffset(0)]
    public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION U;
  }

  public static class NativeMethods {
    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr SetActiveWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr SetFocus(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  }
}
'@

  Add-Type -TypeDefinition $code
}

function Get-WgcCaptureSourcePath {
  return (Join-Path $PSScriptRoot 'native\WgcWindowCapture.cs')
}

function Get-WgcCaptureExePath {
  $cacheDir = Join-Path ([System.IO.Path]::GetTempPath()) 'chrome-tool-prototype-wgc'
  if (-not (Test-Path -LiteralPath $cacheDir)) {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
  }

  return (Join-Path $cacheDir 'WgcWindowCapture.exe')
}

function Ensure-WgcCaptureExe {
  $sourcePath = Get-WgcCaptureSourcePath
  if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "WGC capture source not found: $sourcePath"
  }

  $exePath = Get-WgcCaptureExePath
  $needsBuild = $true
  if (Test-Path -LiteralPath $exePath) {
    $needsBuild = ((Get-Item -LiteralPath $sourcePath).LastWriteTimeUtc -gt (Get-Item -LiteralPath $exePath).LastWriteTimeUtc)
  }

  if (-not $needsBuild) {
    return $exePath
  }

  $cscPath = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  if (-not (Test-Path -LiteralPath $cscPath)) {
    throw "csc.exe not found: $cscPath"
  }

  $refs = @(
    '/r:System.Runtime.WindowsRuntime.dll',
    '/r:System.Runtime.dll',
    '/r:System.Core.dll',
    '/r:System.Runtime.InteropServices.WindowsRuntime.dll',
    '/r:C:\Windows\System32\WinMetadata\Windows.Foundation.winmd',
    '/r:C:\Windows\System32\WinMetadata\Windows.Graphics.winmd',
    '/r:C:\Windows\System32\WinMetadata\Windows.Storage.winmd'
  )
  $compileArgs = @('/nologo', '/langversion:5', '/target:exe', "/out:$exePath") + $refs + @($sourcePath)
  $output = & $cscPath @compileArgs 2>&1
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exePath)) {
    $details = if ($output) { ($output -join [Environment]::NewLine) } else { 'no compiler output' }
    throw "Failed to build WGC screenshot helper.`n$details"
  }

  return $exePath
}

function Invoke-WgcCapture {
  param(
    [IntPtr]$Handle,
    [string]$OutputPath,
    [int]$TimeoutMs
  )

  $exePath = Ensure-WgcCaptureExe
  $args = @(
    '--hwnd',
    ([string][int64]$Handle),
    '--out',
    $OutputPath,
    '--timeoutMs',
    ([string]$TimeoutMs)
  )
  $output = & $exePath @args 2>&1
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $OutputPath)) {
    $details = if ($output) { ($output -join [Environment]::NewLine) } else { 'no helper output' }
    throw "WGC window capture failed for HWND $('0x{0:X}' -f [int64]$Handle).`n$details"
  }
}

function New-TimeoutCancellationTokenSource {
  param([int]$TimeoutMs)

  $cts = [System.Threading.CancellationTokenSource]::new()
  if ($TimeoutMs -gt 0) {
    $cts.CancelAfter($TimeoutMs)
  }

  return $cts
}

function Get-DynamicValue {
  param(
    $InputObject,
    [string]$Name
  )

  if ($null -eq $InputObject) {
    return $null
  }

  if ($InputObject -is [System.Array]) {
    foreach ($item in $InputObject) {
      $value = Get-DynamicValue -InputObject $item -Name $Name
      if ($null -ne $value) {
        return $value
      }
    }

    return $null
  }

  if ($InputObject -is [System.Collections.IDictionary]) {
    if ($InputObject.Contains($Name)) {
      return $InputObject[$Name]
    }

    return $null
  }

  $property = $InputObject.PSObject.Properties[$Name]
  if ($property) {
    return $property.Value
  }

  return $null
}

function Set-DynamicValue {
  param(
    $InputObject,
    [string]$Name,
    $Value
  )

  if ($null -eq $InputObject) {
    throw "Cannot set property '$Name' on a null object."
  }

  if ($InputObject -is [System.Array]) {
    foreach ($item in $InputObject) {
      if ($null -ne $item) {
        Set-DynamicValue -InputObject $item -Name $Name -Value $Value
        return
      }
    }

    throw "Cannot set property '$Name' on an empty array."
  }

  if ($InputObject -is [System.Collections.IDictionary]) {
    $InputObject[$Name] = $Value
    return
  }

  $property = $InputObject.PSObject.Properties[$Name]
  if (-not $property) {
    throw "The property '$Name' cannot be found on this object."
  }

  $property.Value = $Value
}

function Get-CdpTargetDescriptor {
  param($Session)

  $target = Get-DynamicValue -InputObject $Session -Name 'target'
  [ordered]@{
    title = [string](Get-DynamicValue -InputObject $target -Name 'title')
    url = [string](Get-DynamicValue -InputObject $target -Name 'url')
    type = [string](Get-DynamicValue -InputObject $target -Name 'type')
  }
}

function Get-CdpLiveTargetDescriptor {
  param(
    $Session,
    [int]$TimeoutMs
  )

  $fallback = Get-CdpTargetDescriptor -Session $Session
  try {
    $response = Invoke-CdpCommand -Session $Session -Method 'Runtime.evaluate' -Params @{
      expression = '({ title: document.title, url: location.href, type: "page" })'
      returnByValue = $true
      awaitPromise = $true
    } -TimeoutMs $TimeoutMs

    $responseResult = Get-DynamicValue -InputObject $response -Name 'result'
    $runtimeResult = Get-DynamicValue -InputObject $responseResult -Name 'result'
    $value = Get-DynamicValue -InputObject $runtimeResult -Name 'value'
    if (-not $value) {
      return $fallback
    }

    return [ordered]@{
      title = [string](Get-DynamicValue -InputObject $value -Name 'title')
      url = [string](Get-DynamicValue -InputObject $value -Name 'url')
      type = [string](Get-DynamicValue -InputObject $value -Name 'type')
    }
  } catch {
    return $fallback
  }
}

function Convert-ToIntPtr {
  param([string]$Value)

  if (-not $Value) {
    throw 'Missing HWND value.'
  }

  if ($Value.StartsWith('0x')) {
    return [IntPtr]([Convert]::ToInt64($Value.Substring(2), 16))
  }

  return [IntPtr]([Int64]$Value)
}

function Get-WindowKeyFromProcess {
  param([System.Diagnostics.Process]$Process)

  $Process.Refresh()
  if ($Process.MainWindowHandle -eq 0) {
    return $null
  }

  return "$($Process.Id):$($Process.MainWindowHandle)"
}

function Get-WindowTitleFromHandle {
  param([IntPtr]$Handle)

  Ensure-Win32Types

  $length = [ChromeTool.NativeMethods]::GetWindowTextLength($Handle)
  $builder = New-Object System.Text.StringBuilder ($length + 1)
  [void][ChromeTool.NativeMethods]::GetWindowText($Handle, $builder, $builder.Capacity)
  return $builder.ToString()
}

function Get-WindowClassNameFromHandle {
  param([IntPtr]$Handle)

  Ensure-Win32Types

  $builder = New-Object System.Text.StringBuilder 256
  [void][ChromeTool.NativeMethods]::GetClassName($Handle, $builder, $builder.Capacity)
  return $builder.ToString()
}

function Get-ChromeTopLevelWindows {
  param([Nullable[int]]$ProcessId = $null)

  Ensure-Win32Types

  $windows = New-Object System.Collections.Generic.List[object]
  $foregroundHandle = [ChromeTool.NativeMethods]::GetForegroundWindow()
  $hasProcessFilter = ($null -ne $ProcessId)
  $processFilter = if ($hasProcessFilter) { [int]$ProcessId } else { 0 }
  $callback = [ChromeTool.EnumWindowsProc]{
    param([IntPtr]$Handle, [IntPtr]$LParam)

    if (-not [ChromeTool.NativeMethods]::IsWindowVisible($Handle)) {
      return $true
    }

    [uint32]$ownerPid = 0
    [ChromeTool.NativeMethods]::GetWindowThreadProcessId($Handle, [ref]$ownerPid) | Out-Null
    if ($hasProcessFilter -and [int]$ownerPid -ne $processFilter) {
      return $true
    }

    try {
      $ownerProcess = Get-Process -Id ([int]$ownerPid) -ErrorAction Stop
    } catch {
      return $true
    }

    if ($ownerProcess.ProcessName -ne 'chrome') {
      return $true
    }

    $className = Get-WindowClassNameFromHandle -Handle $Handle
    if ($className -notlike 'Chrome_WidgetWin_*') {
      return $true
    }

    $title = Get-WindowTitleFromHandle -Handle $Handle
    if ([string]::IsNullOrWhiteSpace($title)) {
      return $true
    }

    $windows.Add([pscustomobject][ordered]@{
      pid = [int]$ownerPid
      title = $title
      hwndDec = [int64]$Handle
      hwndHex = ('0x{0:X}' -f ([int64]$Handle))
      foreground = ($Handle -eq $foregroundHandle)
    }) | Out-Null

    return $true
  }

  [ChromeTool.NativeMethods]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null
  return @($windows | Sort-Object title, hwndDec)
}

function Format-WindowCandidates {
  param($Windows)

  $candidateObjects = @($Windows | ForEach-Object {
    [ordered]@{
      pid = $_.pid
      hwndHex = $_.hwndHex
      hwndDec = $_.hwndDec
      title = $_.title
      foreground = $_.foreground
    }
  })

  if ($candidateObjects.Count -eq 0) {
    return '[]'
  }

  return (ConvertTo-Json -InputObject @($candidateObjects) -Depth 4 -Compress)
}

function Convert-WindowBoundsToResult {
  param($Bounds)

  [ordered]@{
    left = $Bounds.rect.Left
    top = $Bounds.rect.Top
    right = $Bounds.rect.Right
    bottom = $Bounds.rect.Bottom
    width = $Bounds.width
    height = $Bounds.height
  }
}

function Get-DevToolsBrowserInfoFromPort {
  param(
    [int]$Port,
    [int]$TimeoutMs
  )

  if ($Port -le 0) {
    return $null
  }

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $uri = "http://127.0.0.1:$Port/json/version"
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $version = Invoke-RestMethod -Uri $uri -TimeoutSec ([Math]::Max(1, [Math]::Ceiling($TimeoutMs / 1000.0)))
      return @{
        port = $Port
        browserWsUrl = $version.webSocketDebuggerUrl
      }
    } catch {
    }

    Start-Sleep -Milliseconds 150
  }

  return $null
}

function Resolve-WindowHandle {
  param(
    [string]$TargetPid,
    [string]$Hwnd
  )

  Ensure-Win32Types

  if ($Hwnd -and $TargetPid) {
    throw 'Pass either --hwnd or --pid, not both. To choose a target, call list_existing_profile_windows or run: pwsh -File .\chrome-tool.ps1 list'
  }

  if ($Hwnd) {
    return (Convert-ToIntPtr -Value $Hwnd)
  }

  if (-not $TargetPid) {
    throw 'Pass --hwnd or --pid. To choose a target, call list_existing_profile_windows or run: pwsh -File .\chrome-tool.ps1 list'
  }

  try {
    $targetPidInt = [int]$TargetPid
  } catch {
    throw "Invalid --pid value '$TargetPid'. Pass a numeric Chrome PID from list_existing_profile_windows or pwsh -File .\chrome-tool.ps1 list."
  }

  $windows = @(Get-ChromeTopLevelWindows -ProcessId $targetPidInt)
  if ($windows.Count -eq 1) {
    return (Convert-ToIntPtr -Value $windows[0].hwndHex)
  }

  if ($windows.Count -gt 1) {
    $candidates = Format-WindowCandidates -Windows $windows
    throw "Process $TargetPid owns $($windows.Count) visible Chrome top-level windows. Pass --hwnd with one of these candidates: $candidates"
  }

  try {
    $proc = Get-Process -Id $targetPidInt -ErrorAction Stop
  } catch {
    $allWindows = @(Get-ChromeTopLevelWindows)
    $candidates = Format-WindowCandidates -Windows $allWindows
    throw "No process exists with PID $TargetPid. Call list_existing_profile_windows or run pwsh -File .\chrome-tool.ps1 list, then pass a visible Chrome --hwnd or --pid. Visible Chrome candidates: $candidates"
  }

  $proc.Refresh()
  if ($proc.MainWindowHandle -eq 0) {
    $allWindows = @(Get-ChromeTopLevelWindows)
    $candidates = Format-WindowCandidates -Windows $allWindows
    throw "Process $TargetPid does not currently expose a visible Chrome top-level window. Call list_existing_profile_windows or run pwsh -File .\chrome-tool.ps1 list, then pass a visible Chrome --hwnd. Visible Chrome candidates: $candidates"
  }

  return [IntPtr]$proc.MainWindowHandle
}

function Get-WindowBounds {
  param([IntPtr]$Handle)

  Ensure-Win32Types

  $rect = New-Object ChromeTool.RECT
  if (-not [ChromeTool.NativeMethods]::GetWindowRect($Handle, [ref]$rect)) {
    throw "Unable to read the window rectangle for HWND $Handle."
  }

  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -le 0 -or $height -le 0) {
    throw "Window rectangle for HWND $Handle is not valid."
  }

  [ordered]@{
    rect = $rect
    width = $width
    height = $height
  }
}

function Get-WindowInfoFromProcess {
  param([System.Diagnostics.Process]$Process)

  $Process.Refresh()
  [ordered]@{
    pid = $Process.Id
    title = $Process.MainWindowTitle
    hwndDec = [int64]$Process.MainWindowHandle
    hwndHex = ('0x{0:X}' -f $Process.MainWindowHandle)
  }
}

function Resolve-WindowActionContext {
  param(
    [hashtable]$Options,
    [switch]$NeedBounds,
    [string]$ActionName = 'foreground action'
  )

  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $handle = Resolve-WindowHandle -TargetPid (Get-Opt -Options $Options -Name 'pid') -Hwnd (Get-Opt -Options $Options -Name 'hwnd')
  $ownerPid = [uint32]0
  [ChromeTool.NativeMethods]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null

  $bounds = $null
  if ($NeedBounds) {
    $bounds = Get-WindowBounds -Handle $handle
  }

  Confirm-ForegroundAction -Handle $handle -OwnerPid $ownerPid -ActionName $ActionName
  $activated = Try-BringWindowToForeground -Handle $handle -TimeoutMs $timeoutMs
  if (-not $activated) {
    throw "Failed to bring HWND $('0x{0:X}' -f [int64]$handle) to the foreground. Refusing to act on a background window."
  }

  [pscustomobject][ordered]@{
    timeoutMs = $timeoutMs
    handle = $handle
    pid = $ownerPid
    bounds = $bounds
    activated = $activated
  }
}

function Get-ForegroundConfirmationCachePath {
  return (Join-Path ([System.IO.Path]::GetTempPath()) 'chrome-tool-foreground-consent.json')
}

function Test-ForegroundConfirmationCached {
  $cachePath = Get-ForegroundConfirmationCachePath
  if (-not (Test-Path -LiteralPath $cachePath)) {
    return $false
  }

  try {
    $cache = Get-Content -LiteralPath $cachePath -Raw | ConvertFrom-Json
    if ($cache.PSObject.Properties.Name -contains 'expiresAtUnixMs') {
      $expiresAtUnixMs = [int64]$cache.expiresAtUnixMs
      return ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt $expiresAtUnixMs)
    }
    if ($cache.PSObject.Properties.Name -contains 'approvedAtUnixMs') {
      $approvedAtUnixMs = [int64]$cache.approvedAtUnixMs
      $ageMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $approvedAtUnixMs
      return ($ageMs -ge 0 -and $ageMs -lt 300000)
    }
    $approvedAt = [DateTimeOffset]::Parse([string]$cache.approvedAt).UtcDateTime
    return ([DateTime]::UtcNow - $approvedAt).TotalMinutes -lt 5
  } catch {
    return $false
  }
}

function Set-ForegroundConfirmationCached {
  $cachePath = Get-ForegroundConfirmationCachePath
  $approvedAtUnixMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $payload = [ordered]@{
    approvedAt = [DateTime]::UtcNow.ToString('o')
    approvedAtUnixMs = $approvedAtUnixMs
    expiresAt = [DateTime]::UtcNow.AddMinutes(5).ToString('o')
    expiresAtUnixMs = $approvedAtUnixMs + 300000
  }
  $payload | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $cachePath -Encoding utf8
}

function Confirm-ForegroundAction {
  param(
    [IntPtr]$Handle,
    [uint32]$OwnerPid,
    [string]$ActionName
  )

  if (Test-ForegroundConfirmationCached) {
    return
  }

  $title = Get-WindowTitleFromHandle -Handle $Handle
  $hwndHex = ('0x{0:X}' -f [int64]$Handle)
  $details = @"
Codex 即将执行真实桌面前台操作，可能会打断你当前正在做的事：

Codex is about to perform a real desktop foreground action that may interrupt your current work:

操作 / Action:
$ActionName

目标 / Target:
$title

HWND: $hwndHex
PID: $OwnerPid

这可能会把 Chrome 切到前台、移动真实鼠标、输入文字、按键或滚动。

This may bring Chrome to the front, move the real mouse, type, press keys, or scroll.
"@

  $choice = 'timeout'
  try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Codex foreground action confirmation'
    $form.StartPosition = 'CenterScreen'
    $form.TopMost = $true
    $form.Width = 640
    $form.Height = 430
    $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.ShowInTaskbar = $true

    $detailsLabel = New-Object System.Windows.Forms.Label
    $detailsLabel.AutoSize = $false
    $detailsLabel.Left = 18
    $detailsLabel.Top = 16
    $detailsLabel.Width = 586
    $detailsLabel.Height = 260
    $detailsLabel.Text = ($details.Trim() -replace "`r?`n", "`r`n")
    $detailsLabel.Font = New-Object System.Drawing.Font('Segoe UI', 9)
    $detailsLabel.BackColor = $form.BackColor
    $form.Controls.Add($detailsLabel)

    $countdownLabel = New-Object System.Windows.Forms.Label
    $countdownLabel.AutoSize = $false
    $countdownLabel.Left = 18
    $countdownLabel.Top = 292
    $countdownLabel.Width = 586
    $countdownLabel.Height = 34
    $countdownLabel.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
    $form.Controls.Add($countdownLabel)

    $onceButton = New-Object System.Windows.Forms.Button
    $onceButton.Left = 282
    $onceButton.Top = 342
    $onceButton.Width = 110
    $onceButton.Height = 30
    $onceButton.Text = '仅本次 / Once'
    $onceButton.Add_Click({
      $script:foregroundConfirmationChoice = 'once'
      $form.Close()
    })
    $form.Controls.Add($onceButton)

    $cacheButton = New-Object System.Windows.Forms.Button
    $cacheButton.Left = 400
    $cacheButton.Top = 342
    $cacheButton.Width = 110
    $cacheButton.Height = 30
    $cacheButton.Text = '5分钟 / 5 min'
    $cacheButton.Add_Click({
      $script:foregroundConfirmationChoice = 'cache'
      $form.Close()
    })
    $form.Controls.Add($cacheButton)

    $cancelButton = New-Object System.Windows.Forms.Button
    $cancelButton.Left = 518
    $cancelButton.Top = 342
    $cancelButton.Width = 86
    $cancelButton.Height = 30
    $cancelButton.Text = 'Cancel'
    $cancelButton.Add_Click({
      $script:foregroundConfirmationChoice = 'cancel'
      $form.Close()
    })
    $form.Controls.Add($cancelButton)

    $remainingSeconds = 10
    $script:foregroundConfirmationChoice = 'timeout'
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 1000
    $timer.Add_Tick({
      $script:foregroundConfirmationRemainingSeconds -= 1
      if ($script:foregroundConfirmationRemainingSeconds -le 0) {
        $script:foregroundConfirmationChoice = 'timeout'
        $timer.Stop()
        $form.Close()
        return
      }
      $countdownLabel.Text = "无操作将在 $script:foregroundConfirmationRemainingSeconds 秒后继续 / No response: proceeding in $script:foregroundConfirmationRemainingSeconds seconds."
      $cacheButton.Text = "5分钟 ($script:foregroundConfirmationRemainingSeconds)"
    })
    $script:foregroundConfirmationRemainingSeconds = $remainingSeconds
    $countdownLabel.Text = "无操作将在 $remainingSeconds 秒后继续 / No response: proceeding in $remainingSeconds seconds."
    $cacheButton.Text = "5分钟 ($remainingSeconds)"
    $form.Add_Shown({ $timer.Start() })
    $form.Add_FormClosed({ $timer.Stop(); $timer.Dispose() })
    [void]$form.ShowDialog()
    $choice = $script:foregroundConfirmationChoice
  } catch {
    Start-Sleep -Seconds 10
    $choice = 'timeout'
  }

  if ($choice -eq 'cancel') {
    throw 'Foreground action canceled by user before activation/input.'
  }

  if ($choice -eq 'cache' -or $choice -eq 'timeout') {
    Set-ForegroundConfirmationCached
  }
}

function Try-BringWindowToForeground {
  param(
    [IntPtr]$Handle,
    [int]$TimeoutMs
  )

  Ensure-Win32Types

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    [ChromeTool.NativeMethods]::ShowWindowAsync($Handle, 9) | Out-Null
    [ChromeTool.NativeMethods]::BringWindowToTop($Handle) | Out-Null
    if ([ChromeTool.NativeMethods]::SetForegroundWindow($Handle)) {
      Start-Sleep -Milliseconds 50
      if ([ChromeTool.NativeMethods]::GetForegroundWindow() -eq $Handle) {
        return $true
      }
    }

    $currentThreadId = [ChromeTool.NativeMethods]::GetCurrentThreadId()
    $foregroundHandle = [ChromeTool.NativeMethods]::GetForegroundWindow()
    $foregroundPid = [uint32]0
    $foregroundThreadId = if ($foregroundHandle -ne [IntPtr]::Zero) {
      [ChromeTool.NativeMethods]::GetWindowThreadProcessId($foregroundHandle, [ref]$foregroundPid)
    } else {
      0
    }
    $targetPid = [uint32]0
    $targetThreadId = [ChromeTool.NativeMethods]::GetWindowThreadProcessId($Handle, [ref]$targetPid)
    $attachedForeground = $false
    $attachedTarget = $false
    try {
      if ($foregroundThreadId -ne 0 -and $foregroundThreadId -ne $currentThreadId) {
        $attachedForeground = [ChromeTool.NativeMethods]::AttachThreadInput($currentThreadId, $foregroundThreadId, $true)
      }
      if ($targetThreadId -ne 0 -and $targetThreadId -ne $currentThreadId) {
        $attachedTarget = [ChromeTool.NativeMethods]::AttachThreadInput($currentThreadId, $targetThreadId, $true)
      }

      [ChromeTool.NativeMethods]::ShowWindowAsync($Handle, 9) | Out-Null
      [ChromeTool.NativeMethods]::BringWindowToTop($Handle) | Out-Null
      [ChromeTool.NativeMethods]::SetActiveWindow($Handle) | Out-Null
      [ChromeTool.NativeMethods]::SetFocus($Handle) | Out-Null
      [ChromeTool.NativeMethods]::SetForegroundWindow($Handle) | Out-Null
    } finally {
      if ($attachedTarget) {
        [ChromeTool.NativeMethods]::AttachThreadInput($currentThreadId, $targetThreadId, $false) | Out-Null
      }
      if ($attachedForeground) {
        [ChromeTool.NativeMethods]::AttachThreadInput($currentThreadId, $foregroundThreadId, $false) | Out-Null
      }
    }

    Start-Sleep -Milliseconds 50
    if ([ChromeTool.NativeMethods]::GetForegroundWindow() -eq $Handle) {
      return $true
    }

    Start-Sleep -Milliseconds 100
  }

  return $false
}

function Invoke-LeftClick {
  param(
    [int]$ScreenX,
    [int]$ScreenY
  )

  Ensure-Win32Types

  if (-not [ChromeTool.NativeMethods]::SetCursorPos($ScreenX, $ScreenY)) {
    throw "Failed to move the cursor to ($ScreenX, $ScreenY)."
  }

  Start-Sleep -Milliseconds 50
  [ChromeTool.NativeMethods]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [ChromeTool.NativeMethods]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

function New-KeyboardInput {
  param(
    [ushort]$VirtualKey = 0,
    [ushort]$ScanCode = 0,
    [uint32]$Flags = 0
  )

  $input = New-Object ChromeTool.INPUT
  $input.type = 1
  $input.U.ki = New-Object ChromeTool.KEYBDINPUT
  $input.U.ki.wVk = $VirtualKey
  $input.U.ki.wScan = $ScanCode
  $input.U.ki.dwFlags = $Flags
  return $input
}

function Ensure-WinForms {
  Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
}

function Convert-ToSendKeysLiteral {
  param([string]$Text)

  $builder = New-Object System.Text.StringBuilder
  foreach ($char in $Text.ToCharArray()) {
    $literal = switch ($char) {
      '+' { '{+}' }
      '^' { '{^}' }
      '%' { '{%}' }
      '~' { '{~}' }
      '(' { '{(}' }
      ')' { '{)}' }
      '[' { '{[}' }
      ']' { '{]}' }
      '{' { '{{}' }
      '}' { '{}}' }
      "`r" { '' }
      "`n" { '{ENTER}' }
      default { [string]$char }
    }
    [void]$builder.Append($literal)
  }

  return $builder.ToString()
}

function Convert-KeyTokenToSendKeys {
  param([string]$Token)

  $normalized = $Token.ToLowerInvariant()
  $map = @{
    'enter' = '{ENTER}'
    'return' = '{ENTER}'
    'tab' = '{TAB}'
    'esc' = '{ESC}'
    'escape' = '{ESC}'
    'space' = ' '
    'backspace' = '{BACKSPACE}'
    'delete' = '{DELETE}'
    'del' = '{DELETE}'
    'insert' = '{INSERT}'
    'ins' = '{INSERT}'
    'home' = '{HOME}'
    'end' = '{END}'
    'pageup' = '{PGUP}'
    'pagedown' = '{PGDN}'
    'up' = '{UP}'
    'down' = '{DOWN}'
    'left' = '{LEFT}'
    'right' = '{RIGHT}'
    'arrowup' = '{UP}'
    'arrowdown' = '{DOWN}'
    'arrowleft' = '{LEFT}'
    'arrowright' = '{RIGHT}'
    'f1' = '{F1}'
    'f2' = '{F2}'
    'f3' = '{F3}'
    'f4' = '{F4}'
    'f5' = '{F5}'
    'f6' = '{F6}'
    'f7' = '{F7}'
    'f8' = '{F8}'
    'f9' = '{F9}'
    'f10' = '{F10}'
    'f11' = '{F11}'
    'f12' = '{F12}'
  }

  if ($map.ContainsKey($normalized)) {
    return $map[$normalized]
  }

  if ($Token.Length -eq 1) {
    return Convert-ToSendKeysLiteral -Text $Token
  }

  throw "Unsupported key token '$Token'."
}

function Convert-KeyChordToSendKeys {
  param([string]$Chord)

  if ([string]::IsNullOrWhiteSpace($Chord)) {
    throw 'Pass --keys or --key.'
  }

  $tokens = @($Chord -split '\+' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if ($tokens.Count -eq 0) {
    throw 'Pass --keys or --key.'
  }

  $modifierTokens = @{
    'ctrl' = '^'
    'control' = '^'
    'shift' = '+'
    'alt' = '%'
  }

  $prefix = ''
  $primary = $null
  foreach ($token in $tokens) {
    $normalized = $token.ToLowerInvariant()
    if ($modifierTokens.ContainsKey($normalized)) {
      $prefix += $modifierTokens[$normalized]
      continue
    }

    if ($null -ne $primary) {
      throw "Only one non-modifier key is supported in '$Chord'."
    }

    if ($normalized -in @('win', 'windows', 'meta')) {
      throw "The Windows key is not supported in '$Chord'."
    }

    $primary = Convert-KeyTokenToSendKeys -Token $token
  }

  if ($null -eq $primary) {
    throw "A non-modifier key is required in '$Chord'."
  }

  return $prefix + $primary
}

function Send-KeysSequence {
  param([string]$Sequence)

  Ensure-WinForms
  [System.Windows.Forms.SendKeys]::SendWait($Sequence)
}

function Wait-ClipboardText {
  param(
    [string]$ExpectedText,
    [int]$TimeoutMs = 2000
  )

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $current = Get-Clipboard -Raw -ErrorAction Stop
      if ($current -eq $ExpectedText) {
        return $true
      }
    } catch {
    }

    Start-Sleep -Milliseconds 50
  }

  return $false
}

function Send-TextByClipboardPaste {
  param([string]$Text)

  $hadClipboardText = $false
  $previousClipboardText = $null
  try {
    $previousClipboardText = Get-Clipboard -Raw -ErrorAction Stop
    $hadClipboardText = $true
  } catch {
  }

  try {
    Set-Clipboard -Value $Text
    if (-not (Wait-ClipboardText -ExpectedText $Text)) {
      throw 'Timed out waiting for the clipboard to contain the requested text.'
    }
    Start-Sleep -Milliseconds 100
    Send-KeysSequence -Sequence '^v'
    Start-Sleep -Milliseconds 100
  } finally {
    try {
      if ($hadClipboardText) {
        Set-Clipboard -Value $previousClipboardText
      }
    } catch {
    }
  }
}

function Invoke-MouseWheel {
  param(
    [int]$ScreenX,
    [int]$ScreenY,
    [int]$Delta
  )

  Ensure-Win32Types

  if (-not [ChromeTool.NativeMethods]::SetCursorPos($ScreenX, $ScreenY)) {
    throw "Failed to move the cursor to ($ScreenX, $ScreenY)."
  }

  Start-Sleep -Milliseconds 50
  [ChromeTool.NativeMethods]::mouse_event(
    0x0800,
    0,
    0,
    [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$Delta), 0),
    [UIntPtr]::Zero
  )
}

function Wait-LaunchedChromeWindow {
  param(
    [System.Diagnostics.Process]$StartedProcess,
    [string[]]$KnownWindowKeys,
    [int]$TimeoutMs
  )

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $StartedProcess.Refresh()
      $startedKey = Get-WindowKeyFromProcess -Process $StartedProcess
      if ($startedKey) {
        return $StartedProcess
      }
    } catch {
    }

    $candidate = Get-Process chrome -ErrorAction SilentlyContinue |
      Where-Object {
        $windowKey = Get-WindowKeyFromProcess -Process $_
        $windowKey -and $KnownWindowKeys -notcontains $windowKey
      } |
      Sort-Object Id |
      Select-Object -First 1

    if ($candidate) {
      return $candidate
    }

    Start-Sleep -Milliseconds 200
  }

  throw "Timed out waiting for a launched Chrome window to expose a main window."
}

function Read-DevToolsActivePort {
  param(
    [string]$UserDataDir,
    [int]$TimeoutMs
  )

  $activePortPath = Join-Path $UserDataDir 'DevToolsActivePort'
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $activePortPath) {
      $lines = Get-Content -LiteralPath $activePortPath
      if ($lines.Count -ge 1) {
        $port = [int]$lines[0]
        $browserPath = if ($lines.Count -ge 2) { $lines[1] } else { $null }
        return @{
          port = $port
          browserPath = $browserPath
          browserWsUrl = if ($browserPath) { "ws://127.0.0.1:$port$browserPath" } else { $null }
        }
      }
    }

    Start-Sleep -Milliseconds 150
  }

  return $null
}

function Get-DevToolsPageTarget {
  param(
    [int]$Port,
    [int]$TimeoutMs
  )

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $uri = "http://127.0.0.1:$Port/json/list"
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $rawTargets = Invoke-RestMethod -Uri $uri -TimeoutSec ([Math]::Max(1, [Math]::Ceiling($TimeoutMs / 1000.0)))
      $targets = @()
      foreach ($entry in @($rawTargets)) {
        if ($entry -is [System.Array]) {
          $targets += $entry
        } else {
          $targets += ,$entry
        }
      }

      $pageTargets = @($targets | Where-Object { $_.type -eq 'page' })
      if ($pageTargets.Count -gt 0) {
        return $pageTargets[0]
      }
    } catch {
    }

    Start-Sleep -Milliseconds 150
  }

  throw "Timed out waiting for a DevTools page target on port $Port."
}

function Open-DevToolsPageSession {
  param(
    [int]$Port,
    [int]$TimeoutMs
  )

  Ensure-Win32Types

  $target = Get-DevToolsPageTarget -Port $Port -TimeoutMs $TimeoutMs
  if (-not $target.webSocketDebuggerUrl) {
    throw "The selected DevTools target does not expose a websocket debugger URL."
  }

  $socket = [System.Net.WebSockets.ClientWebSocket]::new()
  $connectToken = New-TimeoutCancellationTokenSource -TimeoutMs $TimeoutMs
  try {
    $null = $socket.ConnectAsync([Uri]$target.webSocketDebuggerUrl, $connectToken.Token).GetAwaiter().GetResult()
  } catch {
    $socket.Dispose()
    throw
  } finally {
    $connectToken.Dispose()
  }

  [pscustomobject][ordered]@{
    socket = $socket
    target = $target
    nextId = 1
  }
}

function Close-DevToolsPageSession {
  param($Session)

  if (-not $Session) {
    return
  }

  $socket = Get-DynamicValue -InputObject $Session -Name 'socket'
  if ($socket) {
    try {
      if ($socket.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
        $closeToken = [System.Threading.CancellationToken]::None
        $null = $socket.CloseAsync(
          [System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure,
          'done',
          $closeToken
        ).GetAwaiter().GetResult()
      }
    } catch {
    } finally {
      $socket.Dispose()
    }
  }
}

function Send-WebSocketText {
  param(
    [System.Net.WebSockets.ClientWebSocket]$Socket,
    [string]$Message,
    [int]$TimeoutMs
  )

  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Message)
  $segment = [System.ArraySegment[byte]]::new($bytes)
  $sendToken = New-TimeoutCancellationTokenSource -TimeoutMs $TimeoutMs
  try {
    $Socket.SendAsync(
      $segment,
      [System.Net.WebSockets.WebSocketMessageType]::Text,
      $true,
      $sendToken.Token
    ).GetAwaiter().GetResult() | Out-Null
  } finally {
    $sendToken.Dispose()
  }
}

function Receive-WebSocketText {
  param(
    [System.Net.WebSockets.ClientWebSocket]$Socket,
    [int]$TimeoutMs
  )

  $buffer = New-Object byte[] 4096
  $stream = [System.IO.MemoryStream]::new()
  $receiveToken = New-TimeoutCancellationTokenSource -TimeoutMs $TimeoutMs
  try {
    while ($true) {
      $segment = [System.ArraySegment[byte]]::new($buffer)
      $result = $Socket.ReceiveAsync($segment, $receiveToken.Token).GetAwaiter().GetResult()
      if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
        return $null
      }

      if ($result.Count -gt 0) {
        $stream.Write($buffer, 0, $result.Count)
      }

      if ($result.EndOfMessage) {
        break
      }
    }

    return [System.Text.Encoding]::UTF8.GetString($stream.ToArray())
  } finally {
    $stream.Dispose()
    $receiveToken.Dispose()
  }
}

function Invoke-CdpCommand {
  param(
    $Session,
    [string]$Method,
    $Params,
    [int]$TimeoutMs
  )

  $socket = Get-DynamicValue -InputObject $Session -Name 'socket'
  if (-not $Session -or -not $socket) {
    throw 'A DevTools session is required.'
  }

  $id = [int](Get-DynamicValue -InputObject $Session -Name 'nextId')
  Set-DynamicValue -InputObject $Session -Name 'nextId' -Value ($id + 1)

  $request = [ordered]@{
    id = $id
    method = $Method
  }
  if ($null -ne $Params) {
    $request.params = $Params
  }

  Send-WebSocketText -Socket $socket -Message ($request | ConvertTo-Json -Depth 20 -Compress) -TimeoutMs $TimeoutMs

  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $remainingMs = [Math]::Max(100, [int]($deadline.Subtract([DateTime]::UtcNow).TotalMilliseconds))
    $text = Receive-WebSocketText -Socket $socket -TimeoutMs $remainingMs
    if ($null -eq $text) {
      throw 'The DevTools websocket closed unexpectedly.'
    }

    $message = $text | ConvertFrom-Json
    if ($message.id -eq $id) {
      return $message
    }
  }

  throw "Timed out waiting for CDP response to $Method."
}

function Convert-CdpExceptionDetails {
  param($ExceptionDetails)

  if (-not $ExceptionDetails) {
    return $null
  }

  [ordered]@{
    text = $ExceptionDetails.text
    url = $ExceptionDetails.url
    lineNumber = $ExceptionDetails.lineNumber
    columnNumber = $ExceptionDetails.columnNumber
    exception = if ($ExceptionDetails.exception) { $ExceptionDetails.exception.description } else { $null }
  }
}

function Invoke-CdpRuntimeEvaluate {
  param(
    $Session,
    [string]$Expression,
    [int]$TimeoutMs
  )

  $response = Invoke-CdpCommand -Session $Session -Method 'Runtime.evaluate' -Params @{
    expression = $Expression
    returnByValue = $true
    awaitPromise = $true
    includeCommandLineAPI = $true
  } -TimeoutMs $TimeoutMs
  $responseError = Get-DynamicValue -InputObject $response -Name 'error'
  $responseResult = Get-DynamicValue -InputObject $response -Name 'result'
  $exceptionDetails = Get-DynamicValue -InputObject $responseResult -Name 'exceptionDetails'
  $runtimeResult = Get-DynamicValue -InputObject $responseResult -Name 'result'

  if ($responseError) {
    return [ordered]@{
      ok = $false
      target = Get-CdpLiveTargetDescriptor -Session $Session -TimeoutMs $TimeoutMs
      error = $responseError
    }
  }

  if ($exceptionDetails) {
    return [ordered]@{
      ok = $false
      target = Get-CdpLiveTargetDescriptor -Session $Session -TimeoutMs $TimeoutMs
      error = Convert-CdpExceptionDetails -ExceptionDetails $exceptionDetails
    }
  }

  [ordered]@{
    ok = $true
    target = Get-CdpLiveTargetDescriptor -Session $Session -TimeoutMs $TimeoutMs
    result = $runtimeResult
  }
}

function Invoke-Launch {
  param([hashtable]$Options)

  $chromePath = Find-ChromePath -PreferredPath (Get-Opt -Options $Options -Name 'chrome-path')
  $url = [string](Get-Opt -Options $Options -Name 'url' -Default 'about:blank')
  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $requestedPort = [int](Get-Opt -Options $Options -Name 'port' -Default 0)
  $usingDefaultProfile = [bool](Get-Opt -Options $Options -Name 'use-default-profile' -Default $false)
  $explicitUserDataDir = [string](Get-Opt -Options $Options -Name 'user-data-dir')
  if ($usingDefaultProfile -and -not [string]::IsNullOrWhiteSpace($explicitUserDataDir)) {
    throw 'Pass either --use-default-profile or --user-data-dir, not both.'
  }

  if ($usingDefaultProfile -and $requestedPort -le 0) {
    throw 'Pass --port when using --use-default-profile.'
  }

  $profileMode = if ($usingDefaultProfile) {
    'default'
  } elseif ([string]::IsNullOrWhiteSpace($explicitUserDataDir)) {
    'ephemeral'
  } else {
    'custom'
  }

  $userDataDir = if ($usingDefaultProfile) {
    $null
  } elseif ([string]::IsNullOrWhiteSpace($explicitUserDataDir)) {
    Join-Path $env:TEMP ("chrome-tool-" + [Guid]::NewGuid().ToString('n'))
  } else {
    $explicitUserDataDir
  }
  $profilePath = if ($usingDefaultProfile) {
    Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  } else {
    $userDataDir
  }

  $knownWindowPids = @(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.Id })
  $knownWindowKeys = @(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { Get-WindowKeyFromProcess -Process $_ })

  if ($userDataDir) {
    New-Item -ItemType Directory -Force -Path $userDataDir | Out-Null
  }

  $arguments = @(
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    $url
  )
  if ($requestedPort -gt 0) {
    $arguments = @("--remote-debugging-port=$requestedPort") + $arguments
  } else {
    $arguments = @("--remote-debugging-port=$requestedPort") + $arguments
  }

  if ($userDataDir) {
    $arguments += "--user-data-dir=$userDataDir"
  }

  $process = Start-Process -FilePath $chromePath -ArgumentList $arguments -PassThru
  try {
    $null = $process.WaitForInputIdle(5000)
  } catch {
  }

  $process = Wait-LaunchedChromeWindow -StartedProcess $process -KnownWindowKeys $knownWindowKeys -TimeoutMs $timeoutMs
  $devtools = if ($userDataDir) {
    Read-DevToolsActivePort -UserDataDir $userDataDir -TimeoutMs $timeoutMs
  } else {
    $null
  }
  if (-not $devtools -and $requestedPort -gt 0) {
    $devtools = Get-DevToolsBrowserInfoFromPort -Port $requestedPort -TimeoutMs $timeoutMs
  }
  $window = Get-WindowInfoFromProcess -Process $process
  $reusedExistingProcess = $knownWindowPids -contains $process.Id

  [ordered]@{
    ok = $true
    chromePath = $chromePath
    profileMode = $profileMode
    usingDefaultProfile = $usingDefaultProfile
    profilePath = $profilePath
    userDataDir = $userDataDir
    reusedExistingProcess = $reusedExistingProcess
    requestedPort = $requestedPort
    actualPort = if ($devtools) { $devtools.port } else { $null }
    debugPortReady = ($null -ne $devtools)
    browserWsUrl = if ($devtools) { $devtools.browserWsUrl } else { $null }
    window = $window
  } | ConvertTo-Json -Depth 4
}

function Invoke-List {
  $windows = @(Get-ChromeTopLevelWindows)

  if ($windows.Count -eq 0) {
    '[]'
    return
  }

  ConvertTo-Json -InputObject @($windows) -Depth 3
}

function Invoke-Activate {
  param([hashtable]$Options)

  Ensure-Win32Types

  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $handle = Resolve-WindowHandle -TargetPid (Get-Opt -Options $Options -Name 'pid') -Hwnd (Get-Opt -Options $Options -Name 'hwnd')
  $ownerPid = [uint32]0
  [ChromeTool.NativeMethods]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null
  $bounds = Get-WindowBounds -Handle $handle
  Confirm-ForegroundAction -Handle $handle -OwnerPid $ownerPid -ActionName 'activate Chrome window'
  $activated = Try-BringWindowToForeground -Handle $handle -TimeoutMs $timeoutMs

  [ordered]@{
    ok = $activated
    pid = $ownerPid
    hwndDec = [int64]$handle
    hwndHex = ('0x{0:X}' -f [int64]$handle)
    rect = Convert-WindowBoundsToResult -Bounds $bounds
    activated = $activated
  } | ConvertTo-Json -Depth 4
}

function Invoke-Screenshot {
  param([hashtable]$Options)

  Ensure-Win32Types

  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $handle = Resolve-WindowHandle -TargetPid (Get-Opt -Options $Options -Name 'pid') -Hwnd (Get-Opt -Options $Options -Name 'hwnd')
  $outPath = [string](Get-Opt -Options $Options -Name 'out' -Default (Join-Path $env:TEMP ("chrome-tool-shot-" + [Guid]::NewGuid().ToString('n') + '.png')))

  $ownerPid = [uint32]0
  [ChromeTool.NativeMethods]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null

  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  $rect = New-Object ChromeTool.RECT
  $gotRect = $false
  while ([DateTime]::UtcNow -lt $deadline) {
    if ([ChromeTool.NativeMethods]::GetWindowRect($handle, [ref]$rect)) {
      if (($rect.Right - $rect.Left) -gt 0 -and ($rect.Bottom - $rect.Top) -gt 0) {
        $gotRect = $true
        break
      }
    }

    Start-Sleep -Milliseconds 100
  }

  if (-not $gotRect) {
    throw "Unable to read a valid window rectangle for HWND $handle."
  }

  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top

  Invoke-WgcCapture -Handle $handle -OutputPath $outPath -TimeoutMs $timeoutMs

  [ordered]@{
    ok = $true
    pid = $ownerPid
    hwndDec = [int64]$handle
    hwndHex = ('0x{0:X}' -f [int64]$handle)
    rect = @{
      left = $rect.Left
      top = $rect.Top
      right = $rect.Right
      bottom = $rect.Bottom
      width = $width
      height = $height
    }
    imagePath = $outPath
  } | ConvertTo-Json -Depth 4
}

function Invoke-Click {
  param([hashtable]$Options)

  $x = [int](Require-Opt -Options $Options -Name 'x')
  $y = [int](Require-Opt -Options $Options -Name 'y')
  $context = Resolve-WindowActionContext -Options $Options -NeedBounds -ActionName 'real mouse click in Chrome window'
  $bounds = $context.bounds
  if ($x -lt 0 -or $y -lt 0 -or $x -ge $bounds.width -or $y -ge $bounds.height) {
    throw "Relative click coordinates ($x, $y) are outside the window bounds $($bounds.width)x$($bounds.height)."
  }

  $screenX = $bounds.rect.Left + $x
  $screenY = $bounds.rect.Top + $y
  Invoke-LeftClick -ScreenX $screenX -ScreenY $screenY

  [ordered]@{
    ok = $true
    pid = $context.pid
    hwndDec = [int64]$context.handle
    hwndHex = ('0x{0:X}' -f [int64]$context.handle)
    activated = $context.activated
    rect = @{
      left = $bounds.rect.Left
      top = $bounds.rect.Top
      right = $bounds.rect.Right
      bottom = $bounds.rect.Bottom
      width = $bounds.width
      height = $bounds.height
    }
    target = @{
      screenX = $screenX
      screenY = $screenY
    }
    relative = @{
      x = $x
      y = $y
    }
  } | ConvertTo-Json -Depth 4
}

function Invoke-Type {
  param([hashtable]$Options)

  $text = [string](Require-Opt -Options $Options -Name 'text')
  $context = Resolve-WindowActionContext -Options $Options -ActionName 'real keyboard text input in Chrome window'
  Start-Sleep -Milliseconds 50
  Send-TextByClipboardPaste -Text $text

  [ordered]@{
    ok = $true
    pid = $context.pid
    hwndDec = [int64]$context.handle
    hwndHex = ('0x{0:X}' -f [int64]$context.handle)
    activated = $context.activated
    text = $text
    textLength = $text.Length
  } | ConvertTo-Json -Depth 4
}

function Invoke-Key {
  param([hashtable]$Options)

  $keys = [string](Get-Opt -Options $Options -Name 'keys')
  if ([string]::IsNullOrWhiteSpace($keys)) {
    $keys = [string](Get-Opt -Options $Options -Name 'key')
  }
  if ([string]::IsNullOrWhiteSpace($keys)) {
    throw 'Pass --keys or --key.'
  }

  $context = Resolve-WindowActionContext -Options $Options -ActionName 'real keyboard key/chord input in Chrome window'
  Start-Sleep -Milliseconds 50
  Send-KeysSequence -Sequence (Convert-KeyChordToSendKeys -Chord $keys)

  [ordered]@{
    ok = $true
    pid = $context.pid
    hwndDec = [int64]$context.handle
    hwndHex = ('0x{0:X}' -f [int64]$context.handle)
    activated = $context.activated
    keys = $keys
  } | ConvertTo-Json -Depth 4
}

function Invoke-Scroll {
  param([hashtable]$Options)

  $delta = [int](Require-Opt -Options $Options -Name 'delta')
  $context = Resolve-WindowActionContext -Options $Options -NeedBounds -ActionName 'real mouse wheel scroll in Chrome window'
  $bounds = $context.bounds
  $hasX = $Options.ContainsKey('x')
  $hasY = $Options.ContainsKey('y')
  if ($hasX -xor $hasY) {
    throw 'Pass both --x and --y, or neither.'
  }

  if ($hasX) {
    $x = [int](Get-Opt -Options $Options -Name 'x')
    $y = [int](Get-Opt -Options $Options -Name 'y')
    if ($x -lt 0 -or $y -lt 0 -or $x -ge $bounds.width -or $y -ge $bounds.height) {
      throw "Relative scroll coordinates ($x, $y) are outside the window bounds $($bounds.width)x$($bounds.height)."
    }
  } else {
    $x = [int][Math]::Floor($bounds.width / 2)
    $y = [int][Math]::Floor($bounds.height / 2)
  }

  $screenX = $bounds.rect.Left + $x
  $screenY = $bounds.rect.Top + $y
  Invoke-MouseWheel -ScreenX $screenX -ScreenY $screenY -Delta $delta

  [ordered]@{
    ok = $true
    pid = $context.pid
    hwndDec = [int64]$context.handle
    hwndHex = ('0x{0:X}' -f [int64]$context.handle)
    activated = $context.activated
    rect = @{
      left = $bounds.rect.Left
      top = $bounds.rect.Top
      right = $bounds.rect.Right
      bottom = $bounds.rect.Bottom
      width = $bounds.width
      height = $bounds.height
    }
    target = @{
      screenX = $screenX
      screenY = $screenY
    }
    relative = @{
      x = $x
      y = $y
    }
    delta = $delta
  } | ConvertTo-Json -Depth 4
}

function Invoke-DevToolsVersion {
  param([hashtable]$Options)

  $port = [int](Get-Opt -Options $Options -Name 'port' -Default 0)
  if ($port -le 0) {
    throw 'Pass --port.'
  }

  Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" | ConvertTo-Json -Depth 6
}

function Invoke-Eval {
  param([hashtable]$Options)

  $port = [int](Get-Opt -Options $Options -Name 'port' -Default 0)
  if ($port -le 0) {
    throw 'Pass --port.'
  }

  $js = [string](Get-Opt -Options $Options -Name 'js')
  if ([string]::IsNullOrWhiteSpace($js)) {
    throw 'Pass --js.'
  }

  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $session = $null
  try {
    $session = Open-DevToolsPageSession -Port $port -TimeoutMs $timeoutMs
    (Invoke-CdpRuntimeEvaluate -Session $session -Expression $js -TimeoutMs $timeoutMs) | ConvertTo-Json -Depth 8
  } finally {
    Close-DevToolsPageSession -Session $session
  }
}

function Invoke-WaitSelector {
  param([hashtable]$Options)

  $port = [int](Get-Opt -Options $Options -Name 'port' -Default 0)
  if ($port -le 0) {
    throw 'Pass --port.'
  }

  $selector = [string](Get-Opt -Options $Options -Name 'selector')
  if ([string]::IsNullOrWhiteSpace($selector)) {
    throw 'Pass --selector.'
  }

  $timeoutMs = [int](Get-Opt -Options $Options -Name 'timeout-ms' -Default 15000)
  $session = $null
  $startedAt = [DateTime]::UtcNow
  try {
    $session = Open-DevToolsPageSession -Port $port -TimeoutMs $timeoutMs
    $escapedSelector = $selector | ConvertTo-Json -Compress
    $expression = "Boolean(document.querySelector($escapedSelector))"

    while ($true) {
      $elapsedMs = [int]([DateTime]::UtcNow - $startedAt).TotalMilliseconds
      if ($elapsedMs -ge $timeoutMs) {
        throw "Timed out waiting for selector '$selector'."
      }

      $remainingMs = [Math]::Max(250, $timeoutMs - $elapsedMs)
      $response = Invoke-CdpRuntimeEvaluate -Session $session -Expression $expression -TimeoutMs $remainingMs
      if (-not $response.ok) {
        $response | ConvertTo-Json -Depth 8
        return
      }

      $responseResult = Get-DynamicValue -InputObject $response -Name 'result'
      $selectorFound = Get-DynamicValue -InputObject $responseResult -Name 'value'
      if ($selectorFound) {
        [ordered]@{
          ok = $true
          selector = $selector
          elapsedMs = [int]([DateTime]::UtcNow - $startedAt).TotalMilliseconds
          target = $response.target
          result = $response.result
        } | ConvertTo-Json -Depth 8
        return
      }

      Start-Sleep -Milliseconds 250
    }
  } finally {
    Close-DevToolsPageSession -Session $session
  }
}

if ($args.Count -lt 1) {
  Show-Usage
  exit 1
}

$command = $args[0].ToLowerInvariant()
$optionTokens = @()
if ($args.Count -gt 1) {
  $optionTokens = $args[1..($args.Count - 1)]
}
$options = Parse-Options -Tokens $optionTokens

switch ($command) {
  'launch' { Invoke-Launch -Options $options; break }
  'list' { Invoke-List; break }
  'activate' { Invoke-Activate -Options $options; break }
  'screenshot' { Invoke-Screenshot -Options $options; break }
  'click' { Invoke-Click -Options $options; break }
  'type' { Invoke-Type -Options $options; break }
  'key' { Invoke-Key -Options $options; break }
  'scroll' { Invoke-Scroll -Options $options; break }
  'devtools-version' { Invoke-DevToolsVersion -Options $options; break }
  'eval' { Invoke-Eval -Options $options; break }
  'wait-selector' { Invoke-WaitSelector -Options $options; break }
  default {
    Show-Usage
    throw "Unknown command: $command"
  }
}

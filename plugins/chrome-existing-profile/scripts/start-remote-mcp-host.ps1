$ErrorActionPreference = 'Stop'

function Test-TcpPort {
  param(
    [Parameter(Mandatory=$true)][string]$HostName,
    [Parameter(Mandatory=$true)][int]$Port
  )

  $client = [Net.Sockets.TcpClient]::new()
  try {
    $async = $client.BeginConnect($HostName, $Port, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(500)) {
      return $false
    }
    $client.EndConnect($async)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LauncherPath = Join-Path $ScriptDir 'remote-mcp-host-launcher.cjs'
$BackgroundCmdPath = Join-Path $ScriptDir 'remote-mcp-host-background.cmd'
$BackgroundVbsPath = Join-Path $ScriptDir 'remote-mcp-host-background-hidden.vbs'
$ConfigPath = Join-Path $ScriptDir 'remote-mcp-host.local.json'
$PluginRoot = Split-Path -Parent $ScriptDir
$LogOut = Join-Path $PluginRoot 'remote-mcp-host.out.log'
$LogErr = Join-Path $PluginRoot 'remote-mcp-host.err.log'

if (-not (Test-Path -LiteralPath $ConfigPath)) {
  throw "Missing local config: $ConfigPath"
}

$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$hostName = if ($config.host) { [string]$config.host } else { '127.0.0.1' }
$connectHost = if ($hostName -eq '0.0.0.0') { '127.0.0.1' } else { $hostName }
$port = if ($config.port) { [int]$config.port } else { 37676 }

if (Test-TcpPort -HostName $connectHost -Port $port) {
  [pscustomobject]@{
    ok = $true
    status = 'already_running'
    host = $hostName
    port = $port
  } | ConvertTo-Json -Compress
  exit 0
}

$node = Get-Command node -ErrorAction Stop
if (-not (Test-Path -LiteralPath $BackgroundCmdPath)) {
  throw "Missing background launcher: $BackgroundCmdPath"
}
if (-not (Test-Path -LiteralPath $BackgroundVbsPath)) {
  throw "Missing hidden launcher: $BackgroundVbsPath"
}

$taskName = 'CodexChromeExistingProfileRemoteMcpHost'
$startTime = (Get-Date).AddMinutes(1).ToString('HH:mm')
$wscriptPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$taskCommand = "`"$wscriptPath`" //B //Nologo `"$BackgroundVbsPath`""
& schtasks.exe /Create /TN $taskName /SC ONCE /ST $startTime /TR $taskCommand /F | Out-Null
& schtasks.exe /Run /TN $taskName | Out-Null

$deadline = (Get-Date).AddSeconds(15)
$started = $false
do {
  Start-Sleep -Milliseconds 500
  $started = Test-TcpPort -HostName $connectHost -Port $port
} until ($started -or (Get-Date) -ge $deadline)

$listenerPid = $null
if ($started) {
  $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) {
    $listenerPid = $listener.OwningProcess
  }
}
[pscustomobject]@{
  ok = $started
  status = if ($started) { 'started' } else { 'start_failed' }
  host = $hostName
  port = $port
  pid = $listenerPid
  stdout = $LogOut
  stderr = $LogErr
} | ConvertTo-Json -Compress

# The task is only a one-shot bridge into the interactive desktop.  Since we
# already ran it explicitly above, remove the future ONCE trigger to avoid a
# second launch about one minute later.
& schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null

if (-not $started) {
  exit 1
}

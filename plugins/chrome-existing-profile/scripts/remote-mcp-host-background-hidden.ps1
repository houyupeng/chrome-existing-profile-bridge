$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginDir = Split-Path -Parent $scriptDir
$nodeScript = Join-Path $scriptDir 'remote-mcp-host-launcher.cjs'
$stdoutLog = Join-Path $pluginDir 'remote-mcp-host.out.log'
$stderrLog = Join-Path $pluginDir 'remote-mcp-host.err.log'

Start-Process `
  -FilePath 'node' `
  -ArgumentList @("`"$nodeScript`"") `
  -WorkingDirectory $pluginDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog

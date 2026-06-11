param(
  [Parameter(Mandatory = $true)]
  [int]$HwndDec,

  [string]$ServerPath,

  [string]$CliPath,

  [string]$Url = "https://example.com/"
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ServerPath) -or [string]::IsNullOrWhiteSpace($CliPath)) {
  $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $PluginRoot = Split-Path -Parent $ScriptDir
  $RepoRoot = Split-Path -Parent (Split-Path -Parent $PluginRoot)
  if ([string]::IsNullOrWhiteSpace($ServerPath)) {
    $ServerPath = Join-Path $PluginRoot 'server.cjs'
  }
  if ([string]::IsNullOrWhiteSpace($CliPath)) {
    $CliPath = Join-Path $RepoRoot 'chrome-tool.ps1'
  }
}

function Start-McpProcess {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $psi.Arguments = '"' + $ServerPath + '"'
  $psi.WorkingDirectory = Split-Path -Parent $ServerPath
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  $null = $proc.Start()
  return $proc
}

function Send-Rpc {
  param(
    [System.Diagnostics.Process]$Process,
    [Nullable[int]]$Id,
    [string]$Method,
    [object]$Params
  )

  $message = @{ jsonrpc = '2.0'; method = $Method; params = $Params }
  if ($Id -ne $null) {
    $message.id = $Id.Value
  }

  $json = $message | ConvertTo-Json -Compress -Depth 100
  $length = [System.Text.Encoding]::UTF8.GetByteCount($json)
  $Process.StandardInput.Write("Content-Length: $length`r`n`r`n$json")
  $Process.StandardInput.Flush()
}

function Read-Rpc {
  param([System.Diagnostics.Process]$Process)

  $stream = $Process.StandardOutput.BaseStream
  $headerBytes = New-Object System.Collections.Generic.List[byte]
  $window = New-Object byte[] 4
  $windowCount = 0

  while ($true) {
    $next = $stream.ReadByte()
    if ($next -lt 0) {
      throw 'MCP stdout closed unexpectedly.'
    }

    $byte = [byte]$next
    $headerBytes.Add($byte)

    if ($windowCount -lt 4) {
      $window[$windowCount] = $byte
      $windowCount += 1
    } else {
      $window[0] = $window[1]
      $window[1] = $window[2]
      $window[2] = $window[3]
      $window[3] = $byte
    }

    if ($windowCount -eq 4 -and $window[0] -eq 13 -and $window[1] -eq 10 -and $window[2] -eq 13 -and $window[3] -eq 10) {
      break
    }
  }

  $header = [System.Text.Encoding]::ASCII.GetString($headerBytes.ToArray())
  $match = [regex]::Match($header, 'Content-Length:\s*(\d+)', 'IgnoreCase')
  if (-not $match.Success) {
    throw "Missing Content-Length header: $header"
  }

  $length = [int]$match.Groups[1].Value
  $buffer = New-Object byte[] $length
  $offset = 0
  while ($offset -lt $length) {
    $read = $stream.Read($buffer, $offset, $length - $offset)
    if ($read -le 0) {
      throw 'MCP stdout closed before the full response body was read.'
    }
    $offset += $read
  }

  return ([System.Text.Encoding]::UTF8.GetString($buffer) | ConvertFrom-Json)
}

function Invoke-Tool {
  param(
    [System.Diagnostics.Process]$Process,
    [int]$Id,
    [string]$Name,
    [hashtable]$Arguments
  )

  Send-Rpc -Process $Process -Id $Id -Method 'tools/call' -Params @{ name = $Name; arguments = $Arguments }
  return Read-Rpc -Process $Process
}

function Get-StructuredContent {
  param($Response)
  return $Response.result.structuredContent
}

function Get-CliWindows {
  $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
  $json = & $pwsh -File $CliPath list
  return @($json | ConvertFrom-Json)
}

$targetHwndHex = ('0x{0:X}' -f $HwndDec)
$process = Start-McpProcess
$resultJson = $null

try {
  Send-Rpc -Process $process -Id 1 -Method 'initialize' -Params @{
    protocolVersion = '2024-11-05'
    clientInfo = @{ name = 'cep-targeted-window-test'; version = '0.0.0' }
    capabilities = @{}
  }
  $null = Read-Rpc -Process $process
  Send-Rpc -Process $process -Id $null -Method 'notifications/initialized' -Params @{}

  $windows = Get-CliWindows
  $targetWindow = $windows | Where-Object { $_.hwndDec -eq $HwndDec -or $_.hwndHex -eq $targetHwndHex } | Select-Object -First 1
  if (-not $targetWindow) {
    throw "Target hwnd not found: $HwndDec / $targetHwndHex"
  }

  $allTabsResponse = Invoke-Tool -Process $process -Id 3 -Name 'list_existing_profile_tabs' -Arguments @{ currentWindow = $false; limit = 1000 }
  $allTabs = @((Get-StructuredContent $allTabsResponse).tabs)

  $nativeTitle = [string]$targetWindow.title
  $activeTitle = $nativeTitle -replace ' - Google Chrome$',''
  $candidateTabs = @($allTabs | Where-Object { $_.active -eq $true -and $_.title -eq $activeTitle })
  if ($candidateTabs.Count -eq 0) {
    $candidateTabs = @($allTabs | Where-Object {
      $_.active -eq $true -and
      (($_.title -like "$activeTitle*") -or ($activeTitle -like "$($_.title)*"))
    })
  }

  if ($candidateTabs.Count -eq 0) {
    throw "Could not map hwnd $targetHwndHex to a Chrome windowId using active tab title '$activeTitle'."
  }

  $targetTab = $candidateTabs | Select-Object -First 1
  $targetWindowId = $targetTab.windowId
  $windowTabsBefore = @($allTabs | Where-Object { $_.windowId -eq $targetWindowId })
  $activeTabBefore = $windowTabsBefore | Where-Object { $_.active -eq $true } | Select-Object -First 1

  $shotPath = Join-Path $env:TEMP ('cep-hwnd-' + $HwndDec + '-background-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.png')
  $screenshotResponse = Invoke-Tool -Process $process -Id 4 -Name 'screenshot_existing_profile_window' -Arguments @{
    hwnd = $targetHwndHex
    out = $shotPath
  }
  $screenshot = Get-StructuredContent $screenshotResponse

  $windowsAfterShot = Get-CliWindows
  $targetWindowAfterShot = $windowsAfterShot | Where-Object { $_.hwndDec -eq $HwndDec -or $_.hwndHex -eq $targetHwndHex } | Select-Object -First 1

  $snapshotResponse = Invoke-Tool -Process $process -Id 6 -Name 'capture_existing_profile_tab_snapshot' -Arguments @{
    tabId = $targetTab.id
    hwnd = $targetHwndHex
    maxChars = 200000
    previewChars = 300
    timeoutMs = 15000
  }
  $snapshot = Get-StructuredContent $snapshotResponse

  $openResponse = Invoke-Tool -Process $process -Id 7 -Name 'open_existing_profile_tab' -Arguments @{
    url = $Url
    active = $false
    windowId = $targetWindowId
  }
  $openedTab = (Get-StructuredContent $openResponse).tab
  Start-Sleep -Milliseconds 1500

  $waitResponse = Invoke-Tool -Process $process -Id 8 -Name 'wait_existing_profile_selector' -Arguments @{
    tabId = $openedTab.id
    selector = 'body'
    timeoutMs = 15000
    pollIntervalMs = 250
  }
  $wait = Get-StructuredContent $waitResponse

  $evalResponse = Invoke-Tool -Process $process -Id 9 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ href: location.href, title: document.title }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  $eval = Get-StructuredContent $evalResponse

  $allTabsAfterOpenResponse = Invoke-Tool -Process $process -Id 10 -Name 'list_existing_profile_tabs' -Arguments @{ currentWindow = $false; limit = 1000 }
  $allTabsAfterOpen = @((Get-StructuredContent $allTabsAfterOpenResponse).tabs)
  $openedTabAfter = $allTabsAfterOpen | Where-Object { $_.id -eq $openedTab.id } | Select-Object -First 1
  $windowTabsAfter = @($allTabsAfterOpen | Where-Object { $_.windowId -eq $targetWindowId })
  $activeTabAfter = $windowTabsAfter | Where-Object { $_.active -eq $true } | Select-Object -First 1

  $resultJson = ([pscustomobject]@{
    ok = $true
    targetWindow = [pscustomobject]@{
      hwndDec = $targetWindow.hwndDec
      hwndHex = $targetWindow.hwndHex
      title = $targetWindow.title
      foregroundBefore = $targetWindow.foreground
      foregroundAfterScreenshot = if ($targetWindowAfterShot) { $targetWindowAfterShot.foreground } else { $null }
      mappedWindowId = $targetWindowId
      mappedActiveTab = [pscustomobject]@{
        id = $targetTab.id
        title = $targetTab.title
        url = $targetTab.url
      }
    }
    backgroundScreenshot = [pscustomobject]@{
      passed = (Test-Path -LiteralPath $screenshot.imagePath) -and ($targetWindow.foreground -eq $false) -and ($targetWindowAfterShot.foreground -eq $false)
      imagePath = $screenshot.imagePath
      rect = $screenshot.rect
      foregroundBefore = $targetWindow.foreground
      foregroundAfter = if ($targetWindowAfterShot) { $targetWindowAfterShot.foreground } else { $null }
    }
    explicitHwndSnapshot = [pscustomobject]@{
      passed = (Test-Path -LiteralPath (Join-Path $snapshot.snapshotDir 'window.png')) -and ($snapshot.screenshot.source -eq 'explicit_override')
      snapshotDir = $snapshot.snapshotDir
      screenshotSource = $snapshot.screenshot.source
      screenshotHwndHex = $snapshot.screenshot.hwndHex
      screenshotPath = $snapshot.screenshot.path
      warningCount = @($snapshot.warnings).Count
    }
    openInactiveInSameWindow = [pscustomobject]@{
      passed = ($openedTab.windowId -eq $targetWindowId) -and ($openedTabAfter.active -eq $false) -and ($activeTabBefore.id -eq $activeTabAfter.id) -and ([string]$eval.result.value.href -match 'baidu\.com') -and ($wait.matched -eq $true)
      openedTab = [pscustomobject]@{
        id = $openedTab.id
        windowId = $openedTab.windowId
        activeImmediatelyReported = $openedTab.active
        activeAfterReload = if ($openedTabAfter) { $openedTabAfter.active } else { $null }
        urlEvaluated = $eval.result.value.href
        titleEvaluated = $eval.result.value.title
      }
      activeTabBefore = [pscustomobject]@{
        id = $activeTabBefore.id
        title = $activeTabBefore.title
      }
      activeTabAfter = [pscustomobject]@{
        id = $activeTabAfter.id
        title = $activeTabAfter.title
      }
    }
  } | ConvertTo-Json -Compress -Depth 100)
}
finally {
  try { $process.StandardInput.Close() } catch {}
  Start-Sleep -Milliseconds 200
  if ($process -and -not $process.HasExited) {
    $process.Kill()
    $process.WaitForExit()
  }
}

if ($null -ne $resultJson) {
  Write-Output $resultJson
}

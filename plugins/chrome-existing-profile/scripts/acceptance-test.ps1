param(
  [string]$ServerPath
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ServerPath)) {
  $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $ServerPath = Join-Path (Split-Path -Parent $ScriptDir) 'server.cjs'
}

$LogPath = Join-Path $env:TEMP 'chrome-existing-profile-native-acceptance.log'
Set-Content -LiteralPath $LogPath -Value ('started ' + (Get-Date).ToString('o')) -Encoding utf8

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
  $json = $message | ConvertTo-Json -Compress -Depth 50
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

function Assert-True {
  param(
    [bool]$Condition,
    [string]$Message
  )

  if (-not $Condition) {
    throw $Message
  }
}

function Write-Step {
  param([string]$Message)
  $line = '[acceptance] ' + (Get-Date).ToString('o') + ' ' + $Message
  Write-Host $line
  Add-Content -LiteralPath $LogPath -Value $line -Encoding utf8
}

$testId = 'CEP Native ' + (Get-Date -Format 'yyyyMMdd-HHmmss')
$html = @"
<!doctype html>
<html>
<head>
  <meta charset='utf-8'>
  <title>$testId</title>
  <style>
    html, body { margin: 0; padding: 0; }
    body { font-family: sans-serif; }
    #status { position: sticky; top: 0; background: #ffe082; padding: 12px; font-size: 24px; z-index: 9999; }
    #text { display:block; width:80vw; font-size:28px; margin:24px auto; padding:12px; }
    #pad { height:1200px; background: linear-gradient(#c8e6c9,#bbdefb); }
  </style>
</head>
<body>
  <div id='status'>ready</div>
  <input id='text' value=''>
  <div id='pad'></div>
  <script>
    window.__clicks = 0;
    window.__lastMouseMove = null;
    window.__lastClick = null;
    window.__lastKey = null;
    window.__typed = '';
    document.addEventListener('mousemove', function (event) {
      window.__lastMouseMove = { x: event.clientX, y: event.clientY };
    }, true);
    document.addEventListener('click', function (event) {
      window.__clicks += 1;
      window.__lastClick = { x: event.clientX, y: event.clientY };
      document.getElementById('status').textContent = 'clicks=' + window.__clicks;
    });
    document.addEventListener('keydown', function (event) {
      window.__lastKey = event.key;
      document.getElementById('status').textContent = 'key=' + event.key;
    }, true);
    document.getElementById('text').addEventListener('input', function (event) {
      window.__typed = event.target.value;
      document.getElementById('status').textContent = 'typed=' + event.target.value;
    });
    window.addEventListener('load', function () {
      document.getElementById('text').focus();
    });
  </script>
</body>
</html>
"@

$url = 'data:text/html,' + [System.Uri]::EscapeDataString($html)
$process = Start-McpProcess

try {
  Write-Step 'initialize'
  Send-Rpc -Process $process -Id 1 -Method 'initialize' -Params @{
    protocolVersion = '2024-11-05'
    clientInfo = @{ name = 'chrome-existing-profile-acceptance'; version = '0.0.0' }
    capabilities = @{}
  }
  $initialize = Read-Rpc -Process $process
  Send-Rpc -Process $process -Id $null -Method 'notifications/initialized' -Params @{}

  Write-Step 'tools/list virtual mouse tools'
  Send-Rpc -Process $process -Id 61 -Method 'tools/list' -Params @{}
  $toolsList = Read-Rpc -Process $process
  $toolNames = @($toolsList.result.tools | ForEach-Object { $_.name })
  foreach ($requiredTool in @(
    'mouse_move_existing_profile_tab',
    'mouse_click_existing_profile_tab',
    'mouse_wheel_existing_profile_tab',
    'show_virtual_cursor_existing_profile_tab',
    'hide_virtual_cursor_existing_profile_tab',
    'type_existing_profile_tab',
    'key_existing_profile_tab',
    'click_existing_profile_window',
    'scroll_existing_profile_window'
  )) {
    Assert-True ($toolNames -contains $requiredTool) "tools/list must include $requiredTool."
  }

  Write-Step 'bridge_status'
  $bridge = Invoke-Tool -Process $process -Id 2 -Name 'bridge_status' -Arguments @{}
  Assert-True ($bridge.result.structuredContent.connected -eq $true) 'bridge_status.connected must be true.'
  Assert-True ($bridge.result.structuredContent.transport -eq 'native_host') 'bridge_status.transport must be native_host.'

  Write-Step 'open_existing_profile_tab'
  $open = Invoke-Tool -Process $process -Id 3 -Name 'open_existing_profile_tab' -Arguments @{ url = $url; active = $true }
  $openedTab = $open.result.structuredContent.tab
  Start-Sleep -Milliseconds 1200

  Write-Step 'resolve_existing_profile_tab'
  $resolve = Invoke-Tool -Process $process -Id 4 -Name 'resolve_existing_profile_tab' -Arguments @{ tabId = $openedTab.id }
  Assert-True ($resolve.result.structuredContent.resolved -eq $true) 'resolve_existing_profile_tab must resolve the opened tab.'

  Write-Step 'list_existing_profile_tabs'
  $listTabs = Invoke-Tool -Process $process -Id 5 -Name 'list_existing_profile_tabs' -Arguments @{ currentWindow = $true; limit = 10 }
  Assert-True ((@($listTabs.result.structuredContent.tabs)).Count -ge 1) 'list_existing_profile_tabs must return at least one tab.'

  Write-Step 'list_existing_profile_tabs all windows'
  $listAllTabs = Invoke-Tool -Process $process -Id 50 -Name 'list_existing_profile_tabs' -Arguments @{ currentWindow = $false; limit = 500 }
  $allTabs = @($listAllTabs.result.structuredContent.tabs)
  Assert-True ($allTabs.Count -ge 1) 'list_existing_profile_tabs with currentWindow=false must return tabs.'
  $openedFromAll = $allTabs | Where-Object { $_.id -eq $openedTab.id } | Select-Object -First 1
  Assert-True ($null -ne $openedFromAll) 'list_existing_profile_tabs with currentWindow=false must still include the current-window tab.'
  $otherWindowTab = $allTabs | Where-Object {
    $_.windowId -ne $openedTab.windowId -and
    $_.id -ne $openedTab.id
  } | Select-Object -First 1
  Assert-True ($null -ne $otherWindowTab) 'Need one tab in another Chrome window to validate cross-window tabId behavior.'

  Write-Step 'open_existing_profile_tab cross-window fixture'
  $crossWindowTestId = $testId + ' cross-window'
  $crossWindowHtml = "<!doctype html><html><head><meta charset='utf-8'><title>$crossWindowTestId</title></head><body><main id='cross-window-ready'>ready</main></body></html>"
  $crossWindowUrl = 'data:text/html,' + [System.Uri]::EscapeDataString($crossWindowHtml)
  $openCrossWindow = Invoke-Tool -Process $process -Id 49 -Name 'open_existing_profile_tab' -Arguments @{
    windowId = $otherWindowTab.windowId
    url = $crossWindowUrl
    active = $false
  }
  $crossWindowTab = $openCrossWindow.result.structuredContent.tab
  Start-Sleep -Milliseconds 1200
  Assert-True ($crossWindowTab.windowId -eq $otherWindowTab.windowId) 'Cross-window fixture must open in the selected other window.'

  Write-Step 'list_existing_profile_tabs cross-window tabId'
  $listCrossWindowTab = Invoke-Tool -Process $process -Id 51 -Name 'list_existing_profile_tabs' -Arguments @{ tabId = $crossWindowTab.id; limit = 5 }
  $listedCrossWindowTabs = @($listCrossWindowTab.result.structuredContent.tabs)
  Assert-True ($listedCrossWindowTabs.Count -eq 1) 'list_existing_profile_tabs with an exact cross-window tabId must return exactly one tab.'
  Assert-True ($listedCrossWindowTabs[0].id -eq $crossWindowTab.id) 'list_existing_profile_tabs with an exact cross-window tabId must return the requested tab.'

  Write-Step 'resolve_existing_profile_tab cross-window tabId'
  $resolveCrossWindow = Invoke-Tool -Process $process -Id 52 -Name 'resolve_existing_profile_tab' -Arguments @{ tabId = $crossWindowTab.id }
  Assert-True ($resolveCrossWindow.result.structuredContent.resolved -eq $true) 'resolve_existing_profile_tab must resolve an exact cross-window tabId.'
  Assert-True ($resolveCrossWindow.result.structuredContent.tab.id -eq $crossWindowTab.id) 'resolve_existing_profile_tab must return the requested cross-window tab.'

  Write-Step 'eval_existing_profile_tab cross-window tabId'
  $evalCrossWindow = Invoke-Tool -Process $process -Id 53 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $crossWindowTab.id
    expression = '(()=>({ title: document.title, hasBody: Boolean(document.body), ready: Boolean(document.querySelector("#cross-window-ready")) }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($evalCrossWindow.result.structuredContent.tab.id -eq $crossWindowTab.id) 'eval_existing_profile_tab must target the requested cross-window tab.'
  Assert-True ($evalCrossWindow.result.structuredContent.result.value.title -eq $crossWindowTestId) 'eval_existing_profile_tab must read from the requested cross-window tab title.'
  Assert-True ($evalCrossWindow.result.structuredContent.result.value.hasBody -eq $true) 'eval_existing_profile_tab must be able to inspect the requested cross-window tab.'
  Assert-True ($evalCrossWindow.result.structuredContent.result.value.ready -eq $true) 'eval_existing_profile_tab must inspect the requested cross-window fixture DOM.'

  Write-Step 'wait_existing_profile_selector cross-window tabId'
  $waitCrossWindow = Invoke-Tool -Process $process -Id 54 -Name 'wait_existing_profile_selector' -Arguments @{
    tabId = $crossWindowTab.id
    selector = 'body'
    timeoutMs = 5000
    pollIntervalMs = 200
  }
  Assert-True ($waitCrossWindow.result.structuredContent.tab.id -eq $crossWindowTab.id) 'wait_existing_profile_selector must target the requested cross-window tab.'
  Assert-True ($waitCrossWindow.result.structuredContent.matched -eq $true) 'wait_existing_profile_selector must match body on the requested cross-window tab.'

  Write-Step 'read_existing_profile_tab_html cross-window tabId'
  $readCrossWindowHtml = Invoke-Tool -Process $process -Id 55 -Name 'read_existing_profile_tab_html' -Arguments @{
    tabId = $crossWindowTab.id
    maxChars = 2000000
    previewChars = 300
    includeHtmlWhenUnderLimit = $true
  }
  Assert-True ($readCrossWindowHtml.result.structuredContent.tab.id -eq $crossWindowTab.id) 'read_existing_profile_tab_html must target the requested cross-window tab.'
  Assert-True ($readCrossWindowHtml.result.structuredContent.stats.byteCount -gt 0) 'read_existing_profile_tab_html must return non-empty HTML stats for the cross-window tab.'
  Assert-True (-not [string]::IsNullOrWhiteSpace([string]$readCrossWindowHtml.result.structuredContent.preview)) 'read_existing_profile_tab_html must return a preview for the cross-window tab.'

  Write-Step 'save_existing_profile_tab_html_to_temp cross-window tabId'
  $saveCrossWindowHtml = Invoke-Tool -Process $process -Id 56 -Name 'save_existing_profile_tab_html_to_temp' -Arguments @{
    tabId = $crossWindowTab.id
    maxChars = 2000000
    previewChars = 300
  }
  Assert-True ($saveCrossWindowHtml.result.structuredContent.tab.id -eq $crossWindowTab.id) 'save_existing_profile_tab_html_to_temp must target the requested cross-window tab.'
  Assert-True (Test-Path -LiteralPath $saveCrossWindowHtml.result.structuredContent.htmlPath) 'save_existing_profile_tab_html_to_temp must save cross-window HTML to disk.'

  Write-Step 'eval_existing_profile_tab title'
  $evalTitle = Invoke-Tool -Process $process -Id 6 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = 'document.title'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($evalTitle.result.structuredContent.result.value -eq $testId) 'eval_existing_profile_tab must return the test page title.'

  Write-Step 'wait_existing_profile_selector'
  $waitSelector = Invoke-Tool -Process $process -Id 7 -Name 'wait_existing_profile_selector' -Arguments @{
    tabId = $openedTab.id
    selector = '#text'
    timeoutMs = 5000
    pollIntervalMs = 200
  }
  Assert-True ($waitSelector.result.structuredContent.matched -eq $true) 'wait_existing_profile_selector must match #text.'

  Write-Step 'read_existing_profile_tab_html'
  $readHtml = Invoke-Tool -Process $process -Id 8 -Name 'read_existing_profile_tab_html' -Arguments @{
    tabId = $openedTab.id
    maxChars = 50000
    previewChars = 300
    includeHtmlWhenUnderLimit = $true
  }
  Assert-True ($readHtml.result.structuredContent.html -match [regex]::Escape($testId)) 'read_existing_profile_tab_html must include the test title.'

  Write-Step 'save_existing_profile_tab_html_to_temp'
  $saveHtml = Invoke-Tool -Process $process -Id 9 -Name 'save_existing_profile_tab_html_to_temp' -Arguments @{
    tabId = $openedTab.id
    maxChars = 50000
    previewChars = 300
  }
  Assert-True (Test-Path -LiteralPath $saveHtml.result.structuredContent.htmlPath) 'save_existing_profile_tab_html_to_temp must save page.html.'

  Write-Step 'list_existing_profile_windows'
  $listWindows = Invoke-Tool -Process $process -Id 10 -Name 'list_existing_profile_windows' -Arguments @{}
  $windows = @($listWindows.result.structuredContent)
  if ($windows.Count -eq 0 -and $listWindows.result.structuredContent.windows) {
    $windows = @($listWindows.result.structuredContent.windows)
  }
  Assert-True ($windows.Count -ge 1) 'list_existing_profile_windows must return at least one Chrome window.'
  $window = $windows | Where-Object { $_.title -like "$testId*" } | Select-Object -First 1
  if (-not $window) {
    $window = $windows[0]
  }
  Assert-True (-not [string]::IsNullOrWhiteSpace($window.hwndHex)) 'list_existing_profile_windows must return hwndHex for the chosen window.'

  Write-Step 'activate_existing_profile_window'
  $activate = Invoke-Tool -Process $process -Id 60 -Name 'activate_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; timeoutMs = 5000 }
  Assert-True ($activate.result.structuredContent.ok -eq $true) 'activate_existing_profile_window must return ok.'
  Assert-True ($activate.result.structuredContent.activated -eq $true) 'activate_existing_profile_window must activate the target window.'
  Assert-True (-not [string]::IsNullOrWhiteSpace($activate.result.structuredContent.hwndHex)) 'activate_existing_profile_window must return hwndHex.'

  Write-Step 'screenshot_existing_profile_window'
  $shotPath = Join-Path $env:TEMP ('chrome-existing-profile-acceptance-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.png')
  $screenshot = Invoke-Tool -Process $process -Id 11 -Name 'screenshot_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; out = $shotPath }
  Assert-True (Test-Path -LiteralPath $screenshot.result.structuredContent.imagePath) 'screenshot_existing_profile_window must save a PNG.'

  Write-Step 'eval_existing_profile_tab metrics'
  $metrics = Invoke-Tool -Process $process -Id 12 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, scrollY: window.scrollY, clicks: window.__clicks, lastKey: window.__lastKey, typed: window.__typed, activeTag: document.activeElement && document.activeElement.tagName, activeId: document.activeElement && document.activeElement.id }))()'
    awaitPromise = $true
    returnByValue = $true
  }

  $metricValue = $metrics.result.structuredContent.result.value

  Write-Step 'show_virtual_cursor_existing_profile_tab'
  $showCursor = Invoke-Tool -Process $process -Id 62 -Name 'show_virtual_cursor_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; x = 30; y = 40 }
  Assert-True ($showCursor.result.structuredContent.visible -eq $true) 'show_virtual_cursor_existing_profile_tab must report visible=true.'
  $cursorShown = Invoke-Tool -Process $process -Id 63 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ const el = document.getElementById("__chrome_existing_profile_virtual_cursor"); return { exists: Boolean(el), marker: el && el.getAttribute("data-chrome-existing-profile-virtual-cursor"), transform: el && el.style.transform }; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($cursorShown.result.structuredContent.result.value.exists -eq $true) 'show_virtual_cursor_existing_profile_tab must inject the overlay element.'
  Assert-True ($cursorShown.result.structuredContent.result.value.marker -eq 'true') 'Virtual cursor overlay must have the expected marker attribute.'

  Write-Step 'mouse_move_existing_profile_tab'
  $virtualMoveX = 82
  $virtualMoveY = 176
  $virtualMove = Invoke-Tool -Process $process -Id 64 -Name 'mouse_move_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; x = $virtualMoveX; y = $virtualMoveY }
  Start-Sleep -Milliseconds 200
  Assert-True ($virtualMove.result.structuredContent.coordinateSpace -eq 'viewport_client') 'mouse_move_existing_profile_tab must report viewport/client coordinates.'
  $afterVirtualMove = Invoke-Tool -Process $process -Id 65 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ const el = document.getElementById("__chrome_existing_profile_virtual_cursor"); return { move: window.__lastMouseMove, transform: el && el.style.transform }; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterVirtualMove.result.structuredContent.result.value.move.x -eq $virtualMoveX) 'mouse_move_existing_profile_tab must dispatch mouseMoved at the expected client X.'
  Assert-True ($afterVirtualMove.result.structuredContent.result.value.move.y -eq $virtualMoveY) 'mouse_move_existing_profile_tab must dispatch mouseMoved at the expected client Y.'
  Assert-True ($afterVirtualMove.result.structuredContent.result.value.transform -match '73px' -and $afterVirtualMove.result.structuredContent.result.value.transform -match '167px') 'Virtual cursor transform must follow mouse_move_existing_profile_tab.'

  Write-Step 'mouse_click_existing_profile_tab'
  $virtualClickX = 96
  $virtualClickY = 210
  $virtualClick = Invoke-Tool -Process $process -Id 66 -Name 'mouse_click_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; x = $virtualClickX; y = $virtualClickY; button = 'left' }
  Start-Sleep -Milliseconds 300
  Assert-True ($virtualClick.result.structuredContent.button -eq 'left') 'mouse_click_existing_profile_tab must report the click button.'
  $afterVirtualClick = Invoke-Tool -Process $process -Id 67 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ clicks: window.__clicks, lastClick: window.__lastClick }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterVirtualClick.result.structuredContent.result.value.clicks -ge 1) 'mouse_click_existing_profile_tab must increment the page click counter.'
  Assert-True ($afterVirtualClick.result.structuredContent.result.value.lastClick.x -eq $virtualClickX) 'mouse_click_existing_profile_tab must click at the expected client X.'
  Assert-True ($afterVirtualClick.result.structuredContent.result.value.lastClick.y -eq $virtualClickY) 'mouse_click_existing_profile_tab must click at the expected client Y.'

  Write-Step 'mouse_wheel_existing_profile_tab'
  $resetVirtualScroll = Invoke-Tool -Process $process -Id 68 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ window.scrollTo(0, 0); return window.scrollY; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($resetVirtualScroll.result.structuredContent.result.value -eq 0) 'Test page scroll must reset before virtual wheel.'
  $virtualWheel = Invoke-Tool -Process $process -Id 69 -Name 'mouse_wheel_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; x = 120; y = 220; deltaY = 500 }
  Start-Sleep -Milliseconds 500
  Assert-True ($virtualWheel.result.structuredContent.deltaY -eq 500) 'mouse_wheel_existing_profile_tab must report deltaY.'
  $afterVirtualWheel = Invoke-Tool -Process $process -Id 70 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ scrollY: window.scrollY }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterVirtualWheel.result.structuredContent.result.value.scrollY -gt 0) 'mouse_wheel_existing_profile_tab must change window.scrollY.'

  Write-Step 'hide_virtual_cursor_existing_profile_tab'
  $hideCursor = Invoke-Tool -Process $process -Id 71 -Name 'hide_virtual_cursor_existing_profile_tab' -Arguments @{ tabId = $openedTab.id }
  Assert-True ($hideCursor.result.structuredContent.visible -eq $false) 'hide_virtual_cursor_existing_profile_tab must report visible=false.'
  $cursorHidden = Invoke-Tool -Process $process -Id 72 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = 'Boolean(document.getElementById("__chrome_existing_profile_virtual_cursor"))'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($cursorHidden.result.structuredContent.result.value -eq $false) 'hide_virtual_cursor_existing_profile_tab must remove the overlay element.'

  Write-Step 'focus input for page-level keyboard'
  $pageFocus = Invoke-Tool -Process $process -Id 73 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ const input = document.getElementById("text"); input.value = ""; window.__typed = ""; window.__lastKey = null; input.focus(); return { activeId: document.activeElement && document.activeElement.id }; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($pageFocus.result.structuredContent.result.value.activeId -eq 'text') 'Input must be focused before page-level typing.'

  Write-Step 'type_existing_profile_tab'
  $pageTypedText = 'hello-page-level'
  $pageType = Invoke-Tool -Process $process -Id 74 -Name 'type_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; text = $pageTypedText }
  Assert-True (@('page_cdp', 'page_js_fallback') -contains $pageType.result.structuredContent.inputMethod) 'type_existing_profile_tab must report page-level input.'
  Start-Sleep -Milliseconds 300
  $afterPageType = Invoke-Tool -Process $process -Id 75 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ typed: window.__typed, value: document.getElementById("text").value }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterPageType.result.structuredContent.result.value.value -eq $pageTypedText) 'type_existing_profile_tab must update the focused input value.'
  Assert-True ($afterPageType.result.structuredContent.result.value.typed -eq $pageTypedText) 'type_existing_profile_tab must fire input tracking on the page.'

  Write-Step 'key_existing_profile_tab'
  $pageKey = Invoke-Tool -Process $process -Id 76 -Name 'key_existing_profile_tab' -Arguments @{ tabId = $openedTab.id; key = 'Enter' }
  Assert-True ($pageKey.result.structuredContent.inputMethod -eq 'page_cdp') 'key_existing_profile_tab must report page_cdp input.'
  Start-Sleep -Milliseconds 300
  $afterPageKey = Invoke-Tool -Process $process -Id 77 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ lastKey: window.__lastKey }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterPageKey.result.structuredContent.result.value.lastKey -eq 'Enter') 'key_existing_profile_tab must dispatch Enter to focused page content.'

  $resetAfterVirtualScroll = Invoke-Tool -Process $process -Id 78 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ window.scrollTo(0, 0); return window.scrollY; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($resetAfterVirtualScroll.result.structuredContent.result.value -eq 0) 'Test page scroll must reset before window-level scroll.'

  $clickX = [int][Math]::Floor($screenshot.result.structuredContent.rect.width / 2)
  $topChrome = [int]($screenshot.result.structuredContent.rect.height - $metricValue.innerHeight)
  $clickY = [int][Math]::Min(($screenshot.result.structuredContent.rect.height - 60), ([Math]::Max(220, ($topChrome + 220))))

  Write-Step 'click_existing_profile_window'
  $click = Invoke-Tool -Process $process -Id 13 -Name 'click_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; x = $clickX; y = $clickY }
  Start-Sleep -Milliseconds 500
  Write-Step 'eval_existing_profile_tab after click'
  $afterClick = Invoke-Tool -Process $process -Id 14 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ clicks: window.__clicks, activeTag: document.activeElement && document.activeElement.tagName, activeId: document.activeElement && document.activeElement.id }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterClick.result.structuredContent.result.value.clicks -ge 1) 'click_existing_profile_window must increment the click counter.'

  Write-Step 'focus input'
  $focus = Invoke-Tool -Process $process -Id 15 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>{ const input = document.getElementById("text"); input.value = ""; window.__typed = ""; input.focus(); return { activeTag: document.activeElement && document.activeElement.tagName, activeId: document.activeElement && document.activeElement.id, value: input.value }; })()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($focus.result.structuredContent.result.value.activeId -eq 'text') 'Input must be focused before typing.'
  Assert-True ($focus.result.structuredContent.result.value.value -eq '') 'Input must be cleared before window-level typing.'

  Write-Step 'type_existing_profile_window'
  $typedText = 'hello-native-host'
  $type = Invoke-Tool -Process $process -Id 16 -Name 'type_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; text = $typedText }
  Start-Sleep -Milliseconds 700
  Write-Step 'eval_existing_profile_tab after type'
  $afterType = Invoke-Tool -Process $process -Id 17 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ typed: window.__typed, value: document.getElementById("text").value }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterType.result.structuredContent.result.value.value -eq $typedText) 'type_existing_profile_window must update the input value.'

  Write-Step 'key_existing_profile_window'
  $key = Invoke-Tool -Process $process -Id 18 -Name 'key_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; key = 'Enter' }
  Start-Sleep -Milliseconds 500
  Write-Step 'eval_existing_profile_tab after key'
  $afterKey = Invoke-Tool -Process $process -Id 19 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ lastKey: window.__lastKey }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterKey.result.structuredContent.result.value.lastKey -eq 'Enter') 'key_existing_profile_window must record the Enter key.'

  Write-Step 'scroll_existing_profile_window'
  $scroll = Invoke-Tool -Process $process -Id 20 -Name 'scroll_existing_profile_window' -Arguments @{ hwnd = $window.hwndHex; x = $clickX; y = $clickY; delta = -720 }
  Start-Sleep -Milliseconds 700
  Write-Step 'eval_existing_profile_tab after scroll'
  $afterScroll = Invoke-Tool -Process $process -Id 21 -Name 'eval_existing_profile_tab' -Arguments @{
    tabId = $openedTab.id
    expression = '(()=>({ scrollY: window.scrollY }))()'
    awaitPromise = $true
    returnByValue = $true
  }
  Assert-True ($afterScroll.result.structuredContent.result.value.scrollY -gt 0) 'scroll_existing_profile_window must change window.scrollY.'

  Write-Step 'capture_existing_profile_tab_snapshot'
  $snapshot = Invoke-Tool -Process $process -Id 22 -Name 'capture_existing_profile_tab_snapshot' -Arguments @{
    tabId = $openedTab.id
    maxChars = 50000
    previewChars = 300
    timeoutMs = 10000
  }
  $snapshotValue = $snapshot.result.structuredContent
  Assert-True (Test-Path -LiteralPath $snapshotValue.snapshotDir) 'capture_existing_profile_tab_snapshot must create a snapshot directory.'
  Assert-True (Test-Path -LiteralPath (Join-Path $snapshotValue.snapshotDir 'page.html')) 'Snapshot must contain page.html.'
  Assert-True (Test-Path -LiteralPath (Join-Path $snapshotValue.snapshotDir 'snapshot.json')) 'Snapshot must contain snapshot.json.'
  Assert-True (Test-Path -LiteralPath (Join-Path $snapshotValue.snapshotDir 'window.png')) 'Snapshot must contain window.png.'

  [pscustomobject]@{
    ok = $true
    testId = $testId
    bridge = $bridge.result.structuredContent
    openedTab = $openedTab
    window = $window
    htmlPath = $saveHtml.result.structuredContent.htmlPath
    snapshotDir = $snapshotValue.snapshotDir
    screenshotPath = $screenshot.result.structuredContent.imagePath
  } | ConvertTo-Json -Compress -Depth 50
}
finally {
  try { $process.StandardInput.Close() } catch {}
  Start-Sleep -Milliseconds 200
  if ($process -and -not $process.HasExited) {
    $process.Kill()
    $process.WaitForExit()
  }
}

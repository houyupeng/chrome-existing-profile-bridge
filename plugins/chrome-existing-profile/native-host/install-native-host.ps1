param(
  [string]$ExtensionId
)

$ErrorActionPreference = 'Stop'

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginRoot = Split-Path -Parent $scriptRoot
$extensionRoot = Join-Path $pluginRoot 'extension'
$hostName = 'com.codex.chrome_existing_profile'
$pipeName = 'chrome-existing-profile-native-host'
$buildDir = Join-Path $env:LOCALAPPDATA 'chrome-existing-profile-native-host\build'
$exePath = Join-Path $buildDir 'ChromeExistingProfileNativeHost.exe'
$tempExePath = Join-Path $buildDir 'ChromeExistingProfileNativeHost.new.exe'
$sourcePath = Join-Path $scriptRoot 'ChromeExistingProfileNativeHost.cs'
$manifestDir = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\NativeMessagingHosts'
$manifestPath = Join-Path $manifestDir ($hostName + '.json')
$registryPath = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\' + $hostName

function Resolve-CscPath {
  $candidates = @(
    'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
    'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
  )

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }

  throw 'Unable to locate csc.exe.'
}

function Find-InstalledExtensionId {
  $userDataRoot = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  if (-not (Test-Path -LiteralPath $userDataRoot)) {
    return $null
  }

  $prefsFiles = Get-ChildItem -LiteralPath $userDataRoot -Directory -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path $_.FullName 'Secure Preferences' } |
    Where-Object { Test-Path -LiteralPath $_ }

  foreach ($prefsPath in $prefsFiles) {
    try {
      $prefs = Get-Content -LiteralPath $prefsPath -Raw | ConvertFrom-Json
      $settings = $prefs.extensions.settings.PSObject.Properties
      foreach ($property in $settings) {
        if ($property.Value.path -and [string]::Equals($property.Value.path, $extensionRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
          return $property.Name
        }
      }
    } catch {
      continue
    }
  }

  return $null
}

function Stop-RunningHostProcess {
  $running = Get-Process -Name 'ChromeExistingProfileNativeHost' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and [string]::Equals($_.Path, $exePath, [System.StringComparison]::OrdinalIgnoreCase) }

  foreach ($process in $running) {
    Stop-Process -Id $process.Id -Force -ErrorAction Stop
  }
}

function Publish-HostExecutable {
  if (Test-Path -LiteralPath $tempExePath) {
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
      try {
        Stop-RunningHostProcess
        if (Test-Path -LiteralPath $exePath) {
          Remove-Item -LiteralPath $exePath -Force -ErrorAction Stop
        }
        Move-Item -LiteralPath $tempExePath -Destination $exePath -Force -ErrorAction Stop
        return
      } catch {
        Start-Sleep -Milliseconds 250
      }
    }
  }

  throw 'Failed to publish the native host executable because the destination stayed locked.'
}

if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
  $ExtensionId = Find-InstalledExtensionId
}

if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
  throw "Unable to detect the unpacked extension id for $extensionRoot. Reload the extension first or pass -ExtensionId explicitly."
}

New-Item -ItemType Directory -Path $buildDir -Force | Out-Null
if (Test-Path -LiteralPath $tempExePath) {
  Remove-Item -LiteralPath $tempExePath -Force -ErrorAction SilentlyContinue
}

$cscPath = Resolve-CscPath
$frameworkDir = Split-Path -Parent $cscPath
$compileArgs = @(
  '/nologo',
  '/target:exe',
  '/optimize+',
  ('/out:' + $tempExePath),
  ('/r:' + (Join-Path $frameworkDir 'System.Core.dll')),
  ('/r:' + (Join-Path $frameworkDir 'System.Web.Extensions.dll')),
  $sourcePath
)

& $cscPath @compileArgs
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tempExePath)) {
  throw 'Failed to compile the native host executable.'
}
Publish-HostExecutable

New-Item -ItemType Directory -Path $manifestDir -Force | Out-Null
$manifest = [ordered]@{
  name = $hostName
  description = 'Chrome Existing Profile native messaging host'
  path = $exePath
  type = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding utf8

New-Item -Path $registryPath -Force | Out-Null
& reg.exe add ('HKCU\Software\Google\Chrome\NativeMessagingHosts\' + $hostName) /ve /d $manifestPath /f | Out-Null

[pscustomobject]@{
  ok = $true
  extensionId = $ExtensionId
  hostName = $hostName
  pipeName = $pipeName
  exePath = $exePath
  manifestPath = $manifestPath
  registryPath = $registryPath
} | ConvertTo-Json -Depth 6

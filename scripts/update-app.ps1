<#
.SYNOPSIS
  Build this fork and update the installed AionUi in one step (Windows).

.DESCRIPTION
  1. Optionally merges upstream first (scripts/sync-upstream.mjs).
  2. Builds the Windows x64 installer (out\AionUi-<version>-win-x64.exe).
  3. Tells you when it is ready, then waits for you to quit AionUi
     (including the tray icon). Nothing is installed while AionUi runs.
  4. Installs silently into the existing install folder, checks the new files
     landed, and starts AionUi again.

  Your data (%APPDATA%\AionUi: conversations, assistants, teams, settings) is
  never touched; only the program files are replaced.

  By default the script hands itself to a one-time scheduled task under your
  account, so it keeps running when AionUi (or the terminal that started it)
  closes, and its notices and the relaunched app appear on your desktop.
  Progress goes to %TEMP%\aionui-update.log.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -SyncUpstream
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -SkipBuild    # install out\ as it is
#>
[CmdletBinding()]
param(
  # Merge upstream AionUi before building; stops if the merge needs you.
  [switch]$SyncUpstream,
  # Install the installer already in out\ instead of building.
  [switch]$SkipBuild,
  # Rebuild native modules (only needed when native dependencies changed).
  [switch]$RebuildNative,
  # Do not start AionUi after installing.
  [switch]$NoRelaunch,
  # Run in this window instead of a scheduled task (the window must stay open).
  [switch]$Foreground,
  # Internal: set when the scheduled task runs the script.
  [switch]$Detached
)

$ErrorActionPreference = 'Stop'
$TaskName = 'AionUi-Update'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$LogFile = Join-Path $env:TEMP 'aionui-update.log'

function Write-Log([string]$Message) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Host $line
}

function Show-Notice([string]$Message, [int]$Icon = 64) {
  # Non-blocking message box (64 = info, 48 = warning, 16 = error).
  $escaped = $Message.Replace("'", "''")
  $command = "(New-Object -ComObject WScript.Shell).Popup('$escaped', 0, 'AionUi update', $Icon) | Out-Null"
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $command) | Out-Null
}

function Get-InstallDir {
  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    $entry = Get-ChildItem $root -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ItemProperty $_.PSPath } |
      Where-Object { $_.DisplayName -eq 'AionUi' -and $_.UninstallString } |
      Select-Object -First 1
    if ($entry) {
      $uninstaller = ($entry.UninstallString -replace '^"([^"]+)".*$', '$1')
      return Split-Path -Parent $uninstaller
    }
  }
  return Join-Path $env:LOCALAPPDATA 'Programs\AionUi'
}

function Invoke-Logged([string]$File, [string[]]$Arguments) {
  # Native tools write progress to stderr; keep it as log text, not terminating errors.
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $File @Arguments 2>&1 | ForEach-Object { Add-Content -Path $LogFile -Value "$_" -Encoding UTF8 }
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Use-Node {
  # Prefer fnm's default Node; an old Node on PATH breaks the build tools.
  $fnmDefault = Join-Path $env:APPDATA 'fnm\aliases\default'
  if (Test-Path (Join-Path $fnmDefault 'node.exe')) { $env:Path = "$fnmDefault;$env:Path" }
  $version = (& node --version) -replace '^v', ''
  if ([int]($version.Split('.')[0]) -lt 20) { throw "Node $version is too old; install Node 20+ (fnm default)." }
  Write-Log "Using Node $version"
}

function Get-AppProcesses([string]$InstallDir) {
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) }
}

# --- Hand off to a scheduled task ---------------------------------------------

if (-not $Detached -and -not $Foreground) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing -and $existing.State -eq 'Running') {
    Write-Host "An update is already running. Progress: $LogFile"
    exit 1
  }
  $forward = @()
  if ($SyncUpstream) { $forward += '-SyncUpstream' }
  if ($SkipBuild) { $forward += '-SkipBuild' }
  if ($RebuildNative) { $forward += '-RebuildNative' }
  if ($NoRelaunch) { $forward += '-NoRelaunch' }
  $arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Detached $($forward -join ' ')"
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $RepoRoot
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 24) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Remove-Item $LogFile -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName $TaskName
  Write-Host 'AionUi update started in the background; it keeps running if AionUi or this window closes.'
  Write-Host "Progress: $LogFile"
  Write-Host 'When the build is ready you get a notice: then quit AionUi (including the tray icon) to install.'
  exit 0
}

# --- The update itself ---------------------------------------------------------

$exitCode = 0
try {
  Set-Location $RepoRoot
  $installDir = Get-InstallDir
  Write-Log "Repo: $RepoRoot"
  Write-Log "Install folder: $installDir"
  $version = (Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json).version
  $installer = Join-Path $RepoRoot "out\AionUi-$version-win-x64.exe"

  if (-not $SkipBuild) {
    Use-Node
    if ($SyncUpstream) {
      Write-Log 'Merging upstream...'
      if ((Invoke-Logged 'node' @('scripts/sync-upstream.mjs')) -ne 0) { throw 'Upstream sync needs attention (see the log); nothing was built or installed.' }
      Write-Log 'Installing dependencies...'
      if ((Invoke-Logged 'bun' @('install')) -ne 0) { throw 'bun install failed.' }
    }
    $buildArgs = @('scripts/build-with-builder.js', 'x64', '--win', '--x64')
    if (-not $RebuildNative) { $buildArgs += '--skip-native' }
    Write-Log "Building (node $($buildArgs -join ' '))..."
    $buildStart = Get-Date
    $buildExit = Invoke-Logged 'node' $buildArgs
    if ($buildExit -ne 0) { throw "Build failed (exit $buildExit); your installed AionUi is unchanged." }
    if (-not (Test-Path $installer) -or (Get-Item $installer).LastWriteTime -lt $buildStart) {
      throw "The build finished but $installer was not produced."
    }
    Write-Log "Built $installer in $([int]((Get-Date) - $buildStart).TotalMinutes) min"
  } elseif (-not (Test-Path $installer)) {
    throw "No installer at $installer; run without -SkipBuild."
  }

  if (Get-AppProcesses $installDir) {
    Write-Log 'Waiting for AionUi to quit (including the tray icon)...'
    Show-Notice "The AionUi update is ready.`n`nQuit AionUi (including the tray icon) and it installs automatically, then AionUi starts again. Your data is kept."
    $deadline = (Get-Date).AddHours(23)
    while (Get-AppProcesses $installDir) {
      if ((Get-Date) -gt $deadline) { throw 'AionUi was not closed within a day; run again with -SkipBuild to install.' }
      Start-Sleep -Seconds 3
    }
    Start-Sleep -Seconds 2
  }

  $asar = Join-Path $installDir 'resources\app.asar'
  $before = if (Test-Path $asar) { (Get-Item $asar).LastWriteTime } else { [datetime]::MinValue }
  Write-Log 'Installing...'
  $proc = Start-Process -FilePath $installer -ArgumentList @('/S', '/currentuser', "/D=$installDir") -Wait -PassThru
  if ($proc.ExitCode -ne 0) { throw "The installer exited with code $($proc.ExitCode)." }
  if (-not (Test-Path $asar) -or (Get-Item $asar).LastWriteTime -le $before) {
    throw "The installer finished but $asar was not updated."
  }
  Write-Log "Installed AionUi $version into $installDir"

  if (-not $NoRelaunch) {
    Start-Process -FilePath (Join-Path $installDir 'AionUi.exe')
    Write-Log 'Started AionUi'
  }
  Write-Log 'Update complete.'
} catch {
  $exitCode = 1
  Write-Log "FAILED: $($_.Exception.Message)"
  if ($Detached) { Show-Notice "AionUi update failed:`n$($_.Exception.Message)`n`nDetails: $LogFile" 16 }
} finally {
  if ($Detached) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue }
}
exit $exitCode

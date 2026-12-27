<#
.SYNOPSIS
  Keep the installed AionUi up to date with this fork (Windows).

.DESCRIPTION
  Automatic updates (set up once):
    powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -EnableAutoUpdate

  A background task then checks at sign-in and every 6 hours: it merges
  upstream AionUi into the fork branch, and when there are new commits it
  builds an installer and stages it in %LOCALAPPDATA%\AionUi-updates. AionUi
  notices the staged build, tells you, and installs it when you close it or
  reopen it ("Restart now" in the sidebar installs at once). If upstream
  changes conflict with the fork, nothing is built and AionUi shows that the
  update needs attention. The check skips while the repo has uncommitted
  changes or dev mode runs, and tries again later. Log:
  %LOCALAPPDATA%\AionUi-updates\check.log.

  Manual update (no background task needed):
    1. Optionally merges upstream (-SyncUpstream), then builds the installer.
    2. Waits for you to quit AionUi, installs silently into the existing
       install folder, checks the new files landed and starts AionUi again.
    It runs as a one-time scheduled task so it survives AionUi or the terminal
    closing. Log: %TEMP%\aionui-update.log.

  The candidate Core checks migrations on a temporary SQLite backup before
  handoff and again before installation. Only program files are replaced.
  The first upgrade from a build without team-check protection is manual.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -EnableAutoUpdate
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -DisableAutoUpdate
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1                 # update now
  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1 -SkipBuild      # verify and install a paired out\ build
#>
[CmdletBinding()]
param(
  # Turn on the background check (at sign-in and every 6 hours) and run it once now.
  [switch]$EnableAutoUpdate,
  # Remove the background check.
  [switch]$DisableAutoUpdate,
  # Internal: one background check (merge upstream, build and stage when there is something new).
  [switch]$Stage,
  # Manual update: merge upstream AionUi before building; stops if the merge needs you.
  [switch]$SyncUpstream,
  # Manual update: install the installer already in out\ instead of building.
  [switch]$SkipBuild,
  # Rebuild native modules (only needed when native dependencies changed).
  [switch]$RebuildNative,
  # Backwards compatible. Every local build now asks Cargo to refresh Core.
  [switch]$RebuildAionCore,
  # Optional path to a local AionCore checkout (defaults to sibling ..\AionCore if present).
  [string]$AionCoreDir = '',
  # Manual update: do not start AionUi after installing.
  [switch]$NoRelaunch,
  # Manual update: run in this window instead of a scheduled task (the window must stay open).
  [switch]$Foreground,
  # Internal: set when the scheduled task runs a manual update.
  [switch]$Detached
)

$ErrorActionPreference = 'Stop'
$TaskName = 'AionUi-Update'
$CheckTaskName = 'AionUi-Update-Check'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$UpdatesDir = Join-Path $env:LOCALAPPDATA 'AionUi-updates'
. (Join-Path $PSScriptRoot 'forkUpdate\updateGuard.ps1')
$PackagedCore = Join-Path $RepoRoot 'out\win-unpacked\resources\bundled-aioncore\win32-x64\aioncore.exe'
$Probe = Join-Path $PSScriptRoot 'forkUpdate\checkDatabase.cjs'
$LogFile = if ($Stage) { Join-Path $UpdatesDir 'check.log' } else { Join-Path $env:TEMP 'aionui-update.log' }

# --- Helpers -----------------------------------------------------------------------

function Add-LogText([string]$Text) {
  # Logging must never stop an update: append with retries, sharing the file
  # with readers (an editor or `tail -f` holding it open), and give up quietly.
  for ($attempt = 0; $attempt -lt 5; $attempt++) {
    try {
      $stream = [IO.File]::Open($LogFile, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
      try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Text + [Environment]::NewLine)
        $stream.Write($bytes, 0, $bytes.Length)
      } finally {
        $stream.Dispose()
      }
      return
    } catch {
      Start-Sleep -Milliseconds 200
    }
  }
}

function Write-Log([string]$Message) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  try { New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LogFile) | Out-Null } catch {}
  Add-LogText $line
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
    & $File @Arguments 2>&1 | ForEach-Object { Add-LogText "$_" }
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Invoke-Git([string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & git @Arguments 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed: $($out -join ' ')" }
    return (($out -join "`n").Trim())
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Use-Node {
  # Prefer fnm's default Node; an old Node on PATH breaks the build tools.
  $fnmDefault = Join-Path $env:APPDATA 'fnm\aliases\default'
  if (Test-Path (Join-Path $fnmDefault 'node.exe')) { $env:Path = "$fnmDefault;$env:Path" }
  # Scheduled tasks may not inherit the interactive Bun path. Keep a portable
  # copy scoped to the updater, without altering the user's global PATH.
  if (-not (Get-Command bunx -ErrorAction SilentlyContinue)) {
    $tools = Join-Path $UpdatesDir 'tools'
    if (Test-Path -LiteralPath (Join-Path $tools 'bunx.exe')) { $env:Path = "$tools;$env:Path" }
  }
  $version = (& node --version) -replace '^v', ''
  if ([int]($version.Split('.')[0]) -lt 20) { throw "Node $version is too old; install Node 20+ (fnm default)." }
  Write-Log "Using Node $version"
}

function Get-AppProcesses([string]$InstallDir) {
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) }
}

function Get-NowMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Write-JsonFile([string]$Path, $Value) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path) | Out-Null
  # UTF-8 without a byte-order mark, which Node's JSON.parse would choke on.
  [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
}

function Read-JsonFile([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  try { return (Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}

function Set-CheckStatus([string]$State, [string]$Message = '') {
  Write-JsonFile (Join-Path $UpdatesDir 'status.json') ([ordered]@{
      state         = $State
      message       = $Message
      checked_at_ms = (Get-NowMs)
    })
  if ($Message) { Write-Log "Status: $State ($Message)" } else { Write-Log "Status: $State" }
}

function Resolve-AionCoreDir {
  if ($AionCoreDir) { return (Resolve-Path $AionCoreDir).Path }
  if ($env:AIONCORE_DIR -and (Test-Path $env:AIONCORE_DIR)) { return (Resolve-Path $env:AIONCORE_DIR).Path }
  $sibling = Join-Path (Split-Path -Parent $RepoRoot) 'AionCore'
  if (Test-Path (Join-Path $sibling 'Cargo.toml')) { return $sibling }
  return $null
}

function Get-LocalAionCoreCommit([string]$CoreDir) {
  if (-not $CoreDir) { return '' }
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & git -C $CoreDir rev-parse HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) { return "$out".Trim() }
    return ''
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Sync-LocalAionCore([string]$CoreDir) {
  if (-not $CoreDir) { return '' }
  $coreCommit = Get-LocalAionCoreCommit $CoreDir
  $releaseBin = Join-Path $CoreDir 'target\release\aioncore.exe'
  # Cargo reuses current artifacts. The staging manifest alone cannot prove
  # that target\release still belongs to the same checkout.
  $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
  if (Test-Path $cargoBin) { $env:Path = "$cargoBin;$env:Path" }
  Write-Log "Building local AionCore in $CoreDir..."
  Push-Location $CoreDir
  try {
    $cargoExit = Invoke-Logged 'cargo' @('build', '--release', '-p', 'aionui-app', '--target-dir', (Join-Path $CoreDir 'target'))
    if ($cargoExit -ne 0 -or -not (Test-Path -LiteralPath $releaseBin -PathType Leaf)) {
      throw "Local AionCore build failed (exit $cargoExit)."
    }
  } finally {
    Pop-Location
  }

  Write-Log "Copying local AionCore binary into bundled resources..."
  $copyExit = Invoke-Logged 'node' @('scripts/use-local-aioncore.js', '--aioncore-dir', $CoreDir)
  if ($copyExit -ne 0) { throw "Failed to stage local AionCore binary (exit $copyExit)." }
  return $coreCommit
}

function Invoke-Build {
  # Build the Windows x64 installer from the working tree; return its path.
  if ((Invoke-Logged 'node' @('scripts/ensure-cswap.mjs')) -ne 0) {
    throw 'claude-swap (cswap) is required but could not be installed; your installed AionUi is unchanged.'
  }
  $coreDir = Resolve-AionCoreDir
  if ($coreDir) {
    Sync-LocalAionCore $coreDir | Out-Null
  }
  $version = (Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json).version
  $installer = Join-Path $RepoRoot "out\AionUi-$version-win-x64.exe"
  # A Core-only update must refresh the build identity compiled into Electron.
  $buildArgs = @('scripts/build-with-builder.js', 'x64', '--win', '--x64', '--force')
  if (-not $RebuildNative) { $buildArgs += '--skip-native' }
  Write-Log "Building (node $($buildArgs -join ' '))..."
  $buildStart = Get-Date
  $buildExit = Invoke-Logged 'node' $buildArgs
  if ($buildExit -ne 0) { throw "Build failed (exit $buildExit); your installed AionUi is unchanged." }
  if (-not (Test-Path $installer) -or (Get-Item $installer).LastWriteTime -lt $buildStart) {
    throw "The build finished but $installer was not produced."
  }
  Write-Log "Built $installer in $([int]((Get-Date) - $buildStart).TotalMinutes) min"
  return $installer
}

function Test-DevModeRunning {
  # Dev mode builds into the same out\ folder a release build replaces.
  $pattern = [regex]::Escape($RepoRoot)
  [bool](Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match $pattern })
}

# --- Background check: merge, build and stage --------------------------------------

function Invoke-Stage {
  if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 2MB) { Remove-Item $LogFile -Force }
  Write-Log '--- Checking for AionUi updates'
  Set-Location $RepoRoot

  # Older desktops skip the lock and final database check. Check eligibility
  # before fetching or merging anything into the user's working tree.
  $installed = Read-JsonFile (Join-Path $UpdatesDir 'installed.json')
  if ($installed.guarded_updates -isnot [bool] -or -not $installed.guarded_updates) {
    Set-CheckStatus 'failed' 'Use scripts\update-app.ps1 once manually after checks finish to enable guarded updates.'
    return
  }
  $branch = Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')
  if ($branch -eq 'HEAD' -or $branch -eq 'main') { Set-CheckStatus 'skipped' "The repo is on $branch, not the fork branch"; return }
  if (Invoke-Git @('status', '--porcelain', '--untracked-files=no')) {
    Set-CheckStatus 'skipped' 'The repo has uncommitted changes; checking again later'
    return
  }
  if (Test-DevModeRunning) { Set-CheckStatus 'skipped' 'Dev mode is running; checking again later'; return }
  $manual = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($manual -and $manual.State -eq 'Running') {
    Set-CheckStatus 'skipped' 'A manual update is running; checking again later'
    return
  }

  Use-Node
  try { Invoke-Git @('remote', 'get-url', 'upstream') | Out-Null } catch {
    Invoke-Git @('remote', 'add', 'upstream', 'https://github.com/iOfficeAI/AionUi.git') | Out-Null
  }
  Invoke-Git @('fetch', 'upstream', '--tags', '--prune') | Out-Null
  $before = Invoke-Git @('rev-parse', 'HEAD')
  $incoming = [int](Invoke-Git @('rev-list', '--count', 'HEAD..upstream/main'))
  if ($incoming -gt 0) {
    Write-Log "$incoming new upstream commit(s); merging"
    Set-CheckStatus 'building' 'Merging upstream'
    if ((Invoke-Logged 'node' @('scripts/sync-upstream.mjs')) -ne 0) {
      if (Test-Path (Join-Path $RepoRoot '.git\MERGE_HEAD')) { Invoke-Git @('merge', '--abort') | Out-Null }
      Set-CheckStatus 'conflict' "Upstream changes conflict with your fork. Merge them by hand: node scripts/sync-upstream.mjs in $RepoRoot"
      return
    }
    $changed = Invoke-Git @('diff', '--name-only', $before, 'HEAD')
    if ($changed -match '(^|/)(package\.json|bun\.lock)(\s|$)') {
      Write-Log 'Dependencies changed; running bun install'
      if ((Invoke-Logged 'bun' @('install')) -ne 0) { throw 'bun install failed after merging upstream' }
    }
  }

  $head = Invoke-Git @('rev-parse', 'HEAD')
  $coreDir = Resolve-AionCoreDir
  $coreCommit = Get-LocalAionCoreCommit $coreDir
  $buildId = if ($coreCommit) { "$head+core:$($coreCommit.Substring(0, [Math]::Min(12, $coreCommit.Length)))" } else { $head }
  $staged = Read-JsonFile (Join-Path $UpdatesDir 'staged.json')
  if ($installed -and $installed.commit -eq $buildId) { Set-CheckStatus 'up-to-date'; return }
  if ($staged -and $staged.commit -eq $buildId -and $staged.preflight -and $staged.installer) {
    try {
      $verified = Open-UpdatePayload $staged.installer "$($staged.installer).core.exe" "$($staged.installer).check.cjs" $staged.preflight
      foreach ($file in $verified) { $file.Dispose() }
      Set-CheckStatus 'staged'
      return
    } catch {
      Write-Log 'Staged files no longer match the build. Rebuilding the candidate.'
    }
  }

  Set-CheckStatus 'building' "Building $($head.Substring(0, 7))"
  $env:AIONUI_BUILD_COMMIT = $buildId
  $built = Invoke-Build
  $preflight = Get-UpdatePreflight $built
  $target = Join-Path $UpdatesDir "AionUi-$($preflight.installer.Substring(0, 24)).exe"
  $payload = Open-UpdatePayload $built $PackagedCore $Probe $preflight
  try {
    Confirm-UpdateDatabase $PackagedCore $Probe $preflight
    Copy-Item -LiteralPath $built -Destination $target -Force
    Copy-Item -LiteralPath $PackagedCore -Destination "$target.core.exe" -Force
    Copy-Item -LiteralPath $Probe -Destination "$target.check.cjs" -Force
  } finally {
    foreach ($file in $payload) { $file.Dispose() }
  }

  $range = $null
  $installedUiCommit = if ($installed -and $installed.commit) { ($installed.commit -split '\+core:')[0] } else { $null }
  if ($installedUiCommit) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & git merge-base --is-ancestor $installedUiCommit $head 2>$null
    if ($LASTEXITCODE -eq 0) { $range = "$installedUiCommit..$head" }
    $ErrorActionPreference = $previous
  }
  $logArgs = @('log', '--no-merges', '--format=%s', '-n', '30')
  if ($range) { $logArgs += $range } else { $logArgs += @('-n', '10', $head) }
  $changes = @((Invoke-Git $logArgs) -split "`n" | Where-Object { $_ })

  Write-JsonFile (Join-Path $UpdatesDir 'staged.json') ([ordered]@{
      commit      = $buildId
      built_at_ms = (Get-NowMs)
      installer   = $target
      preflight   = $preflight
      changes     = $changes
    })
  Set-CheckStatus 'staged' "Staged $($head.Substring(0, 7)) with $($changes.Count) change(s)"
}

if ($Stage) {
  try {
    Invoke-Stage
    exit 0
  } catch {
    Write-Log "FAILED: $($_.Exception.Message)"
    try { Set-CheckStatus 'failed' "The background update check failed: $($_.Exception.Message) (see $LogFile)" } catch {}
    exit 1
  }
}

# --- Turn the background check on or off -------------------------------------------

if ($DisableAutoUpdate) {
  Unregister-ScheduledTask -TaskName $CheckTaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Automatic AionUi updates are off.'
  exit 0
}

if ($EnableAutoUpdate) {
  $arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Stage"
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $RepoRoot
  $atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $atLogon.Delay = 'PT3M'
  $every6h = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Hours 6) -RepetitionDuration (New-TimeSpan -Days 3650)
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $CheckTaskName -Action $action -Trigger @($atLogon, $every6h) `
    -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $CheckTaskName
  Write-Host 'Automatic AionUi updates are on: checking at sign-in and every 6 hours (first check running now).'
  Write-Host "Log: $(Join-Path $UpdatesDir 'check.log')"
  exit 0
}

# --- Manual update: hand off to a scheduled task -----------------------------------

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
  if ($RebuildAionCore) { $forward += '-RebuildAionCore' }
  if ($AionCoreDir) { $forward += @('-AionCoreDir', "`"$AionCoreDir`"") }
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

# --- Manual update itself ----------------------------------------------------------

$exitCode = 0
try {
  Set-Location $RepoRoot
  $installDir = Get-InstallDir
  Write-Log "Repo: $RepoRoot"
  Write-Log "Install folder: $installDir"
  if (-not [string]::IsNullOrWhiteSpace($env:AIONUI_BACKEND_BIN)) {
    throw 'Unset AIONUI_BACKEND_BIN so AionUi will use the Core tested by this update.'
  }
  $version = (Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json).version
  $installer = Join-Path $RepoRoot "out\AionUi-$version-win-x64.exe"

  Use-Node
  if (-not $SkipBuild) {
    if ($SyncUpstream) {
      Write-Log 'Merging upstream...'
      if ((Invoke-Logged 'node' @('scripts/sync-upstream.mjs')) -ne 0) { throw 'Upstream sync needs attention (see the log); nothing was built or installed.' }
      Write-Log 'Installing dependencies...'
      if ((Invoke-Logged 'bun' @('install')) -ne 0) { throw 'bun install failed.' }
    }
    $installer = Invoke-Build
  } elseif (-not (Test-Path $installer)) {
    throw "No installer at $installer; run without -SkipBuild."
  }

  $preflight = Get-UpdatePreflight $installer
  $payload = Open-UpdatePayload $installer $PackagedCore $Probe $preflight
  Confirm-UpdateDatabase $PackagedCore $Probe $preflight
  $manualMarker = Open-ManualUpdateMarker $UpdatesDir
  if (Get-AppProcesses $installDir) {
    $ready = Open-TeamUpdateLock $UpdatesDir
    $ready.Dispose()
    Write-Log 'Waiting for AionUi to quit (including the tray icon)...'
    Show-Notice "The AionUi update is ready.`n`nWait for all team checks to finish, then quit AionUi (including the tray icon) to install."
    $deadline = (Get-Date).AddHours(23)
    while (Get-AppProcesses $installDir) {
      if ((Get-Date) -gt $deadline) { throw 'AionUi was not closed within a day; run again with -SkipBuild to install.' }
      Start-Sleep -Seconds 3
    }
    Start-Sleep -Seconds 2
  }

  $teamLock = Open-TeamUpdateLock $UpdatesDir
  Confirm-UpdateDatabase $PackagedCore $Probe $preflight
  if (Get-AppProcesses $installDir) { throw 'AionUi reopened. Installation deferred.' }
  $asar = Join-Path $installDir 'resources\app.asar'
  $before = if (Test-Path $asar) { (Get-Item $asar).LastWriteTime } else { [datetime]::MinValue }
  Write-Log 'Installing...'
  $proc = Start-Process -FilePath $installer -ArgumentList @('/S', '/currentuser', "/D=$installDir") -Wait -PassThru
  if ($proc.ExitCode -ne 0) { throw "The installer exited with code $($proc.ExitCode)." }
  if (-not (Test-Path $asar) -or (Get-Item $asar).LastWriteTime -le $before) {
    throw "The installer finished but $asar was not updated."
  }
  Write-Log "Installed AionUi $version into $installDir"

  $teamLock.Dispose()
  $teamLock = $null
  $manualMarker.Dispose()
  $manualMarker = $null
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
  if ($teamLock) { $teamLock.Dispose() }
  if ($manualMarker) { $manualMarker.Dispose() }
  foreach ($file in $payload) { $file.Dispose() }
  if ($Detached) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue }
}
exit $exitCode

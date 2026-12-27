# Shared by the Windows staging and manual update paths. An existing profile
# must pass the packaged binary's own offline migrations before any handoff.
function Get-UpdateProfile {
  Join-Path $env:APPDATA 'AionUi\aionui\aionui-backend.db'
}

function Get-UpdatePreflight([string]$Installer) {
  $pairPath = "$Installer.pair.json"
  if (-not (Test-Path -LiteralPath $pairPath -PathType Leaf)) {
    throw 'Missing installer and Core hashes. Rebuild the installer without -SkipBuild.'
  }
  $pair = Get-Content -LiteralPath $pairPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($pair.installer -notmatch '^[a-f0-9]{64}$' -or $pair.core -notmatch '^[a-f0-9]{64}$') {
    throw 'Invalid installer and Core hashes. Rebuild the installer.'
  }
  $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  & $node --no-warnings -e "if (typeof require('node:sqlite').backup !== 'function') process.exit(1)"
  if ($LASTEXITCODE -ne 0) { throw 'Node with SQLite backup support is required. Use Node 24 or newer.' }
  return [ordered]@{
    node = $node
    installer = $pair.installer
    core = $pair.core
    probe = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'checkDatabase.cjs')).Hash
  }
}

function Open-UpdatePayload([string]$Installer, [string]$Core, [string]$Probe, $Preflight) {
  # Keep the exact files open without write/delete sharing until they have
  # been copied or installed. Never rely on a version string or timestamp.
  $handles = [System.Collections.Generic.List[IO.FileStream]]::new()
  try {
    foreach ($item in @(@($Installer, $Preflight.installer), @($Core, $Preflight.core), @($Probe, $Preflight.probe))) {
      $file = [IO.File]::Open($item[0], 'Open', 'Read', 'Read')
      $handles.Add($file)
      if ((Get-FileHash -InputStream $file -Algorithm SHA256).Hash -ne $item[1]) {
        throw 'The installer, packaged Core or migration probe changed. Rebuild before installing.'
      }
    }
    return $handles.ToArray()
  } catch {
    foreach ($file in $handles) { $file.Dispose() }
    throw
  }
}

function Confirm-UpdateDatabase([string]$Core, [string]$Probe, $Preflight) {
  Write-Log 'Testing the candidate Core on an isolated SQLite backup...'
  $result = Invoke-Logged $Preflight.node @($Probe, $Core, (Get-UpdateProfile))
  if ($result -ne 0) { throw 'Database migration or integrity check failed. The installed application is unchanged.' }
  Write-Log 'Offline migration, integrity and history checks passed.'
}

function Open-TeamUpdateLock([string]$Directory) {
  # Core holds read handles denying writes from queueing through final reporting.
  # A writer also prevents a new check from starting during the handoff.
  [IO.Directory]::CreateDirectory($Directory) | Out-Null
  try {
    return [IO.File]::Open((Join-Path $Directory 'team-checks.lock'), 'OpenOrCreate', 'ReadWrite', 'Read')
  } catch {
    if (($_.Exception.GetBaseException().HResult -band 65535) -eq 32) {
      throw 'Team checks or another update are active. Retry after they finish.'
    }
    throw
  }
}

function Open-ManualUpdateMarker([string]$Directory) {
  [IO.Directory]::CreateDirectory($Directory) | Out-Null
  # A check can start after the notice. Tell the desktop to check again before
  # stopping Core without reserving the writer for the entire user wait.
  return [IO.FileStream]::new((Join-Path $Directory 'manual-update.pending'), [IO.FileMode]::CreateNew,
    [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite, 1, [IO.FileOptions]::DeleteOnClose)
}

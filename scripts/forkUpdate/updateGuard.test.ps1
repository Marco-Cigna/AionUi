# Run locally with powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\forkUpdate\updateGuard.test.ps1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'updateGuard.ps1')

function Assert-Blocked([scriptblock]$Action, [string]$Expected) {
  try { & $Action } catch {
    if ($_.Exception.Message -like "*$Expected*") { return }
    throw
  }
  throw "Expected the update to be blocked by $Expected"
}

$root = Join-Path ([IO.Path]::GetTempPath()) ("fork update " + [guid]::NewGuid())
$installer = Join-Path $root 'example.exe'
$binary = Join-Path $root 'candidate.exe'
$probe = Join-Path $PSScriptRoot 'checkDatabase.cjs'
[IO.Directory]::CreateDirectory($root) | Out-Null
try {
  [IO.File]::WriteAllText($installer, 'installer')
  [IO.File]::WriteAllText($binary, 'core')
  Assert-Blocked { Get-UpdatePreflight $installer } 'Missing installer'
  $pair = @{ installer = (Get-FileHash $installer).Hash; core = (Get-FileHash $binary).Hash }
  $pair | ConvertTo-Json | Set-Content -LiteralPath "$installer.pair.json" -Encoding UTF8
  $proof = Get-UpdatePreflight $installer
  $files = Open-UpdatePayload $installer $binary $probe $proof
  try {
    if ($files.Count -ne 3) { throw 'All three artifacts must remain pinned' }
    $locked = $false
    try { [IO.File]::WriteAllText($installer, 'changed') } catch [IO.IOException] { $locked = $true }
    if (-not $locked) { throw 'Installer was writable during handoff' }
  } finally {
    foreach ($file in $files) { $file.Dispose() }
  }
  [IO.File]::WriteAllText($binary, 'stale')
  Assert-Blocked { Open-UpdatePayload $installer $binary $probe $proof } 'changed'

  $marker = Open-ManualUpdateMarker $root
  $pending = Join-Path $root 'manual-update.pending'
  try {
    if (-not [IO.File]::Exists($pending)) { throw 'Missing pending marker' }
    $lockPath = Join-Path $root 'team-checks.lock'
    [IO.File]::WriteAllText($lockPath, '')
    $check = [IO.File]::Open($lockPath, 'Open', 'Read', 'Read')
    try { Assert-Blocked { Open-TeamUpdateLock $root } 'Team checks' } finally { $check.Dispose() }
    $update = Open-TeamUpdateLock $root
    try { Assert-Blocked { Open-TeamUpdateLock $root } 'another update' } finally { $update.Dispose() }
  } finally {
    $marker.Dispose()
  }
  if ([IO.File]::Exists($pending)) { throw 'Manual handoff left a stale marker' }
  Write-Output 'PASS: installer pairing, file replacement, stale Core, pending marker and check exclusion'
} finally {
  if ((Split-Path -Parent $root) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
      (Split-Path -Leaf $root) -match '^fork update [a-f0-9-]{36}$') {
    Remove-Item -LiteralPath $root -Recurse -Force
  }
}

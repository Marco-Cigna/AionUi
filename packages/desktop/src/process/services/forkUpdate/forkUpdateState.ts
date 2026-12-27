/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ForkUpdateSnapshot } from '@/common/update/forkUpdateTypes';

/**
 * Pure rules for fork updates, shared by the service and its tests. The files
 * live in the updates folder:
 *  - `staged.json`  written by `update-app.ps1 -Stage` when it built a new installer
 *  - `status.json`  the background check's last outcome
 *  - `installed.json` written by the app at startup (the build that runs)
 *  - `install-attempt.json` written by the app just before it runs an installer
 */

/** An install that has not finished in this long counts as failed. */
export const INSTALL_GRACE_MS = 4 * 60_000;

type Preflight = { installer: string; core: string; probe: string; node: string };
export type StagedFile = {
  commit: string;
  built_at_ms: number;
  installer: string;
  changes?: string[];
  preflight: Preflight;
};
export type StatusFile = { state: string; message?: string; checked_at_ms?: number };
export type AttemptFile = { commit: string; at_ms: number };

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Parse JSON written by PowerShell, which may start with a UTF-8 byte-order mark. */
export function parseJsonFile(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return undefined;
  }
}

export function toStaged(raw: unknown): StagedFile | undefined {
  if (!isObject(raw)) return undefined;
  const commit = asString(raw.commit);
  const builtAt = asNumber(raw.built_at_ms);
  const installer = asString(raw.installer);
  const proof = raw.preflight;
  if (!commit || builtAt === undefined || !installer || !isObject(proof)) return undefined;
  const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
  if (!digest(proof.installer) || !digest(proof.core) || !digest(proof.probe)) return undefined;
  const node = asString(proof.node);
  if (!node || !/^[a-z]:[\\/].*[\\/]node\.exe$/i.test(node)) return undefined;
  const preflight = { installer: proof.installer, core: proof.core, probe: proof.probe, node };
  const changes = Array.isArray(raw.changes) ? raw.changes.filter((c): c is string => typeof c === 'string') : [];
  return { commit, built_at_ms: builtAt, installer, changes, preflight };
}

export function toStatus(raw: unknown): StatusFile | undefined {
  if (!isObject(raw) || !asString(raw.state)) return undefined;
  return { state: raw.state as string, message: asString(raw.message), checked_at_ms: asNumber(raw.checked_at_ms) };
}

export function toAttempt(raw: unknown): AttemptFile | undefined {
  if (!isObject(raw)) return undefined;
  const commit = asString(raw.commit);
  const at = asNumber(raw.at_ms);
  return commit && at !== undefined ? { commit, at_ms: at } : undefined;
}

export type ResolveInput = {
  running: { commit: string; built_at_ms: number };
  staged?: StagedFile;
  stagedInstallerExists: boolean;
  status?: StatusFile;
  attempt?: AttemptFile;
  nowMs: number;
};

/**
 * What the app should offer. A staged build counts only when it is a different
 * commit, built after the running one (so an older staged build never replaces
 * a newer manual install), and its installer is still on disk.
 */
export function resolveForkUpdate(input: ResolveInput): ForkUpdateSnapshot {
  const { running, staged, status, attempt, nowMs } = input;
  const base: ForkUpdateSnapshot = {
    state: 'none',
    running_commit: running.commit,
    checked_at_ms: status?.checked_at_ms,
  };

  const offer =
    staged &&
    staged.commit !== running.commit &&
    staged.built_at_ms > running.built_at_ms &&
    input.stagedInstallerExists;
  if (offer && staged) {
    const stagedInfo = { commit: staged.commit, built_at_ms: staged.built_at_ms, changes: staged.changes ?? [] };
    if (attempt && attempt.commit === staged.commit) {
      // Still on the old build after an attempt: either it is running right now or it did not take.
      if (nowMs - attempt.at_ms < INSTALL_GRACE_MS) return { ...base, state: 'installing', staged: stagedInfo };
      return {
        ...base,
        state: 'failed',
        staged: stagedInfo,
        message: 'The update did not install. Try again, or see %TEMP%\\aionui-update-install.log.',
      };
    }
    return { ...base, state: 'ready', staged: stagedInfo };
  }

  if (status && (status.state === 'conflict' || status.state === 'failed')) {
    return { ...base, state: 'attention', message: status.message };
  }
  return base;
}

/** Quote a value for a single-quoted PowerShell string. */
const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** One-time scheduled task that runs the install helper. */
export const INSTALL_TASK_NAME = 'AionUi-Install-Update';

/**
 * PowerShell that waits for AionUi to exit, installs the staged build silently
 * into the current install folder and optionally starts AionUi again. It runs
 * from a scheduled task (see `buildTaskLaunchScript`) so it outlives the app,
 * and removes that task when done.
 */
export function buildInstallScript(opts: {
  appPid: number;
  labels?: { installing: string; failed: string; opening: string; launchFailed: string };
  installDir: string;
  installer: string;
  preflight: Preflight;
  updateDir: string;
  attemptAt: number;
  profileDb: string;
  relaunch: boolean;
  logFile: string;
  /** Scheduled task to remove at the end, when the helper runs from one. */
  taskName?: string;
}): string {
  const dir = psQuote(opts.installDir);
  const log = psQuote(opts.logFile);
  const labels = opts.labels;
  const core = opts.installer + '.core.exe';
  const probe = opts.installer + '.check.cjs';
  return [
    `$ErrorActionPreference = 'Stop'`,
    `function Log($m) { Add-Content -LiteralPath ${log} -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $m) -ErrorAction SilentlyContinue }`,
    `$window = $null`,
    `$pins = [System.Collections.Generic.List[IO.FileStream]]::new()`,
    `function Pin-File($file, $hash) {`,
    `  $stream = [IO.File]::Open($file, 'Open', 'Read', 'Read'); $pins.Add($stream)`,
    `  if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $hash) { throw 'Update files changed after staging' }`,
    `}`,
    `function Pause-Update { if ($window) { [Windows.Forms.Application]::DoEvents() }; Start-Sleep -Milliseconds 100 }`,
    `try {`,
    ...(labels
      ? [
          // The helper outlives Electron, so it owns the progress window.
          `try {`,
          `Add-Type -AssemblyName System.Windows.Forms`,
          `[Windows.Forms.Application]::EnableVisualStyles()`,
          `$window = New-Object Windows.Forms.Form -Property @{ Text = 'AionUi'; StartPosition = 'CenterScreen'; FormBorderStyle = 'FixedDialog'; ControlBox = $false; AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; Padding = '24,20,24,22' }`,
          `$panel = New-Object Windows.Forms.FlowLayoutPanel -Property @{ AutoSize = $true; FlowDirection = 'TopDown'; WrapContents = $false }`,
          `$title = New-Object Windows.Forms.Label -Property @{ AutoSize = $true; Text = ${psQuote(labels.installing)}; Font = (New-Object Drawing.Font('Segoe UI', 13)); Margin = '0,0,0,14' }`,
          `$bar = New-Object Windows.Forms.ProgressBar -Property @{ Width = 360; Height = 8; Style = 'Marquee'; MarqueeAnimationSpeed = 24 }`,
          `$panel.Controls.AddRange(@($title, $bar))`,
          `$window.Controls.Add($panel)`,
          `$window.Show(); $window.Refresh(); Log 'Progress window shown'`,
          `} catch { Log $_.Exception.Message; if ($window) { $window.Dispose(); $window = $null } }`,
        ]
      : []),
    `Log 'Waiting for AionUi to exit'`,
    `while (Get-Process -Id ${opts.appPid} -ErrorAction SilentlyContinue) { Pause-Update }`,
    `$deadline = (Get-Date).AddSeconds(60)`,
    `$prefix = ${dir}.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar`,
    `while (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }) {`,
    `if ((Get-Date) -gt $deadline) { throw 'AionUi is still running' }; Pause-Update`,
    `}`,
    // Core and Electron have exited. Reacquire the lock and check the final
    // committed WAL state, even when the installer was staged days earlier.
    `$pins.Add([IO.File]::Open((Join-Path ${psQuote(opts.updateDir)} 'team-checks.lock'), 'OpenOrCreate', 'ReadWrite', 'Read'))`,
    `Pin-File ${psQuote(opts.installer)} ${psQuote(opts.preflight.installer)}`,
    `Pin-File ${psQuote(core)} ${psQuote(opts.preflight.core)}`,
    `Pin-File ${psQuote(probe)} ${psQuote(opts.preflight.probe)}`,
    `Log 'Testing database migrations on an isolated backup'`,
    `& ${psQuote(opts.preflight.node)} ${psQuote(probe)} ${psQuote(core)} ${psQuote(opts.profileDb)}`,
    `if ($LASTEXITCODE -ne 0) { throw 'Database preflight failed. Installation canceled.' }`,
    `if (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }) { throw 'AionUi reopened during preflight' }`,
    `Log ('Installing ' + ${psQuote(opts.installer)})`,
    `$p = Start-Process -FilePath ${psQuote(opts.installer)} -ArgumentList @('/S', '/currentuser', ('/D=' + ${dir})) -PassThru`,
    `while (!$p.HasExited) { Pause-Update }`,
    `$p.WaitForExit(); Log ('Installer exit code ' + $p.ExitCode)`,
    `if ($p.ExitCode -ne 0) { throw 'Installer failed' }`,
    `foreach ($file in $pins) { $file.Dispose() }; $pins.Clear()`,
    ...(opts.relaunch
      ? [
          `$reopening = $true`,
          ...(labels ? [`if ($window) { $title.Text = ${psQuote(labels.opening)}; $window.Refresh() }`] : []),
          `$desktop = Start-Process -FilePath (Join-Path ${dir} 'AionUi.exe') -PassThru; Log 'Started AionUi'`,
          // Let the desktop splash take over only after Windows sees its window.
          `$deadline = (Get-Date).AddSeconds(120)`,
          `while ($window) {`,
          `  $desktop.Refresh()`,
          `  if ($desktop.HasExited) { throw 'AionUi exited before showing a window' }`,
          `  if ($desktop.MainWindowHandle -ne [IntPtr]::Zero) { Log 'AionUi window visible'; break }`,
          `  if ((Get-Date) -gt $deadline) { throw 'Timed out waiting for the AionUi window' }`,
          `  Pause-Update`,
          `}`,
        ]
      : [`Log 'Done'`]),
    `} catch {`,
    `Log $_.Exception.Message`,
    // A completed failure must not look like an in-progress install on reopen.
    `try {`,
    `  $marker = Join-Path ${psQuote(opts.updateDir)} 'install-attempt.json'`,
    `  $attempt = Get-Content -LiteralPath $marker -Raw -Encoding UTF8 | ConvertFrom-Json`,
    `  if ($attempt.at_ms -eq ${opts.attemptAt}) { $attempt.at_ms = 0; $attempt | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8 }`,
    `} catch { Log 'Could not mark this attempt as failed' }`,
    ...(labels
      ? [
          `if ($window) { $title.Text = if ($reopening) { ${psQuote(labels.launchFailed)} } else { ${psQuote(labels.failed)} }; $bar.Hide(); $window.ControlBox = $true; $window.Refresh(); for ($i=0; $i -lt 80 -and $window.Visible; $i++) { Pause-Update } }`,
        ]
      : []),
    `exit 1`,
    `} finally {`,
    `foreach ($file in $pins) { $file.Dispose() }`,
    `if ($window) { $window.Dispose() }`,
    ...(opts.taskName
      ? [`& (Join-Path $env:SystemRoot 'System32\\schtasks.exe') /Delete /TN ${psQuote(opts.taskName)} /F | Out-Null`]
      : []),
    `}`,
  ].join('\n');
}

/**
 * PowerShell that registers and starts a one-time scheduled task running the
 * helper script file in the user's desktop session. A task is the reliable way
 * to outlive the app: a process it spawns stays in its process tree, and a
 * detached PowerShell does not start at all in some environments.
 */
export function buildTaskLaunchScript(opts: { taskName: string; helperPath: string }): string {
  const args = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${opts.helperPath.replace(/"/g, '')}"`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psQuote(args)}`,
    `$principal = New-ScheduledTaskPrincipal -UserId ($env:USERDOMAIN + '\\' + $env:USERNAME) -LogonType Interactive -RunLevel Limited`,
    `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)`,
    `Register-ScheduledTask -TaskName ${psQuote(opts.taskName)} -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
    `Start-ScheduledTask -TaskName ${psQuote(opts.taskName)}`,
  ].join('\n');
}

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

export type StagedFile = { commit: string; built_at_ms: number; installer: string; changes?: string[] };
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
  if (!commit || builtAt === undefined || !installer) return undefined;
  const changes = Array.isArray(raw.changes) ? raw.changes.filter((c): c is string => typeof c === 'string') : [];
  return { commit, built_at_ms: builtAt, installer, changes };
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
  installDir: string;
  installer: string;
  relaunch: boolean;
  logFile: string;
  /** Scheduled task to remove at the end, when the helper runs from one. */
  taskName?: string;
}): string {
  const dir = psQuote(opts.installDir);
  const log = psQuote(opts.logFile);
  return [
    `$ErrorActionPreference = 'Continue'`,
    `function Log($m) { Add-Content -Path ${log} -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $m) }`,
    `Log 'Waiting for AionUi to exit'`,
    `while (Get-Process -Id ${opts.appPid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }`,
    // Helper processes (the backend, agents) can outlive the window briefly.
    `$deadline = (Get-Date).AddSeconds(60)`,
    `while ((Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith(${dir}, [StringComparison]::OrdinalIgnoreCase) }) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }`,
    `Log ('Installing ' + ${psQuote(opts.installer)})`,
    `$p = Start-Process -FilePath ${psQuote(opts.installer)} -ArgumentList @('/S', '/currentuser', ('/D=' + ${dir})) -Wait -PassThru`,
    `Log ('Installer exit code ' + $p.ExitCode)`,
    opts.relaunch ? `Start-Process -FilePath (Join-Path ${dir} 'AionUi.exe'); Log 'Started AionUi'` : `Log 'Done'`,
    ...(opts.taskName
      ? [`Unregister-ScheduledTask -TaskName ${psQuote(opts.taskName)} -Confirm:$false -ErrorAction SilentlyContinue`]
      : []),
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

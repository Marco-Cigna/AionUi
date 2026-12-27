/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, promises as fs, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, Notification } from 'electron';

import i18n from '@process/services/i18n';
import { resolveBinaryPath } from '@process/backend/binaryResolver';
import { ipcBridge } from '@/common';
import type { ForkUpdateRestartResult, ForkUpdateSnapshot } from '@/common/update/forkUpdateTypes';
import { createForkUpdateLock } from './forkUpdateLock';
import {
  buildInstallScript,
  buildTaskLaunchScript,
  INSTALL_TASK_NAME,
  parseJsonFile,
  resolveForkUpdate,
  toAttempt,
  toStaged,
  toStatus,
  type StagedFile,
} from './forkUpdateState';

/**
 * Fork updates for packaged Windows builds: announce a staged build and install
 * it when AionUi closes (or right away when it is reopened with one waiting).
 * See `scripts/update-app.ps1 -Stage` for the producer side.
 */

const POLL_MS = 2 * 60_000;

/** A newer desktop can be paired with an older or overridden Core. */
async function supportsGuardedUpdates(): Promise<boolean> {
  if (process.env.AIONUI_BACKEND_BIN?.trim()) return false;
  try {
    const runtime = resolveBinaryPath();
    const output = await new Promise<string>((resolve, reject) => {
      execFile(runtime, ['capabilities'], { windowsHide: true, timeout: 10_000, encoding: 'utf8' }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
    const info = JSON.parse(output) as { success?: boolean; data?: { team_check_update_lock?: boolean } };
    return info.success === true && info.data?.team_check_update_lock === true;
  } catch {
    return false;
  }
}

const updatesDir = (): string =>
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'AionUi-updates');

async function readJson(file: string): Promise<unknown> {
  try {
    return parseJsonFile(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2));
}

/** Build identity stamped by electron.vite.config.ts; absent in dev and upstream builds. */
function runningBuild(): { commit: string; built_at_ms: number } | null {
  const commit = process.env.AIONUI_BUILD_COMMIT;
  const builtAt = Number(process.env.AIONUI_BUILD_TIME);
  return commit && Number.isFinite(builtAt) && builtAt > 0 ? { commit, built_at_ms: builtAt } : null;
}

export function initForkUpdates(): void {
  const running = runningBuild();
  const enabled = process.platform === 'win32' && app.isPackaged && Boolean(process.env.AIONUI_FORK_BUILD) && running;

  if (!enabled || !running) {
    ipcBridge.forkUpdate.get.provider(async () => ({ state: 'none' }) satisfies ForkUpdateSnapshot);
    ipcBridge.forkUpdate.restartToInstall.provider(
      async () => ({ ok: false, error: 'Fork updates run in installed Windows builds only' }) as ForkUpdateRestartResult
    );
    return;
  }

  const dir = updatesDir();
  const guarded = supportsGuardedUpdates();
  const files = {
    staged: path.join(dir, 'staged.json'),
    status: path.join(dir, 'status.json'),
    installed: path.join(dir, 'installed.json'),
    attempt: path.join(dir, 'install-attempt.json'),
    manual: path.join(dir, 'manual-update.pending'),
  };
  const installDir = path.dirname(process.execPath);
  const installLog = path.join(os.tmpdir(), 'aionui-update-install.log');
  let staged: StagedFile | undefined;
  let snapshot: ForkUpdateSnapshot = { state: 'none', running_commit: running.commit };
  let notifiedCommit: string | null = null;
  let installerLaunched = false;
  const lock = createForkUpdateLock(
    dir,
    () => snapshot.state === 'ready' || snapshot.state === 'installing' || existsSync(files.manual),
    (busy) => {
      if (Notification.isSupported()) {
        new Notification({
          title: i18n.t('update.fork.attentionTitle'),
          body: busy ? i18n.t('team.agentActions.disabled.busy') : i18n.t('update.errors.prepareInstallFailed'),
        }).show();
      }
    }
  );
  app.on('quit', lock.release);

  const refresh = async (): Promise<ForkUpdateSnapshot> => {
    // Publish the pair together so a synchronous quit cannot pick a different
    // installer while its offer and attempt state are still being read.
    const [offer, attempt, status, supported] = await Promise.all([
      readJson(files.staged),
      readJson(files.attempt),
      readJson(files.status),
      guarded,
    ]);
    staged = supported ? toStaged(offer) : undefined;
    snapshot = resolveForkUpdate({
      running,
      staged,
      stagedInstallerExists: staged ? existsSync(staged.installer) : false,
      status: toStatus(status),
      attempt: toAttempt(attempt),
      nowMs: Date.now(),
    });
    // The staged build is the one running now: the update landed, clean up.
    if (staged && staged.commit === running.commit) {
      const installer = staged.installer;
      const artifacts = [installer, `${installer}.core.exe`, `${installer}.check.cjs`];
      await Promise.all(artifacts.map((file) => fs.rm(file, { force: true }).catch(() => {})));
      await fs.rm(files.staged, { force: true }).catch(() => {});
      await fs.rm(files.attempt, { force: true }).catch(() => {});
      staged = undefined;
    }
    if (snapshot.state === 'ready' && snapshot.staged && notifiedCommit !== snapshot.staged.commit) {
      notifiedCommit = snapshot.staged.commit;
      if (Notification.isSupported()) {
        new Notification({
          title: 'AionUi update ready',
          body: 'It installs when you close AionUi, or choose Restart now in the sidebar.',
        }).show();
      }
    }
    return snapshot;
  };

  /**
   * Start the installer helper from a one-time scheduled task; it waits for
   * this process to exit. Synchronous so it completes inside `will-quit`,
   * which cannot await.
   */
  const launchInstaller = (relaunch: boolean, retry = false): boolean => {
    const eligible = snapshot.state === 'ready' || (retry && snapshot.state === 'failed');
    if (installerLaunched || !staged || !eligible || existsSync(files.manual) || !lock.reserve()) return false;
    let marked = false;
    try {
      const attemptAt = Date.now();
      writeFileSync(files.attempt, JSON.stringify({ commit: staged.commit, at_ms: attemptAt }));
      marked = true;
      const helperPath = path.join(dir, 'install-update.ps1');
      const helper = buildInstallScript({
        appPid: process.pid,
        labels: {
          installing: i18n.t('update.fork.installingTitle'),
          failed: i18n.t('update.fork.failedTitle'),
          opening: i18n.t('update.startup.starting'),
          launchFailed: i18n.t('update.startup.launchFailed'),
        },
        installDir,
        installer: staged.installer,
        preflight: staged.preflight,
        attemptAt,
        updateDir: dir,
        profileDb: path.join(app.getPath('userData'), 'aionui', 'aionui-backend.db'),
        relaunch,
        logFile: installLog,
        taskName: INSTALL_TASK_NAME,
      });
      const launch = buildTaskLaunchScript({ taskName: INSTALL_TASK_NAME, helperPath });
      // A byte-order mark makes Windows PowerShell read non-ASCII paths as UTF-8.
      writeFileSync(helperPath, `﻿${helper}`, 'utf8');
      const result = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          Buffer.from(launch, 'utf16le').toString('base64'),
        ],
        { windowsHide: true, timeout: 20_000 }
      );
      if (result.status !== 0) throw new Error(`task registration exited ${result.status}`);
    } catch {
      lock.release();
      if (marked) rmSync(files.attempt, { force: true });
      return false;
    }
    installerLaunched = true;
    return true;
  };

  ipcBridge.forkUpdate.get.provider(() => refresh());
  ipcBridge.forkUpdate.restartToInstall.provider(async (): Promise<ForkUpdateRestartResult> => {
    await refresh();
    // A retry replaces the failed attempt only after we have the lock.
    if (!launchInstaller(true, true)) return { ok: false, error: i18n.t('update.errors.prepareInstallFailed') };
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  });

  // Install on close: the next time AionUi opens it is the new build.
  app.on('will-quit', () => {
    // Never act on an offer that appeared after Core shutdown began.
    if (snapshot.state === 'ready' && lock.held()) launchInstaller(false);
  });

  void (async () => {
    await app.whenReady();
    await writeJson(files.installed, {
      commit: running.commit,
      built_at_ms: running.built_at_ms,
      version: app.getVersion(),
      exe: process.execPath,
      guarded_updates: await guarded,
      at_ms: Date.now(),
    }).catch(() => {});
    await refresh();
    // Reopened with an update waiting (staged while AionUi was closed): install it now and come back.
    if (snapshot.state === 'ready' && launchInstaller(true)) {
      setTimeout(() => app.quit(), 1500);
      if (Notification.isSupported()) {
        new Notification({ title: 'Updating AionUi', body: 'AionUi reopens in a moment with the new version.' }).show();
      }
      return;
    }
    // A reopen while the installer still runs: let it finish.
    if (snapshot.state === 'installing' && !existsSync(files.manual) && lock.reserve()) {
      setTimeout(() => app.quit(), 1500);
      if (Notification.isSupported()) {
        new Notification({ title: 'AionUi is updating', body: 'Open AionUi again in a moment.' }).show();
      }
      return;
    }
    setInterval(() => void refresh(), POLL_MS).unref?.();
  })();
}

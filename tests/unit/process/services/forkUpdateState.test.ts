/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  buildInstallScript,
  buildTaskLaunchScript,
  INSTALL_GRACE_MS,
  parseJsonFile,
  resolveForkUpdate,
  toAttempt,
  toStaged,
  toStatus,
} from '@process/services/forkUpdate/forkUpdateState';

const NOW = Date.UTC(2026, 10, 28, 2, 0, 0);
const running = { commit: 'aaa111', built_at_ms: NOW - 86_400_000 };
const preflight = {
  installer: 'a'.repeat(64),
  core: 'b'.repeat(64),
  probe: 'c'.repeat(64),
  node: 'C:\\test\\node.exe',
};
const staged = {
  preflight,
  commit: 'bbb222',
  built_at_ms: NOW - 3_600_000,
  installer: 'C:/x/AionUi-bbb222.exe',
  changes: ['feat: x'],
};

describe('fork update files', () => {
  it('parses PowerShell JSON with a byte-order mark and rejects incomplete files', () => {
    expect(parseJsonFile('\uFEFF{"commit":"c"}')).toEqual({ commit: 'c' });
    expect(parseJsonFile('nope')).toBeUndefined();
    expect(toStaged({ commit: 'c', built_at_ms: 1, installer: 'i', preflight, changes: ['a', 2] })).toEqual({
      preflight,
      commit: 'c',
      built_at_ms: 1,
      installer: 'i',
      changes: ['a'],
    });
    expect(toStaged({ commit: 'c' })).toBeUndefined();
    expect(toStatus({ state: 'conflict', message: 'm', checked_at_ms: 5 })).toEqual({
      state: 'conflict',
      message: 'm',
      checked_at_ms: 5,
    });
    expect(toAttempt({ commit: 'c', at_ms: 9 })).toEqual({ commit: 'c', at_ms: 9 });
  });

  it('rejects legacy offers and incomplete database preflight records', () => {
    expect(toStaged({ ...staged, preflight: undefined })).toBeUndefined();
    expect(toStaged({ ...staged, preflight: { ...preflight, core: 'bad' } })).toBeUndefined();
    expect(toStaged({ ...staged, preflight: { ...preflight, node: 'node' } })).toBeUndefined();
  });
});

describe('resolveForkUpdate', () => {
  const resolve = (overrides: Partial<Parameters<typeof resolveForkUpdate>[0]> = {}) =>
    resolveForkUpdate({ running, staged, stagedInstallerExists: true, nowMs: NOW, ...overrides });

  it('offers a newer staged build', () => {
    expect(resolve()).toMatchObject({
      state: 'ready',
      running_commit: 'aaa111',
      staged: { commit: 'bbb222', changes: ['feat: x'] },
    });
  });

  it('ignores the running build, an older build and a missing installer', () => {
    expect(resolve({ staged: { ...staged, commit: 'aaa111' } }).state).toBe('none');
    expect(resolve({ staged: { ...staged, built_at_ms: running.built_at_ms - 1 } }).state).toBe('none');
    expect(resolve({ stagedInstallerExists: false }).state).toBe('none');
  });

  it('reports a running install, then a failed one without retrying', () => {
    expect(resolve({ attempt: { commit: 'bbb222', at_ms: NOW - 60_000 } }).state).toBe('installing');
    const failed = resolve({ attempt: { commit: 'bbb222', at_ms: NOW - INSTALL_GRACE_MS - 1 } });
    expect(failed.state).toBe('failed');
    expect(failed.message).toBeTruthy();
    // An attempt for another build does not block this one.
    expect(resolve({ attempt: { commit: 'old', at_ms: NOW - 10 } }).state).toBe('ready');
  });

  it('surfaces a background check that needs attention', () => {
    const status = { state: 'conflict', message: 'Upstream changes conflict', checked_at_ms: NOW };
    expect(resolve({ staged: undefined, status })).toEqual({
      state: 'attention',
      running_commit: 'aaa111',
      message: 'Upstream changes conflict',
      checked_at_ms: NOW,
    });
    expect(resolve({ staged: undefined, status: { state: 'skipped', checked_at_ms: NOW } }).state).toBe('none');
  });
});

const describeWindows = process.platform === 'win32' ? describe : describe.skip;

function prepareTestPayload(installer: string, exitCode = 0) {
  const updateDir = path.dirname(installer);
  const profileDb = path.join(updateDir, 'profile.db');
  const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const core = installer + '.core.exe';
  const probe = installer + '.check.cjs';
  writeFileSync(core, 'candidate');
  writeFileSync(
    probe,
    `process.exit(process.argv[2] === ${JSON.stringify(core)} && process.argv[3] === ${JSON.stringify(profileDb)} ? ${exitCode} : 2)`
  );
  return {
    updateDir,
    attemptAt: NOW,
    profileDb,
    preflight: { installer: digest(installer), core: digest(core), probe: digest(probe), node: process.execPath },
  };
}

describeWindows('buildInstallScript', () => {
  it('shows localized progress outside Electron and checks for failure before restarting', () => {
    const script = buildInstallScript({
      appPid: 123,
      updateDir: 'update',
      attemptAt: NOW,
      profileDb: 'profile.db',
      preflight,
      installDir: 'App',
      installer: 'setup.exe',
      logFile: 'install.log',
      labels: { installing: "L'installation", failed: 'Failed', opening: 'Opening', launchFailed: 'Window missing' },
      relaunch: true,
    });
    expect(script).toContain("Text = 'L''installation'");
    expect(script).toContain('while (!$p.HasExited) { Pause-Update }');
    expect(script.indexOf('$window.Show()')).toBeLessThan(script.indexOf('Get-Process -Id 123'));
    expect(script).toContain('if ($p.ExitCode -ne 0)');
    expect(script.indexOf('if ($p.ExitCode -ne 0)')).toBeLessThan(script.indexOf("Log 'Started AionUi'"));
    expect(script).toContain('$window.Dispose()');
    expect(script).toContain('$desktop.MainWindowHandle -ne [IntPtr]::Zero');
    expect(script).toContain("$title.Text = 'Opening'");
    expect(script).toContain("if ($reopening) { 'Window missing' }");
    expect(script.indexOf("Log 'AionUi window visible'")).toBeLessThan(script.lastIndexOf('$window.Dispose()'));
  });

  it('waits for the app to exit, runs the installer silently into the install folder and logs it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "aionui-fork-update-'quote "));
    try {
      const installDir = path.join(dir, 'Install Dir');
      const record = path.join(dir, 'installer-args.txt');
      const logFile = path.join(dir, 'install.log');
      // Stand-in installer: records its arguments.
      const installer = path.join(dir, 'fake-installer.cmd');
      writeFileSync(installer, `@echo off\r\necho %* > "${record}"\r\n`);
      // Stand-in app: exits after a moment.
      const app = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 800']);
      const script = buildInstallScript({
        appPid: app.pid ?? 0,
        installDir,
        installer,
        relaunch: false,
        logFile,
        ...prepareTestPayload(installer),
      });

      const started = Date.now();
      const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { encoding: 'utf8', timeout: 30_000 }
      );
      expect(result.status).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(500);
      expect(existsSync(record)).toBe(true);
      expect(readFileSync(record, 'utf8').trim()).toBe(`/S /currentuser /D=${installDir}`);
      const log = readFileSync(logFile, 'utf8');
      expect(log).toContain('Installer exit code 0');
      expect(log).toContain('Done');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 40_000);

  it.each(['migration', 'installer', 'core', 'probe'])(
    'blocks the install on a %s failure',
    (failure) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'fork-preflight-'));
      try {
        const installer = path.join(dir, 'fake.cmd');
        const record = path.join(dir, 'unexpected.txt');
        const logFile = path.join(dir, 'update.log');
        writeFileSync(installer, `@echo off\r\necho called > "${record}"\r\n`);
        const options = prepareTestPayload(installer, failure === 'migration' ? 1 : 0);
        const marker = path.join(dir, 'install-attempt.json');
        writeFileSync(marker, JSON.stringify({ commit: 'new', at_ms: NOW }));
        if (failure === 'core') writeFileSync(installer + '.core.exe', 'changed');
        if (failure === 'installer') writeFileSync(installer, '@echo changed');
        if (failure === 'probe') writeFileSync(installer + '.check.cjs', 'process.exit(0)');
        const script = buildInstallScript({
          appPid: 2147483647,
          installDir: path.join(dir, 'app'),
          installer,
          logFile,
          relaunch: false,
          ...options,
        });
        const result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
          { windowsHide: true, timeout: 30_000 }
        );
        expect(result.status).toBe(1);
        expect(readFileSync(logFile, 'utf8')).toContain(
          failure === 'migration' ? 'Database preflight failed' : 'Update files changed'
        );
        expect(existsSync(record)).toBe(false);
        expect(toAttempt(parseJsonFile(readFileSync(marker, 'utf8')))?.at_ms).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    40_000
  );

  it('outlives the app when launched through a one-time scheduled task', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aionui-fork-task-'));
    const taskName = `AionUi-Install-Update-Test-${process.pid}`;
    try {
      const record = path.join(dir, 'installer-args.txt');
      const logFile = path.join(dir, 'install.log');
      const installer = path.join(dir, 'fake-installer.cmd');
      writeFileSync(installer, `@echo off\r\necho %* > "${record}"\r\n`);
      const helperPath = path.join(dir, 'install-update.ps1');
      // The "app": registers the task the way the service does, then exits at once.
      const appScript = path.join(dir, 'app.cjs');
      writeFileSync(
        appScript,
        [
          `const { spawnSync } = require('node:child_process');`,
          `const { writeFileSync } = require('node:fs');`,
          `const [helperPath, helper, launch] = JSON.parse(process.argv[2]);`,
          `writeFileSync(helperPath, '\\uFEFF' + helper.replace('__PID__', String(process.pid)), 'utf8');`,
          `const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(launch, 'utf16le').toString('base64')]);`,
          `process.exit(r.status === 0 ? 0 : 7);`,
        ].join('\n')
      );
      const helper = buildInstallScript({
        appPid: 0,
        ...prepareTestPayload(installer),
        installDir: path.join(dir, 'Install'),
        installer,
        relaunch: false,
        logFile,
        taskName,
      }).replace('Get-Process -Id 0 ', 'Get-Process -Id __PID__ ');
      const launch = buildTaskLaunchScript({ taskName, helperPath });

      const appRun = spawnSync(process.execPath, [appScript, JSON.stringify([helperPath, helper, launch])], {
        timeout: 30_000,
      });
      expect(appRun.status).toBe(0);

      const deadline = Date.now() + 30_000;
      while (!existsSync(record) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
      expect(existsSync(record)).toBe(true);
      expect(readFileSync(record, 'utf8')).toContain('/S /currentuser');
      // The helper removes its own task.
      const taskGone = Date.now() + 10_000;
      let exists = true;
      while (exists && Date.now() < taskGone) {
        exists = spawnSync('schtasks.exe', ['/Query', '/TN', taskName]).status === 0;
        if (exists) await new Promise((r) => setTimeout(r, 250));
      }
      expect(exists).toBe(false);
    } finally {
      spawnSync('schtasks.exe', ['/Delete', '/TN', taskName, '/F']);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});

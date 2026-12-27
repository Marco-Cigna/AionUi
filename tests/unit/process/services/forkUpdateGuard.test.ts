/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initForkUpdates } from '@process/services/forkUpdate/forkUpdateService';
import { installQuitCleanup } from '@process/startup/quitCleanup';

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(() => true),
  register: vi.fn(() => ({ status: 0 })),
  restart: vi.fn<(handler: () => Promise<{ ok: boolean }>) => void>(),
  get: vi.fn<(handler: () => Promise<{ state: string }>) => void>(),
  on: vi.fn<(event: string, handler: () => void) => void>(),
  quit: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    whenReady: async () => {},
    getVersion: () => '1',
    getPath: () => process.env.LOCALAPPDATA,
    on: mocks.on,
    quit: mocks.quit,
  },
  Notification: { isSupported: () => false },
}));
vi.mock('@/common', () => ({
  ipcBridge: { forkUpdate: { get: { provider: mocks.get }, restartToInstall: { provider: mocks.restart } } },
}));
vi.mock('@process/services/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@process/backend/binaryResolver', () => ({ resolveBinaryPath: () => 'fake-core.exe' }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: (_exe: string, _args: string[], _opts: unknown, done: (error: null, stdout: string) => void) =>
    done(null, JSON.stringify({ success: true, data: { team_check_update_lock: mocks.capabilities() } })),
  spawnSync: mocks.register,
}));

const emit = (event: string) => mocks.on.mock.calls.find(([name]) => event === name)?.[1]();

// A separate Windows process uses the same FileShare.Read contract as AionCore.
// Use a real handle, since the file's existence says nothing about a running check.
async function withReader(lock: string, verify: (acquired: boolean) => Promise<void>) {
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `try {
        $reader = [IO.File]::Open($env:TEST_LOCK, 'Open', 'Read', 'Read')
        [Console]::WriteLine('acquired')
        [Console]::ReadLine() | Out-Null
        $reader.Dispose()
      } catch {
        if (($_.Exception.GetBaseException().HResult -band 65535) -ne 32) { exit 1 }
        [Console]::WriteLine('busy')
      }`,
    ],
    { windowsHide: true, env: { ...process.env, TEST_LOCK: lock } }
  );
  const closed = once(child, 'close');
  try {
    const result = await Promise.race([once(child.stdout, 'data').then(([data]) => String(data).trim()), closed]);
    expect(['acquired', 'busy']).toContain(result);
    await verify(result === 'acquired');
  } finally {
    child.stdin.end();
    await closed;
  }
}

function quitHooks() {
  let beforeQuit!: (event: { preventDefault: () => void }) => void;
  const stopBackend = vi.fn(async () => {});
  const onQuitDeferred = vi.fn();
  installQuitCleanup({
    onBeforeQuit: (handler) => {
      beforeQuit = handler;
    },
    onQuitDeferred,
    quitApp: mocks.quit,
    setIsQuitting: vi.fn(),
    markExplicitQuit: vi.fn(),
    destroyTray: vi.fn(),
    disposeCronResumeListener: vi.fn(),
    stopBackend,
    destroyPetWindow: vi.fn(),
    logInfo: vi.fn(),
    logWarn: vi.fn(),
    logError: vi.fn(),
  });
  return { stopBackend, onQuitDeferred, request: () => beforeQuit({ preventDefault: vi.fn() }) };
}

describe.runIf(process.platform === 'win32')('fork update handoff', () => {
  let root: string;
  let dir: string;
  let lock: string;
  let attempt: string;
  let installer: string;
  const stage = (commit = 'new') => {
    writeFileSync(installer, '');
    const preflight = {
      installer: 'a'.repeat(64),
      core: 'b'.repeat(64),
      probe: 'c'.repeat(64),
      node: 'C:\\test\\node.exe',
    };
    const offer = { commit, installer, built_at_ms: 200, preflight };
    writeFileSync(path.join(dir, 'staged.json'), JSON.stringify(offer));
  };
  const boot = async () => {
    initForkUpdates();
    // Startup always schedules either a poll or a quit, after reading the offer.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearTimeout', 'clearInterval'] });
    root = mkdtempSync(path.join(os.tmpdir(), 'fork-update-'));
    vi.stubEnv('LOCALAPPDATA', root);
    vi.stubEnv('AIONUI_BACKEND_BIN', '');
    vi.stubEnv('AIONUI_FORK_BUILD', 'true');
    vi.stubEnv('AIONUI_BUILD_COMMIT', 'old');
    vi.stubEnv('AIONUI_BUILD_TIME', '100');
    dir = path.join(root, 'AionUi-updates');
    mkdirSync(dir);
    lock = path.join(dir, 'team-checks.lock');
    attempt = path.join(dir, 'install-attempt.json');
    installer = path.join(dir, 'AionUi-test.exe');
  });
  afterEach(() => {
    emit('quit');
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['legacy', 'override'])('does not auto-restart on a %s Core', async (variant) => {
    if (variant === 'legacy') mocks.capabilities.mockReturnValueOnce(false);
    else vi.stubEnv('AIONUI_BACKEND_BIN', 'other.exe');
    stage();
    await boot();
    expect(JSON.parse(readFileSync(path.join(dir, 'installed.json'), 'utf8')).guarded_updates).toBe(false);
    expect((await mocks.restart.mock.calls[0][0]()).ok).toBe(false);
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('defers startup, restart and quit while a check holds the lock, then accepts a retry', async () => {
    const hooks = quitHooks();
    stage();
    writeFileSync(lock, '');
    await withReader(lock, async (acquired) => {
      expect(acquired).toBe(true);
      await boot();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await mocks.restart.mock.calls[0][0]()).ok).toBe(false);
      hooks.request();
      expect(hooks.stopBackend).not.toHaveBeenCalled();
      expect(mocks.quit).not.toHaveBeenCalled();
      expect(mocks.register).not.toHaveBeenCalled();
      expect(existsSync(attempt)).toBe(false);
    });
    expect((await mocks.restart.mock.calls[0][0]()).ok).toBe(true);
    expect(mocks.register).toHaveBeenCalledTimes(1);
    await withReader(lock, async (acquired) => expect(acquired).toBe(false));
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.quit).toHaveBeenCalledOnce();
  });

  it('leaves an in-progress install alone when the check state cannot be read', async () => {
    stage();
    mkdirSync(lock);
    writeFileSync(attempt, JSON.stringify({ commit: 'new', at_ms: Date.now() }));
    await boot();
    await vi.advanceTimersByTimeAsync(2000);
    const hooks = quitHooks();
    hooks.request();
    expect(hooks.stopBackend).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('honors a manual updater that began waiting after startup and avoids a second installer', async () => {
    await boot();
    const hooks = quitHooks();
    writeFileSync(path.join(dir, 'manual-update.pending'), '');
    writeFileSync(lock, '');
    await withReader(lock, async (acquired) => {
      expect(acquired).toBe(true);
      hooks.request();
      expect(hooks.onQuitDeferred).toHaveBeenCalledOnce();
      expect(hooks.stopBackend).not.toHaveBeenCalled();
    });
    stage();
    expect((await mocks.restart.mock.calls[0][0]()).ok).toBe(false);
    hooks.request();
    expect(hooks.stopBackend).toHaveBeenCalledOnce();
    emit('will-quit');
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('reserves on normal close with an offer, before Core stops and before will-quit', async () => {
    await boot();
    stage();
    expect((await mocks.get.mock.calls[0][0]()).state).toBe('ready');
    const hooks = quitHooks();
    hooks.request();
    expect(hooks.stopBackend).toHaveBeenCalledOnce();
    await withReader(lock, async (acquired) => expect(acquired).toBe(false));
    expect(mocks.register).not.toHaveBeenCalled();
    emit('will-quit');
    expect(mocks.register).toHaveBeenCalledOnce();
  });

  it('releases the writer and clears the attempt when registration fails', async () => {
    stage();
    mocks.register.mockReturnValueOnce({ status: 1 });
    await boot();
    expect(mocks.register).toHaveBeenCalledOnce();
    expect(existsSync(attempt)).toBe(false);
    expect(mocks.quit).not.toHaveBeenCalled();
    await withReader(lock, async (acquired) => expect(acquired).toBe(true));
  });

  it('permits ordinary quits and ignores offers received after cleanup started', async () => {
    mkdirSync(lock);
    await boot();
    const hooks = quitHooks();
    hooks.request();
    expect(hooks.stopBackend).toHaveBeenCalledOnce();
    stage();
    await mocks.get.mock.calls[0][0]();
    emit('will-quit');
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('marks this build as guarded and cleans up both companion files after landing', async () => {
    stage('old');
    const files = [installer, installer + '.core.exe', installer + '.check.cjs'];
    files.forEach((file) => writeFileSync(file, ''));
    await boot();
    expect(JSON.parse(readFileSync(path.join(dir, 'installed.json'), 'utf8')).guarded_updates).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
  });
});

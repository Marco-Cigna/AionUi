/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createClaudeUsageProbe,
  FAILURE_BACKOFF_MS,
  isClaudeUsageProbeEnabled,
  NO_DATA_BACKOFF_MS,
  PROBE_ARGS,
  PROBE_INTERVAL_MS,
} from '@process/services/usage/claudeUsageProbe';
import { readClaudeUsage } from '@process/services/usage/usageLimitsReader';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

const usageOutput = (sessionPercent: number) =>
  JSON.stringify({
    type: 'assistant',
    usage_report: {
      rate_limits: {
        limits: [
          { kind: 'session', percent: sessionPercent, resets_at: '2026-11-27T16:50:00+00:00' },
          { kind: 'weekly_all', percent: 76, resets_at: '2026-11-28T09:00:00+00:00' },
        ],
      },
    },
  });

let usageDir: string;
let now: number;

beforeEach(async () => {
  usageDir = path.join(await mkdtemp(path.join(os.tmpdir(), 'aionui-probe-')), 'claude');
  now = NOW;
});

afterEach(async () => {
  await rm(path.dirname(usageDir), { recursive: true, force: true });
});

const makeProbe = (run: (cwd: string) => Promise<string>) => createClaudeUsageProbe({ usageDir, now: () => now, run });

const rateLimitsPath = () => path.join(usageDir, 'rate-limits.json');

describe('Claude usage probe', () => {
  it('writes /usage limits that the Claude usage reader understands', async () => {
    const run = vi.fn(async (_cwd: string) => usageOutput(28));
    await expect(makeProbe(run).maybeRefresh()).resolves.toBe(true);

    expect(run).toHaveBeenCalledWith(path.join(usageDir, 'probe'));
    expect(JSON.parse(await readFile(rateLimitsPath(), 'utf8'))).toMatchObject({
      updated_at_ms: NOW,
      source: 'usage-command',
    });
    const snapshot = await readClaudeUsage(usageDir, NOW);
    expect(snapshot?.windows.map((w) => [w.id, w.used_percent])).toEqual([
      ['five_hour', 28],
      ['seven_day', 76],
    ]);
  });

  it('skips while the file is fresh, including data written by the status line', async () => {
    await mkdir(usageDir, { recursive: true });
    await writeFile(
      rateLimitsPath(),
      JSON.stringify({ updated_at_ms: NOW - 60_000, rate_limits: { five_hour: { used_percentage: 5 } } })
    );
    const run = vi.fn(async (_cwd: string) => usageOutput(28));
    const probe = makeProbe(run);

    await expect(probe.maybeRefresh()).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();

    now = NOW - 60_000 + PROBE_INTERVAL_MS;
    await expect(probe.maybeRefresh()).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shares one run between concurrent callers', async () => {
    let release: (value: string) => void = () => {};
    const run = vi.fn(
      (_cwd: string) =>
        new Promise<string>((resolve) => {
          release = resolve;
        })
    );
    const probe = makeProbe(run);

    const first = probe.maybeRefresh();
    const second = probe.maybeRefresh();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    release(usageOutput(30));
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it('backs off after a failed run and after a run without plan limits', async () => {
    const run = vi.fn(async (_cwd: string): Promise<string> => {
      throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    });
    const probe = makeProbe(run);
    await expect(probe.maybeRefresh()).resolves.toBe(false);
    now += FAILURE_BACKOFF_MS - 1;
    await probe.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(1);

    now += 1;
    run.mockResolvedValueOnce('{"type":"result","subtype":"success"}');
    await expect(probe.maybeRefresh()).resolves.toBe(false);
    now += NO_DATA_BACKOFF_MS - 1;
    await probe.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(2);
    await expect(readFile(rateLimitsPath(), 'utf8')).rejects.toThrow();
  });

  it('runs /usage headlessly without the user hooks, MCP servers or a saved session', () => {
    expect(PROBE_ARGS.slice(0, 2)).toEqual(['-p', '/usage']);
    expect(PROBE_ARGS).toEqual(
      expect.arrayContaining(['--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'project'])
    );
  });

  it('can be turned off with AIONUI_CLAUDE_USAGE_PROBE', () => {
    expect(isClaudeUsageProbeEnabled({})).toBe(true);
    expect(isClaudeUsageProbeEnabled({ AIONUI_CLAUDE_USAGE_PROBE: 'off' })).toBe(false);
    expect(isClaudeUsageProbeEnabled({ AIONUI_CLAUDE_USAGE_PROBE: '0' })).toBe(false);
    expect(isClaudeUsageProbeEnabled({ AIONUI_CLAUDE_USAGE_PROBE: 'on' })).toBe(true);
  });
});

/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAntigravityUsage,
  FAILURE_BACKOFF_MS,
  isAntigravityUsageEnabled,
  NOT_A_COMMAND_BACKOFF_MS,
  parseAntigravityQuota,
  PROBE_INTERVAL_MS,
  probeArgs,
} from '@process/services/usage/antigravityUsage';

const NOW = Date.UTC(2026, 10, 27, 13, 0, 0);

// Shape copied from `agy -p /quota --output-format json` (agy 1.5.18).
const quotaJson = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t85%\t2026-12-03T10:27:09Z\n',
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              window: 'weekly',
              remaining_fraction: 0.8531186580657959,
              reset_time: '2026-12-03T10:27:09Z',
            },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-11-27T17:30:11Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              window: 'weekly',
              remaining_fraction: 0.6816651225090027,
              reset_time: '2026-12-03T00:16:28Z',
            },
            { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
          ],
        },
      ],
    },
  },
});

// What an unknown slash command returns: a real model turn.
const modelTurnJson = JSON.stringify({
  conversation_id: '0a84549f',
  status: 'ERROR',
  num_turns: 1,
  usage: { input_tokens: 33590, output_tokens: 1702 },
  finished_reason: 'print_timeout',
});

describe('parseAntigravityQuota', () => {
  it('maps each model group bucket to a usage window', () => {
    const result = parseAntigravityQuota(quotaJson, NOW);
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.snapshot).toMatchObject({ source: 'antigravity', updated_at_ms: NOW });
    expect(result.snapshot.windows.map((w) => [w.id, w.model, w.window_minutes, Math.round(w.used_percent)])).toEqual([
      ['gemini-weekly', 'Gemini', 10080, 15],
      ['gemini-5h', 'Gemini', 300, 0],
      ['3p-weekly', 'Claude and GPT', 10080, 32],
      ['3p-5h', 'Claude and GPT', 300, 0],
    ]);
    expect(result.snapshot.windows[0].resets_at_ms).toBe(Date.parse('2026-12-03T10:27:09Z'));
    // An unused window reports the epoch: no reset time to show.
    expect(result.snapshot.windows[3].resets_at_ms).toBeUndefined();
  });

  it('reads the JSON line after log noise', () => {
    expect(parseAntigravityQuota(`[agy] starting\n${quotaJson}\n`, NOW).kind).toBe('ok');
  });

  it('refuses output that came from a model turn', () => {
    expect(parseAntigravityQuota(modelTurnJson, NOW)).toEqual({ kind: 'not_a_command' });
    expect(parseAntigravityQuota('', NOW)).toEqual({ kind: 'not_a_command' });
    const noBuckets = JSON.stringify({ num_turns: 0, command: { name: 'usage', data: { groups: [] } } });
    expect(parseAntigravityQuota(noBuckets, NOW)).toEqual({ kind: 'empty' });
  });
});

describe('createAntigravityUsage', () => {
  let workDir: string;
  let now: number;

  beforeEach(async () => {
    workDir = path.join(await mkdtemp(path.join(os.tmpdir(), 'aionui-agy-')), 'antigravity');
    now = NOW;
  });

  afterEach(async () => {
    await rm(path.dirname(workDir), { recursive: true, force: true });
  });

  const make = (run: (args: string[], cwd: string) => Promise<string>) =>
    createAntigravityUsage({ workDir, now: () => now, run });

  it('runs /quota with a guard model and its own log, then throttles', async () => {
    const run = vi.fn(async (_args: string[], _cwd: string) => quotaJson);
    const usage = make(run);
    expect(usage.current()).toBeUndefined();

    await expect(usage.maybeRefresh()).resolves.toBe(true);
    expect(run).toHaveBeenCalledWith(probeArgs(path.join(workDir, 'agy-quota.log')), workDir);
    expect(run.mock.calls[0][0].slice(0, 2)).toEqual(['-p', '/quota']);
    expect(usage.current()?.windows).toHaveLength(4);

    now += PROBE_INTERVAL_MS - 1;
    await expect(usage.maybeRefresh()).resolves.toBe(false);
    now += 1;
    await expect(usage.maybeRefresh()).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stops for a day when /quota turns into a model call', async () => {
    const run = vi.fn(async (_args: string[], _cwd: string) => modelTurnJson);
    const usage = make(run);
    await expect(usage.maybeRefresh()).resolves.toBe(false);
    now += NOT_A_COMMAND_BACKOFF_MS - 1;
    await usage.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(1);
    now += 1;
    await usage.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('backs off when agy is missing and keeps the last good snapshot', async () => {
    const run = vi.fn(async (_args: string[], _cwd: string) => quotaJson);
    const usage = make(run);
    await usage.maybeRefresh();
    run.mockRejectedValueOnce(Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' }));
    now += PROBE_INTERVAL_MS;
    await expect(usage.maybeRefresh()).resolves.toBe(false);
    expect(usage.current()?.windows).toHaveLength(4);
    now += FAILURE_BACKOFF_MS - 1;
    await usage.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('can be turned off with AIONUI_ANTIGRAVITY_USAGE', () => {
    expect(isAntigravityUsageEnabled({})).toBe(true);
    expect(isAntigravityUsageEnabled({ AIONUI_ANTIGRAVITY_USAGE: 'off' })).toBe(false);
  });
});

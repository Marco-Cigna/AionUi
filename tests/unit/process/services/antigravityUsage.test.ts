/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAntigravityUsage,
  DEFAULT_GUARD_MODEL,
  FAILURE_BACKOFF_MS,
  isAntigravityUsageEnabled,
  modelIdFromName,
  NOT_A_COMMAND_BACKOFF_MS,
  parseAntigravityQuota,
  parseUnknownModel,
  pickLowestTierModel,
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

// agy 1.6 refusing a model it no longer offers (exit code 1).
const AVAILABLE = [
  'Gemini 4 Neon (High)',
  'Gemini 4 Carbon (Medium)',
  'Gemini 5 Flash Lite (Medium)',
  'Gemini 4 Hydrogen (Low)',
  'Gemini 5 Flash Lite (Low)',
  'Orchestrator (Neon)',
  'Claude Sonnet 5.5 (Low)',
];
const unknownModelJson = (model: string, available: string[] = AVAILABLE) =>
  JSON.stringify({
    conversation_id: '',
    status: 'ERROR',
    response: '',
    error: `invalid model selection (--model "${model}" --effort ""): model ${model} is not recognized as a known model or custom model in settings\nAvailable models:\n${available.map((m) => `  ${m}`).join('\n')}`,
    num_turns: 0,
    finished_reason: 'error',
  });

describe('guard model fallback', () => {
  it('reads the offered models from the unknown-model error', () => {
    expect(parseUnknownModel(unknownModelJson('gemini-3.8-flash-low'))).toEqual(AVAILABLE);
    expect(parseUnknownModel(quotaJson)).toBeUndefined();
    expect(parseUnknownModel(modelTurnJson)).toBeUndefined();
  });

  it('picks the lowest Gemini tier at the lowest effort', () => {
    expect(pickLowestTierModel(AVAILABLE)).toBe('gemini-5-flash-lite-low');
    // The list agy 1.6 printed on 2026-12-06: Hydrogen is the cheapest tier left.
    expect(
      pickLowestTierModel([
        'Gemini 4 Neon (High)',
        'Gemini 4 Neon (Low)',
        'Gemini 4 Carbon (Low)',
        'Gemini 4 Hydrogen (High)',
        'Gemini 4 Hydrogen (Medium)',
        'Gemini 4 Hydrogen (Low)',
        'Orchestrator (Carbon)',
        'Claude Opus 5.5 (Low)',
      ])
    ).toBe('gemini-4-hydrogen-low');
    // No Gemini left: the cheapest effort of anything but an orchestrator.
    expect(pickLowestTierModel(['Orchestrator (Neon)', 'Claude Sonnet 5.5 (Medium)', 'Claude Sonnet 5.5 (Low)'])).toBe(
      'claude-sonnet-5.5-low'
    );
    expect(pickLowestTierModel([])).toBeUndefined();
  });

  it('turns display names into --model ids', () => {
    expect(modelIdFromName('Gemini 4 Hydrogen (Low)')).toBe('gemini-4-hydrogen-low');
    expect(probeArgs('log.txt')).toContain(DEFAULT_GUARD_MODEL);
  });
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

  it('switches to the cheapest offered model when agy drops the guard model, and keeps it', async () => {
    const unknown = Object.assign(new Error('Command failed: agy'), {
      code: 1,
      stdout: unknownModelJson('gemini-4-hydrogen-low'),
    });
    const run = vi.fn(async (args: string[], _cwd: string) => {
      if (args.includes(DEFAULT_GUARD_MODEL)) throw unknown;
      return quotaJson;
    });
    const usage = make(run);
    await expect(usage.maybeRefresh()).resolves.toBe(true);
    expect(run.mock.calls.map((c) => c[0][c[0].indexOf('--model') + 1])).toEqual([
      DEFAULT_GUARD_MODEL,
      'gemini-5-flash-lite-low',
    ]);
    expect((await readFile(path.join(workDir, 'guard-model.txt'), 'utf8')).trim()).toBe('gemini-5-flash-lite-low');

    // A new process starts from the saved model.
    const again = make(run);
    await again.maybeRefresh();
    expect(run.mock.calls[2][0]).toContain('gemini-5-flash-lite-low');
  });

  it('backs off briefly, not for a day, when even the replacement is refused', async () => {
    const run = vi.fn(async (_args: string[], _cwd: string) => {
      throw Object.assign(new Error('Command failed: agy'), { stdout: unknownModelJson('x') });
    });
    const usage = make(run);
    await expect(usage.maybeRefresh()).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
    now += FAILURE_BACKOFF_MS;
    await usage.maybeRefresh();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('can be turned off with AIONUI_ANTIGRAVITY_USAGE', () => {
    expect(isAntigravityUsageEnabled({})).toBe(true);
    expect(isAntigravityUsageEnabled({ AIONUI_ANTIGRAVITY_USAGE: 'off' })).toBe(false);
  });
});

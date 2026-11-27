/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';

import {
  createClaudeSwapClient,
  isClaudeSwapEnabled,
  LIST_CACHE_MS,
  parseClaudeSwapList,
  parseClaudeSwapSwitch,
  UNAVAILABLE_BACKOFF_MS,
} from '@process/services/usage/claudeSwap';

const NOW = Date.UTC(2026, 10, 27, 13, 0, 0);

// Shape copied from `cswap list --json` (claude-swap 1.0.0, schema v1), emails replaced.
const listJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    activeAccountNumber: 1,
    accounts: [
      {
        number: 1,
        email: 'first@example.com',
        organizationName: "first@example.com's Organization",
        organizationUuid: 'org-1',
        isOrganization: true,
        active: true,
        usageStatus: 'ok',
        usage: {
          fiveHour: {
            pct: 52.0,
            resetsAt: '2026-11-27T16:50:00.205522+00:00',
            countdown: '4h 1m',
            clock: 'Nov 28 03:50',
          },
          sevenDay: {
            pct: 78.0,
            resetsAt: '2026-11-28T09:00:00.205547+00:00',
            expectedPct: 88.0,
            aheadOfPace: false,
          },
        },
        plan: { label: 'Pro', tier: 'default_claude_ai', expired: false, fetchedAt: '2026-11-27T11:53:14Z' },
        usageFetchedAt: '2026-11-27T12:45:43Z',
        usageAgeSeconds: 159.7,
      },
      {
        number: 2,
        email: 'second@example.com',
        organizationName: '',
        organizationUuid: '',
        isOrganization: false,
        active: false,
        alias: 'work',
        usageStatus: 'unavailable',
        usage: null,
        lastGoodUsage: {
          fiveHour: { pct: 0.0 },
          sevenDay: { pct: 46.0, resetsAt: '2026-11-30T21:00:00.287241+00:00' },
          scoped: [{ name: 'Opus', pct: 12.0, resetsAt: '2026-11-30T21:00:00+00:00' }],
          spend: { used: 12.5, limit: 50, pct: 25, currency: 'USD' },
        },
        lastGoodFetchedAt: '2026-11-27T12:00:00Z',
        usageError: 'http-429',
      },
    ],
    ...overrides,
  });

describe('parseClaudeSwapList', () => {
  it('maps accounts, the active marker, plan and windows', () => {
    const snapshot = parseClaudeSwapList(listJson(), NOW);
    expect(snapshot?.read_at_ms).toBe(NOW);
    expect(snapshot?.accounts[0]).toEqual({
      number: 1,
      email: 'first@example.com',
      active: true,
      plan: 'Pro',
      status: 'ok',
      updated_at_ms: Date.parse('2026-11-27T12:45:43Z'),
      windows: [
        {
          id: 'five_hour',
          used_percent: 52,
          window_minutes: 300,
          resets_at_ms: Date.parse('2026-11-27T16:50:00.205Z'),
        },
        {
          id: 'seven_day',
          used_percent: 78,
          window_minutes: 10080,
          resets_at_ms: Date.parse('2026-11-28T09:00:00.205Z'),
        },
      ],
    });
  });

  it('falls back to last-good usage with per-model and spend windows', () => {
    const account = parseClaudeSwapList(listJson(), NOW)?.accounts[1];
    expect(account).toMatchObject({
      number: 2,
      alias: 'work',
      active: false,
      status: 'unavailable',
      usage_error: 'http-429',
      updated_at_ms: Date.parse('2026-11-27T12:00:00Z'),
    });
    expect(account?.windows.map((w) => [w.id, w.used_percent, w.model])).toEqual([
      ['five_hour', 0, undefined],
      ['seven_day', 46, undefined],
      ['seven_day_Opus', 12, 'Opus'],
      ['spend', 25, undefined],
    ]);
    expect(account?.windows[3]).toMatchObject({ used_usd: 12.5, limit_usd: 50 });
  });

  it('zeroes a window whose reset passed since claude-swap fetched it', () => {
    const later = Date.parse('2026-11-27T17:00:00Z');
    const fiveHour = parseClaudeSwapList(listJson(), later)?.accounts[0].windows[0];
    expect(fiveHour).toMatchObject({ used_percent: 0, reset_passed: true });
  });

  it('rejects other schema versions and malformed output', () => {
    expect(parseClaudeSwapList(listJson({ schemaVersion: 2 }), NOW)).toBeNull();
    expect(parseClaudeSwapList('not json', NOW)).toBeNull();
    expect(parseClaudeSwapList(JSON.stringify({ schemaVersion: 1, error: { message: 'x' } }), NOW)).toBeNull();
  });
});

describe('parseClaudeSwapSwitch', () => {
  it('accepts a switch to the requested account', () => {
    const stdout = JSON.stringify({
      schemaVersion: 1,
      switched: true,
      from: { number: 1, email: 'first@example.com' },
      to: { number: 2, email: 'second@example.com' },
      reason: 'switched',
      message: 'Switched to Account-2 (second@example.com)',
      warnings: ['Claude Code is running'],
    });
    expect(parseClaudeSwapSwitch(stdout, 2)).toEqual({
      ok: true,
      active_number: 2,
      message: 'Switched to Account-2 (second@example.com)',
      warnings: ['Claude Code is running'],
    });
  });

  it('reports the error envelope and a switch that landed elsewhere', () => {
    const error = JSON.stringify({ schemaVersion: 1, error: { type: 'ConfigError', message: 'Account 9 not found' } });
    expect(parseClaudeSwapSwitch(error, 9)).toEqual({ ok: false, error: 'Account 9 not found' });
    const elsewhere = JSON.stringify({ schemaVersion: 1, switched: false, to: { number: 1 }, message: 'Already on 1' });
    expect(parseClaudeSwapSwitch(elsewhere, 2)).toEqual({ ok: false, error: 'Already on 1' });
    expect(parseClaudeSwapSwitch('', 2)).toMatchObject({ ok: false });
  });
});

describe('createClaudeSwapClient', () => {
  const setup = () => {
    let now = NOW;
    const run = vi.fn(async (args: string[]) => ({
      stdout: args[0] === 'list' ? listJson() : JSON.stringify({ schemaVersion: 1, to: { number: Number(args[1]) } }),
      code: 0,
    }));
    const client = createClaudeSwapClient({ now: () => now, run });
    return { client, run, advance: (ms: number) => (now += ms) };
  };

  it('caches the account list and shares concurrent reads', async () => {
    const { client, run, advance } = setup();
    const [a, b] = await Promise.all([client.read(), client.read()]);
    expect(a?.accounts).toHaveLength(2);
    expect(b).toBe(a);
    advance(LIST_CACHE_MS - 1);
    await client.read();
    expect(run).toHaveBeenCalledTimes(1);
    advance(1);
    await client.read();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(['list', '--json'], expect.any(Number));
  });

  it('backs off when cswap is missing', async () => {
    const { client, run, advance } = setup();
    run.mockRejectedValueOnce(Object.assign(new Error('spawn cswap ENOENT'), { code: 'ENOENT' }));
    await expect(client.read()).resolves.toBeNull();
    advance(LIST_CACHE_MS);
    await expect(client.read()).resolves.toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
    advance(UNAVAILABLE_BACKOFF_MS);
    await expect(client.read()).resolves.not.toBeNull();
  });

  it('switches by slot number and reads the list fresh afterwards', async () => {
    const { client, run } = setup();
    await client.read();
    await expect(client.switchTo(2)).resolves.toMatchObject({ ok: true, active_number: 2 });
    expect(run).toHaveBeenCalledWith(['switch', '2', '--json'], expect.any(Number));
    await client.read();
    expect(run.mock.calls.filter(([args]) => args[0] === 'list')).toHaveLength(2);
    await expect(client.switchTo(0)).resolves.toMatchObject({ ok: false });
    await expect(client.switchTo(1.5)).resolves.toMatchObject({ ok: false });
  });

  it('can be turned off with AIONUI_CLAUDE_SWAP', () => {
    expect(isClaudeSwapEnabled({})).toBe(true);
    expect(isClaudeSwapEnabled({ AIONUI_CLAUDE_SWAP: 'off' })).toBe(false);
  });
});

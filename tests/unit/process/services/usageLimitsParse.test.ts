/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';

import {
  findLastCodexRateLimits,
  parseClaudeRateLimits,
  parseClaudeSessionFile,
  parseClaudeUsageReport,
  parseCodexRateLimits,
  parseCompactionLog,
  parsePromptCache,
  toEpochMs,
  toTtlSeconds,
} from '@process/services/usage/usageLimitsParse';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const NOW_S = Math.floor(NOW / 1000);

// Shape copied from a real Codex 0.166 rollout `token_count` event.
const codexLine = (primaryUsed: number, resetsAt: number) =>
  JSON.stringify({
    timestamp: '2026-11-27T11:59:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { model_context_window: 475000 },
      rate_limits: {
        limit_id: 'codex',
        primary: { used_percent: primaryUsed, window_minutes: 300, resets_at: resetsAt },
        secondary: { used_percent: 57.0, window_minutes: 10080, resets_at: resetsAt + 86400 },
        credits: { has_credits: false, unlimited: false, balance: '0' },
        plan_type: 'plus',
      },
    },
  });

describe('time helpers', () => {
  it('accepts epoch seconds, epoch ms and ISO strings', () => {
    expect(toEpochMs(NOW_S)).toBe(NOW_S * 1000);
    expect(toEpochMs(NOW)).toBe(NOW);
    expect(toEpochMs('2026-11-27T12:00:00.000Z')).toBe(NOW);
    expect(toEpochMs(String(NOW_S))).toBe(NOW_S * 1000);
    expect(toEpochMs('nonsense')).toBeUndefined();
    expect(toEpochMs(0)).toBeUndefined();
  });

  it('parses TTLs given as seconds or duration strings', () => {
    expect(toTtlSeconds(300)).toBe(300);
    expect(toTtlSeconds('5m')).toBe(300);
    expect(toTtlSeconds('1h')).toBe(3600);
    expect(toTtlSeconds('90s')).toBe(90);
    expect(toTtlSeconds('soon')).toBeUndefined();
  });
});

describe('Codex rate limits', () => {
  it('finds the last rate_limits event and ignores a partial first line', () => {
    const jsonl = ['{"partial', codexLine(10, NOW_S + 600), '{"type":"other"}', codexLine(42, NOW_S + 600), ''].join(
      '\n'
    );
    const found = findLastCodexRateLimits(jsonl);
    expect(found?.timestamp_ms).toBe(Date.parse('2026-11-27T11:59:00.000Z'));
    const snapshot = parseCodexRateLimits(found!.rate_limits, found!.timestamp_ms!, NOW);
    expect(snapshot.windows).toEqual([
      { id: 'primary', used_percent: 42, window_minutes: 300, resets_at_ms: (NOW_S + 600) * 1000 },
      { id: 'secondary', used_percent: 57, window_minutes: 10080, resets_at_ms: (NOW_S + 600 + 86400) * 1000 },
    ]);
    expect(snapshot.plan_type).toBe('plus');
    expect(snapshot.credits).toEqual({ has_credits: false, unlimited: false, balance: '0' });
  });

  it('reports a window as reset when its reset time has passed', () => {
    const found = findLastCodexRateLimits(codexLine(80, NOW_S - 60));
    const snapshot = parseCodexRateLimits(found!.rate_limits, NOW - 120_000, NOW);
    expect(snapshot.windows[0]).toMatchObject({ id: 'primary', used_percent: 0, reset_passed: true });
  });

  it('returns null when no event carries rate limits', () => {
    expect(findLastCodexRateLimits('{"type":"event_msg"}\n')).toBeNull();
  });
});

describe('Claude Code status-line data', () => {
  it('maps five_hour, seven_day and spend_limit windows', () => {
    const windows = parseClaudeRateLimits(
      {
        five_hour: { used_percentage: 23.5, resets_at: NOW_S + 3600 },
        seven_day: { used_percentage: 41, resets_at: NOW_S + 86400 },
        spend_limit: { used_percentage: 120, resets_at: NOW_S + 3600, used_usd: 12, limit_usd: 10, period: 'monthly' },
      },
      NOW
    );
    expect(windows.map((w) => w.id)).toEqual(['five_hour', 'seven_day', 'spend']);
    expect(windows[0]).toMatchObject({ used_percent: 23.5, window_minutes: 300, resets_at_ms: (NOW_S + 3600) * 1000 });
    // Clamped to 100 and keeps the dollar amounts.
    expect(windows[2]).toMatchObject({ used_percent: 100, used_usd: 12, limit_usd: 10, period: 'monthly' });
  });

  it('skips missing or malformed windows', () => {
    expect(parseClaudeRateLimits({ five_hour: { resets_at: NOW_S } }, NOW)).toEqual([]);
    expect(parseClaudeRateLimits(null, NOW)).toEqual([]);
  });

  it('reads a warm cache as cold once it has expired', () => {
    expect(parsePromptCache({ warm: true, ttl: '5m', expires_at: NOW_S + 30 }, NOW)).toMatchObject({
      warm: true,
      ttl_seconds: 300,
      expires_at_ms: (NOW_S + 30) * 1000,
    });
    expect(parsePromptCache({ warm: true, expires_at: NOW_S - 1 }, NOW)?.warm).toBe(false);
    expect(parsePromptCache({ ttl: 300 }, NOW)).toBeUndefined();
  });

  it('normalises a percentage hit ratio to a fraction', () => {
    expect(parsePromptCache({ warm: false, hit_ratio: 87 }, NOW)?.hit_ratio).toBeCloseTo(0.87);
    expect(parsePromptCache({ warm: false, hit_ratio: 0.5 }, NOW)?.hit_ratio).toBe(0.5);
  });

  it('builds a session snapshot with its own compactions only', () => {
    const compactions = parseCompactionLog(
      [
        JSON.stringify({ session_id: 's1', trigger: 'auto', at_ms: NOW - 1000 }),
        'not json',
        JSON.stringify({ session_id: 's2', trigger: 'manual', at_ms: NOW - 500 }),
        JSON.stringify({ session_id: 's1' }),
      ].join('\n')
    );
    expect(compactions).toHaveLength(2);
    const session = parseClaudeSessionFile(
      {
        session_id: 's1',
        cwd: 'C:/work',
        model: 'Opus',
        updated_at_ms: NOW,
        context_window: { used_percentage: 64, context_window_size: 200000 },
        prompt_cache: { warm: true, expires_at: NOW_S + 100 },
      },
      NOW,
      compactions
    );
    expect(session).toMatchObject({
      session_id: 's1',
      context_used_percent: 64,
      context_window_size: 200000,
      prompt_cache: { warm: true },
    });
    expect(session?.compactions).toEqual([{ session_id: 's1', trigger: 'auto', at_ms: NOW - 1000, cwd: undefined }]);
    expect(parseClaudeSessionFile({ cwd: 'x' }, NOW, [])).toBeNull();
  });
});

// Shape copied from the stream-json output of `claude -p /usage` (Claude Code 2.1.316).
const usageReportLines = (rateLimits: unknown) =>
  [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'probe' }),
    JSON.stringify({
      type: 'assistant',
      message: {
        model: '<synthetic>',
        role: 'assistant',
        content: [{ type: 'text', text: 'Current session: 28% used' }],
      },
      local_command_run: { command: 'usage', args: '' },
      usage_report: { session: { total_cost_usd: 0, model_usage: {} }, rate_limits: rateLimits },
    }),
    JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0, local_command: 'usage' }),
  ].join('\n');

describe('Claude Code /usage report', () => {
  const limits = [
    { kind: 'session', group: 'session', percent: 28, resets_at: '2026-11-27T16:50:00.107687+00:00', is_active: false },
    {
      kind: 'weekly_all',
      group: 'weekly',
      percent: 76,
      resets_at: '2026-11-28T09:00:00.107706+00:00',
      is_active: true,
    },
    { kind: 'weekly_unknown', group: 'weekly', percent: 10, resets_at: null },
  ];

  it('maps /usage limits onto the status-line rate_limits shape', () => {
    const rateLimits = parseClaudeUsageReport(
      usageReportLines({ limits, extra_usage: { is_enabled: false, utilization: null } })
    );
    expect(rateLimits).toEqual({
      five_hour: { used_percentage: 28, resets_at: '2026-11-27T16:50:00.107687+00:00' },
      seven_day: { used_percentage: 76, resets_at: '2026-11-28T09:00:00.107706+00:00' },
    });
    expect(parseClaudeRateLimits(rateLimits, NOW)).toEqual([
      { id: 'five_hour', used_percent: 28, window_minutes: 300, resets_at_ms: Date.parse('2026-11-27T16:50:00.107Z') },
      {
        id: 'seven_day',
        used_percent: 76,
        window_minutes: 10080,
        resets_at_ms: Date.parse('2026-11-28T09:00:00.107Z'),
      },
    ]);
  });

  it('adds the extra-usage share when extra usage is enabled', () => {
    const rateLimits = parseClaudeUsageReport(
      usageReportLines({ limits: [], extra_usage: { is_enabled: true, utilization: 42, used_credits: 1234 } })
    );
    expect(rateLimits).toEqual({ spend_limit: { used_percentage: 42, period: 'monthly' } });
  });

  it('returns null when the output holds no plan limits', () => {
    expect(parseClaudeUsageReport('')).toBeNull();
    expect(parseClaudeUsageReport('{"usage_report": broken')).toBeNull();
    expect(parseClaudeUsageReport(usageReportLines({ limits: [] }))).toBeNull();
    expect(parseClaudeUsageReport(usageReportLines(undefined))).toBeNull();
  });
});

/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CACHE_TTL_MS,
  emptyTrackerState,
  estimateCache,
  localDateKey,
  pruneTrackerState,
  recordUsage,
  resolveCacheState,
} from '@/renderer/components/agent/usage/conversationUsageTracker';

const T0 = new Date(2026, 10, 27, 10, 0, 0).getTime();
const DAY = localDateKey(T0);

describe('recordUsage', () => {
  it('returns the same state when the report did not change', () => {
    const first = recordUsage(emptyTrackerState(), 'c1', { total_tokens: 1000 }, T0);
    expect(recordUsage(first, 'c1', { total_tokens: 1000 }, T0 + 1000)).toBe(first);
    expect(recordUsage(first, '', { total_tokens: 1000 }, T0)).toBe(first);
  });

  it('counts a new per-turn breakdown into today, but not the first (restored) report', () => {
    const breakdown1 = { input_tokens: 500, output_tokens: 50, cached_read_tokens: 400 };
    let state = recordUsage(emptyTrackerState(), 'c1', { total_tokens: 550, breakdown: breakdown1 }, T0);
    expect(state.daily[DAY]).toBeUndefined();
    expect(state.conversations.c1.last_cache_read).toBe(400);

    const breakdown2 = { input_tokens: 700, output_tokens: 80 };
    state = recordUsage(state, 'c1', { total_tokens: 1330, breakdown: breakdown2 }, T0 + 1000);
    // Mid-turn update that carries the previous breakdown forward is not counted twice.
    state = recordUsage(state, 'c1', { total_tokens: 1400, breakdown: breakdown2 }, T0 + 2000);
    expect(state.daily[DAY]).toMatchObject({ input_tokens: 700, output_tokens: 80, cache_read_tokens: 0, turns: 1 });
  });

  it('turns cumulative session cost into daily deltas', () => {
    let state = recordUsage(
      emptyTrackerState(),
      'c1',
      { total_tokens: 10, cost: { amount: 0.1, currency: 'USD' } },
      T0
    );
    state = recordUsage(state, 'c1', { total_tokens: 20, cost: { amount: 0.25, currency: 'USD' } }, T0 + 1);
    state = recordUsage(state, 'c1', { total_tokens: 30, cost: { amount: 0.4, currency: 'USD' } }, T0 + 2);
    expect(state.daily[DAY].cost.USD).toBeCloseTo(0.3);
    // A lower cumulative cost means a fresh session: the whole new amount is spend.
    state = recordUsage(state, 'c1', { total_tokens: 5, cost: { amount: 0.05, currency: 'USD' } }, T0 + 3);
    expect(state.daily[DAY].cost.USD).toBeCloseTo(0.35);
  });

  it('detects a compaction from a large context drop only', () => {
    let state = recordUsage(emptyTrackerState(), 'c1', { total_tokens: 150_000 }, T0);
    state = recordUsage(state, 'c1', { total_tokens: 140_000 }, T0 + 1);
    expect(state.conversations.c1.compactions).toBe(0);
    state = recordUsage(state, 'c1', { total_tokens: 30_000 }, T0 + 2);
    expect(state.conversations.c1).toMatchObject({ compactions: 1, last_compaction_ms: T0 + 2 });
    // Small conversations dropping are noise, not compaction.
    let small = recordUsage(emptyTrackerState(), 'c2', { total_tokens: 8_000 }, T0);
    small = recordUsage(small, 'c2', { total_tokens: 1_000 }, T0 + 1);
    expect(small.conversations.c2.compactions).toBe(0);
  });
});

describe('estimateCache', () => {
  it('is hot until the TTL after the last request, then cold', () => {
    const state = recordUsage(
      emptyTrackerState(),
      'c1',
      { total_tokens: 100, breakdown: { input_tokens: 10, cached_read_tokens: 90 } },
      T0
    );
    const record = state.conversations.c1;
    expect(estimateCache(record, T0 + 1000)).toEqual({
      state: 'hot',
      expires_at_ms: T0 + DEFAULT_CACHE_TTL_MS,
      source: 'estimate',
    });
    expect(estimateCache(record, T0 + DEFAULT_CACHE_TTL_MS + 1)).toEqual({ state: 'cold', source: 'estimate' });
  });

  it('is unknown when the turn reported zero cache activity or there is no record', () => {
    const state = recordUsage(
      emptyTrackerState(),
      'c1',
      { total_tokens: 100, breakdown: { input_tokens: 100, cached_read_tokens: 0, cached_write_tokens: 0 } },
      T0
    );
    expect(estimateCache(state.conversations.c1, T0 + 1)).toEqual({ state: 'unknown' });
    expect(estimateCache(undefined, T0)).toEqual({ state: 'unknown' });
  });
});

describe('resolveCacheState', () => {
  const record = recordUsage(emptyTrackerState(), 'c1', { total_tokens: 100 }, T0).conversations.c1;
  const session = (warm: boolean, expires_at_ms?: number) => ({
    session_id: 's',
    updated_at_ms: T0,
    compactions: [],
    prompt_cache: { warm, expires_at_ms },
  });

  it('prefers the agent-reported cache state over the estimate', () => {
    expect(resolveCacheState(record, session(true, T0 + 60_000), T0 + 1000)).toEqual({
      state: 'hot',
      expires_at_ms: T0 + 60_000,
      source: 'agent',
    });
    expect(resolveCacheState(record, session(false), T0 + 1000)).toEqual({ state: 'cold', source: 'agent' });
    // Reported warm but already past expiry → cold.
    expect(resolveCacheState(record, session(true, T0), T0 + 1000)).toEqual({ state: 'cold', source: 'agent' });
  });

  it('falls back to the estimate without an agent report', () => {
    expect(resolveCacheState(record, undefined, T0 + 1000)).toMatchObject({ state: 'hot', source: 'estimate' });
  });
});

describe('pruneTrackerState', () => {
  it('drops spend older than a month and keeps recent days', () => {
    const old = localDateKey(T0 - 40 * 24 * 60 * 60 * 1000);
    const state = {
      conversations: {},
      daily: {
        [old]: { cost: {}, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, turns: 1 },
        [DAY]: { cost: {}, input_tokens: 2, output_tokens: 2, cache_read_tokens: 0, turns: 1 },
      },
    };
    expect(Object.keys(pruneTrackerState(state, T0).daily)).toEqual([DAY]);
  });
});

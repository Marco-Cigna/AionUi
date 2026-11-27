/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TokenUsageData } from '@/common/config/storage';
import type { ClaudeSessionSnapshot } from '@/common/types/provider/usageLimits';

/**
 * Per-conversation usage history that agents do not report directly:
 * estimated prompt-cache warmth, detected compactions and daily API spend.
 *
 * Pure reducers (`recordUsage`, `estimateCache`, …) plus a small localStorage
 * store. Everything here is a renderer-side estimate — agent-reported values
 * (e.g. Claude Code's `prompt_cache`) always win when available.
 */

/** Default prompt-cache TTL when the agent does not report one (Anthropic/OpenAI default ≈ 5 minutes). */
export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

/** Context must drop below this fraction of the previous value to count as a compaction. */
const COMPACTION_DROP_RATIO = 0.6;
/** …and the previous context must have been at least this large (tokens) to rule out noise. */
const COMPACTION_MIN_PREVIOUS_TOKENS = 20_000;

const STORE_KEY = 'usage-tracker-v1';
const SPEND_DAYS_KEPT = 31;
const MAX_CONVERSATIONS_KEPT = 300;

export type ConversationUsageRecord = {
  /** Context tokens in use at the last report. */
  last_used: number;
  /** Epoch ms of the last usage report (≈ the last model request). */
  last_report_ms: number;
  /** Cache-read tokens on the last turn that reported a breakdown. */
  last_cache_read?: number;
  /** Cache-write tokens on the last turn that reported a breakdown. */
  last_cache_write?: number;
  /** Compactions detected from sudden context drops. */
  compactions: number;
  last_compaction_ms?: number;
  /** Last cumulative session cost seen, to turn cost reports into deltas. */
  last_cost?: number;
  /** Signature of the last counted per-turn breakdown, so restores are not double counted. */
  last_breakdown_sig?: string;
};

export type DailySpend = {
  /** Cost per ISO currency code. */
  cost: Record<string, number>;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  turns: number;
};

export type UsageTrackerState = {
  conversations: Record<string, ConversationUsageRecord>;
  /** Keyed by local date `YYYY-MM-DD`. */
  daily: Record<string, DailySpend>;
};

export const emptyTrackerState = (): UsageTrackerState => ({ conversations: {}, daily: {} });

export function localDateKey(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const emptyDay = (): DailySpend => ({ cost: {}, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, turns: 0 });

/**
 * Fold one usage report into the tracker state. Returns the same object when
 * nothing changed so React state updates can bail out.
 */
export function recordUsage(
  state: UsageTrackerState,
  conversation_id: string,
  usage: TokenUsageData,
  nowMs: number
): UsageTrackerState {
  if (!conversation_id || usage.total_tokens <= 0) return state;
  const prev = state.conversations[conversation_id];
  const breakdown = usage.breakdown;
  const breakdownSig = breakdown ? JSON.stringify(breakdown) : undefined;
  const isNewTurn = breakdownSig !== undefined && breakdownSig !== prev?.last_breakdown_sig;
  const costAmount = usage.cost?.amount;
  const costChanged = costAmount !== undefined && costAmount !== prev?.last_cost;

  if (prev && prev.last_used === usage.total_tokens && !isNewTurn && !costChanged) return state;

  const next: ConversationUsageRecord = {
    last_used: usage.total_tokens,
    last_report_ms: nowMs,
    last_cache_read: prev?.last_cache_read,
    last_cache_write: prev?.last_cache_write,
    compactions: prev?.compactions ?? 0,
    last_compaction_ms: prev?.last_compaction_ms,
    last_cost: costAmount ?? prev?.last_cost,
    last_breakdown_sig: breakdownSig ?? prev?.last_breakdown_sig,
  };

  if (
    prev &&
    prev.last_used >= COMPACTION_MIN_PREVIOUS_TOKENS &&
    usage.total_tokens < prev.last_used * COMPACTION_DROP_RATIO
  ) {
    next.compactions += 1;
    next.last_compaction_ms = nowMs;
  }

  let daily = state.daily;
  const touchDay = (mutate: (day: DailySpend) => void) => {
    const key = localDateKey(nowMs);
    const day = { ...(daily[key] ?? emptyDay()) };
    day.cost = { ...day.cost };
    mutate(day);
    daily = { ...daily, [key]: day };
  };

  if (isNewTurn && breakdown) {
    next.last_cache_read = breakdown.cached_read_tokens ?? 0;
    next.last_cache_write = breakdown.cached_write_tokens ?? 0;
    // A restored conversation replays its last breakdown once with no prior record — don't bill it.
    if (prev) {
      touchDay((day) => {
        day.input_tokens += breakdown.input_tokens ?? 0;
        day.output_tokens += breakdown.output_tokens ?? 0;
        day.cache_read_tokens += breakdown.cached_read_tokens ?? 0;
        day.turns += 1;
      });
    }
  }

  if (costChanged && costAmount !== undefined && prev) {
    // Cumulative session cost: add the increase. A drop means a new session started.
    const delta =
      prev.last_cost !== undefined && costAmount >= prev.last_cost ? costAmount - prev.last_cost : costAmount;
    if (delta > 0) {
      const currency = usage.cost?.currency || 'USD';
      touchDay((day) => {
        day.cost[currency] = (day.cost[currency] ?? 0) + delta;
      });
    }
  }

  return { conversations: { ...state.conversations, [conversation_id]: next }, daily };
}

export type CacheEstimate =
  | { state: 'hot'; expires_at_ms?: number; source: 'agent' | 'estimate' }
  | { state: 'cold'; source: 'agent' | 'estimate' }
  | { state: 'unknown' };

/**
 * Estimate prompt-cache warmth from the last request time: providers keep a
 * cached prefix for a TTL after its last use. Turns that read and wrote no
 * cache at all are reported as unknown rather than guessed.
 */
export function estimateCache(
  record: ConversationUsageRecord | undefined,
  nowMs: number,
  ttlMs: number = DEFAULT_CACHE_TTL_MS
): CacheEstimate {
  if (!record) return { state: 'unknown' };
  const usedCache = (record.last_cache_read ?? 0) > 0 || (record.last_cache_write ?? 0) > 0;
  const reportedCache = record.last_cache_read !== undefined || record.last_cache_write !== undefined;
  if (reportedCache && !usedCache) return { state: 'unknown' };
  const expiresAt = record.last_report_ms + ttlMs;
  return expiresAt > nowMs
    ? { state: 'hot', expires_at_ms: expiresAt, source: 'estimate' }
    : { state: 'cold', source: 'estimate' };
}

/** Prefer Claude Code's own `prompt_cache` report; otherwise estimate from the last request time. */
export function resolveCacheState(
  record: ConversationUsageRecord | undefined,
  claudeSession: Pick<ClaudeSessionSnapshot, 'prompt_cache'> | undefined,
  nowMs: number
): CacheEstimate {
  const reported = claudeSession?.prompt_cache;
  if (reported) {
    if (reported.warm && (reported.expires_at_ms === undefined || reported.expires_at_ms > nowMs)) {
      return { state: 'hot', expires_at_ms: reported.expires_at_ms, source: 'agent' };
    }
    return { state: 'cold', source: 'agent' };
  }
  return estimateCache(record, nowMs, DEFAULT_CACHE_TTL_MS);
}

/** Drop old days and the least recently used conversations so storage stays bounded. */
export function pruneTrackerState(state: UsageTrackerState, nowMs: number): UsageTrackerState {
  const cutoff = localDateKey(nowMs - SPEND_DAYS_KEPT * 24 * 60 * 60 * 1000);
  const daily = Object.fromEntries(Object.entries(state.daily).filter(([key]) => key >= cutoff));
  const conversations = Object.fromEntries(
    Object.entries(state.conversations)
      .sort(([, a], [, b]) => b.last_report_ms - a.last_report_ms)
      .slice(0, MAX_CONVERSATIONS_KEPT)
  );
  return { conversations, daily };
}

export function loadTrackerState(): UsageTrackerState {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyTrackerState();
    const parsed = JSON.parse(raw) as Partial<UsageTrackerState>;
    return {
      conversations: parsed.conversations && typeof parsed.conversations === 'object' ? parsed.conversations : {},
      daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
    };
  } catch {
    return emptyTrackerState();
  }
}

export function saveTrackerState(state: UsageTrackerState): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or unavailable — the in-memory state keeps working.
  }
}
